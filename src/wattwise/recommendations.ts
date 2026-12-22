/** AI-powered energy-saving recommendation engine for WattWise (port of backend/recommendations.py). */

import type {
  AnalysisResult,
  RecommendationItem,
  RecommendationsResult,
  ScenarioRecommendation,
  WattWiseSettings,
  ZoneKey,
} from './types';

function round(val: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

export function generateRecommendations(
  analysis: AnalysisResult,
  settings: WattWiseSettings,
  recStates: Record<string, boolean>,
): RecommendationsResult {
  const anomalies = analysis.anomalies ?? [];
  const analyzed = analysis.analyzed ?? [];
  const tariff = Number(settings.tariff_per_kwh ?? 8.5);
  const co2Factor = Number(settings.co2_kg_per_kwh ?? 0.71);

  const zoneExcess: Record<string, number> = {};
  const zoneCount: Record<string, number> = {};
  let afterHoursAnomalies = 0;
  let lowPfCount = 0;

  for (const a of anomalies) {
    const z = a.primary_zone || 'HVAC & Cooling';
    zoneExcess[z] = (zoneExcess[z] ?? 0) + Number(a.excess_kwh ?? 0);
    zoneCount[z] = (zoneCount[z] ?? 0) + 1;
    const h = Number(a.hour ?? 12);
    if (a.is_weekend || h < 7 || h >= 19) afterHoursAnomalies += 1;
    if (Number(a.power_factor ?? 0.95) < 0.89) lowPfCount += 1;
  }

  const zoneTotals: Record<ZoneKey, number> = {
    hvac: 0,
    lighting: 0,
    servers: 0,
    plugs: 0,
    lab: 0,
  };
  for (const r of analyzed) {
    zoneTotals.hvac += Number(r.zones.hvac ?? 0);
    zoneTotals.lighting += Number(r.zones.lighting ?? 0);
    zoneTotals.servers += Number(r.zones.servers ?? 0);
    zoneTotals.plugs += Number(r.zones.plugs ?? 0);
    zoneTotals.lab += Number(r.zones.lab ?? 0);
  }

  const zCnt = (name: string) => zoneCount[name] ?? 0;
  const zExc = (name: string) => zoneExcess[name] ?? 0;

  const rawRecs: Array<Omit<RecommendationItem, 'est_monthly_cost_saving' | 'est_monthly_co2_kg' | 'implemented'>> = [
    {
      id: 'REC-HVAC-01',
      title: 'Optimize Chiller Setpoints & Pre-Cooling Schedule',
      category: 'HVAC & Cooling',
      priority: zCnt('HVAC & Cooling') >= 2 ? 'High' : 'Medium',
      effort: 'Low',
      linked_anomalies: zCnt('HVAC & Cooling'),
      est_monthly_kwh_saving: round(zExc('HVAC & Cooling') * 0.65 + zoneTotals.hvac * 0.06, 1),
      payback_label: 'Immediate (0–2 weeks)',
      summary: `Detected ${zCnt('HVAC & Cooling')} HVAC surge events contributing ${zExc('HVAC & Cooling').toFixed(1)} kWh of excess load. Raising cooling setpoint by 1.5°C and staggering chiller startup cuts peak compressor draw significantly.`,
      actions: [
        'Raise occupied cooling setpoint from 22°C to 23.5–24°C during peak tariff hours',
        'Inspect condenser coils and outdoor damper actuators for stuck open states',
        'Enable night-purge free cooling when ambient temp drops below 21°C',
      ],
    },
    {
      id: 'REC-LIGHT-02',
      title: 'Automate After-Hours Lighting Cutoff & Occupancy Sensors',
      category: 'Lighting',
      priority: zCnt('Lighting') >= 2 || afterHoursAnomalies >= 3 ? 'High' : 'Medium',
      effort: 'Low',
      linked_anomalies: zCnt('Lighting'),
      est_monthly_kwh_saving: round(zExc('Lighting') * 0.85 + zoneTotals.lighting * 0.09, 1),
      payback_label: '2–4 months',
      summary: `Detected ${zCnt('Lighting')} lighting anomaly events and ${afterHoursAnomalies} total off-hours spikes. Automated sweep-off schedules eliminate vacant-floor wastage.`,
      actions: [
        'Configure BMS sweep-off timers at 19:30 on weekdays and full weekend shutdown',
        'Install passive infrared (PIR) occupancy sensors in corridors and meeting rooms',
        'Calibrate daylight-harvesting dimmers near perimeter glass facades',
      ],
    },
    {
      id: 'REC-IT-03',
      title: 'Resolve Server Room Cooling & Load Balancing',
      category: 'IT & Servers',
      priority: zCnt('Servers & IT') >= 2 ? 'High' : 'Medium',
      effort: 'Medium',
      linked_anomalies: zCnt('Servers & IT'),
      est_monthly_kwh_saving: round(zExc('Servers & IT') * 0.72 + zoneTotals.servers * 0.05, 1),
      payback_label: '1–3 months',
      summary: `Server & IT cooling anomalies generated ${zExc('Servers & IT').toFixed(1)} kWh of excess usage. Sealing hot-aisle leaks and auditing overnight compute jobs reduces thermal runaway risk.`,
      actions: [
        'Install blanking panels in empty rack U-slots to stop hot/cold air recirculation',
        'Reschedule non-urgent batch jobs and backups outside peak cooling hours',
        'Inspect CRAC unit refrigerant pressure and verify intake temp sensor calibration',
      ],
    },
    {
      id: 'REC-SCHED-04',
      title: 'Enforce Weekend & Nighttime Equipment Shutdown Policy',
      category: 'Off-Hours Scheduling',
      priority: afterHoursAnomalies >= 4 ? 'High' : 'Medium',
      effort: 'Low',
      linked_anomalies: afterHoursAnomalies,
      est_monthly_kwh_saving: round(
        zoneTotals.plugs * 0.08 + zoneTotals.lab * 0.07 + afterHoursAnomalies * 4.5,
        1,
      ),
      payback_label: 'Immediate',
      summary: `Flagged ${afterHoursAnomalies} anomalous events during nights or weekends. Smart power strips and automated shutdown checklists cut persistent vampire loads.`,
      actions: [
        'Deploy scheduled smart relays on printers, dispensers, and lab peripheral banks',
        'Put non-essential elevator cars into eco-standby after 20:00',
        'Send automated Friday 18:00 shutdown reminders to floor leads',
      ],
    },
    {
      id: 'REC-EQUIP-05',
      title: 'Stagger High-Draw Lab Equipment Startup Cycles',
      category: 'Equipment & Plug Loads',
      priority: zCnt('Lab & Equipment') >= 1 ? 'Medium' : 'Low',
      effort: 'Medium',
      linked_anomalies: zCnt('Lab & Equipment'),
      est_monthly_kwh_saving: round(zExc('Lab & Equipment') * 0.68 + zoneTotals.lab * 0.05, 1),
      payback_label: '1–2 months',
      summary:
        'Overlapping heavy testing rigs trigger sharp peak demand spikes that raise monthly maximum-demand tariff penalties. Sequencing runs smooths the load curve.',
      actions: [
        'Stagger startup of high-wattage lab benches by 20–30 minute intervals',
        'Add current-transformer sub-metering on top 3 testing rigs',
        'Decommission legacy unregulated transformers with high no-load core losses',
      ],
    },
    {
      id: 'REC-PF-06',
      title: 'Improve Power Factor with Automatic Capacitor Bank',
      category: 'Equipment & Plug Loads',
      priority: lowPfCount >= 3 ? 'Medium' : 'Low',
      effort: 'High',
      linked_anomalies: lowPfCount,
      est_monthly_kwh_saving: round(zoneTotals.plugs * 0.04 + zoneTotals.hvac * 0.025, 1),
      payback_label: '6–12 months',
      summary: `${lowPfCount} anomalous intervals recorded power factor below 0.89. Maintaining PF >= 0.96 lowers reactive power losses and utility penalty charges.`,
      actions: [
        'Run harmonic & power-factor audit on main LT panel during peak load',
        'Service or upgrade APFC capacitor bank stepping relays',
        'Add VFDs to older fixed-speed air handling unit (AHU) fans',
      ],
    },
  ];

  const recommendations: RecommendationItem[] = [];
  let totalPotentialKwh = 0;
  let implementedKwh = 0;
  let implementedCount = 0;

  for (const r of rawRecs) {
    const kwh = Math.max(25.0, r.est_monthly_kwh_saving);
    const cost = round(kwh * tariff, 2);
    const co2 = round(kwh * co2Factor, 1);
    const isImpl = Boolean(recStates[r.id]);
    totalPotentialKwh += kwh;
    if (isImpl) {
      implementedKwh += kwh;
      implementedCount += 1;
    }
    recommendations.push({
      ...r,
      est_monthly_kwh_saving: round(kwh, 1),
      est_monthly_cost_saving: cost,
      est_monthly_co2_kg: co2,
      implemented: isImpl,
    });
  }

  const rank: Record<string, number> = { High: 0, Medium: 1, Low: 2 };
  recommendations.sort(
    (a, b) => (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3) || b.est_monthly_kwh_saving - a.est_monthly_kwh_saving,
  );

  return {
    recommendations,
    totals: {
      count: recommendations.length,
      implemented_count: implementedCount,
      potential_kwh: round(totalPotentialKwh, 1),
      potential_cost: round(totalPotentialKwh * tariff, 2),
      potential_co2_kg: round(totalPotentialKwh * co2Factor, 1),
      implemented_kwh: round(implementedKwh, 1),
      implemented_cost: round(implementedKwh * tariff, 2),
      implemented_co2_kg: round(implementedKwh * co2Factor, 1),
    },
  };
}

export function buildScenarioRecommendations(params: {
  excess_kwh: number;
  deviation_pct: number;
  reason: string;
  zone: string;
  tariff: number;
  co2_factor: number;
  period?: string;
}): ScenarioRecommendation[] {
  const { excess_kwh, deviation_pct, reason, zone, tariff, co2_factor, period = 'day' } = params;
  if (excess_kwh <= 0) {
    return [
      {
        id: 'SC-OK-01',
        title: 'Maintain Current Operating Baseline',
        priority: 'Low',
        category: 'Monitoring',
        est_kwh_saving: 0,
        est_cost_saving: 0,
        est_co2_kg: 0,
        action: 'Continue automated smart-meter tracking and review weekly efficiency reports.',
      },
    ];
  }

  const lower = (reason || '').toLowerCase();
  const isEvent = ['function', 'event', 'hall', 'ceremony', 'auditorium'].some((k) => lower.includes(k));

  const defs: Array<{
    id: string;
    title: string;
    priority: 'High' | 'Medium' | 'Low';
    category: string;
    share: number;
    action: string;
  }> = isEvent
    ? [
        {
          id: 'SC-EVT-01',
          title: 'Post-Event Equipment & Power-Down Audit',
          priority: 'High',
          category: 'Equipment & Plug Loads',
          share: 0.4,
          action: `Immediately inspect and switch off temporary AV systems, stage lighting, projectors, catering warmers, and backup equipment used during the building function in ${zone}.`,
        },
        {
          id: 'SC-EVT-02',
          title: 'Restore HVAC Setpoint & Ventilation Schedules',
          priority: 'High',
          category: 'HVAC & Cooling',
          share: 0.3,
          action: 'Revert event-zone air handling units and chiller overrides back to normal occupied/unoccupied BMS setpoints (23.5–24°C) to stop post-function cooling bleed.',
        },
        {
          id: 'SC-EVT-03',
          title: "Configure Automated 'Event Mode' Cutoff Timers",
          priority: 'Medium',
          category: 'Off-Hours Scheduling',
          share: 0.2,
          action: 'Set pre-approved start/end power schedules for building functions so temporary equipment banks and hall lighting auto-shutoff 30 minutes after event end.',
        },
        {
          id: 'SC-EVT-04',
          title: 'Stagger Heavy Equipment Startup & Sub-Meter',
          priority: 'Medium',
          category: 'Load Management',
          share: 0.1,
          action: `Stagger high-wattage equipment startups by 15–20 minutes and log event loads separately so peak demand spikes (+${deviation_pct.toFixed(0)}%) do not inflate baseline billing.`,
        },
      ]
    : [
        {
          id: 'SC-GEN-01',
          title: `Inspect Dominant Load Driver (${zone})`,
          priority: 'High',
          category: 'Equipment & Plug Loads',
          share: 0.45,
          action: `Audit active machinery, compressors, and unscheduled appliances in ${zone} contributing to the +${excess_kwh.toFixed(1)} kWh/${period} surge.`,
        },
        {
          id: 'SC-GEN-02',
          title: 'Verify HVAC & Cooling Overrides',
          priority: 'High',
          category: 'HVAC & Cooling',
          share: 0.3,
          action: 'Check chiller setpoints, dampers, and manual BMS overrides across affected floors.',
        },
        {
          id: 'SC-GEN-03',
          title: 'Enable After-Hours Lighting & Plug Cutoffs',
          priority: 'Medium',
          category: 'Lighting',
          share: 0.25,
          action: 'Turn off vacant-zone lighting and idle standby circuits to prevent recurring wastage.',
        },
      ];

  return defs.map((item) => {
    const kwh = round(excess_kwh * item.share, 1);
    return {
      id: item.id,
      title: item.title,
      priority: item.priority,
      category: item.category,
      est_kwh_saving: kwh,
      est_cost_saving: round(kwh * tariff, 2),
      est_co2_kg: round(kwh * co2_factor, 2),
      action: item.action,
    };
  });
}
