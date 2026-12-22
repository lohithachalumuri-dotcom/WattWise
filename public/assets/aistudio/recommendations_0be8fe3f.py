"""AI-powered energy-saving recommendation engine for WattWise."""

from __future__ import annotations

from collections import Counter
from typing import Any, Dict, List


def generate_recommendations(
    analysis: Dict[str, Any],
    settings: Dict[str, Any],
    rec_states: Dict[str, bool],
) -> Dict[str, Any]:
    """Generate dynamic, quantified energy-saving recommendations tied to detected anomalies."""
    anomalies = analysis.get("anomalies", [])
    analyzed = analysis.get("analyzed", [])
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    co2_factor = float(settings.get("co2_kg_per_kwh", 0.71))

    zone_excess: Counter = Counter()
    zone_count: Counter = Counter()
    after_hours_anomalies = 0
    low_pf_count = 0

    for a in anomalies:
        z = a.get("primary_zone", "HVAC & Cooling")
        zone_excess[z] += float(a.get("excess_kwh", 0.0))
        zone_count[z] += 1
        h = int(a.get("hour", 12))
        if a.get("is_weekend") or h < 7 or h >= 19:
            after_hours_anomalies += 1
        if float(a.get("power_factor", 0.95)) < 0.89:
            low_pf_count += 1

    # Total monthly zone energy for baseline-based optimization savings
    zone_totals = {"hvac": 0.0, "lighting": 0.0, "servers": 0.0, "plugs": 0.0, "lab": 0.0}
    for r in analyzed:
        for k in zone_totals:
            zone_totals[k] += float(r["zones"].get(k, 0.0))

    raw_recs: List[Dict[str, Any]] = [
        {
            "id": "REC-HVAC-01",
            "title": "Optimize Chiller Setpoints & Pre-Cooling Schedule",
            "category": "HVAC & Cooling",
            "priority": "High" if zone_count["HVAC & Cooling"] >= 2 else "Medium",
            "effort": "Low",
            "linked_anomalies": zone_count["HVAC & Cooling"],
            "est_monthly_kwh_saving": round(zone_excess["HVAC & Cooling"] * 0.65 + zone_totals["hvac"] * 0.06, 1),
            "payback_label": "Immediate (0–2 weeks)",
            "summary": (
                f"AI detected {zone_count['HVAC & Cooling']} HVAC surge events contributing "
                f"{zone_excess['HVAC & Cooling']:.1f} kWh of excess load. Raising cooling setpoint by 1.5°C "
                "and staggering chiller startup cuts peak compressor draw significantly."
            ),
            "actions": [
                "Raise occupied cooling setpoint from 22°C to 23.5–24°C during peak tariff hours",
                "Inspect condenser coils and outdoor damper actuators for stuck open states",
                "Enable night-purge free cooling when ambient temp drops below 21°C",
            ],
        },
        {
            "id": "REC-LIGHT-02",
            "title": "Automate After-Hours Lighting Cutoff & Occupancy Sensors",
            "category": "Lighting",
            "priority": "High" if zone_count["Lighting"] >= 2 or after_hours_anomalies >= 3 else "Medium",
            "effort": "Low",
            "linked_anomalies": zone_count["Lighting"],
            "est_monthly_kwh_saving": round(zone_excess["Lighting"] * 0.85 + zone_totals["lighting"] * 0.09, 1),
            "payback_label": "2–4 months",
            "summary": (
                f"Detected {zone_count['Lighting']} lighting anomaly events and {after_hours_anomalies} "
                "total off-hours spikes. Automated sweep-off schedules eliminate vacant-floor wastage."
            ),
            "actions": [
                "Configure BMS sweep-off timers at 19:30 on weekdays and full weekend shutdown",
                "Install passive infrared (PIR) occupancy sensors in corridors and meeting rooms",
                "Calibrate daylight-harvesting dimmers near perimeter glass facades",
            ],
        },
        {
            "id": "REC-IT-03",
            "title": "Resolve Server Room Cooling & Load Balancing",
            "category": "IT & Servers",
            "priority": "High" if zone_count["Servers & IT"] >= 2 else "Medium",
            "effort": "Medium",
            "linked_anomalies": zone_count["Servers & IT"],
            "est_monthly_kwh_saving": round(zone_excess["Servers & IT"] * 0.72 + zone_totals["servers"] * 0.05, 1),
            "payback_label": "1–3 months",
            "summary": (
                f"Server & IT cooling anomalies generated {zone_excess['Servers & IT']:.1f} kWh of excess usage. "
                "Sealing hot-aisle leaks and auditing overnight compute jobs reduces thermal runaway risk."
            ),
            "actions": [
                "Install blanking panels in empty rack U-slots to stop hot/cold air recirculation",
                "Reschedule non-urgent batch jobs and backups outside peak cooling hours",
                "Inspect CRAC unit refrigerant pressure and verify intake temp sensor calibration",
            ],
        },
        {
            "id": "REC-SCHED-04",
            "title": "Enforce Weekend & Nighttime Equipment Shutdown Policy",
            "category": "Off-Hours Scheduling",
            "priority": "High" if after_hours_anomalies >= 4 else "Medium",
            "effort": "Low",
            "linked_anomalies": after_hours_anomalies,
            "est_monthly_kwh_saving": round(
                zone_totals["plugs"] * 0.08 + zone_totals["lab"] * 0.07 + after_hours_anomalies * 4.5, 1
            ),
            "payback_label": "Immediate",
            "summary": (
                f"AI flagged {after_hours_anomalies} anomalous events during nights or weekends. "
                "Smart power strips and automated shutdown checklists cut persistent vampire loads."
            ),
            "actions": [
                "Deploy scheduled smart relays on printers, dispensers, and lab peripheral banks",
                "Put non-essential elevator cars into eco-standby after 20:00",
                "Send automated Friday 18:00 shutdown reminders to floor leads",
            ],
        },
        {
            "id": "REC-EQUIP-05",
            "title": "Stagger High-Draw Lab Equipment Startup Cycles",
            "category": "Equipment & Plug Loads",
            "priority": "Medium" if zone_count["Lab & Equipment"] >= 1 else "Low",
            "effort": "Medium",
            "linked_anomalies": zone_count["Lab & Equipment"],
            "est_monthly_kwh_saving": round(zone_excess["Lab & Equipment"] * 0.68 + zone_totals["lab"] * 0.05, 1),
            "payback_label": "1–2 months",
            "summary": (
                "Overlapping heavy testing rigs trigger sharp peak demand spikes that raise monthly "
                "maximum-demand tariff penalties. Sequencing runs smooths the load curve."
            ),
            "actions": [
                "Stagger startup of high-wattage lab benches by 20–30 minute intervals",
                "Add current-transformer sub-metering on top 3 testing rigs",
                "Decommission legacy unregulated transformers with high no-load core losses",
            ],
        },
        {
            "id": "REC-PF-06",
            "title": "Improve Power Factor with Automatic Capacitor Bank",
            "category": "Equipment & Plug Loads",
            "priority": "Medium" if low_pf_count >= 3 else "Low",
            "effort": "High",
            "linked_anomalies": low_pf_count,
            "est_monthly_kwh_saving": round(zone_totals["plugs"] * 0.04 + zone_totals["hvac"] * 0.025, 1),
            "payback_label": "6–12 months",
            "summary": (
                f"{low_pf_count} anomalous intervals recorded power factor below 0.89. "
                "Maintaining PF >= 0.96 lowers reactive power losses and utility penalty charges."
            ),
            "actions": [
                "Run harmonic & power-factor audit on main LT panel during peak load",
                "Service or upgrade APFC capacitor bank stepping relays",
                "Add VFDs to older fixed-speed air handling unit (AHU) fans",
            ],
        },
    ]

    recommendations: List[Dict[str, Any]] = []
    total_potential_kwh = 0.0
    implemented_kwh = 0.0
    implemented_count = 0

    for r in raw_recs:
        kwh = max(25.0, float(r["est_monthly_kwh_saving"]))
        cost = round(kwh * tariff, 2)
        co2 = round(kwh * co2_factor, 1)
        is_impl = bool(rec_states.get(r["id"], False))
        total_potential_kwh += kwh
        if is_impl:
            implemented_kwh += kwh
            implemented_count += 1
        recommendations.append({
            **r,
            "est_monthly_kwh_saving": round(kwh, 1),
            "est_monthly_cost_saving": cost,
            "est_monthly_co2_kg": co2,
            "implemented": is_impl,
        })

    # Sort by priority then kWh saving descending
    priority_rank = {"High": 0, "Medium": 1, "Low": 2}
    recommendations.sort(key=lambda x: (priority_rank.get(x["priority"], 3), -x["est_monthly_kwh_saving"]))

    return {
        "recommendations": recommendations,
        "totals": {
            "count": len(recommendations),
            "implemented_count": implemented_count,
            "potential_kwh": round(total_potential_kwh, 1),
            "potential_cost": round(total_potential_kwh * tariff, 2),
            "potential_co2_kg": round(total_potential_kwh * co2_factor, 1),
            "implemented_kwh": round(implemented_kwh, 1),
            "implemented_cost": round(implemented_kwh * tariff, 2),
            "implemented_co2_kg": round(implemented_kwh * co2_factor, 1),
        },
    }


def build_scenario_recommendations(
    excess_kwh: float,
    deviation_pct: float,
    reason: str,
    zone: str,
    tariff: float,
    co2_factor: float,
    period: str = "day",
) -> List[Dict[str, Any]]:
    """Generate targeted, quantified corrective actions for a specific detected anomaly."""
    if excess_kwh <= 0:
        return [
            {
                "id": "SC-OK-01",
                "title": "Maintain Current Operating Baseline",
                "priority": "Low",
                "category": "Monitoring",
                "est_kwh_saving": 0.0,
                "est_cost_saving": 0.0,
                "est_co2_kg": 0.0,
                "action": "Continue automated smart-meter tracking and review weekly efficiency reports.",
            }
        ]

    lower_reason = (reason or "").lower()
    is_event = any(k in lower_reason for k in ("function", "event", "hall", "ceremony", "auditorium"))

    if is_event:
        recs = [
            {
                "id": "SC-EVT-01",
                "title": "Post-Event Equipment & Power-Down Audit",
                "priority": "High",
                "category": "Equipment & Plug Loads",
                "share": 0.40,
                "action": (
                    f"Immediately inspect and switch off temporary AV systems, stage lighting, "
                    f"projectors, catering warmers, and backup equipment used during the building function "
                    f"in {zone}."
                ),
            },
            {
                "id": "SC-EVT-02",
                "title": "Restore HVAC Setpoint & Ventilation Schedules",
                "priority": "High",
                "category": "HVAC & Cooling",
                "share": 0.30,
                "action": (
                    "Revert event-zone air handling units and chiller overrides back to normal "
                    "occupied/unoccupied BMS setpoints (23.5–24°C) to stop post-function cooling bleed."
                ),
            },
            {
                "id": "SC-EVT-03",
                "title": "Configure Automated 'Event Mode' Cutoff Timers",
                "priority": "Medium",
                "category": "Off-Hours Scheduling",
                "share": 0.20,
                "action": (
                    "Set pre-approved start/end power schedules for building functions so temporary "
                    "equipment banks and hall lighting auto-shutoff 30 minutes after event end."
                ),
            },
            {
                "id": "SC-EVT-04",
                "title": "Stagger Heavy Equipment Startup & Sub-Meter",
                "priority": "Medium",
                "category": "Load Management",
                "share": 0.10,
                "action": (
                    "Stagger high-wattage equipment startups by 15–20 minutes and log event loads "
                    "separately so peak demand spikes (+{:.0f}%) do not inflate baseline billing.".format(deviation_pct)
                ),
            },
        ]
    else:
        recs = [
            {
                "id": "SC-GEN-01",
                "title": f"Inspect Dominant Load Driver ({zone})",
                "priority": "High",
                "category": "Equipment & Plug Loads",
                "share": 0.45,
                "action": (
                    f"Audit active machinery, compressors, and unscheduled appliances in {zone} "
                    f"contributing to the +{excess_kwh:.1f} kWh/{period} surge."
                ),
            },
            {
                "id": "SC-GEN-02",
                "title": "Verify HVAC & Cooling Overrides",
                "priority": "High",
                "category": "HVAC & Cooling",
                "share": 0.30,
                "action": "Check chiller setpoints, dampers, and manual BMS overrides across affected floors.",
            },
            {
                "id": "SC-GEN-03",
                "title": "Enable After-Hours Lighting & Plug Cutoffs",
                "priority": "Medium",
                "category": "Lighting",
                "share": 0.25,
                "action": "Turn off vacant-zone lighting and idle standby circuits to prevent recurring wastage.",
            },
        ]

    result: List[Dict[str, Any]] = []
    for item in recs:
        kwh = round(excess_kwh * item["share"], 1)
        result.append({
            "id": item["id"],
            "title": item["title"],
            "priority": item["priority"],
            "category": item["category"],
            "est_kwh_saving": kwh,
            "est_cost_saving": round(kwh * tariff, 2),
            "est_co2_kg": round(kwh * co2_factor, 2),
            "action": item["action"],
        })
    return result
