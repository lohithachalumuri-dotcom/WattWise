# WattWise — Testing & Deployment Notes

Contributed by: Narayanagari Hamsini

## Live Test Scenarios
1. **Why WattWise? Comparison:** Switch between *Existing Approach* and *With WattWise* on the same reading to confirm baseline, cause, recommendation, and savings appear clearly.
2. **Event Simulation:** Use *Simulate Event* in the top bar to inject an unusual spike and confirm the Dashboard banner, chart, and Alerts badge update immediately.
3. **Custom Usage Comparison:** In *Anomaly Detection*, click *Load 100 vs 180 Example* to verify +80% deviation scoring, cost impact, CO2 impact, and targeted recommendations.
4. **CSV Import & Reset:** In *Settings → Import CSV Meter Data*, download the sample CSV template, upload it back (or upload a spreadsheet with `Timestamp` and `Total kWh`), confirm anomalies populate, then test *Reset Sample Data*.
5. **Alert & Savings Flow:** Acknowledge and resolve an alert in *Alerts*, then mark a recommendation as implemented in *Recommendations* to verify realized savings update.
6. **Report Export:** Open *Reports* and verify CSV, JSON, and Print/PDF exports work cleanly.

## Deployment Summary
- **Build command:** `npm run build`
- **Output directory:** `dist`
- **Node version:** `22`
- **Config file:** `netlify.toml` (auto-deploys from `main` branch on push)
