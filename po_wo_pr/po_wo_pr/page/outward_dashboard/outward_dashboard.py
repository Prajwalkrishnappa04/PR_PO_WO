import frappe

from po_wo_pr.po_wo_pr.page.inward_dashboard.inward_dashboard import MONTH_NAME_TO_NUMBER

DOCSTATUS_LABEL = "CASE od.docstatus WHEN 0 THEN 'Draft' WHEN 1 THEN 'Dispatched' ELSE 'Cancelled' END"


def get_conditions(project=None, subject=None, month=None, academic_year=None,
                   district=None, branch=None, medium=None, dispatch_type=None):
    """Build the WHERE clause shared by every outward dashboard query.

    All queries alias `tabOutward Documents` as `od`. The posting `date` is the
    reference date for month / academic-year / trend filtering.
    """
    conditions = []
    values = {}

    if project:
        conditions.append("od.project = %(project)s")
        values["project"] = project

    if subject:
        conditions.append("od.subject = %(subject)s")
        values["subject"] = subject

    if district:
        conditions.append("od.district = %(district)s")
        values["district"] = district

    if branch:
        conditions.append("od.maa_branch = %(branch)s")
        values["branch"] = branch

    if medium:
        conditions.append("od.meduium = %(medium)s")
        values["medium"] = medium

    if dispatch_type == "Inter Office":
        conditions.append("od.inter_office = 1")
    elif dispatch_type == "External":
        conditions.append("IFNULL(od.inter_office, 0) = 0")

    if month:
        month_number = MONTH_NAME_TO_NUMBER.get(month)
        if month_number:
            conditions.append("MONTH(od.date) = %(month)s")
            values["month"] = month_number

    if academic_year:
        ay = frappe.db.get_value(
            "Academic Year", academic_year, ["start_date", "end_date"], as_dict=True
        )
        if ay and ay.start_date and ay.end_date:
            conditions.append("od.date BETWEEN %(ay_start)s AND %(ay_end)s")
            values["ay_start"] = ay.start_date
            values["ay_end"] = ay.end_date

    return conditions, values


def _where(conditions, *extra):
    parts = list(conditions) + list(extra)
    return ("WHERE " + " AND ".join(parts)) if parts else ""


def _group(conditions, values, label_expr, *extra, limit=None):
    return frappe.db.sql(f"""
        SELECT {label_expr} AS label, COUNT(*) AS count
        FROM `tabOutward Documents` od
        {_where(conditions, *extra)}
        GROUP BY label
        ORDER BY count DESC
        {f"LIMIT {int(limit)}" if limit else ""}
    """, values, as_dict=True)


@frappe.whitelist()
def get_dashboard_data(project=None, subject=None, month=None, academic_year=None,
                       district=None, branch=None, medium=None, dispatch_type=None, months=6):
    conditions, values = get_conditions(
        project, subject, month, academic_year, district, branch, medium, dispatch_type
    )
    active = "od.docstatus < 2"

    cards = frappe.db.sql(f"""
        SELECT
            SUM(od.docstatus < 2) AS total,
            SUM(od.docstatus = 0) AS draft,
            SUM(od.docstatus = 1) AS dispatched,
            SUM(od.docstatus = 2) AS cancelled,
            SUM(od.docstatus < 2 AND od.inter_office = 1) AS inter_office,
            SUM(od.docstatus = 1 AND od.inter_office = 1 AND od.transit_status = 'In Transit') AS in_transit,
            SUM(od.docstatus = 1 AND od.inter_office = 1 AND od.transit_status = 'Received') AS received
        FROM `tabOutward Documents` od
        {_where(conditions)}
    """, values, as_dict=True)[0]

    # Location: by district, drilling down to taluka once a district is chosen
    # od.district / od.taluka hold IDs (e.g. "Gujarat-Surat"); show their title fields
    if district:
        level_id, title_join = "od.taluka", "LEFT JOIN `tabTaluka` loc ON loc.name = od.taluka"
        level_title = "loc.taluka"
    else:
        level_id, title_join = "od.district", "LEFT JOIN `tabDistrict` loc ON loc.name = od.district"
        level_title = "loc.district"

    location = frappe.db.sql(f"""
        SELECT IFNULL(NULLIF({level_title}, ''), {level_id}) AS label, COUNT(*) AS count
        FROM `tabOutward Documents` od
        {title_join}
        {_where(conditions, active, f"IFNULL({level_id}, '') != ''")}
        GROUP BY {level_id}, label
        ORDER BY count DESC
        LIMIT 20
    """, values, as_dict=True)

    trend_values = dict(values, months=int(months))
    trend = frappe.db.sql(f"""
        SELECT
            DATE_FORMAT(od.date, '%%Y-%%m') AS label,
            COUNT(*) AS count,
            SUM(od.inter_office = 1) AS inter_office
        FROM `tabOutward Documents` od
        {_where(conditions, active,
                "od.date >= DATE_SUB(CURDATE(), INTERVAL %(months)s MONTH)")}
        GROUP BY label
        ORDER BY label
    """, trend_values, as_dict=True)

    return {
        "cards": cards,
        "status": _group(conditions, values, DOCSTATUS_LABEL),
        "transit": _group(
            conditions, values,
            "IFNULL(NULLIF(od.transit_status, ''), 'No Transit Entry')",
            "od.docstatus = 1", "od.inter_office = 1",
        ),
        "medium": _group(conditions, values, "od.meduium", active, "IFNULL(od.meduium, '') != ''"),
        "courier": _group(conditions, values, "od.url", active, "IFNULL(od.url, '') != ''"),
        "subject": _group(conditions, values, "od.subject", active, "IFNULL(od.subject, '') != ''",
                          limit=15),
        "to_branch": _group(
            conditions, values, "od.to_branch", active, "od.inter_office = 1",
            "IFNULL(od.to_branch, '') != ''",
        ),
        "from_branch": _group(conditions, values, "od.maa_branch", active, "IFNULL(od.maa_branch, '') != ''"),
        "location": location,
        "trend": trend,
    }


@frappe.whitelist()
def get_districts():
    """District filter options: value is the District ID, label its title."""
    return frappe.db.sql("""
        SELECT DISTINCT od.district AS value, IFNULL(NULLIF(d.district, ''), od.district) AS label
        FROM `tabOutward Documents` od
        LEFT JOIN `tabDistrict` d ON d.name = od.district
        WHERE IFNULL(od.district, '') != ''
        ORDER BY label
    """, as_dict=True)
