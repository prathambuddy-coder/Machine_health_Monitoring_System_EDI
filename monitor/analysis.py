import math
import random
import statistics
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

WEIGHTS = {
    "vibration_rms": 0.4,
    "temperature_c": 0.3,
    "current_ma": 0.2,
    "voltage_v": 0.1,
}
AC_WEIGHTS = {
    "current_ma": 0.4,
    "power_w": 0.4,
    "voltage_v": 0.2,
}
FLOORS = {
    "vibration_rms": 0.025,
    "temperature_c": 1.4,
    "current_ma": 18,
    "voltage_v": 0.13,
    "power_w": 0.22,
}
AC_FLOORS = {
    "voltage_v": 2.5,
    "current_ma": 25.0,
    "power_w": 5.0,
    "temperature_c": 1.4,
    "vibration_rms": 0.025,
}
NOMINAL = {
    "vibration_rms": 0.24,
    "temperature_c": 33,
    "current_ma": 285,
    "voltage_v": 12,
    "power_w": 3.42,
}
MACHINE_CATALOG = {
    "M-001": {
        "id": "M-001",
        "name": "DC Geared Motor",
        "device_id": "ESP32-001",
        "spec": "12 V DC · Motor test bench",
        "kind": "dc_motor",
    },
    "M-002": {
        "id": "M-002",
        "name": 'AC Load 1 · LED TV 43"',
        "device_id": "ZEN-AC-65",
        "spec": "230 V 50 Hz · 100 W · Utility Grid",
        "kind": "ac_load",
    },
    "M-003": {
        "id": "M-003",
        "name": 'AC Load 2 · LED TV 43"',
        "device_id": "ZEN-AC-68",
        "spec": "230 V 50 Hz · 100 W · Utility Grid",
        "kind": "ac_load",
    },
    "M-004": {
        "id": "M-004",
        "name": 'AC Load 3 · LED TV 43"',
        "device_id": "ZEN-AC-69",
        "spec": "230 V 50 Hz · 100 W · Utility Grid",
        "kind": "ac_load",
    },
}
SCENARIOS = [
    "Normal operation",
    "Temperature rise",
    "Abnormal vibration",
    "Excess current",
    "Abnormal voltage",
    "Excess power",
    "Combined abnormalities",
    "Sensor disconnection",
    "Communication loss",
    "Recovery",
]
SENSORS = {
    "ina219": ["voltage_v", "current_ma", "power_w"],
    "ds18b20": ["temperature_c"],
    "mpu6050": ["vibration_rms", "acceleration_x", "acceleration_y", "acceleration_z"],
    "ac_meter": ["voltage_v", "current_ma", "power_w"],
}
DC_SENSORS = ("ina219", "ds18b20", "mpu6050")


def machine_profile(sensor_status: dict[str, bool] | None):
    if sensor_status and "ac_meter" in sensor_status:
        return AC_WEIGHTS, AC_FLOORS, tuple(AC_WEIGHTS)
    return WEIGHTS, FLOORS, tuple(WEIGHTS)


class Packet(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")
    machine_id: str = Field(pattern=r"^M-\d{3}$")
    device_id: Literal["ESP32-001"]
    sequence_id: int = Field(ge=0)
    timestamp: datetime | None = None
    voltage_v: float | None = Field(None, ge=0, le=32)
    current_ma: float | None = Field(None, ge=0, le=3200)
    power_w: float | None = Field(None, ge=0, le=103)
    temperature_c: float | None = Field(None, ge=-55, le=125)
    vibration_rms: float | None = Field(None, ge=0)
    acceleration_x: float | None = None
    acceleration_y: float | None = None
    acceleration_z: float | None = None
    sensor_status: dict[str, bool]

    @field_validator("timestamp")
    @classmethod
    def utc_required(cls, v):
        if v and (
            v.tzinfo is None
            or v.timestamp() > datetime.now(timezone.utc).timestamp() + 5
        ):
            raise ValueError(
                "timestamp must include timezone and cannot be in the future"
            )
        return v

    @field_validator("sensor_status")
    @classmethod
    def sensor_keys(cls, v):
        keys = set(v)
        if keys != set(DC_SENSORS) and keys != {"ac_meter"}:
            raise ValueError("Supply valid sensor status flags")
        return v


def simulate(seq, t, scenario, elapsed):
    wave = math.sin(t / 110) + 0.6 * math.sin(t / 37)
    values = {
        k: round(v + FLOORS[k] * (wave * 0.48 + random.uniform(-0.36, 0.36)), 3)
        for k, v in NOMINAL.items()
    }
    if scenario in ("Temperature rise", "Combined abnormalities"):
        values["temperature_c"] += min(32, elapsed * 0.4)
    if scenario in ("Abnormal vibration", "Combined abnormalities"):
        values["vibration_rms"] += 0.38
    if scenario in ("Excess current", "Excess power", "Combined abnormalities"):
        values["current_ma"] += 240
    if scenario == "Abnormal voltage":
        values["voltage_v"] -= 2.5
    return Packet(
        machine_id="M-001",
        device_id="ESP32-001",
        sequence_id=seq,
        timestamp=datetime.fromtimestamp(t, timezone.utc),
        **(values | {"power_w": None}),
        acceleration_x=0.12,
        acceleration_y=0.08,
        acceleration_z=9.81,
        sensor_status={
            k: k != "ds18b20" or scenario != "Sensor disconnection" for k in DC_SENSORS
        },
    )


def baseline(rows):
    return {
        k: {
            "mean": statistics.mean(r[k] for r in rows),
            "sd": statistics.pstdev(r[k] for r in rows),
        }
        for k in NOMINAL
        if rows and all(r.get(k) is not None for r in rows)
    }


def analyze(packet, base, previous, t, model=None, policy=None, *, ml_confirmation_samples=1):
    policy = policy or {}
    r = packet.model_dump(exclude={"timestamp"})
    default_weights, floors, ml_features = machine_profile(r["sensor_status"])
    weights = policy.get("weights", default_weights)
    if set(weights) != set(default_weights):
        weights = default_weights
    for sensor, keys in SENSORS.items():
        if sensor in r["sensor_status"] and not r["sensor_status"][sensor]:
            r.update(dict.fromkeys(keys))
    if r["temperature_c"] in (-127, 85):
        r["temperature_c"] = None
    r["power_source"] = "supplied"
    if r["power_w"] is None and None not in (r["voltage_v"], r["current_ma"]):
        r["power_w"] = r["voltage_v"] * r["current_ma"] / 1000
        r["power_source"] = "calculated"
    gap = t - previous["time"] if previous else 0
    if previous and "simulation_seconds" in r:
        gap = r["simulation_seconds"] - previous["simulation_seconds"] if r["run_id"] == previous.get("run_id") else 0
    energy = previous["energy_wh"] if previous else 0
    if previous and 0 < gap <= 60 and None not in (r["power_w"], previous["power_w"]):
        energy += (r["power_w"] + previous["power_w"]) * gap / 7200
    r.update(
        time=t,
        energy_wh=energy,
        components={},
        violations=[],
        health=None,
        performance=None,
        ml="Untrained",
    )
    for k, ref in base.items():
        if r.get(k) is None:
            continue
        z = abs(r[k] - ref["mean"]) / max(ref["sd"], floors[k])
        r["components"][k] = round(max(0, 100 - z * 8))
        if z >= policy.get("warning", 3):
            r["violations"].append(
                {
                    "signal": k,
                    "level": "Critical"
                    if z >= policy.get("critical", 6)
                    else "Warning",
                }
            )
    if all(k in r["components"] for k in weights):
        r["health"] = round(sum(r["components"][k] * w for k, w in weights.items()))
    if "power_w" in r["components"] and base.get("power_w", {}).get("mean", 0) > 0:
        r["performance"] = round(
            max(0, 100 - 100 * abs(r["power_w"] / base["power_w"]["mean"] - 1))
        )
    if model is not None and all(r.get(k) is not None for k in ml_features):
        unusual = model.predict([[r[k] for k in ml_features]])[0] == -1
        r["ml"] = "Typical"
        if unusual:
            streak = 1
            if previous and 0 < gap <= 20 and t - previous["time"] <= 20:
                streak += previous.get("ml_outlier_streak", 0)
            r["ml_outlier_streak"] = min(streak, ml_confirmation_samples)
            r["ml"] = "Anomaly" if streak >= ml_confirmation_samples else "Unconfirmed"
    levels = [v["level"] for v in r["violations"]]
    h = r["health"]
    r["condition"] = (
        "Critical"
        if "Critical" in levels or h is not None and h < 50
        else "Warning"
        if levels or r["ml"] == "Anomaly" or h is not None and h < 80
        else "Unavailable"
        if h is None
        else "Normal"
    )
    signal = next((v["signal"] for v in r["violations"]), "")
    r["advice"] = {
        "temperature_c": "Review the surface temperature trend and cooling conditions.",
        "current_ma": "Compare the current draw with the calibrated load.",
        "voltage_v": "Review voltage stability with the equipment supervisor.",
        "vibration_rms": "Request a mechanical inspection of the motor mounting.",
        "power_w": "Compare electrical demand with the baseline load.",
    }.get(
        signal,
        "Check sensor availability and baseline calibration."
        if h is None
        else "Review the flagged operating window."
        if r["condition"] != "Normal"
        else "Continue routine monitoring.",
    )
    return r

