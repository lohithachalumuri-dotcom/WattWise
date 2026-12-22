"""Smart Meter Adapter Layer — Architecture ready for real IoT meter integration.

Swap `SimulatedMeterAdapter` for `RESTMeterAdapter` or `MQTTMeterAdapter`
(or a Modbus TCP adapter) without touching analytics or dashboard code.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from backend.data_generator import append_live_reading


class SmartMeterAdapter(ABC):
    """Unified interface for all WattWise electricity meter data sources."""

    @abstractmethod
    def mode_name(self) -> str:
        ...

    @abstractmethod
    def health_check(self) -> Dict[str, Any]:
        ...

    @abstractmethod
    def fetch_next_reading(
        self,
        existing_records: List[Dict[str, Any]],
        anomaly_scenario: Optional[str] = None,
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        ...


class SimulatedMeterAdapter(SmartMeterAdapter):
    """Default realistic commercial building simulator for demos & testing."""

    def __init__(self, device_id: str = "WW-METER-MAIN-01") -> None:
        self.device_id = device_id

    def mode_name(self) -> str:
        return "simulated"

    def health_check(self) -> Dict[str, Any]:
        return {
            "status": "online",
            "mode": "simulated",
            "device_id": self.device_id,
            "protocol": "Internal Physics-Informed Simulator",
            "latency_ms": 4,
            "message": "Simulated smart meter streaming 5 sub-metering zones.",
            "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        }

    def fetch_next_reading(
        self,
        existing_records: List[Dict[str, Any]],
        anomaly_scenario: Optional[str] = None,
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        return append_live_reading(
            existing_records,
            anomaly_scenario=anomaly_scenario,
            source="simulated_live",
        )


class RESTMeterAdapter(SmartMeterAdapter):
    """Scaffold adapter ready to poll a real smart-meter HTTP/REST gateway."""

    def __init__(self, endpoint_url: str, device_id: str = "WW-METER-MAIN-01") -> None:
        self.endpoint_url = endpoint_url
        self.device_id = device_id

    def mode_name(self) -> str:
        return "rest"

    def health_check(self) -> Dict[str, Any]:
        return {
            "status": "standby",
            "mode": "rest",
            "device_id": self.device_id,
            "endpoint": self.endpoint_url,
            "protocol": "HTTP/REST JSON Polling (RFC 8259)",
            "message": (
                "REST adapter configured. Deploy with valid meter gateway URL & "
                "Bearer token to ingest live smart-meter payloads (falling back to "
                "simulation in offline demo mode)."
            ),
            "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        }

    def fetch_next_reading(
        self,
        existing_records: List[Dict[str, Any]],
        anomaly_scenario: Optional[str] = None,
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        # In production: requests.get(self.endpoint_url, headers=..., timeout=5)
        # Normalize payload into {"timestamp", "total_kwh", "zones", "voltage_v", "power_factor"}
        return append_live_reading(
            existing_records,
            anomaly_scenario=anomaly_scenario,
            source="rest_fallback_sim",
        )


class MQTTMeterAdapter(SmartMeterAdapter):
    """Scaffold adapter ready to subscribe to MQTT IoT energy meters (e.g., Shelly, PZEM, Modbus-MQTT)."""

    def __init__(self, broker: str, topic: str, device_id: str = "WW-METER-MAIN-01") -> None:
        self.broker = broker
        self.topic = topic
        self.device_id = device_id

    def mode_name(self) -> str:
        return "mqtt"

    def health_check(self) -> Dict[str, Any]:
        return {
            "status": "standby",
            "mode": "mqtt",
            "device_id": self.device_id,
            "broker": self.broker,
            "topic": self.topic,
            "protocol": "MQTT v3.1.1 / v5.0 (paho-mqtt ready)",
            "message": (
                f"MQTT adapter configured for topic '{self.topic}'. Install paho-mqtt "
                "and connect broker credentials to stream real-time CT clamp readings."
            ),
            "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        }

    def fetch_next_reading(
        self,
        existing_records: List[Dict[str, Any]],
        anomaly_scenario: Optional[str] = None,
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        return append_live_reading(
            existing_records,
            anomaly_scenario=anomaly_scenario,
            source="mqtt_fallback_sim",
        )


def create_meter_adapter(settings: Dict[str, Any]) -> SmartMeterAdapter:
    """Factory returning the configured smart meter adapter."""
    sm = settings.get("smart_meter", {})
    mode = sm.get("mode", "simulated")
    device_id = sm.get("device_id", "WW-METER-MAIN-01")
    if mode == "rest":
        return RESTMeterAdapter(sm.get("endpoint_url", ""), device_id=device_id)
    if mode == "mqtt":
        return MQTTMeterAdapter(sm.get("mqtt_broker", ""), sm.get("mqtt_topic", "wattwise/power"), device_id=device_id)
    return SimulatedMeterAdapter(device_id=device_id)
