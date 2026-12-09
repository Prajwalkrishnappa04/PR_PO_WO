// Copyright (c) 2026, Hybrowlabs and contributors
// For license information, please see license.txt

frappe.ui.form.on("Gate Pass", {
	onload(frm) {
		// Gate Pass times are entered manually, not inferred from document creation.
		if (frm.is_new()) {
			return frm.set_value({
				from_time: null,
				to_time: null,
				out_time: null,
				in_time: null,
			});
		}
	},
});
