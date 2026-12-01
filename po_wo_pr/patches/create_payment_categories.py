"""Create the default Payment Category master records."""

import frappe

CATEGORIES = [
	"Medical Aid",
	"Financial Aid",
	"Donation",
	"Other Related Aids",
]


def execute():
	frappe.reload_doc("po_wo_pr", "doctype", "payment_category")

	for category in CATEGORIES:
		if frappe.db.exists("Payment Category", category):
			continue
		frappe.get_doc({"doctype": "Payment Category", "category_name": category}).insert(
			ignore_permissions=True
		)
