import frappe
from erpnext.accounts.doctype.payment_request.payment_request import (
	make_payment_entry as erpnext_make_payment_entry,
)


@frappe.whitelist()
def make_payment_entry(docname):
	"""Create Payment Entry from Payment Request and carry over the Payment Category."""
	payment_entry = erpnext_make_payment_entry(docname)
	payment_entry["custom_payment_category"] = frappe.db.get_value(
		"Payment Request", docname, "custom_payment_category"
	)
	return payment_entry
