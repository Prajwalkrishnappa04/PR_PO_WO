// Live popup for the other person in a leave workflow step, shown on any Desk page.
$(document).on("app_ready", () => {
    frappe.realtime.on("leave_workflow_notice", ({ message }) => {
        frappe.show_alert({ message, indicator: "green" }, 10);
    });
});
