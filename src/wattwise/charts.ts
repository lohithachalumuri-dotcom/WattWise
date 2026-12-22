/* ==========================================================================
   WattWise — Interactive Chart.js Builders (TypeScript port of charts.js)
   Uses the locally bundled Chart.js UMD script loaded in index.html.
   ========================================================================== */

import type {
  AnomaliesResponse,
  AnomalyStatus,
  HourlyProfiles,
  SeriesData,
  ZoneBreakdownItem,
} from './types';

interface ChartInstance {
  destroy(): void;
}

interface ChartConstructor {
  new (ctx: CanvasRenderingContext2D, config: unknown): ChartInstance;
  defaults: {
    font: { family: string; size: number };
    color: string;
    plugins: {
      legend: {
        labels: {
          usePointStyle: boolean;
          boxWidth: number;
          boxHeight: number;
          padding: number;
        };
      };
    };
  };
}

declare global {
  interface Window {
    Chart?: ChartConstructor;
  }
}

const instances: Record<string, ChartInstance> = {};

const COLORS = {
  purple: '#0F766E',
  blue: '#0284C7',
  sky: '#38BDF8',
  danger: '#DC2626',
  warning: '#F59E0B',
  grid: 'rgba(100, 116, 139, 0.16)',
  tick: '#64748B',
};

let defaultsReady = false;

function ensureDefaults(): ChartConstructor | null {
  const ChartLib = typeof window !== 'undefined' ? window.Chart : undefined;
  if (!ChartLib) return null;
  if (!defaultsReady) {
    ChartLib.defaults.font.family = '"Inter", "Segoe UI", system-ui, sans-serif';
    ChartLib.defaults.font.size = 12;
    ChartLib.defaults.color = COLORS.tick;
    ChartLib.defaults.plugins.legend.labels.usePointStyle = true;
    ChartLib.defaults.plugins.legend.labels.boxWidth = 8;
    ChartLib.defaults.plugins.legend.labels.boxHeight = 8;
    ChartLib.defaults.plugins.legend.labels.padding = 20;
    defaultsReady = true;
  }
  return ChartLib;
}

export function destroyChart(key: string): void {
  if (instances[key]) {
    instances[key].destroy();
    delete instances[key];
  }
}

function makeGradient(ctx: CanvasRenderingContext2D, colorTop: string, colorBottom: string) {
  const grad = ctx.createLinearGradient(0, 0, 0, 290);
  grad.addColorStop(0, colorTop);
  grad.addColorStop(1, colorBottom);
  return grad;
}

function statusPointColors(statuses: AnomalyStatus[] = []): string[] {
  return statuses.map((s) =>
    s === 'Critical' ? COLORS.danger : s === 'Warning' ? COLORS.warning : COLORS.blue,
  );
}

function statusPointRadii(statuses: AnomalyStatus[] = [], base = 3): number[] {
  return statuses.map((s) => (s === 'Critical' ? 7 : s === 'Warning' ? 5.5 : base));
}

export function renderConsumptionVsBaseline(
  canvasId: string,
  series: SeriesData,
  opts: { maxTicks?: number } = {},
): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const isBar = series.period === 'daily' || series.period === 'weekly' || series.period === 'monthly';
  const fillGrad = makeGradient(ctx, 'rgba(15, 118, 110, 0.22)', 'rgba(15, 118, 110, 0.01)');

  const datasets: Array<Record<string, unknown>> = [];
  if (!isBar) {
    datasets.push({
      label: 'Upper Normal Threshold',
      data: series.upper_band || [],
      borderColor: 'rgba(15, 118, 110, 0.28)',
      borderWidth: 1,
      borderDash: [4, 4],
      pointRadius: 0,
      fill: false,
      tension: 0.35,
    });
  }

  datasets.push({
    label: isBar ? 'Actual Consumption' : 'Actual Load',
    type: isBar ? 'bar' : 'line',
    data: series.actual || [],
    borderColor: isBar
      ? statusPointColors(series.statuses).map((c) => (c === COLORS.blue ? COLORS.purple : c))
      : COLORS.purple,
    backgroundColor: isBar
      ? (series.statuses || []).map((s) =>
          s === 'Critical'
            ? 'rgba(220, 38, 38, 0.85)'
            : s === 'Warning'
              ? 'rgba(245, 158, 11, 0.82)'
              : 'rgba(15, 118, 110, 0.82)',
        )
      : fillGrad,
    borderWidth: isBar ? 0 : 2.6,
    borderRadius: isBar ? 7 : 0,
    fill: !isBar,
    tension: 0.36,
    pointBackgroundColor: statusPointColors(series.statuses),
    pointBorderColor: '#ffffff',
    pointBorderWidth: 1.5,
    pointRadius: isBar ? 0 : statusPointRadii(series.statuses, 3),
    pointHoverRadius: 7,
    order: 1,
  });

  datasets.push({
    label: 'Expected Baseline',
    type: 'line',
    data: series.expected || [],
    borderColor: COLORS.blue,
    backgroundColor: 'transparent',
    borderWidth: 2,
    borderDash: [6, 5],
    pointRadius: 0,
    pointHoverRadius: 4,
    tension: 0.35,
    order: 0,
  });

  instances[canvasId] = new ChartLib(ctx, {
    type: isBar ? 'bar' : 'line',
    data: { labels: series.labels || [], datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end' },
        tooltip: {
          backgroundColor: '#0F172A',
          titleColor: '#FFFFFF',
          bodyColor: '#E0E7FF',
          padding: 12,
          cornerRadius: 10,
          callbacks: {
            title: (items: Array<{ dataIndex?: number; label?: string }>) => {
              const idx = items[0]?.dataIndex ?? 0;
              return series.full_labels?.[idx] || items[0]?.label || '';
            },
            label: (item: { parsed: { y: number }; dataset: { label: string } }) =>
              ` ${item.dataset.label}: ${Number(item.parsed.y || 0).toFixed(1)} kWh`,
            afterBody: (items: Array<{ dataIndex?: number }>) => {
              const idx = items[0]?.dataIndex ?? 0;
              const st = series.statuses?.[idx] || 'Normal';
              const reason = series.reasons?.[idx];
              const lines = [` Status: ${st}`];
              if (reason && st !== 'Normal') {
                lines.push(` Note: ${reason.slice(0, 76)}${reason.length > 76 ? '...' : ''}`);
              }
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
          title: { display: true, text: series.unit || 'kWh', color: COLORS.tick, font: { weight: 600 } },
        },
      },
    },
  });
}

export function renderZoneDonut(canvasId: string, zones: ZoneBreakdownItem[]): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  instances[canvasId] = new ChartLib(ctx, {
    type: 'doughnut',
    data: {
      labels: zones.map((z) => z.name),
      datasets: [
        {
          data: zones.map((z) => z.total_kwh),
          backgroundColor: zones.map((z) => z.color),
          borderColor: '#ffffff',
          borderWidth: 3,
          hoverOffset: 8,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '66%',
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#0F172A',
          padding: 10,
          cornerRadius: 10,
          callbacks: {
            label: (item: { dataIndex: number }) => {
              const z = zones[item.dataIndex];
              return ` ${z.name}: ${z.total_kwh.toLocaleString()} kWh (${z.share_pct}%)`;
            },
          },
        },
      },
    },
  });
}

export function renderZoneStackedBar(canvasId: string, series: SeriesData): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const zMap = series.zones;
  const defs = [
    { key: 'hvac' as const, label: 'HVAC & Cooling', color: '#0F766E' },
    { key: 'servers' as const, label: 'Servers & IT', color: '#1E3A5F' },
    { key: 'lighting' as const, label: 'Lighting', color: '#0284C7' },
    { key: 'lab' as const, label: 'Lab & Equipment', color: '#10B981' },
    { key: 'plugs' as const, label: 'Elevators & Plugs', color: '#38BDF8' },
  ];

  instances[canvasId] = new ChartLib(ctx, {
    type: 'bar',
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
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom' },
        tooltip: { backgroundColor: '#0F172A', padding: 10, cornerRadius: 10 },
      },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 10 } },
        y: { stacked: true, grid: { color: COLORS.grid }, title: { display: true, text: 'kWh' } },
      },
    },
  });
}

export function renderProfileChart(canvasId: string, profiles: HourlyProfiles): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

  instances[canvasId] = new ChartLib(ctx, {
    type: 'line',
    data: {
      labels: hours,
      datasets: [
        {
          label: 'Weekday Baseline',
          data: profiles.weekday_hourly_baseline || [],
          borderColor: COLORS.purple,
          backgroundColor: makeGradient(ctx, 'rgba(15, 118, 110, 0.2)', 'rgba(15, 118, 110, 0.01)'),
          borderWidth: 2.5,
          fill: true,
          tension: 0.4,
          pointRadius: 0,
        },
        {
          label: 'Weekend Baseline',
          data: profiles.weekend_hourly_baseline || [],
          borderColor: COLORS.sky,
          backgroundColor: 'rgba(56, 189, 248, 0.12)',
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
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom' },
        tooltip: { backgroundColor: '#0F172A', padding: 10, cornerRadius: 10 },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } },
        y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: 'kWh/hr' } },
      },
    },
  });
}

export function renderAnomalyTimeline(
  canvasId: string,
  timeline: AnomaliesResponse['timeline'],
): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  instances[canvasId] = new ChartLib(ctx, {
    type: 'line',
    data: {
      labels: timeline.labels || [],
      datasets: [
        {
          label: 'Normal Upper Envelope',
          data: timeline.upper_band || [],
          borderColor: 'rgba(2, 132, 199, 0.35)',
          backgroundColor: 'rgba(2, 132, 199, 0.08)',
          borderWidth: 1.2,
          borderDash: [4, 4],
          pointRadius: 0,
          fill: '+1',
          tension: 0.3,
        },
        {
          label: 'Expected Baseline',
          data: timeline.expected || [],
          borderColor: COLORS.blue,
          borderWidth: 1.6,
          pointRadius: 0,
          fill: false,
          tension: 0.3,
        },
        {
          label: 'Actual Consumption',
          data: timeline.actual || [],
          borderColor: COLORS.purple,
          borderWidth: 2,
          fill: false,
          tension: 0.28,
          pointBackgroundColor: statusPointColors(timeline.statuses),
          pointBorderColor: (timeline.statuses || []).map((s) => (s === 'Normal' ? 'transparent' : '#ffffff')),
          pointBorderWidth: 1.5,
          pointRadius: (timeline.statuses || []).map((s) => (s === 'Critical' ? 7 : s === 'Warning' ? 5 : 0)),
          pointHoverRadius: 7,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end' },
        tooltip: {
          backgroundColor: '#0F172A',
          padding: 12,
          cornerRadius: 10,
          callbacks: {
            afterBody: (items: Array<{ dataIndex?: number }>) => {
              const idx = items[0]?.dataIndex ?? 0;
              const st = timeline.statuses?.[idx] || 'Normal';
              const sc = timeline.scores?.[idx] ?? 0;
              return [` Anomaly Score: ${sc}/100 (${st})`];
            },
          },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } },
        y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: 'kWh/hr' } },
      },
    },
  });
}

export function renderScoreDistribution(
  canvasId: string,
  dist: AnomaliesResponse['distribution'],
): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const barColors = [
    '#0F766E', '#0D9488', '#0284C7', '#0369A1',
    '#F59E0B', '#F59E0B', '#EA580C', '#DC2626', '#B91C1C', '#991B1B',
  ];
  instances[canvasId] = new ChartLib(ctx, {
    type: 'bar',
    data: {
      labels: dist.labels || [],
      datasets: [
        {
          label: 'Readings Count',
          data: dist.counts || [],
          backgroundColor: barColors,
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { backgroundColor: '#0F172A', padding: 10, cornerRadius: 10 },
      },
      scales: {
        x: { grid: { display: false }, title: { display: true, text: 'Anomaly Score Range' } },
        y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: 'Hours' } },
      },
    },
  });
}

export function renderAnomalyByZone(
  canvasId: string,
  byZone: AnomaliesResponse['by_zone'],
): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  instances[canvasId] = new ChartLib(ctx, {
    type: 'bar',
    data: {
      labels: byZone.map((z) => z.zone),
      datasets: [
        {
          label: 'Excess Wastage (kWh)',
          data: byZone.map((z) => z.excess_kwh),
          backgroundColor: byZone.map((z) => z.color),
          borderRadius: 8,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#0F172A',
          padding: 10,
          cornerRadius: 10,
          callbacks: {
            label: (item: { dataIndex: number }) => {
              const z = byZone[item.dataIndex];
              return ` ${z.excess_kwh} kWh excess (${z.count} events)`;
            },
          },
        },
      },
      scales: {
        x: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: 'Excess kWh' } },
        y: { grid: { display: false } },
      },
    },
  });
}

export function renderReportMonthlyChart(canvasId: string, series: SeriesData): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  instances[canvasId] = new ChartLib(ctx, {
    type: 'bar',
    data: {
      labels: series.labels || [],
      datasets: [
        {
          label: 'Daily Usage (kWh)',
          data: series.actual || [],
          backgroundColor: 'rgba(15, 118, 110, 0.78)',
          borderRadius: 5,
          order: 2,
        },
        {
          label: 'Anomalous Excess (kWh)',
          data: series.excess || [],
          backgroundColor: 'rgba(220, 38, 38, 0.85)',
          borderRadius: 5,
          order: 1,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom' },
        tooltip: { backgroundColor: '#0F172A', padding: 10, cornerRadius: 10 },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } },
        y: { beginAtZero: true, grid: { color: COLORS.grid }, title: { display: true, text: 'kWh' } },
      },
    },
  });
}

export function renderZoneCostChart(
  canvasId: string,
  zones: ZoneBreakdownItem[],
  symbol: string,
): void {
  const ChartLib = ensureDefaults();
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas || !ChartLib) return;
  destroyChart(canvasId);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  instances[canvasId] = new ChartLib(ctx, {
    type: 'bar',
    data: {
      labels: zones.map((z) => z.name.split(' & ')),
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
          backgroundColor: '#0F172A',
          padding: 10,
          cornerRadius: 10,
          callbacks: {
            label: (item: { parsed: { y: number } }) =>
              ` ${symbol}${Number(item.parsed.y).toLocaleString(undefined, { maximumFractionDigits: 0 })}`,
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
