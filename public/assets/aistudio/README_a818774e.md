# WattWise — AI-Powered Energy Anomaly Detection System

WattWise is a full-stack commercial building energy monitoring and AI anomaly detection platform built with **Flask**, **NumPy/Pandas**, **Chart.js** (bundled locally for offline hackathon demos), and a responsive **purple, blue & white** dashboard UI.

## Key Features

1. **Smart Energy Monitoring** — Real-time power feed (`kWh/hr`), 24h / Daily (7d) / Weekly (4w) / Monthly (30d) interactive charts, historical baseline comparison, sub-metering across 5 building zones, filterable readings table, and CSV export.
2. **AI-Based Anomaly Detection** — Hybrid ensemble combining a **pure-NumPy Isolation Forest (64 trees)**, **Seasonal Median + MAD Modified Z-Score**, and **IQR Upper Fence** outlier detection with live tunable sensitivity and automated root-cause diagnostics (`Normal`, `Warning`, `Critical`).
3. **Smart Alerts & Notifications** — Highlighted Critical & Warning alerts with date, time, excess `kWh`, cost impact, AI confidence, root-cause explanation, and persisted `Acknowledge` / `Resolve` workflows.
4. **AI Recommendations** — Dynamic, quantified energy-saving action plans linked directly to detected anomalies, with projected `kWh`, cost, and `CO₂` savings and interactive implementation tracking.
5. **Energy Analytics & Reports** — Executive analytics summary, daily wastage trends, weekday vs weekend load profiles, worst-day audit table, one-click **CSV / JSON export**, and **print-ready PDF report** layout.
6. **Smart Meter Ready Architecture** — Abstract `SmartMeterAdapter` (`backend/meter_adapter.py`) with pluggable `SimulatedMeterAdapter`, `RESTMeterAdapter`, and `MQTTMeterAdapter` scaffolds ready for real IoT meters.

## Quick Start

```bash
pip install -r requirements.txt
python app.py
```

Then open **http://127.0.0.1:5000** in your browser.

## Live Hackathon Demo Tip

- Toggle **Live Stream** in the top header to watch simulated smart-meter readings arrive every 3 seconds.
- Click **Inject Anomaly** and pick a scenario (*HVAC Chiller Surge*, *After-Hours Lighting Spike*, *Server Room Cooling Fault*, etc.) to watch WattWise detect the spike live, trigger a Critical/Warning alert banner + toast, update wastage metrics, and refresh AI recommendations.
