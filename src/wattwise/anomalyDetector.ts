/**
 * WattWise AI Anomaly Detection Engine (pure TypeScript port of backend/anomaly_detector.py).
 *
 * Combines three complementary methods in a transparent, zero-dependency ensemble:
 *   1. Seasonal Hour-of-Day + Weekday/Weekend Baseline (robust Median + MAD)
 *   2. Statistical Modified Z-Score & IQR Upper Fence
 *   3. Pure-TypeScript Isolation Forest on multi-feature consumption vectors
 * Plus a domain-aware Root-Cause Diagnostic Engine.
 */

import { getCurrencySymbol } from './configStore';
import {
  formatIsoLocal,
  parseIsoLocal,
  SeededRng,
  ZONE_KEYS,
  ZONES,
} from './dataGenerator';
import type {
  AnalysisResult,
  AnalyzedReading,
  AnomalyStatus,
  EnergyReading,
  SingleConsumptionAnalysis,
  WattWiseSettings,
  ZoneDriver,
  ZoneKey,
  ZonesMap,
} from './types';

const ZONE_KEY_LIST = Object.values(ZONE_KEYS) as ZoneKey[];
const ZONE_KEY_TO_NAME: Record<ZoneKey, string> = {
  hvac: 'HVAC & Cooling',
  lighting: 'Lighting',
  servers: 'Servers & IT',
  plugs: 'Elevators & Plugs',
  lab: 'Lab & Equipment',
};

const EULER_GAMMA = 0.5772156649;

function round(val: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function cFactor(n: number): number {
  if (n <= 1) return 0.0;
  if (n === 2) return 1.0;
  return 2.0 * (Math.log(n - 1) + EULER_GAMMA) - (2.0 * (n - 1)) / n;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Linear-interpolated percentile matching NumPy's default np.percentile behavior. */
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const weight = idx - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

function stdDev(values: number[]): number {
  if (values.length === 0) return 0;
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

interface IsolationNode {
  feature: number;
  threshold: number;
  left: IsolationNode | null;
  right: IsolationNode | null;
  size: number;
}

/** Fast deterministic Isolation Forest (Liu et al., 2008) in pure TypeScript. */
export class PureIsolationForest {
  private nEstimators: number;
  private maxSamples: number;
  private randomState: number;
  private trees: IsolationNode[] = [];
  private sampleSize = 0;

  constructor(nEstimators = 64, maxSamples = 128, randomState = 42) {
    this.nEstimators = nEstimators;
    this.maxSamples = maxSamples;
    this.randomState = randomState;
  }

  private buildTree(
    rows: number[][],
    depth: number,
    maxDepth: number,
    rng: SeededRng,
  ): IsolationNode {
    const nSamples = rows.length;
    if (depth >= maxDepth || nSamples <= 1) {
      return { feature: -1, threshold: 0, left: null, right: null, size: nSamples };
    }
    const nFeatures = rows[0].length;
    // Fisher-Yates permutation
    const cols = Array.from({ length: nFeatures }, (_, i) => i);
    for (let i = cols.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [cols[i], cols[j]] = [cols[j], cols[i]];
    }

    let splitCol = -1;
    let colMin = 0;
    let colMax = 0;
    for (const c of cols) {
      let mn = Infinity;
      let mx = -Infinity;
      for (const r of rows) {
        const v = r[c];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (mx > mn + 1e-9) {
        splitCol = c;
        colMin = mn;
        colMax = mx;
        break;
      }
    }

    if (splitCol === -1) {
      return { feature: -1, threshold: 0, left: null, right: null, size: nSamples };
    }

    const threshold = rng.uniform(colMin, colMax);
    const leftRows: number[][] = [];
    const rightRows: number[][] = [];
    for (const r of rows) {
      if (r[splitCol] < threshold) leftRows.push(r);
      else rightRows.push(r);
    }
    if (leftRows.length === 0 || rightRows.length === 0) {
      return { feature: -1, threshold: 0, left: null, right: null, size: nSamples };
    }

    return {
      feature: splitCol,
      threshold,
      left: this.buildTree(leftRows, depth + 1, maxDepth, rng),
      right: this.buildTree(rightRows, depth + 1, maxDepth, rng),
      size: 0,
    };
  }

  fit(X: number[][]): this {
    const rng = new SeededRng(this.randomState);
    const nSamples = X.length;
    this.sampleSize = Math.min(this.maxSamples, nSamples);
    const maxDepth = Math.ceil(Math.log2(Math.max(2, this.sampleSize)));
    this.trees = [];

    for (let t = 0; t < this.nEstimators; t++) {
      // Sample without replacement (partial Fisher-Yates)
      const pool = Array.from({ length: nSamples }, (_, i) => i);
      const sample: number[][] = [];
      for (let i = 0; i < this.sampleSize; i++) {
        const j = i + Math.floor(rng.next() * (nSamples - i));
        [pool[i], pool[j]] = [pool[j], pool[i]];
        sample.push(X[pool[i]]);
      }
      this.trees.push(this.buildTree(sample, 0, maxDepth, rng));
    }
    return this;
  }

  private pathLength(x: number[], node: IsolationNode, depth: number): number {
    if (!node.left || !node.right) {
      return depth + cFactor(node.size);
    }
    if (x[node.feature] < node.threshold) {
      return this.pathLength(x, node.left, depth + 1);
    }
    return this.pathLength(x, node.right, depth + 1);
  }

  anomalyScores(X: number[][]): number[] {
    const c = cFactor(this.sampleSize);
    if (c <= 0 || this.trees.length === 0) {
      return X.map(() => 0);
    }
    const nTrees = this.trees.length;
    return X.map((x) => {
      let sumPath = 0;
      for (const tree of this.trees) {
        sumPath += this.pathLength(x, tree, 0);
      }
      const avgPath = sumPath / nTrees;
      return 2.0 ** (-avgPath / c);
    });
  }
}

function diagnoseRootCause(
  rec: EnergyReading,
  expectedZones: ZonesMap,
  pctDeviation: number,
  status: AnomalyStatus,
): { reason: string; topZone: string; zoneDrivers: ZoneDriver[] } {
  if (status === 'Normal') {
    return { reason: 'Normal operating profile', topZone: 'None', zoneDrivers: [] };
  }

  const zoneDevs: ZoneDriver[] = ZONE_KEY_LIST.map((zk) => {
    const actual = Number(rec.zones[zk] ?? 0);
    const exp = Math.max(0.5, Number(expectedZones[zk] ?? actual));
    const excess = actual - exp;
    const pct = (excess / exp) * 100.0;
    return {
      zone_key: zk,
      zone: ZONE_KEY_TO_NAME[zk],
      actual_kwh: round(actual, 2),
      expected_kwh: round(exp, 2),
      excess_kwh: round(excess, 2),
      pct_above: round(pct, 1),
    };
  });

  zoneDevs.sort((a, b) => b.excess_kwh - a.excess_kwh);
  const top = zoneDevs[0];
  const topZone = top.zone;
  const topKey = top.zone_key;
  const hour = Number(rec.hour ?? 12);
  const isWeekend = Boolean(rec.is_weekend);
  const afterHours = isWeekend || hour < 7 || hour >= 19;
  const tempC = Number(rec.temperature_c ?? 24.0);

  let reason: string;
  if (rec.injected_scenario === 'building_function') {
    reason =
      rec.context ||
      `Unexpected equipment usage during a building function — ${topZone} drew +${top.excess_kwh.toFixed(1)} kWh (+${top.pct_above.toFixed(0)}%) above expected baseline.`;
  } else if (rec.context) {
    reason = `${rec.context} (primary driver: ${topZone}, +${top.excess_kwh.toFixed(1)} kWh).`;
  } else if (topKey === 'hvac') {
    if (afterHours) {
      reason = `HVAC & Cooling ran ${top.pct_above.toFixed(0)}% above baseline (+${top.excess_kwh.toFixed(1)} kWh) during ${isWeekend ? 'weekend' : 'after-hours'} — likely chiller schedule override or stuck damper.`;
    } else if (tempC >= 29.0) {
      reason = `HVAC chiller surge (+${top.excess_kwh.toFixed(1)} kWh, +${top.pct_above.toFixed(0)}%) coinciding with ${tempC.toFixed(1)}°C ambient temperature — inspect cooling setpoint, condenser coils, and economizer.`;
    } else {
      reason = `Unusual HVAC load spike (+${top.excess_kwh.toFixed(1)} kWh, +${top.pct_above.toFixed(0)}%) exceeding thermal baseline — possible compressor short-cycling or simultaneous heating/cooling.`;
    }
  } else if (topKey === 'lighting') {
    if (afterHours) {
      reason = `After-hours lighting spike (+${top.excess_kwh.toFixed(1)} kWh, +${top.pct_above.toFixed(0)}%) detected with low occupancy (${rec.occupancy_pct ?? 5}%) — lights likely left on across vacant floors.`;
    } else {
      reason = `Lighting load elevated by +${top.excess_kwh.toFixed(1)} kWh (+${top.pct_above.toFixed(0)}%) — daylight dimming sensors may be bypassed or defective ballasts increasing draw.`;
    }
  } else if (topKey === 'servers') {
    reason = `Server & IT rack power jumped +${top.excess_kwh.toFixed(1)} kWh (+${top.pct_above.toFixed(0)}%) with secondary cooling load — investigate runaway compute job, UPS inefficiency, or CRAC cooling fault.`;
  } else if (topKey === 'lab') {
    if (afterHours) {
      reason = `High-draw lab equipment active during ${isWeekend ? 'weekend' : 'off-hours'} (+${top.excess_kwh.toFixed(1)} kWh, +${top.pct_above.toFixed(0)}%) — check unscheduled test benches or furnaces.`;
    } else {
      reason = `Lab & Equipment spike (+${top.excess_kwh.toFixed(1)} kWh, +${top.pct_above.toFixed(0)}%) — overlapping heavy machinery cycles causing peak demand surge.`;
    }
  } else {
    if (afterHours) {
      reason = `Abnormal standby / phantom plug load (+${top.excess_kwh.toFixed(1)} kWh, +${top.pct_above.toFixed(0)}%) during unoccupied hours — check idle workstations, printers, and elevator motor standby.`;
    } else {
      reason = `Elevated Elevators & Plugs demand (+${top.excess_kwh.toFixed(1)} kWh, +${top.pct_above.toFixed(0)}%) — verify VFD drive efficiency and power factor (${Number(rec.power_factor ?? 0.92).toFixed(2)}).`;
    }
  }

  if (status === 'Critical' && pctDeviation >= 45) {
    reason = `CRITICAL +${pctDeviation.toFixed(0)}% surge: ${reason}`;
  }

  return {
    reason,
    topZone,
    zoneDrivers: zoneDevs.filter((d) => d.excess_kwh > 0.8).slice(0, 3),
  };
}

export function analyzeReadings(
  records: EnergyReading[],
  settings: WattWiseSettings,
): AnalysisResult {
  if (!records.length) {
    return {
      analyzed: [],
      anomalies: [],
      model_info: {
        name: 'WattWise Detection Engine v2.1',
        methods: [
          'Isolation Forest (64 trees)',
          'Seasonal Median + MAD Modified Z-Score',
          'IQR Upper Fence Outlier Detection',
        ],
        features_count: 7,
        samples_analyzed: 0,
        sensitivity: settings.anomaly.sensitivity,
        thresholds: { warning_pct: 20, critical_pct: 42, z_warning: 2.1, z_critical: 3.2 },
      },
      profiles: {
        weekday_hourly_baseline: new Array(24).fill(0),
        weekend_hourly_baseline: new Array(24).fill(0),
      },
      summary: {
        total_kwh: 0,
        avg_hourly_kwh: 0,
        total_excess_kwh: 0,
        wastage_pct: 0,
        anomaly_count: 0,
        critical_count: 0,
        warning_count: 0,
        normal_count: 0,
        anomaly_rate_pct: 0,
      },
    };
  }

  const anom = settings.anomaly;
  const sensitivity = Number(anom.sensitivity ?? 0.72);
  const warnPctBase = Number(anom.warning_pct_threshold ?? 20.0);
  const critPctBase = Number(anom.critical_pct_threshold ?? 42.0);
  const zWarnBase = Number(anom.z_score_warning ?? 2.1);
  const zCritBase = Number(anom.z_score_critical ?? 3.2);

  const sensScale = 1.35 - (sensitivity - 0.3) * (0.57 / 0.7);
  const warnPctThr = Math.max(10.0, warnPctBase * sensScale);
  const critPctThr = Math.max(warnPctThr + 12.0, critPctBase * sensScale);
  const zWarnThr = Math.max(1.4, zWarnBase * sensScale);
  const zCritThr = Math.max(zWarnThr + 0.8, zCritBase * sensScale);

  const n = records.length;
  const totals = records.map((r) => Number(r.total_kwh));
  const hours = records.map((r) => Number(r.hour));
  const isWk = records.map((r) => (r.is_weekend ? 1 : 0));
  const occ = records.map((r) => Number(r.occupancy_pct ?? 50.0));

  // 1. Seasonal robust baseline per (is_weekend, hour)
  const slotKey = (wk: number, h: number) => `${wk}-${h}`;
  const slotMed = new Map<string, number>();
  const slotMad = new Map<string, number>();
  const slotQ1 = new Map<string, number>();
  const slotQ3 = new Map<string, number>();
  const slotZoneMed = new Map<string, ZonesMap>();

  for (const wk of [0, 1]) {
    for (let h = 0; h < 24; h++) {
      let indices: number[] = [];
      for (let i = 0; i < n; i++) {
        if (isWk[i] === wk && hours[i] === h) indices.push(i);
      }
      if (indices.length < 2) {
        indices = [];
        for (let i = 0; i < n; i++) {
          if (hours[i] === h) indices.push(i);
        }
      }
      const vals = indices.length > 0 ? indices.map((i) => totals[i]) : totals;
      const med = median(vals);
      let mad = median(vals.map((v) => Math.abs(v - med)));
      mad = Math.max(mad, med * 0.045, 0.8);
      const q1 = percentile(vals, 25);
      const q3 = percentile(vals, 75);

      const k = slotKey(wk, h);
      slotMed.set(k, med);
      slotMad.set(k, mad);
      slotQ1.set(k, q1);
      slotQ3.set(k, q3);

      const zMed: ZonesMap = { hvac: 0, lighting: 0, servers: 0, plugs: 0, lab: 0 };
      const zoneRows = indices.length > 0 ? indices.map((i) => records[i]) : records;
      for (const zk of ZONE_KEY_LIST) {
        zMed[zk] = median(zoneRows.map((r) => Number(r.zones[zk] ?? 0)));
      }
      slotZoneMed.set(k, zMed);
    }
  }

  const expected = new Array<number>(n);
  const zScores = new Array<number>(n);
  const iqrFlags = new Array<boolean>(n);
  const pctDev = new Array<number>(n);
  const residual = new Array<number>(n);
  const upperBand = new Array<number>(n);
  const lowerBand = new Array<number>(n);
  const zoneMaxRatio = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const k = slotKey(isWk[i], hours[i]);
    const med = slotMed.get(k) ?? 0;
    const mad = slotMad.get(k) ?? 0.8;
    const q1 = slotQ1.get(k) ?? med;
    const q3 = slotQ3.get(k) ?? med;
    const iqr = Math.max(q3 - q1, med * 0.08, 1.0);
    const upperFence = q3 + 1.5 * iqr;

    expected[i] = med;
    const res = totals[i] - med;
    residual[i] = res;
    zScores[i] = (0.6745 * res) / mad;
    pctDev[i] = (res / Math.max(med, 0.5)) * 100.0;
    iqrFlags[i] = totals[i] > upperFence;
    upperBand[i] = med * (1.0 + warnPctThr / 100.0);
    lowerBand[i] = Math.max(0.0, med * (1.0 - warnPctThr / 100.0));

    const zMed = slotZoneMed.get(k)!;
    let maxRatio = 0;
    for (const zk of ZONE_KEY_LIST) {
      const ratio = Number(records[i].zones[zk] ?? 0) / Math.max(zMed[zk], 0.5);
      if (ratio > maxRatio) maxRatio = ratio;
    }
    zoneMaxRatio[i] = maxRatio;
  }

  // 2. Sudden rate-of-change spike signal
  const deltaPrevKwh = new Array<number>(n).fill(0);
  const deltaPrevPct = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const diff = totals[i] - totals[i - 1];
    deltaPrevKwh[i] = diff;
    deltaPrevPct[i] = (diff / Math.max(totals[i - 1], 1.0)) * 100.0;
  }

  // 3. Standardized 7-feature matrix + Isolation Forest
  const features: number[][] = [];
  for (let i = 0; i < n; i++) {
    const afterHours = isWk[i] === 1 || hours[i] < 7 || hours[i] >= 19 ? 1.0 : 0.0;
    features.push([
      totals[i],
      residual[i],
      pctDev[i],
      zScores[i],
      zoneMaxRatio[i],
      afterHours,
      occ[i] / 100.0,
    ]);
  }
  const nFeat = 7;
  const means = new Array<number>(nFeat).fill(0);
  for (const row of features) {
    for (let f = 0; f < nFeat; f++) means[f] += row[f];
  }
  for (let f = 0; f < nFeat; f++) means[f] /= n;

  const stds = new Array<number>(nFeat).fill(0);
  for (const row of features) {
    for (let f = 0; f < nFeat; f++) stds[f] += (row[f] - means[f]) ** 2;
  }
  for (let f = 0; f < nFeat; f++) {
    const s = Math.sqrt(stds[f] / n);
    stds[f] = s < 1e-6 ? 1.0 : s;
  }

  const XScaled = features.map((row) => row.map((val, f) => (val - means[f]) / stds[f]));
  const isoForest = new PureIsolationForest(64, Math.min(160, n), 42);
  isoForest.fit(XScaled);
  const isoScores = isoForest.anomalyScores(XScaled);

  // 4. Unified AI Anomaly Score & classification
  const analyzed: AnalyzedReading[] = [];
  const anomalies: AnalyzedReading[] = [];
  const tariff = Number(settings.tariff_per_kwh ?? 8.5);
  const co2Factor = Number(settings.co2_kg_per_kwh ?? 0.71);

  for (let i = 0; i < n; i++) {
    const rec = records[i];
    const z = zScores[i];
    const pct = pctDev[i];
    const iso = isoScores[i];
    const expVal = expected[i];
    const resVal = residual[i];
    const isPositiveSpike = resVal > 0;

    const zNorm = Math.min(1.0, Math.max(0.0, z / 4.5));
    const pctNorm = Math.min(1.0, Math.max(0.0, pct / 60.0));
    const isoNorm = Math.min(1.0, Math.max(0.0, (iso - 0.42) / 0.3));

    const aiScore = isPositiveSpike
      ? round((0.4 * zNorm + 0.35 * pctNorm + 0.25 * isoNorm) * 100.0, 1)
      : round(Math.min(22.0, isoNorm * 20.0), 1);

    let status: AnomalyStatus;
    if (
      isPositiveSpike &&
      (pct >= critPctThr || (z >= zCritThr * 1.4 && pct >= warnPctThr * 1.85))
    ) {
      status = 'Critical';
    } else if (
      isPositiveSpike &&
      (pct >= warnPctThr ||
        z >= zWarnThr ||
        (iqrFlags[i] && pct >= 14.0) ||
        (iso >= 0.58 && pct >= 15.0) ||
        aiScore >= 42.0)
    ) {
      status = 'Warning';
    } else {
      status = 'Normal';
    }

    const suddenSpike =
      isPositiveSpike &&
      deltaPrevPct[i] >= Math.max(32.0, warnPctThr * 1.4) &&
      deltaPrevKwh[i] >= 8.0;

    const rawExpZones = slotZoneMed.get(slotKey(isWk[i], hours[i]))!;
    const expZones: ZonesMap = {
      hvac: round(rawExpZones.hvac, 2),
      lighting: round(rawExpZones.lighting, 2),
      servers: round(rawExpZones.servers, 2),
      plugs: round(rawExpZones.plugs, 2),
      lab: round(rawExpZones.lab, 2),
    };

    const { reason, topZone, zoneDrivers } = diagnoseRootCause(rec, expZones, pct, status);
    const confidence =
      status !== 'Normal'
        ? round(Math.min(99.0, 58.0 + aiScore * 0.42), 1)
        : round(Math.max(85.0, 99.0 - aiScore * 0.35), 1);
    const excessKwh = round(Math.max(0.0, resVal), 2);
    const excessCost = round(excessKwh * tariff, 2);

    const item: AnalyzedReading = {
      ...rec,
      expected_kwh: round(expVal, 2),
      upper_band_kwh: round(upperBand[i], 2),
      lower_band_kwh: round(lowerBand[i], 2),
      expected_zones: expZones,
      deviation_kwh: round(resVal, 2),
      deviation_pct: round(pct, 1),
      excess_kwh: excessKwh,
      excess_cost: excessCost,
      excess_co2_kg: round(excessKwh * co2Factor, 2),
      z_score: round(z, 2),
      isolation_score: round(iso, 3),
      iqr_outlier: iqrFlags[i],
      delta_prev_kwh: round(deltaPrevKwh[i], 2),
      delta_prev_pct: round(deltaPrevPct[i], 1),
      sudden_spike: suddenSpike,
      ai_score: aiScore,
      confidence_pct: confidence,
      status,
      primary_zone: topZone,
      reason,
      zone_drivers: zoneDrivers,
    };

    analyzed.push(item);
    if (status !== 'Normal') anomalies.push(item);
  }

  anomalies.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));

  const weekdayProfile = Array.from({ length: 24 }, (_, h) => round(slotMed.get(slotKey(0, h)) ?? 0, 2));
  const weekendProfile = Array.from({ length: 24 }, (_, h) => round(slotMed.get(slotKey(1, h)) ?? 0, 2));

  const critCount = anomalies.filter((a) => a.status === 'Critical').length;
  const warnCount = anomalies.filter((a) => a.status === 'Warning').length;
  const totalKwh = analyzed.reduce((acc, r) => acc + r.total_kwh, 0);
  const totalExcessKwh = anomalies.reduce((acc, a) => acc + a.excess_kwh, 0);
  const wastagePct = round((totalExcessKwh / Math.max(totalKwh, 1.0)) * 100.0, 2);

  return {
    analyzed,
    anomalies,
    model_info: {
      name: 'WattWise Detection Engine v2.1',
      methods: [
        'Isolation Forest (64 trees)',
        'Seasonal Median + MAD Modified Z-Score',
        'IQR Upper Fence Outlier Detection',
      ],
      features_count: 7,
      samples_analyzed: n,
      sensitivity,
      thresholds: {
        warning_pct: round(warnPctThr, 1),
        critical_pct: round(critPctThr, 1),
        z_warning: round(zWarnThr, 2),
        z_critical: round(zCritThr, 2),
      },
    },
    profiles: {
      weekday_hourly_baseline: weekdayProfile,
      weekend_hourly_baseline: weekendProfile,
    },
    summary: {
      total_kwh: round(totalKwh, 2),
      avg_hourly_kwh: round(totalKwh / Math.max(n, 1), 2),
      total_excess_kwh: round(totalExcessKwh, 2),
      wastage_pct: wastagePct,
      anomaly_count: anomalies.length,
      critical_count: critCount,
      warning_count: warnCount,
      normal_count: n - anomalies.length,
      anomaly_rate_pct: round((anomalies.length / Math.max(n, 1)) * 100.0, 2),
    },
  };
}

export function analyzeSingleConsumption(params: {
  current_kwh: number;
  settings: WattWiseSettings;
  normal_kwh?: number | null;
  historical_kwh?: number[] | null;
  period?: string;
  zone?: string;
  context?: string | null;
  timestamp_str?: string | null;
}): SingleConsumptionAnalysis {
  const period = params.period ?? 'day';
  const zone = params.zone ?? 'Building Main / Event Equipment';
  const actual = round(Math.max(0, Number(params.current_kwh)), 2);
  const histClean = (params.historical_kwh ?? []).map(Number).filter((x) => Number.isFinite(x) && x >= 0);

  let baseline: number;
  let mad: number;
  let stdEst: number;
  let baselineSource: string;

  if (histClean.length > 0) {
    baseline = median(histClean);
    mad = Math.max(median(histClean.map((x) => Math.abs(x - baseline))), baseline * 0.08, 1.0);
    stdEst = Math.max(stdDev(histClean), baseline * 0.08, 1.0);
    baselineSource = `historical (${histClean.length} readings)`;
  } else if (params.normal_kwh != null && Number.isFinite(params.normal_kwh) && params.normal_kwh > 0) {
    baseline = Number(params.normal_kwh);
    stdEst = Math.max(baseline * 0.1, 1.0);
    mad = stdEst * 0.6745;
    baselineSource = 'configured normal baseline';
  } else {
    baseline = 100.0;
    stdEst = 10.0;
    mad = 6.745;
    baselineSource = 'default reference baseline';
  }

  baseline = round(baseline, 2);
  const deviationKwh = round(actual - baseline, 2);
  const excessKwh = round(Math.max(0, deviationKwh), 2);
  const deviationPct = round((deviationKwh / Math.max(baseline, 0.01)) * 100.0, 1);
  const zScore = round(deviationKwh / Math.max(stdEst, 0.01), 2);
  const modZ = round((0.6745 * deviationKwh) / Math.max(mad, 0.01), 2);

  const anom = params.settings.anomaly;
  const sensitivity = Number(anom.sensitivity ?? 0.72);
  const sensScale = 1.35 - (sensitivity - 0.3) * (0.57 / 0.7);
  const warnPctThr = Math.max(10.0, Number(anom.warning_pct_threshold ?? 20.0) * sensScale);
  const critPctThr = Math.max(warnPctThr + 12.0, Number(anom.critical_pct_threshold ?? 42.0) * sensScale);

  const isPositive = deviationKwh > 0;
  const zNorm = Math.min(1.0, Math.max(0.0, zScore / 5.0));
  const pctNorm = Math.min(1.0, Math.max(0.0, deviationPct / 75.0));
  const aiScore = isPositive ? round((0.5 * zNorm + 0.5 * pctNorm) * 100.0, 1) : 0.0;

  let status: AnomalyStatus;
  if (isPositive && (deviationPct >= critPctThr || zScore >= 3.5 || aiScore >= 72.0)) {
    status = 'Critical';
  } else if (isPositive && (deviationPct >= warnPctThr || zScore >= 2.0 || aiScore >= 38.0)) {
    status = 'Warning';
  } else {
    status = 'Normal';
  }

  const suddenIncrease = isPositive && deviationPct >= warnPctThr;
  const confidencePct = status !== 'Normal' ? round(Math.min(99.0, 62.0 + aiScore * 0.37), 1) : 94.0;

  const tariff = Number(params.settings.tariff_per_kwh ?? 8.5);
  const co2Factor = Number(params.settings.co2_kg_per_kwh ?? 0.71);
  const currency = params.settings.currency ?? 'INR';
  const symbol = getCurrencySymbol(currency);

  const normalCost = round(baseline * tariff, 2);
  const actualCost = round(actual * tariff, 2);
  const excessCost = round(excessKwh * tariff, 2);
  const excessCo2Kg = round(excessKwh * co2Factor, 2);

  let reason: string;
  if (status === 'Normal') {
    reason = `Consumption (${actual} kWh/${period}) is within normal range of expected ${baseline} kWh/${period}.`;
  } else if (params.context && params.context.trim()) {
    reason = params.context.trim();
  } else {
    reason = `Sudden +${deviationPct.toFixed(1)}% consumption spike (+${excessKwh.toFixed(1)} kWh/${period}) in ${zone} — check for unscheduled equipment, HVAC override, or after-hours lighting loads.`;
  }

  // Validate timestamp strictly (fixes unhandled ValueError from Python version)
  let tsObj: Date;
  if (params.timestamp_str) {
    const parsed = parseIsoLocal(params.timestamp_str);
    if (!parsed) {
      throw new Error("Invalid 'timestamp' format. Use ISO YYYY-MM-DDTHH:MM:SS.");
    }
    tsObj = parsed;
  } else {
    tsObj = new Date();
  }
  const nowTs = formatIsoLocal(tsObj);
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (v: number) => String(v).padStart(2, '0');
  const idStamp = `${tsObj.getFullYear()}${pad(tsObj.getMonth() + 1)}${pad(tsObj.getDate())}${pad(tsObj.getHours())}${pad(tsObj.getMinutes())}${pad(tsObj.getSeconds())}`;

  const alert =
    status !== 'Normal'
      ? {
          id: `ALT-ANL-${idStamp}`,
          severity: status,
          state: 'Active' as const,
          title: `${status} Energy Anomaly: +${excessKwh.toFixed(1)} kWh/${period} above normal`,
          timestamp: nowTs,
          date_label: `${monthNames[tsObj.getMonth()]} ${pad(tsObj.getDate())}, ${tsObj.getFullYear()}`,
          time_label: `${pad(tsObj.getHours())}:${pad(tsObj.getMinutes())}`,
          zone,
          actual_kwh: actual,
          expected_kwh: baseline,
          excess_kwh: excessKwh,
          excess_pct: deviationPct,
          excess_cost: excessCost,
          currency_symbol: symbol,
          ai_score: aiScore,
          confidence_pct: confidencePct,
          reason,
        }
      : null;

  const mult = period === 'day' ? 30.0 : 720.0;

  return {
    period,
    zone,
    timestamp: nowTs,
    baseline_source: baselineSource,
    normal_kwh: baseline,
    actual_kwh: actual,
    deviation_kwh: deviationKwh,
    excess_kwh: excessKwh,
    deviation_pct: deviationPct,
    sudden_increase: suddenIncrease,
    status,
    is_anomaly: status !== 'Normal',
    z_score: zScore,
    modified_z_score: modZ,
    ai_score: aiScore,
    confidence_pct: confidencePct,
    thresholds: {
      warning_pct: round(warnPctThr, 1),
      critical_pct: round(critPctThr, 1),
    },
    cost_analysis: {
      currency,
      currency_symbol: symbol,
      tariff_per_kwh: tariff,
      normal_cost: normalCost,
      actual_cost: actualCost,
      excess_cost: excessCost,
      projected_monthly_excess_kwh: round(excessKwh * mult, 1),
      projected_monthly_excess_cost: round(excessCost * mult, 2),
      excess_co2_kg: excessCo2Kg,
    },
    possible_reason: reason,
    alert,
  };
}

export { ZONES };
