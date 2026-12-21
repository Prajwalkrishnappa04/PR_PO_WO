frappe.ui.form.on("Request for Quotation", {
    setup(frm) {
        set_email_template_mandatory(frm);
    },

    onload(frm) {
        set_email_template_mandatory(frm);

        frm.set_query("custom_term_selection", () => {
            return {
                filters: {
                    disabled: 0
                }
            };
        });

        frm.set_query("email_template", () => {
            return {
                filters: [
                    ["Email Template", "name", "like", "%Request for Quotation%"]
                ]
            };
        });

        if (frm.is_new()) {
            frm._last_fetched_mr = null;
            fetch_contact_details(frm);
        }
    },

    items_add(frm) {
        fetch_contact_details(frm);
    },

    items_remove(frm) {
        fetch_contact_details(frm);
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

    refresh(frm) {
        frm.toggle_display("printing_settings", false);
        set_email_template_mandatory(frm);
        setup_supplier_print_button(frm);

        if (!frm.doc.name) return;

        frappe.call({
            method: "po_wo_pr.api.request_for_quotation_data.get_supplier_quotation_comparison",
            args: {
                rfq_name: frm.doc.name
            },
            callback(r) {
                render_comparison(frm, r.message || {});
            }
        });

        frappe.call({
            method: "po_wo_pr.api.request_for_quotation_data.get_any_supplier_qs",
            args: { rfq_name: frm.doc.name },
            callback: function (r) {
                let has_sq = r.message && r.message != 0 ? true : false;
                console.log("has_sq:", has_sq);

                setTimeout(function () {
                    // Exact selector based on your DOM structure
                    let $tab = $(frm.wrapper)
                        .find('button.nav-link[data-fieldname="custom_tab_2"]')
                        .closest('li.nav-item');

                    console.log("tab li found:", $tab.length); // must be 1

                    if (!has_sq) {
                        $tab.hide();
                    } else {
                        $tab.show();
                    }
                }, 500);
            }
        });

        let $field = frm.fields_dict['custom_quotation_required_by'].$input;
        let observer = null;

        $field.on('focus click', function () {
            // Watch the DOM for changes when the datepicker opens or changes months
            if (observer) observer.disconnect();

            observer = new MutationObserver(() => {
                disablePastCells();
            });

            // Observe the document body for dynamic datepicker injections
            observer.observe(document.body, { childList: true, subtree: true });
        });

        // Clean up observer when leaving the form or closing
        frm.on('unload', () => {
            if (observer) observer.disconnect();
        });
    }
});

function disablePastCells() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    document.querySelectorAll('.datepicker--cell.datepicker--cell-day').forEach(cell => {
        let year = parseInt(cell.getAttribute('data-year'));
        let month = parseInt(cell.getAttribute('data-month'));
        let day = parseInt(cell.getAttribute('data-date'));

        if (!isNaN(year) && !isNaN(month) && !isNaN(day)) {
            let cellDate = new Date(year, month, day);

            if (cellDate < today) {
                if (!cell.classList.contains('-disabled-')) {
                    cell.classList.add('-disabled-');
                }
            }
        }
    });
}

frappe.ui.form.on("Request for Quotation Supplier", {
    send_email(frm) {
        set_email_template_mandatory(frm);
    },

    suppliers_remove(frm) {
        set_email_template_mandatory(frm);
    },

    custom_print(frm, cdt, cdn) {
        open_supplier_print(frm, locals[cdt][cdn]);
    }
});

const RFQ_SUPPLIER_DT = "Request for Quotation Supplier";
function open_supplier_print(frm, row) {
    if (frm.is_new()) {
        frappe.msgprint(__("Please save the document before printing."));
        return;
    }
    if (!frm.doc.name || !row || !row.supplier) return;

    const url = frappe.urllib.get_full_url(
        "/printview?" +
        new URLSearchParams({
            doctype: frm.doc.doctype,
            name: frm.doc.name,
            format: "MF RFQ P.Format",
            supplier: row.supplier,
            letterhead: frm.doc.letter_head || "",
            no_letterhead: frm.doc.letter_head ? 0 : 1
        }).toString()
    );
    const print_window = window.open(url, "_blank");

    if (!print_window) {
        frappe.msgprint(__("Please enable pop-ups"));
    }
}

// Frappe renders Button fields only in the editable row; in static rows
// (after save / submit) the cell is empty. Format it as a real button.
function supplier_print_formatter() {
    return `<button type="button" class="btn btn-xs btn-default rfq-supplier-print">${__("Print")}</button>`;
}

function setup_supplier_print_button(frm) {
    const grid = frm.fields_dict.suppliers && frm.fields_dict.suppliers.grid;
    if (!grid) return;

    // every docfield object the grid may format from: the doctype meta,
    // the grid's own copy, and the per-row copies
    const dfs = [
        (frappe.meta.docfield_map[RFQ_SUPPLIER_DT] || {}).custom_print,
        grid.get_docfield("custom_print"),
        (grid.docfields || []).find(df => df.fieldname === "custom_print"),
        ...(grid.grid_rows || []).map(gr =>
            (gr.docfields || []).find(df => df.fieldname === "custom_print")
        )
    ];
    let changed = false;
    new Set(dfs.filter(Boolean)).forEach(df => {
        if (df.formatter !== supplier_print_formatter) {
            df.formatter = supplier_print_formatter;
            changed = true;
        }
    });
    if (changed) grid.refresh();

    if (grid._rfq_print_bound) return;
    grid._rfq_print_bound = true;
    grid.wrapper.addClass("rfq-suppliers").append(`
        <style>
            .rfq-suppliers .grid-static-col[data-fieldname="custom_print"] button {
                background-color: var(--blue-700);
                color: white;
            }
            .rfq-suppliers .grid-static-col[data-fieldname="custom_print"] button:hover {
                background-color: var(--blue-800);
            }
        </style>
    `);

    // capture phase: runs before the column's click handler that would
    // switch the row into edit mode
    grid.wrapper[0].addEventListener("click", event => {
        const btn = event.target.closest(".rfq-supplier-print");
        if (!btn) return;
        event.preventDefault();
        event.stopPropagation();

        const docname = btn.closest(".grid-row").getAttribute("data-name");
        open_supplier_print(frm, locals[RFQ_SUPPLIER_DT][docname]);
    }, true);
}

function set_email_template_mandatory(frm) {
    const email_template_required = (frm.doc.suppliers || []).some(row => cint(row.send_email));

    frm.set_df_property("email_template", "reqd", email_template_required ? 1 : 0);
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

// Pulls the contact numbers text from the Material Request the first item row
// came from. Runs once per Material Request -- the guard keeps repeated
// items_add events from re-fetching the same values.
function fetch_contact_details(frm) {
    if (!frm.doc.items || !frm.doc.items.length) return;
    const mr_name = frm.doc.items[0].material_request;
    if (!mr_name) return;
    if (frm._last_fetched_mr === mr_name) return;
    frm._last_fetched_mr = mr_name;
    frappe.db
        .get_value("Material Request", mr_name, "custom_contact_numbers")
        .then((r) => {
            const numbers = r.message && r.message.custom_contact_numbers;
            if (numbers) {
                frm.set_value("custom_contact_numbers", numbers);
            }
        });
}

function adapt_rfq_data_to_po_shape(data) {
    const items = data.items || data;
    const suppliers = data.suppliers || [];

    const adaptedItems = {};

    Object.keys(items).forEach(itemKey => {
        const row = items[itemKey];
        const rates = row.rates || {};

        const supplierMap = {};
        Object.keys(rates).forEach(supplier => {
            const rate = Number(rates[supplier] || 0);
            supplierMap[supplier] = {
                rate: rate,
                discount_percentage: 0,
                discount_amount: 0,
                amount: 0
            };
        });

        adaptedItems[itemKey] = {
            item_name: row.item_name || itemKey,
            item_code: row.item_code || itemKey,
            qty: row.qty || "-",
            uom: row.uom || "-",
            suppliers: supplierMap
        };
    });

    const supplierSet = new Set(suppliers);
    Object.values(adaptedItems).forEach(item => {
        Object.keys(item.suppliers).forEach(s => supplierSet.add(s));
    });

    return {
        items: adaptedItems,
        suppliers: Array.from(supplierSet)
    };
}

function render_comparison(frm, data) {
    const field = frm.fields_dict.custom_compare;

    if (!field) {
        console.warn("HTML field custom_compare not found");
        return;
    }

    const adapted = adapt_rfq_data_to_po_shape(data);
    const items = adapted.items;
    const allSuppliers = adapted.suppliers;

    if (!Object.keys(items).length) {
        field.$wrapper.html(
            "<p class='text-muted'>No items found in this Request for Quotation.</p>"
        );
        return;
    }

    if (!allSuppliers.length) {
        field.$wrapper.html(
            "<p class='text-muted'>No Suppliers found for comparison.</p>"
        );
        return;
    }

    const bestRateByItem = {};
    Object.keys(items).forEach(itemKey => {
        const supplierData = items[itemKey].suppliers || {};
        const numericRates = Object.values(supplierData)
            .map(s => s.rate)
            .filter(r => typeof r === "number" && r > 0);
        bestRateByItem[itemKey] = numericRates.length ? Math.min(...numericRates) : null;
    });

    let html = `
        <style>
            .rfq-comparison-container {
                margin-top: 15px;
                overflow-x: auto;
            }

            .rfq-table {
                width: 100%;
                border-collapse: collapse;
                min-width: 820px;
                font-size: 13px;
            }

            .rfq-table th,
            .rfq-table td {
                border: 1px solid #d1d8dd;
                padding: 8px 10px;
                text-align: left;
                white-space: nowrap;
                vertical-align: middle;
            }

            .rfq-table th {
                background: #f7f7f7;
                font-weight: 600;
                color: #36414c;
                text-align: center;
            }

            .rfq-table td.item-cell {
                text-align: left;
                font-weight: 500;
                color: #1f272e;
            }

            .rfq-table td.supplier-cell {
                text-align: left;
                color: #36414c;
            }

            .rfq-table td.uom-cell,
            .rfq-table td.qty-cell,
            .rfq-table td.no-cell {
                text-align: center;
                color: #36414c;
            }

            .rfq-table td.rate-cell,
            .rfq-table td.discount-cell,
            .rfq-table td.amount-cell {
                text-align: right;
            }

            .rfq-table tbody tr:nth-child(even) {
                background: #fafbfc;
            }

            .rfq-table tbody tr:hover {
                background: #f0f4f7;
            }

            .no-quote {
                color: #999;
                font-style: italic;
                text-align: center !important;
            }

            .rfq-table-header {
                display: flex;
                align-items: center;
                margin-bottom: 10px;
            }

            .rfq-table-header h5 {
                margin: 0;
                color: #36414c;
            }

            .supplier-count {
                margin-left: 10px;
                font-size: 12px;
                color: #6c7680;
            }

            .rfq-item-start td {
                border-top: 2px solid #c7d0d9;
            }

            .rfq-best-rate {
                background: #d4edda !important;
                font-weight: bold;
                color: #155724;
            }
        </style>

        <div class="rfq-comparison-container">
            <div class="rfq-table-header">
                <h5>Supplier Quotation Comparison</h5>
                <span class="supplier-count">(${allSuppliers.length} Supplier)</span>
            </div>

            <table class="rfq-table">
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
        const bestRate = bestRateByItem[itemKey];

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
                rowClasses.push("rfq-item-start");
            }

            if (rate > 0 && bestRate !== null && rate === bestRate) {
                rowClasses.push("rfq-best-rate");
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