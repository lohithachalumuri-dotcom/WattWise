import { useMemo, useState } from 'react';
import type { AlertItem, OverviewResponse, RecommendationItem } from '../wattwise/types';

type TargetSection =
  | 'dashboard'
  | 'monitoring'
  | 'anomaly'
  | 'alerts'
  | 'recommendations'
  | 'reports'
  | 'settings';

type CompareMode = 'side-by-side' | 'existing' | 'wattwise';

interface WhyWattWiseViewProps {
  overview: OverviewResponse;
  onNavigate: (section: TargetSection) => void;
  onSimulateEvent: () => void;
}

interface ComparisonPoint {
  id: string;
  limitation: string;
  limitationDetail: string;
  solution: string;
  solutionDetail: string;
  target: TargetSection;
  targetLabel: string;
}

const COMPARISON_POINTS: ComparisonPoint[] = [
  {
    id: 'patterns',
    limitation: 'Primarily displays energy consumption.',
    limitationDetail: 'Raw meter totals show how much power was used, without hour-of-day or weekday/weekend context.',
    solution: 'Automatically analyses consumption patterns.',
    solutionDetail: 'Builds hourly weekday and weekend baselines across 5 building zones to reflect normal operation.',
    target: 'monitoring',
    targetLabel: 'Open Monitoring',
  },
  {
    id: 'detect',
    limitation: 'Facility managers may need to manually inspect unusual usage.',
    limitationDetail: 'Staff have to review spreadsheets or charts regularly to spot values that look out of place.',
    solution: 'Detects unusual energy consumption.',
    solutionDetail: 'Scores every reading using Isolation Forest, MAD Z-score, and IQR checks to flag spikes automatically.',
    target: 'anomaly',
    targetLabel: 'Open Anomaly Detection',
  },
  {
    id: 'alerts',
    limitation: 'Sudden increases might not be investigated immediately.',
    limitationDetail: 'Unexpected loads can continue running for days or weeks before anyone notices them on a bill.',
    solution: 'Generates alerts for facility managers.',
    solutionDetail: 'Prioritizes Critical and Warning incidents in a review queue where staff can acknowledge and resolve them.',
    target: 'alerts',
    targetLabel: 'Open Alerts',
  },
  {
    id: 'reasons',
    limitation: 'Limited explanation of why consumption increased.',
    limitationDetail: 'A high total kWh figure rarely shows which zone spiked or what equipment behavior likely caused it.',
    solution: 'Highlights possible reasons for abnormal usage.',
    solutionDetail: 'Pinpoints the driving sub-meter zone and explains the likely cause alongside deviation and confidence metrics.',
    target: 'anomaly',
    targetLabel: 'Inspect Diagnostics',
  },
  {
    id: 'actions',
    limitation: 'May not provide actionable corrective recommendations.',
    limitationDetail: 'Managers are left deciding what to change and estimating whether a fix will meaningfully cut waste.',
    solution: 'Provides corrective energy-saving recommendations.',
    solutionDetail: 'Pairs flagged patterns with prioritized, step-by-step operational fixes for HVAC, lighting, IT, and lab loads.',
    target: 'recommendations',
    targetLabel: 'Open Recommendations',
  },
  {
    id: 'savings',
    limitation: 'Hard to quantify the cost of wasted energy.',
    limitationDetail: 'Without excess kWh tied to tariff rates, it is difficult to rank audits or justify corrective work.',
    solution: 'Displays potential energy and cost savings.',
    solutionDetail: 'Estimates monthly kWh, electricity cost, and CO₂ savings based on your configured tariff and tracks realized progress.',
    target: 'reports',
    targetLabel: 'Open Reports',
  },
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

function matchRecommendation(
  zone: string,
  recs: RecommendationItem[],
): RecommendationItem | undefined {
  const z = zone.toLowerCase();
  if (z.includes('hvac')) return recs.find((r) => r.category.toLowerCase().includes('hvac')) ?? recs[0];
  if (z.includes('light')) return recs.find((r) => r.category.toLowerCase().includes('light')) ?? recs[0];
  if (z.includes('server') || z.includes('it')) {
    return recs.find((r) => r.category.toLowerCase().includes('server')) ?? recs[0];
  }
  return recs.find((r) => r.category.toLowerCase().includes('equipment')) ?? recs[0];
}

export function WhyWattWiseView({ overview, onNavigate, onSimulateEvent }: WhyWattWiseViewProps) {
  const [compareMode, setCompareMode] = useState<CompareMode>('side-by-side');
  const [previewLens, setPreviewLens] = useState<'existing' | 'wattwise'>('wattwise');
  const [selectedEventIdx, setSelectedEventIdx] = useState(0);
  const [expandedId, setExpandedId] = useState<string>(COMPARISON_POINTS[0].id);

  const k = overview.kpis;
  const sym = k.currency_symbol;
  const events: AlertItem[] = overview.recent_alerts.slice(0, 4);

  const activeEvent: AlertItem | null = useMemo(() => {
    if (!events.length) return null;
    const safeIdx = selectedEventIdx < events.length ? selectedEventIdx : 0;
    return events[safeIdx];
  }, [events, selectedEventIdx]);

  const sampleActual = activeEvent?.actual_kwh ?? k.current_kwh;
  const sampleExpected = activeEvent?.expected_kwh ?? k.current_expected_kwh;
  const sampleExcess = activeEvent?.excess_kwh ?? Math.max(0, sampleActual - sampleExpected);
  const samplePct = activeEvent?.excess_pct ?? k.current_deviation_pct;
  const sampleCost = activeEvent?.excess_cost ?? sampleExcess * k.tariff_per_kwh;
  const sampleZone = activeEvent?.zone ?? 'HVAC & Cooling';
  const sampleReason =
    activeEvent?.reason ??
    'Usage is within expected baseline range. Trigger a simulated event to see an abnormal spike compared live.';
  const sampleTime = activeEvent
    ? `${activeEvent.date_label} • ${activeEvent.time_label}`
    : k.current_timestamp.replace('T', ' ').slice(0, 16) || 'Latest reading';

  const matchedRec = useMemo(
    () => matchRecommendation(sampleZone, overview.top_recommendations),
    [overview.top_recommendations, sampleZone],
  );

  return (
    <section className="view active" id="view-why">
      {/* Live Same-Reading Interactive Comparison */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Same Meter Reading, Two Perspectives</h2>
            <p className="card-sub">
              Switch views below to see how an existing dashboard reports this event compared with WattWise
            </p>
          </div>
          <div className="segmented" role="tablist" aria-label="Comparison preview lens">
            <button
              type="button"
              role="tab"
              aria-selected={previewLens === 'existing'}
              className={`seg-btn ${previewLens === 'existing' ? 'active' : ''}`}
              onClick={() => setPreviewLens('existing')}
            >
              Existing Approach
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={previewLens === 'wattwise'}
              className={`seg-btn ${previewLens === 'wattwise' ? 'active' : ''}`}
              onClick={() => setPreviewLens('wattwise')}
            >
              With WattWise
            </button>
          </div>
        </div>

        {events.length > 1 && (
          <div className="why-event-bar">
            <span className="why-event-label">Sample incident:</span>
            <div className="chip-group">
              {events.map((ev, idx) => (
                <button
                  key={ev.id}
                  type="button"
                  className={`chip ${idx === (selectedEventIdx < events.length ? selectedEventIdx : 0) ? 'active' : ''}`}
                  onClick={() => setSelectedEventIdx(idx)}
                >
                  {ev.zone} ({ev.date_label}, {ev.time_label})
                </button>
              ))}
            </div>
          </div>
        )}

        {previewLens === 'existing' ? (
          <div className="why-preview why-preview-existing">
            <div className="why-preview-top">
              <div>
                <span className="status-pill info">Basic Meter Log</span>
                <p className="why-preview-time">{sampleTime}</p>
              </div>
              <div className="why-big-metric">
                <small>Total Electricity Consumption</small>
                <strong>
                  {fmtNum(sampleActual, 1)} <span>kWh</span>
                </strong>
              </div>
            </div>
            <div className="why-blindspot-grid">
              <div>
                <small>Pattern Baseline</small>
                <strong>Not shown</strong>
              </div>
              <div>
                <small>Anomaly Alert</small>
                <strong>No alert generated</strong>
              </div>
              <div>
                <small>Likely Cause</small>
                <strong>Manual inspection required</strong>
              </div>
              <div>
                <small>Recommended Action</small>
                <strong>None provided</strong>
              </div>
            </div>
            <p className="why-preview-note">
              A manager looking only at raw consumption sees <strong>{fmtNum(sampleActual, 1)} kWh</strong> and has to
              check past logs manually to tell whether this is normal, find which zone changed, or notice it before the
              monthly bill arrives.
            </p>
          </div>
        ) : (
          <div className="why-preview why-preview-wattwise">
            <div className="why-preview-top">
              <div>
                <div className="why-pill-row">
                  <span className={`status-pill ${activeEvent ? activeEvent.severity.toLowerCase() : 'normal'}`}>
                    {activeEvent ? `${activeEvent.severity} Alert` : 'Normal'}
                  </span>
                  <span className="status-pill info">{sampleZone}</span>
                </div>
                <p className="why-preview-time">{sampleTime}</p>
              </div>
              <div className="why-big-metric">
                <small>Actual vs Expected Baseline</small>
                <strong>
                  {fmtNum(sampleActual, 1)} <span>kWh</span>
                </strong>
                <div className="why-baseline-sub">
                  Expected {fmtNum(sampleExpected, 1)} kWh •{' '}
                  <span className={samplePct > 0 ? 'text-danger' : ''}>
                    {samplePct >= 0 ? '+' : ''}
                    {fmtNum(samplePct, 1)}% ({sampleExcess >= 0 ? '+' : ''}
                    {fmtNum(sampleExcess, 1)} kWh)
                  </span>
                </div>
              </div>
            </div>

            <div className="why-wattwise-grid">
              <div className="why-detail-box">
                <small>Possible Reason Highlighted</small>
                <p>{sampleReason}</p>
              </div>
              <div className="why-detail-box">
                <small>Corrective Recommendation</small>
                <p>
                  <strong>{matchedRec?.title ?? 'Review off-hours load schedules'}:</strong>{' '}
                  {matchedRec?.actions[0] ?? 'Inspect equipment running outside scheduled hours.'}
                </p>
              </div>
            </div>

            <div className="why-savings-strip">
              <div>
                <small>Incident Excess Cost</small>
                <strong>{fmtCost(sampleCost, sym)}</strong>
              </div>
              <div>
                <small>Active Alerts in Queue</small>
                <strong>{overview.active_alert_count}</strong>
              </div>
              <div>
                <small>Monthly Energy Savings Potential</small>
                <strong>{fmtNum(k.est_savings_kwh, 0)} kWh</strong>
              </div>
              <div>
                <small>Monthly Cost Savings Potential</small>
                <strong>{fmtCost(k.est_savings_cost, sym)}/mo</strong>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Interactive Feature Comparison Matrix */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Existing Limitations vs. WattWise Advantages</h2>
            <p className="card-sub">
              Click any row to see details and jump directly to the live feature in this prototype
            </p>
          </div>
          <div className="segmented" role="tablist" aria-label="Comparison layout">
            <button
              type="button"
              role="tab"
              aria-selected={compareMode === 'side-by-side'}
              className={`seg-btn ${compareMode === 'side-by-side' ? 'active' : ''}`}
              onClick={() => setCompareMode('side-by-side')}
            >
              Side by Side
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={compareMode === 'existing'}
              className={`seg-btn ${compareMode === 'existing' ? 'active' : ''}`}
              onClick={() => setCompareMode('existing')}
            >
              Limitations (5)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={compareMode === 'wattwise'}
              className={`seg-btn ${compareMode === 'wattwise' ? 'active' : ''}`}
              onClick={() => setCompareMode('wattwise')}
            >
              WattWise (6)
            </button>
          </div>
        </div>

        <div className={`why-matrix mode-${compareMode}`}>
          {compareMode === 'side-by-side' && (
            <div className="why-matrix-head">
              <div>Existing Approach</div>
              <div>How WattWise Overcomes It</div>
            </div>
          )}

          {COMPARISON_POINTS.filter((pt) => !(compareMode === 'existing' && pt.id === 'savings')).map((pt) => {
            const isOpen = expandedId === pt.id;
            return (
              <div
                key={pt.id}
                className={`why-row ${isOpen ? 'expanded' : ''}`}
                onClick={() => setExpandedId(isOpen ? '' : pt.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setExpandedId(isOpen ? '' : pt.id);
                  }
                }}
              >
                {compareMode !== 'wattwise' && (
                  <div className="why-col why-col-existing">
                    <span className="why-marker existing" aria-hidden="true">
                      &minus;
                    </span>
                    <div>
                      <strong>{pt.limitation}</strong>
                      {isOpen && <p>{pt.limitationDetail}</p>}
                    </div>
                  </div>
                )}

                {compareMode !== 'existing' && (
                  <div className="why-col why-col-wattwise">
                    <span className="why-marker wattwise" aria-hidden="true">
                      &#10003;
                    </span>
                    <div className="why-col-body">
                      <div className="why-col-title-row">
                        <strong>{pt.solution}</strong>
                        <button
                          type="button"
                          className="link-btn why-jump-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onNavigate(pt.target);
                          }}
                        >
                          {pt.targetLabel} &rarr;
                        </button>
                      </div>
                      {isOpen && <p>{pt.solutionDetail}</p>}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="why-footer-bar">
          <span className="card-sub">
            Want to see WattWise react in real time? Trigger a test spike and watch Alerts and savings update.
          </span>
          <div className="btn-row">
            <button type="button" className="btn btn-secondary btn-sm" onClick={onSimulateEvent}>
              Trigger Test Spike
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onNavigate('recommendations')}
            >
              View Savings Plan
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
