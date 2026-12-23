import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  renderAnomalyByZone,
  renderAnomalyTimeline,
  renderConsumptionVsBaseline,
  renderProfileChart,
  renderReportMonthlyChart,
  renderScoreDistribution,
  renderZoneCostChart,
  renderZoneDonut,
  renderZoneStackedBar,
} from './wattwise/charts';
import { WhyWattWiseView } from './components/WhyWattWiseView';
import { wattWiseEngine } from './wattwise/engine';
import type {
  AlertsResponse,
  AlertState,
  AnomaliesResponse,
  AnomalyStatus,
  CurrencyCode,
  MeterHealth,
  MeterMode,
  MonitoringResponse,
  OverviewResponse,
  Period,
  RecommendationsResponse,
  ReportsResponse,
  ScenarioRecommendation,
  SingleConsumptionAnalysis,
} from './wattwise/types';

type SectionKey =
  | 'dashboard'
  | 'monitoring'
  | 'anomaly'
  | 'alerts'
  | 'recommendations'
  | 'why'
  | 'reports'
  | 'settings';

type ToastType = 'info' | 'success' | 'warning' | 'critical';

interface ToastItem {
  id: number;
  title: string;
  message: string;
  type: ToastType;
}

const SECTION_META: Record<SectionKey, { title: string; subtitle: string }> = {
  dashboard: { title: 'Dashboard', subtitle: 'Live building energy usage, baselines & unusual load alerts' },
  monitoring: { title: 'Energy Monitoring', subtitle: 'Meter stream, historical baselines & zone breakdown' },
  anomaly: { title: 'Anomaly Detection', subtitle: 'Spike diagnostics, deviation scoring & baseline comparison' },
  alerts: { title: 'Alerts', subtitle: 'Flagged usage alerts & incident review' },
  recommendations: { title: 'Recommendations', subtitle: 'Targeted actions to reduce electricity waste & cost' },
  why: { title: 'Why WattWise?', subtitle: 'Interactive comparison of existing limitations vs. WattWise' },
  reports: { title: 'Reports', subtitle: 'Summary analytics, CSV/JSON export & print-ready report' },
  settings: { title: 'Settings', subtitle: 'Facility profile, tariff rates, thresholds & meter connection' },
};

const DEFAULT_TARIFFS: Record<CurrencyCode, number> = {
  INR: 8.5,
  USD: 0.14,
  EUR: 0.22,
  GBP: 0.24,
};

const ZONE_OPTIONS = [
  'HVAC & Cooling',
  'Lighting',
  'Servers & IT',
  'Elevators & Plugs',
  'Lab & Equipment',
];

const REC_CATEGORIES = [
  'All',
  'HVAC & Cooling',
  'Lighting',
  'IT & Servers',
  'Off-Hours Scheduling',
  'Equipment & Plug Loads',
];

function fmtNum(val: number | undefined | null, digits = 0): string {
  const n = Number(val ?? 0);
  return n.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtCost(val: number | undefined | null, sym: string): string {
  const n = Number(val ?? 0);
  const digits = n >= 100 ? 0 : 2;
  return `${sym}${n.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function statusClass(status: string | undefined): 'critical' | 'warning' | 'normal' {
  const s = String(status ?? 'normal').toLowerCase();
  if (s === 'critical') return 'critical';
  if (s === 'warning') return 'warning';
  return 'normal';
}

export default function App() {
  const [section, setSection] = useState<SectionKey>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [injectOpen, setInjectOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [liveRunning, setLiveRunning] = useState(false);

  const [dashPeriod, setDashPeriod] = useState<Period>('24h');
  const [monPeriod, setMonPeriod] = useState<Period>('24h');
  const [monSearch, setMonSearch] = useState('');
  const [monZone, setMonZone] = useState('all');
  const [monStatus, setMonStatus] = useState('all');

  const [anomWindow, setAnomWindow] = useState<number>(168);
  const [anomStatus, setAnomStatus] = useState('all');
  const [anomZone, setAnomZone] = useState('all');
  const [sensitivityPct, setSensitivityPct] = useState<number>(72);

  const [alertFilter, setAlertFilter] = useState<'all' | 'Active' | 'Critical' | 'Warning' | 'Resolved'>('all');
  const [recCategory, setRecCategory] = useState('All');

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);
  const injectRef = useRef<HTMLDivElement | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [csvImportNote, setCsvImportNote] = useState<string | null>(null);

  // Data snapshots synced from browser-only engine
  const [overview, setOverview] = useState<OverviewResponse>(() => wattWiseEngine.getOverview());
  const [monitoring, setMonitoring] = useState<MonitoringResponse | null>(null);
  const [anomaliesData, setAnomaliesData] = useState<AnomaliesResponse | null>(null);
  const [alertsData, setAlertsData] = useState<AlertsResponse | null>(null);
  const [recsData, setRecsData] = useState<RecommendationsResponse | null>(null);
  const [reportsData, setReportsData] = useState<ReportsResponse | null>(null);

  // Custom consumption analyzer state (ports /api/analyze & /api/demo/scenario to UI)
  const [anlCurrent, setAnlCurrent] = useState('180');
  const [anlNormal, setAnlNormal] = useState('100');
  const [anlPeriod, setAnlPeriod] = useState('day');
  const [anlZone, setAnlZone] = useState('Lab & Equipment');
  const [anlReason, setAnlReason] = useState('Unexpected equipment usage during a building function.');
  const [anlResult, setAnlResult] = useState<
    (SingleConsumptionAnalysis & { recommendations: ScenarioRecommendation[] }) | null
  >(null);

  // Settings form state
  const [setFacilityName, setSetFacilityName] = useState('');
  const [setFacilityType, setSetFacilityType] = useState('');
  const [setFloorArea, setSetFloorArea] = useState('48500');
  const [setBudgetKwh, setSetBudgetKwh] = useState('32000');
  const [setCurrency, setSetCurrency] = useState<CurrencyCode>('INR');
  const [setTariff, setSetTariff] = useState('8.5');
  const [setCo2, setSetCo2] = useState('0.71');
  const [setWarnPct, setSetWarnPct] = useState('20');
  const [setCritPct, setSetCritPct] = useState('42');
  const [setEmail, setSetEmail] = useState('');

  const [setMeterMode, setSetMeterMode] = useState<MeterMode>('simulated');
  const [setDeviceId, setSetDeviceId] = useState('WW-METER-MAIN-01');
  const [setEndpointUrl, setSetEndpointUrl] = useState('');
  const [setMqttBroker, setSetMqttBroker] = useState('');
  const [setMqttTopic, setSetMqttTopic] = useState('');
  const [meterHealth, setMeterHealth] = useState<MeterHealth>(overview.meter);

  const pushToast = useCallback((title: string, message: string, type: ToastType = 'info') => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev, { id, title, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const syncSettingsForm = useCallback(() => {
    const res = wattWiseEngine.getSettings();
    const s = res.settings;
    setSetFacilityName(s.facility_name);
    setSetFacilityType(s.facility_type);
    setSetFloorArea(String(s.floor_area_sqft));
    setSetBudgetKwh(String(s.monthly_budget_kwh));
    setSetCurrency(s.currency);
    setSetTariff(String(s.tariff_per_kwh));
    setSetCo2(String(s.co2_kg_per_kwh));
    setSetWarnPct(String(s.anomaly.warning_pct_threshold));
    setSetCritPct(String(s.anomaly.critical_pct_threshold));
    setSetEmail(s.notifications.email_recipient);
    setSetMeterMode(s.smart_meter.mode);
    setSetDeviceId(s.smart_meter.device_id);
    setSetEndpointUrl(s.smart_meter.endpoint_url);
    setSetMqttBroker(s.smart_meter.mqtt_broker);
    setSetMqttTopic(s.smart_meter.mqtt_topic);
    setMeterHealth(res.meter);
  }, []);

  const refreshSection = useCallback(
    (target: SectionKey) => {
      try {
        const ov = wattWiseEngine.getOverview();
        setOverview(ov);
        setMeterHealth(ov.meter);
        if (target === 'monitoring') {
          setMonitoring(
            wattWiseEngine.getMonitoring({
              period: monPeriod,
              zone: monZone,
              status: monStatus,
              search: monSearch,
              limit: 50,
            }),
          );
        } else if (target === 'anomaly') {
          const ad = wattWiseEngine.getAnomalies({
            hours: anomWindow,
            status: anomStatus,
            zone: anomZone,
          });
          setAnomaliesData(ad);
          setSensitivityPct(Math.round(ad.model_info.sensitivity * 100));
        } else if (target === 'alerts') {
          setAlertsData(wattWiseEngine.getAlerts());
        } else if (target === 'recommendations') {
          setRecsData(wattWiseEngine.getRecommendations());
        } else if (target === 'reports') {
          setReportsData(wattWiseEngine.getReports());
        } else if (target === 'settings') {
          syncSettingsForm();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unexpected error';
        pushToast('Engine Error', `Failed to load ${target}: ${msg}`, 'critical');
      }
    },
    [anomStatus, anomWindow, anomZone, monPeriod, monSearch, monStatus, monZone, pushToast, syncSettingsForm],
  );

  // Refresh active view when section or filters change
  useEffect(() => {
    refreshSection(section);
  }, [section, refreshSection]);

  // Memoize dashboard chart series so unrelated UI toggles don't redraw Chart.js
  const dashSeries = useMemo(
    () =>
      dashPeriod === '24h'
        ? overview.series
        : wattWiseEngine.getMonitoring({ period: dashPeriod, limit: 10 }).series,
    [dashPeriod, overview.series],
  );

  // Render Dashboard charts
  useEffect(() => {
    if (section !== 'dashboard') return;
    renderConsumptionVsBaseline('dashMainChart', dashSeries);
    renderZoneDonut('dashZoneChart', overview.kpis.zone_breakdown);
  }, [section, dashSeries, overview.kpis.zone_breakdown]);

  // Render Monitoring charts
  useEffect(() => {
    if (section !== 'monitoring' || !monitoring) return;
    renderConsumptionVsBaseline('monComparisonChart', monitoring.series, { maxTicks: 12 });
    renderZoneStackedBar('monZoneStackChart', monitoring.series);
    renderProfileChart('monProfileChart', monitoring.profiles);
  }, [section, monitoring]);

  // Render Anomaly charts
  useEffect(() => {
    if (section !== 'anomaly' || !anomaliesData) return;
    renderAnomalyTimeline('anomTimelineChart', anomaliesData.timeline);
    renderScoreDistribution('anomDistChart', anomaliesData.distribution);
    renderAnomalyByZone('anomZoneChart', anomaliesData.by_zone);
  }, [section, anomaliesData]);

  // Render Report charts
  useEffect(() => {
    if (section !== 'reports' || !reportsData) return;
    renderReportMonthlyChart('repMonthlyChart', reportsData.monthly_series);
    renderZoneCostChart('repZoneCostChart', reportsData.kpis.zone_breakdown, reportsData.kpis.currency_symbol);
  }, [section, reportsData]);

  // Close Inject Anomaly dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (injectRef.current && !injectRef.current.contains(e.target as Node)) {
        setInjectOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  const triggerTick = useCallback(
    (scenario: string | null) => {
      try {
        const res = wattWiseEngine.simulateTick(scenario);
        if (res.is_anomaly) {
          pushToast(
            `${res.reading.status} Anomaly Detected!`,
            `${res.reading.primary_zone}: ${fmtNum(res.reading.total_kwh, 1)} kWh (+${res.reading.deviation_pct}% above baseline)`,
            res.reading.status === 'Critical' ? 'critical' : 'warning',
          );
        } else if (scenario) {
          pushToast('Reading Added', `Meter reported ${fmtNum(res.reading.total_kwh, 1)} kWh`, 'success');
        }
        refreshSection(section);
      } catch (err) {
        pushToast('Simulation Error', err instanceof Error ? err.message : 'Tick failed', 'critical');
      }
    },
    [pushToast, refreshSection, section],
  );

  // Live 3-second simulated meter stream
  useEffect(() => {
    if (!liveRunning) return;
    const timer = window.setInterval(() => triggerTick(null), 3000);
    return () => window.clearInterval(timer);
  }, [liveRunning, triggerTick]);

  const toggleLiveStream = () => {
    setLiveRunning((prev) => {
      const next = !prev;
      if (next) {
        pushToast('Live Stream Active', 'Simulated smart meter pushing readings every 3 seconds.', 'success');
        triggerTick(null);
      } else {
        pushToast('Live Stream Paused', 'Automatic readings paused.', 'info');
      }
      return next;
    });
  };

  const navigate = (next: SectionKey) => {
    setSection(next);
    setSidebarOpen(false);
  };

  const handleAlertAction = (alertId: string, status: AlertState) => {
    try {
      wattWiseEngine.updateAlertStatus(alertId, status);
      pushToast('Alert Updated', `${alertId} marked as ${status}.`, 'success');
      refreshSection(section);
    } catch (err) {
      pushToast('Update Error', err instanceof Error ? err.message : 'Failed to update alert', 'critical');
    }
  };

  const handleBulkAck = () => {
    try {
      const res = wattWiseEngine.bulkAcknowledgeAlerts();
      pushToast('Alerts Acknowledged', `${res.updated} active alert(s) acknowledged.`, 'success');
      refreshSection(section);
    } catch (err) {
      pushToast('Update Error', err instanceof Error ? err.message : 'Bulk acknowledge failed', 'critical');
    }
  };

  const handleRecToggle = (recId: string, implemented: boolean) => {
    try {
      wattWiseEngine.toggleRecommendation(recId, implemented);
      pushToast(
        implemented ? 'Action Implemented' : 'Action Reopened',
        `Savings tracker updated for ${recId}.`,
        'success',
      );
      refreshSection(section);
    } catch (err) {
      pushToast('Update Error', err instanceof Error ? err.message : 'Failed to toggle action', 'critical');
    }
  };

  const handleApplySensitivity = () => {
    try {
      const sens = sensitivityPct / 100;
      wattWiseEngine.updateSettings({ anomaly: { sensitivity: sens } });
      pushToast('Detection Updated', `Sensitivity updated to ${sensitivityPct}%.`, 'success');
      refreshSection('anomaly');
    } catch (err) {
      pushToast('Scan Error', err instanceof Error ? err.message : 'Failed to update sensitivity', 'critical');
    }
  };

  const handleRunCustomAnalyze = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = wattWiseEngine.analyzeCustom({
        current_kwh: Number(anlCurrent),
        normal_kwh: anlNormal.trim() ? Number(anlNormal) : null,
        period: anlPeriod,
        zone: anlZone,
        reason: anlReason,
      });
      setAnlResult(res);
      pushToast(
        `Analysis: ${res.status}`,
        `${res.actual_kwh} vs ${res.normal_kwh} kWh/${res.period} (${res.deviation_pct >= 0 ? '+' : ''}${res.deviation_pct}%)`,
        res.status === 'Critical' ? 'critical' : res.status === 'Warning' ? 'warning' : 'success',
      );
    } catch (err) {
      pushToast('Validation Error', err instanceof Error ? err.message : 'Invalid input', 'critical');
    }
  };

  const handleRunDemoScenario = (persist: boolean) => {
    try {
      const res = wattWiseEngine.runDemoScenario(persist);
      setAnlCurrent('180');
      setAnlNormal('100');
      setAnlPeriod('day');
      setAnlZone('Lab & Equipment');
      setAnlReason(res.scenario.possible_reason);
      setAnlResult(res);
      pushToast(
        persist ? 'Example Event Logged' : 'Example Loaded',
        `${res.status}: 180 vs 100 kWh/day (+${res.deviation_pct}%)`,
        res.status === 'Critical' ? 'critical' : 'warning',
      );
      if (persist) refreshSection(section);
    } catch (err) {
      pushToast('Scenario Error', err instanceof Error ? err.message : 'Failed to run scenario', 'critical');
    }
  };

  const handleSaveFacilitySettings = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      wattWiseEngine.updateSettings({
        facility_name: setFacilityName.trim(),
        facility_type: setFacilityType.trim(),
        floor_area_sqft: Number(setFloorArea),
        monthly_budget_kwh: Number(setBudgetKwh),
        currency: setCurrency,
        tariff_per_kwh: Number(setTariff),
        co2_kg_per_kwh: Number(setCo2),
        anomaly: {
          warning_pct_threshold: Number(setWarnPct),
          critical_pct_threshold: Number(setCritPct),
        },
        notifications: {
          email_recipient: setEmail.trim(),
        },
      });
      pushToast('Settings Saved', 'Tariff, currency, and alert thresholds updated.', 'success');
      refreshSection(section);
    } catch (err) {
      pushToast('Save Error', err instanceof Error ? err.message : 'Failed to save settings', 'critical');
    }
  };

  const handleSaveMeterSettings = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = wattWiseEngine.updateSettings({
        smart_meter: {
          mode: setMeterMode,
          device_id: setDeviceId.trim(),
          endpoint_url: setEndpointUrl.trim(),
          mqtt_broker: setMqttBroker.trim(),
          mqtt_topic: setMqttTopic.trim(),
        },
      });
      setMeterHealth(res.meter);
      setOverview(wattWiseEngine.getOverview());
      pushToast('Smart Meter Updated', `Adapter switched to ${res.meter.mode.toUpperCase()} mode.`, 'success');
    } catch (err) {
      pushToast('Save Error', err instanceof Error ? err.message : 'Failed to save meter settings', 'critical');
    }
  };

  const handleTestMeter = () => {
    try {
      const res = wattWiseEngine.testMeter({
        mode: setMeterMode,
        device_id: setDeviceId.trim(),
        endpoint_url: setEndpointUrl.trim(),
        mqtt_broker: setMqttBroker.trim(),
        mqtt_topic: setMqttTopic.trim(),
      });
      setMeterHealth(res);
      pushToast('Connection Status', `${res.status.toUpperCase()} — ${res.protocol}`, 'info');
    } catch (err) {
      pushToast('Test Error', err instanceof Error ? err.message : 'Meter test failed', 'critical');
    }
  };

  const handleConfirmReset = () => {
    try {
      wattWiseEngine.resetDemo();
      setCsvImportNote(null);
      setResetModalOpen(false);
      pushToast('Data Reset', 'Fresh 30-day readings restored.', 'success');
      refreshSection(section);
    } catch (err) {
      pushToast('Reset Error', err instanceof Error ? err.message : 'Reset failed', 'critical');
    }
  };

  const handleOpenCsvPicker = () => {
    if (csvInputRef.current) {
      csvInputRef.current.value = '';
      csvInputRef.current.click();
    }
  };

  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = wattWiseEngine.importCsv(text);
      const skippedText = res.skippedCount > 0 ? ` (${res.skippedCount} skipped)` : '';
      const zoneText = res.hasZoneColumns
        ? 'using zone columns from file'
        : 'estimated across 5 building zones';
      const note = `Imported ${res.importedCount} readings from ${file.name}${skippedText} (${res.startDate} to ${res.endDate}), ${zoneText}. ${res.anomalyCount} unusual event(s) detected.`;
      setCsvImportNote(note);
      pushToast('CSV Loaded', `${res.importedCount} readings imported (${res.anomalyCount} anomalies found).`, 'success');
      refreshSection(section);
    } catch (err) {
      pushToast('CSV Import Error', err instanceof Error ? err.message : 'Could not read CSV file', 'critical');
    }
  };

  const k = overview.kpis;
  const sym = k.currency_symbol;
  const activeCount = overview.active_alert_count;
  const activeCrit = overview.active_critical_count;
  const bannerClass = statusClass(k.building_status);

  const meterLabel =
    meterHealth.mode === 'rest'
      ? 'REST Gateway (Standby)'
      : meterHealth.mode === 'mqtt'
        ? 'MQTT Broker (Standby)'
        : 'Simulated Meter';

  const filteredAlerts = (alertsData?.alerts ?? []).filter((a) => {
    if (alertFilter === 'all') return true;
    if (alertFilter === 'Active' || alertFilter === 'Resolved') return a.state === alertFilter;
    return a.severity === alertFilter;
  });

  const filteredRecs = (recsData?.recommendations ?? []).filter(
    (r) => recCategory === 'All' || r.category === recCategory,
  );

  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${sidebarOpen ? 'open' : ''}`}
        onClick={() => setSidebarOpen(false)}
      />

      {/* Sidebar */}
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="Primary Navigation">
        <div className="sidebar-brand">
          <div className="brand-logo" aria-hidden="true">
            <svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="wwGrad" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#0F766E" />
                  <stop offset="1" stopColor="#0284C7" />
                </linearGradient>
              </defs>
              <rect width="36" height="36" rx="10" fill="url(#wwGrad)" />
              <path
                d="M20.5 6L10.5 20H17.5L15.5 30L25.5 16H18.5L20.5 6Z"
                fill="white"
                stroke="white"
                strokeWidth="0.6"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div className="brand-text">
            <span className="brand-name">WattWise</span>
            <span className="brand-tag">Energy Analytics</span>
          </div>
          <button
            type="button"
            className="sidebar-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            &times;
          </button>
        </div>

        <nav className="sidebar-nav">
          <div className="nav-label">Menu</div>
          <button
            type="button"
            className={`nav-item ${section === 'dashboard' ? 'active' : ''}`}
            onClick={() => navigate('dashboard')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <rect x="3" y="3" width="7" height="7" rx="1.8" />
              <rect x="14" y="3" width="7" height="7" rx="1.8" />
              <rect x="14" y="14" width="7" height="7" rx="1.8" />
              <rect x="3" y="14" width="7" height="7" rx="1.8" />
            </svg>
            <span>Dashboard</span>
          </button>
          <button
            type="button"
            className={`nav-item ${section === 'monitoring' ? 'active' : ''}`}
            onClick={() => navigate('monitoring')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
            </svg>
            <span>Energy Monitoring</span>
          </button>
          <button
            type="button"
            className={`nav-item ${section === 'anomaly' ? 'active' : ''}`}
            onClick={() => navigate('anomaly')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M12 2L2 7l10 5 10-5-10-5z" />
              <path d="M2 17l10 5 10-5" />
              <path d="M2 12l10 5 10-5" />
            </svg>
            <span>Anomaly Detection</span>
          </button>
          <button
            type="button"
            className={`nav-item ${section === 'alerts' ? 'active' : ''}`}
            onClick={() => navigate('alerts')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
            <span>Alerts</span>
            <span
              className={`nav-badge ${activeCount === 0 ? 'zero' : activeCrit > 0 ? 'crit' : 'warn'}`}
            >
              {activeCount}
            </span>
          </button>
          <button
            type="button"
            className={`nav-item ${section === 'recommendations' ? 'active' : ''}`}
            onClick={() => navigate('recommendations')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M9 18h6" />
              <path d="M10 22h4" />
              <path d="M12 2a7 7 0 0 0-4 12.74V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.26A7 7 0 0 0 12 2z" />
            </svg>
            <span>Recommendations</span>
          </button>

          <div className="nav-label nav-label-spaced">Insights &amp; System</div>
          <button
            type="button"
            className={`nav-item ${section === 'why' ? 'active' : ''}`}
            onClick={() => navigate('why')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <circle cx="12" cy="12" r="9" />
              <path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.7c0 1.6-2.4 2.1-2.4 3.5" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <span>Why WattWise?</span>
          </button>
          <button
            type="button"
            className={`nav-item ${section === 'reports' ? 'active' : ''}`}
            onClick={() => navigate('reports')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
            </svg>
            <span>Reports</span>
          </button>
          <button
            type="button"
            className={`nav-item ${section === 'settings' ? 'active' : ''}`}
            onClick={() => navigate('settings')}
          >
            <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>Settings</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="meter-pill">
            <div className="meter-pill-top">
              <span className={`pulse-dot ${meterHealth.status === 'online' ? 'online' : 'standby'}`} />
              <span>{meterLabel}</span>
            </div>
            <div className="meter-pill-sub">{meterHealth.device_id || 'WW-METER-MAIN-01'} • 5 Zones</div>
          </div>
          <div className="sidebar-ai-tag">
            <span>Detection</span>
            <strong>IsoForest + MAD</strong>
          </div>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open menu"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>
            <div>
              <h1 className="page-title">{SECTION_META[section].title}</h1>
              <p className="page-subtitle">
                {overview.facility.name} • {SECTION_META[section].subtitle}
              </p>
            </div>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className={`btn-live ${liveRunning ? 'active' : ''}`}
              onClick={toggleLiveStream}
              title="Toggle automatic 3-second meter readings"
            >
              <span className="live-dot" />
              <span>{liveRunning ? 'Streaming...' : 'Live Stream'}</span>
            </button>

            <div className="dropdown-wrap" ref={injectRef}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={(e) => {
                  e.stopPropagation();
                  setInjectOpen((prev) => !prev);
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
                <span>Simulate Event</span>
              </button>
              <div className={`dropdown-menu ${injectOpen ? 'open' : ''}`}>
                <div className="dropdown-header">Test Alert Scenarios</div>
                {overview.scenarios.slice(0, 5).map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    className="dropdown-item"
                    onClick={() => {
                      setInjectOpen(false);
                      triggerTick(sc.id);
                    }}
                  >
                    <strong>{sc.title}</strong>
                    <span>{sc.description}</span>
                  </button>
                ))}
                <div className="dropdown-divider" />
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setInjectOpen(false);
                    triggerTick('random');
                  }}
                >
                  <strong>Random Unusual Load</strong>
                  <span>Pick a random test event</span>
                </button>
              </div>
            </div>

            <button
              type="button"
              className="icon-btn notif-btn"
              onClick={() => navigate('alerts')}
              title="View active alerts"
              aria-label="Notifications"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              <span className={`notif-count ${activeCount === 0 ? 'zero' : ''}`}>{activeCount}</span>
            </button>
          </div>
        </header>

        <main className="content">
          {/* 1. DASHBOARD */}
          {section === 'dashboard' && (
            <section className="view active" id="view-dashboard">
              <div className={`status-banner ${bannerClass}`}>
                <div className="status-banner-left">
                  <div className="status-banner-icon">
                    {bannerClass === 'critical' ? (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                        <line x1="12" y1="9" x2="12" y2="13" />
                        <line x1="12" y1="17" x2="12.01" y2="17" />
                      </svg>
                    ) : bannerClass === 'warning' ? (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                        <polyline points="22 4 12 14.01 9 11.01" />
                      </svg>
                    )}
                  </div>
                  <div>
                    <div className="status-banner-title">
                      <span>Building Status:</span>
                      <span className={`status-pill ${bannerClass}`}>{k.building_status}</span>
                    </div>
                    <p className="status-banner-desc">{k.building_status_note}</p>
                  </div>
                </div>
                <div className="status-banner-meta">
                  <div>
                    <small>Power Factor</small>
                    <strong>{k.power_factor.toFixed(2)}</strong>
                  </div>
                  <div>
                    <small>Voltage</small>
                    <strong>{k.voltage_v} V</strong>
                  </div>
                  <div>
                    <small>Ambient</small>
                    <strong>{k.temperature_c}°C</strong>
                  </div>
                  <div>
                    <small>Occupancy</small>
                    <strong>{k.occupancy_pct}%</strong>
                  </div>
                </div>
              </div>

              <div className="kpi-grid kpi-grid-6">
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Current Power</span>
                    <div className="kpi-icon purple">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {fmtNum(k.current_kwh, 1)} <span className="unit">kWh</span>
                  </div>
                  <div className="kpi-foot">
                    <span
                      className={`delta ${
                        k.current_deviation_pct > 18 ? 'down' : k.current_deviation_pct < -5 ? 'up' : 'neutral'
                      }`}
                    >
                      {k.current_deviation_pct >= 0 ? '+' : ''}
                      {k.current_deviation_pct}% vs base
                    </span>
                    <span>{k.current_timestamp ? k.current_timestamp.slice(11, 16) : '—'}</span>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Total Energy (30d)</span>
                    <div className="kpi-icon blue">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {fmtNum(k.total_kwh, 0)} <span className="unit">kWh</span>
                  </div>
                  <div className="kpi-foot">
                    <span className="delta neutral">Avg {fmtNum(k.avg_daily_kwh, 0)}/day</span>
                    <span>{k.budget_used_pct}% budget</span>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Est. Electricity Cost</span>
                    <div className="kpi-icon indigo">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <line x1="12" y1="1" x2="12" y2="23" />
                        <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">{fmtCost(k.est_cost, sym)}</div>
                  <div className="kpi-foot">
                    <span className="delta neutral">
                      Tariff {sym}
                      {k.tariff_per_kwh}/kWh
                    </span>
                    <span>30-day cycle</span>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Energy Wastage</span>
                    <div className="kpi-icon amber">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                        <line x1="12" y1="9" x2="12" y2="13" />
                        <line x1="12" y1="17" x2="12.01" y2="17" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {fmtNum(k.wastage_pct, 1)}
                    <span className="unit">%</span>
                  </div>
                  <div className="kpi-foot">
                    <span className="delta down">{fmtNum(k.excess_kwh, 0)} kWh excess</span>
                    <span>{fmtCost(k.excess_cost, sym)}</span>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Anomalies Detected</span>
                    <div className="kpi-icon red">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">{k.anomaly_count}</div>
                  <div className="kpi-foot">
                    <span className="delta down">{k.critical_count} critical</span>
                    <span>{k.warning_count} warning</span>
                  </div>
                </div>

                <div className="kpi-card highlight-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Est. Monthly Savings</span>
                    <div className="kpi-icon white">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">{fmtCost(k.est_savings_cost, sym)}</div>
                  <div className="kpi-foot">
                    <span className="delta-light">{fmtNum(k.est_savings_kwh, 0)} kWh/mo</span>
                    <span>{fmtNum(k.est_savings_co2_kg, 0)} kg CO₂</span>
                  </div>
                </div>
              </div>

              <div className="grid-main-2">
                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Energy Usage vs Expected Baseline</h2>
                      <p className="card-sub">
                        {dashSeries.title} • Critical (red) &amp; Warning (amber) anomalies highlighted
                      </p>
                    </div>
                    <div className="segmented">
                      {(['24h', 'daily', 'weekly', 'monthly'] as Period[]).map((p) => (
                        <button
                          key={p}
                          type="button"
                          className={`seg-btn ${dashPeriod === p ? 'active' : ''}`}
                          onClick={() => setDashPeriod(p)}
                        >
                          {p === '24h' ? '24h' : p.charAt(0).toUpperCase() + p.slice(1)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="chart-wrap tall">
                    <canvas id="dashMainChart" />
                  </div>
                </div>

                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Consumption by Zone</h2>
                      <p className="card-sub">30-day sub-metering distribution</p>
                    </div>
                  </div>
                  <div className="chart-wrap medium">
                    <canvas id="dashZoneChart" />
                  </div>
                  <div className="zone-legend">
                    {k.zone_breakdown.map((z) => (
                      <div key={z.key} className="zone-legend-row">
                        <span className="zone-legend-name">
                          <span className="zone-swatch" style={{ background: z.color }} />
                          {z.name}
                        </span>
                        <span className="zone-legend-val">
                          {fmtNum(z.total_kwh, 0)} kWh ({z.share_pct}%)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid-main-2 even">
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Recent Anomaly Alerts</h2>
                      <p className="card-sub">Latest unusual spikes across monitored zones</p>
                    </div>
                    <button type="button" className="link-btn" onClick={() => navigate('alerts')}>
                      View all alerts &rarr;
                    </button>
                  </div>
                  <div className="alert-mini-list">
                    {overview.recent_alerts.length === 0 ? (
                      <div className="empty-state">No anomalies detected. All systems normal!</div>
                    ) : (
                      overview.recent_alerts.slice(0, 4).map((a) => (
                        <div key={a.id} className={`alert-mini-item ${statusClass(a.severity)}`}>
                          <div className="alert-mini-body">
                            <div className="alert-mini-top">
                              <strong>
                                {a.zone} Spike (+{fmtNum(a.excess_kwh, 1)} kWh)
                              </strong>
                              <span className={`status-pill ${statusClass(a.severity)}`}>{a.severity}</span>
                            </div>
                            <p className="alert-mini-desc">{a.reason}</p>
                            <div className="alert-mini-meta">
                              <span>
                                {a.date_label} • {a.time_label}
                              </span>
                              <span>
                                Impact: <strong>{fmtCost(a.excess_cost, sym)}</strong>
                              </span>
                              <span>State: {a.state}</span>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Top Savings Actions</h2>
                      <p className="card-sub">Highest-impact actions to cut wastage</p>
                    </div>
                    <button type="button" className="link-btn" onClick={() => navigate('recommendations')}>
                      All recommendations &rarr;
                    </button>
                  </div>
                  <div className="rec-mini-list">
                    {overview.top_recommendations.map((r) => (
                      <div key={r.id} className="rec-mini-item">
                        <div className="rec-mini-top">
                          <strong>{r.title}</strong>
                          <span className="rec-mini-saving">Save {fmtCost(r.est_monthly_cost_saving, sym)}/mo</span>
                        </div>
                        <p>{r.summary}</p>
                        <div className="alert-mini-meta">
                          <span>
                            Category: <strong>{r.category}</strong>
                          </span>
                          <span>{fmtNum(r.est_monthly_kwh_saving, 0)} kWh/mo</span>
                          <span>Effort: {r.effort}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 2. ENERGY MONITORING */}
          {section === 'monitoring' && monitoring && (
            <section className="view active" id="view-monitoring">
              <div className="kpi-grid kpi-grid-4">
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Live Meter Draw</span>
                    <div className="kpi-icon purple">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {fmtNum(monitoring.kpis.current_kwh, 1)} <span className="unit">kWh/hr</span>
                  </div>
                  <div className="kpi-foot">
                    <span
                      className={`delta ${
                        monitoring.kpis.current_status === 'Critical'
                          ? 'down'
                          : monitoring.kpis.current_status === 'Warning'
                            ? 'neutral'
                            : 'up'
                      }`}
                    >
                      {monitoring.kpis.current_status}
                    </span>
                    <span>
                      {monitoring.meter.mode === 'simulated' ? 'Simulated Live' : monitoring.meter.mode.toUpperCase()}
                    </span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Today vs Expected</span>
                    <div className="kpi-icon blue">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="10" />
                        <polyline points="12 6 12 12 16 14" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {fmtNum(monitoring.kpis.today_kwh, 0)} <span className="unit">kWh</span>
                  </div>
                  <div className="kpi-foot">
                    <span className={`delta ${monitoring.kpis.today_delta_pct > 12 ? 'down' : 'up'}`}>
                      {monitoring.kpis.today_delta_pct >= 0 ? '+' : ''}
                      {monitoring.kpis.today_delta_pct}% vs exp
                    </span>
                    <span>Exp: {fmtNum(monitoring.kpis.today_expected_kwh, 0)}</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Weekday Avg</span>
                    <div className="kpi-icon indigo">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="3" y="4" width="18" height="18" rx="2" />
                        <line x1="16" y1="2" x2="16" y2="6" />
                        <line x1="8" y1="2" x2="8" y2="6" />
                        <line x1="3" y1="10" x2="21" y2="10" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {fmtNum(monitoring.comparison.weekday_avg_kwh, 1)} <span className="unit">kWh/hr</span>
                  </div>
                  <div className="kpi-foot">
                    <span className="delta neutral">
                      Weekend: {fmtNum(monitoring.comparison.weekend_avg_kwh, 1)} kWh/hr
                    </span>
                    <span>Baseline load</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Peak Recorded</span>
                    <div className="kpi-icon red">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" />
                        <polyline points="17 6 23 6 23 12" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {monitoring.comparison.peak_reading
                      ? `${fmtNum(monitoring.comparison.peak_reading.total_kwh, 1)} `
                      : '— '}
                    <span className="unit">kWh</span>
                  </div>
                  <div className="kpi-foot">
                    <span className="delta down">
                      {monitoring.comparison.peak_reading
                        ? monitoring.comparison.peak_reading.timestamp.replace('T', ' ').slice(0, 16)
                        : '—'}
                    </span>
                    <span>
                      Low:{' '}
                      {monitoring.comparison.lowest_reading
                        ? `${fmtNum(monitoring.comparison.lowest_reading.total_kwh, 1)} kWh`
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="card chart-card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">{monitoring.series.title}</h2>
                    <p className="card-sub">
                      Current usage compared with historical expected curve &amp; normal threshold band
                    </p>
                  </div>
                  <div className="segmented">
                    {(
                      [
                        ['24h', '24h'],
                        ['daily', 'Daily (7d)'],
                        ['weekly', 'Weekly (4w)'],
                        ['monthly', 'Monthly (30d)'],
                      ] as Array<[Period, string]>
                    ).map(([p, label]) => (
                      <button
                        key={p}
                        type="button"
                        className={`seg-btn ${monPeriod === p ? 'active' : ''}`}
                        onClick={() => setMonPeriod(p)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="chart-wrap tall">
                  <canvas id="monComparisonChart" />
                </div>
              </div>

              <div className="grid-main-2 even">
                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Stacked Sub-Meter Load by Zone</h2>
                      <p className="card-sub">Breakdown across HVAC, Lighting, Servers, Plugs &amp; Lab</p>
                    </div>
                  </div>
                  <div className="chart-wrap medium">
                    <canvas id="monZoneStackChart" />
                  </div>
                </div>
                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Weekday vs Weekend Hourly Profile</h2>
                      <p className="card-sub">Expected baseline curve learned from smart meter history</p>
                    </div>
                  </div>
                  <div className="chart-wrap medium">
                    <canvas id="monProfileChart" />
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Detailed Meter Readings Log</h2>
                    <p className="card-sub">
                      Showing {monitoring.readings.length} of {monitoring.total_matched} matching smart-meter readings
                    </p>
                  </div>
                  <div className="table-toolbar">
                    <input
                      type="search"
                      className="input"
                      placeholder="Search ID, zone, reason..."
                      value={monSearch}
                      onChange={(e) => setMonSearch(e.target.value)}
                    />
                    <select className="select" value={monZone} onChange={(e) => setMonZone(e.target.value)}>
                      <option value="all">All Zones</option>
                      {ZONE_OPTIONS.map((z) => (
                        <option key={z} value={z}>
                          {z}
                        </option>
                      ))}
                    </select>
                    <select className="select" value={monStatus} onChange={(e) => setMonStatus(e.target.value)}>
                      <option value="all">All Status</option>
                      <option value="Normal">Normal</option>
                      <option value="Warning">Warning</option>
                      <option value="Critical">Critical</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleOpenCsvPicker}
                    >
                      Import CSV
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => wattWiseEngine.downloadCsv()}
                    >
                      Export CSV
                    </button>
                  </div>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Timestamp</th>
                        <th>Actual (kWh)</th>
                        <th>Expected</th>
                        <th>Deviation</th>
                        <th>Primary Zone</th>
                        <th>PF / Temp</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monitoring.readings.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="empty-state">
                            No readings match your filters.
                          </td>
                        </tr>
                      ) : (
                        monitoring.readings.map((r) => (
                          <tr key={r.id} className={r.status === 'Critical' ? 'row-critical' : ''}>
                            <td>
                              <strong>{r.id}</strong>
                            </td>
                            <td>{r.timestamp.replace('T', ' ').slice(0, 16)}</td>
                            <td>
                              <strong>{fmtNum(r.total_kwh, 2)}</strong>
                            </td>
                            <td>{fmtNum(r.expected_kwh, 2)}</td>
                            <td className={r.deviation_pct > 20 ? 'text-danger' : ''}>
                              {r.deviation_pct >= 0 ? '+' : ''}
                              {r.deviation_pct}%
                            </td>
                            <td>{r.primary_zone}</td>
                            <td>
                              {Number(r.power_factor).toFixed(2)} / {r.temperature_c}°C
                            </td>
                            <td>
                              <span className={`status-pill ${statusClass(r.status)}`}>{r.status}</span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {/* 3. ANOMALY DETECTION */}
          {section === 'anomaly' && anomaliesData && (
            <section className="view active" id="view-anomaly">
              <div className="card ai-engine-banner">
                <div className="ai-engine-info">
                  <div className="ai-chip">ACTIVE</div>
                  <h2>{anomaliesData.model_info.name}</h2>
                  <p>
                    Combines <strong>Isolation Forest (64 trees)</strong>,{' '}
                    <strong>Seasonal Median + MAD Modified Z-Score</strong>, and{' '}
                    <strong>IQR Upper Fence</strong> outlier scoring across 7 usage features.
                  </p>
                  <div className="ai-thresholds">
                    <span className="ai-thr-badge">
                      Warning Threshold: <strong>+{anomaliesData.model_info.thresholds.warning_pct}%</strong>
                    </span>
                    <span className="ai-thr-badge">
                      Critical Threshold: <strong>+{anomaliesData.model_info.thresholds.critical_pct}%</strong>
                    </span>
                    <span className="ai-thr-badge">
                      MAD Z-Warn: <strong>{anomaliesData.model_info.thresholds.z_warning}</strong>
                    </span>
                    <span className="ai-thr-badge">
                      MAD Z-Crit: <strong>{anomaliesData.model_info.thresholds.z_critical}</strong>
                    </span>
                  </div>
                </div>
                <div className="ai-sensitivity-box">
                  <div className="sens-head">
                    <label htmlFor="sensitivitySlider">Detection Sensitivity</label>
                    <strong>{sensitivityPct}%</strong>
                  </div>
                  <input
                    type="range"
                    id="sensitivitySlider"
                    min={30}
                    max={100}
                    step={2}
                    value={sensitivityPct}
                    onChange={(e) => setSensitivityPct(Number(e.target.value))}
                  />
                  <div className="sens-labels">
                    <span>Conservative</span>
                    <span>Balanced</span>
                    <span>High</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm full-width"
                    onClick={handleApplySensitivity}
                  >
                    Apply &amp; Re-Scan
                  </button>
                </div>
              </div>

              <div className="kpi-grid kpi-grid-4">
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Total Anomalies</span>
                    <div className="kpi-icon purple">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">{anomaliesData.summary.anomaly_count}</div>
                  <div className="kpi-foot">
                    <span className="delta neutral">{anomaliesData.summary.anomaly_rate_pct}% of readings</span>
                    <span>{anomaliesData.model_info.samples_analyzed} pts</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Critical Spikes</span>
                    <div className="kpi-icon red">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value text-danger">{anomaliesData.summary.critical_count}</div>
                  <div className="kpi-foot">
                    <span className="delta down">Immediate action</span>
                    <span>High severity</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Warning Events</span>
                    <div className="kpi-icon amber">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="10" />
                        <path d="M12 16v-4" />
                        <path d="M12 8h.01" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value text-warning">{anomaliesData.summary.warning_count}</div>
                  <div className="kpi-foot">
                    <span className="delta neutral">Monitor closely</span>
                    <span>Medium severity</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Excess Wastage</span>
                    <div className="kpi-icon blue">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">
                    {fmtNum(anomaliesData.summary.total_excess_kwh, 0)} <span className="unit">kWh</span>
                  </div>
                  <div className="kpi-foot">
                    <span className="delta down">{anomaliesData.summary.wastage_pct}% wastage</span>
                    <span>Above baseline</span>
                  </div>
                </div>
              </div>

              <div className="card chart-card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Anomaly Detection Timeline</h2>
                    <p className="card-sub">
                      Shaded normal envelope vs actual load — Critical (red) and Warning (amber) spikes highlighted
                    </p>
                  </div>
                  <div className="segmented">
                    {(
                      [
                        [48, '48h'],
                        [168, '7d'],
                        [720, '30d'],
                      ] as Array<[number, string]>
                    ).map(([hrs, lbl]) => (
                      <button
                        key={hrs}
                        type="button"
                        className={`seg-btn ${anomWindow === hrs ? 'active' : ''}`}
                        onClick={() => setAnomWindow(hrs)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="chart-wrap tall">
                  <canvas id="anomTimelineChart" />
                </div>
              </div>

              <div className="grid-main-2 even">
                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Anomaly Score Distribution</h2>
                      <p className="card-sub">Frequency of deviation scores (0–100) across all readings</p>
                    </div>
                  </div>
                  <div className="chart-wrap medium">
                    <canvas id="anomDistChart" />
                  </div>
                </div>
                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Anomalies by Building Zone</h2>
                      <p className="card-sub">Excess kWh attributed to each sub-meter</p>
                    </div>
                  </div>
                  <div className="chart-wrap medium">
                    <canvas id="anomZoneChart" />
                  </div>
                </div>
              </div>

              {/* Custom Consumption Analyzer (ported from /api/analyze & /api/demo/scenario) */}
              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Custom Usage Comparison</h2>
                    <p className="card-sub">
                      Compare any reading against an expected baseline (for example, 180 vs 100 kWh/day)
                    </p>
                  </div>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleRunDemoScenario(false)}
                    >
                      Load 100 vs 180 Example
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleRunDemoScenario(true)}
                    >
                      Add Example to Stream
                    </button>
                  </div>
                </div>
                <div className="analyzer-grid">
                  <form className="form-grid" onSubmit={handleRunCustomAnalyze}>
                    <div className="field">
                      <label htmlFor="anlCurrent">Actual Consumption (kWh)</label>
                      <input
                        id="anlCurrent"
                        type="number"
                        step="0.1"
                        min="0"
                        className="input"
                        value={anlCurrent}
                        onChange={(e) => setAnlCurrent(e.target.value)}
                        required
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="anlNormal">Normal Baseline (kWh)</label>
                      <input
                        id="anlNormal"
                        type="number"
                        step="0.1"
                        min="0.1"
                        className="input"
                        value={anlNormal}
                        onChange={(e) => setAnlNormal(e.target.value)}
                        required
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="anlPeriod">Period</label>
                      <select
                        id="anlPeriod"
                        className="select"
                        value={anlPeriod}
                        onChange={(e) => setAnlPeriod(e.target.value)}
                      >
                        <option value="hour">Hour</option>
                        <option value="day">Day</option>
                        <option value="week">Week</option>
                        <option value="month">Month</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="anlZone">Building Zone</label>
                      <select
                        id="anlZone"
                        className="select"
                        value={anlZone}
                        onChange={(e) => setAnlZone(e.target.value)}
                      >
                        {ZONE_OPTIONS.map((z) => (
                          <option key={z} value={z}>
                            {z}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field full">
                      <label htmlFor="anlReason">Context / Reason (optional)</label>
                      <input
                        id="anlReason"
                        type="text"
                        className="input"
                        value={anlReason}
                        onChange={(e) => setAnlReason(e.target.value)}
                      />
                    </div>
                    <div className="field full form-actions">
                      <button type="submit" className="btn btn-primary btn-sm">
                        Analyze Consumption
                      </button>
                    </div>
                  </form>

                  <div className={`analyzer-result-box ${anlResult ? statusClass(anlResult.status) : ''}`}>
                    {!anlResult ? (
                      <div className="empty-state">
                        Enter values on the left or click <strong>Load 100 vs 180 Example</strong> to see deviation
                        score, cost impact, and suggested actions.
                      </div>
                    ) : (
                      <>
                        <div className="alert-mini-top">
                          <strong>
                            {anlResult.actual_kwh} vs {anlResult.normal_kwh} kWh/{anlResult.period} (
                            {anlResult.deviation_pct >= 0 ? '+' : ''}
                            {anlResult.deviation_pct}%)
                          </strong>
                          <span className={`status-pill ${statusClass(anlResult.status)}`}>
                            {anlResult.status}
                          </span>
                        </div>
                        <p className="diag-reason">{anlResult.possible_reason}</p>
                        <div className="diag-metrics">
                          <div>
                            <small>Score</small>
                            <strong>{anlResult.ai_score}/100</strong>
                          </div>
                          <div>
                            <small>Z-Score</small>
                            <strong>{anlResult.z_score}</strong>
                          </div>
                          <div>
                            <small>Excess Cost</small>
                            <strong>
                              {fmtCost(anlResult.cost_analysis.excess_cost, anlResult.cost_analysis.currency_symbol)}
                            </strong>
                          </div>
                          <div>
                            <small>CO₂ Impact</small>
                            <strong>{anlResult.cost_analysis.excess_co2_kg} kg</strong>
                          </div>
                        </div>
                        <ul className="analyzer-recs">
                          {anlResult.recommendations.map((rec) => (
                            <li key={rec.id}>
                              <strong>{rec.title}:</strong> {rec.action}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Detected Anomalies &amp; Root-Cause Diagnostics</h2>
                    <p className="card-sub">
                      Breakdown of Z-score, isolation score, and likely cause
                    </p>
                  </div>
                  <div className="table-toolbar">
                    <select
                      className="select"
                      value={anomStatus}
                      onChange={(e) => setAnomStatus(e.target.value)}
                    >
                      <option value="all">All Severities</option>
                      <option value="Critical">Critical Only</option>
                      <option value="Warning">Warning Only</option>
                    </select>
                    <select
                      className="select"
                      value={anomZone}
                      onChange={(e) => setAnomZone(e.target.value)}
                    >
                      <option value="all">All Zones</option>
                      {ZONE_OPTIONS.map((z) => (
                        <option key={z} value={z}>
                          {z}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="diagnostics-grid">
                  {anomaliesData.anomalies.length === 0 ? (
                    <div className="empty-state">No anomalies match the selected filter.</div>
                  ) : (
                    anomaliesData.anomalies.slice(0, 18).map((a) => (
                      <div key={a.id} className={`diag-card ${statusClass(a.status)}`}>
                        <div className="diag-head">
                          <div>
                            <h4>
                              {a.primary_zone} — {a.id}
                            </h4>
                            <div className="diag-time">
                              {a.timestamp.replace('T', ' ').slice(0, 16)} • Temp {a.temperature_c}°C
                            </div>
                          </div>
                          <span className={`status-pill ${statusClass(a.status)}`}>{a.status}</span>
                        </div>
                        <p className="diag-reason">{a.reason}</p>
                        <div className="diag-metrics">
                          <div>
                            <small>Actual</small>
                            <strong>{fmtNum(a.total_kwh, 1)} kWh</strong>
                          </div>
                          <div>
                            <small>Expected</small>
                            <strong>{fmtNum(a.expected_kwh, 1)} kWh</strong>
                          </div>
                          <div>
                            <small>Score</small>
                            <strong>{a.ai_score}/100</strong>
                          </div>
                          <div>
                            <small>Z / Iso</small>
                            <strong>
                              {a.z_score} / {a.isolation_score}
                            </strong>
                          </div>
                        </div>
                        <div className="alert-mini-meta">
                          <span>
                            Excess Cost: <strong>{fmtCost(a.excess_cost, sym)}</strong>
                          </span>
                          <span>
                            Confidence: <strong>{a.confidence_pct}%</strong>
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </section>
          )}

          {/* 4. ALERTS */}
          {section === 'alerts' && alertsData && (
            <section className="view active" id="view-alerts">
              <div className="kpi-grid kpi-grid-4">
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Active Alerts</span>
                    <div className="kpi-icon purple">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value">{alertsData.counts.active}</div>
                  <div className="kpi-foot">
                    <span className="delta down">{alertsData.counts.active_critical} critical active</span>
                    <span>Needs review</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Critical Total</span>
                    <div className="kpi-icon red">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value text-danger">{alertsData.counts.critical}</div>
                  <div className="kpi-foot">
                    <span className="delta down">Priority 1</span>
                    <span>Highlighted below</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Warning Total</span>
                    <div className="kpi-icon amber">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value text-warning">{alertsData.counts.warning}</div>
                  <div className="kpi-foot">
                    <span className="delta neutral">Priority 2</span>
                    <span>Monitor trend</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-head">
                    <span className="kpi-label">Resolved</span>
                    <div className="kpi-icon green">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                        <polyline points="22 4 12 14.01 9 11.01" />
                      </svg>
                    </div>
                  </div>
                  <div className="kpi-value text-success">{alertsData.counts.resolved}</div>
                  <div className="kpi-foot">
                    <span className="delta up">{alertsData.counts.acknowledged} acknowledged</span>
                    <span>Audit logged</span>
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Smart Alerts &amp; Incident Queue</h2>
                    <p className="card-sub">
                      High-severity spikes are prioritized for facility review
                    </p>
                  </div>
                  <div className="table-toolbar">
                    <div className="segmented">
                      {(['all', 'Active', 'Critical', 'Warning', 'Resolved'] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          className={`seg-btn ${alertFilter === f ? 'active' : ''}`}
                          onClick={() => setAlertFilter(f)}
                        >
                          {f === 'all' ? 'All' : f}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={handleBulkAck}>
                      Acknowledge All Active
                    </button>
                  </div>
                </div>
                <div className="alerts-list">
                  {filteredAlerts.length === 0 ? (
                    <div className="empty-state">No alerts in the &ldquo;{alertFilter}&rdquo; view.</div>
                  ) : (
                    filteredAlerts.map((a) => (
                      <div
                        key={a.id}
                        className={`alert-card ${statusClass(a.severity)} ${a.state === 'Resolved' ? 'resolved' : ''}`}
                      >
                        <div className="alert-card-body">
                          <div className="alert-card-title">
                            <span className={`status-pill ${statusClass(a.severity)}`}>{a.severity}</span>
                            <span className="status-pill info">{a.state}</span>
                            <strong>
                              {a.zone} — +{fmtNum(a.excess_kwh, 1)} kWh Unusual Consumption
                            </strong>
                          </div>
                          <p className="alert-card-reason">{a.reason}</p>
                          <div className="alert-card-meta">
                            <span>
                              Date: <strong>{a.date_label}</strong>
                            </span>
                            <span>
                              Time: <strong>{a.time_label}</strong>
                            </span>
                            <span>
                              Actual: <strong>{fmtNum(a.actual_kwh, 1)} kWh</strong> (exp{' '}
                              {fmtNum(a.expected_kwh, 1)})
                            </span>
                            <span>
                              Cost Impact: <strong>{fmtCost(a.excess_cost, sym)}</strong>
                            </span>
                            <span>
                              Confidence: <strong>{a.confidence_pct}%</strong>
                            </span>
                          </div>
                        </div>
                        <div className="alert-card-actions">
                          {a.state === 'Active' && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleAlertAction(a.id, 'Acknowledged')}
                            >
                              Acknowledge
                            </button>
                          )}
                          {a.state !== 'Resolved' ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => handleAlertAction(a.id, 'Resolved')}
                            >
                              Resolve
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleAlertAction(a.id, 'Active')}
                            >
                              Reopen
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </section>
          )}

          {/* 5. AI RECOMMENDATIONS */}
          {section === 'recommendations' && recsData && (
            <section className="view active" id="view-recommendations">
              <div className="savings-hero">
                <div>
                  <div className="ai-chip light">SAVINGS PLAN</div>
                  <h2>
                    Estimated Monthly Savings Potential: {fmtCost(recsData.totals.potential_cost, sym)}/mo
                  </h2>
                  <p>
                    Based on <strong>{recsData.anomaly_count}</strong> detected anomalies and 30-day sub-meter
                    analytics. Toggle actions below as implemented to track realized savings.
                  </p>
                </div>
                <div className="savings-hero-stats">
                  <div>
                    <small>Energy Potential</small>
                    <strong>{fmtNum(recsData.totals.potential_kwh, 0)} kWh</strong>
                  </div>
                  <div>
                    <small>CO₂ Offset</small>
                    <strong>{fmtNum(recsData.totals.potential_co2_kg, 0)} kg</strong>
                  </div>
                  <div>
                    <small>Realized Savings</small>
                    <strong>{fmtCost(recsData.totals.implemented_cost, sym)}/mo</strong>
                  </div>
                  <div>
                    <small>Implemented</small>
                    <strong>
                      {recsData.totals.implemented_count} / {recsData.totals.count}
                    </strong>
                  </div>
                </div>
              </div>

              <div className="filter-bar">
                <div className="chip-group">
                  {REC_CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`chip ${recCategory === cat ? 'active' : ''}`}
                      onClick={() => setRecCategory(cat)}
                    >
                      {cat === 'All' ? 'All Categories' : cat}
                    </button>
                  ))}
                </div>
              </div>

              <div className="recs-grid">
                {filteredRecs.length === 0 ? (
                  <div className="empty-state">No recommendations in this category.</div>
                ) : (
                  filteredRecs.map((r) => (
                    <article key={r.id} className={`rec-card ${r.implemented ? 'implemented' : ''}`}>
                      <div className="rec-card-head">
                        <div className="rec-badges">
                          <span
                            className={`status-pill ${
                              r.priority === 'High' ? 'critical' : r.priority === 'Medium' ? 'warning' : 'info'
                            }`}
                          >
                            {r.priority} Priority
                          </span>
                          <span className="status-pill purple">{r.category}</span>
                        </div>
                        {r.implemented && <span className="status-pill normal">Implemented</span>}
                      </div>
                      <h3>{r.title}</h3>
                      <p>{r.summary}</p>
                      <div className="rec-impact-strip">
                        <div>
                          <small>Energy Save</small>
                          <strong>{fmtNum(r.est_monthly_kwh_saving, 0)} kWh</strong>
                        </div>
                        <div>
                          <small>Cost Save</small>
                          <strong>{fmtCost(r.est_monthly_cost_saving, sym)}/mo</strong>
                        </div>
                        <div>
                          <small>CO₂ Offset</small>
                          <strong>{fmtNum(r.est_monthly_co2_kg, 0)} kg</strong>
                        </div>
                      </div>
                      <ul className="rec-actions-list">
                        {r.actions.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ul>
                      <div className="rec-card-footer">
                        <span className="rec-payback">
                          Effort: <strong>{r.effort}</strong> • Payback: {r.payback_label}
                        </span>
                        <button
                          type="button"
                          className={`btn ${r.implemented ? 'btn-secondary' : 'btn-primary'} btn-sm`}
                          onClick={() => handleRecToggle(r.id, !r.implemented)}
                        >
                          {r.implemented ? 'Mark Pending' : 'Mark Implemented'}
                        </button>
                      </div>
                    </article>
                  ))
                )}
              </div>
            </section>
          )}

          {/* 6. REPORTS */}
          {section === 'reports' && reportsData && (
            <section className="view active" id="view-reports">
              <div className="card report-toolbar-card no-print">
                <div>
                  <h2 className="card-title">Executive Energy Analytics &amp; Audit Reports</h2>
                  <p className="card-sub">
                    Generated {reportsData.generated_at} • {reportsData.facility.name} (
                    {fmtNum(reportsData.facility.floor_area_sqft)} sq. ft.)
                  </p>
                </div>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => wattWiseEngine.downloadCsv()}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span>Download CSV</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => wattWiseEngine.downloadJson()}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <polyline points="14 2 14 8 20 8" />
                    </svg>
                    <span>Export JSON</span>
                  </button>
                  <button type="button" className="btn btn-primary" onClick={() => window.print()}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                      <polyline points="6 9 6 2 18 2 18 9" />
                      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                      <rect x="6" y="14" width="12" height="8" />
                    </svg>
                    <span>Print / Save PDF</span>
                  </button>
                </div>
              </div>

              <div className="kpi-grid kpi-grid-6">
                <div className="kpi-card">
                  <span className="kpi-label">Total Energy</span>
                  <div className="kpi-value">
                    {fmtNum(reportsData.kpis.total_kwh, 0)} <span className="unit">kWh</span>
                  </div>
                  <div className="kpi-foot">
                    <span>{reportsData.facility.energy_intensity_kwh_sqft} kWh/sq.ft</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <span className="kpi-label">Avg Daily Usage</span>
                  <div className="kpi-value">
                    {fmtNum(reportsData.kpis.avg_daily_kwh, 0)} <span className="unit">kWh</span>
                  </div>
                  <div className="kpi-foot">
                    <span>{reportsData.kpis.unique_days}-day window</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <span className="kpi-label">Estimated Cost</span>
                  <div className="kpi-value">{fmtCost(reportsData.kpis.est_cost, sym)}</div>
                  <div className="kpi-foot">
                    <span>{fmtNum(reportsData.kpis.est_co2_kg, 0)} kg CO₂</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <span className="kpi-label">Wastage %</span>
                  <div className="kpi-value text-warning">{fmtNum(reportsData.kpis.wastage_pct, 1)}%</div>
                  <div className="kpi-foot">
                    <span>{fmtCost(reportsData.kpis.excess_cost, sym)} wasted</span>
                  </div>
                </div>
                <div className="kpi-card">
                  <span className="kpi-label">Anomalies</span>
                  <div className="kpi-value text-danger">{reportsData.kpis.anomaly_count}</div>
                  <div className="kpi-foot">
                    <span>
                      {reportsData.kpis.critical_count} crit • {reportsData.kpis.warning_count} warn
                    </span>
                  </div>
                </div>
                <div className="kpi-card highlight-card">
                  <span className="kpi-label">Est. Savings</span>
                  <div className="kpi-value">{fmtCost(reportsData.kpis.est_savings_cost, sym)}</div>
                  <div className="kpi-foot">
                    <span className="delta-light">{fmtNum(reportsData.kpis.est_savings_kwh, 0)} kWh</span>
                  </div>
                </div>
              </div>

              <div className="grid-main-2 even">
                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">30-Day Daily Consumption &amp; Wastage</h2>
                      <p className="card-sub">Daily kWh usage with excess anomaly bars overlaid</p>
                    </div>
                  </div>
                  <div className="chart-wrap medium">
                    <canvas id="repMonthlyChart" />
                  </div>
                </div>
                <div className="card chart-card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Cost Breakdown by Zone</h2>
                      <p className="card-sub">30-day estimated electricity spend per sub-meter</p>
                    </div>
                  </div>
                  <div className="chart-wrap medium">
                    <canvas id="repZoneCostChart" />
                  </div>
                </div>
              </div>

              <div className="grid-main-2 even">
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Top 5 Highest-Wastage Days</h2>
                      <p className="card-sub">Days requiring operational review</p>
                    </div>
                  </div>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Actual</th>
                          <th>Expected</th>
                          <th>Excess</th>
                          <th>Est. Cost</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportsData.worst_days.map((d) => (
                          <tr key={d.date}>
                            <td>
                              <strong>{d.date}</strong>
                            </td>
                            <td>{fmtNum(d.actual_kwh, 0)} kWh</td>
                            <td>{fmtNum(d.expected_kwh, 0)} kWh</td>
                            <td className="text-danger">
                              <strong>+{fmtNum(d.excess_kwh, 0)} kWh</strong>
                            </td>
                            <td>{fmtCost(d.cost, sym)}</td>
                            <td>
                              <span className={`status-pill ${statusClass(d.status as AnomalyStatus)}`}>
                                {d.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Critical Incident Summary</h2>
                      <p className="card-sub">Recent high-severity anomalies logged</p>
                    </div>
                  </div>
                  <div className="alert-mini-list">
                    {reportsData.recent_critical_alerts.length === 0 ? (
                      <div className="empty-state">No critical incidents logged.</div>
                    ) : (
                      reportsData.recent_critical_alerts.map((a) => (
                        <div key={a.id} className="alert-mini-item critical">
                          <div className="alert-mini-body">
                            <div className="alert-mini-top">
                              <strong>
                                {a.zone} (+{fmtNum(a.excess_kwh, 1)} kWh)
                              </strong>
                              <span className="status-pill critical">
                                {a.date_label} {a.time_label}
                              </span>
                            </div>
                            <p className="alert-mini-desc">{a.reason}</p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 6b. WHY WATTWISE? */}
          {section === 'why' && (
            <WhyWattWiseView
              overview={overview}
              onNavigate={navigate}
              onSimulateEvent={() => triggerTick('random')}
            />
          )}

          {/* 7. SETTINGS */}
          {section === 'settings' && (
            <section className="view active" id="view-settings">
              <div className="grid-main-2 even">
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Facility &amp; Tariff Profile</h2>
                      <p className="card-sub">
                        Updates electricity cost and emission calculations across all views
                      </p>
                    </div>
                  </div>
                  <form className="form-grid" onSubmit={handleSaveFacilitySettings}>
                    <div className="field full">
                      <label htmlFor="setFacilityName">Facility Name</label>
                      <input
                        type="text"
                        id="setFacilityName"
                        className="input"
                        value={setFacilityName}
                        onChange={(e) => setSetFacilityName(e.target.value)}
                        required
                      />
                    </div>
                    <div className="field full">
                      <label htmlFor="setFacilityType">Building Type</label>
                      <input
                        type="text"
                        id="setFacilityType"
                        className="input"
                        value={setFacilityType}
                        onChange={(e) => setSetFacilityType(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="setFloorArea">Floor Area (sq. ft.)</label>
                      <input
                        type="number"
                        id="setFloorArea"
                        className="input"
                        min={500}
                        value={setFloorArea}
                        onChange={(e) => setSetFloorArea(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="setBudgetKwh">Monthly Budget (kWh)</label>
                      <input
                        type="number"
                        id="setBudgetKwh"
                        className="input"
                        min={100}
                        value={setBudgetKwh}
                        onChange={(e) => setSetBudgetKwh(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="setCurrency">Currency</label>
                      <select
                        id="setCurrency"
                        className="select"
                        value={setCurrency}
                        onChange={(e) => {
                          const c = e.target.value as CurrencyCode;
                          setSetCurrency(c);
                          setSetTariff(String(DEFAULT_TARIFFS[c] ?? 8.5));
                        }}
                      >
                        <option value="INR">INR (₹)</option>
                        <option value="USD">USD ($)</option>
                        <option value="EUR">EUR (€)</option>
                        <option value="GBP">GBP (£)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="setTariff">Electricity Tariff (/kWh)</label>
                      <input
                        type="number"
                        id="setTariff"
                        className="input"
                        step="0.01"
                        min={0.01}
                        value={setTariff}
                        onChange={(e) => setSetTariff(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="setCo2">Grid Emission Factor (kg CO₂/kWh)</label>
                      <input
                        type="number"
                        id="setCo2"
                        className="input"
                        step="0.01"
                        min={0.05}
                        value={setCo2}
                        onChange={(e) => setSetCo2(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="setWarnPct">Warning Deviation (%)</label>
                      <input
                        type="number"
                        id="setWarnPct"
                        className="input"
                        step="1"
                        min={8}
                        max={60}
                        value={setWarnPct}
                        onChange={(e) => setSetWarnPct(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="setCritPct">Critical Deviation (%)</label>
                      <input
                        type="number"
                        id="setCritPct"
                        className="input"
                        step="1"
                        min={15}
                        max={100}
                        value={setCritPct}
                        onChange={(e) => setSetCritPct(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="setEmail">Alert Email Recipient</label>
                      <input
                        type="email"
                        id="setEmail"
                        className="input"
                        value={setEmail}
                        onChange={(e) => setSetEmail(e.target.value)}
                      />
                    </div>
                    <div className="field full form-actions">
                      <button type="submit" className="btn btn-primary">
                        Save Configuration
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-outline"
                        onClick={() => setResetModalOpen(true)}
                      >
                        Reset Sample Data
                      </button>
                    </div>
                  </form>
                </div>

                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Smart Meter Connection</h2>
                      <p className="card-sub">
                        Connect live utility meters or use built-in sample data
                      </p>
                    </div>
                  </div>
                  <form className="form-grid" onSubmit={handleSaveMeterSettings}>
                    <div className="field full">
                      <label htmlFor="setMeterMode">Data Source</label>
                      <select
                        id="setMeterMode"
                        className="select"
                        value={setMeterMode}
                        onChange={(e) => setSetMeterMode(e.target.value as MeterMode)}
                      >
                        <option value="simulated">Built-in Sample Meter</option>
                        <option value="rest">HTTP / REST Gateway</option>
                        <option value="mqtt">MQTT over WebSockets</option>
                      </select>
                    </div>
                    <div className="field full">
                      <label htmlFor="setDeviceId">Primary Meter Device ID</label>
                      <input
                        type="text"
                        id="setDeviceId"
                        className="input"
                        value={setDeviceId}
                        onChange={(e) => setSetDeviceId(e.target.value)}
                      />
                    </div>
                    {setMeterMode === 'rest' && (
                      <div className="field full">
                        <label htmlFor="setEndpointUrl">REST API Endpoint URL</label>
                        <input
                          type="url"
                          id="setEndpointUrl"
                          className="input"
                          placeholder="https://meters.example.com/api/v1/readings"
                          value={setEndpointUrl}
                          onChange={(e) => setSetEndpointUrl(e.target.value)}
                        />
                      </div>
                    )}
                    {setMeterMode === 'mqtt' && (
                      <div className="field full">
                        <label htmlFor="setMqttBroker">MQTT Broker URI</label>
                        <input
                          type="text"
                          id="setMqttBroker"
                          className="input"
                          placeholder="wss://broker.example.com:8884/mqtt"
                          value={setMqttBroker}
                          onChange={(e) => setSetMqttBroker(e.target.value)}
                        />
                        <label htmlFor="setMqttTopic" className="field-label-spaced">
                          MQTT Topic
                        </label>
                        <input
                          type="text"
                          id="setMqttTopic"
                          className="input"
                          placeholder="wattwise/building-a/power"
                          value={setMqttTopic}
                          onChange={(e) => setSetMqttTopic(e.target.value)}
                        />
                      </div>
                    )}
                    <div className="field full form-actions">
                      <button type="submit" className="btn btn-primary">
                        Save Meter Settings
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={handleTestMeter}>
                        Test Connection
                      </button>
                    </div>
                  </form>
                  <div className="meter-test-result">
                    <strong>Current Adapter Status:</strong>
                    <p>
                      [{meterHealth.status.toUpperCase()}] {meterHealth.protocol} — {meterHealth.message}
                    </p>
                  </div>
                  <div className="arch-diagram">
                    <div className="arch-node">Smart Meters</div>
                    <div className="arch-arrow">&rarr;</div>
                    <div className="arch-node accent">Meter Adapter</div>
                    <div className="arch-arrow">&rarr;</div>
                    <div className="arch-node">Detection Engine</div>
                    <div className="arch-arrow">&rarr;</div>
                    <div className="arch-node">Dashboard &amp; Alerts</div>
                  </div>
                </div>
              </div>

              <div className="card csv-import-card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Import CSV Meter Data</h2>
                    <p className="card-sub">
                      Upload a CSV spreadsheet to replace the active dataset and run anomaly detection immediately.
                      Minimum columns: <code>Timestamp</code> (or <code>Date</code>) and <code>Total kWh</code>.
                      Optional: <code>HVAC kWh</code>, <code>Lighting kWh</code>, <code>Servers kWh</code>,{' '}
                      <code>Plugs kWh</code>, <code>Lab kWh</code>, <code>Temp C</code>, <code>Occupancy %</code>.
                    </p>
                  </div>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        wattWiseEngine.downloadSampleCsv();
                        pushToast('Template Downloaded', 'Edit wattwise-sample-template.csv and upload it back.', 'info');
                      }}
                    >
                      Download Sample CSV
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleOpenCsvPicker}
                    >
                      Upload CSV File
                    </button>
                  </div>
                </div>
                {csvImportNote ? (
                  <div className="csv-import-note success">{csvImportNote}</div>
                ) : (
                  <div className="csv-import-note">
                    Tip: Download the sample CSV, open it in Excel or Google Sheets, change any value to create a spike,
                    and upload it here to see charts, alerts, and savings update live.
                  </div>
                )}
              </div>
            </section>
          )}
        </main>
      </div>

      {/* Shared hidden file picker for CSV imports */}
      <input
        ref={csvInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={handleCsvFileChange}
        aria-label="Upload CSV meter data file"
      />

      {/* In-app Reset Confirmation Modal (replaces blocking window.confirm) */}
      {resetModalOpen && (
        <div className="modal-backdrop" onClick={() => setResetModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h3>Reset Sample Data?</h3>
            <p>
              This clears saved alert statuses and action progress, and restores a fresh 30-day set of meter
              readings.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setResetModalOpen(false)}
              >
                Cancel
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleConfirmReset}>
                Reset Dataset
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toasts */}
      <div className="toast-container" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            <strong>{t.title}</strong>
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
