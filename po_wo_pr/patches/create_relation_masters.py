"""Create the default Relation master records used by Office Note Family Member."""

import frappe

RELATIONS = ["Brother", "Sister", "Other"]


def execute():
	frappe.reload_doc("irs", "doctype", "relation")
	frappe.reload_doc("irs", "doctype", "office_note_family_member")

	for relation in RELATIONS:
		if frappe.db.exists("Relation", relation):
			continue
		frappe.get_doc({"doctype": "Relation", "relation_name": relation}).insert(
			ignore_permissions=True
		)
