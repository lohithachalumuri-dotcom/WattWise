/**
 * WattWise Browser-Only Engine — Full 1:1 port of Flask app.py routes.
 *
 * Replaces every HTTP /api/* endpoint with fast, synchronous/promise-free
 * in-browser TypeScript functions backed by localStorage.
 */

import { analyzeReadings, analyzeSingleConsumption } from './anomalyDetector';
import {
  clearRuntimeStates,
  CURRENCY_RATES,
  getCurrencySymbol,
  loadAlertStates,
  loadRecStates,
  loadSettings,
  saveAlertState,
  saveAlertStatesBulk,
  saveRecState,
  saveSettings,
} from './configStore';
import { buildSampleCsvTemplate, parseCsvReadings } from './csvImport';
import {
  appendCustomReading,
  formatIsoLocal,
  getScenarios,
  loadReadings,
  parseIsoLocal,
  saveReadings,
  ZONE_COLORS,
  ZONE_KEYS,
  ZONES,
} from './dataGenerator';
import { createMeterAdapter } from './meterAdapter';
import { buildScenarioRecommendations, generateRecommendations } from './recommendations';
import type {
  AlertItem,
  AlertsResponse,
  AlertState,
  AnalysisResult,
  AnalyzedReading,
  AnomaliesResponse,
  AnomalyStatus,
  EnergyReading,
  KpiSummary,
  MeterHealth,
  MonitoringResponse,
  OverviewResponse,
  PartialSettingsUpdate,
  Period,
  RecommendationsResponse,
  ReportsResponse,
  ScenarioRecommendation,
  SeriesData,
  SettingsResponse,
  SingleConsumptionAnalysis,
  SmartMeterConfig,
  TickResponse,
  WattWiseSettings,
  ZoneBreakdownItem,
  ZoneKey,
  ZonesMap,
} from './types';

const ZONE_KEY_LIST = Object.values(ZONE_KEYS) as ZoneKey[];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function round(val: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function safeFloat(value: unknown, name: string, allowZero = true): number {
  const num = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(num)) {
    throw new Error(`'${name}' must be a valid finite number.`);
  }
  if (num < 0 || (!allowZero && num === 0)) {
    throw new Error(`'${name}' must be ${allowZero ? 'non-negative' : 'greater than 0'}.`);
  }
  return num;
}

function parseDateYmd(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatDateLabel(ts: string): { date_label: string; time_label: string } {
  const dt = parseIsoLocal(ts) ?? new Date();
  return {
    date_label: `${MONTHS_SHORT[dt.getMonth()]} ${pad2(dt.getDate())}, ${dt.getFullYear()}`,
    time_label: `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`,
  };
}

class WattWiseEngine {
  private readings: EnergyReading[] = loadReadings();
  private analysisCache: AnalysisResult | null = null;
  private cacheKey = '';

  private computeCacheKey(records: EnergyReading[], settings: WattWiseSettings): string {
    const last = records[records.length - 1];
    const anom = settings.anomaly;
    return [
      records.length,
      last?.id ?? 'empty',
      last?.total_kwh ?? 0,
      anom.sensitivity,
      anom.warning_pct_threshold,
      anom.critical_pct_threshold,
      settings.tariff_per_kwh,
      settings.co2_kg_per_kwh,
    ].join('|');
  }

  private getState() {
    const settings = loadSettings();
    const key = this.computeCacheKey(this.readings, settings);
    if (!this.analysisCache || key !== this.cacheKey) {
      this.analysisCache = analyzeReadings(this.readings, settings);
      this.cacheKey = key;
    }
    const alertStates = loadAlertStates();
    const recStates = loadRecStates();
    const recs = generateRecommendations(this.analysisCache, settings, recStates);
    return {
      settings,
      analysis: this.analysisCache,
      alertStates,
      recs,
    };
  }

  private buildAlerts(
    analysis: AnalysisResult,
    alertStates: Record<string, AlertState>,
    tariff: number,
  ): AlertItem[] {
    return analysis.anomalies.map((a) => {
      const alertId = `ALT-${a.id}`;
      const state: AlertState = alertStates[alertId] ?? 'Active';
      const { date_label, time_label } = formatDateLabel(a.timestamp);
      return {
        id: alertId,
        reading_id: a.id,
        timestamp: a.timestamp,
        date_label,
        time_label,
        severity: a.status as Exclude<AnomalyStatus, 'Normal'>,
        state,
        zone: a.primary_zone,
        actual_kwh: a.total_kwh,
        expected_kwh: a.expected_kwh,
        excess_kwh: a.excess_kwh,
        excess_pct: a.deviation_pct,
        excess_cost: round(a.excess_kwh * tariff, 2),
        ai_score: a.ai_score,
        confidence_pct: a.confidence_pct,
        sudden_spike: Boolean(a.sudden_spike),
        delta_prev_pct: a.delta_prev_pct,
        reason: a.reason,
        zone_drivers: a.zone_drivers,
        injected_scenario: a.injected_scenario,
      };
    });
  }

  private aggregateSeries(analyzed: AnalyzedReading[], period: Period, tariff: number): SeriesData {
    if (period === '24h') {
      const subset = analyzed.slice(-24);
      const zones = {} as Record<ZoneKey, number[]>;
      for (const zk of ZONE_KEY_LIST) zones[zk] = subset.map((r) => r.zones[zk] ?? 0);
      return {
        period: '24h',
        title: 'Hourly Consumption (Last 24 Hours)',
        unit: 'kWh/hr',
        labels: subset.map((r) => r.timestamp.slice(11, 16)),
        full_labels: subset.map((r) => {
          const dt = parseIsoLocal(r.timestamp) ?? new Date();
          return `${MONTHS_SHORT[dt.getMonth()]} ${pad2(dt.getDate())}, ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        }),
        actual: subset.map((r) => r.total_kwh),
        expected: subset.map((r) => r.expected_kwh),
        upper_band: subset.map((r) => r.upper_band_kwh),
        lower_band: subset.map((r) => r.lower_band_kwh),
        statuses: subset.map((r) => r.status),
        excess: subset.map((r) => r.excess_kwh),
        costs: subset.map((r) => round(r.total_kwh * tariff, 2)),
        reasons: subset.map((r) => r.reason),
        zones,
      };
    }

    const byDate = new Map<string, AnalyzedReading[]>();
    for (const r of analyzed) {
      const arr = byDate.get(r.date) ?? [];
      arr.push(r);
      byDate.set(r.date, arr);
    }
    const datesSorted = Array.from(byDate.keys()).sort();

    if (period === 'daily') {
      const tail = datesSorted.slice(-7);
      const zonesAgg: Record<ZoneKey, number[]> = { hvac: [], lighting: [], servers: [], plugs: [], lab: [] };
      const labels: string[] = [];
      const full_labels: string[] = [];
      const actual: number[] = [];
      const expected: number[] = [];
      const upper_band: number[] = [];
      const lower_band: number[] = [];
      const statuses: AnomalyStatus[] = [];
      const excess: number[] = [];
      const costs: number[] = [];
      const reasons: string[] = [];
      const wkShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

      for (const d of tail) {
        const rows = byDate.get(d)!;
        const dt = parseDateYmd(d);
        labels.push(`${wkShort[dt.getDay()]} ${pad2(dt.getDate())}`);
        full_labels.push(`${DAYS_LONG[dt.getDay()]}, ${MONTHS_SHORT[dt.getMonth()]} ${pad2(dt.getDate())}, ${dt.getFullYear()}`);
        const act = round(rows.reduce((s, x) => s + x.total_kwh, 0), 1);
        const exp = round(rows.reduce((s, x) => s + x.expected_kwh, 0), 1);
        const exc = round(rows.filter((x) => x.status !== 'Normal').reduce((s, x) => s + x.excess_kwh, 0), 1);
        const cntAnom = rows.filter((x) => x.status !== 'Normal').length;
        const st: AnomalyStatus = rows.some((x) => x.status === 'Critical')
          ? 'Critical'
          : rows.some((x) => x.status === 'Warning')
            ? 'Warning'
            : 'Normal';
        actual.push(act);
        expected.push(exp);
        upper_band.push(round(exp * 1.15, 1));
        lower_band.push(round(exp * 0.85, 1));
        statuses.push(st);
        excess.push(exc);
        costs.push(round(act * tariff, 2));
        reasons.push(cntAnom ? `${cntAnom} anomalous hour(s)` : 'Within normal range');
        for (const zk of ZONE_KEY_LIST) {
          zonesAgg[zk].push(round(rows.reduce((s, x) => s + (x.zones[zk] ?? 0), 0), 1));
        }
      }
      return {
        period: 'daily',
        title: 'Daily Energy Usage (Last 7 Days)',
        unit: 'kWh/day',
        labels,
        full_labels,
        actual,
        expected,
        upper_band,
        lower_band,
        statuses,
        excess,
        costs,
        reasons,
        zones: zonesAgg,
      };
    }

    if (period === 'weekly') {
      const tail = datesSorted.length >= 28 ? datesSorted.slice(-28) : datesSorted;
      const chunks: string[][] = [];
      for (let i = 0; i < tail.length; i += 7) {
        chunks.push(tail.slice(i, i + 7));
      }
      const zonesAgg: Record<ZoneKey, number[]> = { hvac: [], lighting: [], servers: [], plugs: [], lab: [] };
      const labels: string[] = [];
      const full_labels: string[] = [];
      const actual: number[] = [];
      const expected: number[] = [];
      const upper_band: number[] = [];
      const lower_band: number[] = [];
      const statuses: AnomalyStatus[] = [];
      const excess: number[] = [];
      const costs: number[] = [];
      const reasons: string[] = [];

      chunks.forEach((ch, idx) => {
        const rows = ch.flatMap((d) => byDate.get(d)!);
        const dt0 = parseDateYmd(ch[0]);
        const dt1 = parseDateYmd(ch[ch.length - 1]);
        const d0 = `${MONTHS_SHORT[dt0.getMonth()]} ${pad2(dt0.getDate())}`;
        const d1 = `${MONTHS_SHORT[dt1.getMonth()]} ${pad2(dt1.getDate())}`;
        labels.push(`Week ${idx + 1} (${d0})`);
        full_labels.push(`Week ${idx + 1}: ${d0} – ${d1}`);
        const act = round(rows.reduce((s, x) => s + x.total_kwh, 0), 1);
        const exp = round(rows.reduce((s, x) => s + x.expected_kwh, 0), 1);
        const exc = round(rows.filter((x) => x.status !== 'Normal').reduce((s, x) => s + x.excess_kwh, 0), 1);
        const cntAnom = rows.filter((x) => x.status !== 'Normal').length;
        const st: AnomalyStatus = rows.some((x) => x.status === 'Critical')
          ? 'Critical'
          : rows.some((x) => x.status === 'Warning')
            ? 'Warning'
            : 'Normal';
        actual.push(act);
        expected.push(exp);
        upper_band.push(round(exp * 1.12, 1));
        lower_band.push(round(exp * 0.88, 1));
        statuses.push(st);
        excess.push(exc);
        costs.push(round(act * tariff, 2));
        reasons.push(`${cntAnom} anomalous hour(s) in week`);
        for (const zk of ZONE_KEY_LIST) {
          zonesAgg[zk].push(round(rows.reduce((s, x) => s + (x.zones[zk] ?? 0), 0), 1));
        }
      });

      return {
        period: 'weekly',
        title: 'Weekly Energy Usage (4-Week Rollup)',
        unit: 'kWh/week',
        labels,
        full_labels,
        actual,
        expected,
        upper_band,
        lower_band,
        statuses,
        excess,
        costs,
        reasons,
        zones: zonesAgg,
      };
    }

    // monthly (30 daily bars)
    const tail = datesSorted.slice(-30);
    const zonesAgg: Record<ZoneKey, number[]> = { hvac: [], lighting: [], servers: [], plugs: [], lab: [] };
    const labels: string[] = [];
    const full_labels: string[] = [];
    const actual: number[] = [];
    const expected: number[] = [];
    const upper_band: number[] = [];
    const lower_band: number[] = [];
    const statuses: AnomalyStatus[] = [];
    const excess: number[] = [];
    const costs: number[] = [];
    const reasons: string[] = [];

    for (const d of tail) {
      const rows = byDate.get(d)!;
      const dt = parseDateYmd(d);
      labels.push(`${MONTHS_SHORT[dt.getMonth()]} ${pad2(dt.getDate())}`);
      full_labels.push(`${DAYS_LONG[dt.getDay()]}, ${MONTHS_SHORT[dt.getMonth()]} ${pad2(dt.getDate())}, ${dt.getFullYear()}`);
      const act = round(rows.reduce((s, x) => s + x.total_kwh, 0), 1);
      const exp = round(rows.reduce((s, x) => s + x.expected_kwh, 0), 1);
      const exc = round(rows.filter((x) => x.status !== 'Normal').reduce((s, x) => s + x.excess_kwh, 0), 1);
      const cntAnom = rows.filter((x) => x.status !== 'Normal').length;
      const st: AnomalyStatus = rows.some((x) => x.status === 'Critical')
        ? 'Critical'
        : rows.some((x) => x.status === 'Warning')
          ? 'Warning'
          : 'Normal';
      actual.push(act);
      expected.push(exp);
      upper_band.push(round(exp * 1.15, 1));
      lower_band.push(round(exp * 0.85, 1));
      statuses.push(st);
      excess.push(exc);
      costs.push(round(act * tariff, 2));
      reasons.push(cntAnom ? `${cntAnom} anomalous hour(s)` : 'Normal');
      for (const zk of ZONE_KEY_LIST) {
        zonesAgg[zk].push(round(rows.reduce((s, x) => s + (x.zones[zk] ?? 0), 0), 1));
      }
    }

    return {
      period: 'monthly',
      title: 'Monthly Energy Usage (Last 30 Days)',
      unit: 'kWh/day',
      labels,
      full_labels,
      actual,
      expected,
      upper_band,
      lower_band,
      statuses,
      excess,
      costs,
      reasons,
      zones: zonesAgg,
    };
  }

  private computeKpis(state: ReturnType<WattWiseEngine['getState']>): KpiSummary {
    const { settings, analysis, recs } = state;
    const analyzed = analysis.analyzed;
    const tariff = Number(settings.tariff_per_kwh ?? 8.5);
    const co2Factor = Number(settings.co2_kg_per_kwh ?? 0.71);
    const currencySymbol = getCurrencySymbol(settings.currency);

    const latest = analyzed[analyzed.length - 1];
    const todayDate = latest?.date ?? '';
    const todayRows = analyzed.filter((r) => r.date === todayDate);
    const todayKwh = round(todayRows.reduce((s, r) => s + r.total_kwh, 0), 1);
    const todayExpected = round(todayRows.reduce((s, r) => s + r.expected_kwh, 0), 1);
    const todayDeltaPct = round(((todayKwh - todayExpected) / Math.max(todayExpected, 1.0)) * 100.0, 1);

    const last24 = analyzed.slice(-24);
    const last24Kwh = round(last24.reduce((s, r) => s + r.total_kwh, 0), 1);
    const prev24 = analyzed.slice(-48, -24);
    const prev24Kwh = prev24.length > 0 ? round(prev24.reduce((s, r) => s + r.total_kwh, 0), 1) : last24Kwh;
    const last7dKwh = round(analyzed.slice(-168).reduce((s, r) => s + r.total_kwh, 0), 1);

    const last30d = analyzed.slice(-720);
    const uniqueDays = Math.max(1, new Set(last30d.map((r) => r.date)).size);
    const totalKwh = round(last30d.reduce((s, r) => s + r.total_kwh, 0), 1);
    const avgDailyKwh = round(totalKwh / uniqueDays, 1);
    const estCost = round(totalKwh * tariff, 2);
    const estCo2Kg = round(totalKwh * co2Factor, 1);

    const summary = analysis.summary;
    const excessKwh = Number(summary.total_excess_kwh ?? 0);
    const wastagePct = Number(summary.wastage_pct ?? 0);
    const excessCost = round(excessKwh * tariff, 2);

    const zoneBreakdown: ZoneBreakdownItem[] = ZONES.map((zname) => {
      const zk = ZONE_KEYS[zname];
      const zKwh = round(last30d.reduce((s, r) => s + (r.zones[zk] ?? 0), 0), 1);
      const zCurr = round(latest?.zones[zk] ?? 0, 2);
      const zPct = round((zKwh / Math.max(totalKwh, 1.0)) * 100.0, 1);
      return {
        key: zk,
        name: zname,
        total_kwh: zKwh,
        current_kwh: zCurr,
        share_pct: zPct,
        cost: round(zKwh * tariff, 2),
        color: ZONE_COLORS[zname],
      };
    });

    const recent6 = analyzed.slice(-6);
    const recentCrit = recent6.filter((r) => r.status === 'Critical').length;
    const currentStatus: AnomalyStatus = latest?.status ?? 'Normal';
    let buildingStatus: AnomalyStatus;
    let buildingStatusNote: string;
    if (currentStatus === 'Normal' && recentCrit > 0) {
      buildingStatus = 'Warning';
      buildingStatusNote = `${recentCrit} critical spike(s) detected in the last 6 hours — monitor closely.`;
    } else if (currentStatus !== 'Normal') {
      buildingStatus = currentStatus;
      buildingStatusNote = latest?.reason ?? 'Unusual power consumption detected.';
    } else {
      buildingStatus = 'Normal';
      buildingStatusNote = 'All 5 building zones are operating within expected baseline range.';
    }

    const budgetKwh = Number(settings.monthly_budget_kwh ?? 32000);

    return {
      currency: settings.currency,
      currency_symbol: currencySymbol,
      tariff_per_kwh: tariff,
      current_kwh: latest?.total_kwh ?? 0,
      current_expected_kwh: latest?.expected_kwh ?? 0,
      current_deviation_pct: latest?.deviation_pct ?? 0,
      current_timestamp: latest?.timestamp ?? '',
      current_status: currentStatus,
      building_status: buildingStatus,
      building_status_note: buildingStatusNote,
      power_factor: latest?.power_factor ?? 0.94,
      voltage_v: latest?.voltage_v ?? 230.0,
      temperature_c: latest?.temperature_c ?? 25.0,
      occupancy_pct: latest?.occupancy_pct ?? 50,
      today_kwh: todayKwh,
      today_expected_kwh: todayExpected,
      today_delta_pct: todayDeltaPct,
      last_24h_kwh: last24Kwh,
      prev_24h_kwh: prev24Kwh,
      last_7d_kwh: last7dKwh,
      total_kwh: totalKwh,
      avg_daily_kwh: avgDailyKwh,
      est_cost: estCost,
      est_co2_kg: estCo2Kg,
      wastage_pct: wastagePct,
      excess_kwh: round(excessKwh, 1),
      excess_cost: excessCost,
      anomaly_count: summary.anomaly_count,
      critical_count: summary.critical_count,
      warning_count: summary.warning_count,
      est_savings_kwh: recs.totals.potential_kwh,
      est_savings_cost: recs.totals.potential_cost,
      est_savings_co2_kg: recs.totals.potential_co2_kg,
      implemented_savings_kwh: recs.totals.implemented_kwh,
      implemented_savings_cost: recs.totals.implemented_cost,
      budget_kwh: budgetKwh,
      budget_used_pct: round((totalKwh / Math.max(budgetKwh, 1.0)) * 100.0, 1),
      zone_breakdown: zoneBreakdown,
      unique_days: uniqueDays,
      samples_count: analyzed.length,
    };
  }

  getOverview(): OverviewResponse {
    const state = this.getState();
    const { settings, analysis, alertStates, recs } = state;
    const tariff = Number(settings.tariff_per_kwh ?? 8.5);
    const kpis = this.computeKpis(state);
    const series = this.aggregateSeries(analysis.analyzed, '24h', tariff);
    const alerts = this.buildAlerts(analysis, alertStates, tariff);
    const activeAlerts = alerts.filter((a) => a.state === 'Active');

    return {
      kpis,
      series,
      recent_alerts: alerts.slice(0, 6),
      active_alert_count: activeAlerts.length,
      active_critical_count: activeAlerts.filter((a) => a.severity === 'Critical').length,
      top_recommendations: recs.recommendations.slice(0, 3),
      model_info: analysis.model_info,
      scenarios: getScenarios(),
      meter: createMeterAdapter(settings).healthCheck(),
      facility: {
        name: settings.facility_name,
        type: settings.facility_type,
        floor_area_sqft: settings.floor_area_sqft,
      },
    };
  }

  getMonitoring(params: {
    period?: Period;
    zone?: string;
    status?: string;
    search?: string;
    limit?: number;
  } = {}): MonitoringResponse {
    const period: Period =
      params.period && ['24h', 'daily', 'weekly', 'monthly'].includes(params.period)
        ? params.period
        : '24h';
    const zoneFilter = params.zone ?? 'all';
    const statusFilter = params.status ?? 'all';
    const search = (params.search ?? '').trim().toLowerCase();
    const limit = Math.max(10, Math.min(200, Number(params.limit ?? 50)));

    const state = this.getState();
    const tariff = Number(state.settings.tariff_per_kwh ?? 8.5);
    const analyzed = state.analysis.analyzed;
    const series = this.aggregateSeries(analyzed, period, tariff);
    const kpis = this.computeKpis(state);

    let rows = analyzed.slice(-240).reverse();
    if (statusFilter !== 'all') {
      rows = rows.filter((r) => r.status.toLowerCase() === statusFilter.toLowerCase());
    }
    if (zoneFilter !== 'all') {
      const zLow = zoneFilter.toLowerCase();
      rows = rows.filter(
        (r) => r.primary_zone.toLowerCase() === zLow || r.reason.toLowerCase().includes(zLow),
      );
    }
    if (search) {
      rows = rows.filter(
        (r) =>
          r.id.toLowerCase().includes(search) ||
          r.timestamp.toLowerCase().includes(search) ||
          r.reason.toLowerCase().includes(search) ||
          r.primary_zone.toLowerCase().includes(search) ||
          r.status.toLowerCase().includes(search),
      );
    }

    const weekdayVals = analyzed.filter((r) => !r.is_weekend).map((r) => r.total_kwh);
    const weekendVals = analyzed.filter((r) => r.is_weekend).map((r) => r.total_kwh);
    const peakReading = analyzed.length
      ? analyzed.reduce((best, r) => (r.total_kwh > best.total_kwh ? r : best), analyzed[0])
      : null;
    const lowestReading = analyzed.length
      ? analyzed.reduce((best, r) => (r.total_kwh < best.total_kwh ? r : best), analyzed[0])
      : null;

    return {
      kpis,
      series,
      meter: createMeterAdapter(state.settings).healthCheck(),
      profiles: state.analysis.profiles,
      comparison: {
        weekday_avg_kwh: round(
          weekdayVals.reduce((s, v) => s + v, 0) / Math.max(weekdayVals.length, 1),
          2,
        ),
        weekend_avg_kwh: round(
          weekendVals.reduce((s, v) => s + v, 0) / Math.max(weekendVals.length, 1),
          2,
        ),
        peak_reading: peakReading,
        lowest_reading: lowestReading,
      },
      readings: rows.slice(0, limit),
      total_matched: rows.length,
    };
  }

  getAnomalies(params: {
    hours?: number;
    status?: string;
    zone?: string;
  } = {}): AnomaliesResponse {
    const windowHours = Math.max(24, Math.min(720, Number(params.hours ?? 168)));
    const statusFilter = params.status ?? 'all';
    const zoneFilter = params.zone ?? 'all';

    const state = this.getState();
    const { analysis } = state;
    const analyzed = analysis.analyzed;
    const subset = analyzed.slice(-windowHours);
    let anomalies = analysis.anomalies;

    if (statusFilter !== 'all') {
      anomalies = anomalies.filter((a) => a.status.toLowerCase() === statusFilter.toLowerCase());
    }
    if (zoneFilter !== 'all') {
      anomalies = anomalies.filter((a) => a.primary_zone.toLowerCase() === zoneFilter.toLowerCase());
    }

    const bins = new Array<number>(10).fill(0);
    for (const r of analyzed) {
      const b = Math.min(9, Math.max(0, Math.floor(r.ai_score / 10)));
      bins[b] += 1;
    }

    const zoneCounts: Record<string, number> = {};
    const zoneExcess: Record<string, number> = {};
    for (const z of ZONES) {
      zoneCounts[z] = 0;
      zoneExcess[z] = 0;
    }
    for (const a of analysis.anomalies) {
      if (a.primary_zone in zoneCounts) {
        zoneCounts[a.primary_zone] += 1;
        zoneExcess[a.primary_zone] += a.excess_kwh;
      }
    }

    return {
      model_info: analysis.model_info,
      summary: analysis.summary,
      kpis: this.computeKpis(state),
      timeline: {
        labels: subset.map((r) => {
          const dt = parseIsoLocal(r.timestamp) ?? new Date();
          return `${MONTHS_SHORT[dt.getMonth()]} ${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        }),
        actual: subset.map((r) => r.total_kwh),
        expected: subset.map((r) => r.expected_kwh),
        upper_band: subset.map((r) => r.upper_band_kwh),
        scores: subset.map((r) => r.ai_score),
        statuses: subset.map((r) => r.status),
        reasons: subset.map((r) => r.reason),
      },
      distribution: {
        labels: ['0-10', '10-20', '20-30', '30-40', '40-50', '50-60', '60-70', '70-80', '80-90', '90-100'],
        counts: bins,
      },
      by_zone: ZONES.map((z) => ({
        zone: z,
        count: zoneCounts[z],
        excess_kwh: round(zoneExcess[z], 1),
        color: ZONE_COLORS[z],
      })),
      anomalies,
    };
  }

  getAlerts(): AlertsResponse {
    const state = this.getState();
    const tariff = Number(state.settings.tariff_per_kwh ?? 8.5);
    const alerts = this.buildAlerts(state.analysis, state.alertStates, tariff);
    const kpis = this.computeKpis(state);

    return {
      alerts,
      counts: {
        total: alerts.length,
        critical: alerts.filter((a) => a.severity === 'Critical').length,
        warning: alerts.filter((a) => a.severity === 'Warning').length,
        active: alerts.filter((a) => a.state === 'Active').length,
        acknowledged: alerts.filter((a) => a.state === 'Acknowledged').length,
        resolved: alerts.filter((a) => a.state === 'Resolved').length,
        active_critical: alerts.filter((a) => a.state === 'Active' && a.severity === 'Critical').length,
      },
      currency_symbol: kpis.currency_symbol,
    };
  }

  updateAlertStatus(alertId: string, newStatus: AlertState) {
    if (!['Active', 'Acknowledged', 'Resolved'].includes(newStatus)) {
      throw new Error('Invalid alert status.');
    }
    saveAlertState(alertId, newStatus);
    return { ok: true, alert_id: alertId, status: newStatus };
  }

  bulkAcknowledgeAlerts() {
    const state = this.getState();
    const tariff = Number(state.settings.tariff_per_kwh ?? 8.5);
    const alerts = this.buildAlerts(state.analysis, state.alertStates, tariff);
    const updates: Record<string, AlertState> = {};
    for (const a of alerts) {
      if (a.state === 'Active') updates[a.id] = 'Acknowledged';
    }
    const count = Object.keys(updates).length;
    if (count > 0) saveAlertStatesBulk(updates);
    return { ok: true, updated: count };
  }

  getRecommendations(): RecommendationsResponse {
    const state = this.getState();
    const kpis = this.computeKpis(state);
    return {
      ...state.recs,
      currency_symbol: kpis.currency_symbol,
      anomaly_count: kpis.anomaly_count,
    };
  }

  toggleRecommendation(recId: string, implemented: boolean) {
    saveRecState(recId, implemented);
    const state = this.getState();
    return { ok: true, rec_id: recId, implemented, totals: state.recs.totals };
  }

  getReports(): ReportsResponse {
    const state = this.getState();
    const { settings, analysis, alertStates, recs } = state;
    const tariff = Number(settings.tariff_per_kwh ?? 8.5);
    const kpis = this.computeKpis(state);
    const monthlySeries = this.aggregateSeries(analysis.analyzed, 'monthly', tariff);
    const alerts = this.buildAlerts(analysis, alertStates, tariff);

    const worstDays = monthlySeries.labels
      .map((lbl, i) => ({
        date: lbl,
        full_date: monthlySeries.full_labels[i],
        actual_kwh: monthlySeries.actual[i],
        expected_kwh: monthlySeries.expected[i],
        excess_kwh: monthlySeries.excess[i],
        cost: monthlySeries.costs[i],
        status: monthlySeries.statuses[i],
      }))
      .sort((a, b) => b.excess_kwh - a.excess_kwh)
      .slice(0, 5);

    const floorArea = Math.max(Number(settings.floor_area_sqft || 1), 1.0);
    return {
      generated_at: formatIsoLocal(new Date()).replace('T', ' '),
      facility: {
        name: settings.facility_name,
        type: settings.facility_type,
        floor_area_sqft: settings.floor_area_sqft,
        energy_intensity_kwh_sqft: round(kpis.total_kwh / floorArea, 3),
      },
      kpis,
      monthly_series: monthlySeries,
      profiles: analysis.profiles,
      model_info: analysis.model_info,
      worst_days: worstDays,
      recommendations_summary: recs.totals,
      recent_critical_alerts: alerts.filter((a) => a.severity === 'Critical').slice(0, 5),
    };
  }

  buildCsvReport(): { filename: string; content: string } {
    const state = this.getState();
    const tariff = Number(state.settings.tariff_per_kwh ?? 8.5);
    const escCsv = (v: unknown) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const header = [
      'Reading ID', 'Timestamp', 'Total kWh', 'Expected kWh', 'Deviation kWh',
      'Deviation %', 'Score', 'Status', 'Primary Zone', 'Est. Cost',
      'HVAC kWh', 'Lighting kWh', 'Servers kWh', 'Plugs kWh', 'Lab kWh',
      'Temp C', 'Occupancy %', 'Power Factor', 'Voltage V', 'Reason',
    ];
    const lines = [header.map(escCsv).join(',')];

    for (const r of state.analysis.analyzed) {
      lines.push(
        [
          r.id, r.timestamp, r.total_kwh, r.expected_kwh, r.deviation_kwh,
          r.deviation_pct, r.ai_score, r.status, r.primary_zone,
          round(r.total_kwh * tariff, 2),
          r.zones.hvac, r.zones.lighting, r.zones.servers,
          r.zones.plugs, r.zones.lab,
          r.temperature_c, r.occupancy_pct, r.power_factor, r.voltage_v,
          r.reason,
        ]
          .map(escCsv)
          .join(','),
      );
    }

    const d = new Date();
    const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
    return { filename: `wattwise-energy-report-${stamp}.csv`, content: lines.join('\r\n') };
  }

  buildJsonReport(): { filename: string; content: string } {
    const state = this.getState();
    const tariff = Number(state.settings.tariff_per_kwh ?? 8.5);
    const payload = {
      exported_at: formatIsoLocal(new Date()),
      facility: state.settings.facility_name,
      kpis: this.computeKpis(state),
      model_info: state.analysis.model_info,
      anomalies: state.analysis.anomalies,
      recommendations: state.recs.recommendations,
      alerts: this.buildAlerts(state.analysis, state.alertStates, tariff),
    };
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
    return { filename: `wattwise-audit-${stamp}.json`, content: JSON.stringify(payload, null, 2) };
  }

  downloadCsv(): void {
    const { filename, content } = this.buildCsvReport();
    triggerBrowserDownload(filename, content, 'text/csv;charset=utf-8');
  }

  downloadJson(): void {
    const { filename, content } = this.buildJsonReport();
    triggerBrowserDownload(filename, content, 'application/json;charset=utf-8');
  }

  getSettings(): SettingsResponse {
    const settings = loadSettings();
    return {
      settings,
      currencies: CURRENCY_RATES,
      meter: createMeterAdapter(settings).healthCheck(),
    };
  }

  updateSettings(updates: PartialSettingsUpdate): SettingsResponse & { ok: true } {
    const updated = saveSettings(updates);
    this.cacheKey = '';
    return {
      ok: true,
      settings: updated,
      currencies: CURRENCY_RATES,
      meter: createMeterAdapter(updated).healthCheck(),
    };
  }

  testMeter(override: Partial<SmartMeterConfig>): MeterHealth {
    const settings = loadSettings();
    const merged: WattWiseSettings = {
      ...settings,
      smart_meter: { ...settings.smart_meter, ...override },
    };
    return createMeterAdapter(merged).healthCheck();
  }

  simulateTick(scenario: string | null = null): TickResponse {
    const settings = loadSettings();
    const adapter = createMeterAdapter(settings);
    const { updated } = adapter.fetchNextReading(this.readings, scenario);
    this.readings = updated;
    this.cacheKey = '';

    const state = this.getState();
    const analyzedLatest = state.analysis.analyzed[state.analysis.analyzed.length - 1];
    const kpis = this.computeKpis(state);
    const tariff = Number(settings.tariff_per_kwh ?? 8.5);
    const alerts = this.buildAlerts(state.analysis, state.alertStates, tariff);
    const activeAlerts = alerts.filter((a) => a.state === 'Active');

    return {
      ok: true,
      reading: analyzedLatest,
      is_anomaly: analyzedLatest.status !== 'Normal',
      alert: alerts[0]?.reading_id === analyzedLatest.id ? alerts[0] : null,
      active_alert_count: activeAlerts.length,
      active_critical_count: activeAlerts.filter((a) => a.severity === 'Critical').length,
      kpis,
    };
  }

  analyzeCustom(payload: {
    current_kwh: number;
    normal_kwh?: number | null;
    historical_kwh?: number[] | null;
    period?: string;
    zone?: string;
    reason?: string;
    timestamp?: string;
  }): SingleConsumptionAnalysis & { ok: true; recommendations: ScenarioRecommendation[] } {
    const currentKwh = safeFloat(payload.current_kwh, 'current_kwh', true);
    const normalKwh = payload.normal_kwh != null ? safeFloat(payload.normal_kwh, 'normal_kwh', false) : null;
    let histKwh: number[] | null = null;
    if (payload.historical_kwh != null) {
      if (!Array.isArray(payload.historical_kwh)) {
        throw new Error("'historical_kwh' must be a list of numbers.");
      }
      histKwh = payload.historical_kwh.map((v) => safeFloat(v, 'historical_kwh[]', true));
    }

    const period = ['hour', 'day', 'week', 'month'].includes((payload.period ?? 'day').toLowerCase())
      ? (payload.period ?? 'day').toLowerCase()
      : 'day';
    const zone = (payload.zone ?? 'Building Main / Event Equipment').trim() || 'Building Main / Event Equipment';
    const settings = loadSettings();

    const analysis = analyzeSingleConsumption({
      current_kwh: currentKwh,
      settings,
      normal_kwh: normalKwh,
      historical_kwh: histKwh,
      period,
      zone,
      context: payload.reason ?? null,
      timestamp_str: payload.timestamp ?? null,
    });
    const recommendations = buildScenarioRecommendations({
      excess_kwh: analysis.excess_kwh,
      deviation_pct: analysis.deviation_pct,
      reason: analysis.possible_reason,
      zone,
      tariff: analysis.cost_analysis.tariff_per_kwh,
      co2_factor: Number(settings.co2_kg_per_kwh ?? 0.71),
      period,
    });

    return { ok: true, ...analysis, recommendations };
  }

  runDemoScenario(persist = false) {
    const normalKwh = 100.0;
    const abnormalKwh = 180.0;
    const context = 'Unexpected equipment usage during a building function.';
    const zone = 'Lab & Equipment';
    const settings = loadSettings();

    const analysis = analyzeSingleConsumption({
      current_kwh: abnormalKwh,
      normal_kwh: normalKwh,
      historical_kwh: [98.0, 101.5, 99.0, 103.0, 96.5, 102.0, 100.5, 97.8, 101.2, 99.5],
      settings,
      period: 'day',
      zone,
      context,
    });
    const recommendations = buildScenarioRecommendations({
      excess_kwh: analysis.excess_kwh,
      deviation_pct: analysis.deviation_pct,
      reason: analysis.possible_reason,
      zone,
      tariff: analysis.cost_analysis.tariff_per_kwh,
      co2_factor: Number(settings.co2_kg_per_kwh ?? 0.71),
      period: 'day',
    });

    let persistedReading: AnalyzedReading | null = null;
    if (persist) {
      const { updated } = appendCustomReading(this.readings, {
        total_kwh: 96.0,
        zones: { hvac: 29.5, lighting: 14.5, servers: 10.0, plugs: 14.0, lab: 28.0 },
        occupancy_pct: 92,
        context,
        source: 'demo_scenario',
        injected_scenario: 'building_function',
      });
      this.readings = updated;
      this.cacheKey = '';
      const st = this.getState();
      persistedReading = st.analysis.analyzed[st.analysis.analyzed.length - 1];
    }

    return {
      ok: true,
      scenario: {
        name: 'Building Function Unexpected Equipment Surge',
        normal_daily_kwh: normalKwh,
        abnormal_daily_kwh: abnormalKwh,
        possible_reason: context,
      },
      ...analysis,
      recommendations,
      persisted_to_dashboard: persist,
      persisted_reading: persistedReading,
    };
  }

  ingestReading(payload: {
    total_kwh?: number;
    zones?: Partial<ZonesMap>;
    timestamp?: string;
    temperature_c?: number;
    occupancy_pct?: number;
    reason?: string;
    source?: string;
  }) {
    let cleanZones: Partial<ZonesMap> | null = null;
    let totalKwh: number;
    if (payload.zones && typeof payload.zones === 'object') {
      cleanZones = {};
      let zoneSum = 0;
      for (const zk of ZONE_KEY_LIST) {
        if (payload.zones[zk] !== undefined) {
          cleanZones[zk] = safeFloat(payload.zones[zk], `zones.${zk}`, true);
          zoneSum += cleanZones[zk]!;
        }
      }
      totalKwh = payload.total_kwh !== undefined ? safeFloat(payload.total_kwh, 'total_kwh', true) : zoneSum;
    } else {
      totalKwh = safeFloat(payload.total_kwh, 'total_kwh', true);
    }

    let tsObj: Date | null = null;
    if (payload.timestamp) {
      tsObj = parseIsoLocal(payload.timestamp);
      if (!tsObj) {
        throw new Error("Invalid 'timestamp' format. Use ISO YYYY-MM-DDTHH:MM:SS.");
      }
    }

    const tempC = payload.temperature_c !== undefined ? safeFloat(payload.temperature_c, 'temperature_c', true) : null;
    const occ = payload.occupancy_pct !== undefined ? Math.max(0, Math.min(100, Math.round(Number(payload.occupancy_pct)))) : null;

    const { updated } = appendCustomReading(this.readings, {
      total_kwh: totalKwh,
      zones: cleanZones,
      timestamp: tsObj,
      temperature_c: tempC,
      occupancy_pct: occ,
      context: payload.reason ?? null,
      source: payload.source ?? 'browser_ingest',
    });
    this.readings = updated;
    this.cacheKey = '';

    const state = this.getState();
    const latest = state.analysis.analyzed[state.analysis.analyzed.length - 1];
    const tariff = Number(state.settings.tariff_per_kwh ?? 8.5);
    const co2Factor = Number(state.settings.co2_kg_per_kwh ?? 0.71);
    const alerts = this.buildAlerts(state.analysis, state.alertStates, tariff);
    const latestAlert = alerts[0]?.reading_id === latest.id ? alerts[0] : null;
    const recommendations =
      latest.status !== 'Normal'
        ? buildScenarioRecommendations({
            excess_kwh: latest.excess_kwh,
            deviation_pct: latest.deviation_pct,
            reason: latest.reason,
            zone: latest.primary_zone,
            tariff,
            co2_factor: co2Factor,
            period: 'hour',
          })
        : [];

    return {
      ok: true,
      reading: latest,
      is_anomaly: latest.status !== 'Normal',
      alert: latestAlert,
      recommendations,
    };
  }

  getHealth() {
    const settings = loadSettings();
    return {
      ok: true,
      service: 'WattWise Browser Engine (TypeScript)',
      status: 'healthy',
      readings_count: this.readings.length,
      facility: settings.facility_name,
      currency: settings.currency,
      timestamp: formatIsoLocal(new Date()),
    };
  }

  importCsv(csvText: string) {
    const summary = parseCsvReadings(csvText);
    clearRuntimeStates();
    this.readings = summary.readings;
    saveReadings(this.readings);
    this.cacheKey = '';
    const ov = this.getOverview();
    return {
      importedCount: summary.importedCount,
      skippedCount: summary.skippedCount,
      hasZoneColumns: summary.hasZoneColumns,
      startDate: summary.startDate,
      endDate: summary.endDate,
      anomalyCount: ov.kpis.anomaly_count,
    };
  }

  downloadSampleCsv() {
    const { filename, content } = buildSampleCsvTemplate();
    triggerBrowserDownload(filename, content, 'text/csv;charset=utf-8');
  }

  resetDemo() {
    clearRuntimeStates();
    this.readings = loadReadings(true);
    this.cacheKey = '';
    return { ok: true, message: 'Sample dataset and alert states reset cleanly.' };
  }
}

function triggerBrowserDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const wattWiseEngine = new WattWiseEngine();

// Expose on window for easy inspection/demo testing in browser DevTools
declare global {
  interface Window {
    WattWiseAPI?: typeof wattWiseEngine;
  }
}
if (typeof window !== 'undefined') {
  window.WattWiseAPI = wattWiseEngine;
}
