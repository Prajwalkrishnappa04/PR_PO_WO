import io
import re
import zipfile
from datetime import timedelta

import frappe
from frappe.utils import now_datetime
from openpyxl import Workbook

irs = [
    "SELECT * FROM `tabInward Document` WHERE maa_branch = %(maa_branch)s",
    "SELECT * FROM `tabOutward Documents` WHERE maa_branch = %(maa_branch)s",
    "SELECT * FROM `tabInward Outward Transit`",
    "SELECT * FROM `tabMaa Project`",
    "SELECT * FROM `tabType of Postage Master`",
    "SELECT * FROM `tabReference` WHERE branch = %(branch)s",
    "SELECT * FROM `tabBranch`",
    "SELECT * FROM `tabURL Master`",
    "SELECT * FROM `tabStates` WHERE custom_branch = %(branch)s",
    "SELECT * FROM `tabDistrict` WHERE branch = %(branch)s",
    "SELECT * FROM `tabTaluka` WHERE branch = %(branch)s",
    "SELECT * FROM `tabTown Village` WHERE branch = %(branch)s",
]


def _cell(v):
    """Make a value safe for openpyxl."""
    if isinstance(v, (dict, list, timedelta)):
        return str(v)
    return v


@frappe.whitelist()
def download_irs(branch=None):
    frappe.only_for(["System Manager", "IRS Manager", "IRS User"])

    maa_branch = frappe.db.get_value("Employee", {"user_id": frappe.session.user}, "branch")
    branch = frappe.db.get_value("Employee", {"user_id": frappe.session.user}, "custom_maa_branch")

    if "System Manager" not in frappe.get_roles():
        if not maa_branch or not branch:
            frappe.throw("No Branch Is Assigned To Your Employee Record")

    frappe.enqueue(
        "po_wo_pr.api.irs_zip_download.build_irs_zip",
        queue="long",
        timeout=3600,
        branch=branch,
        maa_branch=maa_branch,
        user=frappe.session.user,
    )
    return "Export started. You will be notified when the file is ready."


def build_irs_zip(branch, maa_branch, user):
    # Run as the requesting user so the File is owned by them
    frappe.set_user(user)

    params = {"branch": branch, "maa_branch": maa_branch}

    def relax(m):
        col, name = m.group(1), m.group(2)
        if params.get(name):
            return m.group(0)  # value given: keep the filter
        return f"(%({name})s IS NULL OR {col} = %({name})s)"  # empty: all records

    try:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for query in irs:
                query = re.sub(r"([\w.]+)\s*=\s*%\((\w+)\)s", relax, query)

                used = set(re.findall(r"%\((\w+)\)s", query))
                if used:
                    rows = frappe.db.sql(query, {k: params[k] for k in used}, as_dict=True)
                else:
                    rows = frappe.db.sql(query, as_dict=True)

                table = re.search(r"FROM\s+`tab([^`]+)`", query).group(1)

                # write_only streams rows instead of holding every cell in memory
                wb = Workbook(write_only=True)
                ws = wb.create_sheet(title=table[:31])  # Excel sheet name limit

                if rows:
                    ws.append(list(rows[0].keys()))
                    for row in rows:
                        ws.append([_cell(v) for v in row.values()])

                xl = io.BytesIO()
                wb.save(xl)
                zf.writestr(f"{frappe.scrub(table)}.xlsx", xl.getvalue())

                del rows, wb, ws, xl  # free memory before the next table

        stamp = now_datetime().strftime("%Y%m%d_%H%M")
        file_doc = frappe.get_doc(
            {
                "doctype": "File",
                "file_name": f"IRS-{stamp}.zip",
                "content": buf.getvalue(),
                "is_private": 1,
            }
        ).insert(ignore_permissions=True)

        frappe.get_doc(
            {
                "doctype": "Notification Log",
                "for_user": user,
                "type": "Alert",
                "subject": "IRS export is ready",
                "email_content": f'<a href="{file_doc.file_url}">Download {file_doc.file_name}</a>',
                "document_type": "File",
                "document_name": file_doc.name,
            }
        ).insert(ignore_permissions=True)

        frappe.db.commit()
        frappe.publish_realtime(
            "msgprint",
            f'IRS export is ready: <a href="{file_doc.file_url}">Download</a>',
            user=user,
        )

    except Exception:
        frappe.db.rollback()
        frappe.log_error(title="IRS export failed")
        frappe.publish_realtime(
            "msgprint", "IRS export failed. Please contact the administrator.", user=user
        )