"""WattWise AI Anomaly Detection Engine.

Combines three complementary methods in a transparent, zero-extra-dependency
NumPy ensemble ideal for commercial building energy time series:
  1. Seasonal Hour-of-Day + Weekday/Weekend Baseline (robust Median + MAD)
  2. Statistical Modified Z-Score & IQR Upper Fence
  3. Pure-NumPy Isolation Forest on multi-feature consumption vectors
Plus a domain-aware Root-Cause Diagnostic Engine that inspects zone-level
deviations and occupancy context to generate human-readable explanations.
"""

from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from backend.config_store import get_currency_symbol
from backend.data_generator import ZONE_KEYS, ZONES

_ZONE_KEY_TO_NAME = {v: k for k, v in ZONE_KEYS.items()}

# Euler–Mascheroni constant for Isolation Forest average path length c(n)
_EULER_GAMMA = 0.5772156649


def _c_factor(n: int) -> float:
    """Average path length of unsuccessful search in a BST with n nodes."""
    if n <= 1:
        return 0.0
    if n == 2:
        return 1.0
    return 2.0 * (math.log(n - 1) + _EULER_GAMMA) - (2.0 * (n - 1) / n)


class _IsolationTree:
    """Lightweight recursive random isolation tree implemented in pure NumPy."""

    __slots__ = ("feature", "threshold", "left", "right", "size")

    def __init__(
        self,
        feature: int = -1,
        threshold: float = 0.0,
        left: Optional["_IsolationTree"] = None,
        right: Optional["_IsolationTree"] = None,
        size: int = 0,
    ) -> None:
        self.feature = feature
        self.threshold = threshold
        self.left = left
        self.right = right
        self.size = size


class PureNumpyIsolationForest:
    """Fast deterministic Isolation Forest (Liu et al., 2008) in pure NumPy."""

    def __init__(
        self,
        n_estimators: int = 64,
        max_samples: int = 128,
        random_state: int = 42,
    ) -> None:
        self.n_estimators = n_estimators
        self.max_samples = max_samples
        self.random_state = random_state
        self.trees: List[_IsolationTree] = []
        self.sample_size: int = 0

    def _build_tree(
        self,
        X: np.ndarray,
        depth: int,
        max_depth: int,
        rng: np.random.Generator,
    ) -> _IsolationTree:
        n_samples, n_features = X.shape
        if depth >= max_depth or n_samples <= 1:
            return _IsolationTree(size=n_samples)

        # Pick a feature with non-zero variance
        cols = rng.permutation(n_features)
        split_col = -1
        col_min = col_max = 0.0
        for c in cols:
            mn = float(X[:, c].min())
            mx = float(X[:, c].max())
            if mx > mn + 1e-9:
                split_col = int(c)
                col_min, col_max = mn, mx
                break

        if split_col == -1:
            return _IsolationTree(size=n_samples)

        threshold = float(rng.uniform(col_min, col_max))
        mask_left = X[:, split_col] < threshold
        left_X = X[mask_left]
        right_X = X[~mask_left]
        if len(left_X) == 0 or len(right_X) == 0:
            return _IsolationTree(size=n_samples)

        return _IsolationTree(
            feature=split_col,
            threshold=threshold,
            left=self._build_tree(left_X, depth + 1, max_depth, rng),
            right=self._build_tree(right_X, depth + 1, max_depth, rng),
        )

    def fit(self, X: np.ndarray) -> "PureNumpyIsolationForest":
        rng = np.random.default_rng(self.random_state)
        n_samples = X.shape[0]
        self.sample_size = min(self.max_samples, n_samples)
        max_depth = int(math.ceil(math.log2(max(2, self.sample_size))))
        self.trees = []
        for _ in range(self.n_estimators):
            idx = rng.choice(n_samples, size=self.sample_size, replace=False)
            self.trees.append(self._build_tree(X[idx], 0, max_depth, rng))
        return self

    def _path_length(self, x: np.ndarray, node: _IsolationTree, depth: int) -> float:
        if node.left is None or node.right is None:
            return depth + _c_factor(node.size)
        if x[node.feature] < node.threshold:
            return self._path_length(x, node.left, depth + 1)
        return self._path_length(x, node.right, depth + 1)

    def anomaly_scores(self, X: np.ndarray) -> np.ndarray:
        """Return Isolation Forest anomaly score s(x) in [0, 1] (higher = more anomalous)."""
        c = _c_factor(self.sample_size)
        if c <= 0 or not self.trees:
            return np.zeros(len(X), dtype=float)
        scores = np.zeros(len(X), dtype=float)
        n_trees = float(len(self.trees))
        for i in range(len(X)):
            x = X[i]
            avg_path = sum(self._path_length(x, t, 0) for t in self.trees) / n_trees
            scores[i] = math.pow(2.0, -avg_path / c)
        return scores


def _diagnose_root_cause(
    rec: Dict[str, Any],
    expected_total: float,
    expected_zones: Dict[str, float],
    pct_deviation: float,
    status: str,
) -> Tuple[str, str, List[Dict[str, Any]]]:
    """Identify the dominant zone driver and generate an actionable root-cause explanation."""
    if status == "Normal":
        return (
            "Normal operating profile",
            "None",
            [],
        )

    zone_devs: List[Dict[str, Any]] = []
    for zk, zname in _ZONE_KEY_TO_NAME.items():
        actual = float(rec["zones"].get(zk, 0.0))
        exp = max(0.5, float(expected_zones.get(zk, actual)))
        excess = actual - exp
        pct = (excess / exp) * 100.0
        zone_devs.append({
            "zone_key": zk,
            "zone": zname,
            "actual_kwh": round(actual, 2),
            "expected_kwh": round(exp, 2),
            "excess_kwh": round(excess, 2),
            "pct_above": round(pct, 1),
        })

    zone_devs.sort(key=lambda d: d["excess_kwh"], reverse=True)
    top = zone_devs[0]
    top_zone = top["zone"]
    top_key = top["zone_key"]
    hour = int(rec.get("hour", 12))
    is_weekend = bool(rec.get("is_weekend", False))
    after_hours = is_weekend or hour < 7 or hour >= 19
    temp_c = float(rec.get("temperature_c", 24.0))

    if rec.get("injected_scenario") == "building_function":
        reason = (
            rec.get("context")
            or f"Unexpected equipment usage during a building function — {top_zone} drew "
               f"+{top['excess_kwh']:.1f} kWh (+{top['pct_above']:.0f}%) above expected baseline."
        )
    elif rec.get("context"):
        reason = f"{rec['context']} (primary driver: {top_zone}, +{top['excess_kwh']:.1f} kWh)."
    elif top_key == "hvac":
        if after_hours:
            reason = (
                f"HVAC & Cooling ran {top['pct_above']:.0f}% above baseline (+{top['excess_kwh']:.1f} kWh) "
                f"during {'weekend' if is_weekend else 'after-hours'} — likely chiller schedule override or stuck damper."
            )
        elif temp_c >= 29.0:
            reason = (
                f"HVAC chiller surge (+{top['excess_kwh']:.1f} kWh, +{top['pct_above']:.0f}%) coinciding with "
                f"{temp_c:.1f}°C ambient temperature — inspect cooling setpoint, condenser coils, and economizer."
            )
        else:
            reason = (
                f"Unusual HVAC load spike (+{top['excess_kwh']:.1f} kWh, +{top['pct_above']:.0f}%) exceeding "
                f"thermal baseline — possible compressor short-cycling or simultaneous heating/cooling."
            )
    elif top_key == "lighting":
        if after_hours:
            reason = (
                f"After-hours lighting spike (+{top['excess_kwh']:.1f} kWh, +{top['pct_above']:.0f}%) detected "
                f"with low occupancy ({rec.get('occupancy_pct', 5)}%) — lights likely left on across vacant floors."
            )
        else:
            reason = (
                f"Lighting load elevated by +{top['excess_kwh']:.1f} kWh (+{top['pct_above']:.0f}%) — daylight "
                f"dimming sensors may be bypassed or defective ballasts increasing draw."
            )
    elif top_key == "servers":
        reason = (
            f"Server & IT rack power jumped +{top['excess_kwh']:.1f} kWh (+{top['pct_above']:.0f}%) with secondary "
            f"cooling load — investigate runaway compute job, UPS inefficiency, or CRAC cooling fault."
        )
    elif top_key == "lab":
        if after_hours:
            reason = (
                f"High-draw lab equipment active during {'weekend' if is_weekend else 'off-hours'} "
                f"(+{top['excess_kwh']:.1f} kWh, +{top['pct_above']:.0f}%) — check unscheduled test benches or furnaces."
            )
        else:
            reason = (
                f"Lab & Equipment spike (+{top['excess_kwh']:.1f} kWh, +{top['pct_above']:.0f}%) — overlapping "
                f"heavy machinery cycles causing peak demand surge."
            )
    else:  # plugs / elevators
        if after_hours:
            reason = (
                f"Abnormal standby / phantom plug load (+{top['excess_kwh']:.1f} kWh, +{top['pct_above']:.0f}%) "
                f"during unoccupied hours — check idle workstations, printers, and elevator motor standby."
            )
        else:
            reason = (
                f"Elevated Elevators & Plugs demand (+{top['excess_kwh']:.1f} kWh, +{top['pct_above']:.0f}%) — "
                f"verify VFD drive efficiency and power factor ({rec.get('power_factor', 0.92):.2f})."
            )

    if status == "Critical" and pct_deviation >= 45:
        reason = f"CRITICAL +{pct_deviation:.0f}% surge: " + reason

    return reason, top_zone, [d for d in zone_devs if d["excess_kwh"] > 0.8][:3]


def analyze_readings(
    records: List[Dict[str, Any]],
    settings: Dict[str, Any],
) -> Dict[str, Any]:
    """Run hybrid AI anomaly detection over the full readings series."""
    if not records:
        return {
            "analyzed": [],
            "anomalies": [],
            "alerts": [],
            "model_info": {},
            "summary": {},
        }

    anom_cfg = settings.get("anomaly", {})
    sensitivity = float(anom_cfg.get("sensitivity", 0.72))
    warn_pct_base = float(anom_cfg.get("warning_pct_threshold", 20.0))
    crit_pct_base = float(anom_cfg.get("critical_pct_threshold", 42.0))
    z_warn_base = float(anom_cfg.get("z_score_warning", 2.1))
    z_crit_base = float(anom_cfg.get("z_score_critical", 3.2))

    # Map sensitivity (0.3..1.0) into threshold multiplier (1.35..0.78)
    # Higher sensitivity => tighter thresholds => catches subtler anomalies.
    sens_scale = 1.35 - (sensitivity - 0.3) * (0.57 / 0.7)
    warn_pct_thr = max(10.0, warn_pct_base * sens_scale)
    crit_pct_thr = max(warn_pct_thr + 12.0, crit_pct_base * sens_scale)
    z_warn_thr = max(1.4, z_warn_base * sens_scale)
    z_crit_thr = max(z_warn_thr + 0.8, z_crit_base * sens_scale)

    n = len(records)
    totals = np.array([float(r["total_kwh"]) for r in records], dtype=float)
    zone_keys = list(ZONE_KEYS.values())
    zone_matrix = np.array(
        [[float(r["zones"].get(k, 0.0)) for k in zone_keys] for r in records],
        dtype=float,
    )
    hours = np.array([int(r["hour"]) for r in records], dtype=int)
    is_wk = np.array([1 if r["is_weekend"] else 0 for r in records], dtype=int)
    occ = np.array([float(r.get("occupancy_pct", 50.0)) for r in records], dtype=float)

    # 1. Compute robust seasonal baseline (median & MAD) per (is_weekend, hour)
    slot_med: Dict[Tuple[int, int], float] = {}
    slot_mad: Dict[Tuple[int, int], float] = {}
    slot_q1: Dict[Tuple[int, int], float] = {}
    slot_q3: Dict[Tuple[int, int], float] = {}
    slot_zone_med: Dict[Tuple[int, int], np.ndarray] = {}

    for wk in (0, 1):
        for h in range(24):
            mask = (is_wk == wk) & (hours == h)
            if mask.sum() < 2:
                mask = hours == h
            vals = totals[mask]
            if len(vals) == 0:
                vals = totals
            med = float(np.median(vals))
            mad = float(np.median(np.abs(vals - med)))
            # Guard against tiny MAD producing exploding Z-scores
            mad = max(mad, med * 0.045, 0.8)
            q1, q3 = float(np.percentile(vals, 25)), float(np.percentile(vals, 75))
            slot_med[(wk, h)] = med
            slot_mad[(wk, h)] = mad
            slot_q1[(wk, h)] = q1
            slot_q3[(wk, h)] = q3
            slot_zone_med[(wk, h)] = np.median(zone_matrix[mask], axis=0)

    expected = np.zeros(n, dtype=float)
    z_scores = np.zeros(n, dtype=float)
    iqr_flags = np.zeros(n, dtype=bool)
    pct_dev = np.zeros(n, dtype=float)
    residual = np.zeros(n, dtype=float)
    upper_band = np.zeros(n, dtype=float)
    lower_band = np.zeros(n, dtype=float)
    zone_max_ratio = np.zeros(n, dtype=float)

    for i in range(n):
        key = (int(is_wk[i]), int(hours[i]))
        med = slot_med[key]
        mad = slot_mad[key]
        q1, q3 = slot_q1[key], slot_q3[key]
        iqr = max(q3 - q1, med * 0.08, 1.0)
        upper_fence = q3 + 1.5 * iqr

        expected[i] = med
        res = totals[i] - med
        residual[i] = res
        # Iglewicz-Hoaglin Modified Z-Score
        z_scores[i] = 0.6745 * res / mad
        pct_dev[i] = (res / max(med, 0.5)) * 100.0
        iqr_flags[i] = bool(totals[i] > upper_fence)
        upper_band[i] = med * (1.0 + warn_pct_thr / 100.0)
        lower_band[i] = max(0.0, med * (1.0 - warn_pct_thr / 100.0))

        z_med = np.maximum(slot_zone_med[key], 0.5)
        zone_max_ratio[i] = float(np.max(zone_matrix[i] / z_med))

    # 2. Compute sudden rate-of-change spike signal (vs previous hour & rolling 3h mean)
    delta_prev_kwh = np.zeros(n, dtype=float)
    delta_prev_pct = np.zeros(n, dtype=float)
    for i in range(1, n):
        diff = totals[i] - totals[i - 1]
        delta_prev_kwh[i] = diff
        delta_prev_pct[i] = (diff / max(totals[i - 1], 1.0)) * 100.0

    # 3. Pure-NumPy Isolation Forest on standardized engineered feature matrix
    after_hours_arr = ((is_wk == 1) | (hours < 7) | (hours >= 19)).astype(float)
    features = np.column_stack([
        totals,
        residual,
        pct_dev,
        z_scores,
        zone_max_ratio,
        after_hours_arr,
        occ / 100.0,
    ])
    feat_mean = features.mean(axis=0)
    feat_std = np.where(features.std(axis=0) < 1e-6, 1.0, features.std(axis=0))
    X_scaled = (features - feat_mean) / feat_std

    iso_forest = PureNumpyIsolationForest(n_estimators=64, max_samples=min(160, n), random_state=42)
    iso_forest.fit(X_scaled)
    iso_scores = iso_forest.anomaly_scores(X_scaled)

    # 3. Combine scores into unified AI Anomaly Score (0-100) and classify status
    analyzed: List[Dict[str, Any]] = []
    anomalies: List[Dict[str, Any]] = []
    tariff = float(settings.get("tariff_per_kwh", 8.5))
    co2_factor = float(settings.get("co2_kg_per_kwh", 0.71))

    for i, rec in enumerate(records):
        z = float(z_scores[i])
        pct = float(pct_dev[i])
        iso = float(iso_scores[i])
        exp_val = float(expected[i])
        res_val = float(residual[i])
        is_positive_spike = res_val > 0

        # Normalize individual signals to [0, 1]
        z_norm = min(1.0, max(0.0, z / 4.5))
        pct_norm = min(1.0, max(0.0, pct / 60.0))
        iso_norm = min(1.0, max(0.0, (iso - 0.42) / 0.30))

        # Only treat positive spikes as energy-wastage anomalies (drops may be shutdowns)
        if is_positive_spike:
            ai_score = round((0.40 * z_norm + 0.35 * pct_norm + 0.25 * iso_norm) * 100.0, 1)
        else:
            ai_score = round(min(22.0, iso_norm * 20.0), 1)

        if is_positive_spike and (
            pct >= crit_pct_thr
            or (z >= z_crit_thr * 1.4 and pct >= warn_pct_thr * 1.85)
        ):
            status = "Critical"
        elif is_positive_spike and (
            pct >= warn_pct_thr
            or z >= z_warn_thr
            or (bool(iqr_flags[i]) and pct >= 14.0)
            or (iso >= 0.58 and pct >= 15.0)
            or ai_score >= 42.0
        ):
            status = "Warning"
        else:
            status = "Normal"

        sudden_spike = bool(is_positive_spike and delta_prev_pct[i] >= max(32.0, warn_pct_thr * 1.4) and delta_prev_kwh[i] >= 8.0)

        key = (int(is_wk[i]), int(hours[i]))
        exp_zones = {
            zk: round(float(slot_zone_med[key][zi]), 2)
            for zi, zk in enumerate(zone_keys)
        }
        reason, top_zone, zone_drivers = _diagnose_root_cause(
            rec, exp_val, exp_zones, pct, status
        )

        # Calibrated confidence score
        confidence = round(min(99.0, 58.0 + ai_score * 0.42), 1) if status != "Normal" else round(max(85.0, 99.0 - ai_score * 0.35), 1)
        excess_kwh = round(max(0.0, res_val), 2)
        excess_cost = round(excess_kwh * tariff, 2)

        item = {
            **rec,
            "expected_kwh": round(exp_val, 2),
            "upper_band_kwh": round(float(upper_band[i]), 2),
            "lower_band_kwh": round(float(lower_band[i]), 2),
            "expected_zones": exp_zones,
            "deviation_kwh": round(res_val, 2),
            "deviation_pct": round(pct, 1),
            "excess_kwh": excess_kwh,
            "excess_cost": excess_cost,
            "excess_co2_kg": round(excess_kwh * co2_factor, 2),
            "z_score": round(z, 2),
            "isolation_score": round(iso, 3),
            "iqr_outlier": bool(iqr_flags[i]),
            "delta_prev_kwh": round(float(delta_prev_kwh[i]), 2),
            "delta_prev_pct": round(float(delta_prev_pct[i]), 1),
            "sudden_spike": sudden_spike,
            "ai_score": ai_score,
            "confidence_pct": confidence,
            "status": status,
            "primary_zone": top_zone,
            "reason": reason,
            "zone_drivers": zone_drivers,
        }
        analyzed.append(item)
        if status != "Normal":
            anomalies.append(item)

    # Sort anomalies newest first
    anomalies.sort(key=lambda r: r["timestamp"], reverse=True)

    # Build hourly baseline profile summary for analytics charts
    weekday_profile = [round(slot_med[(0, h)], 2) for h in range(24)]
    weekend_profile = [round(slot_med[(1, h)], 2) for h in range(24)]

    crit_count = sum(1 for a in anomalies if a["status"] == "Critical")
    warn_count = sum(1 for a in anomalies if a["status"] == "Warning")
    total_kwh = float(sum(r["total_kwh"] for r in analyzed))
    total_excess_kwh = float(sum(a["excess_kwh"] for a in anomalies))
    wastage_pct = round((total_excess_kwh / max(total_kwh, 1.0)) * 100.0, 2)

    return {
        "analyzed": analyzed,
        "anomalies": anomalies,
        "model_info": {
            "name": "WattWise Hybrid Ensemble v2.1",
            "methods": [
                "Pure-NumPy Isolation Forest (64 trees)",
                "Seasonal Median + MAD Modified Z-Score",
                "IQR Upper Fence Outlier Detection",
            ],
            "features_count": 7,
            "samples_analyzed": n,
            "sensitivity": sensitivity,
            "thresholds": {
                "warning_pct": round(warn_pct_thr, 1),
                "critical_pct": round(crit_pct_thr, 1),
                "z_warning": round(z_warn_thr, 2),
                "z_critical": round(z_crit_thr, 2),
            },
        },
        "profiles": {
            "weekday_hourly_baseline": weekday_profile,
            "weekend_hourly_baseline": weekend_profile,
        },
        "summary": {
            "total_kwh": round(total_kwh, 2),
            "avg_hourly_kwh": round(total_kwh / max(n, 1), 2),
            "total_excess_kwh": round(total_excess_kwh, 2),
            "wastage_pct": wastage_pct,
            "anomaly_count": len(anomalies),
            "critical_count": crit_count,
            "warning_count": warn_count,
            "normal_count": n - len(anomalies),
            "anomaly_rate_pct": round(len(anomalies) / max(n, 1) * 100.0, 2),
        },
    }


def analyze_single_consumption(
    current_kwh: float,
    settings: Dict[str, Any],
    normal_kwh: Optional[float] = None,
    historical_kwh: Optional[List[float]] = None,
    period: str = "day",
    zone: str = "Building Main / Event Equipment",
    context: Optional[str] = None,
    timestamp_str: Optional[str] = None,
) -> Dict[str, Any]:
    """Analyze a single consumption value (e.g., 180 kWh/day vs 100 kWh/day normal).

    Supports either an explicit `normal_kwh` baseline, a `historical_kwh` series
    (for empirical median/MAD & mean/std), or both. Computes anomaly severity,
    sudden-increase flag, excess energy, electricity cost, CO2 impact, alert
    object, and explanation.
    """
    actual = round(max(0.0, float(current_kwh)), 2)
    hist_clean = [float(x) for x in (historical_kwh or []) if float(x) >= 0]

    if hist_clean:
        arr = np.array(hist_clean, dtype=float)
        baseline = float(np.median(arr))
        mad = max(float(np.median(np.abs(arr - baseline))), baseline * 0.08, 1.0)
        std_est = max(float(arr.std()), baseline * 0.08, 1.0)
        baseline_source = f"historical ({len(hist_clean)} readings)"
    elif normal_kwh is not None and float(normal_kwh) > 0:
        baseline = float(normal_kwh)
        # Typical commercial daily CV ≈ 10% when no raw history array is supplied
        std_est = max(baseline * 0.10, 1.0)
        mad = std_est * 0.6745
        baseline_source = "configured normal baseline"
    else:
        baseline = 100.0
        std_est = 10.0
        mad = 6.745
        baseline_source = "default reference baseline"

    baseline = round(baseline, 2)
    deviation_kwh = round(actual - baseline, 2)
    excess_kwh = round(max(0.0, deviation_kwh), 2)
    deviation_pct = round((deviation_kwh / max(baseline, 0.01)) * 100.0, 1)
    z_score = round(deviation_kwh / max(std_est, 0.01), 2)
    mod_z = round(0.6745 * deviation_kwh / max(mad, 0.01), 2)

    anom_cfg = settings.get("anomaly", {})
    sensitivity = float(anom_cfg.get("sensitivity", 0.72))
    sens_scale = 1.35 - (sensitivity - 0.3) * (0.57 / 0.7)
    warn_pct_thr = max(10.0, float(anom_cfg.get("warning_pct_threshold", 20.0)) * sens_scale)
    crit_pct_thr = max(warn_pct_thr + 12.0, float(anom_cfg.get("critical_pct_threshold", 42.0)) * sens_scale)

    is_positive = deviation_kwh > 0
    z_norm = min(1.0, max(0.0, z_score / 5.0))
    pct_norm = min(1.0, max(0.0, deviation_pct / 75.0))
    ai_score = round((0.50 * z_norm + 0.50 * pct_norm) * 100.0, 1) if is_positive else 0.0

    if is_positive and (deviation_pct >= crit_pct_thr or z_score >= 3.5 or ai_score >= 72.0):
        status = "Critical"
    elif is_positive and (deviation_pct >= warn_pct_thr or z_score >= 2.0 or ai_score >= 38.0):
        status = "Warning"
    else:
        status = "Normal"

    sudden_increase = bool(is_positive and deviation_pct >= warn_pct_thr)
    confidence_pct = round(min(99.0, 62.0 + ai_score * 0.37), 1) if status != "Normal" else 94.0

    tariff = float(settings.get("tariff_per_kwh", 8.5))
    co2_factor = float(settings.get("co2_kg_per_kwh", 0.71))
    currency = settings.get("currency", "INR")
    symbol = get_currency_symbol(currency)

    normal_cost = round(baseline * tariff, 2)
    actual_cost = round(actual * tariff, 2)
    excess_cost = round(excess_kwh * tariff, 2)
    excess_co2_kg = round(excess_kwh * co2_factor, 2)

    if status == "Normal":
        reason = f"Consumption ({actual} kWh/{period}) is within normal range of expected {baseline} kWh/{period}."
    elif context and str(context).strip():
        reason = str(context).strip()
    else:
        reason = (
            f"Sudden +{deviation_pct:.1f}% consumption spike (+{excess_kwh:.1f} kWh/{period}) in {zone} "
            f"— check for unscheduled equipment, HVAC override, or after-hours lighting loads."
        )

    now_ts = timestamp_str or datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    ts_obj = datetime.strptime(now_ts[:19], "%Y-%m-%dT%H:%M:%S")

    alert: Optional[Dict[str, Any]] = None
    if status != "Normal":
        alert = {
            "id": f"ALT-ANL-{ts_obj.strftime('%Y%m%d%H%M%S')}",
            "severity": status,
            "state": "Active",
            "title": f"{status} Energy Anomaly: +{excess_kwh:.1f} kWh/{period} above normal",
            "timestamp": now_ts,
            "date_label": ts_obj.strftime("%b %d, %Y"),
            "time_label": ts_obj.strftime("%H:%M"),
            "zone": zone,
            "actual_kwh": actual,
            "expected_kwh": baseline,
            "excess_kwh": excess_kwh,
            "excess_pct": deviation_pct,
            "excess_cost": excess_cost,
            "currency_symbol": symbol,
            "ai_score": ai_score,
            "confidence_pct": confidence_pct,
            "reason": reason,
        }

    return {
        "period": period,
        "zone": zone,
        "timestamp": now_ts,
        "baseline_source": baseline_source,
        "normal_kwh": baseline,
        "actual_kwh": actual,
        "deviation_kwh": deviation_kwh,
        "excess_kwh": excess_kwh,
        "deviation_pct": deviation_pct,
        "sudden_increase": sudden_increase,
        "status": status,
        "is_anomaly": status != "Normal",
        "z_score": z_score,
        "modified_z_score": mod_z,
        "ai_score": ai_score,
        "confidence_pct": confidence_pct,
        "thresholds": {
            "warning_pct": round(warn_pct_thr, 1),
            "critical_pct": round(crit_pct_thr, 1),
        },
        "cost_analysis": {
            "currency": currency,
            "currency_symbol": symbol,
            "tariff_per_kwh": tariff,
            "normal_cost": normal_cost,
            "actual_cost": actual_cost,
            "excess_cost": excess_cost,
            "projected_monthly_excess_kwh": round(excess_kwh * (30.0 if period == "day" else 720.0), 1),
            "projected_monthly_excess_cost": round(excess_cost * (30.0 if period == "day" else 720.0), 2),
            "excess_co2_kg": excess_co2_kg,
        },
        "possible_reason": reason,
        "alert": alert,
    }
