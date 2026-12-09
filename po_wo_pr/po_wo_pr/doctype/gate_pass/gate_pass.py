# Copyright (c) 2026, Hybrowlabs and contributors
# For license information, please see license.txt

from frappe.model.document import Document


class GatePass(Document):
	def __setup__(self):
		# Keep blank times when Frappe merges new-document defaults during insert.
		self.dont_update_if_missing.extend(("from_time", "to_time", "out_time", "in_time"))
