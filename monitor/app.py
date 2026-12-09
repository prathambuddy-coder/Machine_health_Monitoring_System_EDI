import asyncio
import csv
import hmac
import io
import os
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

import httpx
import joblib
from fastapi import (
    FastAPI,
    Header,
    Query,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from reportlab.pdfgen.canvas import Canvas
from sklearn.ensemble import IsolationForest
from sqlalchemy import (
    JSON,
    BigInteger,
    Column,
    Float,
    Integer,
    MetaData,
    String,
    Table,
    UniqueConstraint,
    create_engine,
    delete,
    insert,
    select,
    update,
)

from .analysis import NOMINAL, SCENARIOS, WEIGHTS, Packet, analyze, baseline, simulate

ROOT = Path(__file__).resolve().parent
DATA = Path(os.getenv("MONITOR_DATA", ROOT / "data"))
DATA.mkdir(exist_ok=True, parents=True)
db = create_engine(os.getenv("DATABASE_URL", f"sqlite:///{DATA / 'monitor.sqlite'}"))
meta = MetaData()
samples = Table(
    "samples",
    meta,
    Column("id", Integer, primary_key=True),
    Column("mode", String, index=True),
    Column("seq", BigInteger),
    Column("time", Float, index=True),
    Column("data", JSON),
    UniqueConstraint("mode", "seq"),
)
alerts = Table(
    "alerts",
    meta,
    Column("id", Integer, primary_key=True),
    Column("mode", String, index=True),
    Column("time", Float),
    Column("signal", String),
    Column("level", String),
    Column("status", String),
)
config = Table(
    "config", meta, Column("key", String, primary_key=True), Column("value", JSON)
)
Mode = Literal["demo", "hardware", "zen"]
models = {}
revision = 0
defaults = {"running": True, "scenario": SCENARIOS[0], "speed": 1, "since": 0}


def read(c, key, default):
    val = c.execute(select(config.c.value).where(config.c.key == key)).scalar()
    return default if val is None else val


def write(c, key, value):
    if (
        c.execute(
            update(config).where(config.c.key == key).values(value=value)
        ).rowcount
        == 0
    ):
        c.execute(insert(config).values(key=key, value=value))


def history(c, mode, count=1000, since=0):
    q = (
        select(samples.c.data)
        .where(samples.c.mode == mode, samples.c.time >= since)
        .order_by(samples.c.time.desc())
        .limit(count)
    )
    return list(reversed(c.execute(q).scalars().all()))


def collect(c, p, mode):
    global revision
    prev = history(c, mode, 1)
    t = p.timestamp.timestamp() if p.timestamp else time.time()
    if c.execute(
        select(samples.c.id).where(
            samples.c.mode == mode, samples.c.seq == p.sequence_id
        )
    ).first():
        return {"accepted": False, "duplicate": True}
    if prev and t <= prev[0]["time"]:
        raise HTTPException(409, "Packet predates latest reading")
    base = read(c, mode + ".baseline", {})
    r = analyze(
        p,
        base,
        prev[0] if prev else None,
        t,
        models.get(mode),
        read(c, mode + ".policy", {}),
    )
    r.update(
        received=time.time(),
        raw=p.model_dump(mode="json"),
        baseline_version=read(c, mode + ".version", 0),
        source="Rule-based fallback",
    )
    c.execute(insert(samples).values(mode=mode, seq=p.sequence_id, time=t, data=r))
    faults = r["violations"][:]
    if r["ml"] == "Anomaly":
        faults.append({"signal": "Isolation Forest", "level": "Warning"})
    for key, ok in r["sensor_status"].items():
        if not ok:
            faults.append({"signal": key, "level": "Warning"})
    for f in faults:
        active = (
            (alerts.c.mode == mode)
            & (alerts.c.signal == f["signal"])
            & (alerts.c.status != "Resolved")
        )
        old = c.execute(select(alerts.c.id).where(active)).first()
        if old:
            c.execute(update(alerts).where(active).values(level=f["level"]))
        else:
            c.execute(insert(alerts).values(mode=mode, time=t, status="Open", **f))
    cal = read(c, mode + ".cal", {})
    if cal.get("active") and all(r[k] is not None for k in NOMINAL):
        cal["rows"].append({k: r[k] for k in NOMINAL})
        if len(cal["rows"]) >= cal["target"]:
            write(c, mode + ".baseline", baseline(cal["rows"]))
            log = read(c, mode + ".calibrations", [])
            write(
                c,
                mode + ".calibrations",
                log
                + [
                    {
                        "time": t,
                        "version": r["baseline_version"] + 1,
                        "sample_count": len(cal["rows"]),
                        "statistics": baseline(cal["rows"]),
                    }
                ],
            )
            write(c, mode + ".version", r["baseline_version"] + 1)
            write(c, mode + ".training", cal["rows"])
            models.pop(mode, None)
            (DATA / f"{mode}.joblib").unlink(missing_ok=True)
            cal["active"] = False
        write(c, mode + ".cal", cal)
    revision += 1
    return {"accepted": True, "sequence_id": p.sequence_id}


def seed(c):
    now = time.time()
    initial = [simulate(i, now - (181 - i) * 10, SCENARIOS[0], 0) for i in range(181)]
    healthy = [analyze(p, {}, None, p.timestamp.timestamp()) for p in initial[:60]]
    write(c, "demo.baseline", baseline(healthy))
    write(c, "demo.training", [{k: r[k] for k in NOMINAL} for r in healthy])
    write(c, "demo.version", 1)
    for p in initial:
        collect(c, p, "demo")


async def simulator():
    while True:
        with db.begin() as c:
            settings = read(c, "demo.settings", defaults)
            if settings["running"] and settings["scenario"] != "Communication loss":
                now = time.time()
                collect(
                    c,
                    simulate(
                        time.time_ns() // 1000000,
                        now,
                        settings["scenario"],
                        now - settings["since"],
                    ),
                    "demo",
                )
            for mode in ("hardware", "demo", "zen"):
                if mode == "demo" and not settings["running"]:
                    continue
                last = history(c, mode, 1)
                if last and time.time() - last[0]["time"] >= 20:
                    existing = c.execute(
                        select(alerts.c.id).where(
                            alerts.c.mode == mode,
                            alerts.c.signal == "ESP32 communication",
                            alerts.c.status != "Resolved",
                        )
                    ).first()
                    if not existing:
                        c.execute(
                            insert(alerts).values(
                                mode=mode,
                                time=time.time(),
                                signal="ESP32 communication",
                                level="Warning",
                                status="Open",
                            )
                        )
        await asyncio.sleep(5 / settings["speed"])


async def evaluate_windows():
    seen = {}
    while True:
        for mode in ("demo", "hardware", "zen"):
            with db.connect() as c:
                rows = history(c, mode, 1)
            if rows and seen.get(mode) != rows[0]["time"]:
                seen[mode] = rows[0]["time"]
                await decide(mode)
        await asyncio.sleep(30)


@asynccontextmanager
async def lifespan(app):
    token_path = DATA / "zen-bridge.key"
    if not token_path.exists():
        token_path.write_text(secrets.token_urlsafe(32), encoding="ascii")
    meta.create_all(db)
    with db.begin() as c:
        if not history(c, "demo", 1):
            seed(c)
    for mode in ("demo", "hardware", "zen"):
        path = DATA / f"{mode}.joblib"
        if path.exists():
            models[mode] = joblib.load(path)
    task = asyncio.create_task(simulator())
    ai_task = asyncio.create_task(evaluate_windows())
    yield
    task.cancel()
    ai_task.cancel()
    await asyncio.gather(task, ai_task, return_exceptions=True)
    db.dispose()


app = FastAPI(title="Relay • Machine telemetry", lifespan=lifespan)


@app.post("/api/sensors/ingest")
async def ingest(p: Packet, x_api_key: str = Header("")):
    secret = os.getenv("DEVICE_API_KEY", "")
    if not secret or not hmac.compare_digest(secret, x_api_key):
        raise HTTPException(403, "Device authentication required")
    with db.begin() as c:
        return collect(c, p, "hardware")


class ZenPacket(Packet):
    device_id: Literal["ZEN-ESP32"]
    simulation_seconds: float = Field(ge=0)
    run_id: str = Field(min_length=1, max_length=64)
    timestamp: None = None


@app.post("/api/zen/ingest")
async def ingest_zen(p: ZenPacket, x_api_key: str = Header("")):
    token = (DATA / "zen-bridge.key").read_text(encoding="ascii")
    if not hmac.compare_digest(token, x_api_key):
        raise HTTPException(403, "Zen bridge authentication required")
    with db.begin() as c:
        return collect(c, p, "zen")


@app.get("/api/state")
async def state(mode: Mode = "demo", minutes: int = Query(default=60, ge=1, le=10080)):
    with db.connect() as c:
        rows = history(c, mode, 3000, time.time() - minutes * 60)
        last = history(c, mode, 1)
        events = (
            c.execute(
                select(alerts)
                .where(alerts.c.mode == mode)
                .order_by(alerts.c.id.desc())
                .limit(500)
            )
            .mappings()
            .all()
        )
        cal = read(c, mode + ".cal", {})
        return dict(
            rows=rows,
            latest=last[0] if last else {},
            baseline=read(c, mode + ".baseline", {}),
            alerts=[dict(e) for e in events],
            settings=read(c, "demo.settings", defaults),
            scenarios=SCENARIOS,
            calibration={
                "active": cal.get("active", False),
                "progress": len(cal.get("rows", [])),
                "target": cal.get("target", 60),
            },
            trained=mode in models,
            decision=read(c, mode + ".decision", {}),
            von=bool(os.getenv("VON_BASE_URL")),
        )


class Settings(BaseModel):
    scenario: str | None = None
    speed: Literal[1, 2, 5] | None = None


@app.post("/api/demo/{action}")
async def demo(
    action: Literal["start", "stop", "scenario", "reset"], s: Settings = Settings()
):
    with db.begin() as c:
        cfg = read(c, "demo.settings", defaults).copy()
        if action == "reset":
            c.execute(delete(samples).where(samples.c.mode == "demo"))
            c.execute(delete(alerts).where(alerts.c.mode == "demo"))
            c.execute(delete(config).where(config.c.key.like("demo.%")))
            models.pop("demo", None)
            (DATA / "demo.joblib").unlink(missing_ok=True)
            seed(c)
            cfg = defaults.copy()
        if action == "scenario":
            if s.scenario and s.scenario not in SCENARIOS:
                raise HTTPException(422, "Unknown scenario")
            cfg.update(s.model_dump(exclude_none=True), since=time.time())
        if action in ("start", "stop"):
            cfg["running"] = action == "start"
        write(c, "demo.settings", cfg)
        return cfg


@app.post("/api/calibration/{action}")
async def calibrate(action: Literal["start", "cancel"], mode: Mode = "demo"):
    with db.begin() as c:
        cal = {"active": action == "start", "target": 60, "rows": []}
        write(c, mode + ".cal", cal)
        return cal


@app.post("/api/ml/train")
async def train(mode: Mode = "demo"):
    with db.connect() as c:
        rows = read(c, mode + ".training", [])
    if len(rows) < 60:
        raise HTTPException(409, "Complete a healthy calibration first")
    model = IsolationForest(n_estimators=80, contamination=0.03, random_state=42).fit(
        [[r[k] for k in WEIGHTS] for r in rows]
    )
    joblib.dump(model, DATA / f"{mode}.joblib")
    models[mode] = model
    return {"trained": True, "samples": len(rows)}


@app.patch("/api/alerts/{identifier}/{action}")
async def change_alert(
    identifier: int, action: Literal["acknowledge", "resolve"], mode: Mode = "demo"
):
    with db.begin() as c:
        changed = c.execute(
            update(alerts)
            .where(
                alerts.c.id == identifier,
                alerts.c.mode == mode,
                alerts.c.status != "Resolved",
            )
            .values(status="Acknowledged" if action == "acknowledge" else "Resolved")
        )
        if not changed.rowcount:
            raise HTTPException(404, "Active alert unavailable")
    return {"updated": True}


@app.post("/api/ai/decision")
async def decide(mode: Mode = "demo"):
    with db.connect() as c:
        rows = history(c, mode, 1)
    if not rows:
        raise HTTPException(409, "Awaiting telemetry")
    r = rows[0]
    d = {k: r[k] for k in ("time", "condition", "advice", "source", "violations")}
    url = os.getenv("VON_BASE_URL")
    if url:
        levels = ["Normal", "Warning", "Critical"]
        questions = {
            "condition": {
                "type": "choice",
                "instructions": "Classify this motor operating window using measured baseline deviations.",
                "criteria": {
                    "Normal": "Complete readings within healthy limits",
                    "Warning": "Warning threshold or anomalous pattern",
                    "Critical": "Critical threshold violation or severe degradation",
                },
            },
            "inspect": {
                "type": "noul",
                "instructions": "Does this evidence warrant inspection?",
            },
            "priority": {
                "type": "score",
                "instructions": "Rate maintenance priority",
                "criteria": levels,
            },
        }
        try:
            started = time.monotonic()
            async with httpx.AsyncClient(timeout=8) as client:
                evidence = {
                    k: r[k]
                    for k in (
                        *NOMINAL,
                        "health",
                        "performance",
                        "condition",
                        "violations",
                        "ml",
                        "baseline_version",
                        "sensor_status",
                    )
                }
                res = await client.post(
                    url.rstrip("/") + "/v1/systemone",
                    json={
                        "model": "von-latest",
                        "state": evidence,
                        "questions": questions,
                    },
                )
                res.raise_for_status()
                response = res.json()
                a = response["answers"]
                level = a["condition"]["choice"]
                confidence = float(a["condition"]["confidence"])
                inspect = float(a["inspect"]["noul"])
                priority = float(a["priority"]["score"])
                if (
                    level in levels
                    and 0 <= confidence <= 1
                    and 0 <= inspect <= 1
                    and 0 <= priority <= 3
                ):
                    d.update(
                        model=response.get("model"),
                        latency_ms=round((time.monotonic() - started) * 1000),
                        model_condition=level,
                        model_confidence=confidence,
                        inspection_probability=inspect,
                        priority=priority,
                    )
                if (
                    level in levels
                    and 0.6 <= confidence <= 1
                    and 0 <= inspect <= 1
                    and 0 <= priority <= 3
                    and r["condition"] in levels
                ):
                    d.update(
                        source="Von System One",
                        condition=max([level, r["condition"]], key=levels.index),
                        confidence=confidence,
                        inspection_probability=inspect,
                        priority=priority,
                    )
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            pass
    with db.begin() as c:
        d["id"] = time.time_ns() // 1000000
        write(c, mode + ".decision", d)
        log = read(c, mode + ".decisions", [])
        write(c, mode + ".decisions", (log + [d])[-1000:])
    return d


@app.get("/api/reports/export/{fmt}")
async def export(fmt: Literal["csv", "pdf"], mode: Mode = "demo", minutes: int = 60):
    with db.connect() as c:
        rows = history(c, mode, 100000, time.time() - minutes * 60)
    if fmt == "csv":
        buf = io.StringIO()
        writer = csv.DictWriter(
            buf,
            fieldnames=[
                "time",
                *NOMINAL,
                "energy_wh",
                "health",
                "performance",
                "condition",
            ],
            extrasaction="ignore",
        )
        writer.writeheader()
        writer.writerows(rows)
        body = buf.getvalue()
    else:
        buf = io.BytesIO()
        page = Canvas(buf)
        lines = [
            "Relay | Machine condition report",
            "DC Geared Motor | M-001",
            f"Source: {mode} | Window: {minutes} minutes | Samples: {len(rows)}",
        ]
        if rows:
            r = rows[-1]
            lines.extend(
                [
                    f"Condition: {r['condition']}",
                    f"Health: {r['health']} / 100",
                    f"Energy performance: {r['performance']} / 100",
                    f"Measured window energy: {r['energy_wh'] - rows[0]['energy_wh']:.3f} Wh",
                    r["advice"],
                ]
            )
        for i, line in enumerate(lines):
            page.drawString(48, 790 - i * 28, line)
        page.save()
        body = buf.getvalue()
    return Response(
        body,
        media_type="text/csv" if fmt == "csv" else "application/pdf",
        headers={"Content-Disposition": f"attachment; filename=relay-{mode}.{fmt}"},
    )


@app.websocket("/ws/live")
async def stream(ws: WebSocket):
    await ws.accept()
    mode = ws.query_params.get("mode", "demo")
    if mode not in ("demo", "hardware", "zen"):
        await ws.close(code=1008)
        return
    try:
        while True:
            with db.connect() as c:
                rows = history(c, mode, 1)
                latest = rows[0] if rows else {}
                event = {
                    "type": "telemetry",
                    "mode": mode,
                    "revision": revision,
                    "time": time.time(),
                    "reading": {k: latest.get(k) for k in NOMINAL},
                    "health": latest.get("health"),
                    "performance": latest.get("performance"),
                    "sensor_status": latest.get("sensor_status"),
                    "connected": time.time() - latest.get("time", 0) < 20,
                    "violations": latest.get("violations", []),
                    "decision": read(c, mode + ".decision", {}),
                }
            await ws.send_json(event)
            await asyncio.sleep(2)
    except (WebSocketDisconnect, RuntimeError, OSError):
        pass


from .queries import router

app.include_router(router)
dist = ROOT / "frontend" / "dist"
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="dashboard")

