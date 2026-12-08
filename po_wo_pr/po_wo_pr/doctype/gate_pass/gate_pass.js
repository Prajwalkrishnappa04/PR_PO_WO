// Copyright (c) 2026, Hybrowlabs and contributors
// For license information, please see license.txt

frappe.ui.form.on("Gate Pass", {
	onload(frm) {
		// Frappe pre-fills every Time field of a new doc with the current time. Out / In time
		// are filled by Security at the gate, so they must start empty.
		if (frm.is_new()) {
			frm.set_value({ out_time: null, in_time: null });
		}
	},
});
