frappe.ui.form.on("Leave Application", {
    make_dashboard: function (frm) {
        let leave_details;
        let lwps;

        if (frm.doc.employee) {
            frappe.call({
                method: "po_wo_pr.overrides.leave_application.get_leave_details",
                async: false,
                args: {
                    employee: frm.doc.employee,
                    date: frm.doc.from_date || frm.doc.posting_date,
                },
                callback: function (r) {
                    if (!r.exc && r.message["leave_allocation"]) {
                        leave_details = r.message["leave_allocation"];
                    }
                    lwps = r.message["lwps"];
                },
            });

            $("div").remove(".form-dashboard-section.custom");

            // build the table directly in JS instead of a server template
            let rows = "";
            for (const [key, value] of Object.entries(leave_details || {})) {
                let color = cint(value["remaining_leaves"]) > 0 ? "green" : "red";
                rows += `<tr>
                    <td>${key}</td>
                    <td class="text-right">${value["total_leaves"]}</td>
                    <td class="text-right">${value["expired_leaves"]}</td>
                    <td class="text-right">${value["leaves_taken"]}</td>
                    <td class="text-right">${value["half_days_taken"] || 0}</td>
                    <td class="text-right">${value["leaves_pending_approval"]}</td>
                    <td class="text-right" style="color:${color}">${value["remaining_leaves"]}</td>
                </tr>`;
            }

            let html = leave_details && Object.keys(leave_details).length
                ? `<table class="table table-bordered small">
                    <thead><tr>
                        <th>${__("Leave Type")}</th>
                        <th class="text-right">${__("Total Allocated Leaves")}</th>
                        <th class="text-right">${__("Expired Leaves")}</th>
                        <th class="text-right">${__("Used Leaves")}</th>
                        <th class="text-right">${__("Half Days")}</th>
                        <th class="text-right">${__("Leaves Pending Approval")}</th>
                        <th class="text-right">${__("Available Leaves")}</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                   </table>`
                : `<p style="margin-top:30px;">${__("No leaves have been allocated.")}</p>`;

            frm.dashboard.add_section(html, __("Allocated Leaves"));
            frm.dashboard.show();

            let allowed_leave_types = Object.keys(leave_details || {});
            allowed_leave_types = allowed_leave_types.concat(lwps);

            frm.set_query("leave_type", function () {
                return {
                    filters: [["leave_type_name", "in", allowed_leave_types]],
                };
            });
        }
    },
});

if (frappe.workflow.workflows["Leave Application"]?.name === "Maa Foundation Leave Approval") {
    const isDraft = (doc) => doc.docstatus === 0 && (!doc.workflow_state || doc.workflow_state === "Draft");

    function clearApprover(frm) {
        if (frm.doc.leave_approver) frm.set_value("leave_approver", null);
        if (frm.doc.leave_approver_name) frm.set_value("leave_approver_name", null);
    }

    function matchesCalculation(doc, request) {
        return request?.doc === doc
            && Object.keys(request.args).every((key) => doc[key] === request.args[key]);
    }

    function previewApprover(frm) {
        const { doc } = frm;
        if (!isDraft(doc)) return;

        const { employee, total_leave_days } = doc;
        if (!employee || !(total_leave_days > 0)) {
            clearApprover(frm);
            return;
        }

        const calculation = frm.leave_calculation;
        const current = () => frm.doc === doc && isDraft(doc) && frm.leave_calculation === calculation
            && (calculation?.doc !== doc || matchesCalculation(doc, calculation))
            && doc.employee === employee && doc.total_leave_days === total_leave_days;
        frappe.call({
            method: "po_wo_pr.overrides.leave_application.get_leave_approval_details",
            args: { employee, total_leave_days },
            callback({ message }) {
                if (current()) frm.set_value("leave_approver", message.leave_approver);
            },
            error() {
                if (current()) {
                    frm.leave_calculation = null;
                    clearApprover(frm);
                }
            },
        });
    }

    // HRMS normally fetches only the employee's direct approver and applies day
    // counts even if the dates changed in flight. Keep its calendar calculation,
    // but route only the latest result, including when a new employee has the same total.
    function calculateDays(frm) {
        const { doc } = frm;
        if (!isDraft(doc)) return;

        const { employee, leave_type, from_date, to_date, half_day, half_day_date } = doc;
        const args = { employee, leave_type, from_date, to_date, half_day, half_day_date };
        if (matchesCalculation(doc, frm.leave_calculation)) return;
        const request = { doc, args };
        frm.leave_calculation = request;
        clearApprover(frm);
        if (!employee || !leave_type || !from_date || !to_date
            || (cint(half_day) && from_date !== to_date && !half_day_date)) {
            if (doc.total_leave_days) frm.set_value("total_leave_days", 0);
            return;
        }

        frappe.call({
            method: "hrms.hr.doctype.leave_application.leave_application.get_number_of_leave_days",
            args,
            callback({ message }) {
                if (frm.doc !== doc || !isDraft(doc) || frm.leave_calculation !== request
                    || !matchesCalculation(doc, request)) return;
                if (doc.total_leave_days === message) {
                    previewApprover(frm);
                } else {
                    frm.set_value("total_leave_days", message);
                }
                frm.trigger("get_leave_balance");
            },
            error() {
                if (frm.leave_calculation === request) frm.leave_calculation = null;
            },
        });
    }

    function rejectionReason() {
        return new Promise((resolve) => {
            const dialog = new frappe.ui.Dialog({
                title: __("Reject Leave Application"),
                fields: [{ fieldname: "reason", fieldtype: "Small Text", label: __("Rejection Reason"), reqd: 1 }],
                primary_action_label: __("Reject"),
                primary_action({ reason }) {
                    if (!reason.trim()) {
                        frappe.msgprint(__("Please enter a rejection reason."));
                        return;
                    }
                    resolve(reason.trim());
                    dialog.hide();
                },
                on_hide: () => resolve(null),
            });
            dialog.show();
        });
    }

    frappe.ui.form.off("Leave Application", "set_leave_approver");
    frappe.ui.form.off("Leave Application", "calculate_total_days");
    frappe.ui.form.on("Leave Application", {
        set_leave_approver: calculateDays,
        calculate_total_days: calculateDays,
        leave_type: calculateDays,
        total_leave_days: previewApprover,

        refresh(frm) {
            frm.toggle_display("follow_via_email", false);
            if (!frm.fields_dict.custom_attendance_status) frm.toggle_display("half_day", true);
            if (frm.doc.docstatus === 0 && !isDraft(frm.doc)) {
                frm.toggle_enable("*", false);
                return;
            }
            frm.toggle_enable(["leave_approver", "status"], false);
            if (!frm.is_new()) return previewApprover(frm);
        },

        async before_workflow_action(frm) {
            if (frm.selected_workflow_action !== "Reject" && !frm.rejecting_leave) return;

            // v15 freezes before calling this hook, and runs apply_workflow on
            // ANY fulfilled result. Reject handles the transition itself instead.
            frappe.dom.unfreeze();
            frm.selected_workflow_action = null;
            const stop = new DOMException("Leave rejection handled by the form", "AbortError");
            if (frm.rejecting_leave) throw stop;
            frm.rejecting_leave = true;
            const { name } = frm.doc;
            try {
                const reason = await rejectionReason();
                if (reason && frm.doc.name === name) {
                    await frappe.call({
                        method: "po_wo_pr.overrides.leave_application.reject_leave",
                        args: { name, reason },
                        freeze: true,
                    });
                    if (frm.doc.name === name) await frm.reload_doc();
                }
            } catch (error) {
                // Frappe presents server validation messages; transport failures can be silent.
                if (!error.responseJSON?._server_messages) {
                    frappe.msgprint(__("Could not confirm rejection. Reload the application to check its status."));
                }
            } finally {
                frm.rejecting_leave = false;
            }
            throw stop;
        },
    });
}