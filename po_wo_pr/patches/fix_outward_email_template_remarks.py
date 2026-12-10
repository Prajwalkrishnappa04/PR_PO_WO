"""Fix the "Remarks" typo in the Outward Document Concern Person Notification template.

The template was edited from the UI and ended up with the label "Remaks" and the
variable `{{ remaks }}`. The mail context only provides `remarks`, so the Remarks row
always rendered "-". Fix the stored text in place (a fixture would overwrite UI edits).
"""

import frappe

from po_wo_pr.irs.doctype.outward_documents.outward_documents import CONCERN_PERSON_EMAIL_TEMPLATE

TYPOS = (("Remaks", "Remarks"), ("remaks", "remarks"))


def execute():
	if not frappe.db.exists("Email Template", CONCERN_PERSON_EMAIL_TEMPLATE):
		return

	template = frappe.get_doc("Email Template", CONCERN_PERSON_EMAIL_TEMPLATE)
	changed = {}
	for fieldname in ("response", "response_html"):
		value = template.get(fieldname) or ""
		fixed = value
		for wrong, right in TYPOS:
			fixed = fixed.replace(wrong, right)
		if fixed != value:
			changed[fieldname] = fixed

	if not changed:
		return

	frappe.db.set_value("Email Template", template.name, changed, update_modified=False)
	frappe.db.commit()
	print("fix_outward_email_template_remarks: fixed %s." % ", ".join(changed))
