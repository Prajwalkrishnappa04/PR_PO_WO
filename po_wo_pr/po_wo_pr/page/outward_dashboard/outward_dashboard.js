frappe.pages["outward-dashboard"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: "Outward Document Dashboard",
		single_column: true,
	});

	new OutwardDashboard(page);
};

const OUTWARD_METHOD = "po_wo_pr.po_wo_pr.page.outward_dashboard.outward_dashboard.";

class OutwardDashboard {
	constructor(page) {
		this.page = page;
		this.make_filters();
		this.load_districts();

		this.body = $(`
			<div class="outward-dashboard">
				<div class="cards-row"></div>

				<div class="charts-row">
					<div class="chart-box" id="od-status-chart"></div>
					<div class="chart-box" id="od-transit-chart"></div>
					<div class="chart-box" id="od-medium-chart"></div>
					<div class="chart-box" id="od-courier-chart"></div>
					<div class="chart-box" id="od-subject-chart"></div>
					<div class="chart-box" id="od-to-branch-chart"></div>
					<div class="chart-box" id="od-from-branch-chart"></div>
					<div class="chart-box" id="od-location-chart"></div>
					<div class="chart-box full" id="od-trend-chart"></div>
				</div>
			</div>
		`).appendTo(this.page.body);

		this.refresh();
	}

	make_filters() {
		const refresh = () => this.refresh();

		this.project = this.page.add_field({
			label: __("Project"),
			fieldname: "project",
			fieldtype: "Link",
			options: "IRS Project",
			change: () => {
				this.load_subjects();
				this.refresh();
			},
		});

		this.subject = this.page.add_field({
			label: __("Subject"),
			fieldname: "subject",
			fieldtype: "Select",
			options: [""],
			change: refresh,
		});

		this.month = this.page.add_field({
			label: __("Month"),
			fieldname: "month",
			fieldtype: "Select",
			options: [
				"", "January", "February", "March", "April", "May", "June",
				"July", "August", "September", "October", "November", "December",
			],
			change: refresh,
		});

		this.academic_year = this.page.add_field({
			label: __("Academic Year"),
			fieldname: "academic_year",
			fieldtype: "Link",
			options: "Academic Year",
			change: refresh,
		});

		this.district = this.page.add_field({
			label: __("District"),
			fieldname: "district",
			fieldtype: "Autocomplete",
			options: [],
			change: refresh,
		});

		this.branch = this.page.add_field({
			label: __("Branch"),
			fieldname: "branch",
			fieldtype: "Link",
			options: "Branch",
			change: refresh,
		});

		this.medium = this.page.add_field({
			label: __("Medium"),
			fieldname: "medium",
			fieldtype: "Link",
			options: "Type of Postage Master",
			change: refresh,
		});

		this.dispatch_type = this.page.add_field({
			label: __("Type"),
			fieldname: "dispatch_type",
			fieldtype: "Select",
			options: ["", "Inter Office", "External"],
			change: refresh,
		});
	}

	load_districts() {
		this.district_labels = {};
		frappe.call({ method: OUTWARD_METHOD + "get_districts" }).then((r) => {
			const rows = r.message || [];
			rows.forEach((d) => (this.district_labels[d.value] = d.label));
			// label = District title shown in the dropdown, value = District ID used for filtering
			this.district.set_data(rows);
		});
	}

	load_subjects() {
		const project = this.project.get_value();

		this.subject.df.options = [""];
		this.subject.set_value("");
		this.subject.refresh();

		if (!project) return;

		frappe.db.get_doc("IRS Project", project).then((doc) => {
			const options = [""];
			(doc.subjects || []).forEach((row) => row.subject && options.push(row.subject));
			this.subject.df.options = options;
			this.subject.refresh();
		});
	}

	get_args() {
		return {
			project: this.project.get_value(),
			subject: this.subject.get_value(),
			month: this.month.get_value(),
			academic_year: this.academic_year.get_value(),
			district: this.district.get_value(),
			branch: this.branch.get_value(),
			medium: this.medium.get_value(),
			dispatch_type: this.dispatch_type.get_value(),
			months: 6,
		};
	}

	refresh() {
		// Filters fire change events in quick succession; collapse them into one request
		clearTimeout(this._refresh_timer);
		this._refresh_timer = setTimeout(() => this.load(), 150);
	}

	load() {
		const args = this.get_args();
		const request_id = (this._request_id = (this._request_id || 0) + 1);

		frappe.call({ method: OUTWARD_METHOD + "get_dashboard_data", args }).then((r) => {
			// Ignore responses that were overtaken by a newer filter change
			if (request_id !== this._request_id || !r.message) return;
			this.render(r.message, args);
		});
	}

	render(data, args) {
		this.render_cards(data.cards || {});

		this.render_chart("od-status-chart", "By Status", data.status, {
			type: "donut",
			height: 260,
			colors_by_label: { Draft: "#ffa00a", Dispatched: "#28a745", Cancelled: "#e03131" },
		});

		this.render_chart("od-transit-chart", "Inter-Office Transit Status", data.transit, {
			type: "donut",
			height: 260,
			colors_by_label: {
				"In Transit": "#ffa00a",
				Received: "#28a745",
				Cancelled: "#e03131",
				"No Transit Entry": "#98a2b3",
			},
		});

		this.render_chart("od-medium-chart", "By Medium", data.medium);
		this.render_chart("od-courier-chart", "By Courier", data.courier);

		this.render_ranked_list(
			"od-subject-chart",
			args.project ? `Top Subjects (${args.project})` : "Top Subjects",
			data.subject,
			(data.cards || {}).total
		);

		this.render_chart("od-to-branch-chart", "Inter-Office: By Destination Branch", data.to_branch);
		this.render_chart("od-from-branch-chart", "By Sending Branch", data.from_branch);
		this.render_chart(
			"od-location-chart",
			args.district ? `By Taluka (${this.district_labels[args.district] || args.district})` : "By District",
			data.location
		);

		this.render_trend(data.trend || []);
	}

	render_cards(c) {
		const cards = [
			{ label: "Total", value: c.total, color: "#5e64ff" },
			{ label: "Draft", value: c.draft, color: "#ffa00a" },
			{ label: "Dispatched", value: c.dispatched, color: "#28a745" },
			{ label: "Cancelled", value: c.cancelled, color: "#e03131" },
			{ label: "Inter Office", value: c.inter_office, color: "#7c3aed" },
			{ label: "In Transit", value: c.in_transit, color: "#d97706" },
			{ label: "Received", value: c.received, color: "#0d9488" },
		];

		this.body.find(".cards-row").html(
			cards
				.map(
					(card) => `
				<div class="od-card" style="background:${card.color}15;border-left-color:${card.color};">
					<div class="od-card-value">${frappe.utils.escape_html(String(card.value ?? 0))}</div>
					<div class="od-card-label">${__(card.label)}</div>
				</div>`
				)
				.join("")
		);
	}

	reset_box(box_id) {
		const wrapper = this.body.find(`#${box_id}`);
		wrapper.empty();
		return wrapper;
	}

	render_empty(box_id, title, message) {
		this.reset_box(box_id).html(`
			<div class="od-chart-title">${__(title)}</div>
			<div class="od-empty">${message || __("No data for the selected filters")}</div>
		`);
	}

	// Subject names are long, so a ranked list reads better than a pie or a bar chart
	render_ranked_list(box_id, title, data, overall_total) {
		data = data || [];
		if (!data.length) {
			this.render_empty(box_id, title);
			return;
		}

		// share is out of all filtered documents, not just the top rows shown
		const total = overall_total || data.reduce((sum, d) => sum + (d.count || 0), 0);
		const max = Math.max(...data.map((d) => d.count || 0), 1);
		const esc = frappe.utils.escape_html;

		const rows = data
			.map((d) => {
				const share = total ? Math.round((d.count / total) * 100) : 0;
				return `
				<div class="od-rank-row">
					<div class="od-rank-label" title="${esc(d.label || "")}">${esc(d.label || __("Unknown"))}</div>
					<div class="od-rank-bar"><span style="width:${(d.count / max) * 100}%"></span></div>
					<div class="od-rank-count">${d.count}</div>
					<div class="od-rank-share">${share}%</div>
				</div>`;
			})
			.join("");

		this.reset_box(box_id).html(`
			<div class="od-chart-title">${esc(__(title))}</div>
			<div class="od-rank-list">${rows}</div>
		`);
	}

	render_chart(box_id, title, data, opts = {}) {
		data = data || [];
		if (!data.length) {
			this.render_empty(box_id, title);
			return;
		}

		const labels = data.map((d) => d.label || "Unknown");
		const container = $("<div class='chart-container'></div>").appendTo(this.reset_box(box_id))[0];
		const type = opts.type || "bar";

		const colors = opts.colors_by_label
			? labels.map((l) => opts.colors_by_label[l] || "#5e64ff")
			: ["#5e64ff"];

		new frappe.Chart(container, {
			title: __(title),
			data: {
				labels,
				datasets: [{ name: __("Count"), values: data.map((d) => d.count) }],
			},
			type,
			height: opts.height || 220,
			colors,
		});
	}

	render_trend(data) {
		const title = "Monthly Dispatch Trend (last 6 months)";
		if (!data.length) {
			this.render_empty("od-trend-chart", title);
			return;
		}

		const container = $("<div class='chart-container'></div>").appendTo(this.reset_box("od-trend-chart"))[0];

		new frappe.Chart(container, {
			title: __(title),
			data: {
				labels: data.map((d) => d.label),
				datasets: [
					{ name: __("All Outward"), values: data.map((d) => d.count) },
					{ name: __("Inter Office"), values: data.map((d) => d.inter_office || 0) },
				],
			},
			type: "line",
			height: 240,
			colors: ["#5e64ff", "#7c3aed"],
			lineOptions: { regionFill: 1 },
		});
	}
}
