/* ==========================================================================
   WattWise — Interactive Chart.js Builders & Updaters
   ========================================================================== */

window.WattWiseCharts = (function () {
  const instances = {};

  const COLORS = {
    purple: "#6D28D9",
    purpleSoft: "rgba(109, 40, 217, 0.14)",
    blue: "#2563EB",
    blueSoft: "rgba(37, 99, 235, 0.12)",
    indigo: "#4F46E5",
    sky: "#38BDF8",
    violet: "#A855F7",
    warning: "#F59E0B",
    danger: "#DC2626",
    success: "#10B981",
    grid: "rgba(148, 163, 184, 0.16)",
    tick: "#64748B",
  };

  function setupDefaults() {
    if (typeof Chart === "undefined") return;
    Chart.defaults.font.family = '"Inter", "Segoe UI", system-ui, sans-serif';
    Chart.defaults.font.size = 12;
    Chart.defaults.color = COLORS.tick;
    Chart.defaults.plugins.legend.labels.usePointStyle = true;
    Chart.defaults.plugins.legend.labels.boxWidth = 8;
    Chart.defaults.plugins.legend.labels.boxHeight = 8;
    Chart.defaults.plugins.legend.labels.padding = 20;
  }

  function destroy(key) {
    if (instances[key]) {
      instances[key].destroy();
      delete instances[key];
    }
  }

  function makeGradient(ctx, colorTop, colorBottom) {
    const grad = ctx.createLinearGradient(0, 0, 0, 290);
    grad.addColorStop(0, colorTop);
    grad.addColorStop(1, colorBottom);
    return grad;
  }

  function statusPointColors(statuses) {
    return (statuses || []).map((s) =>
      s === "Critical" ? COLORS.danger : s === "Warning" ? COLORS.warning : COLORS.blue
    );
  }

  function statusPointRadii(statuses, base = 3) {
    return (statuses || []).map((s) =>
      s === "Critical" ? 7 : s === "Warning" ? 5.5 : base
    );
  }

  function renderConsumptionVsBaseline(canvasId, series, opts = {}) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    const isBar = series.period === "daily" || series.period === "weekly" || series.period === "monthly";
    const fillGrad = makeGradient(ctx, "rgba(109, 40, 217, 0.28)", "rgba(37, 99, 235, 0.01)");

    const datasets = [];

    if (!isBar) {
      datasets.push({
        label: "Upper Normal Threshold",
        data: series.upper_band || [],
        borderColor: "rgba(124, 58, 237, 0.22)",
        borderWidth: 1,
        borderDash: [4, 4],
        pointRadius: 0,
        fill: false,
        tension: 0.35,
      });
    }

    datasets.push({
      label: isBar ? "Actual Consumption" : "Actual Load",
      type: isBar ? "bar" : "line",
      data: series.actual || [],
      borderColor: isBar
        ? statusPointColors(series.statuses).map((c) => c === COLORS.blue ? COLORS.purple : c)
        : COLORS.purple,
      backgroundColor: isBar
        ? (series.statuses || []).map((s) =>
            s === "Critical"
              ? "rgba(220, 38, 38, 0.85)"
              : s === "Warning"
              ? "rgba(245, 158, 11, 0.82)"
              : "rgba(109, 40, 217, 0.82)"
          )
        : fillGrad,
      borderWidth: isBar ? 0 : 2.6,
      borderRadius: isBar ? 7 : 0,
      fill: !isBar,
      tension: 0.36,
      pointBackgroundColor: statusPointColors(series.statuses),
      pointBorderColor: "#ffffff",
      pointBorderWidth: 1.5,
      pointRadius: isBar ? 0 : statusPointRadii(series.statuses, 3),
      pointHoverRadius: 7,
      order: 1,
    });

    datasets.push({
      label: "AI Expected Baseline",
      type: "line",
      data: series.expected || [],
      borderColor: COLORS.blue,
      backgroundColor: "transparent",
      borderWidth: 2,
      borderDash: [6, 5],
      pointRadius: 0,
      pointHoverRadius: 4,
      tension: 0.35,
      order: 0,
    });

    instances[canvasId] = new Chart(ctx, {
      type: isBar ? "bar" : "line",
      data: { labels: series.labels || [], datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "top", align: "end" },
          tooltip: {
            backgroundColor: "#16123B",
            titleColor: "#FFFFFF",
            bodyColor: "#E0E7FF",
            padding: 12,
            cornerRadius: 10,
            callbacks: {
              title: (items) => {
                const idx = items[0]?.dataIndex ?? 0;
                return (series.full_labels && series.full_labels[idx]) || items[0]?.label || "";
              },
              label: (item) => {
                const val = Number(item.parsed.y || 0).toFixed(1);
                return ` ${item.dataset.label}: ${val} kWh`;
              },
              afterBody: (items) => {
                const idx = items[0]?.dataIndex ?? 0;
                const st = series.statuses?.[idx] || "Normal";
                const reason = series.reasons?.[idx];
                const lines = [` Status: ${st}`];
                if (reason && st !== "Normal") lines.push(` AI Note: ${reason.slice(0, 76)}${reason.length > 76 ? "..." : ""}`);
                return lines;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: opts.maxTicks || 10 },
          },
          y: {
            beginAtZero: true,
            grid: { color: COLORS.grid },
            title: { display: true, text: series.unit || "kWh", color: COLORS.tick, font: { weight: 600 } },
          },
        },
      },
    });
  }

  function renderZoneDonut(canvasId, zones) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    instances[canvasId] = new Chart(ctx, {
      type: "doughnut",
      data: {
        labels: zones.map((z) => z.name),
        datasets: [
          {
            data: zones.map((z) => z.total_kwh),
            backgroundColor: zones.map((z) => z.color),
            borderColor: "#ffffff",
            borderWidth: 3,
            hoverOffset: 8,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "66%",
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#16123B",
            padding: 10,
            cornerRadius: 10,
            callbacks: {
              label: (item) => {
                const z = zones[item.dataIndex];
                return ` ${z.name}: ${z.total_kwh.toLocaleString()} kWh (${z.share_pct}%)`;
              },
            },
          },
        },
      },
    });
  }

  function renderZoneStackedBar(canvasId, series) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    const zMap = series.zones || {};
    const defs = [
      { key: "hvac", label: "HVAC & Cooling", color: "#6D28D9" },
      { key: "servers", label: "Servers & IT", color: "#7C3AED" },
      { key: "lighting", label: "Lighting", color: "#2563EB" },
      { key: "lab", label: "Lab & Equipment", color: "#A855F7" },
      { key: "plugs", label: "Elevators & Plugs", color: "#38BDF8" },
    ];

    instances[canvasId] = new Chart(ctx, {
      type: "bar",
      data: {
        labels: series.labels || [],
        datasets: defs.map((d) => ({
          label: d.label,
          data: zMap[d.key] || [],
          backgroundColor: d.color,
          borderRadius: 2,
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom" },
          tooltip: { backgroundColor: "#16123B", padding: 10, cornerRadius: 10 },
        },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 10 } },
          y: { stacked: true, grid: { color: COLORS.grid }, title: { display: true, text: "kWh" } },
        },
      },
    });
  }

  function renderProfileChart(canvasId, profiles) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

    instances[canvasId] = new Chart(ctx, {
      type: "line",
      data: {
        labels: hours,
        datasets: [
          {
            label: "Weekday Baseline",
            data: profiles.weekday_hourly_baseline || [],
            borderColor: COLORS.purple,
            backgroundColor: makeGradient(ctx, "rgba(109,40,217,0.22)", "rgba(109,40,217,0.01)"),
            borderWidth: 2.5,
            fill: true,
            tension: 0.4,
            pointRadius: 0,
          },
          {
            label: "Weekend Baseline",
            data: profiles.weekend_hourly_baseline || [],
            borderColor: COLORS.sky,
            backgroundColor: "rgba(56, 189, 248, 0.12)",
            borderWidth: 2.2,
            borderDash: [5, 4],
            fill: true,
            tension: 0.4,
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom" },
          tooltip: { backgroundColor: "#16123B", padding: 10, cornerRadius: 10 },
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } },
          y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: "kWh/hr" } },
        },
      },
    });
  }

  function renderAnomalyTimeline(canvasId, timeline) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    instances[canvasId] = new Chart(ctx, {
      type: "line",
      data: {
        labels: timeline.labels || [],
        datasets: [
          {
            label: "Normal Upper Envelope",
            data: timeline.upper_band || [],
            borderColor: "rgba(37, 99, 235, 0.35)",
            backgroundColor: "rgba(59, 130, 246, 0.08)",
            borderWidth: 1.2,
            borderDash: [4, 4],
            pointRadius: 0,
            fill: "+1",
            tension: 0.3,
          },
          {
            label: "Expected Baseline",
            data: timeline.expected || [],
            borderColor: COLORS.blue,
            borderWidth: 1.6,
            pointRadius: 0,
            fill: false,
            tension: 0.3,
          },
          {
            label: "Actual Consumption",
            data: timeline.actual || [],
            borderColor: COLORS.purple,
            borderWidth: 2,
            fill: false,
            tension: 0.28,
            pointBackgroundColor: statusPointColors(timeline.statuses),
            pointBorderColor: (timeline.statuses || []).map((s) => (s === "Normal" ? "transparent" : "#ffffff")),
            pointBorderWidth: 1.5,
            pointRadius: (timeline.statuses || []).map((s) => (s === "Critical" ? 7 : s === "Warning" ? 5 : 0)),
            pointHoverRadius: 7,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "top", align: "end" },
          tooltip: {
            backgroundColor: "#16123B",
            padding: 12,
            cornerRadius: 10,
            callbacks: {
              afterBody: (items) => {
                const idx = items[0]?.dataIndex ?? 0;
                const st = timeline.statuses?.[idx] || "Normal";
                const sc = timeline.scores?.[idx] ?? 0;
                return [` AI Score: ${sc}/100 (${st})`];
              },
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } },
          y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: "kWh/hr" } },
        },
      },
    });
  }

  function renderScoreDistribution(canvasId, dist) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    const barColors = [
      "#3B82F6", "#3B82F6", "#6366F1", "#7C3AED",
      "#F59E0B", "#F59E0B", "#EA580C", "#DC2626", "#B91C1C", "#991B1B",
    ];
    instances[canvasId] = new Chart(ctx, {
      type: "bar",
      data: {
        labels: dist.labels || [],
        datasets: [
          {
            label: "Readings Count",
            data: dist.counts || [],
            backgroundColor: barColors,
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { backgroundColor: "#16123B", padding: 10, cornerRadius: 10 } },
        scales: {
          x: { grid: { display: false }, title: { display: true, text: "AI Anomaly Score Range" } },
          y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: "Hours" } },
        },
      },
    });
  }

  function renderAnomalyByZone(canvasId, byZone) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    instances[canvasId] = new Chart(ctx, {
      type: "bar",
      data: {
        labels: byZone.map((z) => z.zone),
        datasets: [
          {
            label: "Excess Wastage (kWh)",
            data: byZone.map((z) => z.excess_kwh),
            backgroundColor: byZone.map((z) => z.color),
            borderRadius: 8,
          },
        ],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#16123B",
            padding: 10,
            cornerRadius: 10,
            callbacks: {
              label: (item) => {
                const z = byZone[item.dataIndex];
                return ` ${z.excess_kwh} kWh excess (${z.count} events)`;
              },
            },
          },
        },
        scales: {
          x: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: "Excess kWh" } },
          y: { grid: { display: false } },
        },
      },
    });
  }

  function renderReportMonthlyChart(canvasId, series) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    instances[canvasId] = new Chart(ctx, {
      type: "bar",
      data: {
        labels: series.labels || [],
        datasets: [
          {
            label: "Daily Usage (kWh)",
            data: series.actual || [],
            backgroundColor: "rgba(37, 99, 235, 0.72)",
            borderRadius: 5,
            order: 2,
          },
          {
            label: "Anomalous Excess (kWh)",
            data: series.excess || [],
            backgroundColor: "rgba(220, 38, 38, 0.85)",
            borderRadius: 5,
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom" },
          tooltip: { backgroundColor: "#16123B", padding: 10, cornerRadius: 10 },
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } },
          y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: "kWh" } },
        },
      },
    });
  }

  function renderZoneCostChart(canvasId, zones, symbol) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === "undefined") return;
    destroy(canvasId);

    const ctx = canvas.getContext("2d");
    instances[canvasId] = new Chart(ctx, {
      type: "bar",
      data: {
        labels: zones.map((z) => z.name.split(" & ")),
        datasets: [
          {
            label: `30-Day Cost (${symbol})`,
            data: zones.map((z) => z.cost),
            backgroundColor: zones.map((z) => z.color),
            borderRadius: 8,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#16123B",
            padding: 10,
            cornerRadius: 10,
            callbacks: {
              label: (item) => ` ${symbol}${Number(item.parsed.y).toLocaleString(undefined, { maximumFractionDigits: 0 })}`,
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, font: { size: 11 } } },
          y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: symbol } },
        },
      },
    });
  }

  setupDefaults();

  return {
    renderConsumptionVsBaseline,
    renderZoneDonut,
    renderZoneStackedBar,
    renderProfileChart,
    renderAnomalyTimeline,
    renderScoreDistribution,
    renderAnomalyByZone,
    renderReportMonthlyChart,
    renderZoneCostChart,
  };
})();
