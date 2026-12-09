# Relay machine monitoring

Relay serves a React/TypeScript dashboard and FastAPI API from a single local address. The academic prototype monitors the 12 V DC geared motor from the project brief. Its ten pages cover overview, live measurements, machine health, energy, anomalies, AI decisions, history, alerts, reporting and calibration.

## Start on Windows

On this prepared workspace run `.\monitor\start.ps1` from the repository root. It detects the downloaded official checkpoint and starts Von on port 8766 and Relay on port 8765. The services are already running for this session.

Run these commands from the repository root. The first three install or rebuild dependencies. The last command starts the combined application.

```powershell
uv pip install --python .venv/Scripts/python.exe -r monitor/requirements.txt
npm.cmd ci --prefix monitor/frontend
npm.cmd run build --prefix monitor/frontend
.\.venv\Scripts\python -m uvicorn monitor.app:app --host 127.0.0.1 --port 8765
```

Open [Relay](http://127.0.0.1:8765), [API status](http://127.0.0.1:8765/api/system/status) or [Swagger](http://127.0.0.1:8765/docs). Use one Uvicorn worker. For frontend development, start the API and run `npm.cmd run dev --prefix monitor/frontend`. Vite proxies API and WebSocket traffic.

## Demonstrate the pipeline

1. Open Overview in Demo mode. On first start the simulator seeds roughly 30 minutes of synthetic history and a healthy reference. Every five seconds it sends a new packet through the shared collection function.
2. In Settings & calibration choose Abnormal vibration. Watch the vibration trend, health classification and alert history. Select Recovery to resume normal readings. Acknowledge or resolve the recorded alert.
3. Start a calibration during known healthy operation. Sixty complete incoming samples replace the baseline. Train Isolation Forest from those samples, then switch scenarios to observe anomaly predictions.
4. Use the time selector and signal selector to inspect a period. Pausing the chart freezes the displayed trace while collection continues. Export readings as CSV or a summary as PDF.
5. Select Live hardware for physical telemetry. An empty history is expected before the first authenticated ESP32 packet. Each mode owns its samples, baseline, model, decisions and alerts.

## ESP32

Set `DEVICE_API_KEY` in the API process environment and bind Uvicorn to the laptop's trusted LAN address for the device demonstration. Use a unique key. The firmware sends it in the `X-API-Key` header. Keep the local operator dashboard on a trusted network. A public deployment needs operator authentication, HTTPS and access controls.

Copy `firmware/secrets.example.h` to `firmware/secrets.h` and fill in the LAN ingestion URL, Wi-Fi credentials and matching device key. Open `firmware/firmware.ino` with Arduino's ESP32 board support, ArduinoJson 7, Adafruit INA219, Adafruit MPU6050, OneWire and DallasTemperature libraries. The example assumes the default I²C addresses and DS18B20 data on GPIO 4. Verify these against the assembled prototype with the hardware team. The sketch only reads sensors and submits telemetry.

Submit JSON to `POST /api/sensors/ingest`. Swagger documents units, nullability and field ranges. Machine ID is M-001 and device ID is ESP32-001. Sequence IDs remain unique across restarts. A timestamp with a UTC offset is optional. When omitted the backend uses receipt time. Retry a packet with the same sequence ID for idempotent acknowledgement. The three sensor status flags are required. Missing readings propagate as unavailable. After 20 seconds without a fresh sample the UI marks the stream stale.

## Analysis and energy

The simulator and physical ingest both validate inputs, calculate electrical power as V × mA / 1000 when needed, integrate energy by trapezoidal power over time, persist results, then notify clients. Gaps longer than 60 seconds are excluded. Energy performance measures absolute power deviation relative to calibrated demand. A motor efficiency estimate requires mechanical output measurements.

The MPU6050 sketch centers each axis over a 64-sample window and calculates vector RMS from the sum of per-axis variances. The surface temperature comes from the DS18B20. A disconnected signal is excluded.

Health combines vibration (40%), temperature (30%), current (20%) and voltage (10%). Each component is 100 minus eight times absolute standardized deviation, bounded to 0–100. Scale floors prevent division by tiny baseline standard deviations. Three scale units trigger Warning and six trigger Critical. Critical rules override the aggregate. These thresholds are prototype settings under `analysis.py`. Evaluate them against supervised hardware trials before interpreting them as maintenance evidence.

## Von

The archived upstream SDK supports local or remote Choice, Noul and Score inference. Relay uses its HTTP protocol. Launch the repository's `von serve --host 127.0.0.1 --port 8000` in a separate process, then set `VON_BASE_URL=http://127.0.0.1:8000` before starting Relay. The model host loads and reuses the official weights. The monitoring process evaluates periodically and on operator request. Low confidence, invalid output, network failure or missing measurements keeps the deterministic decision. An advisory can increase the rule-derived severity. Each decision records its actual source.

[Official Von repository](https://github.com/wfzyx/von) · [Model card and weights](https://huggingface.co/wfzyx/von)

## Files and verification

Database releases use Alembic. Run `.\.venv\Scripts\python -m alembic -c monitor/alembic.ini upgrade head` from the repository root. This initial revision also adopts existing development tables.

| Location | Responsibility |
|---|---|
| frontend/ | React routes, charts, controls, responsive styles and browser check |
| app.py | FastAPI, persistence, simulator, calibration, model training, WebSocket and exports |
| analysis.py | Packet validation, simulated signals, baseline and scoring |
| queries.py | Read-side endpoints |
| firmware/ | Arduino-compatible telemetry sketch and configuration template |
| data/ | Generated SQLite database, per-mode models and optional local model cache |
| test_monitor.py | Isolated end-to-end API test |

Run `.\.venv\Scripts\python -m unittest monitor.test_monitor` from the repository root. With Relay running in a fresh demo workspace, run `node monitor/frontend/check.mjs` to exercise navigation and mobile widths with installed Microsoft Edge.

Configure `MONITOR_DATA` to use another data directory. `DATABASE_URL` overrides SQLite via SQLAlchemy. PostgreSQL requires a suitable installed driver and separate deployment validation. Development tables are created automatically. The screen query returns up to 3,000 latest samples in a selected window. CSV exports support up to 100,000 samples. The PDF is a summary of the exported window. The test suite uses generated readings. Physical sensor accuracy and calibrated field performance require a real motor trial.

