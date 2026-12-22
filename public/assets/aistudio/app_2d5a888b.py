"""WattWise — AI-Powered Energy Anomaly Detection System (Flask Backend)."""

from __future__ import annotations

import csv
import io
import threading
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List

from flask import Flask, Response, jsonify, render_template, request

from backend.anomaly_detector import analyze_readings, analyze_single_consumption
from backend.config_store import (
    CURRENCY_RATES,
    clear_runtime_states,
    get_currency_symbol,
    load_alert_states,
    load_rec_states,
    load_settings,
    save_alert_state,
    save_alert_states_bulk,
    save_rec_state,
    save_settings,
)
from backend.data_generator import (
    ZONE_COLORS,
    ZONE_KEYS,
    ZONES,
    append_custom_reading,
    get_scenarios,
    load_readings,
)
from backend.meter_adapter import create_meter_adapter
from backend.recommendations import build_scenario_recommendations, generate_recommendations

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False

_state_lock = threading.Lock()
_readings_cache: List[Dict[str, Any]] = load_readings()
_analysis_cache: Dict[str, Any] = {}
_cache_key: str = ""


def _safe_int(value: Any, default: int, min_val: int, max_val: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(min_val, min(max_val, parsed))


def _safe_float(value: Any, name: str, allow_zero: bool = True) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"'{name}' must be a valid number.") from exc
    if num < 0 or (not allow_zero and num == 0):
        op = "non-negative" if allow_zero else "greater than 0"
        raise ValueError(f"'{name}' must be {op}.")
    return num


@app.errorhandler(400)
def handle_400(err):
    if request.path.startswith("/api/"):
        return jsonify({"ok": False, "error": "Bad Request", "message": str(getattr(err, "description", err))}), 400
    return err


@app.errorhandler(404)
def handle_404(err):
    if request.path.startswith("/api/"):
        return jsonify({"ok": False, "error": "Not Found", "message": f"Endpoint '{request.path}' does not exist."}), 404
    return err


@app.errorhandler(405)
def handle_405(err):
    if request.path.startswith("/api/"):
        return jsonify({"ok": False, "error": "Method Not Allowed", "message": f"Method {request.method} is not allowed on '{request.path}'."}), 405
    return err


@app.errorhandler(500)
def handle_500(err):
    if request.path.startswith("/api/"):
        return jsonify({"ok": False, "error": "Internal Server Error", "message": "Unexpected server error while processing request."}), 500
    return err


def _compute_cache_key(records: List[Dict[str, Any]], settings: Dict[str, Any]) -> str:
    last_id = records[-1]["id"] if records else "empty"
    last_tot = records[-1]["total_kwh"] if records else 0
    anom = settings.get("anomaly", {})
    return (
        f"{len(records)}|{last_id}|{last_tot}|"
        f"{anom.get('sensitivity')}|{anom.get('warning_pct_threshold')}|"
        f"{anom.get('critical_pct_threshold')}|{settings.get('tariff_per_kwh')}|"
        f"{settings.get('co2_kg_per_kwh')}"
    )


def _get_state() -> Dict[str, Any]:
    global _analysis_cache, _cache_key
    settings = load_settings()
    with _state_lock:
        records = _readings_cache
        key = _compute_cache_key(records, settings)
        if key != _cache_key or not _analysis_cache:
            _analysis_cache = analyze_readings(records, settings)
            _cache_key = key
        analysis = _analysis_cache
    alert_states = load_alert_states()
    rec_states = load_rec_states()
    recs = generate_recommendations(analysis, settings, rec_states)
    return {
        "settings": settings,
        "analysis": analysis,
        "alert_states": alert_states,
        "recs": recs,
    }


def _build_alerts(analysis: Dict[str, Any], alert_states: Dict[str, str], tariff: float) -> List[Dict[str, Any]]:
    alerts: List[Dict[str, Any]] = []
    for a in analysis.get("anomalies", []):
        alert_id = f"ALT-{a['id']}"
        state = alert_states.get(alert_id, "Active")
        ts_obj = datetime.strptime(a["timestamp"], "%Y-%m-%dT%H:%M:%S")
        alerts.append({
            "id": alert_id,
            "reading_id": a["id"],
            "timestamp": a["timestamp"],
            "date_label": ts_obj.strftime("%b %d, %Y"),
            "time_label": ts_obj.strftime("%H:%M"),
            "severity": a["status"],  # Warning | Critical
            "state": state,           # Active | Acknowledged | Resolved
            "zone": a["primary_zone"],
            "actual_kwh": a["total_kwh"],
            "expected_kwh": a["expected_kwh"],
            "excess_kwh": a["excess_kwh"],
            "excess_pct": a["deviation_pct"],
            "excess_cost": round(a["excess_kwh"] * tariff, 2),
            "ai_score": a["ai_score"],
            "confidence_pct": a["confidence_pct"],
            "sudden_spike": bool(a.get("sudden_spike", False)),
            "delta_prev_pct": a.get("delta_prev_pct", 0.0),
            "reason": a["reason"],
            "zone_drivers": a.get("zone_drivers", []),
            "injected_scenario": a.get("injected_scenario"),
        })
    return alerts


def _aggregate_series(analyzed: List[Dict[str, Any]], period: str, tariff: float) -> Dict[str, Any]:
    """Aggregate readings for live/24h, daily (7d), weekly (4w), or monthly (30d)."""
    if period in ("24h", "live", "hourly"):
        subset = analyzed[-24:]
        labels = [r["timestamp"][11:16] for r in subset]
        full_labels = [
            datetime.strptime(r["timestamp"], "%Y-%m-%dT%H:%M:%S").strftime("%b %d, %H:%M")
            for r in subset
        ]
        return {
            "period": "24h",
            "title": "Hourly Consumption (Last 24 Hours)",
            "unit": "kWh/hr",
            "labels": labels,
            "full_labels": full_labels,
            "actual": [r["total_kwh"] for r in subset],
            "expected": [r["expected_kwh"] for r in subset],
            "upper_band": [r["upper_band_kwh"] for r in subset],
            "lower_band": [r["lower_band_kwh"] for r in subset],
            "statuses": [r["status"] for r in subset],
            "excess": [r["excess_kwh"] for r in subset],
            "costs": [round(r["total_kwh"] * tariff, 2) for r in subset],
            "reasons": [r["reason"] for r in subset],
            "zones": {
                zk: [r["zones"].get(zk, 0.0) for r in subset]
                for zk in ZONE_KEYS.values()
            },
        }

    # Group by date
    by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in analyzed:
        by_date[r["date"]].append(r)
    dates_sorted = sorted(by_date.keys())

    if period == "daily":
        dates_sorted = dates_sorted[-7:]
        labels, full_labels = [], []
        actual, expected, upper_band, lower_band, statuses, excess, costs, reasons = [], [], [], [], [], [], [], []
        zones_agg = {zk: [] for zk in ZONE_KEYS.values()}
        for d in dates_sorted:
            rows = by_date[d]
            dt = datetime.strptime(d, "%Y-%m-%d")
            labels.append(dt.strftime("%a %d"))
            full_labels.append(dt.strftime("%A, %b %d, %Y"))
            act = round(sum(x["total_kwh"] for x in rows), 1)
            exp = round(sum(x["expected_kwh"] for x in rows), 1)
            exc = round(sum(x["excess_kwh"] for x in rows if x["status"] != "Normal"), 1)
            st = (
                "Critical"
                if any(x["status"] == "Critical" for x in rows)
                else "Warning"
                if any(x["status"] == "Warning" for x in rows)
                else "Normal"
            )
            cnt_anom = sum(1 for x in rows if x["status"] != "Normal")
            actual.append(act)
            expected.append(exp)
            upper_band.append(round(exp * 1.15, 1))
            lower_band.append(round(exp * 0.85, 1))
            statuses.append(st)
            excess.append(exc)
            costs.append(round(act * tariff, 2))
            reasons.append(f"{cnt_anom} anomalous hour(s)" if cnt_anom else "Within normal range")
            for zk in ZONE_KEYS.values():
                zones_agg[zk].append(round(sum(x["zones"].get(zk, 0.0) for x in rows), 1))
        return {
            "period": "daily",
            "title": "Daily Energy Usage (Last 7 Days)",
            "unit": "kWh/day",
            "labels": labels,
            "full_labels": full_labels,
            "actual": actual,
            "expected": expected,
            "upper_band": upper_band,
            "lower_band": lower_band,
            "statuses": statuses,
            "excess": excess,
            "costs": costs,
            "reasons": reasons,
            "zones": zones_agg,
        }

    if period == "weekly":
        # Last 4 rolling 7-day blocks
        labels, full_labels = [], []
        actual, expected, upper_band, lower_band, statuses, excess, costs, reasons = [], [], [], [], [], [], [], []
        zones_agg = {zk: [] for zk in ZONE_KEYS.values()}
        tail = dates_sorted[-28:] if len(dates_sorted) >= 28 else dates_sorted
        chunk_size = 7
        chunks = [tail[i:i + chunk_size] for i in range(0, len(tail), chunk_size)]
        for idx, ch in enumerate(chunks, start=1):
            rows = [r for d in ch for r in by_date[d]]
            d0 = datetime.strptime(ch[0], "%Y-%m-%d").strftime("%b %d")
            d1 = datetime.strptime(ch[-1], "%Y-%m-%d").strftime("%b %d")
            labels.append(f"Week {idx} ({d0})")
            full_labels.append(f"Week {idx}: {d0} – {d1}")
            act = round(sum(x["total_kwh"] for x in rows), 1)
            exp = round(sum(x["expected_kwh"] for x in rows), 1)
            exc = round(sum(x["excess_kwh"] for x in rows if x["status"] != "Normal"), 1)
            cnt_anom = sum(1 for x in rows if x["status"] != "Normal")
            st = (
                "Critical"
                if any(x["status"] == "Critical" for x in rows)
                else "Warning"
                if any(x["status"] == "Warning" for x in rows)
                else "Normal"
            )
            actual.append(act)
            expected.append(exp)
            upper_band.append(round(exp * 1.12, 1))
            lower_band.append(round(exp * 0.88, 1))
            statuses.append(st)
            excess.append(exc)
            costs.append(round(act * tariff, 2))
            reasons.append(f"{cnt_anom} anomalous hour(s) in week")
            for zk in ZONE_KEYS.values():
                zones_agg[zk].append(round(sum(x["zones"].get(zk, 0.0) for x in rows), 1))
        return {
            "period": "weekly",
            "title": "Weekly Energy Usage (4-Week Rollup)",
            "unit": "kWh/week",
            "labels": labels,
            "full_labels": full_labels,
            "actual": actual,
            "expected": expected,
            "upper_band": upper_band,
            "lower_band": lower_band,
            "statuses": statuses,
            "excess": excess,
            "costs": costs,
            "reasons": reasons,
            "zones": zones_agg,
        }

    # Monthly (30 daily bars)
    dates_sorted = dates_sorted[-30:]
    labels, full_labels = [], []
    actual, expected, upper_band, lower_band, statuses, excess, costs, reasons = [], [], [], [], [], [], [], []
    zones_agg = {zk: [] for zk in ZONE_KEYS.values()}
    for d in dates_sorted:
        rows = by_date[d]
        dt = datetime.strptime(d, "%Y-%m-%d")
        labels.append(dt.strftime("%b %d"))
        full_labels.append(dt.strftime("%A, %b %d, %Y"))
        act = round(sum(x["total_kwh"] for x in rows), 1)
        exp = round(sum(x["expected_kwh"] for x in rows), 1)
        exc = round(sum(x["excess_kwh"] for x in rows if x["status"] != "Normal"), 1)
        cnt_anom = sum(1 for x in rows if x["status"] != "Normal")
        st = (
            "Critical"
            if any(x["status"] == "Critical" for x in rows)
            else "Warning"
            if any(x["status"] == "Warning" for x in rows)
            else "Normal"
        )
        actual.append(act)
        expected.append(exp)
        upper_band.append(round(exp * 1.15, 1))
        lower_band.append(round(exp * 0.85, 1))
        statuses.append(st)
        excess.append(exc)
        costs.append(round(act * tariff, 2))
        reasons.append(f"{cnt_anom} anomalous hour(s)" if cnt_anom else "Normal")
        for zk in ZONE_KEYS.values():
            zones_agg[zk].append(round(sum(x["zones"].get(zk, 0.0) for x in rows), 1))
    return {
        "period": "monthly",
        "title": "Monthly Energy Usage (Last 30 Days)",
        "unit": "kWh/day",
        "labels": labels,
        "full_labels": full_labels,
        "actual": actual,
        "expected": expected,
        "upper_band": upper_band,
        "lower_band": lower_band,
        "statuses": statuses,
        "excess": excess,
        "costs": costs,
        "reasons": reasons,
        "zones": zones_agg,
    }


def _compute_kpis(state: Dict[str, Any]) -> Dict[str, Any]:
    settings = state["settings"]
    analysis = state["analysis"]
    recs = state["recs"]
    analyzed = analysis.get("analyzed", [])
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    co2_factor = float(settings.get("co2_kg_per_kwh", 0.71))
    currency_symbol = get_currency_symbol(settings.get("currency", "INR"))

    latest = analyzed[-1] if analyzed else {}
    today_date = latest.get("date", "")
    today_rows = [r for r in analyzed if r["date"] == today_date]
    today_kwh = round(sum(r["total_kwh"] for r in today_rows), 1)
    today_expected = round(sum(r["expected_kwh"] for r in today_rows), 1)
    today_delta_pct = round(((today_kwh - today_expected) / max(today_expected, 1.0)) * 100.0, 1)

    last_24 = analyzed[-24:]
    last_24_kwh = round(sum(r["total_kwh"] for r in last_24), 1)
    prev_24 = analyzed[-48:-24]
    prev_24_kwh = round(sum(r["total_kwh"] for r in prev_24), 1) if prev_24 else last_24_kwh

    last_7d = analyzed[-168:]
    last_7d_kwh = round(sum(r["total_kwh"] for r in last_7d), 1)

    last_30d = analyzed[-720:]
    unique_days = max(1, len({r["date"] for r in last_30d}))
    total_kwh = round(sum(r["total_kwh"] for r in last_30d), 1)
    avg_daily_kwh = round(total_kwh / unique_days, 1)
    est_cost = round(total_kwh * tariff, 2)
    est_co2_kg = round(total_kwh * co2_factor, 1)

    summary = analysis.get("summary", {})
    excess_kwh = float(summary.get("total_excess_kwh", 0.0))
    wastage_pct = float(summary.get("wastage_pct", 0.0))
    excess_cost = round(excess_kwh * tariff, 2)

    # Zone totals over last 30 days
    zone_breakdown = []
    for zname in ZONES:
        zk = ZONE_KEYS[zname]
        z_kwh = round(sum(r["zones"].get(zk, 0.0) for r in last_30d), 1)
        z_curr = round(latest.get("zones", {}).get(zk, 0.0), 2) if latest else 0.0
        z_pct = round((z_kwh / max(total_kwh, 1.0)) * 100.0, 1)
        zone_breakdown.append({
            "key": zk,
            "name": zname,
            "total_kwh": z_kwh,
            "current_kwh": z_curr,
            "share_pct": z_pct,
            "cost": round(z_kwh * tariff, 2),
            "color": ZONE_COLORS[zname],
        })

    # Overall building status based on latest reading & recent 6 hours
    recent_6 = analyzed[-6:]
    recent_crit = sum(1 for r in recent_6 if r["status"] == "Critical")
    recent_warn = sum(1 for r in recent_6 if r["status"] == "Warning")
    current_status = latest.get("status", "Normal")
    if current_status == "Normal" and recent_crit > 0:
        building_status = "Warning"
        building_status_note = f"{recent_crit} critical spike(s) detected in the last 6 hours — monitor closely."
    elif current_status != "Normal":
        building_status = current_status
        building_status_note = latest.get("reason", "Unusual power consumption detected.")
    else:
        building_status = "Normal"
        building_status_note = "All 5 building zones operating efficiently within AI baseline envelope."

    return {
        "currency": settings.get("currency", "INR"),
        "currency_symbol": currency_symbol,
        "tariff_per_kwh": tariff,
        "current_kwh": latest.get("total_kwh", 0.0),
        "current_expected_kwh": latest.get("expected_kwh", 0.0),
        "current_deviation_pct": latest.get("deviation_pct", 0.0),
        "current_timestamp": latest.get("timestamp", ""),
        "current_status": current_status,
        "building_status": building_status,
        "building_status_note": building_status_note,
        "power_factor": latest.get("power_factor", 0.94),
        "voltage_v": latest.get("voltage_v", 230.0),
        "temperature_c": latest.get("temperature_c", 25.0),
        "occupancy_pct": latest.get("occupancy_pct", 50),
        "today_kwh": today_kwh,
        "today_expected_kwh": today_expected,
        "today_delta_pct": today_delta_pct,
        "last_24h_kwh": last_24_kwh,
        "prev_24h_kwh": prev_24_kwh,
        "last_7d_kwh": last_7d_kwh,
        "total_kwh": total_kwh,
        "avg_daily_kwh": avg_daily_kwh,
        "est_cost": est_cost,
        "est_co2_kg": est_co2_kg,
        "wastage_pct": wastage_pct,
        "excess_kwh": round(excess_kwh, 1),
        "excess_cost": excess_cost,
        "anomaly_count": summary.get("anomaly_count", 0),
        "critical_count": summary.get("critical_count", 0),
        "warning_count": summary.get("warning_count", 0),
        "est_savings_kwh": recs["totals"]["potential_kwh"],
        "est_savings_cost": recs["totals"]["potential_cost"],
        "est_savings_co2_kg": recs["totals"]["potential_co2_kg"],
        "implemented_savings_kwh": recs["totals"]["implemented_kwh"],
        "implemented_savings_cost": recs["totals"]["implemented_cost"],
        "budget_kwh": settings.get("monthly_budget_kwh", 32000),
        "budget_used_pct": round((total_kwh / max(float(settings.get("monthly_budget_kwh", 32000)), 1.0)) * 100.0, 1),
        "zone_breakdown": zone_breakdown,
        "unique_days": unique_days,
        "samples_count": len(analyzed),
    }


@app.route("/")
def index() -> str:
    return render_template("index.html")


@app.route("/api/overview")
def api_overview():
    state = _get_state()
    settings = state["settings"]
    analysis = state["analysis"]
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    kpis = _compute_kpis(state)
    series_24h = _aggregate_series(analysis["analyzed"], "24h", tariff)
    alerts = _build_alerts(analysis, state["alert_states"], tariff)
    active_alerts = [a for a in alerts if a["state"] == "Active"]
    meter = create_meter_adapter(settings).health_check()

    return jsonify({
        "kpis": kpis,
        "series": series_24h,
        "recent_alerts": alerts[:6],
        "active_alert_count": len(active_alerts),
        "active_critical_count": sum(1 for a in active_alerts if a["severity"] == "Critical"),
        "top_recommendations": state["recs"]["recommendations"][:3],
        "model_info": analysis["model_info"],
        "scenarios": get_scenarios(),
        "meter": meter,
        "facility": {
            "name": settings.get("facility_name"),
            "type": settings.get("facility_type"),
            "floor_area_sqft": settings.get("floor_area_sqft"),
        },
    })


@app.route("/api/monitoring")
def api_monitoring():
    period = request.args.get("period", "24h").lower()
    if period not in ("24h", "live", "hourly", "daily", "weekly", "monthly"):
        period = "24h"
    zone_filter = request.args.get("zone", "all")
    status_filter = request.args.get("status", "all")
    search = request.args.get("search", "").strip().lower()
    limit = _safe_int(request.args.get("limit", 48), default=48, min_val=10, max_val=200)

    state = _get_state()
    tariff = float(state["settings"].get("tariff_per_kwh", 8.5))
    analyzed = state["analysis"]["analyzed"]
    series = _aggregate_series(analyzed, period, tariff)
    kpis = _compute_kpis(state)

    # Filter readings table (newest first)
    rows = list(reversed(analyzed[-240:]))
    if status_filter != "all":
        rows = [r for r in rows if r["status"].lower() == status_filter.lower()]
    if zone_filter != "all":
        rows = [r for r in rows if r["primary_zone"].lower() == zone_filter.lower() or zone_filter.lower() in r["reason"].lower()]
    if search:
        rows = [
            r for r in rows
            if search in r["id"].lower()
            or search in r["timestamp"].lower()
            or search in r["reason"].lower()
            or search in r["primary_zone"].lower()
            or search in r["status"].lower()
        ]

    # Peak hour & weekday vs weekend comparison
    weekday_vals = [r["total_kwh"] for r in analyzed if not r["is_weekend"]]
    weekend_vals = [r["total_kwh"] for r in analyzed if r["is_weekend"]]

    return jsonify({
        "kpis": kpis,
        "series": series,
        "meter": create_meter_adapter(state["settings"]).health_check(),
        "profiles": state["analysis"]["profiles"],
        "comparison": {
            "weekday_avg_kwh": round(sum(weekday_vals) / max(len(weekday_vals), 1), 2),
            "weekend_avg_kwh": round(sum(weekend_vals) / max(len(weekend_vals), 1), 2),
            "peak_reading": max(analyzed, key=lambda x: x["total_kwh"]) if analyzed else None,
            "lowest_reading": min(analyzed, key=lambda x: x["total_kwh"]) if analyzed else None,
        },
        "readings": rows[:limit],
        "total_matched": len(rows),
    })


@app.route("/api/anomalies")
def api_anomalies():
    status_filter = request.args.get("status", "all")
    zone_filter = request.args.get("zone", "all")
    window = _safe_int(request.args.get("hours", 168), default=168, min_val=24, max_val=720)

    state = _get_state()
    analysis = state["analysis"]
    analyzed = analysis["analyzed"]
    subset = analyzed[-window:]
    anomalies = analysis["anomalies"]

    if status_filter != "all":
        anomalies = [a for a in anomalies if a["status"].lower() == status_filter.lower()]
    if zone_filter != "all":
        anomalies = [a for a in anomalies if a["primary_zone"].lower() == zone_filter.lower()]

    # Score distribution histogram (10 bins: 0-10 .. 90-100)
    bins = [0] * 10
    for r in analyzed:
        b = min(9, int(r["ai_score"] // 10))
        bins[b] += 1

    # Anomalies by zone
    zone_counts: Dict[str, int] = {z: 0 for z in ZONES}
    zone_excess: Dict[str, float] = {z: 0.0 for z in ZONES}
    for a in analysis["anomalies"]:
        z = a["primary_zone"]
        if z in zone_counts:
            zone_counts[z] += 1
            zone_excess[z] += float(a["excess_kwh"])

    return jsonify({
        "model_info": analysis["model_info"],
        "summary": analysis["summary"],
        "kpis": _compute_kpis(state),
        "timeline": {
            "labels": [
                datetime.strptime(r["timestamp"], "%Y-%m-%dT%H:%M:%S").strftime("%b %d %H:%M")
                for r in subset
            ],
            "actual": [r["total_kwh"] for r in subset],
            "expected": [r["expected_kwh"] for r in subset],
            "upper_band": [r["upper_band_kwh"] for r in subset],
            "scores": [r["ai_score"] for r in subset],
            "statuses": [r["status"] for r in subset],
            "reasons": [r["reason"] for r in subset],
        },
        "distribution": {
            "labels": ["0-10", "10-20", "20-30", "30-40", "40-50", "50-60", "60-70", "70-80", "80-90", "90-100"],
            "counts": bins,
        },
        "by_zone": [
            {"zone": z, "count": zone_counts[z], "excess_kwh": round(zone_excess[z], 1), "color": ZONE_COLORS[z]}
            for z in ZONES
        ],
        "anomalies": anomalies,
    })


@app.route("/api/alerts")
def api_alerts():
    state = _get_state()
    tariff = float(state["settings"].get("tariff_per_kwh", 8.5))
    alerts = _build_alerts(state["analysis"], state["alert_states"], tariff)
    kpis = _compute_kpis(state)

    severity_counts = {
        "total": len(alerts),
        "critical": sum(1 for a in alerts if a["severity"] == "Critical"),
        "warning": sum(1 for a in alerts if a["severity"] == "Warning"),
        "active": sum(1 for a in alerts if a["state"] == "Active"),
        "acknowledged": sum(1 for a in alerts if a["state"] == "Acknowledged"),
        "resolved": sum(1 for a in alerts if a["state"] == "Resolved"),
        "active_critical": sum(1 for a in alerts if a["state"] == "Active" and a["severity"] == "Critical"),
    }
    return jsonify({
        "alerts": alerts,
        "counts": severity_counts,
        "currency_symbol": kpis["currency_symbol"],
    })


@app.route("/api/alerts/<alert_id>/status", methods=["POST"])
def api_alert_status(alert_id: str):
    payload = request.get_json(silent=True) or {}
    new_status = payload.get("status", "Acknowledged")
    if new_status not in ("Active", "Acknowledged", "Resolved"):
        return jsonify({"error": "Invalid status"}), 400
    save_alert_state(alert_id, new_status)
    return jsonify({"ok": True, "alert_id": alert_id, "status": new_status})


@app.route("/api/alerts/bulk-ack", methods=["POST"])
def api_alerts_bulk_ack():
    state = _get_state()
    tariff = float(state["settings"].get("tariff_per_kwh", 8.5))
    alerts = _build_alerts(state["analysis"], state["alert_states"], tariff)
    updates = {a["id"]: "Acknowledged" for a in alerts if a["state"] == "Active"}
    if updates:
        save_alert_states_bulk(updates)
    return jsonify({"ok": True, "updated": len(updates)})


@app.route("/api/recommendations")
def api_recommendations():
    state = _get_state()
    kpis = _compute_kpis(state)
    return jsonify({
        **state["recs"],
        "currency_symbol": kpis["currency_symbol"],
        "anomaly_count": kpis["anomaly_count"],
    })


@app.route("/api/recommendations/<rec_id>/toggle", methods=["POST"])
def api_toggle_recommendation(rec_id: str):
    payload = request.get_json(silent=True) or {}
    implemented = bool(payload.get("implemented", True))
    save_rec_state(rec_id, implemented)
    state = _get_state()
    return jsonify({"ok": True, "rec_id": rec_id, "implemented": implemented, "totals": state["recs"]["totals"]})


@app.route("/api/reports")
def api_reports():
    state = _get_state()
    settings = state["settings"]
    analysis = state["analysis"]
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    kpis = _compute_kpis(state)
    monthly_series = _aggregate_series(analysis["analyzed"], "monthly", tariff)
    alerts = _build_alerts(analysis, state["alert_states"], tariff)

    # Top 5 worst days by wastage
    daily_wastage = []
    for i, lbl in enumerate(monthly_series["labels"]):
        daily_wastage.append({
            "date": lbl,
            "full_date": monthly_series["full_labels"][i],
            "actual_kwh": monthly_series["actual"][i],
            "expected_kwh": monthly_series["expected"][i],
            "excess_kwh": monthly_series["excess"][i],
            "cost": monthly_series["costs"][i],
            "status": monthly_series["statuses"][i],
        })
    worst_days = sorted(daily_wastage, key=lambda d: d["excess_kwh"], reverse=True)[:5]

    return jsonify({
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "facility": {
            "name": settings.get("facility_name"),
            "type": settings.get("facility_type"),
            "floor_area_sqft": settings.get("floor_area_sqft"),
            "energy_intensity_kwh_sqft": round(
                kpis["total_kwh"] / max(float(settings.get("floor_area_sqft", 1)), 1.0), 3
            ),
        },
        "kpis": kpis,
        "monthly_series": monthly_series,
        "profiles": analysis["profiles"],
        "model_info": analysis["model_info"],
        "worst_days": worst_days,
        "recommendations_summary": state["recs"]["totals"],
        "recent_critical_alerts": [a for a in alerts if a["severity"] == "Critical"][:5],
    })


@app.route("/api/reports/export.csv")
def api_export_csv():
    state = _get_state()
    analyzed = state["analysis"]["analyzed"]
    tariff = float(state["settings"].get("tariff_per_kwh", 8.5))

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "Reading ID", "Timestamp", "Total kWh", "Expected kWh", "Deviation kWh",
        "Deviation %", "AI Score", "Status", "Primary Zone", "Est. Cost",
        "HVAC kWh", "Lighting kWh", "Servers kWh", "Plugs kWh", "Lab kWh",
        "Temp C", "Occupancy %", "Power Factor", "Voltage V", "AI Reason",
    ])
    for r in analyzed:
        writer.writerow([
            r["id"], r["timestamp"], r["total_kwh"], r["expected_kwh"], r["deviation_kwh"],
            r["deviation_pct"], r["ai_score"], r["status"], r["primary_zone"],
            round(r["total_kwh"] * tariff, 2),
            r["zones"]["hvac"], r["zones"]["lighting"], r["zones"]["servers"],
            r["zones"]["plugs"], r["zones"]["lab"],
            r["temperature_c"], r["occupancy_pct"], r["power_factor"], r["voltage_v"],
            r["reason"],
        ])

    filename = f"wattwise-energy-report-{datetime.now().strftime('%Y%m%d-%H%M')}.csv"
    return Response(
        output.getvalue(),
        mimetype="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@app.route("/api/reports/export.json")
def api_export_json():
    state = _get_state()
    settings = state["settings"]
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    payload = {
        "exported_at": datetime.now().isoformat(),
        "facility": settings.get("facility_name"),
        "kpis": _compute_kpis(state),
        "model_info": state["analysis"]["model_info"],
        "anomalies": state["analysis"]["anomalies"],
        "recommendations": state["recs"]["recommendations"],
        "alerts": _build_alerts(state["analysis"], state["alert_states"], tariff),
    }
    filename = f"wattwise-audit-{datetime.now().strftime('%Y%m%d-%H%M')}.json"
    resp = jsonify(payload)
    resp.headers["Content-Disposition"] = f"attachment; filename={filename}"
    return resp


@app.route("/api/settings", methods=["GET", "POST"])
def api_settings():
    global _cache_key
    if request.method == "POST":
        payload = request.get_json(silent=True) or {}
        updated = save_settings(payload)
        with _state_lock:
            _cache_key = ""  # force re-analysis with new thresholds/tariff
        return jsonify({
            "ok": True,
            "settings": updated,
            "currencies": CURRENCY_RATES,
            "meter": create_meter_adapter(updated).health_check(),
        })
    settings = load_settings()
    return jsonify({
        "settings": settings,
        "currencies": CURRENCY_RATES,
        "meter": create_meter_adapter(settings).health_check(),
    })


@app.route("/api/meter/test", methods=["POST"])
def api_meter_test():
    payload = request.get_json(silent=True) or {}
    settings = load_settings()
    temp_settings = {**settings, "smart_meter": {**settings.get("smart_meter", {}), **payload}}
    adapter = create_meter_adapter(temp_settings)
    return jsonify(adapter.health_check())


@app.route("/api/simulate/tick", methods=["POST"])
def api_simulate_tick():
    """Fetch next live smart-meter reading (optionally injecting an anomaly for demo)."""
    global _readings_cache, _cache_key
    payload = request.get_json(silent=True) or {}
    scenario = payload.get("scenario")  # None | random | hvac_surge | ...
    settings = load_settings()
    adapter = create_meter_adapter(settings)

    with _state_lock:
        updated, new_rec = adapter.fetch_next_reading(_readings_cache, anomaly_scenario=scenario)
        _readings_cache = updated
        _cache_key = ""

    state = _get_state()
    analyzed_latest = state["analysis"]["analyzed"][-1]
    kpis = _compute_kpis(state)
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    alerts = _build_alerts(state["analysis"], state["alert_states"], tariff)
    active_alerts = [a for a in alerts if a["state"] == "Active"]

    return jsonify({
        "ok": True,
        "reading": analyzed_latest,
        "is_anomaly": analyzed_latest["status"] != "Normal",
        "alert": alerts[0] if (alerts and alerts[0]["reading_id"] == analyzed_latest["id"]) else None,
        "active_alert_count": len(active_alerts),
        "active_critical_count": sum(1 for a in active_alerts if a["severity"] == "Critical"),
        "kpis": kpis,
    })


@app.route("/api/health")
def api_health():
    settings = load_settings()
    with _state_lock:
        count = len(_readings_cache)
    return jsonify({
        "ok": True,
        "service": "WattWise Flask Backend",
        "status": "healthy",
        "readings_count": count,
        "facility": settings.get("facility_name"),
        "currency": settings.get("currency", "INR"),
        "timestamp": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
    })


@app.route("/api/analyze", methods=["POST"])
def api_analyze():
    """Analyze custom consumption against normal/historical baseline."""
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"ok": False, "error": "Request body must be valid JSON."}), 400
    if "current_kwh" not in payload:
        return jsonify({"ok": False, "error": "Missing required field: 'current_kwh'."}), 400

    try:
        current_kwh = _safe_float(payload.get("current_kwh"), "current_kwh", allow_zero=True)
        normal_kwh = (
            _safe_float(payload.get("normal_kwh"), "normal_kwh", allow_zero=False)
            if payload.get("normal_kwh") is not None
            else None
        )
        raw_hist = payload.get("historical_kwh")
        historical_kwh = None
        if raw_hist is not None:
            if not isinstance(raw_hist, list):
                raise ValueError("'historical_kwh' must be a list of numbers.")
            historical_kwh = [_safe_float(v, "historical_kwh[]", allow_zero=True) for v in raw_hist]
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400

    period = str(payload.get("period", "day")).lower().strip()
    if period not in ("hour", "day", "week", "month"):
        period = "day"
    zone = str(payload.get("zone") or "Building Main / Event Equipment").strip()
    context = payload.get("reason") or payload.get("context")
    timestamp_str = payload.get("timestamp")

    settings = load_settings()
    analysis = analyze_single_consumption(
        current_kwh=current_kwh,
        settings=settings,
        normal_kwh=normal_kwh,
        historical_kwh=historical_kwh,
        period=period,
        zone=zone,
        context=context,
        timestamp_str=timestamp_str if isinstance(timestamp_str, str) else None,
    )
    recs = build_scenario_recommendations(
        excess_kwh=analysis["excess_kwh"],
        deviation_pct=analysis["deviation_pct"],
        reason=analysis["possible_reason"],
        zone=zone,
        tariff=analysis["cost_analysis"]["tariff_per_kwh"],
        co2_factor=float(settings.get("co2_kg_per_kwh", 0.71)),
        period=period,
    )

    return jsonify({
        "ok": True,
        **analysis,
        "recommendations": recs,
    })


@app.route("/api/demo/scenario", methods=["GET", "POST"])
def api_demo_scenario():
    """Run the standard demonstration scenario: 100 kWh/day normal vs 180 kWh/day abnormal."""
    global _readings_cache, _cache_key
    payload = request.get_json(silent=True) or {} if request.method == "POST" else {}
    persist = bool(payload.get("persist", False))

    normal_kwh = 100.0
    abnormal_kwh = 180.0
    context = "Unexpected equipment usage during a building function."
    zone = "Lab & Equipment"

    settings = load_settings()
    analysis = analyze_single_consumption(
        current_kwh=abnormal_kwh,
        normal_kwh=normal_kwh,
        historical_kwh=[98.0, 101.5, 99.0, 103.0, 96.5, 102.0, 100.5, 97.8, 101.2, 99.5],
        settings=settings,
        period="day",
        zone=zone,
        context=context,
    )
    recs = build_scenario_recommendations(
        excess_kwh=analysis["excess_kwh"],
        deviation_pct=analysis["deviation_pct"],
        reason=analysis["possible_reason"],
        zone=zone,
        tariff=analysis["cost_analysis"]["tariff_per_kwh"],
        co2_factor=float(settings.get("co2_kg_per_kwh", 0.71)),
        period="day",
    )

    persisted_reading = None
    if persist:
        # Scale event into the hourly building stream so it surfaces live in Dashboard/Alerts too
        with _state_lock:
            updated, new_rec = append_custom_reading(
                _readings_cache,
                total_kwh=96.0,
                zones={"hvac": 29.5, "lighting": 14.5, "servers": 10.0, "plugs": 14.0, "lab": 28.0},
                occupancy_pct=92,
                context=context,
                source="demo_scenario",
                injected_scenario="building_function",
            )
            _readings_cache = updated
            _cache_key = ""
        state = _get_state()
        persisted_reading = state["analysis"]["analyzed"][-1]

    return jsonify({
        "ok": True,
        "scenario": {
            "name": "Building Function Unexpected Equipment Surge",
            "normal_daily_kwh": normal_kwh,
            "abnormal_daily_kwh": abnormal_kwh,
            "possible_reason": context,
        },
        **analysis,
        "recommendations": recs,
        "persisted_to_dashboard": persist,
        "persisted_reading": persisted_reading,
    })


@app.route("/api/readings", methods=["GET", "POST"])
def api_readings():
    """RESTful smart-meter readings collection: list or ingest a new reading."""
    global _readings_cache, _cache_key
    if request.method == "GET":
        limit = _safe_int(request.args.get("limit", 24), default=24, min_val=1, max_val=720)
        status_filter = request.args.get("status", "all").lower()
        state = _get_state()
        rows = list(reversed(state["analysis"]["analyzed"]))
        if status_filter != "all":
            rows = [r for r in rows if r["status"].lower() == status_filter]
        return jsonify({
            "ok": True,
            "count": len(rows[:limit]),
            "total_available": len(rows),
            "readings": rows[:limit],
        })

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"ok": False, "error": "Request body must be valid JSON."}), 400
    if "total_kwh" not in payload and not isinstance(payload.get("zones"), dict):
        return jsonify({"ok": False, "error": "Provide 'total_kwh' or a 'zones' object."}), 400

    try:
        zones = payload.get("zones")
        if zones is not None:
            if not isinstance(zones, dict):
                raise ValueError("'zones' must be a JSON object.")
            clean_zones = {k: _safe_float(v, f"zones.{k}") for k, v in zones.items()}
            total_kwh = _safe_float(payload.get("total_kwh", sum(clean_zones.values())), "total_kwh")
        else:
            clean_zones = None
            total_kwh = _safe_float(payload.get("total_kwh"), "total_kwh")
        temp_c = _safe_float(payload["temperature_c"], "temperature_c") if payload.get("temperature_c") is not None else None
        occ = _safe_int(payload.get("occupancy_pct"), 50, 0, 100) if payload.get("occupancy_pct") is not None else None
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400

    ts_obj = None
    if payload.get("timestamp"):
        try:
            ts_obj = datetime.strptime(str(payload["timestamp"])[:19], "%Y-%m-%dT%H:%M:%S")
        except ValueError:
            return jsonify({"ok": False, "error": "Invalid 'timestamp' format. Use ISO YYYY-MM-DDTHH:MM:SS."}), 400

    context = payload.get("reason") or payload.get("context")
    source = str(payload.get("source") or "api_ingest").strip()

    with _state_lock:
        updated, _ = append_custom_reading(
            _readings_cache,
            total_kwh=total_kwh,
            zones=clean_zones,
            timestamp=ts_obj,
            temperature_c=temp_c,
            occupancy_pct=occ,
            context=context,
            source=source,
        )
        _readings_cache = updated
        _cache_key = ""

    state = _get_state()
    analyzed_latest = state["analysis"]["analyzed"][-1]
    settings = state["settings"]
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    co2_factor = float(settings.get("co2_kg_per_kwh", 0.71))
    alerts = _build_alerts(state["analysis"], state["alert_states"], tariff)
    latest_alert = alerts[0] if (alerts and alerts[0]["reading_id"] == analyzed_latest["id"]) else None
    recs = build_scenario_recommendations(
        excess_kwh=analyzed_latest["excess_kwh"],
        deviation_pct=analyzed_latest["deviation_pct"],
        reason=analyzed_latest["reason"],
        zone=analyzed_latest["primary_zone"],
        tariff=tariff,
        co2_factor=co2_factor,
        period="hour",
    ) if analyzed_latest["status"] != "Normal" else []

    return jsonify({
        "ok": True,
        "reading": analyzed_latest,
        "is_anomaly": analyzed_latest["status"] != "Normal",
        "alert": latest_alert,
        "recommendations": recs,
    }), 201


@app.route("/api/demo/reset", methods=["POST"])
def api_demo_reset():
    global _readings_cache, _cache_key
    clear_runtime_states()
    with _state_lock:
        _readings_cache = load_readings(force_regenerate=True)
        _cache_key = ""
    return jsonify({"ok": True, "message": "Demo dataset and alert states reset cleanly."})


if __name__ == "__main__":
    print("\n" + "=" * 60)
    print("  WattWise — AI-Powered Energy Anomaly Detection System")
    print("  Open in browser: http://127.0.0.1:5000")
    print("=" * 60 + "\n")
    app.run(host="127.0.0.1", port=5000, debug=True, use_reloader=False)
