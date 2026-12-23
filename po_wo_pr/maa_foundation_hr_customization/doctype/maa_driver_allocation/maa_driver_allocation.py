import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import get_time, getdate, now_datetime, today, add_days
from datetime import datetime, time, timedelta


OPEN_TIME = time(6, 0)
CLOSE_TIME = time(21, 0)
START_GRACE = timedelta(minutes=30)   # a new booking may start up to 30 min ago (the current half hour)

def fmt_time(t):
    return get_time(t).strftime("%I:%M %p").lstrip("0")   # 06:00:00 -> 6:00 AM


def free_window(b):
    """(free_from, free_to) as time objects, or None if the booking has no free window."""
    if b.get("free_from") and b.get("free_to"):
        return get_time(b.free_from), get_time(b.free_to)
    return None


def to_minute(t):
    """Time without seconds; bookings work in hours and minutes only."""
    return get_time(t).replace(second=0, microsecond=0)


def moment(b, t):
    """Date and time of a booking as one datetime, e.g. its start or end."""
    return datetime.combine(getdate(b.allocation_date), get_time(t))


def fits_in_free_window(inner, outer):
    """True if booking `inner` lies completely inside the free window of booking `outer`."""
    win = free_window(outer)
    return bool(win) and win[0] <= get_time(inner.start) and get_time(inner.end) <= win[1]

class MaaDriverAllocation(Document):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Frappe fills every empty Time field with the current time on insert.
        # The free time is optional, so it must stay empty unless the user sets it.
        self.dont_update_if_missing = self.dont_update_if_missing + ["free_from", "free_to"]

    def validate(self):
        self.drop_seconds()
        self.check_not_past()
        self.check_times()
        self.check_free_window()
        self.check_overlap("vehicle")
        self.check_overlap("driver")
        self.check_future()

    def drop_seconds(self):
        for field in ("start", "end", "free_from", "free_to"):
            if self.get(field):
                self.set(field, to_minute(self.get(field)).strftime("%H:%M:%S"))

    def check_times(self):
        start, end = get_time(self.start), get_time(self.end)
        if start >= end:
            frappe.throw(_("End time must be after start time"))
        if start < OPEN_TIME or end > CLOSE_TIME:
            frappe.throw(_("Bookings are only allowed between 6:00 AM and 9:00 PM"))

    def check_free_window(self):
        if not self.free_from and not self.free_to:
            return
        if not (self.free_from and self.free_to):
            frappe.throw(_("Set both Free From and Free To, or leave both empty"))
        free_from, free_to = get_time(self.free_from), get_time(self.free_to)
        if free_from >= free_to:
            frappe.throw(_("Free To must be after Free From"))
        if free_from <= get_time(self.start) or free_to >= get_time(self.end):
            frappe.throw(_("The free time must be inside the booking, between {0} and {1}").format(
                fmt_time(self.start), fmt_time(self.end)))

    def check_future(self):
        booking_date = getdate(self.allocation_date)
        today_date = getdate(today())
        last_allowed_date = add_days(today_date, 2)

        if booking_date > last_allowed_date:
            frappe.throw(_("Bookings are allowed only for the next 3 days, including today"))

    def check_not_past(self):
        now = now_datetime()

        if not self.is_new():
            old = self.get_doc_before_save()   # the saved version, not the edited one
            if old and moment(old, old.end) <= now:
                frappe.throw(_("This booking has already ended and cannot be modified"))
            if old and to_minute(old.start) == to_minute(self.start) and getdate(old.allocation_date) == getdate(self.allocation_date):
                return   # start unchanged: an ongoing trip can still be extended or edited

        if moment(self, self.start) < now - START_GRACE:
            frappe.throw(_("Cannot book a time that has already passed"))

    def on_trash(self):
        if moment(self, self.end) <= now_datetime():
            frappe.throw(_("This booking has already ended and cannot be deleted"))

    def check_overlap(self, field):
        value = self.get(field)
        if not value:
            return

        overlapping = frappe.get_all(
            "Maa Driver Allocation",
            filters={
                field: value,
                "allocation_date": self.allocation_date,
                "name": ["!=", self.name],
                "start": ["<", self.end],
                "end": [">", self.start],
            },
            fields=["start", "end", "employee", "free_from", "free_to"],
        )
        # A time overlap is fine when one booking sits fully inside the other's free window
        clash = [c for c in overlapping
                 if not fits_in_free_window(self, c) and not fits_in_free_window(c, self)]
        if not clash:
            return
        c = clash[0]

        if field == "driver":
            what = _("driver")
            who = frappe.db.get_value("Driver", value, "full_name") or value
        else:
            what = _("vehicle")
            who = frappe.db.get_value("Vehicle", value, "model") or value
        booker = frappe.db.get_value("Employee", c.employee, "employee_name") or c.employee

        free = ""
        if free_window(c):
            free = _(" (free only from {0} to {1})").format(fmt_time(c.free_from), fmt_time(c.free_to))
        frappe.throw(
            _("{0} is already booked from {1} to {2}{3} by {4}. Please choose a different time or a different {5}.").format(
                who, fmt_time(c.start), fmt_time(c.end), free, booker, what
            ),
            title=_("Slot not available"),
        )