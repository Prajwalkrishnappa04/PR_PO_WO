import frappe
from frappe import _
from frappe.utils import cint, flt, getdate
from hrms.hr.doctype.leave_application.leave_application import (
    LeaveApplication,
    get_leave_allocation_records,
    get_leave_approver,
    get_leave_balance_on,
    get_leaves_for_period,
    get_leaves_pending_approval_for_period,
    validate_leave_access,
)

WORKFLOW = "Maa Foundation Leave Approval"
MANAGER = "Manager"
FOUNDATION = "Maa Foundation Manager"
CEO = "Maa Foundation - CEO"
PENDING = {
    MANAGER: "Pending Manager Approval",
    FOUNDATION: "Pending Maa Foundation Manager Approval",
    CEO: "Pending CEO Approval",
}


def _role(user):
    if not user or user == "Administrator" or not frappe.get_cached_value("User", user, "enabled"):
        frappe.throw(_("Configure an active User for the employee and each Leave Approver."))
    roles = frappe.get_roles(user)
    for role in (CEO, FOUNDATION, MANAGER, "Employee"):
        if role in roles:
            return role
    frappe.throw(_("User {0} has no leave workflow role.").format(user))


def _approval_details(employee, days):
    applicant, approver = frappe.db.get_value("Employee", employee, ["user_id", "leave_approver"])
    role = _role(applicant)
    if role == CEO:
        return applicant, PENDING[CEO]

    expected = {"Employee": MANAGER, MANAGER: FOUNDATION, FOUNDATION: CEO}[role]
    if approver == applicant or _role(approver) != expected:
        frappe.throw(_("Set an active {0} as Leave Approver for {1}.").format(expected, employee))
    if role == "Employee" and days > 2:
        approver = frappe.db.get_value(
            "Employee", {"user_id": approver, "status": "Active"}, "leave_approver"
        )
        expected = FOUNDATION
        if not approver or approver == applicant or _role(approver) != expected:
            frappe.throw(_("Set the Manager's Leave Approver to a Maa Foundation Manager."))
    return approver, PENDING[expected]


@frappe.whitelist()
def get_leave_approval_details(employee: str, total_leave_days: float):
    validate_leave_access(employee)
    approver, state = _approval_details(employee, flt(total_leave_days))
    return {"leave_approver": approver, "workflow_state": state}


@frappe.whitelist(methods=["POST"])
def reject_leave(name: str, reason: str):
    # Frappe's apply_workflow reloads the document, discarding unsaved dialog values.
    doc = frappe.get_doc("Leave Application", name, for_update=True)
    doc.check_permission("submit")
    if doc.meta.get_workflow() != WORKFLOW or doc.workflow_state not in PENDING.values():
        frappe.throw(_("This leave application is not pending approval."))
    doc.custom_rejection_reason = reason
    doc.workflow_state = doc.status = "Rejected"
    doc.submit()  # runs Frappe's transition checks and saves the reason atomically
    doc.add_comment("Workflow", _("Rejected"))


class CustomLeaveApplication(LeaveApplication):
    def validate(self):
        # sync custom_attendance_status -> core half_day fields
        # BEFORE core validate() runs, since validate_balance_leaves()
        # (which sets total_leave_days) depends on self.half_day
        if self.get("custom_attendance_status") == "Half Day":
            self.half_day = 1
            if not self.half_day_date:
                self.half_day_date = self.from_date
        elif self.get("custom_attendance_status") == "On Leave":
            self.half_day = 0
            self.half_day_date = None

        # Frappe resets permlevel-1 status for users with submit access via sharing.
        # Derive it from the transition, which Frappe checks against the saved document.
        if self.meta.get_workflow() == WORKFLOW and self.docstatus == 1:
            if self.workflow_state in ("Approved", "Rejected"):
                self.status = self.workflow_state

        super().validate()
        if self.meta.get_workflow() == WORKFLOW:
            self._validate_approval()

    def _validate_approval(self):
        previous = self.get_doc_before_save()
        state = self.workflow_state or "Draft"
        if previous and previous.workflow_state in PENDING.values():
            if state not in ("Approved", "Rejected") or self.status != state or self.docstatus != 1:
                frappe.throw(_("A pending application can only be approved or rejected."))
            if frappe.session.user != previous.leave_approver:
                frappe.throw(_("Only the assigned Leave Approver can decide this request."), frappe.PermissionError)
            applicant = frappe.db.get_value("Employee", previous.employee, "user_id")
            role = _role(frappe.session.user)
            if PENDING.get(role) != previous.workflow_state or (applicant == frappe.session.user and role != CEO):
                frappe.throw(_("Invalid Leave Approver for this application."), frappe.PermissionError)
            locked = (
                "employee", "company", "leave_type", "from_date", "to_date", "half_day", "half_day_date",
                "custom_attendance_status", "custom_half_day_type", "total_leave_days", "description",
                "posting_date", "leave_approver", "leave_approver_name", "custom_leave_approval_state",
            )
            if any(self.has_value_changed(field) for field in locked):
                frappe.throw(_("Leave details cannot change during approval."))
            self.custom_rejection_reason = (self.custom_rejection_reason or "").strip() if state == "Rejected" else None
            if state == "Rejected" and not self.custom_rejection_reason:
                frappe.throw(_("Enter a rejection reason before rejecting leave."))
            return

        if self.docstatus != 0 or self.status != "Open":
            frappe.throw(_("Apply for leave before approval or rejection."))
        applicant = frappe.db.get_value("Employee", self.employee, "user_id")
        if applicant != frappe.session.user and not {"HR User", "HR Manager"}.intersection(frappe.get_roles()):
            frappe.throw(_("You can only apply for your own leave."), frappe.PermissionError)
        approver, route = _approval_details(self.employee, self.total_leave_days)
        if state != "Draft" and (state != route or not previous or previous.leave_approver != approver):
            frappe.throw(_("Leave routing changed. Save the draft again before applying."))
        self.leave_approver = approver
        self.leave_approver_name = frappe.get_cached_value("User", approver, "full_name")
        self.custom_leave_approval_state = route
        self.custom_rejection_reason = None
        self.follow_via_email = 0

    def after_insert(self):
        if self.meta.get_workflow() != WORKFLOW:
            super().after_insert()

    def on_update(self):
        if self.meta.get_workflow() != WORKFLOW:
            return super().on_update()

        # HRMS normally shares drafts and notifies the first approver on every save.
        if self.workflow_state == "Draft":
            self.publish_update()
            return
        super().on_update()
        if self.workflow_state in PENDING.values() and self.has_value_changed("workflow_state"):
            self.notify_approver()
            self._send_workflow_email("Maa Foundation Leave Approval Request", self.leave_approver)

    def notify_leave_approver(self):
        if self.meta.get_workflow() != WORKFLOW:
            super().notify_leave_approver()

    def notify_employee(self):
        if self.meta.get_workflow() != WORKFLOW:
            super().notify_employee()

    def on_submit(self):
        super().on_submit()
        if self.meta.get_workflow() == WORKFLOW:
            applicant = frappe.db.get_value("Employee", self.employee, "user_id")
            self._send_workflow_email("Maa Foundation Leave Decision", applicant)

    def _send_workflow_email(self, template_name, user):
        email = frappe.get_cached_value("User", user, "email") if user else None
        if not email:
            frappe.throw(_("Set a valid email address for the leave notification recipient."))
        template = frappe.get_cached_doc("Email Template", template_name)
        context = self.as_dict()
        context.application_url = frappe.utils.get_url_to_form(self.doctype, self.name)
        frappe.sendmail(
            recipients=[email],
            reference_doctype=self.doctype,
            reference_name=self.name,
            **template.get_formatted_email(context),
        )

    def create_or_update_attendance(self, attendance_name, date):
        # default logic (same as core)
        status = (
            "Half Day"
            if self.half_day_date and getdate(date) == getdate(self.half_day_date)
            else "On Leave"
        )

        # --- custom override ---
        # if custom_attendance_status is explicitly set, force that status
        if self.get("custom_attendance_status") == "Half Day":
            status = "Half Day"
        elif self.get("custom_attendance_status") == "On Leave":
            status = "On Leave"
        # ------------------------

        if attendance_name:
            # update existing attendance, change absent to on leave or half day
            doc = frappe.get_doc("Attendance", attendance_name)
            half_day_status = None if status == "On Leave" else "Present"
            modify_half_day_status = 1 if doc.status == "Absent" and status == "Half Day" else 0
            doc.db_set(
                {
                    "status": status,
                    "leave_type": self.leave_type,
                    "leave_application": self.name,
                    "half_day_status": half_day_status,
                    "modify_half_day_status": modify_half_day_status,
                }
            )
        else:
            # make new attendance and submit it
            doc = frappe.new_doc("Attendance")
            doc.employee = self.employee
            doc.employee_name = self.employee_name
            doc.attendance_date = date
            doc.company = self.company
            doc.leave_type = self.leave_type
            doc.leave_application = self.name
            doc.status = status
            doc.half_day_status = "Present" if status == "Half Day" else None
            doc.modify_half_day_status = 1 if status == "Half Day" else 0
            doc.flags.ignore_validate = True  # ignores check leave record validation in attendance
            doc.insert(ignore_permissions=True)
            doc.submit()


@frappe.whitelist()
def get_leave_details(employee: str, date, for_salary_slip: bool = False) -> dict:
    """Override of core get_leave_details to also return half-day count per leave type"""
    validate_leave_access(employee)

    allocation_records = get_leave_allocation_records(employee, date)
    leave_allocation = {}
    precision = cint(frappe.db.get_single_value("System Settings", "float_precision")) or 2

    for d in allocation_records:
        allocation = allocation_records.get(d, frappe._dict())
        to_date = date if for_salary_slip else allocation.to_date
        remaining_leaves = get_leave_balance_on(
            employee,
            d,
            date,
            to_date=to_date,
            consider_all_leaves_in_the_allocation_period=False if for_salary_slip else True,
        )

        leaves_taken = get_leaves_for_period(employee, d, allocation.from_date, to_date) * -1
        leaves_pending = get_leaves_pending_approval_for_period(employee, d, allocation.from_date, to_date)
        expired_leaves = allocation.total_leaves_allocated - (remaining_leaves + leaves_taken)

        # --- custom: count half days taken in this period ---
        half_days_taken = frappe.db.count(
            "Leave Application",
            filters={
                "employee": employee,
                "leave_type": d,
                "docstatus": 1,
                "status": "Approved",
                "half_day": 1,
                "from_date": [">=", allocation.from_date],
                "to_date": ["<=", to_date],
            },
        )
        # ------------------------------------------------------

        leave_allocation[d] = {
            "total_leaves": flt(allocation.total_leaves_allocated, precision),
            "expired_leaves": flt(expired_leaves, precision) if expired_leaves > 0 else 0,
            "leaves_taken": flt(leaves_taken, precision),
            "leaves_pending_approval": flt(leaves_pending, precision),
            "remaining_leaves": flt(remaining_leaves, precision),
            "half_days_taken": half_days_taken,
        }

    # is used in set query
    lwp = frappe.get_list("Leave Type", filters={"is_lwp": 1}, pluck="name")

    return {
        "leave_allocation": leave_allocation,
        "leave_approver": get_leave_approver(employee),
        "lwps": lwp,
    }