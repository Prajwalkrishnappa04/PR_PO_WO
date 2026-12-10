"""Create-menu support for Work Order Form (WOF): Purchase Receipt (MRN), Purchase Invoice, Payment.

WOF is a standalone doctype, so ERPNext's Purchase Order machinery (`status_updater`, the
Payment Entry reference whitelist) does not apply to it. Instead:

* Receipts / Invoices are mapped from the WOF and carry a link back through
  `custom_work_order_form` (header) and `custom_work_order_form_item` / `custom_wof_detail` (rows).
  This works because `Buying Settings.po_required` is "No"; with "Yes" ERPNext would refuse
  receipts and invoices that have no Purchase Order.
* `% received`, `% billed` and `status` on the WOF are recomputed from those linked documents on
  every submit / cancel of a Purchase Receipt or Purchase Invoice (see `update_wof_progress`).
* Payment is a Payment Entry against the Supplier carrying `custom_work_order_form`. Core
  Payment Entry only allows Purchase Order / Purchase Invoice references, so the entry is made
  unallocated (an advance); it is not a reference row.

Nothing here touches Purchase Order code.
"""

import frappe
from frappe import _
from frappe.model.mapper import get_mapped_doc
from frappe.utils import flt

from erpnext.accounts.doctype.account.account import get_account_currency
from erpnext.accounts.doctype.journal_entry.journal_entry import get_default_bank_cash_account
from erpnext.accounts.party import get_party_account
from erpnext.setup.utils import get_exchange_rate
from erpnext.controllers.mapper import get_qty_already_mapped

from po_wo_pr.overrides.enquiry_ref import copy_enquiry_refs

WOF = "Work Order Form"
WOF_ITEM = "Work Order Form Item"
PR_WOF_ITEM_FIELD = "custom_work_order_form_item"
PI_WOF_ITEM_FIELD = "custom_wof_detail"
HEADER_FIELD = "custom_work_order_form"
ROW_PARENT_FIELD = "custom_work_order_form_ref"
CLOSED = "Closed"


# ---------------------------------------------------------------- series (mirrors PO-derived series)

def mrn_series(wof):
	return "MF-MRN-WO.##.-.MFY"


def invoice_series(wof):
	return "MF-PI-WO.##.-.MFY"


# ---------------------------------------------------------------------------------- PR / PI hook

def link_to_wof(doc, method=None):
	"""before_insert on Purchase Receipt / Purchase Invoice.

	A Purchase Invoice made from a WOF's Purchase Receipt (stock "Create" menu on the MRN) comes
	through the stock mapper, which knows nothing about the WOF. Re-attach the WOF link on the
	header and rows from the receipt rows it was built from, and use the WOF naming series.
	"""
	if doc.doctype == "Purchase Invoice":
		pr_items = {row.get("pr_detail") for row in doc.items if row.get("pr_detail")}
		if pr_items:
			source = {
				r.name: r
				for r in frappe.get_all(
					"Purchase Receipt Item",
					filters={"name": ["in", list(pr_items)]},
					fields=["name", PR_WOF_ITEM_FIELD, ROW_PARENT_FIELD],
				)
			}
			for row in doc.items:
				src = source.get(row.get("pr_detail"))
				if src and src.get(PR_WOF_ITEM_FIELD) and not row.get(PI_WOF_ITEM_FIELD):
					row.set(PI_WOF_ITEM_FIELD, src.get(PR_WOF_ITEM_FIELD))
					row.set(ROW_PARENT_FIELD, src.get(ROW_PARENT_FIELD))
					if not doc.get(HEADER_FIELD):
						doc.set(HEADER_FIELD, src.get(ROW_PARENT_FIELD))

	if doc.get(HEADER_FIELD):
		doc.naming_series = mrn_series(doc.get(HEADER_FIELD)) if doc.doctype == "Purchase Receipt" else invoice_series(
			doc.get(HEADER_FIELD)
		)


# ---------------------------------------------------------------------------------- mappers

def _check_submitted(source_name):
	docstatus, status = frappe.db.get_value(WOF, source_name, ["docstatus", "status"])
	if docstatus != 1:
		frappe.throw(_("Work Order Form {0} must be submitted first").format(source_name))
	if status == CLOSED:
		frappe.throw(_("Work Order Form {0} is Closed").format(source_name))


def _set_missing(source, target):
	target.run_method("set_missing_values")
	target.run_method("calculate_taxes_and_totals")


@frappe.whitelist()
def make_purchase_receipt(source_name, target_doc=None, args=None):
	_check_submitted(source_name)
	mapped = get_qty_already_mapped(target_doc, PR_WOF_ITEM_FIELD)

	def update_item(obj, target, source_parent):
		pending = flt(obj.qty) - flt(obj.received_qty) - flt(mapped.get(obj.name, 0))
		target.qty = pending
		target.stock_qty = pending * flt(target.conversion_factor or 1)
		target.amount = pending * flt(obj.rate)
		target.base_amount = target.amount * flt(source_parent.get("conversion_rate") or 1)
		target.rate = flt(obj.rate)
		target.uom = obj.uom
		target.set(ROW_PARENT_FIELD, obj.parent)
		target.custom_total_quantity = max(flt(obj.qty) - flt(obj.received_qty), 0)
		target.custom_remaining_quantity = max(target.custom_total_quantity - pending, 0)

	def pending_qty(d):
		return flt(d.qty) - flt(d.received_qty) - flt(mapped.get(d.name, 0))

	doc = get_mapped_doc(
		WOF,
		source_name,
		{
			WOF: {
				"doctype": "Purchase Receipt",
				"field_map": {"name": HEADER_FIELD},
				"field_no_map": ["naming_series", "status", "taxes_and_charges", "terms", "tc_name"],
			},
			WOF_ITEM: {
				"doctype": "Purchase Receipt Item",
				"field_map": {"name": PR_WOF_ITEM_FIELD},
				"postprocess": update_item,
				"condition": lambda d: pending_qty(d) > 0,
			},
			"Work Order Form Tax": {"doctype": "Purchase Taxes and Charges", "reset_value": True},
		},
		target_doc,
		_set_missing,
	)
	doc.naming_series = mrn_series(source_name)
	doc.custom_purchase_order_number = None
	return _carry_header(doc, source_name)


@frappe.whitelist()
def make_purchase_invoice(source_name, target_doc=None, args=None):
	_check_submitted(source_name)
	billed = get_billed_qty_by_wof_item(source_name)
	mapped = get_qty_already_mapped(target_doc, PI_WOF_ITEM_FIELD)

	def unbilled(d):
		return flt(d.qty) - flt(billed.get(d.name, 0)) - flt(mapped.get(d.name, 0))

	def update_item(obj, target, source_parent):
		target.qty = max(unbilled(obj), 0)
		target.rate = flt(obj.rate)
		target.uom = obj.uom
		target.set(ROW_PARENT_FIELD, obj.parent)
		target.cost_center = obj.cost_center or source_parent.get("cost_center")

	doc = get_mapped_doc(
		WOF,
		source_name,
		{
			WOF: {
				"doctype": "Purchase Invoice",
				"field_map": {"name": HEADER_FIELD},
				"field_no_map": ["naming_series", "status", "taxes_and_charges", "terms", "tc_name",
					"payment_terms_template"],
			},
			WOF_ITEM: {
				"doctype": "Purchase Invoice Item",
				"field_map": {"name": PI_WOF_ITEM_FIELD},
				"postprocess": update_item,
				"condition": lambda d: unbilled(d) > 0,
			},
			"Work Order Form Tax": {"doctype": "Purchase Taxes and Charges", "reset_value": True},
		},
		target_doc,
		_set_missing,
	)
	doc.naming_series = invoice_series(source_name)
	doc.credit_to = get_party_account("Supplier", doc.supplier, doc.company)
	return _carry_header(doc, source_name)


@frappe.whitelist()
def make_work_order_form_from_supplier_quotation(source_name, target_doc=None, args=None):
	"""Supplier Quotation -> Work Order Form (the WOF equivalent of "Create > Purchase Order")."""
	import json

	if isinstance(args, str):
		args = json.loads(args)
	selected = (args or {}).get("filtered_children") or []
	mapped = get_qty_already_mapped(target_doc, "supplier_quotation_item")

	def set_missing(source, target):
		target.run_method("calculate_taxes_and_totals")

	def update_item(obj, target, source_parent):
		target.uom = obj.uom
		target.rate = flt(obj.rate)

	doc = get_mapped_doc(
		"Supplier Quotation",
		source_name,
		{
			"Supplier Quotation": {
				"doctype": WOF,
				"field_map": {
					"name": "ref_sq",
					"quotation_number": "custom_supplier_quotation_no",
					"transaction_date": "custom_supplier_quotation_date",
				},
				"field_no_map": ["transaction_date", "naming_series", "status", "taxes_and_charges", "terms", "tc_name"],
				"validation": {"docstatus": ["=", 1]},
			},
			"Supplier Quotation Item": {
				"doctype": WOF_ITEM,
				"field_map": [
					["name", "supplier_quotation_item"],
					["parent", "supplier_quotation"],
				],
				"postprocess": update_item,
				"condition": lambda d: d.name not in mapped and (not selected or d.name in selected),
			},
			"Purchase Taxes and Charges": {"doctype": "Work Order Form Tax", "reset_value": True},
		},
		target_doc,
		set_missing,
	)

	doc.naming_series = "MF-WO-SER-.##.-.MFY"
	doc.transaction_date = frappe.utils.nowdate()
	doc = copy_enquiry_refs("Supplier Quotation", source_name, doc)
	values = frappe.db.get_value(
		"Supplier Quotation", source_name, ["custom_contact_person", "custom_contact_person_2"], as_dict=True
	) or {}
	for field, value in values.items():
		if value and doc.meta.has_field(field):
			doc.set(field, value)
	return doc


@frappe.whitelist()
def make_work_order_form_from_material_request(source_name, target_doc=None, args=None):
	"""Material Request -> Work Order Form (the WOF equivalent of "Create > Purchase Order")."""

	def pending_qty(d):
		return flt(d.stock_qty) - flt(d.ordered_qty or d.received_qty)

	def update_item(obj, target, source_parent):
		target.uom = obj.uom
		target.qty = pending_qty(obj) / (flt(obj.conversion_factor) or 1)

	doc = get_mapped_doc(
		"Material Request",
		source_name,
		{
			"Material Request": {
				"doctype": WOF,
				# `custom_contact_person` is a Table MultiSelect here but a Link on the WOF.
				"field_no_map": [
					"naming_series",
					"transaction_date",
					"status",
					"per_received",
					"amended_from",
					"custom_contact_person",
				],
				"validation": {"docstatus": ["=", 1], "material_request_type": ["=", "Purchase"]},
			},
			"Material Request Item": {
				"doctype": WOF_ITEM,
				"field_map": [
					["name", "material_request_item"],
					["parent", "material_request"],
				],
				"field_no_map": ["received_qty"],
				"postprocess": update_item,
				"condition": lambda d: pending_qty(d) > 0,
			},
		},
		target_doc,
	)

	doc.naming_series = "MF-WO-SER-.##.-.MFY"
	doc.transaction_date = frappe.utils.nowdate()
	return doc


def _carry_header(doc, source_name):
	"""Copy the buying header fields the PO flow carries (enquiry refs, contact persons)."""
	doc = copy_enquiry_refs(WOF, source_name, doc)
	values = frappe.db.get_value(
		WOF, source_name, ["custom_contact_person", "custom_contact_person_2"], as_dict=True
	) or {}
	for field, value in values.items():
		if value and doc.meta.has_field(field):
			doc.set(field, value)
	return doc


@frappe.whitelist()
def make_payment_entry(source_name):
	"""Payment Entry (Pay, to the Supplier) for the unpaid balance of a WOF, as an advance.

	Core Payment Entry only accepts Purchase Order / Purchase Invoice as reference rows, so the
	entry is created unallocated and tied to the WOF through `custom_work_order_form`.
	"""
	frappe.has_permission("Payment Entry", ptype="create", throw=True)
	_check_submitted(source_name)

	wof = frappe.get_doc(WOF, source_name)
	wof.check_permission()

	party_account = get_party_account("Supplier", wof.supplier, wof.company)
	party_currency = get_account_currency(party_account)
	bank = get_default_bank_cash_account(wof.company, "Bank") or get_default_bank_cash_account(
		wof.company, "Cash"
	)
	if not bank:
		frappe.throw(_("Please set a default Bank or Cash account for {0}").format(wof.company))

	outstanding = max(flt(wof.rounded_total or wof.grand_total) - get_paid_amount(source_name), 0)
	if not outstanding:
		frappe.throw(_("Work Order Form {0} is already fully paid").format(source_name))

	pe = frappe.new_doc("Payment Entry")
	pe.payment_type = "Pay"
	pe.company = wof.company
	pe.posting_date = frappe.utils.nowdate()
	pe.party_type = "Supplier"
	pe.party = wof.supplier
	pe.project = wof.project
	pe.cost_center = wof.cost_center
	pe.set(HEADER_FIELD, source_name)
	pe.paid_from = bank.account
	pe.paid_to = party_account
	pe.paid_from_account_currency = bank.account_currency
	pe.paid_to_account_currency = party_currency
	pe.paid_from_account_type = frappe.db.get_value("Account", pe.paid_from, "account_type")
	pe.paid_to_account_type = frappe.db.get_value("Account", pe.paid_to, "account_type")

	if bank.account_currency == party_currency:
		pe.paid_amount = pe.received_amount = outstanding
	else:
		pe.paid_amount = outstanding
		pe.received_amount = outstanding * flt(get_exchange_rate(party_currency, bank.account_currency) or 1)
		pe.paid_amount, pe.received_amount = pe.received_amount, pe.paid_amount

	pe.setup_party_account_field()
	pe.set_missing_values()
	pe.set_exchange_rate()
	pe.set_amounts()
	return pe


# ---------------------------------------------------------------------------------- progress

def get_paid_amount(wof_name):
	"""Sum of submitted Pay entries tied to the WOF."""
	rows = frappe.get_all(
		"Payment Entry",
		filters={HEADER_FIELD: wof_name, "docstatus": 1, "payment_type": "Pay"},
		fields=["sum(base_paid_amount) as paid"],
	)
	return flt(rows[0].paid) if rows else 0


def get_billed_qty_by_wof_item(wof_name):
	rows = frappe.db.sql(
		"""
		select pii.{item_field} as wof_item, sum(pii.qty) as qty
		from `tabPurchase Invoice Item` pii
		join `tabPurchase Invoice` pi on pi.name = pii.parent
		where pii.{header_field} = %s and pi.docstatus = 1 and pi.is_return = 0
		group by pii.{item_field}
		""".format(item_field=PI_WOF_ITEM_FIELD, header_field=ROW_PARENT_FIELD),
		wof_name,
		as_dict=True,
	)
	return {r.wof_item: flt(r.qty) for r in rows}


def get_received_qty_by_wof_item(wof_name):
	rows = frappe.db.sql(
		"""
		select pri.{item_field} as wof_item, sum(pri.qty) as qty
		from `tabPurchase Receipt Item` pri
		join `tabPurchase Receipt` pr on pr.name = pri.parent
		where pri.{header_field} = %s and pr.docstatus = 1 and pr.is_return = 0
		group by pri.{item_field}
		""".format(item_field=PR_WOF_ITEM_FIELD, header_field=ROW_PARENT_FIELD),
		wof_name,
		as_dict=True,
	)
	return {r.wof_item: flt(r.qty) for r in rows}


def get_billed_amount_by_wof_item(wof_name):
	rows = frappe.db.sql(
		"""
		select pii.{item_field} as wof_item, sum(pii.amount) as amount
		from `tabPurchase Invoice Item` pii
		join `tabPurchase Invoice` pi on pi.name = pii.parent
		where pii.{header_field} = %s and pi.docstatus = 1 and pi.is_return = 0
		group by pii.{item_field}
		""".format(item_field=PI_WOF_ITEM_FIELD, header_field=ROW_PARENT_FIELD),
		wof_name,
		as_dict=True,
	)
	return {r.wof_item: flt(r.amount) for r in rows}


def update_wof_progress(doc, method=None):
	"""doc_events entry point for Purchase Receipt / Purchase Invoice on_submit and on_cancel."""
	names = {doc.get(HEADER_FIELD)} | {row.get(ROW_PARENT_FIELD) for row in doc.get("items") or []}
	for name in filter(None, names):
		if frappe.db.exists(WOF, name):
			refresh_wof_progress(name)


def refresh_wof_progress(name):
	"""Recompute received / billed from the linked documents and set `status`."""
	wof = frappe.get_doc(WOF, name)
	if wof.docstatus != 1:
		return

	received = get_received_qty_by_wof_item(name)
	billed_amt = get_billed_amount_by_wof_item(name)
	total_qty = sum(flt(r.qty) for r in wof.items)
	total_amt = sum(flt(r.amount) for r in wof.items)

	received_qty = 0
	for row in wof.items:
		row_received = min(flt(received.get(row.name, 0)), flt(row.qty))
		row_billed = min(flt(billed_amt.get(row.name, 0)), flt(row.amount))
		frappe.db.set_value(WOF_ITEM, row.name, {"received_qty": row_received, "billed_amt": row_billed},
			update_modified=False)
		received_qty += row_received

	billed_total = sum(min(flt(billed_amt.get(r.name, 0)), flt(r.amount)) for r in wof.items)
	per_received = flt(received_qty / total_qty * 100, 2) if total_qty else 0
	per_billed = flt(billed_total / total_amt * 100, 2) if total_amt else 0

	if wof.status == CLOSED:
		status = CLOSED
	elif per_received >= 100 and per_billed >= 100:
		status = "Completed"
	elif per_received >= 100:
		status = "To Bill"
	elif per_billed >= 100:
		status = "To Receive"
	else:
		status = "To Receive and Bill"

	frappe.db.set_value(WOF, name, {"per_received": per_received, "per_billed": per_billed, "status": status},
		update_modified=False)


# ---------------------------------------------------------------------------------- close / reopen

@frappe.whitelist()
def update_wof_status(name, status):
	"""Close or re-open a submitted WOF (the PO "Status" menu equivalent)."""
	wof = frappe.get_doc(WOF, name)
	wof.check_permission("submit")
	if wof.docstatus != 1:
		frappe.throw(_("Only a submitted Work Order Form can be closed or re-opened"))

	if status == CLOSED:
		frappe.db.set_value(WOF, name, "status", CLOSED, update_modified=False)
	else:
		frappe.db.set_value(WOF, name, "status", "To Receive and Bill", update_modified=False)
		refresh_wof_progress(name)
