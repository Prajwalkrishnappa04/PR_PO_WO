import frappe
from dateutil.relativedelta import relativedelta
from frappe.utils import getdate, today


def update_experience_daily():
	"""Keep the stored Maa Foundation Experience current, so opening the form shows today's value."""
	current_date = getdate(today())
	for emp in frappe.get_all(
		"Employee",
		filters={"date_of_joining": ["is", "set"]},
		fields=["name", "date_of_joining", "custom_maa_foundation_experience"],
	):
		diff = relativedelta(current_date, getdate(emp.date_of_joining))
		experience = f"{diff.years}year {diff.months}month, {diff.days}days"
		if experience != emp.custom_maa_foundation_experience:
			frappe.db.set_value(
				"Employee",
				emp.name,
				"custom_maa_foundation_experience",
				experience,
				update_modified=False,
			)
