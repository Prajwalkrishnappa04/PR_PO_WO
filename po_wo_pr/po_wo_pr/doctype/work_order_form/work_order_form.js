// Copyright (c) 2026, Hybrowlabs and contributors
// For license information, please see license.txt

frappe.ui.form.on("Work Order Form", {
	setup(frm) {
		frm.set_query("custom_term_selection", () => ({ filters: { disabled: 0 } }));

		frm.set_query("supplier_address", () => ({
			query: "frappe.contacts.doctype.address.address.address_query",
			filters: { link_doctype: "Supplier", link_name: frm.doc.supplier },
		}));
		frm.set_query("contact_person", () => ({
			query: "frappe.contacts.doctype.contact.contact.contact_query",
			filters: { link_doctype: "Supplier", link_name: frm.doc.supplier },
		}));
		frm.set_query("shipping_address", () => ({
			query: "frappe.contacts.doctype.address.address.address_query",
			filters: { link_doctype: "Company", link_name: frm.doc.company },
		}));
		frm.set_query("billing_address", () => ({
			query: "frappe.contacts.doctype.address.address.address_query",
			filters: { link_doctype: "Company", link_name: frm.doc.company },
		}));
		frm.set_query("taxes_and_charges", () => ({ filters: { company: frm.doc.company } }));
		// GL codes are limited to the ones listed on the chosen Cost Center (Cost center Details)
		frm.set_query("custom_gl_code", () => ({
			filters: [["Account", "name", "in", frm.allowed_gl_codes && frm.allowed_gl_codes.length ? frm.allowed_gl_codes : [""]]],
		}));
		frm.set_query("cost_center", () => ({ filters: { company: frm.doc.company, is_group: 0 } }));
	},

	onload(frm) {
		if (frm.is_new() && frm.doc.company && !frm.doc.currency) {
			frappe.db.get_value("Company", frm.doc.company, "default_currency", (r) => {
				if (r && r.default_currency) frm.set_value("currency", r.default_currency);
			});
		}
	},

	refresh(frm) {
		load_allowed_gl_codes(frm);
		add_create_buttons(frm);
	},

	project(frm) {
		// `cost_center` and the name/number fields are fetch_from-driven; a cleared project clears them
		if (!frm.doc.project) {
			frm.set_value("cost_center", "");
		}
	},

	cost_center(frm) {
		if (!frm.doc.cost_center) {
			frm.set_value("custom_gl_code", "");
			frm.allowed_gl_codes = [];
			return;
		}
		load_allowed_gl_codes(frm, true);
	},

	company(frm) {
		if (!frm.doc.company) return;
		frappe.db.get_value("Company", frm.doc.company, "default_currency", (r) => {
			if (r && r.default_currency) frm.set_value("currency", r.default_currency);
		});
	},

	supplier(frm) {
		["supplier_address", "address_display", "contact_person", "contact_display", "contact_mobile", "contact_email"].forEach(
			(f) => frm.set_value(f, "")
		);
		if (!frm.doc.supplier) return;

		frappe.call({
			method: "frappe.contacts.doctype.address.address.get_default_address",
			args: { doctype: "Supplier", name: frm.doc.supplier },
			callback: (r) => r.message && frm.set_value("supplier_address", r.message),
		});
	},

	supplier_address(frm) {
		show_address(frm, "supplier_address", "address_display");
	},
	shipping_address(frm) {
		show_address(frm, "shipping_address", "shipping_address_display");
	},
	billing_address(frm) {
		show_address(frm, "billing_address", "billing_address_display");
	},

	contact_person(frm) {
		if (!frm.doc.contact_person) {
			["contact_display", "contact_mobile", "contact_email"].forEach((f) => frm.set_value(f, ""));
			return;
		}
		frappe.call({
			method: "frappe.contacts.doctype.contact.contact.get_contact_details",
			args: { contact: frm.doc.contact_person },
			callback(r) {
				const c = r.message || {};
				frm.set_value("contact_display", c.contact_display || "");
				frm.set_value("contact_mobile", c.contact_mobile || "");
				frm.set_value("contact_email", c.contact_email || "");
			},
		});
	},

	schedule_date(frm) {
		(frm.doc.items || []).forEach((row) => {
			if (!row.schedule_date) frappe.model.set_value(row.doctype, row.name, "schedule_date", frm.doc.schedule_date);
		});
	},

	taxes_and_charges(frm) {
		if (!frm.doc.taxes_and_charges) return;
		frappe.call({
			method: "erpnext.controllers.accounts_controller.get_taxes_and_charges",
			args: { master_doctype: "Purchase Taxes and Charges Template", master_name: frm.doc.taxes_and_charges },
			callback(r) {
				if (!r.message) return;
				frm.clear_table("taxes");
				r.message.forEach((tax) => frm.add_child("taxes", tax));
				frm.refresh_field("taxes");
				calculate_totals(frm);
			},
		});
	},

	async payment_terms_template(frm) {
		if (!frm.doc.payment_terms_template) return;
		const { message } = await frappe.call({
			method: "erpnext.controllers.accounts_controller.get_payment_terms",
			args: {
				terms_template: frm.doc.payment_terms_template,
				posting_date: frm.doc.transaction_date,
				grand_total: frm.doc.rounded_total || frm.doc.grand_total,
			},
		});
		if (message) await frm.set_value("payment_schedule", message);
	},

	transaction_date(frm) {
		if (frm.doc.payment_terms_template) frm.trigger("payment_terms_template");
	},

	custom_term_selection(frm) {
		set_terms_from_selection(frm);
	},

	disable_rounded_total(frm) {
		calculate_totals(frm);
	},

	taxes_add: calculate_totals,
	taxes_remove: calculate_totals,
	items_remove: calculate_totals,
});

frappe.ui.form.on("Work Order Form Item", {
	item_code(frm, cdt, cdn) {
		refresh_stock_balance(frm, cdt, cdn);
	},
	qty(frm) {
		calculate_totals(frm);
	},
	rate(frm) {
		calculate_totals(frm);
	},
	schedule_date(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (!row.schedule_date && frm.doc.schedule_date) row.schedule_date = frm.doc.schedule_date;
	},
	items_add(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (frm.doc.schedule_date) frappe.model.set_value(cdt, cdn, "schedule_date", frm.doc.schedule_date);
	},
});

frappe.ui.form.on("Work Order Form Tax", {
	charge_type: calculate_totals_row,
	add_deduct_tax: calculate_totals_row,
	rate: calculate_totals_row,
	tax_amount: calculate_totals_row,
	row_id: calculate_totals_row,
});

frappe.ui.form.on("Payment Schedule", {
	async payment_term(frm, cdt, cdn) {
		if (frm.doctype !== "Work Order Form") return;
		const row = locals[cdt][cdn];
		if (!row.payment_term) return;
		const { message } = await frappe.call({
			method: "erpnext.controllers.accounts_controller.get_payment_term_details",
			args: {
				term: row.payment_term,
				posting_date: frm.doc.transaction_date,
				grand_total: frm.doc.rounded_total || frm.doc.grand_total,
			},
		});
		if (message) {
			Object.assign(row, message);
			frm.refresh_field("payment_schedule");
		}
	},
	invoice_portion(frm) {
		if (frm.doctype === "Work Order Form") update_payment_amounts(frm);
	},
	payment_amount(frm, cdt, cdn) {
		if (frm.doctype !== "Work Order Form") return;
		const row = locals[cdt][cdn];
		const total = frm.doc.rounded_total || frm.doc.grand_total;
		row.invoice_portion = total ? flt(row.payment_amount) * 100 / total : 0;
		frm.refresh_field("payment_schedule");
	},
});

function update_payment_amounts(frm) {
	const total = frm.doc.rounded_total || frm.doc.grand_total;
	(frm.doc.payment_schedule || []).forEach((row) => {
		if (row.invoice_portion) {
			row.payment_amount = flt(total * flt(row.invoice_portion) / 100, precision("payment_amount", row));
		}
	});
	frm.refresh_field("payment_schedule");
}

function calculate_totals_row(frm) {
	calculate_totals(frm);
}

function show_address(frm, link_field, display_field) {
	if (!frm.doc[link_field]) {
		frm.set_value(display_field, "");
		return;
	}
	frappe.call({
		method: "frappe.contacts.doctype.address.address.get_address_display",
		args: { address_dict: frm.doc[link_field] },
		callback: (r) => frm.set_value(display_field, r.message || ""),
	});
}

// Mirrors WorkOrderForm.calculate_taxes_and_totals() so the form reacts live; the server
// recomputes everything on save and is the source of truth.
function calculate_totals(frm) {
	const doc = frm.doc;
	let total = 0;
	let total_qty = 0;

	(doc.items || []).forEach((row) => {
		row.amount = flt(flt(row.qty) * flt(row.rate), precision("amount", row));
		total += row.amount;
		total_qty += flt(row.qty);
	});

	let running = total;
	let taxes_total = 0;
	const by_idx = {};

	(doc.taxes || []).forEach((tax) => {
		let amount = 0;
		if (tax.charge_type === "Actual") {
			amount = flt(tax.tax_amount);
		} else if (tax.charge_type === "On Net Total") {
			amount = (total * flt(tax.rate)) / 100;
		} else if (["On Previous Row Amount", "On Previous Row Total"].includes(tax.charge_type)) {
			const ref = by_idx[parseInt(tax.row_id)];
			if (ref) {
				const base = tax.charge_type === "On Previous Row Amount" ? ref.amount : ref.total;
				amount = (base * flt(tax.rate)) / 100;
			}
		}
		tax.tax_amount = flt(amount, precision("tax_amount", tax));
		const signed = tax.add_deduct_tax === "Add" ? tax.tax_amount : -tax.tax_amount;
		running += signed;
		tax.total = flt(running, precision("total", tax));
		taxes_total += signed;
		by_idx[tax.idx] = { amount: tax.tax_amount, total: tax.total };
	});

	const grand_total = flt(total + taxes_total, precision("grand_total"));
	let rounded_total = 0;
	let rounding_adjustment = 0;
	if (!doc.disable_rounded_total) {
		rounded_total = Math.round(grand_total);
		rounding_adjustment = flt(rounded_total - grand_total, precision("rounding_adjustment"));
	}

	frm.set_value({
		total_qty: total_qty,
		total: flt(total, precision("total")),
		total_taxes_and_charges: flt(taxes_total, precision("total_taxes_and_charges")),
		grand_total: grand_total,
		rounded_total: rounded_total,
		rounding_adjustment: rounding_adjustment,
	});
	update_payment_amounts(frm);
	frm.refresh_field("items");
	frm.refresh_field("taxes");
}

function set_terms_from_selection(frm) {
	const templates = [
		...new Set((frm.doc.custom_term_selection || []).map((row) => row.terms).filter(Boolean)),
	];

	if (!templates.length) {
		frm.set_value("terms", "");
		return;
	}

	frappe.call({
		method: "po_wo_pr.api.setup.get_combined_terms",
		args: { templates: templates, doc: frm.doc },
		callback(r) {
			frm.set_value("terms", r.message || "");
		},
	});
}

// Fills `frm.allowed_gl_codes` from the Cost Center's "Cost center Details" rows and drops a
// previously picked GL Account that the (new) Cost Center does not allow.
function load_allowed_gl_codes(frm, reset_invalid) {
	if (!frm.doc.cost_center) {
		frm.allowed_gl_codes = [];
		return;
	}

	frappe.db.get_doc("Cost Center", frm.doc.cost_center).then((cc) => {
		const gl_list = [...new Set((cc.custom_cost_center_details || []).map((row) => row.gl_name).filter(Boolean))];
		frm.allowed_gl_codes = gl_list;

		if (reset_invalid && frm.doc.custom_gl_code && !gl_list.includes(frm.doc.custom_gl_code)) {
			frm.set_value("custom_gl_code", "");
		}
	});
}

// Same lookup the Purchase Order grid uses for its "Stock Balance Qty" column.
function refresh_stock_balance(frm, cdt, cdn) {
	const row = locals[cdt][cdn];
	if (frm.doc.docstatus === 1) return;

	if (!row || !row.item_code) {
		frappe.model.set_value(cdt, cdn, "custom_stock_balance_qty", 0);
		return;
	}

	frappe.call({
		method: "po_wo_pr.api.setup.get_item_stock_balance",
		args: { item_code: row.item_code, company: frm.doc.company },
		callback(r) {
			frappe.model.set_value(cdt, cdn, "custom_stock_balance_qty", flt(r.message));
		},
	});
}

const WOF_API = "po_wo_pr.overrides.work_order_form";

// Same menu a submitted Purchase Order shows: Status (Close / Re-open) and
// Create (MRN, Purchase Invoice, Payment).
function add_create_buttons(frm) {
	if (frm.doc.docstatus !== 1) return;

	const closed = frm.doc.status === "Closed";

	if (frm.has_perm("submit") && (flt(frm.doc.per_received) < 100 || flt(frm.doc.per_billed) < 100)) {
		if (closed) {
			frm.add_custom_button(__("Re-open"), () => set_wof_status(frm, "Open"), __("Status"));
		} else {
			frm.add_custom_button(__("Close"), () => set_wof_status(frm, "Closed"), __("Status"));
		}
	}

	if (closed) return;

	if (flt(frm.doc.per_received) < 100) {
		frm.add_custom_button(
			__("Purchase Receipt"),
			() => frappe.model.open_mapped_doc({ method: `${WOF_API}.make_purchase_receipt`, frm }),
			__("Create")
		);
	}

	if (flt(frm.doc.per_billed) < 100) {
		frm.add_custom_button(
			__("Purchase Invoice"),
			() => frappe.model.open_mapped_doc({ method: `${WOF_API}.make_purchase_invoice`, frm }),
			__("Create")
		);
	}

	if (flt(frm.doc.per_billed) < 100 && frappe.model.can_create("Payment Entry")) {
		frm.add_custom_button(__("Payment"), () => make_wof_payment(frm), __("Create"));
	}

	frm.page.set_inner_btn_group_as_primary(__("Create"));
}

function set_wof_status(frm, status) {
	frappe.call({
		method: `${WOF_API}.update_wof_status`,
		args: { name: frm.doc.name, status },
		freeze: true,
		callback: () => frm.reload_doc(),
	});
}

function make_wof_payment(frm) {
	frappe.call({
		method: `${WOF_API}.make_payment_entry`,
		args: { source_name: frm.doc.name },
		freeze: true,
		callback(r) {
			if (!r.message) return;
			const doclist = frappe.model.sync(r.message);
			frappe.set_route("Form", doclist[0].doctype, doclist[0].name);
		},
	});
}
