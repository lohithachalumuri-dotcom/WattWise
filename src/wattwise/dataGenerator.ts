/** Realistic commercial building energy consumption data generator & localStorage store. */

import bundledReadings from './data/energy_readings.json';
import type { AnomalyScenarioInfo, EnergyReading, ZoneKey, ZonesMap } from './types';

const READINGS_KEY = 'wattwise_energy_readings_v1';
const MAX_STORED_READINGS = 1000;

export const ZONES: string[] = [
  'HVAC & Cooling',
  'Lighting',
  'Servers & IT',
  'Elevators & Plugs',
  'Lab & Equipment',
];

export const ZONE_KEYS: Record<string, ZoneKey> = {
  'HVAC & Cooling': 'hvac',
  Lighting: 'lighting',
  'Servers & IT': 'servers',
  'Elevators & Plugs': 'plugs',
  'Lab & Equipment': 'lab',
};

export const ZONE_COLORS: Record<string, string> = {
  'HVAC & Cooling': '#0F766E',
  Lighting: '#0284C7',
  'Servers & IT': '#1E3A5F',
  'Elevators & Plugs': '#38BDF8',
  'Lab & Equipment': '#10B981',
};

const WEEKDAY_HVAC = [
  0.26, 0.24, 0.23, 0.23, 0.25, 0.34, 0.52, 0.72,
  0.88, 0.96, 1.0, 1.04, 1.08, 1.12, 1.15, 1.12,
  1.04, 0.9, 0.7, 0.5, 0.38, 0.32, 0.29, 0.27,
];
const WEEKDAY_LIGHT = [
  0.16, 0.14, 0.14, 0.14, 0.16, 0.22, 0.42, 0.68,
  0.92, 0.98, 1.0, 1.0, 0.96, 0.98, 1.0, 1.0,
  0.94, 0.8, 0.58, 0.36, 0.26, 0.2, 0.18, 0.16,
];
const WEEKDAY_PLUGS = [
  0.18, 0.16, 0.15, 0.15, 0.17, 0.24, 0.42, 0.66,
  0.88, 0.95, 1.0, 0.96, 0.82, 0.94, 1.0, 0.96,
  0.86, 0.68, 0.44, 0.3, 0.24, 0.2, 0.19, 0.18,
];
const WEEKDAY_LAB = [
  0.22, 0.2, 0.2, 0.2, 0.22, 0.28, 0.38, 0.58,
  0.84, 0.96, 1.04, 1.02, 0.9, 1.0, 1.06, 1.04,
  0.92, 0.7, 0.48, 0.34, 0.26, 0.24, 0.22, 0.22,
];

interface InternalScenario extends AnomalyScenarioInfo {
  multipliers: ZonesMap;
  extra_kwh: Partial<ZonesMap>;
}

const ANOMALY_SCENARIOS: InternalScenario[] = [
  {
    id: 'hvac_surge',
    title: 'HVAC Chiller Surge',
    zone: 'HVAC & Cooling',
    multipliers: { hvac: 1.88, lighting: 1.05, servers: 1.08, plugs: 1.04, lab: 1.05 },
    extra_kwh: { hvac: 14.5, servers: 2.2 },
    description: 'Chiller compressor drawing excessive load above cooling curve',
  },
  {
    id: 'after_hours_lighting',
    title: 'After-Hours Lighting Spike',
    zone: 'Lighting',
    multipliers: { hvac: 1.18, lighting: 2.75, servers: 1.02, plugs: 1.32, lab: 1.1 },
    extra_kwh: { lighting: 11.8, hvac: 3.5 },
    description: 'Multiple floor lighting zones left active outside occupancy hours',
  },
  {
    id: 'server_cooling_fault',
    title: 'Server Room Cooling Fault',
    zone: 'Servers & IT',
    multipliers: { hvac: 1.42, lighting: 1.0, servers: 1.82, plugs: 1.04, lab: 1.05 },
    extra_kwh: { servers: 10.6, hvac: 6.4 },
    description: 'CRAC unit & server rack thermal runaway driving sustained spike',
  },
  {
    id: 'lab_equipment_overload',
    title: 'Unscheduled Lab Overload',
    zone: 'Lab & Equipment',
    multipliers: { hvac: 1.24, lighting: 1.15, servers: 1.06, plugs: 1.22, lab: 2.45 },
    extra_kwh: { lab: 13.4, hvac: 3.0 },
    description: 'High-draw testing rigs operating simultaneously past scheduled window',
  },
  {
    id: 'standby_leak',
    title: 'Equipment Standby / Phantom Drain',
    zone: 'Elevators & Plugs',
    multipliers: { hvac: 1.14, lighting: 1.12, servers: 1.06, plugs: 2.25, lab: 1.2 },
    extra_kwh: { plugs: 9.8, lab: 2.8 },
    description: 'Abnormal plug-load & elevator idle draw detected across wings',
  },
  {
    id: 'building_function',
    title: 'Building Function Equipment Surge',
    zone: 'Lab & Equipment',
    multipliers: { hvac: 1.48, lighting: 1.65, servers: 1.08, plugs: 1.75, lab: 2.1 },
    extra_kwh: { lab: 9.5, lighting: 4.2, hvac: 5.5, plugs: 4.8 },
    description: 'Unexpected equipment usage during a building function.',
  },
];

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Deterministic seeded PRNG (Mulberry32) so generated datasets are 100% reproducible. */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  uniform(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  gauss(mean = 0, std = 1): number {
    const u1 = Math.max(1e-12, this.next());
    const u2 = this.next();
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z0 * std;
  }

  choice<T>(items: T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
}

function round(val: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatIsoLocal(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatDateLocal(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseIsoLocal(ts: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(ts.trim());
  if (!match) return null;
  const [, y, m, d, hh, mm, ss] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const hour = Number(hh);
  const min = Number(mm);
  const sec = Number(ss);
  const dt = new Date(year, month - 1, day, hour, min, sec);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day ||
    dt.getHours() !== hour ||
    dt.getMinutes() !== min ||
    dt.getSeconds() !== sec
  ) {
    return null;
  }
  return dt;
}

function dayOfYear(d: Date): number {
  const start = new Date(d.getFullYear(), 0, 0);
  const diff = d.getTime() - start.getTime() + (start.getTimezoneOffset() - d.getTimezoneOffset()) * 60_000;
  return Math.floor(diff / 86_400_000);
}

function isWeekendDate(d: Date): boolean {
  const w = d.getDay();
  return w === 0 || w === 6;
}

function estimateOccupancy(ts: Date): number {
  const h = ts.getHours();
  if (isWeekendDate(ts)) {
    return h >= 10 && h <= 16 ? 18 : 4;
  }
  if (h >= 9 && h <= 17) {
    return h >= 10 && h <= 16 ? 88 : 72;
  }
  if (h === 8 || h === 18) return 46;
  if (h === 7 || h === 19) return 22;
  return 5;
}

function baseZoneValues(ts: Date, rng: SeededRng): { zones: ZonesMap; temp_c: number } {
  const hour = ts.getHours();
  const isWk = isWeekendDate(ts);
  const doy = dayOfYear(ts);

  const seasonalTemp = 24.0 + 4.0 * Math.sin(((doy - 80) * 2 * Math.PI) / 365.0);
  const diurnalTemp = 5.5 * Math.sin(((hour - 8.5) * Math.PI) / 12.0);
  const temp_c = round(seasonalTemp + diurnalTemp + rng.gauss(0, 0.8), 1);
  const coolingFactor = 1.0 + Math.max(0.0, (temp_c - 24.0) * 0.032);

  const wkHvac = isWk ? 0.42 : 1.0;
  const wkLight = isWk ? 0.28 : 1.0;
  const wkPlugs = isWk ? 0.32 : 1.0;
  const wkLab = isWk ? 0.3 : 1.0;
  const wkSrv = isWk ? 0.94 : 1.0;

  const hvac = 19.5 * WEEKDAY_HVAC[hour] * wkHvac * coolingFactor * rng.uniform(0.93, 1.07);
  const lighting = 8.4 * WEEKDAY_LIGHT[hour] * wkLight * rng.uniform(0.94, 1.06);
  const servers = (8.8 + 1.1 * Math.sin(((hour - 9) * Math.PI) / 12.0)) * wkSrv * rng.uniform(0.96, 1.04);
  const plugs = 7.2 * WEEKDAY_PLUGS[hour] * wkPlugs * rng.uniform(0.92, 1.08);
  const lab = 9.0 * WEEKDAY_LAB[hour] * wkLab * rng.uniform(0.91, 1.09);

  return {
    zones: {
      hvac: round(Math.max(1.2, hvac), 2),
      lighting: round(Math.max(0.5, lighting), 2),
      servers: round(Math.max(4.5, servers), 2),
      plugs: round(Math.max(0.6, plugs), 2),
      lab: round(Math.max(0.8, lab), 2),
    },
    temp_c,
  };
}

function makeRecord(
  idx: number,
  ts: Date,
  zones: ZonesMap,
  temp_c: number,
  rng: SeededRng,
  source = 'simulated',
  injectedScenario: string | null = null,
): EnergyReading {
  const total = round(zones.hvac + zones.lighting + zones.servers + zones.plugs + zones.lab, 2);
  let pf = round(0.94 - (injectedScenario ? 0.04 : 0.0) + rng.uniform(-0.015, 0.015), 3);
  pf = Math.max(0.82, Math.min(0.99, pf));
  const voltage = round(230.0 + rng.uniform(-4.5, 4.5), 1);

  return {
    id: `WW-${String(idx).padStart(5, '0')}`,
    timestamp: formatIsoLocal(ts),
    date: formatDateLocal(ts),
    hour: ts.getHours(),
    weekday: WEEKDAY_NAMES[ts.getDay()],
    is_weekend: isWeekendDate(ts),
    total_kwh: total,
    zones,
    temperature_c: temp_c,
    occupancy_pct: estimateOccupancy(ts),
    power_factor: pf,
    voltage_v: voltage,
    source,
    injected_scenario: injectedScenario,
  };
}

/** Fix duplicate IDs after 1,000 capped readings by deriving next index from max existing ID suffix. */
function getNextReadingIndex(records: EnergyReading[]): number {
  let maxIdx = 0;
  for (const r of records) {
    const m = /^WW-(\d+)$/.exec(r.id);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxIdx) maxIdx = n;
    }
  }
  return Math.max(maxIdx, records.length) + 1;
}

export function generateInitialDataset(days = 30, seed = 42): EnergyReading[] {
  const rng = new SeededRng(seed);
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const totalHours = days * 24;
  const startMs = now.getTime() - (totalHours - 1) * 3_600_000;

  const records: EnergyReading[] = [];
  for (let i = 0; i < totalHours; i++) {
    const ts = new Date(startMs + i * 3_600_000);
    const { zones, temp_c } = baseZoneValues(ts, rng);
    records.push(makeRecord(i + 1, ts, zones, temp_c, rng, 'simulated', null));
  }

  const curatedInjections: Array<[number, string, number]> = [
    [2, 'hvac_surge', 1.02],
    [9, 'after_hours_lighting', 0.34],
    [19, 'server_cooling_fault', 0.9],
    [38, 'lab_equipment_overload', 0.32],
    [56, 'hvac_surge', 0.34],
    [74, 'standby_leak', 0.9],
    [98, 'after_hours_lighting', 0.95],
    [124, 'server_cooling_fault', 0.32],
    [148, 'building_function', 0.85],
    [210, 'lab_equipment_overload', 0.3],
    [275, 'standby_leak', 0.95],
    [340, 'hvac_surge', 1.05],
    [415, 'after_hours_lighting', 0.3],
    [505, 'server_cooling_fault', 0.98],
    [590, 'building_function', 0.8],
    [660, 'hvac_surge', 0.36],
  ];

  const scenarioMap = new Map(ANOMALY_SCENARIOS.map((s) => [s.id, s]));

  for (const [hoursAgo, scId, intensity] of curatedInjections) {
    const idx = totalHours - 1 - hoursAgo;
    const sc = scenarioMap.get(scId);
    if (idx >= 0 && idx < totalHours && sc) {
      const rec = records[idx];
      const newZones: ZonesMap = { ...rec.zones };
      (Object.keys(sc.multipliers) as ZoneKey[]).forEach((zk) => {
        const mult = sc.multipliers[zk];
        const scaled = 1.0 + (mult - 1.0) * intensity;
        newZones[zk] = round(newZones[zk] * scaled, 2);
      });
      (Object.entries(sc.extra_kwh) as Array<[ZoneKey, number]>).forEach(([zk, extra]) => {
        newZones[zk] = round(newZones[zk] + extra * intensity, 2);
      });
      rec.zones = newZones;
      rec.total_kwh = round(newZones.hvac + newZones.lighting + newZones.servers + newZones.plugs + newZones.lab, 2);
      rec.power_factor = round(Math.max(0.82, rec.power_factor - 0.05), 3);
      rec.injected_scenario = scId;
    }
  }

  return records;
}

export function saveReadings(records: EnergyReading[]): void {
  const trimmed = records.slice(-MAX_STORED_READINGS);
  try {
    localStorage.setItem(READINGS_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore quota errors
  }
}

export function loadReadings(forceRegenerate = false): EnergyReading[] {
  if (!forceRegenerate) {
    try {
      const raw = localStorage.getItem(READINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length >= 24) {
          return parsed as EnergyReading[];
        }
      }
    } catch {
      // Fall through to bundled dataset
    }
    const seedReadings = (bundledReadings as EnergyReading[]).map((r) => ({
      ...r,
      zones: { ...r.zones },
    }));
    if (seedReadings.length >= 24) {
      saveReadings(seedReadings);
      return seedReadings;
    }
  }
  const fresh = generateInitialDataset(30, 42);
  saveReadings(fresh);
  return fresh;
}

export function getScenarios(): AnomalyScenarioInfo[] {
  return ANOMALY_SCENARIOS.map(({ id, title, zone, description }) => ({
    id,
    title,
    zone,
    description,
  }));
}

export function appendLiveReading(
  records: EnergyReading[],
  anomalyScenario: string | null = null,
  intensity = 1.15,
  source = 'simulated_live',
): { updated: EnergyReading[]; reading: EnergyReading } {
  const rng = new SeededRng((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  let nextTs: Date;
  if (records.length > 0) {
    const last = parseIsoLocal(records[records.length - 1].timestamp);
    nextTs = last ? new Date(last.getTime() + 3_600_000) : new Date();
  } else {
    nextTs = new Date();
    nextTs.setMinutes(0, 0, 0);
  }
  const nextIdx = getNextReadingIndex(records);
  const { zones, temp_c } = baseZoneValues(nextTs, rng);
  let chosenScenario: string | null = null;

  if (anomalyScenario) {
    const scenarioMap = new Map(ANOMALY_SCENARIOS.map((s) => [s.id, s]));
    const sc =
      anomalyScenario === 'random'
        ? rng.choice(ANOMALY_SCENARIOS)
        : scenarioMap.get(anomalyScenario) ?? rng.choice(ANOMALY_SCENARIOS);
    chosenScenario = sc.id;
    (Object.keys(sc.multipliers) as ZoneKey[]).forEach((zk) => {
      const scaled = 1.0 + (sc.multipliers[zk] - 1.0) * intensity;
      zones[zk] = round(zones[zk] * scaled, 2);
    });
    (Object.entries(sc.extra_kwh) as Array<[ZoneKey, number]>).forEach(([zk, extra]) => {
      zones[zk] = round(zones[zk] + extra * intensity, 2);
    });
  } else if (rng.next() < 0.05) {
    const bumpZone = rng.choice<ZoneKey>(['hvac', 'lighting', 'plugs']);
    zones[bumpZone] = round(zones[bumpZone] * rng.uniform(1.22, 1.38), 2);
  }

  const rec = makeRecord(nextIdx, nextTs, zones, temp_c, rng, source, chosenScenario);
  const updated = [...records, rec].slice(-MAX_STORED_READINGS);
  saveReadings(updated);
  return { updated, reading: rec };
}

export function appendCustomReading(
  records: EnergyReading[],
  params: {
    total_kwh: number;
    zones?: Partial<ZonesMap> | null;
    timestamp?: Date | null;
    temperature_c?: number | null;
    occupancy_pct?: number | null;
    context?: string | null;
    source?: string;
    injected_scenario?: string | null;
  },
): { updated: EnergyReading[]; reading: EnergyReading } {
  const rng = new SeededRng((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  let ts = params.timestamp ?? null;
  if (!ts) {
    if (records.length > 0) {
      const last = parseIsoLocal(records[records.length - 1].timestamp);
      ts = last ? new Date(last.getTime() + 3_600_000) : new Date();
    } else {
      ts = new Date();
      ts.setMinutes(0, 0, 0);
    }
  }

  const nextIdx = getNextReadingIndex(records);
  let cleanZones: ZonesMap;
  if (params.zones) {
    cleanZones = {
      hvac: round(Math.max(0, Number(params.zones.hvac ?? 0)), 2),
      lighting: round(Math.max(0, Number(params.zones.lighting ?? 0)), 2),
      servers: round(Math.max(0, Number(params.zones.servers ?? 0)), 2),
      plugs: round(Math.max(0, Number(params.zones.plugs ?? 0)), 2),
      lab: round(Math.max(0, Number(params.zones.lab ?? 0)), 2),
    };
    const sum = cleanZones.hvac + cleanZones.lighting + cleanZones.servers + cleanZones.plugs + cleanZones.lab;
    if (sum <= 0) {
      const totalVal = Math.max(0, params.total_kwh);
      cleanZones = {
        hvac: round(totalVal * 0.36, 2),
        lighting: round(totalVal * 0.14, 2),
        servers: round(totalVal * 0.22, 2),
        plugs: round(totalVal * 0.11, 2),
        lab: round(totalVal * 0.17, 2),
      };
    }
  } else {
    const totalVal = Math.max(0, params.total_kwh);
    cleanZones = {
      hvac: round(totalVal * 0.36, 2),
      lighting: round(totalVal * 0.14, 2),
      servers: round(totalVal * 0.18, 2),
      plugs: round(totalVal * 0.12, 2),
      lab: round(totalVal * 0.2, 2),
    };
  }

  const tempVal = params.temperature_c != null ? round(params.temperature_c, 1) : 25.4;
  const rec = makeRecord(
    nextIdx,
    ts,
    cleanZones,
    tempVal,
    rng,
    params.source ?? 'api_ingest',
    params.injected_scenario ?? null,
  );
  if (params.occupancy_pct != null) {
    rec.occupancy_pct = Math.max(0, Math.min(100, Math.round(params.occupancy_pct)));
  }
  if (params.context) {
    rec.context = params.context.trim();
  }

  const updated = [...records, rec].slice(-MAX_STORED_READINGS);
  saveReadings(updated);
  return { updated, reading: rec };
}
