from frappe import _


def get_data():
	"""Connections tab, laid out like Purchase Order's: Related / Payment / Reference."""
	return {
		"fieldname": "custom_work_order_form",
		"internal_links": {
			"Supplier Quotation": ["items", "supplier_quotation"],
			"Project": "project",
		},
		"transactions": [
			{"label": _("Related"), "items": ["Purchase Receipt", "Purchase Invoice"]},
			{"label": _("Payment"), "items": ["Payment Entry"]},
			{"label": _("Reference"), "items": ["Supplier Quotation", "Project"]},
		],
	}
