const API = "po_wo_pr.maa_foundation_hr_customization.page.vehicle_management.vehicle_management.";
const START_HOUR = 6, END_HOUR = 21, STEP = 30; // 6 AM to 9 PM, minutes per cell

// Look and size, change here only
const CELL_W = 56, CELL_H = 56;            // px
const VEHICLE_COL_W = 220;

const HEAD_BG = "#1e293b", HEAD_FG = "#f8fafc";   // dark slate header
const VEH_BG = "#e0e7ff", VEH_FG = "#1e1b4b";     // light indigo vehicle column
const VEH_ACCENT = "#6366f1";                     // accent bar on the vehicle column
const LINE = "#e2e8f0", HOUR_LINE = "#94a3b8";    // soft lines, stronger on the hour
const ROW_A = "#ffffff", ROW_B = "#f1f5f9";       // zebra rows
const HOVER_BG = "#dbeafe";
const MINE_BG = "#2563eb", OTHER_BG = "#ea580c";  // blue = yours, orange = others
const WINDOW_BG = "#eceff3";                      // inside of the free-time box, light gray
const TIME_FIELDS = ["start", "end", "free_from", "free_to"];
const INNER_MINE_BG = "#0d9488", INNER_OTHER_BG = "#7c3aed"; // bookings inside free time: teal = yours, violet = others

// one-time CSS for hover + sticky column
if (!document.getElementById("vg-style")) {
  $("<style id='vg-style'>").text(`
    .vg-free:hover { background:${HOVER_BG} !important; }
    .vg-booked:not(.vg-outer):hover { filter:brightness(1.12); }
    .vg-sticky { position:sticky; left:0; z-index:2; }
  `).appendTo("head");
}

frappe.pages["vehicle-management"].on_page_load = function (wrapper) {
  const page = frappe.ui.make_app_page({
    parent: wrapper, title: "Vehicle Allocation", single_column: true,
  });
  new VehicleGrid(page);
};

class VehicleGrid {
  constructor(page) {
    this.page = page;
    this.bookings = [];
    this.vehicle_names = {};
    this.date_field = page.add_field({
      fieldname: "date", label: "Date", fieldtype: "Date",
      default: frappe.datetime.get_today(),
      change: () => this.load(),
    });
    this.body = $('<div style="overflow-x:auto"></div>').appendTo(page.main);

    // stopPropagation: a free slot or inner booking sits inside the outer booking's cell
    this.body.on("click", ".vg-free", (e) => {
      e.stopPropagation();
      const t = $(e.currentTarget);
      this.book_dialog(t.data("vehicle"), Number(t.data("min")), Number(t.data("end")), t.data("driver"));
    });
    this.body.on("click", ".vg-booked", (e) => {
      e.stopPropagation();
      this.booking_dialog($(e.currentTarget).data("booking"));
    });

    this.load();
  }

  load() {
    const date = this.date_field.get_value();
    if (!date) return;
    frappe.call({
      method: API + "get_day_data",
      args: { date },
      callback: (r) => this.render(r.message),
    });
  }

  to_min(t) {                     // "09:30:00" -> 570
    const [h, m] = t.split(":");
    return Number(h) * 60 + Number(m);
  }

  min_to_time(m) {
    const p = (n) => String(n).padStart(2, "0");
    return `${p(Math.floor(m / 60))}:${p(m % 60)}:00`;
  }

  fmt(t) {                        // "13:30:00" -> "1:30 PM" (no seconds anywhere on screen)
    if (!t) return "";
    const m = this.to_min(t), h = Math.floor(m / 60);
    return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  }

  // Typed time -> "HH:MM:00", or null if it is not a time.
  // Accepts 9, 930, 9:30, 13:30, 1:30 PM. Bookings run 6 AM to 9 PM, so 1 to 5 without AM/PM means PM.
  parse_time(text) {
    const t = String(text).trim().toLowerCase()
      .match(/^(\d{1,2})(?:[:. ]?(\d{2}))?\s*(?:([ap])\.?(?:m\.?)?)?$/);
    if (!t) return null;
    let h = Number(t[1]);
    const m = Number(t[2] || 0);
    if (t[3]) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (t[3] === "p" ? 12 : 0);
    } else if (h >= 1 && h <= 5) {
      h += 12;
    }
    return h > 23 || m > 59 ? null : this.min_to_time(h * 60 + m);
  }

  // Plain text box for a time, hours and minutes only
  time_field(fieldname, label, opts = {}) {
    return { fieldname, label, fieldtype: "Data", placeholder: __("e.g. 9:30 AM or 13:30"), ...opts,
      default: this.fmt(opts.default) };
  }

  // On leaving a time box, show how the typed text was understood (1330 -> 1:30 PM)
  setup_time_fields(d) {
    TIME_FIELDS.forEach((name) => {
      const f = d.get_field(name);
      f.$wrapper.on("focusout", "input", () => {
        const time = this.parse_time(f.$input.val());
        if (time) f.set_value(this.fmt(time));
      });
    });
  }

  // Dialog values with the typed times converted for the server; null (with a message) if one is not a time
  read_times(d, values) {
    const out = { ...values }, bad = [];
    TIME_FIELDS.forEach((name) => {
      if (!out[name]) return;
      const time = this.parse_time(out[name]);
      if (time) out[name] = time;
      else bad.push(`${d.get_field(name).df.label}: ${frappe.utils.escape_html(out[name])}`);
    });
    if (!bad.length) return out;
    frappe.msgprint({
      title: __("Invalid time"), indicator: "orange",
      message: `${bad.join("<br>")}<br><br>${__("Type hours and minutes, e.g. 9:30 AM or 13:30.")}`,
    });
    return null;
  }

  render({ vehicles, bookings }) {
    this.bookings = bookings;
    this.vehicle_names = Object.fromEntries(vehicles.map((v) => [v.name, v.model || v.name]));
    this.default_drivers = Object.fromEntries(vehicles.map((v) => [v.name, v.custom_default_driver]));
    const e = frappe.utils.escape_html;
    const slots = [];
    for (let m = START_HOUR * 60; m < END_HOUR * 60; m += STEP) slots.push(m);

    const has_window = (b) => b.free_from && b.free_to;
    const fits_in = (x, o) => x !== o && has_window(o) &&
      this.to_min(o.free_from) <= this.to_min(x.start) && this.to_min(x.end) <= this.to_min(o.free_to);
    const window_size = (o) => this.to_min(o.free_to) - this.to_min(o.free_from);
    const line = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    const text = (b) => {
      const driver = b.driver_name || b.driver;
      const sub = [b.project_name || b.project, b.team].filter(Boolean).join(" - ");   // "ABC - Test Team"
      return { driver, sub, title: `${e(driver)} | ${e(sub)} | ${this.fmt(b.start)} - ${this.fmt(b.end)}`,
        html: `<div style="${line}font-size:12px;font-weight:700">${e(driver)}</div>
               ${sub ? `<div style="${line}font-size:11px">${e(sub)}</div>` : ""}` };
    };
    const label = (h) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;
    const th = `background:${HEAD_BG};color:${HEAD_FG};text-align:center;font-size:13px;font-weight:600;padding:10px 0;border:1px solid ${HEAD_BG};border-left:1px solid #475569;`;

    let html = `<table style="border-collapse:collapse;table-layout:fixed;width:max-content">
      <colgroup><col style="width:${VEHICLE_COL_W}px">${slots.map(() => `<col style="width:${CELL_W}px">`).join("")}</colgroup>
      <thead><tr><th class="vg-sticky" style="${th}text-align:left;padding-left:14px">Vehicle</th>`;
    for (let h = START_HOUR; h < END_HOUR; h++)
      html += `<th colspan="${60 / STEP}" style="${th}">${label(h)}</th>`;
    html += "</tr></thead><tbody>";

    vehicles.forEach((v, i) => {
      const rows = bookings.filter((b) => b.vehicle === v.name);
      const rowBg = i % 2 ? ROW_B : ROW_A;
      const line1 = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      const driver = v.default_driver_name || v.custom_default_driver;   // vehicle's default driver, if set
      html += `<tr><td class="vg-sticky" title="${e(v.model || v.name)} - ${e(v.license_plate || "")}${driver ? ` - ${e(driver)}` : ""}" style="background:${VEH_BG};color:${VEH_FG};padding:0 14px;height:${CELL_H}px;line-height:1.3;border-bottom:1px solid #c7d2fe;box-shadow:inset 5px 0 0 ${VEH_ACCENT}">
        <div style="${line1}font-size:14px;font-weight:700">${e(v.model || v.name)}</div>
        ${v.license_plate ? `<div style="${line1}font-size:12px;font-weight:500;opacity:.75">${e(v.license_plate)}</div>` : ""}
        ${driver ? `<div style="${line1}font-size:12px;font-weight:600;color:${VEH_ACCENT}">${e(driver)}</div>` : ""}
      </td>`;

      // bookings that sit inside another booking's free time are drawn inside that booking
      const parent_of = new Map(rows.map((x) => [x.name,
        rows.filter((o) => fits_in(x, o)).sort((a, b) => window_size(a) - window_size(b))[0]]));
      const kids_of = (b) => rows.filter((x) => parent_of.get(x.name) === b);
      const top = kids_of(undefined);
      const from = START_HOUR * 60, to = END_HOUR * 60;

      html += `<td colspan="${slots.length}" style="padding:0;height:${CELL_H}px;border-bottom:1px solid ${LINE}">
        <div style="position:relative;height:${CELL_H}px;background:${rowBg}">
          ${this.free_html(from, to, top, { vehicle: v.name })}
          ${top.map((b) => this.booking_html(b, from, 0, { kids_of, text, vehicle: v.name })).join("")}
        </div></td>`;
      html += "</tr>";
    });

    this.body.html(html + "</tbody></table>");
  }

  // left/width style for a stretch of time, measured from minute `origin`
  span_css(m0, m1, origin) {
    const px = CELL_W / STEP;                                  // px per minute
    return `position:absolute;box-sizing:border-box;left:${(m0 - origin) * px}px;width:${(m1 - m0) * px}px;`;
  }

  // Clickable free time between `from` and `to`, cut at every half hour and around the bookings,
  // so a click always offers a stretch that is really free.
  free_html(from, to, busy, { vehicle, driver = "", title = "" }) {
    const e = frappe.utils.escape_html;
    const cuts = new Set([from, to]);
    for (let m = Math.ceil(from / STEP) * STEP; m < to; m += STEP) cuts.add(m);
    const ranges = busy.map((b) => [this.to_min(b.start), this.to_min(b.end)]);
    ranges.flat().forEach((m) => { if (m > from && m < to) cuts.add(m); });

    const points = [...cuts].sort((a, b) => a - b);
    let html = "";
    for (let i = 0; i + 1 < points.length; i++) {
      const m0 = points[i], m1 = points[i + 1];
      if (ranges.some(([s, t]) => s < m1 && t > m0)) continue;
      // grid lines in the row only, not inside a booking's free time; stronger on the hour
      const border = !driver && m0 % STEP === 0 ? `border-left:1px solid ${m0 % 60 === 0 ? HOUR_LINE : LINE};` : "";
      html += `<div class="vg-free" data-vehicle="${e(vehicle)}" data-min="${m0}" data-end="${m1}"
        ${driver ? `data-driver="${e(driver)}"` : ""} ${title ? `title="${e(title)}"` : ""}
        style="${this.span_css(m0, m1, from)}top:0;bottom:0;cursor:pointer;${border}"></div>`;
    }
    return html;
  }

  // One block for the whole booking, at its exact minutes. Its free time is an outlined box
  // with the free time and the bookings made inside it.
  booking_html(b, origin, depth, ctx) {
    const e = frappe.utils.escape_html;
    const start = this.to_min(b.start), end = this.to_min(b.end);
    const t = ctx.text(b);
    const bg = depth ? (b.is_mine ? INNER_MINE_BG : INNER_OTHER_BG) : (b.is_mine ? MINE_BG : OTHER_BG);
    const label = (m0, m1) =>
      `<div style="${this.span_css(m0, m1, start)}top:0;bottom:0;padding:${depth ? "2px 6px" : "4px 8px"};line-height:1.3;overflow:hidden">${t.html}</div>`;

    let inner = "";
    const has_window = b.free_from && b.free_to;
    if (has_window) {
      const w0 = this.to_min(b.free_from), w1 = this.to_min(b.free_to);
      const kids = ctx.kids_of(b);
      // name before the free time, or after it when there is no room before
      inner = w0 - start < STEP && end - w1 > w0 - start ? label(w1, end) : label(start, w0);
      inner += `<div style="${this.span_css(w0, w1, start)}top:4px;bottom:4px;background:${WINDOW_BG};outline:1px solid #fff">
        ${this.free_html(w0, w1, kids, { vehicle: ctx.vehicle, driver: b.driver, title: __("Free time in {0}'s booking", [t.driver]) })}
        ${kids.map((k) => this.booking_html(k, w0, depth + 1, ctx)).join("")}
      </div>`;
    } else {
      inner = label(start, end);
    }

    return `<div class="vg-booked ${has_window ? "vg-outer" : ""}" data-booking="${e(b.name)}" title="${t.title}"
      style="${this.span_css(start, end, origin)}top:1px;bottom:1px;background:${bg};color:#fff;cursor:pointer;overflow:hidden;
      ${depth ? "border-radius:4px;" : "box-shadow:1px 0 0 #fff;"}">${inner}</div>`;
  }

  book_dialog(vehicle, min, end, driver) {
    const d = new frappe.ui.Dialog({
      title: `Book ${this.vehicle_names[vehicle] || vehicle}`,
      fields: [
        this.time_field("start", "Start", { reqd: 1, default: this.min_to_time(min) }),
        this.time_field("end", "End", { reqd: 1, default: this.min_to_time(end) }),
        this.time_field("free_from", "Free From",
          { description: __("Optional: driver is free in between, e.g. after drop-off") }),
        this.time_field("free_to", "Free To", { description: __("e.g. until pick-up") }),
        { fieldname: "driver", fieldtype: "Link", options: "Driver", label: "Driver", reqd: 1,
          default: driver || this.default_drivers[vehicle] },   // outer booking's driver in free time, else the vehicle's default; editable
        { fieldname: "project", fieldtype: "Link", options: "Maa Project", label: "Project", reqd: 1 },
        { fieldname: "team", fieldtype: "Data", label: "Team" },
        { fieldname: "total_passengers", fieldtype: "Int", label: "Total Passengers" },
        { fieldname: "destination", fieldtype: "Data", label: "Destination" },
        { fieldname: "source", fieldtype: "Data", label: "Source", default: "Maa Foundation" },
      ],
      primary_action_label: "Book",
      primary_action: (values) => {
        const v = this.read_times(d, values);
        if (!v) return;
        frappe.call({
          method: API + "book",
          args: { vehicle, allocation_date: this.date_field.get_value(), ...v },
          callback: (r) => {
            d.hide();
            this.load();
            this.send_whatsapp(r.message);
          },
        });
      },
    });
    this.setup_time_fields(d);
    d.show();
  }

  send_whatsapp({ phone, message }) {   // open WhatsApp to the driver with the booking text
    if (phone) {
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, "_blank");
    } else {
      frappe.show_alert({ message: __("Saved, but the driver has no phone number"), indicator: "orange" });
    }
  }

  // Browsers allow only one pop-up per click, so the first message opens directly
  // and each further one waits for its own button click.
  send_messages(list) {
    if (!list.length) {
      frappe.show_alert({ message: __("Saved. Nothing the driver needs to know changed, so no WhatsApp message."), indicator: "green" });
      return;
    }
    const [first, ...rest] = list;
    this.send_whatsapp(first);
    const next = () => {
      const m = rest.shift();
      if (!m) return;
      const heading = m.message.split("\n")[0].replace(/\*/g, "");
      const d = new frappe.ui.Dialog({
        title: __("Send next WhatsApp message"),
        fields: [{ fieldtype: "HTML", fieldname: "info" }],
        primary_action_label: __("Open WhatsApp"),
        primary_action: () => { d.hide(); this.send_whatsapp(m); next(); },
      });
      d.fields_dict.info.$wrapper.html(`<p>${frappe.utils.escape_html(heading)}</p>
        <pre style="white-space:pre-wrap;font-size:12px">${frappe.utils.escape_html(m.message)}</pre>`);
      d.show();
    };
    next();
  }

  edit_dialog(b) {
    const d = new frappe.ui.Dialog({
      title: `Edit ${this.vehicle_names[b.vehicle] || b.vehicle}`,
      fields: [
        this.time_field("start", "Start", { reqd: 1, default: b.start }),
        this.time_field("end", "End", { reqd: 1, default: b.end }),
        this.time_field("free_from", "Free From", { default: b.free_from || "" }),
        this.time_field("free_to", "Free To", { default: b.free_to || "" }),
        { fieldname: "driver", fieldtype: "Link", options: "Driver", label: "Driver", reqd: 1, default: b.driver },
        { fieldname: "project", fieldtype: "Link", options: "Maa Project", label: "Project", reqd: 1, default: b.project },
        { fieldname: "team", fieldtype: "Data", label: "Team", default: b.team },
        { fieldname: "total_passengers", fieldtype: "Int", label: "Total Passengers", default: b.total_passengers },
        { fieldname: "destination", fieldtype: "Data", label: "Destination", default: b.destination },
        { fieldname: "source", fieldtype: "Data", label: "Source", default: b.source },
      ],
      primary_action_label: "Save",
      primary_action: (values) => {
        const v = this.read_times(d, values);
        if (!v) return;
        frappe.call({
          method: API + "edit_booking",
          args: { name: b.name, ...v },
          callback: (r) => { d.hide(); this.load(); this.send_messages(r.message.messages); },
        });
      },
    });
    this.setup_time_fields(d);
    d.show();
  }

  booking_dialog(name) {
    const b = this.bookings.find((x) => x.name === name);
    const e = frappe.utils.escape_html;
    const d = new frappe.ui.Dialog({
      title: "Booking",
      fields: [{ fieldtype: "HTML", fieldname: "info" }],
    });
    d.fields_dict.info.$wrapper.html(
      `<p><b>Vehicle:</b> ${e(this.vehicle_names[b.vehicle] || b.vehicle)}<br>
          <b>Driver:</b> ${e(b.driver_name || b.driver)}<br>
          <b>Time:</b> ${this.fmt(b.start)} - ${this.fmt(b.end)}<br>
          ${b.free_from ? `<b>Free:</b> ${this.fmt(b.free_from)} - ${this.fmt(b.free_to)}<br>` : ""}
          <b>Booked by:</b> ${e(b.employee_name || b.employee)}<br>
          <b>Project:</b> ${e(b.project_name || b.project || "-")}<br>
          <b>Team:</b> ${e(b.team || "-")}<br>
          <b>Passengers:</b> ${b.total_passengers || "-"}<br>
          <b>Destination:</b> ${e(b.destination || "-")}<br>
          <b>Source:</b> ${e(b.source || "-")}</p>`
    );

    if (b.is_mine) {
      d.set_primary_action("Delete", () => {
        frappe.confirm("Delete this booking?", () => {
          d.hide();                      // hide first, don't wait for server
          frappe.call({
            method: API + "delete_booking", args: { name },
            callback: (r) => { this.load(); this.send_whatsapp(r.message); },
          });
        });
      });
      d.set_secondary_action_label("Transfer");
      d.set_secondary_action(() => {
        frappe.prompt(
          [{ fieldname: "code", fieldtype: "Data", label: "Employee Code", reqd: 1 }],
          ({ code }) => {
            d.hide();                    // same fix for transfer
            frappe.call({
              method: API + "transfer", args: { name, new_employee: code },
              callback: () => this.load(),
            });
          },
          "Transfer booking", "Transfer"
        );
      });
      d.add_custom_action("Edit", () => {
        d.hide();
        this.edit_dialog(b);
      });
    }
    d.show();
  }
}