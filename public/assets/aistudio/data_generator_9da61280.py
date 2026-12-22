"""Realistic commercial building energy consumption data generator & live store."""

from __future__ import annotations

import json
import math
import random
import threading
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
READINGS_FILE = DATA_DIR / "energy_readings.json"

ZONES: List[str] = [
    "HVAC & Cooling",
    "Lighting",
    "Servers & IT",
    "Elevators & Plugs",
    "Lab & Equipment",
]

ZONE_KEYS: Dict[str, str] = {
    "HVAC & Cooling": "hvac",
    "Lighting": "lighting",
    "Servers & IT": "servers",
    "Elevators & Plugs": "plugs",
    "Lab & Equipment": "lab",
}

ZONE_COLORS: Dict[str, str] = {
    "HVAC & Cooling": "#6D28D9",
    "Lighting": "#2563EB",
    "Servers & IT": "#7C3AED",
    "Elevators & Plugs": "#38BDF8",
    "Lab & Equipment": "#A855F7",
}

# Hourly occupancy shape (0..23) for weekday & weekend
_WEEKDAY_HVAC = [
    0.26, 0.24, 0.23, 0.23, 0.25, 0.34, 0.52, 0.72,
    0.88, 0.96, 1.00, 1.04, 1.08, 1.12, 1.15, 1.12,
    1.04, 0.90, 0.70, 0.50, 0.38, 0.32, 0.29, 0.27,
]
_WEEKDAY_LIGHT = [
    0.16, 0.14, 0.14, 0.14, 0.16, 0.22, 0.42, 0.68,
    0.92, 0.98, 1.00, 1.00, 0.96, 0.98, 1.00, 1.00,
    0.94, 0.80, 0.58, 0.36, 0.26, 0.20, 0.18, 0.16,
]
_WEEKDAY_PLUGS = [
    0.18, 0.16, 0.15, 0.15, 0.17, 0.24, 0.42, 0.66,
    0.88, 0.95, 1.00, 0.96, 0.82, 0.94, 1.00, 0.96,
    0.86, 0.68, 0.44, 0.30, 0.24, 0.20, 0.19, 0.18,
]
_WEEKDAY_LAB = [
    0.22, 0.20, 0.20, 0.20, 0.22, 0.28, 0.38, 0.58,
    0.84, 0.96, 1.04, 1.02, 0.90, 1.00, 1.06, 1.04,
    0.92, 0.70, 0.48, 0.34, 0.26, 0.24, 0.22, 0.22,
]

_ANOMALY_SCENARIOS: List[Dict[str, Any]] = [
    {
        "id": "hvac_surge",
        "title": "HVAC Chiller Surge",
        "zone": "HVAC & Cooling",
        "multipliers": {"hvac": 1.88, "lighting": 1.05, "servers": 1.08, "plugs": 1.04, "lab": 1.05},
        "extra_kwh": {"hvac": 14.5, "servers": 2.2},
        "description": "Chiller compressor drawing excessive load above cooling curve",
    },
    {
        "id": "after_hours_lighting",
        "title": "After-Hours Lighting Spike",
        "zone": "Lighting",
        "multipliers": {"hvac": 1.18, "lighting": 2.75, "servers": 1.02, "plugs": 1.32, "lab": 1.1},
        "extra_kwh": {"lighting": 11.8, "hvac": 3.5},
        "description": "Multiple floor lighting zones left active outside occupancy hours",
    },
    {
        "id": "server_cooling_fault",
        "title": "Server Room Cooling Fault",
        "zone": "Servers & IT",
        "multipliers": {"hvac": 1.42, "lighting": 1.0, "servers": 1.82, "plugs": 1.04, "lab": 1.05},
        "extra_kwh": {"servers": 10.6, "hvac": 6.4},
        "description": "CRAC unit & server rack thermal runaway driving sustained spike",
    },
    {
        "id": "lab_equipment_overload",
        "title": "Unscheduled Lab Overload",
        "zone": "Lab & Equipment",
        "multipliers": {"hvac": 1.24, "lighting": 1.15, "servers": 1.06, "plugs": 1.22, "lab": 2.45},
        "extra_kwh": {"lab": 13.4, "hvac": 3.0},
        "description": "High-draw testing rigs operating simultaneously past scheduled window",
    },
    {
        "id": "standby_leak",
        "title": "Equipment Standby / Phantom Drain",
        "zone": "Elevators & Plugs",
        "multipliers": {"hvac": 1.14, "lighting": 1.12, "servers": 1.06, "plugs": 2.25, "lab": 1.20},
        "extra_kwh": {"plugs": 9.8, "lab": 2.8},
        "description": "Abnormal plug-load & elevator idle draw detected across wings",
    },
    {
        "id": "building_function",
        "title": "Building Function Equipment Surge",
        "zone": "Lab & Equipment",
        "multipliers": {"hvac": 1.48, "lighting": 1.65, "servers": 1.08, "plugs": 1.75, "lab": 2.10},
        "extra_kwh": {"lab": 9.5, "lighting": 4.2, "hvac": 5.5, "plugs": 4.8},
        "description": "Unexpected equipment usage during a building function.",
    },
]

_lock = threading.Lock()


def _base_zone_values(ts: datetime, rng: random.Random) -> Tuple[Dict[str, float], float]:
    """Compute realistic baseline kWh breakdown & ambient temperature for timestamp."""
    hour = ts.hour
    is_weekend = ts.weekday() >= 5
    day_of_year = ts.timetuple().tm_yday

    # Subtle ambient temperature curve (°C), higher midday
    seasonal_temp = 24.0 + 4.0 * math.sin((day_of_year - 80) * 2 * math.pi / 365.0)
    diurnal_temp = 5.5 * math.sin((hour - 8.5) * math.pi / 12.0)
    temp_c = round(seasonal_temp + diurnal_temp + rng.gauss(0, 0.8), 1)
    cooling_factor = 1.0 + max(0.0, (temp_c - 24.0) * 0.032)

    wk_mult_hvac = 0.42 if is_weekend else 1.0
    wk_mult_light = 0.28 if is_weekend else 1.0
    wk_mult_plugs = 0.32 if is_weekend else 1.0
    wk_mult_lab = 0.30 if is_weekend else 1.0
    wk_mult_srv = 0.94 if is_weekend else 1.0

    # Slight noise for realism
    hvac = 19.5 * _WEEKDAY_HVAC[hour] * wk_mult_hvac * cooling_factor * rng.uniform(0.93, 1.07)
    lighting = 8.4 * _WEEKDAY_LIGHT[hour] * wk_mult_light * rng.uniform(0.94, 1.06)
    servers = (8.8 + 1.1 * math.sin((hour - 9) * math.pi / 12.0)) * wk_mult_srv * rng.uniform(0.96, 1.04)
    plugs = 7.2 * _WEEKDAY_PLUGS[hour] * wk_mult_plugs * rng.uniform(0.92, 1.08)
    lab = 9.0 * _WEEKDAY_LAB[hour] * wk_mult_lab * rng.uniform(0.91, 1.09)

    zones = {
        "hvac": round(max(1.2, hvac), 2),
        "lighting": round(max(0.5, lighting), 2),
        "servers": round(max(4.5, servers), 2),
        "plugs": round(max(0.6, plugs), 2),
        "lab": round(max(0.8, lab), 2),
    }
    return zones, temp_c


def _make_record(
    idx: int,
    ts: datetime,
    zones: Dict[str, float],
    temp_c: float,
    source: str = "simulated",
    injected_scenario: Optional[str] = None,
) -> Dict[str, Any]:
    total = round(sum(zones.values()), 2)
    # Realistic power factor & voltage
    power_factor = round(0.94 - (0.04 if injected_scenario else 0.0) + random.uniform(-0.015, 0.015), 3)
    power_factor = max(0.82, min(0.99, power_factor))
    voltage = round(230.0 + random.uniform(-4.5, 4.5), 1)
    occupancy_pct = _estimate_occupancy(ts)

    return {
        "id": f"WW-{idx:05d}",
        "timestamp": ts.strftime("%Y-%m-%dT%H:%M:%S"),
        "date": ts.strftime("%Y-%m-%d"),
        "hour": ts.hour,
        "weekday": ts.strftime("%a"),
        "is_weekend": ts.weekday() >= 5,
        "total_kwh": total,
        "zones": zones,
        "temperature_c": temp_c,
        "occupancy_pct": occupancy_pct,
        "power_factor": power_factor,
        "voltage_v": voltage,
        "source": source,
        "injected_scenario": injected_scenario,
    }


def _estimate_occupancy(ts: datetime) -> int:
    h = ts.hour
    if ts.weekday() >= 5:
        if 10 <= h <= 16:
            return 18
        return 4
    if 9 <= h <= 17:
        return 88 if 10 <= h <= 16 else 72
    if h in (8, 18):
        return 46
    if h in (7, 19):
        return 22
    return 5


def generate_initial_dataset(days: int = 30, seed: int = 42) -> List[Dict[str, Any]]:
    """Generate 30 days of hourly readings with realistic injected anomalies."""
    rng = random.Random(seed)
    np.random.seed(seed)

    now = datetime.now().replace(minute=0, second=0, microsecond=0)
    total_hours = days * 24
    start = now - timedelta(hours=total_hours - 1)

    records: List[Dict[str, Any]] = []
    for i in range(total_hours):
        ts = start + timedelta(hours=i)
        zones, temp_c = _base_zone_values(ts, rng)
        records.append(_make_record(i + 1, ts, zones, temp_c, source="simulated"))

    # Inject curated realistic anomalies across the 30-day window so the dashboard
    # immediately showcases Critical and Warning detections across zones & recent hours.
    # Offsets are hours back from the latest reading.
    curated_injections = [
        # Recent anomalies (visible in 24h & 7d views) — mix of Critical & Warning
        (2, "hvac_surge", 1.02),              # 2h ago — Critical HVAC surge
        (9, "after_hours_lighting", 0.34),    # 9h ago — Warning after-hours lighting
        (19, "server_cooling_fault", 0.90),   # 19h ago — Critical server cooling
        # Last 7 days
        (38, "lab_equipment_overload", 0.32), # Warning
        (56, "hvac_surge", 0.34),             # Warning
        (74, "standby_leak", 0.90),           # Critical
        (98, "after_hours_lighting", 0.95),   # Critical
        (124, "server_cooling_fault", 0.32),  # Warning
        (148, "building_function", 0.85),     # Critical building function
        # Earlier in the 30-day history
        (210, "lab_equipment_overload", 0.30), # Warning
        (275, "standby_leak", 0.95),           # Critical
        (340, "hvac_surge", 1.05),             # Critical
        (415, "after_hours_lighting", 0.30),   # Warning
        (505, "server_cooling_fault", 0.98),   # Critical
        (590, "building_function", 0.80),      # Critical
        (660, "hvac_surge", 0.36),             # Warning
    ]

    scenario_map = {s["id"]: s for s in _ANOMALY_SCENARIOS}

    for hours_ago, sc_id, intensity in curated_injections:
        idx = total_hours - 1 - hours_ago
        if 0 <= idx < total_hours:
            rec = records[idx]
            sc = scenario_map[sc_id]
            new_zones = dict(rec["zones"])
            for zk, mult in sc["multipliers"].items():
                scaled = 1.0 + (mult - 1.0) * intensity
                new_zones[zk] = round(new_zones[zk] * scaled, 2)
            for zk, extra in sc.get("extra_kwh", {}).items():
                new_zones[zk] = round(new_zones[zk] + extra * intensity, 2)
            rec["zones"] = new_zones
            rec["total_kwh"] = round(sum(new_zones.values()), 2)
            rec["power_factor"] = round(max(0.82, rec["power_factor"] - 0.05), 3)
            rec["injected_scenario"] = sc_id

    return records


def save_readings(records: List[Dict[str, Any]]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    # Cap stored history to keep API snappy (max 1000 records)
    trimmed = records[-1000:]
    READINGS_FILE.write_text(json.dumps(trimmed), encoding="utf-8")


def load_readings(force_regenerate: bool = False) -> List[Dict[str, Any]]:
    with _lock:
        if not force_regenerate and READINGS_FILE.exists():
            try:
                data = json.loads(READINGS_FILE.read_text(encoding="utf-8"))
                if isinstance(data, list) and len(data) >= 24:
                    return data
            except Exception:
                pass
        records = generate_initial_dataset(days=30, seed=42)
        save_readings(records)
        return records


def get_scenarios() -> List[Dict[str, Any]]:
    return [
        {"id": s["id"], "title": s["title"], "zone": s["zone"], "description": s["description"]}
        for s in _ANOMALY_SCENARIOS
    ]


def append_live_reading(
    records: List[Dict[str, Any]],
    anomaly_scenario: Optional[str] = None,
    intensity: float = 1.15,
    source: str = "simulated_live",
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Append the next hourly smart-meter tick (optionally injecting an anomaly)."""
    rng = random.Random()
    if records:
        last_ts = datetime.strptime(records[-1]["timestamp"], "%Y-%m-%dT%H:%M:%S")
        next_ts = last_ts + timedelta(hours=1)
        next_idx = len(records) + 1
    else:
        next_ts = datetime.now().replace(minute=0, second=0, microsecond=0)
        next_idx = 1

    zones, temp_c = _base_zone_values(next_ts, rng)
    chosen_scenario: Optional[str] = None

    if anomaly_scenario:
        scenario_map = {s["id"]: s for s in _ANOMALY_SCENARIOS}
        if anomaly_scenario == "random":
            sc = rng.choice(_ANOMALY_SCENARIOS)
        else:
            sc = scenario_map.get(anomaly_scenario, rng.choice(_ANOMALY_SCENARIOS))
        chosen_scenario = sc["id"]
        for zk, mult in sc["multipliers"].items():
            scaled = 1.0 + (mult - 1.0) * intensity
            zones[zk] = round(zones[zk] * scaled, 2)
        for zk, extra in sc.get("extra_kwh", {}).items():
            zones[zk] = round(zones[zk] + extra * intensity, 2)
    else:
        # Rare 5% natural minor bump for realistic live monitoring feel
        if rng.random() < 0.05:
            bump_zone = rng.choice(["hvac", "lighting", "plugs"])
            zones[bump_zone] = round(zones[bump_zone] * rng.uniform(1.22, 1.38), 2)

    rec = _make_record(next_idx, next_ts, zones, temp_c, source=source, injected_scenario=chosen_scenario)
    with _lock:
        updated = list(records) + [rec]
        updated = updated[-1000:]
        save_readings(updated)
    return updated, rec


def append_custom_reading(
    records: List[Dict[str, Any]],
    total_kwh: float,
    zones: Optional[Dict[str, float]] = None,
    timestamp: Optional[datetime] = None,
    temperature_c: Optional[float] = None,
    occupancy_pct: Optional[int] = None,
    context: Optional[str] = None,
    source: str = "api_ingest",
    injected_scenario: Optional[str] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Persist a custom smart-meter or scenario reading into the energy store."""
    if timestamp is None:
        if records:
            last_ts = datetime.strptime(records[-1]["timestamp"], "%Y-%m-%dT%H:%M:%S")
            timestamp = last_ts + timedelta(hours=1)
        else:
            timestamp = datetime.now().replace(minute=0, second=0, microsecond=0)

    next_idx = len(records) + 1
    if zones:
        clean_zones = {
            "hvac": round(max(0.0, float(zones.get("hvac", 0.0))), 2),
            "lighting": round(max(0.0, float(zones.get("lighting", 0.0))), 2),
            "servers": round(max(0.0, float(zones.get("servers", 0.0))), 2),
            "plugs": round(max(0.0, float(zones.get("plugs", 0.0))), 2),
            "lab": round(max(0.0, float(zones.get("lab", 0.0))), 2),
        }
        zone_sum = sum(clean_zones.values())
        if zone_sum <= 0.0:
            clean_zones = {
                "hvac": round(total_kwh * 0.36, 2),
                "lighting": round(total_kwh * 0.14, 2),
                "servers": round(total_kwh * 0.22, 2),
                "plugs": round(total_kwh * 0.11, 2),
                "lab": round(total_kwh * 0.17, 2),
            }
    else:
        total_val = max(0.0, float(total_kwh))
        clean_zones = {
            "hvac": round(total_val * 0.36, 2),
            "lighting": round(total_val * 0.14, 2),
            "servers": round(total_val * 0.18, 2),
            "plugs": round(total_val * 0.12, 2),
            "lab": round(total_val * 0.20, 2),
        }

    temp_val = round(float(temperature_c), 1) if temperature_c is not None else 25.4
    rec = _make_record(next_idx, timestamp, clean_zones, temp_val, source=source, injected_scenario=injected_scenario)
    if occupancy_pct is not None:
        rec["occupancy_pct"] = max(0, min(100, int(occupancy_pct)))
    if context:
        rec["context"] = str(context).strip()

    with _lock:
        updated = list(records) + [rec]
        updated = updated[-1000:]
        save_readings(updated)
    return updated, rec
