/** Client-side CSV parser, validator, and sample template builder for WattWise. */

import type { EnergyReading, ZonesMap } from './types';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MAX_IMPORT_ROWS = 5000;

export interface CsvImportSummary {
  readings: EnergyReading[];
  importedCount: number;
  skippedCount: number;
  hasZoneColumns: boolean;
  startDate: string;
  endDate: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function round(val: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function normalizeHeader(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Minimal RFC-4180 quote-aware CSV parser. */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) rows.push(row);
  return rows;
}

function parseFlexibleNumber(val: string | undefined): number | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim().replace(/,/g, '');
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseFlexibleDate(raw: string): Date | null {
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD[ T]HH:mm[:ss]
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const mo = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const h = Number(isoMatch[4] ?? 12);
    const mi = Number(isoMatch[5] ?? 0);
    const sec = Number(isoMatch[6] ?? 0);
    const dt = new Date(y, mo - 1, d, h, mi, sec);
    if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) return dt;
    return null;
  }

  // DD/MM/YYYY[ HH:mm[:ss]] or DD-MM-YYYY
  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (dmyMatch) {
    const a = Number(dmyMatch[1]);
    const b = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    const h = Number(dmyMatch[4] ?? 12);
    const mi = Number(dmyMatch[5] ?? 0);
    const sec = Number(dmyMatch[6] ?? 0);
    // Prefer DD/MM unless second part > 12
    const day = b > 12 ? b : a;
    const month = b > 12 ? a : b;
    const dt = new Date(y, month - 1, day, h, mi, sec);
    if (dt.getFullYear() === y && dt.getMonth() === month - 1 && dt.getDate() === day) return dt;
    return null;
  }

  const fallback = new Date(s);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function findColumn(headers: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headers.indexOf(cand);
    if (idx !== -1) return idx;
  }
  for (const cand of candidates) {
    const idx = headers.findIndex((h) => h.startsWith(cand) || h.includes(cand));
    if (idx !== -1) return idx;
  }
  return -1;
}

function defaultZoneSplit(totalKwh: number): ZonesMap {
  const hvac = round(totalKwh * 0.4, 2);
  const servers = round(totalKwh * 0.2, 2);
  const lighting = round(totalKwh * 0.18, 2);
  const lab = round(totalKwh * 0.12, 2);
  const plugs = round(Math.max(0, totalKwh - hvac - servers - lighting - lab), 2);
  return { hvac, lighting, servers, plugs, lab };
}

function toIsoLocal(dt: Date): string {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
}

function toDateOnly(dt: Date): string {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function parseCsvReadings(text: string): CsvImportSummary {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    throw new Error('CSV file must include a header row and at least one data row.');
  }

  const headers = rows[0].map(normalizeHeader);
  const colId = findColumn(headers, ['reading id', 'id']);
  const colTs = findColumn(headers, ['timestamp', 'datetime', 'date time']);
  const colDate = findColumn(headers, ['date']);
  const colTime = findColumn(headers, ['time', 'hour']);
  const colTotal = findColumn(headers, [
    'total kwh',
    'actual kwh',
    'energy kwh',
    'kwh',
    'consumption',
    'usage',
    'energy',
    'actual',
    'value',
  ]);

  const colHvac = findColumn(headers, ['hvac kwh', 'hvac']);
  const colLighting = findColumn(headers, ['lighting kwh', 'lighting', 'lights']);
  const colServers = findColumn(headers, ['servers kwh', 'servers', 'server', 'it kwh', 'it']);
  const colPlugs = findColumn(headers, ['plugs kwh', 'plugs', 'elevators', 'plug']);
  const colLab = findColumn(headers, ['lab kwh', 'lab', 'equipment']);

  const colTemp = findColumn(headers, ['temp c', 'temperature c', 'temperature', 'temp']);
  const colOcc = findColumn(headers, ['occupancy pct', 'occupancy', 'occ']);
  const colPf = findColumn(headers, ['power factor', 'pf']);
  const colVolt = findColumn(headers, ['voltage v', 'voltage', 'volt']);

  const hasZoneColumns = [colHvac, colLighting, colServers, colPlugs, colLab].some((i) => i !== -1);
  if (colTs === -1 && colDate === -1) {
    throw new Error('CSV must include a Timestamp or Date column.');
  }
  if (colTotal === -1 && !hasZoneColumns) {
    throw new Error('CSV must include a Total kWh (or kWh / Usage) column, or zone columns (HVAC, Lighting, etc.).');
  }

  const readings: EnergyReading[] = [];
  const usedIds = new Set<string>();
  let skippedCount = 0;

  const dataRows = rows.slice(1, MAX_IMPORT_ROWS + 1);
  for (let idx = 0; idx < dataRows.length; idx++) {
    const r = dataRows[idx];
    const rawTs =
      colTs !== -1
        ? r[colTs] ?? ''
        : colTime !== -1 && r[colTime]
          ? `${r[colDate] ?? ''} ${r[colTime]}`
          : r[colDate] ?? '';

    const dt = parseFlexibleDate(rawTs);
    if (!dt) {
      skippedCount++;
      continue;
    }

    const parsedTotal = colTotal !== -1 ? parseFlexibleNumber(r[colTotal]) : null;
    const hVal = colHvac !== -1 ? parseFlexibleNumber(r[colHvac]) : null;
    const lVal = colLighting !== -1 ? parseFlexibleNumber(r[colLighting]) : null;
    const sVal = colServers !== -1 ? parseFlexibleNumber(r[colServers]) : null;
    const pVal = colPlugs !== -1 ? parseFlexibleNumber(r[colPlugs]) : null;
    const labVal = colLab !== -1 ? parseFlexibleNumber(r[colLab]) : null;

    let zones: ZonesMap;
    let totalKwh: number;

    if (hasZoneColumns && [hVal, lVal, sVal, pVal, labVal].some((v) => v !== null)) {
      zones = {
        hvac: round(Math.max(0, hVal ?? 0), 2),
        lighting: round(Math.max(0, lVal ?? 0), 2),
        servers: round(Math.max(0, sVal ?? 0), 2),
        plugs: round(Math.max(0, pVal ?? 0), 2),
        lab: round(Math.max(0, labVal ?? 0), 2),
      };
      const zoneSum = round(zones.hvac + zones.lighting + zones.servers + zones.plugs + zones.lab, 2);
      if (parsedTotal !== null && parsedTotal >= 0) {
        totalKwh = round(parsedTotal, 2);
      } else {
        totalKwh = zoneSum;
      }
    } else if (parsedTotal !== null && parsedTotal >= 0) {
      totalKwh = round(parsedTotal, 2);
      zones = defaultZoneSplit(totalKwh);
    } else {
      skippedCount++;
      continue;
    }

    if (!Number.isFinite(totalKwh) || totalKwh < 0) {
      skippedCount++;
      continue;
    }

    const hour = dt.getHours();
    const dow = dt.getDay();
    const isWeekend = dow === 0 || dow === 6;

    const rawTemp = colTemp !== -1 ? parseFlexibleNumber(r[colTemp]) : null;
    const rawOcc = colOcc !== -1 ? parseFlexibleNumber(r[colOcc]) : null;
    const rawPf = colPf !== -1 ? parseFlexibleNumber(r[colPf]) : null;
    const rawVolt = colVolt !== -1 ? parseFlexibleNumber(r[colVolt]) : null;

    const rawId = colId !== -1 ? (r[colId] ?? '').trim() : '';
    let id = rawId && !usedIds.has(rawId) ? rawId : `CSV-${String(readings.length + 1).padStart(4, '0')}`;
    while (usedIds.has(id)) {
      id = `CSV-${String(readings.length + 1 + Math.floor(Math.random() * 1000)).padStart(4, '0')}`;
    }
    usedIds.add(id);

    readings.push({
      id,
      timestamp: toIsoLocal(dt),
      date: toDateOnly(dt),
      hour,
      weekday: WEEKDAYS[dow],
      is_weekend: isWeekend,
      total_kwh: totalKwh,
      zones,
      temperature_c: rawTemp !== null ? round(rawTemp, 1) : isWeekend ? 24.5 : 26.5,
      occupancy_pct:
        rawOcc !== null
          ? round(Math.max(0, Math.min(100, rawOcc)), 0)
          : isWeekend
            ? 15
            : hour >= 8 && hour <= 18
              ? 78
              : 12,
      power_factor: rawPf !== null ? round(Math.max(0.5, Math.min(1.0, rawPf)), 3) : 0.94,
      voltage_v: rawVolt !== null ? round(Math.max(100, Math.min(500, rawVolt)), 1) : 230.0,
      source: 'csv_upload',
      injected_scenario: null,
    });
  }

  if (readings.length === 0) {
    throw new Error('No valid energy readings were found in that CSV file. Check the Timestamp and Total kWh columns.');
  }

  readings.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));

  return {
    readings,
    importedCount: readings.length,
    skippedCount,
    hasZoneColumns,
    startDate: readings[0].date,
    endDate: readings[readings.length - 1].date,
  };
}

/** Generate a clean 72-hour sample CSV template ready to edit in Excel and re-upload. */
export function buildSampleCsvTemplate(): { filename: string; content: string } {
  const header = [
    'Timestamp',
    'Total kWh',
    'HVAC kWh',
    'Lighting kWh',
    'Servers kWh',
    'Plugs kWh',
    'Lab kWh',
    'Temp C',
    'Occupancy %',
    'Power Factor',
    'Voltage V',
  ];
  const lines = [header.join(',')];

  const base = new Date();
  base.setMinutes(0, 0, 0);
  base.setHours(base.getHours() - 72);

  for (let i = 0; i < 72; i++) {
    const dt = new Date(base.getTime() + i * 3600 * 1000);
    const h = dt.getHours();
    const isWork = h >= 8 && h <= 18 && dt.getDay() !== 0 && dt.getDay() !== 6;
    let hvac = isWork ? 28 : 11;
    let lighting = isWork ? 14 : 4;
    let servers = 12;
    let plugs = isWork ? 7 : 3;
    let lab = isWork ? 10 : 2;

    // Two realistic spikes so uploading immediately highlights anomalies
    if (i === 40) hvac = 62;
    if (i === 65) lab = 34;

    const total = round(hvac + lighting + servers + plugs + lab, 2);
    const ts = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(h)}:00`;
    lines.push(
      [
        ts,
        total,
        hvac,
        lighting,
        servers,
        plugs,
        lab,
        isWork ? 28.5 : 23.0,
        isWork ? 82 : 12,
        i === 40 ? 0.87 : 0.95,
        230.0,
      ].join(','),
    );
  }

  return { filename: 'wattwise-sample-template.csv', content: lines.join('\r\n') };
}
