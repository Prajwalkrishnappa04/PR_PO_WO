// Copyright (c) 2026, Hybrowlabs and contributors
// For license information, please see license.txt

frappe.ui.form.on("Inward Outward Transit", {
	refresh(frm) {
		// Transit is submitted only by the Receive flow (server side); hide the manual Submit button.
		if (frm.doc.docstatus === 0 && !frm.is_new() && !frm.is_dirty()) {
			frm.page.clear_primary_action();
		}
	},
});
