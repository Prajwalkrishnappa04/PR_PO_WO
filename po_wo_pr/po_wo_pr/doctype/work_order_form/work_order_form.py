# Copyright (c) 2026, Hybrowlabs and contributors
# For license information, please see license.txt

"""Work Order Form -- a Purchase Order lookalike for work orders.

It carries the Purchase Order header (supplier, branch, enquiry refs, contacts, AMC /
service dates, addresses, terms) plus items and taxes, but deliberately has no stock or
accounting side effects: it never creates Purchase Receipts / Invoices, GL or stock
ledger entries. Amounts, taxes and totals are therefore computed here, not by ERPNext's
`BuyingController`.
"""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt
from frappe.utils.data import money_in_words

from erpnext.controllers.accounts_controller import get_payment_terms, get_due_date, get_discount_date

ON_NET_TOTAL = "On Net Total"
ACTUAL = "Actual"
ON_PREVIOUS_ROW_AMOUNT = "On Previous Row Amount"
ON_PREVIOUS_ROW_TOTAL = "On Previous Row Total"


class WorkOrderForm(Document):
	def validate(self):
		self.validate_dates()
		self.validate_service_dates()
		self.set_item_defaults()
		self.calculate_taxes_and_totals()
		self.set_payment_schedule()
		self.set_status()

	def on_submit(self):
		# nothing received / billed yet; Purchase Receipt / Invoice hooks move this on
		self.db_set({"status": "To Receive and Bill", "per_received": 0, "per_billed": 0})

	def on_cancel(self):
		self.db_set("status", "Cancelled")

	def validate_dates(self):
		for row in self.items:
			if row.schedule_date and self.transaction_date and row.schedule_date < self.transaction_date:
				frappe.throw(
					_("Row #{0}: Required By date cannot be before the order date").format(row.idx)
				)

		if self.schedule_date and self.transaction_date and self.schedule_date < self.transaction_date:
			frappe.throw(_("Required By date cannot be before the order date"))

	def validate_service_dates(self):
		if (
			self.custom_service_start_date
			and self.custom_service_end_date
			and self.custom_service_end_date < self.custom_service_start_date
		):
			frappe.throw(_("Service End Date cannot be before Service Start Date"))

	def set_item_defaults(self):
		for row in self.items:
			if not row.schedule_date and self.schedule_date:
				row.schedule_date = self.schedule_date

	def set_status(self):
		"""Draft / Cancelled follow docstatus; a submitted WOF keeps the status the receipt and
		invoice hooks computed (To Bill, Completed, Closed ...)."""
		if self.docstatus == 0:
			self.status = "Draft"
		elif self.docstatus == 2:
			self.status = "Cancelled"

	def set_payment_schedule(self):
		total = self.rounded_total or self.grand_total
		if not self.payment_schedule:
			if self.payment_terms_template:
				self.set("payment_schedule", get_payment_terms(
					self.payment_terms_template, self.transaction_date, total
				))
			else:
				self.append("payment_schedule", {
					"due_date": self.transaction_date, "invoice_portion": 100,
					"payment_amount": total,
				})
		for row in self.payment_schedule:
			if row.due_date_based_on:
				row.due_date = get_due_date(row, self.transaction_date)
			if row.discount_validity_based_on:
				row.discount_date = get_discount_date(row, self.transaction_date)
			if row.invoice_portion:
				row.payment_amount = flt(total * flt(row.invoice_portion) / 100, row.precision("payment_amount"))
			row.outstanding = row.payment_amount
			row.validate_from_to_dates("discount_date", "due_date")
		if abs(flt(sum(flt(row.payment_amount) for row in self.payment_schedule), self.precision("grand_total")) - total) > 0.1:
			frappe.throw(_("Total Payment Amount in Payment Schedule must be equal to Grand / Rounded Total"))

	# ---- totals -------------------------------------------------------------------

	def calculate_taxes_and_totals(self):
		precision = self.precision("total")

		self.total_qty = 0
		self.total = 0
		for row in self.items:
			row.amount = flt(flt(row.qty) * flt(row.rate), row.precision("amount"))
			self.total_qty += flt(row.qty)
			self.total += row.amount

		self.total = flt(self.total, precision)
		self.calculate_taxes()

		self.grand_total = flt(self.total + flt(self.total_taxes_and_charges), precision)
		self.set_rounded_total()
		self.in_words = money_in_words(self.rounded_total or self.grand_total, self.currency)

	def calculate_taxes(self):
		self.total_taxes_and_charges = 0
		running_total = self.total
		row_amounts = {}

		for tax in self.get("taxes") or []:
			if tax.charge_type == ACTUAL:
				amount = flt(tax.tax_amount)
			elif tax.charge_type == ON_NET_TOTAL:
				amount = flt(self.total) * flt(tax.rate) / 100
			elif tax.charge_type in (ON_PREVIOUS_ROW_AMOUNT, ON_PREVIOUS_ROW_TOTAL):
				ref = self.get_reference_row(tax, row_amounts)
				base = ref["amount"] if tax.charge_type == ON_PREVIOUS_ROW_AMOUNT else ref["total"]
				amount = flt(base) * flt(tax.rate) / 100
			else:
				frappe.throw(_("Row #{0}: Please select a Type for the tax row").format(tax.idx))

			tax.tax_amount = flt(amount, tax.precision("tax_amount"))
			signed = tax.tax_amount if tax.add_deduct_tax == "Add" else -tax.tax_amount
			running_total += signed
			tax.total = flt(running_total, tax.precision("total"))
			self.total_taxes_and_charges += signed
			row_amounts[tax.idx] = {"amount": tax.tax_amount, "total": tax.total}

		self.total_taxes_and_charges = flt(self.total_taxes_and_charges, self.precision("total_taxes_and_charges"))

	def get_reference_row(self, tax, row_amounts):
		try:
			ref_idx = int(tax.row_id)
		except (TypeError, ValueError):
			frappe.throw(_("Row #{0}: Reference Row # is required for '{1}'").format(tax.idx, tax.charge_type))

		if ref_idx >= tax.idx or ref_idx not in row_amounts:
			frappe.throw(
				_("Row #{0}: Reference Row # must point to an earlier tax row").format(tax.idx)
			)
		return row_amounts[ref_idx]

	def set_rounded_total(self):
		if self.disable_rounded_total:
			self.rounding_adjustment = 0
			self.rounded_total = 0
			return

		self.rounded_total = flt(round(self.grand_total), self.precision("rounded_total"))
		self.rounding_adjustment = flt(self.rounded_total - self.grand_total, self.precision("rounding_adjustment"))
