"""Persistent JSON configuration & alert state store for WattWise."""

from __future__ import annotations

import copy
import json
import threading
from pathlib import Path
from typing import Any, Dict

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
SETTINGS_FILE = DATA_DIR / "settings.json"
ALERT_STATES_FILE = DATA_DIR / "alert_states.json"
REC_STATES_FILE = DATA_DIR / "recommendation_states.json"

CURRENCY_RATES: Dict[str, Dict[str, Any]] = {
    "INR": {"symbol": "₹", "default_tariff": 8.50, "label": "INR (₹)"},
    "USD": {"symbol": "$", "default_tariff": 0.14, "label": "USD ($)"},
    "EUR": {"symbol": "€", "default_tariff": 0.22, "label": "EUR (€)"},
    "GBP": {"symbol": "£", "default_tariff": 0.24, "label": "GBP (£)"},
}

DEFAULT_SETTINGS: Dict[str, Any] = {
    "facility_name": "WattWise Innovation Campus",
    "facility_type": "Commercial Office & Lab Complex",
    "floor_area_sqft": 48500,
    "operating_hours_start": 8,
    "operating_hours_end": 19,
    "currency": "INR",
    "tariff_per_kwh": 8.50,
    "co2_kg_per_kwh": 0.71,
    "monthly_budget_kwh": 32000,
    "anomaly": {
        "sensitivity": 0.72,  # 0.3 (strict/low) to 1.0 (sensitive/high)
        "warning_pct_threshold": 20.0,
        "critical_pct_threshold": 42.0,
        "z_score_warning": 2.1,
        "z_score_critical": 3.2,
    },
    "notifications": {
        "email_enabled": True,
        "email_recipient": "facilities@wattwise.io",
        "sound_enabled": False,
        "critical_only_popup": False,
    },
    "smart_meter": {
        "mode": "simulated",  # simulated | rest | mqtt
        "poll_interval_sec": 3,
        "endpoint_url": "https://meters.example.com/api/v1/readings",
        "mqtt_broker": "mqtt://broker.example.com:1883",
        "mqtt_topic": "wattwise/building-a/power",
        "device_id": "WW-METER-MAIN-01",
    },
}

_lock = threading.Lock()


def _ensure_data_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def _deep_merge(base: Dict[str, Any], override: Dict[str, Any]) -> Dict[str, Any]:
    result = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict):
            result[k] = _deep_merge(result[k], v)
        else:
            result[k] = v
    return result


def load_settings() -> Dict[str, Any]:
    with _lock:
        _ensure_data_dir()
        if not SETTINGS_FILE.exists():
            SETTINGS_FILE.write_text(json.dumps(DEFAULT_SETTINGS, indent=2), encoding="utf-8")
            return copy.deepcopy(DEFAULT_SETTINGS)
        try:
            saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                return _deep_merge(DEFAULT_SETTINGS, saved)
        except Exception:
            pass
        return copy.deepcopy(DEFAULT_SETTINGS)


def save_settings(updates: Dict[str, Any]) -> Dict[str, Any]:
    with _lock:
        _ensure_data_dir()
        current = copy.deepcopy(DEFAULT_SETTINGS)
        if SETTINGS_FILE.exists():
            try:
                saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
                if isinstance(saved, dict):
                    current = _deep_merge(current, saved)
            except Exception:
                pass
        merged = _deep_merge(current, updates or {})
        # Clamp sensitivity safely
        sens = merged["anomaly"].get("sensitivity", 0.72)
        try:
            sens = float(sens)
        except (TypeError, ValueError):
            sens = 0.72
        merged["anomaly"]["sensitivity"] = max(0.3, min(1.0, round(sens, 2)))

        try:
            merged["tariff_per_kwh"] = max(0.01, float(merged.get("tariff_per_kwh", 8.5)))
        except (TypeError, ValueError):
            merged["tariff_per_kwh"] = 8.5

        if merged.get("currency") not in CURRENCY_RATES:
            merged["currency"] = "INR"

        SETTINGS_FILE.write_text(json.dumps(merged, indent=2), encoding="utf-8")
        return merged


def get_currency_symbol(currency_code: str) -> str:
    return CURRENCY_RATES.get(currency_code, CURRENCY_RATES["INR"])["symbol"]


def load_alert_states() -> Dict[str, str]:
    with _lock:
        _ensure_data_dir()
        if not ALERT_STATES_FILE.exists():
            return {}
        try:
            data = json.loads(ALERT_STATES_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}


def save_alert_state(alert_id: str, status: str) -> Dict[str, str]:
    with _lock:
        _ensure_data_dir()
        data = {}
        if ALERT_STATES_FILE.exists():
            try:
                loaded = json.loads(ALERT_STATES_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                data = {}
        data[alert_id] = status
        ALERT_STATES_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
        return data


def save_alert_states_bulk(states: Dict[str, str]) -> Dict[str, str]:
    with _lock:
        _ensure_data_dir()
        data = {}
        if ALERT_STATES_FILE.exists():
            try:
                loaded = json.loads(ALERT_STATES_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                data = {}
        data.update(states)
        ALERT_STATES_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
        return data


def load_rec_states() -> Dict[str, bool]:
    with _lock:
        _ensure_data_dir()
        if not REC_STATES_FILE.exists():
            return {}
        try:
            data = json.loads(REC_STATES_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}


def save_rec_state(rec_id: str, implemented: bool) -> Dict[str, bool]:
    with _lock:
        _ensure_data_dir()
        data = {}
        if REC_STATES_FILE.exists():
            try:
                loaded = json.loads(REC_STATES_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                data = {}
        data[rec_id] = bool(implemented)
        REC_STATES_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
        return data


def clear_runtime_states() -> None:
    with _lock:
        for path in (ALERT_STATES_FILE, REC_STATES_FILE):
            if path.exists():
                try:
                    path.unlink()
                except Exception:
                    pass
