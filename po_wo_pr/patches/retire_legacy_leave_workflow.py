import frappe
from frappe import _


def execute():
    """Retire the legacy workflow before the replacement fixtures are imported."""
    legacy = "Leave Application WF"
    if not frappe.db.exists("Workflow", legacy):
        return

    workflow = frappe.get_doc("Workflow", legacy)
    if workflow.document_type != "Leave Application":
        frappe.throw(_("{0} is not a Leave Application workflow; review it before migrating.").format(legacy))

    pending = frappe.db.count("Leave Application", {"docstatus": 0})
    if pending:
        frappe.throw(
            _("Cannot replace {0}: {1} draft or pending Leave Applications exist. "
              "Complete or explicitly migrate those requests before running migrate again.").format(legacy, pending)
        )

    # Do not remove shared states, actions, leave applications, attendance or ledgers.
    # Normalise completed records before Workflow.on_update fills blank states.
    for status in ("Approved", "Rejected"):
        frappe.db.set_value(
            "Leave Application", {"docstatus": 1, "status": status},
            "workflow_state", status, update_modified=False,
        )
    frappe.delete_doc("Workflow", legacy, ignore_permissions=True)
    frappe.clear_cache(doctype="Leave Application")
