"""Add the MRN quantity fields on Purchase Receipt Item.

`custom_total_quantity` (Total Quantity) and `custom_remaining_quantity`
(Remaining Quantity) exist on the UAT site but were never created locally or
shipped in the app, so the PO -> MRN mapping that fills them had nothing to
write into. This patch creates both (idempotent) so the columns exist after
migrate.
"""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields


def execute():
	create_custom_fields(
		{
			"Purchase Receipt Item": [
				{
					"fieldname": "custom_total_quantity",
					"label": "Total Quantity",
					"fieldtype": "Float",
					"insert_after": "rejected_qty",
					"in_list_view": 1,
				},
				{
					"fieldname": "custom_remaining_quantity",
					"label": "Remaining Quantity",
					"fieldtype": "Float",
					"insert_after": "custom_total_quantity",
					"in_list_view": 1,
				},
			]
		},
		ignore_validate=True,
	)
	frappe.clear_cache(doctype="Purchase Receipt Item")
	frappe.db.commit()
