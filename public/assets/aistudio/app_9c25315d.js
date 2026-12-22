/* ==========================================================================
   WattWise — Main Frontend Application Controller
   ========================================================================== */

(function () {
  const SECTION_META = {
    dashboard: { title: "Dashboard", subtitle: "Real-time energy intelligence & AI anomaly overview" },
    monitoring: { title: "Energy Monitoring", subtitle: "Live smart-meter stream, historical baselines & zone breakdown" },
    anomaly: { title: "Anomaly Detection", subtitle: "Hybrid Isolation Forest + MAD Z-Score AI diagnostics" },
    alerts: { title: "Alerts", subtitle: "Smart anomaly notifications & incident management" },
    recommendations: { title: "AI Recommendations", subtitle: "Quantified actions to cut electricity wastage & cost" },
    reports: { title: "Reports", subtitle: "Executive analytics, CSV/JSON export & print-ready summary" },
    settings: { title: "Settings", subtitle: "Facility profile, tariff rates, thresholds & smart-meter adapter" },
  };

  const state = {
    section: "dashboard",
    dashPeriod: "24h",
    monPeriod: "24h",
    anomWindow: 168,
    alertFilter: "all",
    recCategory: "All",
    liveRunning: false,
    liveTimer: null,
    currencySymbol: "₹",
    alertsCache: [],
    recsCache: [],
    facilityName: "WattWise Innovation Campus",
  };

  /* ---------- Utilities ---------- */
  const $ = (id) => document.getElementById(id);

  function fmtNum(val, digits = 0) {
    const n = Number(val || 0);
    return n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function fmtCost(val, sym = state.currencySymbol) {
    const n = Number(val || 0);
    const digits = n >= 100 ? 0 : 2;
    return `${sym}${n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }

  function esc(str) {
    const div = document.createElement("div");
    div.textContent = str == null ? "" : String(str);
    return div.innerHTML;
  }

  function statusClass(status) {
    const s = String(status || "normal").toLowerCase();
    if (s === "critical") return "critical";
    if (s === "warning") return "warning";
    return "normal";
  }

  function showToast(title, message, type = "info") {
    const container = $("toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `<strong>${esc(title)}</strong><span>${esc(message)}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      el.style.transition = "all 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 4400);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function updateBadges(activeCount, activeCritical) {
    const navBadge = $("navAlertBadge");
    const topBadge = $("topbarAlertCount");
    navBadge.textContent = activeCount;
    topBadge.textContent = activeCount;
    navBadge.classList.toggle("zero", activeCount === 0);
    topBadge.classList.toggle("zero", activeCount === 0);
    if (activeCritical > 0) {
      navBadge.style.background = "#dc2626";
    } else if (activeCount > 0) {
      navBadge.style.background = "#d97706";
    }
  }

  function updateSidebarMeter(meter) {
    if (!meter) return;
    const dot = $("sidebarMeterDot");
    const modeLabel = $("sidebarMeterMode");
    const idLabel = $("sidebarMeterId");
    const labels = {
      simulated: "Simulated Meter",
      rest: "REST Gateway (Standby)",
      mqtt: "MQTT Broker (Standby)",
    };
    modeLabel.textContent = labels[meter.mode] || "Smart Meter";
    idLabel.textContent = `${meter.device_id || "WW-METER-01"} • 5 Zones`;
    dot.classList.toggle("standby", meter.status !== "online");
    dot.classList.toggle("online", meter.status === "online");
  }

  /* ---------- Navigation ---------- */
  function navigate(section) {
    if (!SECTION_META[section]) section = "dashboard";
    state.section = section;

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.section === section);
    });
    document.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("active", v.id === `view-${section}`);
    });

    const meta = SECTION_META[section];
    $("pageTitle").textContent = meta.title;
    $("pageSubtitle").textContent = `${state.facilityName} • ${meta.subtitle}`;

    closeMobileSidebar();
    loadSectionData(section);
  }

  function openMobileSidebar() {
    $("sidebar").classList.add("open");
    $("sidebarBackdrop").classList.add("open");
  }

  function closeMobileSidebar() {
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.remove("open");
  }

  async function loadSectionData(section) {
    try {
      if (section === "dashboard") await loadDashboard();
      else if (section === "monitoring") await loadMonitoring();
      else if (section === "anomaly") await loadAnomalies();
      else if (section === "alerts") await loadAlerts();
      else if (section === "recommendations") await loadRecommendations();
      else if (section === "reports") await loadReports();
      else if (section === "settings") await loadSettings();
    } catch (err) {
      showToast("Connection error", `Failed to load ${section}: ${err.message}`, "critical");
    }
  }

  /* ---------- 1. DASHBOARD ---------- */
  async function loadDashboard() {
    const [overview, monData] = await Promise.all([
      api("/api/overview"),
      state.dashPeriod === "24h"
        ? Promise.resolve(null)
        : api(`/api/monitoring?period=${state.dashPeriod}`),
    ]);

    const k = overview.kpis;
    state.currencySymbol = k.currency_symbol;
    state.facilityName = overview.facility?.name || state.facilityName;
    $("pageSubtitle").textContent = `${state.facilityName} • ${SECTION_META.dashboard.subtitle}`;
    updateBadges(overview.active_alert_count, overview.active_critical_count);
    updateSidebarMeter(overview.meter);

    // Status Banner
    const bClass = statusClass(k.building_status);
    const banner = $("dashboardStatusBanner");
    banner.className = `status-banner ${bClass}`;
    const pill = $("bannerStatusPill");
    pill.className = `status-pill ${bClass}`;
    pill.textContent = k.building_status;
    $("bannerStatusDesc").textContent = k.building_status_note;
    $("metaPF").textContent = Number(k.power_factor).toFixed(2);
    $("metaVolt").textContent = `${k.voltage_v} V`;
    $("metaTemp").textContent = `${k.temperature_c}°C`;
    $("metaOcc").textContent = `${k.occupancy_pct}%`;

    const iconWrap = $("statusBannerIcon");
    if (bClass === "critical") {
      iconWrap.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
    } else if (bClass === "warning") {
      iconWrap.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
    } else {
      iconWrap.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`;
    }

    // KPI Cards
    $("kpiCurrentKwh").innerHTML = `${fmtNum(k.current_kwh, 1)} <span class="unit">kWh</span>`;
    const devSign = k.current_deviation_pct >= 0 ? "+" : "";
    const deltaEl = $("kpiCurrentDelta");
    deltaEl.textContent = `${devSign}${k.current_deviation_pct}% vs base`;
    deltaEl.className = `delta ${k.current_deviation_pct > 18 ? "down" : k.current_deviation_pct < -5 ? "up" : "neutral"}`;
    $("kpiCurrentTime").textContent = k.current_timestamp ? k.current_timestamp.slice(11, 16) : "—";

    $("kpiTotalKwh").innerHTML = `${fmtNum(k.total_kwh, 0)} <span class="unit">kWh</span>`;
    $("kpiAvgDaily").textContent = `Avg ${fmtNum(k.avg_daily_kwh, 0)}/day`;
    $("kpiBudgetPct").textContent = `${k.budget_used_pct}% budget`;

    $("kpiEstCost").textContent = fmtCost(k.est_cost);
    $("kpiTariffLabel").textContent = `Tariff ${k.currency_symbol}${k.tariff_per_kwh}/kWh`;

    $("kpiWastagePct").innerHTML = `${fmtNum(k.wastage_pct, 1)}<span class="unit">%</span>`;
    $("kpiExcessKwh").textContent = `${fmtNum(k.excess_kwh, 0)} kWh excess`;
    $("kpiExcessCost").textContent = fmtCost(k.excess_cost);

    $("kpiAnomalyCount").textContent = k.anomaly_count;
    $("kpiCritCount").textContent = `${k.critical_count} critical`;
    $("kpiWarnCount").textContent = `${k.warning_count} warning`;

    $("kpiSavingsCost").textContent = fmtCost(k.est_savings_cost);
    $("kpiSavingsKwh").textContent = `${fmtNum(k.est_savings_kwh, 0)} kWh/mo`;
    $("kpiSavingsCo2").textContent = `${fmtNum(k.est_savings_co2_kg, 0)} kg CO₂`;

    // Main chart
    const activeSeries = monData ? monData.series : overview.series;
    $("dashChartSubtitle").textContent = `${activeSeries.title} • Critical (red) & Warning (amber) anomalies highlighted`;
    window.WattWiseCharts.renderConsumptionVsBaseline("dashMainChart", activeSeries);

    // Zone Donut + Legend
    window.WattWiseCharts.renderZoneDonut("dashZoneChart", k.zone_breakdown);
    $("dashZoneLegend").innerHTML = k.zone_breakdown
      .map(
        (z) => `
      <div class="zone-legend-row">
        <span class="zone-legend-name"><span class="zone-swatch" style="background:${z.color}"></span>${esc(z.name)}</span>
        <span class="zone-legend-val">${fmtNum(z.total_kwh, 0)} kWh (${z.share_pct}%)</span>
      </div>`
      )
      .join("");

    // Recent Alerts
    const alertList = $("dashRecentAlerts");
    if (!overview.recent_alerts.length) {
      alertList.innerHTML = `<div class="empty-state">No anomalies detected. All systems normal!</div>`;
    } else {
      alertList.innerHTML = overview.recent_alerts.slice(0, 4).map((a) => `
        <div class="alert-mini-item ${statusClass(a.severity)}">
          <div class="alert-mini-body">
            <div class="alert-mini-top">
              <strong>${esc(a.zone)} Spike (+${fmtNum(a.excess_kwh, 1)} kWh)</strong>
              <span class="status-pill ${statusClass(a.severity)}">${esc(a.severity)}</span>
            </div>
            <p class="alert-mini-desc">${esc(a.reason)}</p>
            <div class="alert-mini-meta">
              <span>${esc(a.date_label)} • ${esc(a.time_label)}</span>
              <span>Impact: <strong>${fmtCost(a.excess_cost)}</strong></span>
              <span>State: ${esc(a.state)}</span>
            </div>
          </div>
        </div>`).join("");
    }

    // Top Recommendations
    const recList = $("dashTopRecs");
    recList.innerHTML = (overview.top_recommendations || []).map((r) => `
      <div class="rec-mini-item">
        <div class="rec-mini-top">
          <strong>${esc(r.title)}</strong>
          <span class="rec-mini-saving">Save ${fmtCost(r.est_monthly_cost_saving)}/mo</span>
        </div>
        <p>${esc(r.summary)}</p>
        <div class="alert-mini-meta">
          <span>Category: <strong>${esc(r.category)}</strong></span>
          <span>${fmtNum(r.est_monthly_kwh_saving, 0)} kWh/mo</span>
          <span>Effort: ${esc(r.effort)}</span>
        </div>
      </div>`).join("");
  }

  /* ---------- 2. ENERGY MONITORING ---------- */
  async function loadMonitoring() {
    const search = encodeURIComponent($("monSearch").value.trim());
    const zone = encodeURIComponent($("monZoneFilter").value);
    const status = encodeURIComponent($("monStatusFilter").value);
    const data = await api(`/api/monitoring?period=${state.monPeriod}&zone=${zone}&status=${status}&search=${search}&limit=50`);
    const k = data.kpis;
    const comp = data.comparison;
    state.currencySymbol = k.currency_symbol;
    updateSidebarMeter(data.meter);

    $("monLiveKwh").innerHTML = `${fmtNum(k.current_kwh, 1)} <span class="unit">kWh/hr</span>`;
    $("monLiveStatus").textContent = k.current_status;
    $("monLiveStatus").className = `delta ${k.current_status === "Critical" ? "down" : k.current_status === "Warning" ? "neutral" : "up"}`;
    $("monMeterSource").textContent = data.meter.mode === "simulated" ? "Simulated Live" : data.meter.mode.toUpperCase();

    $("monTodayKwh").innerHTML = `${fmtNum(k.today_kwh, 0)} <span class="unit">kWh</span>`;
    $("monTodayDelta").textContent = `${k.today_delta_pct >= 0 ? "+" : ""}${k.today_delta_pct}% vs exp`;
    $("monTodayDelta").className = `delta ${k.today_delta_pct > 12 ? "down" : "up"}`;
    $("monTodayExp").textContent = `Exp: ${fmtNum(k.today_expected_kwh, 0)}`;

    $("monWeekdayAvg").innerHTML = `${fmtNum(comp.weekday_avg_kwh, 1)} <span class="unit">kWh/hr</span>`;
    $("monWeekendAvg").textContent = `Weekend: ${fmtNum(comp.weekend_avg_kwh, 1)} kWh/hr`;

    if (comp.peak_reading) {
      $("monPeakKwh").innerHTML = `${fmtNum(comp.peak_reading.total_kwh, 1)} <span class="unit">kWh</span>`;
      $("monPeakTime").textContent = comp.peak_reading.timestamp.replace("T", " ").slice(0, 16);
    }
    if (comp.lowest_reading) {
      $("monLowKwh").textContent = `Low: ${fmtNum(comp.lowest_reading.total_kwh, 1)} kWh`;
    }

    $("monChartTitle").textContent = data.series.title;
    window.WattWiseCharts.renderConsumptionVsBaseline("monComparisonChart", data.series, { maxTicks: 12 });
    window.WattWiseCharts.renderZoneStackedBar("monZoneStackChart", data.series);
    window.WattWiseCharts.renderProfileChart("monProfileChart", data.profiles);

    $("monTableCount").textContent = `Showing ${data.readings.length} of ${data.total_matched} matching smart-meter readings`;
    const body = $("monReadingsBody");
    if (!data.readings.length) {
      body.innerHTML = `<tr><td colspan="8" class="empty-state">No readings match your filters.</td></tr>`;
    } else {
      body.innerHTML = data.readings.map((r) => `
        <tr class="${r.status === "Critical" ? "row-critical" : ""}">
          <td><strong>${esc(r.id)}</strong></td>
          <td>${esc(r.timestamp.replace("T", " ").slice(0, 16))}</td>
          <td><strong>${fmtNum(r.total_kwh, 2)}</strong></td>
          <td>${fmtNum(r.expected_kwh, 2)}</td>
          <td class="${r.deviation_pct > 20 ? "text-danger" : ""}">${r.deviation_pct >= 0 ? "+" : ""}${r.deviation_pct}%</td>
          <td>${esc(r.primary_zone)}</td>
          <td>${Number(r.power_factor).toFixed(2)} / ${r.temperature_c}°C</td>
          <td><span class="status-pill ${statusClass(r.status)}">${esc(r.status)}</span></td>
        </tr>`).join("");
    }
  }

  /* ---------- 3. ANOMALY DETECTION ---------- */
  async function loadAnomalies() {
    const status = encodeURIComponent($("anomStatusFilter").value);
    const zone = encodeURIComponent($("anomZoneFilter").value);
    const data = await api(`/api/anomalies?hours=${state.anomWindow}&status=${status}&zone=${zone}`);
    const mi = data.model_info;
    const sum = data.summary;
    state.currencySymbol = data.kpis.currency_symbol;

    $("aiModelName").textContent = mi.name;
    $("sensitivitySlider").value = Math.round(mi.sensitivity * 100);
    $("sensitivityValue").textContent = `${Math.round(mi.sensitivity * 100)}%`;

    $("aiThresholdsRow").innerHTML = `
      <span class="ai-thr-badge">Warning Threshold: <strong>+${mi.thresholds.warning_pct}%</strong></span>
      <span class="ai-thr-badge">Critical Threshold: <strong>+${mi.thresholds.critical_pct}%</strong></span>
      <span class="ai-thr-badge">MAD Z-Warn: <strong>${mi.thresholds.z_warning}</strong></span>
      <span class="ai-thr-badge">MAD Z-Crit: <strong>${mi.thresholds.z_critical}</strong></span>
    `;

    $("anomTotal").textContent = sum.anomaly_count;
    $("anomRate").textContent = `${sum.anomaly_rate_pct}% of readings`;
    $("anomSamples").textContent = `${mi.samples_analyzed} pts`;
    $("anomCritical").textContent = sum.critical_count;
    $("anomWarning").textContent = sum.warning_count;
    $("anomExcessKwh").innerHTML = `${fmtNum(sum.total_excess_kwh, 0)} <span class="unit">kWh</span>`;
    $("anomWastagePct").textContent = `${sum.wastage_pct}% wastage`;

    window.WattWiseCharts.renderAnomalyTimeline("anomTimelineChart", data.timeline);
    window.WattWiseCharts.renderScoreDistribution("anomDistChart", data.distribution);
    window.WattWiseCharts.renderAnomalyByZone("anomZoneChart", data.by_zone);

    const grid = $("anomDiagnosticsList");
    if (!data.anomalies.length) {
      grid.innerHTML = `<div class="empty-state">No anomalies match the selected filter.</div>`;
    } else {
      grid.innerHTML = data.anomalies.slice(0, 18).map((a) => `
        <div class="diag-card ${statusClass(a.status)}">
          <div class="diag-head">
            <div>
              <h4>${esc(a.primary_zone)} — ${esc(a.id)}</h4>
              <div class="diag-time">${esc(a.timestamp.replace("T", " ").slice(0, 16))} • Temp ${a.temperature_c}°C</div>
            </div>
            <span class="status-pill ${statusClass(a.status)}">${esc(a.status)}</span>
          </div>
          <p class="diag-reason">${esc(a.reason)}</p>
          <div class="diag-metrics">
            <div><small>Actual</small><strong>${fmtNum(a.total_kwh, 1)} kWh</strong></div>
            <div><small>Expected</small><strong>${fmtNum(a.expected_kwh, 1)} kWh</strong></div>
            <div><small>AI Score</small><strong>${a.ai_score}/100</strong></div>
            <div><small>Z / Iso</small><strong>${a.z_score} / ${a.isolation_score}</strong></div>
          </div>
          <div class="alert-mini-meta">
            <span>Excess Cost: <strong>${fmtCost(a.excess_cost)}</strong></span>
            <span>Confidence: <strong>${a.confidence_pct}%</strong></span>
          </div>
        </div>`).join("");
    }
  }

  /* ---------- 4. ALERTS ---------- */
  async function loadAlerts() {
    const data = await api("/api/alerts");
    state.alertsCache = data.alerts;
    state.currencySymbol = data.currency_symbol;
    const c = data.counts;
    updateBadges(c.active, c.active_critical);

    $("alertStatActive").textContent = c.active;
    $("alertStatActiveCrit").textContent = `${c.active_critical} critical active`;
    $("alertStatCrit").textContent = c.critical;
    $("alertStatWarn").textContent = c.warning;
    $("alertStatResolved").textContent = c.resolved;
    $("alertStatAck").textContent = `${c.acknowledged} acknowledged`;

    renderAlertsList();
  }

  function renderAlertsList() {
    const filter = state.alertFilter;
    let items = state.alertsCache;
    if (filter === "Active" || filter === "Resolved") {
      items = items.filter((a) => a.state === filter);
    } else if (filter === "Critical" || filter === "Warning") {
      items = items.filter((a) => a.severity === filter);
    }

    const list = $("alertsFullList");
    if (!items.length) {
      list.innerHTML = `<div class="empty-state">No alerts in the "${esc(filter)}" view.</div>`;
      return;
    }

    list.innerHTML = items.map((a) => `
      <div class="alert-card ${statusClass(a.severity)} ${a.state === "Resolved" ? "resolved" : ""}">
        <div class="alert-card-body">
          <div class="alert-card-title">
            <span class="status-pill ${statusClass(a.severity)}">${esc(a.severity)}</span>
            <span class="status-pill info">${esc(a.state)}</span>
            <strong>${esc(a.zone)} — +${fmtNum(a.excess_kwh, 1)} kWh Unusual Consumption</strong>
          </div>
          <p class="alert-card-reason">${esc(a.reason)}</p>
          <div class="alert-card-meta">
            <span>Date: <strong>${esc(a.date_label)}</strong></span>
            <span>Time: <strong>${esc(a.time_label)}</strong></span>
            <span>Actual: <strong>${fmtNum(a.actual_kwh, 1)} kWh</strong> (exp ${fmtNum(a.expected_kwh, 1)})</span>
            <span>Cost Impact: <strong>${fmtCost(a.excess_cost)}</strong></span>
            <span>AI Confidence: <strong>${a.confidence_pct}%</strong></span>
          </div>
        </div>
        <div class="alert-card-actions">
          ${a.state === "Active" ? `<button class="btn btn-secondary btn-sm" data-alert-action="Acknowledged" data-alert-id="${esc(a.id)}">Acknowledge</button>` : ""}
          ${a.state !== "Resolved" ? `<button class="btn btn-primary btn-sm" data-alert-action="Resolved" data-alert-id="${esc(a.id)}">Resolve</button>` : `<button class="btn btn-secondary btn-sm" data-alert-action="Active" data-alert-id="${esc(a.id)}">Reopen</button>`}
        </div>
      </div>`).join("");
  }

  /* ---------- 5. AI RECOMMENDATIONS ---------- */
  async function loadRecommendations() {
    const data = await api("/api/recommendations");
    state.recsCache = data.recommendations;
    state.currencySymbol = data.currency_symbol;
    const t = data.totals;

    $("recPotentialCost").textContent = `${fmtCost(t.potential_cost)}/mo`;
    $("recAnomalyBasis").textContent = data.anomaly_count;
    $("recPotentialKwh").textContent = `${fmtNum(t.potential_kwh, 0)} kWh`;
    $("recPotentialCo2").textContent = `${fmtNum(t.potential_co2_kg, 0)} kg`;
    $("recRealizedCost").textContent = `${fmtCost(t.implemented_cost)}/mo`;
    $("recImplCount").textContent = `${t.implemented_count} / ${t.count}`;

    renderRecsGrid();
  }

  function renderRecsGrid() {
    const cat = state.recCategory;
    const items = cat === "All" ? state.recsCache : state.recsCache.filter((r) => r.category === cat);
    const grid = $("recsFullGrid");
    if (!items.length) {
      grid.innerHTML = `<div class="empty-state">No recommendations in this category.</div>`;
      return;
    }

    grid.innerHTML = items.map((r) => `
      <article class="rec-card ${r.implemented ? "implemented" : ""}">
        <div class="rec-card-head">
          <div class="rec-badges">
            <span class="status-pill ${r.priority === "High" ? "critical" : r.priority === "Medium" ? "warning" : "info"}">${esc(r.priority)} Priority</span>
            <span class="status-pill purple">${esc(r.category)}</span>
          </div>
          ${r.implemented ? `<span class="status-pill normal">Implemented</span>` : ""}
        </div>
        <h3>${esc(r.title)}</h3>
        <p>${esc(r.summary)}</p>
        <div class="rec-impact-strip">
          <div><small>Energy Save</small><strong>${fmtNum(r.est_monthly_kwh_saving, 0)} kWh</strong></div>
          <div><small>Cost Save</small><strong>${fmtCost(r.est_monthly_cost_saving)}/mo</strong></div>
          <div><small>CO₂ Offset</small><strong>${fmtNum(r.est_monthly_co2_kg, 0)} kg</strong></div>
        </div>
        <ul class="rec-actions-list">
          ${r.actions.map((step) => `<li>${esc(step)}</li>`).join("")}
        </ul>
        <div class="rec-card-footer">
          <span class="rec-payback">Effort: <strong>${esc(r.effort)}</strong> • Payback: ${esc(r.payback_label)}</span>
          <button class="btn ${r.implemented ? "btn-secondary" : "btn-primary"} btn-sm" data-rec-toggle="${esc(r.id)}" data-rec-impl="${r.implemented ? "0" : "1"}">
            ${r.implemented ? "Mark Pending" : "Mark Implemented"}
          </button>
        </div>
      </article>`).join("");
  }

  /* ---------- 6. REPORTS ---------- */
  async function loadReports() {
    const data = await api("/api/reports");
    const k = data.kpis;
    state.currencySymbol = k.currency_symbol;

    $("repGeneratedAt").textContent = data.generated_at;
    $("repFacilityMeta").textContent = `${data.facility.name} (${fmtNum(data.facility.floor_area_sqft)} sq. ft.)`;
    $("repTotalKwh").innerHTML = `${fmtNum(k.total_kwh, 0)} <span class="unit">kWh</span>`;
    $("repIntensity").textContent = `${data.facility.energy_intensity_kwh_sqft} kWh/sq.ft`;
    $("repAvgDaily").innerHTML = `${fmtNum(k.avg_daily_kwh, 0)} <span class="unit">kWh</span>`;
    $("repDays").textContent = `${k.unique_days}-day window`;
    $("repCost").textContent = fmtCost(k.est_cost);
    $("repCo2").textContent = `${fmtNum(k.est_co2_kg, 0)} kg CO₂`;
    $("repWastage").textContent = `${fmtNum(k.wastage_pct, 1)}%`;
    $("repExcessCost").textContent = `${fmtCost(k.excess_cost)} wasted`;
    $("repAnomalies").textContent = k.anomaly_count;
    $("repCritWarn").textContent = `${k.critical_count} crit • ${k.warning_count} warn`;
    $("repSavingsCost").textContent = fmtCost(k.est_savings_cost);
    $("repSavingsKwh").textContent = `${fmtNum(k.est_savings_kwh, 0)} kWh/mo`;

    window.WattWiseCharts.renderReportMonthlyChart("repMonthlyChart", data.monthly_series);
    window.WattWiseCharts.renderZoneCostChart("repZoneCostChart", k.zone_breakdown, k.currency_symbol);

    $("repWorstDaysBody").innerHTML = data.worst_days.map((d) => `
      <tr>
        <td><strong>${esc(d.date)}</strong></td>
        <td>${fmtNum(d.actual_kwh, 0)} kWh</td>
        <td>${fmtNum(d.expected_kwh, 0)} kWh</td>
        <td class="text-danger"><strong>+${fmtNum(d.excess_kwh, 0)} kWh</strong></td>
        <td>${fmtCost(d.cost)}</td>
        <td><span class="status-pill ${statusClass(d.status)}">${esc(d.status)}</span></td>
      </tr>`).join("");

    const critList = $("repCriticalList");
    if (!data.recent_critical_alerts.length) {
      critList.innerHTML = `<div class="empty-state">No critical incidents logged.</div>`;
    } else {
      critList.innerHTML = data.recent_critical_alerts.map((a) => `
        <div class="alert-mini-item critical">
          <div class="alert-mini-body">
            <div class="alert-mini-top">
              <strong>${esc(a.zone)} (+${fmtNum(a.excess_kwh, 1)} kWh)</strong>
              <span class="status-pill critical">${esc(a.date_label)} ${esc(a.time_label)}</span>
            </div>
            <p class="alert-mini-desc">${esc(a.reason)}</p>
          </div>
        </div>`).join("");
    }
  }

  /* ---------- 7. SETTINGS ---------- */
  async function loadSettings() {
    const data = await api("/api/settings");
    const s = data.settings;
    $("setFacilityName").value = s.facility_name || "";
    $("setFacilityType").value = s.facility_type || "";
    $("setFloorArea").value = s.floor_area_sqft || 48500;
    $("setBudgetKwh").value = s.monthly_budget_kwh || 32000;
    $("setCurrency").value = s.currency || "INR";
    $("setTariff").value = s.tariff_per_kwh || 8.5;
    $("setCo2").value = s.co2_kg_per_kwh || 0.71;
    $("setWarnPct").value = s.anomaly?.warning_pct_threshold ?? 20;
    $("setCritPct").value = s.anomaly?.critical_pct_threshold ?? 42;
    $("setEmail").value = s.notifications?.email_recipient || "";

    $("setMeterMode").value = s.smart_meter?.mode || "simulated";
    $("setDeviceId").value = s.smart_meter?.device_id || "WW-METER-MAIN-01";
    $("setEndpointUrl").value = s.smart_meter?.endpoint_url || "";
    $("setMqttBroker").value = s.smart_meter?.mqtt_broker || "";
    $("setMqttTopic").value = s.smart_meter?.mqtt_topic || "";
    toggleMeterFields();
    renderMeterStatus(data.meter);
    updateSidebarMeter(data.meter);
  }

  function toggleMeterFields() {
    const mode = $("setMeterMode").value;
    $("restFields").classList.toggle("hidden", mode !== "rest");
    $("mqttFields").classList.toggle("hidden", mode !== "mqtt");
  }

  function renderMeterStatus(meter) {
    if (!meter) return;
    $("meterStatusText").textContent = `[${meter.status.toUpperCase()}] ${meter.protocol} — ${meter.message}`;
  }

  /* ---------- Live Stream & Anomaly Injection ---------- */
  async function triggerTick(scenario = null) {
    try {
      const res = await api("/api/simulate/tick", {
        method: "POST",
        body: JSON.stringify(scenario ? { scenario } : {}),
      });
      updateBadges(res.active_alert_count, res.active_critical_count);

      if (res.is_anomaly) {
        const sev = res.reading.status;
        showToast(
          `${sev} Anomaly Detected!`,
          `${res.reading.primary_zone}: ${fmtNum(res.reading.total_kwh, 1)} kWh (+${res.reading.deviation_pct}% above baseline)`,
          sev === "Critical" ? "critical" : "warning"
        );
      } else if (scenario) {
        showToast("Reading Added", `Meter reported ${fmtNum(res.reading.total_kwh, 1)} kWh`, "success");
      }

      // Refresh visible section smoothly
      await loadSectionData(state.section);
    } catch (err) {
      showToast("Simulation Error", err.message, "critical");
    }
  }

  function toggleLiveStream() {
    state.liveRunning = !state.liveRunning;
    const btn = $("liveToggleBtn");
    const txt = $("liveToggleText");
    btn.classList.toggle("active", state.liveRunning);
    if (state.liveRunning) {
      txt.textContent = "Streaming...";
      showToast("Live Stream Active", "Simulated smart meter pushing readings every 3 seconds.", "success");
      triggerTick(null);
      state.liveTimer = setInterval(() => triggerTick(null), 3000);
    } else {
      txt.textContent = "Live Stream";
      clearInterval(state.liveTimer);
      state.liveTimer = null;
      showToast("Live Stream Paused", "Automatic readings paused.", "info");
    }
  }

  /* ---------- Wire Events ---------- */
  function initEvents() {
    // Sidebar nav
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => navigate(btn.dataset.section));
    });
    document.querySelectorAll("[data-goto]").forEach((btn) => {
      btn.addEventListener("click", () => navigate(btn.dataset.goto));
    });

    $("mobileMenuBtn").addEventListener("click", openMobileSidebar);
    $("sidebarClose").addEventListener("click", closeMobileSidebar);
    $("sidebarBackdrop").addEventListener("click", closeMobileSidebar);
    $("notifBellBtn").addEventListener("click", () => navigate("alerts"));
    $("liveToggleBtn").addEventListener("click", toggleLiveStream);

    // Inject anomaly dropdown
    const injectBtn = $("injectMenuBtn");
    const injectMenu = $("injectDropdown");
    injectBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      injectMenu.classList.toggle("open");
    });
    document.addEventListener("click", () => injectMenu.classList.remove("open"));
    injectMenu.querySelectorAll(".dropdown-item").forEach((item) => {
      item.addEventListener("click", () => {
        injectMenu.classList.remove("open");
        triggerTick(item.dataset.scenario);
      });
    });

    // Dashboard period tabs
    $("dashPeriodTabs").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("dashPeriodTabs").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.dashPeriod = btn.dataset.period;
        loadDashboard();
      });
    });

    // Monitoring controls
    $("monPeriodTabs").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("monPeriodTabs").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.monPeriod = btn.dataset.period;
        loadMonitoring();
      });
    });
    let searchTimer;
    $("monSearch").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadMonitoring, 220);
    });
    $("monZoneFilter").addEventListener("change", loadMonitoring);
    $("monStatusFilter").addEventListener("change", loadMonitoring);

    // Anomaly controls
    $("anomWindowTabs").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("anomWindowTabs").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.anomWindow = Number(btn.dataset.hours);
        loadAnomalies();
      });
    });
    $("anomStatusFilter").addEventListener("change", loadAnomalies);
    $("anomZoneFilter").addEventListener("change", loadAnomalies);
    $("sensitivitySlider").addEventListener("input", (e) => {
      $("sensitivityValue").textContent = `${e.target.value}%`;
    });
    $("applySensitivityBtn").addEventListener("click", async () => {
      const sens = Number($("sensitivitySlider").value) / 100;
      await api("/api/settings", { method: "POST", body: JSON.stringify({ anomaly: { sensitivity: sens } }) });
      showToast("AI Model Re-Scored", `Sensitivity updated to ${Math.round(sens * 100)}%.`, "success");
      loadAnomalies();
    });

    // Alerts controls
    $("alertFilterTabs").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("alertFilterTabs").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.alertFilter = btn.dataset.filter;
        renderAlertsList();
      });
    });
    $("alertsFullList").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-alert-action]");
      if (!btn) return;
      const id = btn.dataset.alertId;
      const status = btn.dataset.alertAction;
      await api(`/api/alerts/${encodeURIComponent(id)}/status`, {
        method: "POST",
        body: JSON.stringify({ status }),
      });
      showToast("Alert Updated", `${id} marked as ${status}.`, "success");
      loadAlerts();
    });
    $("bulkAckBtn").addEventListener("click", async () => {
      const res = await api("/api/alerts/bulk-ack", { method: "POST" });
      showToast("Alerts Acknowledged", `${res.updated} active alert(s) acknowledged.`, "success");
      loadAlerts();
    });

    // Recommendations controls
    $("recCategoryTabs").querySelectorAll(".chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("recCategoryTabs").querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        state.recCategory = chip.dataset.cat;
        renderRecsGrid();
      });
    });
    $("recsFullGrid").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-rec-toggle]");
      if (!btn) return;
      const id = btn.dataset.recToggle;
      const implemented = btn.dataset.recImpl === "1";
      await api(`/api/recommendations/${encodeURIComponent(id)}/toggle`, {
        method: "POST",
        body: JSON.stringify({ implemented }),
      });
      showToast(
        implemented ? "Action Implemented" : "Action Reopened",
        `Savings tracker updated for ${id}.`,
        "success"
      );
      loadRecommendations();
    });

    // Reports print
    $("printReportBtn").addEventListener("click", () => window.print());

    // Settings forms
    $("setCurrency").addEventListener("change", (e) => {
      const defaults = { INR: 8.5, USD: 0.14, EUR: 0.22, GBP: 0.24 };
      $("setTariff").value = defaults[e.target.value] ?? 8.5;
    });
    $("setMeterMode").addEventListener("change", toggleMeterFields);

    $("settingsFacilityForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        facility_name: $("setFacilityName").value.trim(),
        facility_type: $("setFacilityType").value.trim(),
        floor_area_sqft: Number($("setFloorArea").value),
        monthly_budget_kwh: Number($("setBudgetKwh").value),
        currency: $("setCurrency").value,
        tariff_per_kwh: Number($("setTariff").value),
        co2_kg_per_kwh: Number($("setCo2").value),
        anomaly: {
          warning_pct_threshold: Number($("setWarnPct").value),
          critical_pct_threshold: Number($("setCritPct").value),
        },
        notifications: { email_recipient: $("setEmail").value.trim() },
      };
      const res = await api("/api/settings", { method: "POST", body: JSON.stringify(payload) });
      state.facilityName = res.settings.facility_name;
      showToast("Settings Saved", "Dashboard tariff, currency & AI thresholds updated.", "success");
      loadDashboard();
    });

    $("settingsMeterForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        smart_meter: {
          mode: $("setMeterMode").value,
          device_id: $("setDeviceId").value.trim(),
          endpoint_url: $("setEndpointUrl").value.trim(),
          mqtt_broker: $("setMqttBroker").value.trim(),
          mqtt_topic: $("setMqttTopic").value.trim(),
        },
      };
      const res = await api("/api/settings", { method: "POST", body: JSON.stringify(payload) });
      renderMeterStatus(res.meter);
      updateSidebarMeter(res.meter);
      showToast("Smart Meter Updated", `Adapter switched to ${res.meter.mode.toUpperCase()} mode.`, "success");
    });

    $("testMeterBtn").addEventListener("click", async () => {
      const res = await api("/api/meter/test", {
        method: "POST",
        body: JSON.stringify({
          mode: $("setMeterMode").value,
          device_id: $("setDeviceId").value.trim(),
          endpoint_url: $("setEndpointUrl").value.trim(),
          mqtt_broker: $("setMqttBroker").value.trim(),
          mqtt_topic: $("setMqttTopic").value.trim(),
        }),
      });
      renderMeterStatus(res);
      showToast("Adapter Health Check", `${res.status.toUpperCase()} — ${res.protocol}`, "info");
    });

    $("resetDemoBtn").addEventListener("click", async () => {
      if (!confirm("Reset WattWise demo readings, alerts, and recommendation progress?")) return;
      await api("/api/demo/reset", { method: "POST" });
      showToast("Demo Reset", "Fresh 30-day dataset regenerated cleanly.", "success");
      loadSectionData(state.section);
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    initEvents();
    loadDashboard();
  });
})();
