import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields


def execute():
	# Customizations are synced after patches, so the field has to be created here before the backfill
	create_custom_fields(
		{
			"Payment Request": [
				{
					"fieldname": "custom_party_code",
					"label": "Party Code",
					"fieldtype": "Data",
					"insert_after": "party",
					"hidden": 1,
					"read_only": 1,
					"translatable": 0,
				}
			]
		}
	)

	frappe.db.sql(
		"""
		UPDATE `tabPayment Request` pr
		LEFT JOIN `tabStudent` s ON pr.party_type = 'Student' AND s.name = pr.party
		SET pr.custom_party_code = COALESCE(NULLIF(s.maa_code, ''), pr.party)
		WHERE pr.party IS NOT NULL AND pr.party != ''
		"""
	)
