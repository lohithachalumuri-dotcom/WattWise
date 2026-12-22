export type ZoneKey = 'hvac' | 'lighting' | 'servers' | 'plugs' | 'lab';

export type ZonesMap = Record<ZoneKey, number>;

export type AnomalyStatus = 'Normal' | 'Warning' | 'Critical';

export type AlertState = 'Active' | 'Acknowledged' | 'Resolved';

export type Period = '24h' | 'daily' | 'weekly' | 'monthly';

export type CurrencyCode = 'INR' | 'USD' | 'EUR' | 'GBP';

export type MeterMode = 'simulated' | 'rest' | 'mqtt';

export interface CurrencyRate {
  symbol: string;
  default_tariff: number;
  label: string;
}

export interface AnomalyConfig {
  sensitivity: number;
  warning_pct_threshold: number;
  critical_pct_threshold: number;
  z_score_warning: number;
  z_score_critical: number;
}

export interface NotificationConfig {
  email_enabled: boolean;
  email_recipient: string;
  sound_enabled: boolean;
  critical_only_popup: boolean;
}

export interface SmartMeterConfig {
  mode: MeterMode;
  poll_interval_sec: number;
  endpoint_url: string;
  mqtt_broker: string;
  mqtt_topic: string;
  device_id: string;
}

export interface WattWiseSettings {
  facility_name: string;
  facility_type: string;
  floor_area_sqft: number;
  operating_hours_start: number;
  operating_hours_end: number;
  currency: CurrencyCode;
  tariff_per_kwh: number;
  co2_kg_per_kwh: number;
  monthly_budget_kwh: number;
  anomaly: AnomalyConfig;
  notifications: NotificationConfig;
  smart_meter: SmartMeterConfig;
}

export interface EnergyReading {
  id: string;
  timestamp: string;
  date: string;
  hour: number;
  weekday: string;
  is_weekend: boolean;
  total_kwh: number;
  zones: ZonesMap;
  temperature_c: number;
  occupancy_pct: number;
  power_factor: number;
  voltage_v: number;
  source: string;
  injected_scenario: string | null;
  context?: string;
}

export interface ZoneDriver {
  zone_key: ZoneKey;
  zone: string;
  actual_kwh: number;
  expected_kwh: number;
  excess_kwh: number;
  pct_above: number;
}

export interface AnalyzedReading extends EnergyReading {
  expected_kwh: number;
  upper_band_kwh: number;
  lower_band_kwh: number;
  expected_zones: ZonesMap;
  deviation_kwh: number;
  deviation_pct: number;
  excess_kwh: number;
  excess_cost: number;
  excess_co2_kg: number;
  z_score: number;
  isolation_score: number;
  iqr_outlier: boolean;
  delta_prev_kwh: number;
  delta_prev_pct: number;
  sudden_spike: boolean;
  ai_score: number;
  confidence_pct: number;
  status: AnomalyStatus;
  primary_zone: string;
  reason: string;
  zone_drivers: ZoneDriver[];
}

export interface ModelInfo {
  name: string;
  methods: string[];
  features_count: number;
  samples_analyzed: number;
  sensitivity: number;
  thresholds: {
    warning_pct: number;
    critical_pct: number;
    z_warning: number;
    z_critical: number;
  };
}

export interface HourlyProfiles {
  weekday_hourly_baseline: number[];
  weekend_hourly_baseline: number[];
}

export interface AnalysisSummary {
  total_kwh: number;
  avg_hourly_kwh: number;
  total_excess_kwh: number;
  wastage_pct: number;
  anomaly_count: number;
  critical_count: number;
  warning_count: number;
  normal_count: number;
  anomaly_rate_pct: number;
}

export interface AnalysisResult {
  analyzed: AnalyzedReading[];
  anomalies: AnalyzedReading[];
  model_info: ModelInfo;
  profiles: HourlyProfiles;
  summary: AnalysisSummary;
}

export interface AlertItem {
  id: string;
  reading_id: string;
  timestamp: string;
  date_label: string;
  time_label: string;
  severity: Exclude<AnomalyStatus, 'Normal'>;
  state: AlertState;
  zone: string;
  actual_kwh: number;
  expected_kwh: number;
  excess_kwh: number;
  excess_pct: number;
  excess_cost: number;
  ai_score: number;
  confidence_pct: number;
  sudden_spike: boolean;
  delta_prev_pct: number;
  reason: string;
  zone_drivers: ZoneDriver[];
  injected_scenario: string | null;
}

export interface RecommendationItem {
  id: string;
  title: string;
  category: string;
  priority: 'High' | 'Medium' | 'Low';
  effort: 'Low' | 'Medium' | 'High';
  linked_anomalies: number;
  est_monthly_kwh_saving: number;
  est_monthly_cost_saving: number;
  est_monthly_co2_kg: number;
  payback_label: string;
  summary: string;
  actions: string[];
  implemented: boolean;
}

export interface RecommendationTotals {
  count: number;
  implemented_count: number;
  potential_kwh: number;
  potential_cost: number;
  potential_co2_kg: number;
  implemented_kwh: number;
  implemented_cost: number;
  implemented_co2_kg: number;
}

export interface RecommendationsResult {
  recommendations: RecommendationItem[];
  totals: RecommendationTotals;
}

export interface ScenarioRecommendation {
  id: string;
  title: string;
  priority: 'High' | 'Medium' | 'Low';
  category: string;
  est_kwh_saving: number;
  est_cost_saving: number;
  est_co2_kg: number;
  action: string;
}

export interface MeterHealth {
  status: 'online' | 'standby';
  mode: MeterMode;
  device_id: string;
  endpoint?: string;
  broker?: string;
  topic?: string;
  protocol: string;
  latency_ms?: number;
  message: string;
  checked_at: string;
}

export interface ZoneBreakdownItem {
  key: ZoneKey;
  name: string;
  total_kwh: number;
  current_kwh: number;
  share_pct: number;
  cost: number;
  color: string;
}

export interface KpiSummary {
  currency: CurrencyCode;
  currency_symbol: string;
  tariff_per_kwh: number;
  current_kwh: number;
  current_expected_kwh: number;
  current_deviation_pct: number;
  current_timestamp: string;
  current_status: AnomalyStatus;
  building_status: AnomalyStatus;
  building_status_note: string;
  power_factor: number;
  voltage_v: number;
  temperature_c: number;
  occupancy_pct: number;
  today_kwh: number;
  today_expected_kwh: number;
  today_delta_pct: number;
  last_24h_kwh: number;
  prev_24h_kwh: number;
  last_7d_kwh: number;
  total_kwh: number;
  avg_daily_kwh: number;
  est_cost: number;
  est_co2_kg: number;
  wastage_pct: number;
  excess_kwh: number;
  excess_cost: number;
  anomaly_count: number;
  critical_count: number;
  warning_count: number;
  est_savings_kwh: number;
  est_savings_cost: number;
  est_savings_co2_kg: number;
  implemented_savings_kwh: number;
  implemented_savings_cost: number;
  budget_kwh: number;
  budget_used_pct: number;
  zone_breakdown: ZoneBreakdownItem[];
  unique_days: number;
  samples_count: number;
}

export interface SeriesData {
  period: Period;
  title: string;
  unit: string;
  labels: string[];
  full_labels: string[];
  actual: number[];
  expected: number[];
  upper_band: number[];
  lower_band: number[];
  statuses: AnomalyStatus[];
  excess: number[];
  costs: number[];
  reasons: string[];
  zones: Record<ZoneKey, number[]>;
}

export interface AnomalyScenarioInfo {
  id: string;
  title: string;
  zone: string;
  description: string;
}

export interface SingleConsumptionAnalysis {
  period: string;
  zone: string;
  timestamp: string;
  baseline_source: string;
  normal_kwh: number;
  actual_kwh: number;
  deviation_kwh: number;
  excess_kwh: number;
  deviation_pct: number;
  sudden_increase: boolean;
  status: AnomalyStatus;
  is_anomaly: boolean;
  z_score: number;
  modified_z_score: number;
  ai_score: number;
  confidence_pct: number;
  thresholds: {
    warning_pct: number;
    critical_pct: number;
  };
  cost_analysis: {
    currency: CurrencyCode;
    currency_symbol: string;
    tariff_per_kwh: number;
    normal_cost: number;
    actual_cost: number;
    excess_cost: number;
    projected_monthly_excess_kwh: number;
    projected_monthly_excess_cost: number;
    excess_co2_kg: number;
  };
  possible_reason: string;
  alert: null | {
    id: string;
    severity: Exclude<AnomalyStatus, 'Normal'>;
    state: AlertState;
    title: string;
    timestamp: string;
    date_label: string;
    time_label: string;
    zone: string;
    actual_kwh: number;
    expected_kwh: number;
    excess_kwh: number;
    excess_pct: number;
    excess_cost: number;
    currency_symbol: string;
    ai_score: number;
    confidence_pct: number;
    reason: string;
  };
}

export interface OverviewResponse {
  kpis: KpiSummary;
  series: SeriesData;
  recent_alerts: AlertItem[];
  active_alert_count: number;
  active_critical_count: number;
  top_recommendations: RecommendationItem[];
  model_info: ModelInfo;
  scenarios: AnomalyScenarioInfo[];
  meter: MeterHealth;
  facility: {
    name: string;
    type: string;
    floor_area_sqft: number;
  };
}

export interface MonitoringResponse {
  kpis: KpiSummary;
  series: SeriesData;
  meter: MeterHealth;
  profiles: HourlyProfiles;
  comparison: {
    weekday_avg_kwh: number;
    weekend_avg_kwh: number;
    peak_reading: AnalyzedReading | null;
    lowest_reading: AnalyzedReading | null;
  };
  readings: AnalyzedReading[];
  total_matched: number;
}

export interface AnomaliesResponse {
  model_info: ModelInfo;
  summary: AnalysisSummary;
  kpis: KpiSummary;
  timeline: {
    labels: string[];
    actual: number[];
    expected: number[];
    upper_band: number[];
    scores: number[];
    statuses: AnomalyStatus[];
    reasons: string[];
  };
  distribution: {
    labels: string[];
    counts: number[];
  };
  by_zone: Array<{
    zone: string;
    count: number;
    excess_kwh: number;
    color: string;
  }>;
  anomalies: AnalyzedReading[];
}

export interface AlertsResponse {
  alerts: AlertItem[];
  counts: {
    total: number;
    critical: number;
    warning: number;
    active: number;
    acknowledged: number;
    resolved: number;
    active_critical: number;
  };
  currency_symbol: string;
}

export interface RecommendationsResponse extends RecommendationsResult {
  currency_symbol: string;
  anomaly_count: number;
}

export interface WorstDayItem {
  date: string;
  full_date: string;
  actual_kwh: number;
  expected_kwh: number;
  excess_kwh: number;
  cost: number;
  status: AnomalyStatus;
}

export interface ReportsResponse {
  generated_at: string;
  facility: {
    name: string;
    type: string;
    floor_area_sqft: number;
    energy_intensity_kwh_sqft: number;
  };
  kpis: KpiSummary;
  monthly_series: SeriesData;
  profiles: HourlyProfiles;
  model_info: ModelInfo;
  worst_days: WorstDayItem[];
  recommendations_summary: RecommendationTotals;
  recent_critical_alerts: AlertItem[];
}

export interface SettingsResponse {
  settings: WattWiseSettings;
  currencies: Record<CurrencyCode, CurrencyRate>;
  meter: MeterHealth;
}

export interface TickResponse {
  ok: true;
  reading: AnalyzedReading;
  is_anomaly: boolean;
  alert: AlertItem | null;
  active_alert_count: number;
  active_critical_count: number;
  kpis: KpiSummary;
}

export interface PartialSettingsUpdate {
  facility_name?: string;
  facility_type?: string;
  floor_area_sqft?: number;
  operating_hours_start?: number;
  operating_hours_end?: number;
  currency?: CurrencyCode;
  tariff_per_kwh?: number;
  co2_kg_per_kwh?: number;
  monthly_budget_kwh?: number;
  anomaly?: Partial<AnomalyConfig>;
  notifications?: Partial<NotificationConfig>;
  smart_meter?: Partial<SmartMeterConfig>;
}
