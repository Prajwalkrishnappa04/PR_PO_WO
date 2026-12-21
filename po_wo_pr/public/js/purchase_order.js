frappe.ui.form.on("Purchase Order Item", {
    item_code(frm, cdt, cdn) {
        refresh_stock_balance(frm, cdt, cdn);

        const row = locals[cdt][cdn];
        if (!row.item_code || !frm.doc.supplier) return;
        if (!frm.is_new() && !row.name.startsWith("new-")) return;
        frappe.call({
            method: "po_wo_pr.api.setup.get_last_ordered_rate",
            args: { item_code: row.item_code, supplier: frm.doc.supplier },
            callback(r) {
                frappe.model.set_value(cdt, cdn, "custom_last_ordered_rate", r.message || 0);
            }
        });
    },

    warehouse(frm, cdt, cdn) {
        refresh_stock_balance(frm, cdt, cdn);
    },

    material_request(frm, cdt, cdn) {
        const row = locals[cdt][cdn];
        if (row.material_request) {
            frappe.db.get_value(
                "Material Request",
                row.material_request,
                "schedule_date"
            ).then(r => {
                if (r.message && r.message.schedule_date) {
                    frm.set_value("schedule_date", r.message.schedule_date);
                }
            });
        }
    }
});

function refresh_all_stock_balances(frm) {
    (frm.doc.items || []).forEach(row => {
        refresh_stock_balance(frm, row.doctype, row.name);
    });
}

function refresh_stock_balance(frm, cdt, cdn) {
    update_stock_balance(frm, cdt, cdn);
    setTimeout(() => update_stock_balance(frm, cdt, cdn), 500);
}

function update_stock_balance(frm, cdt, cdn) {
    const row = locals[cdt][cdn];

    if (frm.doc.docstatus === 1) return;

    if (!row || !row.item_code) {
        frappe.model.set_value(cdt, cdn, "custom_stock_balance_qty", 0);
        return;
    }

    frappe.call({
        method: "po_wo_pr.api.setup.get_item_stock_balance",
        args: {
            item_code: row.item_code,
            warehouse: row.warehouse || frm.doc.set_warehouse,
            company: frm.doc.company
        },
        callback(r) {
            frappe.model.set_value(cdt, cdn, "custom_stock_balance_qty", flt(r.message));
        }
    });
}

function render_po_comparison(frm, data) {
    const field = frm.fields_dict.custom_custom_table;

    if (!field) {
        console.warn("HTML field custom_custom_table not found");
        return;
    }

    const items = data.items || {};
    const supplierSet = new Set(data.suppliers || []);

    Object.values(items).forEach(item => {
        Object.keys(item.suppliers || {}).forEach(supplier => supplierSet.add(supplier));
    });

    const allSuppliers = Array.from(supplierSet);

    if (!Object.keys(items).length) {
        field.$wrapper.html(
            "<p class='text-muted'>No items found in this Purchase Order.</p>"
        );
        return;
    }

    if (!allSuppliers.length) {
        field.$wrapper.html(
            "<p class='text-muted'>No supplier found for comparison.</p>"
        );
        return;
    }

    let html = `
        <style>
            .po-comparison-container {
                margin-top: 15px;
                overflow-x: auto;
            }

            .po-table {
                width: 100%;
                border-collapse: collapse;
                min-width: 820px;
                font-size: 13px;
            }

            .po-table th,
            .po-table td {
                border: 1px solid #d1d8dd;
                padding: 8px 10px;
                text-align: left;
                white-space: nowrap;
                vertical-align: middle;
            }

            .po-table th {
                background: #f7f7f7;
                font-weight: 600;
                color: #36414c;
                text-align: center;
            }

            .po-table td.item-cell {
                text-align: left;
                font-weight: 500;
                color: #1f272e;
            }

            .po-table td.supplier-cell {
                text-align: left;
                color: #36414c;
            }

            .po-table td.uom-cell,
            .po-table td.qty-cell,
            .po-table td.no-cell {
                text-align: center;
                color: #36414c;
            }

            .po-table td.rate-cell,
            .po-table td.discount-cell,
            .po-table td.amount-cell {
                text-align: right;
            }

            .po-table tbody tr:nth-child(even) {
                background: #fafbfc;
            }

            .po-table tbody tr:hover {
                background: #f0f4f7;
            }

            .no-quote {
                color: #999;
                font-style: italic;
                text-align: center !important;
            }

            .po-table-header {
                display: flex;
                align-items: center;
                margin-bottom: 10px;
            }

            .po-table-header h5 {
                margin: 0;
                color: #36414c;
            }

            .supplier-count {
                margin-left: 10px;
                font-size: 12px;
                color: #6c7680;
            }

            .po-item-start td {
                border-top: 2px solid #c7d0d9;
            }

            .po-selected-supplier {
                background: #eef8f1;
                font-weight: 600;
            }
        </style>

        <div class="po-comparison-container">
            <div class="po-table-header">
                <h5>Purchase Order Item Comparison</h5>
                <span class="supplier-count">(${allSuppliers.length} Supplier)</span>
            </div>

            <table class="po-table">
                <thead>
                    <tr>
                        <th style="width: 55px;">No.</th>
                        <th style="text-align:left; min-width: 220px;">Item Name</th>
                        <th style="width: 80px;">Qty</th>
                        <th style="width: 90px;">UOM</th>
                        <th style="text-align:left; min-width: 180px;">Supplier</th>
                        <th style="width: 120px;">Rate</th>
                        <th style="width: 110px;">Discount</th>
                        <th style="width: 130px;">Amount</th>
                    </tr>
                </thead>

                <tbody>
    `;

    Object.keys(items).forEach((itemKey, itemIndex) => {
        const item = items[itemKey];
        const supplierRows = allSuppliers.length ? allSuppliers : ["-"];
        const rowspan = supplierRows.length;

        supplierRows.forEach((supplier, supplierIndex) => {
            let supplierData = item.suppliers ? item.suppliers[supplier] : null;
            let rate = supplierData ? Number(supplierData.rate || 0) : 0;
            let discountPercentage = supplierData ? Number(supplierData.discount_percentage || 0) : 0;
            let discountAmount = supplierData ? Number(supplierData.discount_amount || 0) : 0;
            let amount = supplierData ? Number(supplierData.amount || 0) : 0;
            let discountDisplay = "-";
            let rowClasses = [];

            if (discountPercentage > 0) {
                discountDisplay = `${discountPercentage}%`;
            } else if (discountAmount > 0) {
                discountDisplay = frappe.format(discountAmount, {
                    fieldtype: "Currency"
                });
            }

            if (supplierIndex === 0) {
                rowClasses.push("po-item-start");
            }

            if (supplier === frm.doc.supplier) {
                rowClasses.push("po-selected-supplier");
            }

            html += `
                <tr class="${rowClasses.join(" ")}">
            `;

            if (supplierIndex === 0) {
                html += `
                    <td class="no-cell" rowspan="${rowspan}">
                        ${itemIndex + 1}
                    </td>

                    <td class="item-cell" rowspan="${rowspan}">
                        ${frappe.utils.escape_html(item.item_name || item.item_code || itemKey)}
                    </td>

                    <td class="qty-cell" rowspan="${rowspan}">
                        ${item.qty || "-"}
                    </td>

                    <td class="uom-cell" rowspan="${rowspan}">
                        ${item.uom || "-"}
                    </td>
                `;
            }

            html += `
                    <td class="supplier-cell">
                        ${supplier !== "-" ? frappe.utils.escape_html(supplier) : "-"}
                    </td>

                    <td class="${rate ? "rate-cell" : "no-quote"}">
                        ${rate ? frappe.format(rate, { fieldtype: "Currency" }) : "-"}
                    </td>

                    <td class="${discountDisplay !== "-" ? "discount-cell" : "no-quote"}">
                        ${discountDisplay}
                    </td>

                    <td class="${amount ? "amount-cell" : "no-quote"}">
                        ${amount ? frappe.format(amount, { fieldtype: "Currency" }) : "-"}
                    </td>
                </tr>
            `;
        });
    });

    html += `
                </tbody>
            </table>
        </div>
    `;

    field.$wrapper.html(html);
}

frappe.ui.form.on("Purchase Order", {
    onload_post_render: function (frm) {
        if (frm.is_new()) {
            // Clear both template link and text area field
            frm.set_value('tc_name', '');
            frm.set_value('terms', '');
        }
    },
    tc_name: function (frm) {
        // If system fetches a default template during setup of new form, clear it immediately
        if (frm.is_new() && !frm.doc.__user_changed_terms) {
            frm.set_value('tc_name', '');
            frm.set_value('terms', '');
        }
    },
    terms: function (frm) {
        // Flag to allow typing if user manually enters terms before saving
        if (frm.is_new() && frm.doc.terms) {
            frm.doc.__user_changed_terms = true;
        }
    },

    naming_series(frm) {
        toggle_no_of_service_field(frm);
        toggle_print_format_field(frm);
    },

    refresh(frm) {
        frm.toggle_display("column_break5", false);
        toggle_print_format_field(frm);
        refresh_all_stock_balances(frm);
        toggle_no_of_service_field(frm);

        if (frm.doc.select_print_format) {
            frm.meta.default_print_format = frm.doc.select_print_format;
        }

        if (!frm.is_new()) {
            frappe.call({
                method: "po_wo_pr.api.setup.get_purchase_order_rfq_supplier_comparison",
                args: {
                    po_name: frm.doc.name
                },
                callback(r) {
                    render_po_comparison(frm, r.message || {});
                }
            });
        }
    },

    transaction_date(frm) {
        if (frm.doc.transaction_date) {
            let tran = frappe.datetime.str_to_obj(frm.doc.transaction_date);
            let week_later = frappe.datetime.add_days(tran, 7);
            frm.set_value("schedule_date", frappe.datetime.obj_to_str(week_later));
        }
    },

    onload(frm) {
        set_default_branch(frm);

        frm.set_query("custom_term_selection", () => {
            return {
                filters: {
                    disabled: 0
                }
            };
        });

        if (frm.doc.transaction_date && !frm.doc.schedule_date) {
            let tran = frappe.datetime.str_to_obj(frm.doc.transaction_date);
            let week_later = frappe.datetime.add_days(tran, 7);
            frm.set_value("schedule_date", frappe.datetime.obj_to_str(week_later));
        }

        if (frm.is_new()) {
            frm._last_fetched_sq = null;
            fetch_contact_details(frm);
        }
    },

    set_warehouse(frm) {
        refresh_all_stock_balances(frm);
    },

    custom_term_selection(frm) {
        set_terms_from_selection(frm);
    },

    tc_name(frm) {
        // Term Selection wins over the single Terms Template
        if (get_selected_terms(frm).length) {
            setTimeout(() => set_terms_from_selection(frm), 300);
        }
    },

    cost_center(frm) {
        if (!frm.doc.cost_center) {
            frm.allowed_gl_codes = [];
            frm.set_value("custom_gl_code", "");
            set_gl_code_filter(frm);
            return;
        }

        frappe.db.get_doc("Cost Center", frm.doc.cost_center).then(doc => {
            let gl_list = (doc.custom_cost_center_details || [])
                .map(row => row.gl_name)
                .filter(Boolean);

            gl_list = [...new Set(gl_list)];
            frm.allowed_gl_codes = gl_list;

            if (frm.doc.custom_gl_code && !gl_list.includes(frm.doc.custom_gl_code)) {
                frm.set_value("custom_gl_code", "");
            }

            set_gl_code_filter(frm);
        });
    },

    items_add(frm, cdt, cdn) {
        fetch_contact_details(frm);
    },

    items_remove(frm) {
        fetch_contact_details(frm);
    }
});

function toggle_no_of_service_field(frm) {
    const target_series = "MF-WO-SER-.##.-.MFY";

    // Check if the current naming series matches the target
    const is_service_wo = (frm.doc.naming_series === target_series);

    // Toggle read-only state for the child table field 'custom_no_of_service'
    // read_only = false enables the field; read_only = true disables it
    frm.fields_dict["items"].grid.update_docfield_property(
        "custom_no_of_service",
        "read_only",
        !is_service_wo
    );

    // Optional: Reset value to 1 or 0 when disabled
    if (!is_service_wo) {
        (frm.doc.items || []).forEach(row => {
            frappe.model.set_value(row.doctype, row.name, "custom_no_of_service", 1);
        });
    }

    frm.refresh_field("items");
}

function get_selected_terms(frm) {
    const selected = (frm.doc.custom_term_selection || [])
        .map(row => row.terms)
        .filter(Boolean);

    // keep the order of selection, drop duplicates
    return [...new Set(selected)];
}

function set_terms_from_selection(frm) {
    const templates = get_selected_terms(frm);

    if (!templates.length) {
        if (frm.doc.tc_name) {
            // fall back to the single Terms Template, if one is set
            frm.trigger("tc_name");
        } else {
            frm.set_value("terms", "");
        }
        return;
    }

    frappe.call({
        method: "po_wo_pr.api.setup.get_combined_terms",
        args: {
            templates: templates,
            doc: frm.doc
        },
        callback(r) {
            frm.set_value("terms", r.message || "");
        }
    });
}

function set_gl_code_filter(frm) {
    frm.set_query("custom_gl_code", function () {
        if (!frm.allowed_gl_codes || !frm.allowed_gl_codes.length) {
            return {
                filters: [
                    ["Account", "name", "=", ""]
                ]
            };
        }

        return {
            filters: [
                ["Account", "name", "in", frm.allowed_gl_codes]
            ]
        };
    });
}

function set_default_branch(frm) {
    // The server-side `set_default_branch` hook is the authority -- it covers
    // API creation, mappers and imports. This only mirrors the same lookup into
    // the form so the user can see the branch, and override it, while drafting.
    if (!frm.is_new() || frm.doc.custom_branch) {
        return;
    }

    frappe.db.get_value("Employee", { user_id: frappe.session.user }, "branch")
        .then(r => {
            const branch = r && r.message && r.message.branch;

            // re-check: the user may have picked a branch while this was in flight
            if (branch && !frm.doc.custom_branch) {
                frm.set_value("custom_branch", branch);
            }
        });
}

function fetch_contact_details(frm) {
    if (!frm.doc.items || !frm.doc.items.length) return;

    let sq_name = frm.doc.items[0].supplier_quotation;
    let mr_name = frm.doc.items[0].material_request;

    if (sq_name && frm._last_fetched_sq !== sq_name) {
        frm._last_fetched_sq = sq_name;

        frappe.call({
            method: "frappe.client.get_list",
            args: {
                doctype: "MR Contact Person",
                parent: "Supplier Quotation",
                filters: {
                    parent: sq_name,
                    parenttype: "Supplier Quotation"
                },
                fields: ["contact_person"],
                limit_page_length: 0
            },
            callback: function (r) {
                if (r.message && r.message.length) {
                    frm.clear_table("custom_contact_personss");
                    r.message.forEach(function (row) {
                        let child = frm.add_child("custom_contact_personss");
                        child.contact_person = row.contact_person;
                    });
                    frm.refresh_field("custom_contact_personss");
                }
            }
        });

        frappe.db.get_value("Supplier Quotation", sq_name, "custom_contact_numbers")
            .then(r => {
                if (r.message && r.message.custom_contact_numbers) {
                    frm.set_value("custom_contact_numbers", r.message.custom_contact_numbers);
                }
            });
    }

    if (mr_name) {
        frappe.db.get_value("Material Request", mr_name, "custom_person_responsible")
            .then(r => {
                if (r.message && r.message.custom_person_responsible) {
                    frm.set_value("custom_our_enquiry_ref", r.message.custom_person_responsible);
                }
            });
    }
}

function toggle_print_format_field(frm) {
    // Check if naming_series starts with 'MF-WO-SER-'
    if (frm.doc.naming_series && frm.doc.naming_series.startsWith('MF-WO-SER-')) {
        // Change fieldname to 'custom_select_print_format' if your custom field includes the prefix
        frm.toggle_display('select_print_format', true);
    } else {
        frm.toggle_display('select_print_format', false);
    }
}