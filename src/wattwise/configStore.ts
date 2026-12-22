/** Persistent localStorage configuration, alert state & recommendation store for WattWise. */

import initialAlertStates from './data/alert_states.json';
import initialSettings from './data/settings.json';
import type {
  AlertState,
  CurrencyCode,
  CurrencyRate,
  PartialSettingsUpdate,
  WattWiseSettings,
} from './types';

const SETTINGS_KEY = 'wattwise_settings_v1';
const ALERT_STATES_KEY = 'wattwise_alert_states_v1';
const REC_STATES_KEY = 'wattwise_rec_states_v1';

export const CURRENCY_RATES: Record<CurrencyCode, CurrencyRate> = {
  INR: { symbol: '₹', default_tariff: 8.5, label: 'INR (₹)' },
  USD: { symbol: '$', default_tariff: 0.14, label: 'USD ($)' },
  EUR: { symbol: '€', default_tariff: 0.22, label: 'EUR (€)' },
  GBP: { symbol: '£', default_tariff: 0.24, label: 'GBP (£)' },
};

export const DEFAULT_SETTINGS: WattWiseSettings = {
  facility_name: initialSettings.facility_name ?? 'WattWise Innovation Campus',
  facility_type: initialSettings.facility_type ?? 'Commercial Office & Lab Complex',
  floor_area_sqft: initialSettings.floor_area_sqft ?? 48500,
  operating_hours_start: initialSettings.operating_hours_start ?? 8,
  operating_hours_end: initialSettings.operating_hours_end ?? 19,
  currency: (initialSettings.currency as CurrencyCode) ?? 'INR',
  tariff_per_kwh: initialSettings.tariff_per_kwh ?? 8.5,
  co2_kg_per_kwh: initialSettings.co2_kg_per_kwh ?? 0.71,
  monthly_budget_kwh: initialSettings.monthly_budget_kwh ?? 32000,
  anomaly: {
    sensitivity: initialSettings.anomaly?.sensitivity ?? 0.72,
    warning_pct_threshold: initialSettings.anomaly?.warning_pct_threshold ?? 20.0,
    critical_pct_threshold: initialSettings.anomaly?.critical_pct_threshold ?? 42.0,
    z_score_warning: initialSettings.anomaly?.z_score_warning ?? 2.1,
    z_score_critical: initialSettings.anomaly?.z_score_critical ?? 3.2,
  },
  notifications: {
    email_enabled: initialSettings.notifications?.email_enabled ?? true,
    email_recipient: initialSettings.notifications?.email_recipient ?? 'facilities@wattwise.io',
    sound_enabled: initialSettings.notifications?.sound_enabled ?? false,
    critical_only_popup: initialSettings.notifications?.critical_only_popup ?? false,
  },
  smart_meter: {
    mode: (initialSettings.smart_meter?.mode as 'simulated' | 'rest' | 'mqtt') ?? 'simulated',
    poll_interval_sec: initialSettings.smart_meter?.poll_interval_sec ?? 3,
    endpoint_url: initialSettings.smart_meter?.endpoint_url ?? 'https://meters.example.com/api/v1/readings',
    mqtt_broker: initialSettings.smart_meter?.mqtt_broker ?? 'mqtt://broker.example.com:1883',
    mqtt_topic: initialSettings.smart_meter?.mqtt_topic ?? 'wattwise/building-a/power',
    device_id: initialSettings.smart_meter?.device_id ?? 'WW-METER-MAIN-01',
  },
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepMerge<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>,
): T {
  const result = clone(base) as Record<string, unknown>;
  for (const [k, v] of Object.entries(override)) {
    if (
      v !== null &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      result[k] !== null &&
      typeof result[k] === 'object' &&
      !Array.isArray(result[k])
    ) {
      result[k] = deepMerge(
        result[k] as Record<string, unknown>,
        v as Record<string, unknown>,
      );
    } else if (v !== undefined) {
      result[k] = v;
    }
  }
  return result as T;
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSettings(merged: WattWiseSettings): WattWiseSettings {
  const out = clone(merged);

  out.facility_name = String(out.facility_name || DEFAULT_SETTINGS.facility_name).trim() || DEFAULT_SETTINGS.facility_name;
  out.facility_type = String(out.facility_type || DEFAULT_SETTINGS.facility_type).trim();

  out.floor_area_sqft = Math.round(clampFinite(out.floor_area_sqft, DEFAULT_SETTINGS.floor_area_sqft, 100, 10_000_000));
  out.monthly_budget_kwh = Math.round(clampFinite(out.monthly_budget_kwh, DEFAULT_SETTINGS.monthly_budget_kwh, 100, 10_000_000));
  out.operating_hours_start = Math.round(clampFinite(out.operating_hours_start, DEFAULT_SETTINGS.operating_hours_start, 0, 23));
  out.operating_hours_end = Math.round(clampFinite(out.operating_hours_end, DEFAULT_SETTINGS.operating_hours_end, 0, 23));
  out.tariff_per_kwh = Number(clampFinite(out.tariff_per_kwh, DEFAULT_SETTINGS.tariff_per_kwh, 0.01, 1000).toFixed(4));
  out.co2_kg_per_kwh = Number(clampFinite(out.co2_kg_per_kwh, DEFAULT_SETTINGS.co2_kg_per_kwh, 0.01, 10).toFixed(4));

  if (!(out.currency in CURRENCY_RATES)) {
    out.currency = 'INR';
  }

  out.anomaly.sensitivity = Number(
    clampFinite(out.anomaly.sensitivity, DEFAULT_SETTINGS.anomaly.sensitivity, 0.3, 1.0).toFixed(2),
  );
  out.anomaly.warning_pct_threshold = Number(
    clampFinite(out.anomaly.warning_pct_threshold, DEFAULT_SETTINGS.anomaly.warning_pct_threshold, 8, 60).toFixed(1),
  );
  out.anomaly.critical_pct_threshold = Number(
    clampFinite(
      out.anomaly.critical_pct_threshold,
      DEFAULT_SETTINGS.anomaly.critical_pct_threshold,
      Math.max(15, out.anomaly.warning_pct_threshold + 5),
      150,
    ).toFixed(1),
  );
  out.anomaly.z_score_warning = Number(
    clampFinite(out.anomaly.z_score_warning, DEFAULT_SETTINGS.anomaly.z_score_warning, 1.0, 6.0).toFixed(2),
  );
  out.anomaly.z_score_critical = Number(
    clampFinite(
      out.anomaly.z_score_critical,
      DEFAULT_SETTINGS.anomaly.z_score_critical,
      Math.max(1.5, out.anomaly.z_score_warning + 0.5),
      10.0,
    ).toFixed(2),
  );

  if (!['simulated', 'rest', 'mqtt'].includes(out.smart_meter.mode)) {
    out.smart_meter.mode = 'simulated';
  }
  out.smart_meter.device_id = String(out.smart_meter.device_id || 'WW-METER-MAIN-01').trim();
  out.smart_meter.endpoint_url = String(out.smart_meter.endpoint_url || '').trim();
  out.smart_meter.mqtt_broker = String(out.smart_meter.mqtt_broker || '').trim();
  out.smart_meter.mqtt_topic = String(out.smart_meter.mqtt_topic || '').trim();
  out.notifications.email_recipient = String(out.notifications.email_recipient || '').trim();

  return out;
}

export function loadSettings(): WattWiseSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      const def = sanitizeSettings(DEFAULT_SETTINGS);
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(def));
      return def;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return sanitizeSettings(
        deepMerge(DEFAULT_SETTINGS as unknown as Record<string, unknown>, parsed) as unknown as WattWiseSettings,
      );
    }
  } catch {
    // Fall back to defaults
  }
  return clone(DEFAULT_SETTINGS);
}

export function saveSettings(updates: PartialSettingsUpdate): WattWiseSettings {
  const current = loadSettings();
  const merged = deepMerge(
    current as unknown as Record<string, unknown>,
    (updates || {}) as unknown as Record<string, unknown>,
  ) as unknown as WattWiseSettings;
  const sanitized = sanitizeSettings(merged);
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors
  }
  return sanitized;
}

export function getCurrencySymbol(currencyCode: string): string {
  return CURRENCY_RATES[currencyCode as CurrencyCode]?.symbol ?? CURRENCY_RATES.INR.symbol;
}

export function loadAlertStates(): Record<string, AlertState> {
  try {
    const raw = localStorage.getItem(ALERT_STATES_KEY);
    if (!raw) {
      const seed = clone(initialAlertStates) as Record<string, AlertState>;
      localStorage.setItem(ALERT_STATES_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, AlertState>;
    }
  } catch {
    // ignore
  }
  return {};
}

export function saveAlertState(alertId: string, status: AlertState): Record<string, AlertState> {
  const data = loadAlertStates();
  data[alertId] = status;
  try {
    localStorage.setItem(ALERT_STATES_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
  return data;
}

export function saveAlertStatesBulk(states: Record<string, AlertState>): Record<string, AlertState> {
  const data = loadAlertStates();
  Object.assign(data, states);
  try {
    localStorage.setItem(ALERT_STATES_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
  return data;
}

export function loadRecStates(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(REC_STATES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, boolean>;
    }
  } catch {
    // ignore
  }
  return {};
}

export function saveRecState(recId: string, implemented: boolean): Record<string, boolean> {
  const data = loadRecStates();
  data[recId] = Boolean(implemented);
  try {
    localStorage.setItem(REC_STATES_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
  return data;
}

export function clearRuntimeStates(): void {
  try {
    localStorage.removeItem(ALERT_STATES_KEY);
    localStorage.removeItem(REC_STATES_KEY);
  } catch {
    // ignore
  }
}
