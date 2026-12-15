import frappe


def execute():
	if frappe.db.exists("Workspace", "Udaan"):
		frappe.delete_doc("Workspace", "Udaan", ignore_permissions=True)
