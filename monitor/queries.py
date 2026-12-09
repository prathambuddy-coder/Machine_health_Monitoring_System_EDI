"""Read-side API over persisted, mode-scoped telemetry."""

import statistics
import time
from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from .app import Mode, alerts, db, history, read, models, samples, defaults
from .analysis import NOMINAL

router = APIRouter(prefix="/api")
machine = {"id": "M-001", "name": "DC Geared Motor", "device_id": "ESP32-001"}


@router.get("/machines")
def machines():
    return [machine]


@router.get("/machines/{identifier}")
def asset(identifier: str):
    if identifier != machine["id"]:
        raise HTTPException(404, "Unknown machine")
    return machine


@router.get("/sensors/history")
def readings(mode: Mode = "demo", minutes: int = 60):
    with db.connect() as c:
        return history(c, mode, 10000, time.time() - minutes * 60)


@router.get("/sensors/latest")
def latest(mode: Mode = "demo"):
    with db.connect() as c:
        rows = history(c, mode, 1)
        return rows[-1] if rows else {}


@router.get("/machines/{identifier}/status")
def machine_status(identifier: str, mode: Mode = "demo"):
    asset(identifier)
    return status(mode)


@router.get("/sensors/status")
def status(mode: Mode = "demo"):
    r = latest(mode)
    return {
        "connected": time.time() - r.get("time", 0) < 20,
        "last_received": r.get("received"),
        "sensors": r.get("sensor_status", {}),
    }


@router.get("/sensors/statistics")
def stats(mode: Mode = "demo", minutes: int = 60):
    rows = readings(mode, minutes)
    result = {}
    for k in NOMINAL:
        vals = [r[k] for r in rows if r[k] is not None]
        if vals:
            result[k] = {
                "min": min(vals),
                "max": max(vals),
                "mean": statistics.mean(vals),
            }
    return result


@router.get("/health/latest")
@router.get("/health/breakdown")
def health(mode: Mode = "demo"):
    r = latest(mode)
    return {
        k: r.get(k)
        for k in ("time", "health", "components", "condition", "baseline_version")
    }


@router.get("/health/history")
def health_history(mode: Mode = "demo", minutes: int = 60):
    return [
        {k: r[k] for k in ("time", "health", "condition")}
        for r in readings(mode, minutes)
    ]


@router.get("/energy/latest")
def energy(mode: Mode = "demo"):
    r = latest(mode)
    return {
        k: r.get(k)
        for k in ("time", "power_w", "energy_wh", "performance", "power_source")
    }


@router.get("/energy/history")
def energy_history(mode: Mode = "demo", minutes: int = 60):
    return [
        {k: r[k] for k in ("time", "power_w", "energy_wh", "performance")}
        for r in readings(mode, minutes)
    ]


@router.get("/reports/summary")
@router.get("/energy/summary")
@router.get("/energy/analytics")
def summary(mode: Mode = "demo", minutes: int = 60):
    rows = readings(mode, minutes)
    return {
        "mode": mode,
        "minutes": minutes,
        "count": len(rows),
        "energy_wh": rows[-1]["energy_wh"] - rows[0]["energy_wh"] if rows else None,
        "latest": rows[-1] if rows else None,
    }


@router.get("/anomalies")
def anomalies(mode: Mode = "demo", minutes: int = 60):
    return [
        r for r in readings(mode, minutes) if r["violations"] or r["ml"] == "Anomaly"
    ]


@router.get("/anomalies/latest")
def last_anomaly(mode: Mode = "demo"):
    rows = anomalies(mode)
    return rows[-1] if rows else None


@router.get("/anomalies/statistics")
def anomaly_counts(mode: Mode = "demo"):
    rows = anomalies(mode)
    return {k: sum(r["condition"] == k for r in rows) for k in ("Warning", "Critical")}


@router.get("/anomalies/{identifier}")
def anomaly(identifier: int, mode: Mode = "demo"):
    with db.connect() as c:
        r = c.execute(
            select(samples.c.data).where(
                samples.c.mode == mode, samples.c.seq == identifier
            )
        ).scalar()
        if not r or not (r["violations"] or r["ml"] == "Anomaly"):
            raise HTTPException(404, "Anomaly unavailable")
        return r


@router.get("/alerts")
def notifications(mode: Mode = "demo"):
    with db.connect() as c:
        return [
            dict(r)
            for r in c.execute(
                select(alerts).where(alerts.c.mode == mode).order_by(alerts.c.id.desc())
            ).mappings()
        ]


@router.get("/alerts/active")
def active(mode: Mode = "demo"):
    return [r for r in notifications(mode) if r["status"] != "Resolved"]


@router.get("/calibration/baseline")
def reference(mode: Mode = "demo"):
    with db.connect() as c:
        return read(c, mode + ".baseline", {})


@router.get("/calibration/status")
def calibration(mode: Mode = "demo"):
    with db.connect() as c:
        s = read(c, mode + ".cal", {})
        return {
            "active": s.get("active", False),
            "count": len(s.get("rows", [])),
            "target": 60,
        }


@router.get("/ml/status")
def ml(mode: Mode = "demo"):
    return {"trained": mode in models, "algorithm": "Isolation Forest"}


@router.get("/ml/models")
def model_list(mode: Mode = "demo"):
    return [ml(mode)] if mode in models else []


@router.get("/calibration/history")
def calibration_history(mode: Mode = "demo"):
    with db.connect() as c:
        return read(c, mode + ".calibrations", [])


@router.get("/ml/evaluation")
def evaluation(mode: Mode = "demo"):
    if mode not in models:
        return {"available": False, "reason": "Train a model first"}
    if mode != "demo":
        return {
            "available": False,
            "reason": "Labeled validation windows from this source required",
        }
    from .analysis import WEIGHTS, analyze, simulate, SCENARIOS
    from sklearn.metrics import confusion_matrix, precision_recall_fscore_support

    evidence = []
    labels = []
    for scenario in SCENARIOS[:7]:
        for i in range(24):
            packet = simulate(i, time.time() - i * 17, scenario, 60)
            reading = analyze(packet, {}, None, time.time())
            evidence.append([reading[k] for k in WEIGHTS])
            labels.append(int(scenario != SCENARIOS[0]))
    predicted = (models[mode].predict(evidence) == -1).astype(int)
    precision, recall, f1, _ = precision_recall_fscore_support(
        labels, predicted, average="binary", zero_division=0
    )
    return {
        "available": True,
        "dataset": "Fresh synthetic scenario samples",
        "count": len(labels),
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "confusion_matrix": confusion_matrix(labels, predicted, labels=[0, 1]).tolist(),
    }


@router.get("/ai/latest-decision")
def decision(mode: Mode = "demo"):
    with db.connect() as c:
        return read(c, mode + ".decision", {})


@router.get("/ai/decisions")
def decisions(mode: Mode = "demo"):
    with db.connect() as c:
        return read(c, mode + ".decisions", [])


@router.get("/ai/decisions/{identifier}")
def decision_detail(identifier: int, mode: Mode = "demo"):
    for item in decisions(mode):
        if item["id"] == identifier:
            return item
    raise HTTPException(404, "Unknown decision")


@router.get("/ai/performance")
def performance(mode: Mode = "demo"):
    rows = decisions(mode)
    return {
        "evaluations": len(rows),
        "von": sum(r["source"] == "Von System One" for r in rows),
        "fallback": sum(r["source"] == "Rule-based fallback" for r in rows),
    }


@router.get("/ai/model-status")
def model_status():
    import os

    return {
        "configured": bool(os.getenv("VON_BASE_URL")),
        "fallback": "Rule-based fallback",
    }


@router.get("/demo/status")
def settings():
    with db.connect() as c:
        return read(c, "demo.settings", defaults)


from pydantic import BaseModel, Field, model_validator
from .app import write
from .analysis import WEIGHTS


class Policy(BaseModel):
    warning: float = Field(3, gt=0, le=100)
    critical: float = Field(6, gt=0, le=200)
    weights: dict[str, float] = Field(default_factory=lambda: dict(WEIGHTS))

    @model_validator(mode="after")
    def valid(self):
        if self.critical <= self.warning:
            raise ValueError("Critical must exceed warning")
        if (
            set(self.weights) != set(WEIGHTS)
            or any(not 0 <= v <= 1 for v in self.weights.values())
            or abs(sum(self.weights.values()) - 1) > 0.00001
        ):
            raise ValueError("Supply four nonnegative weights totaling one")
        return self


@router.get("/settings")
def get_policy(mode: Mode = "demo"):
    with db.connect() as c:
        return read(c, mode + ".policy", Policy().model_dump())


@router.patch("/settings")
def save_policy(policy: Policy, mode: Mode = "demo"):
    with db.begin() as c:
        write(c, mode + ".policy", policy.model_dump())
    return policy


@router.get("/system/health")
@router.get("/system/status")
def system():
    with db.connect() as c:
        c.execute(select(1))
    return {"status": "online", "database": "connected"}

