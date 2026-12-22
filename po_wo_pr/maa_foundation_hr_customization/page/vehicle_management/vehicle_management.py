import frappe
from frappe import _
from frappe.utils import formatdate, get_time

from po_wo_pr.maa_foundation_hr_customization.doctype.maa_driver_allocation.maa_driver_allocation import fmt_time


def get_my_employee():
    emp = frappe.db.get_value("Employee", {"user_id": frappe.session.user}, "name")
    if not emp:
        frappe.throw(_("No Employee is linked to your user"))
    return emp


@frappe.whitelist()
def get_day_data(date):
    vehicles = frappe.get_all(
        "Vehicle",
        filters={"location": "Vapi"},
        fields=["name", "license_plate", "model", "custom_default_driver"],
        order_by="license_plate",
    )
    bookings = frappe.get_all(
        "Maa Driver Allocation",
        filters={"allocation_date": date},
        fields=["name", "vehicle", "driver", "employee",
                "start", "end", "free_from", "free_to", "team", "project", "total_passengers", "destination", "source"],
    )

    my_emp = frappe.db.get_value("Employee", {"user_id": frappe.session.user}, "name")
    driver_names = {d.name: d.full_name for d in
                    frappe.get_all("Driver", fields=["name", "full_name"])}

    for v in vehicles:
        v["default_driver_name"] = driver_names.get(v.custom_default_driver)

    emp_ids = list({b.employee for b in bookings if b.employee})
    emp_names = {e.name: e.employee_name for e in frappe.get_all(
        "Employee", filters={"name": ["in", emp_ids]},
        fields=["name", "employee_name"])} if emp_ids else {}

    proj_ids = list({b.project for b in bookings if b.project})
    proj_names = {p.name: p.project_name for p in frappe.get_all(
        "Maa Project", filters={"name": ["in", proj_ids]},
        fields=["name", "project_name"])} if proj_ids else {}

    for b in bookings:
        b["is_mine"] = (b.employee == my_emp)
        b["driver_name"] = driver_names.get(b.driver)
        b["employee_name"] = emp_names.get(b.employee)
        b["project_name"] = proj_names.get(b.project)
        b["start"] = get_time(b.start).strftime("%H:%M:%S")
        b["end"] = get_time(b.end).strftime("%H:%M:%S")
        for f in ("free_from", "free_to"):
            b[f] = get_time(b[f]).strftime("%H:%M:%S") if b[f] else None
    return {"vehicles": vehicles, "bookings": bookings}


def whatsapp_payload(doc, heading):
    """Driver's phone (with country code) and the WhatsApp text for this booking."""
    veh = frappe.db.get_value("Vehicle", doc.vehicle, ["model", "license_plate"], as_dict=True) or frappe._dict()
    phone = frappe.db.get_value("Driver", doc.driver, "cell_number") or ""
    phone = "".join(c for c in phone if c.isdigit())
    if len(phone) == 10:
        phone = "91" + phone   # wa.me needs the country code
    booked_by = frappe.db.get_value("Employee", doc.employee, "employee_name") or doc.employee

    lines = [
        f"*{heading}*",
        f"Vehicle: {veh.model or doc.vehicle} ({veh.license_plate or '-'})",
        f"Team: {doc.team or '-'}",
        f"Date: {formatdate(doc.allocation_date)}",
        f"Time: {fmt_time(doc.start)} - {fmt_time(doc.end)}",
    ]
    if doc.free_from and doc.free_to:
        lines.append(f"Free: {fmt_time(doc.free_from)} - {fmt_time(doc.free_to)}")
    lines += [
        f"Destination: {doc.destination or '-'}",
        f"Booked by: {booked_by}",
    ]
    message = "\n".join(lines)
    return {"name": doc.name, "phone": phone, "message": message}


@frappe.whitelist()
def book(vehicle, driver, allocation_date, start, end, project,
         free_from=None, free_to=None, team=None, total_passengers=None, destination=None, source=None):
    doc = frappe.get_doc({
        "doctype": "Maa Driver Allocation",
        "employee": get_my_employee(),
        "vehicle": vehicle,
        "driver": driver,
        "allocation_date": allocation_date,
        "start": start,
        "end": end,
        "free_from": free_from or None,
        "free_to": free_to or None,
        "team": team,
        "project": project,
        "total_passengers": total_passengers,
        "destination": destination,
        "source": source or "Maa Foundation",
    })
    doc.insert()
    return whatsapp_payload(doc, "New Booking")


@frappe.whitelist()
def delete_booking(name):
    doc = frappe.get_doc("Maa Driver Allocation", name)
    if doc.employee != get_my_employee():
        frappe.throw(_("Only the creator can delete this booking"))
    payload = whatsapp_payload(doc, "Booking Cancelled")   # build before the record is gone
    frappe.delete_doc("Maa Driver Allocation", name, ignore_permissions=True)
    return payload


@frappe.whitelist()
def transfer(name, new_employee):
    doc = frappe.get_doc("Maa Driver Allocation", name)
    if doc.employee != get_my_employee():
        frappe.throw(_("Only the current owner can transfer this booking"))
    if not frappe.db.exists("Employee", new_employee):
        frappe.throw(_("Employee {0} not found").format(new_employee))
    doc.employee = new_employee
    doc.flags.ignore_permissions = True
    doc.save()


# fields that appear in the WhatsApp message; an edit that changes none of them sends nothing
MESSAGE_FIELDS = ("start", "end", "free_from", "free_to", "driver", "team", "destination")


def _norm(field, value):
    if field in ("start", "end", "free_from", "free_to"):
        return get_time(value).strftime("%H:%M") if value else None
    return value or None


@frappe.whitelist()
def edit_booking(name, start, end, driver, project, free_from=None, free_to=None, team=None, total_passengers=None,
                 destination=None, source=None):
    doc = frappe.get_doc("Maa Driver Allocation", name)
    if doc.employee != get_my_employee():
        frappe.throw(_("Only the creator can edit this booking"))
    old = frappe._dict(doc.as_dict())   # snapshot, for the old driver's message
    doc.start = start
    doc.end = end
    doc.free_from = free_from or None
    doc.free_to = free_to or None
    doc.driver = driver
    doc.team = team
    doc.project = project
    doc.total_passengers = total_passengers
    doc.destination = destination
    doc.source = source
    doc.flags.ignore_permissions = True
    doc.save()  # runs validate() -> overlap check

    messages = []
    if old.driver != doc.driver:
        # the old driver must know the trip is no longer theirs; for the new driver it is a new trip
        messages.append(whatsapp_payload(old, "Booking Cancelled (assigned to another driver)"))
        messages.append(whatsapp_payload(doc, "New Booking"))
    elif any(_norm(f, old.get(f)) != _norm(f, doc.get(f)) for f in MESSAGE_FIELDS):
        messages.append(whatsapp_payload(doc, "Booking Updated"))
    return {"name": doc.name, "messages": messages}
