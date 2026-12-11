import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  Activity,
  AudioWaveform,
  BarChart3,
  Bell,
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Cpu,
  Database,
  Download,
  FileText,
  Gauge,
  HeartPulse,
  LayoutDashboard,
  Menu,
  PanelLeftClose,
  Radio,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Thermometer,
  TriangleAlert,
  Wifi,
  Zap,
  Plug,
  SquareActivity,
  SunMoon,
  Play,
  Pause,
  RefreshCw,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import Motor from "./Motor";
import FaultInjection from "./FaultInjection";
import { Button } from "./Button";
import { PolicyForm, Evaluation } from "./Policy";
import { WindowStats, OperatingWindow } from "./Details";
import "./style.css";

const routes = [
  ["Overview", LayoutDashboard],
  ["Live monitoring", Radio],
  ["Machine health", HeartPulse],
  ["Energy analytics", Zap],
  ["Anomaly detection", Activity],
  ["AI decisions", Cpu],
  ["Historical data", Database],
  ["Alerts", Bell],
  ["Reports", FileText],
  ["Settings & calibration", SlidersHorizontal],
  ["Fault injection", SquareActivity],
] as const;
const signals = [
  ["temperature_c", "Surface temperature", "°C", Thermometer],
  ["vibration_rms", "Vibration RMS", "m/s²", AudioWaveform],
  ["voltage_v", "Voltage", "V", Plug],
  ["current_ma", "Current", "mA", Activity],
  ["power_w", "Electrical power", "W", Zap],
  ["energy_wh", "Energy consumed", "Wh", BarChart3],
] as const;
export type Machine = {
  id: string;
  name: string;
  device_id: string;
  spec: string;
  kind: "dc_motor" | "ac_load" | string;
  connected?: boolean;
  condition?: string;
  health?: number | null;
  performance?: number | null;
  power_w?: number | null;
  voltage_v?: number | null;
  current_ma?: number | null;
  temperature_c?: number | null;
  vibration_rms?: number | null;
  calibrated?: boolean;
  time?: number | null;
  active_alerts?: number;
};
type Row = { time: number; [key: string]: any };
type Data = {
  rows: Row[];
  latest: Row;
  baseline: Record<string, { mean: number; sd: number }>;
  alerts: any[];
  settings: any;
  scenarios: string[];
  calibration: any;
  trained: boolean;
  decision: any;
  von: boolean;
  machine?: Machine;
  machines?: Machine[];
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, "-");
const fmt = (v: any, n = 1) => (typeof v === "number" ? v.toFixed(n) : "—");
const tm = (v: number) =>
  v
    ? new Date(v * 1000).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const client = new QueryClient();
async function request(path: string, method = "GET", payload?: any) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!res.ok) throw Error((await res.json()).detail || "Request failed");
  return res.json();
}
function Spark({ rows, field }: { rows: Row[]; field: string }) {
  const vals = rows.slice(-48).map((r) => r[field]);
  const valid = vals.filter((v) => typeof v === "number");
  if (valid.length < 2) return null;
  const lo = Math.min(...valid),
    span = Math.max(...valid) - lo || 1;
  return (
    <svg viewBox="0 0 100 25" preserveAspectRatio="none" aria-hidden="true">
      <path
        d={vals
          .map((v, i) =>
            typeof v === "number"
              ? (i && typeof vals[i - 1] === "number" ? "L" : "M") +
                (i * 100) / (vals.length - 1) +
                "," +
                (23 - ((v - lo) / span) * 20)
              : "",
          )
          .join(" ")}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
function Trend({
  rows,
  field,
  title,
  unit,
}: {
  rows: Row[];
  field: string;
  title: string;
  unit: string;
}) {
  return (
    <>
      <div className="legend">
        <i />
        {title} <small>{unit}</small>
      </div>
      <div className="plot">
        {rows.some((r) => typeof r[field] === "number") ? (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={rows}
              margin={{ top: 8, right: 12, left: -15, bottom: 0 }}
            >
              <defs>
                <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#31957b" stopOpacity=".24" />
                  <stop offset="1" stopColor="#31957b" stopOpacity=".015" />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                strokeDasharray="3 5"
                stroke="#d8e1dc"
              />
              <XAxis
                dataKey="time"
                tickFormatter={tm}
                minTickGap={55}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                domain={["auto", "auto"]}
                tickFormatter={(v) => Number(v.toFixed(2)).toString()}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                labelFormatter={(v) => tm(Number(v))}
                formatter={(v) => [fmt(Number(v), 2) + " " + unit, title]}
              />
              <Area
                type="linear"
                dataKey={field}
                stroke="#25896a"
                strokeWidth={2}
                fill="url(#area)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="empty">Awaiting measurements</div>
        )}
      </div>
    </>
  );
}
function App() {
  const path = useLocation().pathname.slice(1);
  const navigate = useNavigate();
  const [mode, setMode] = useState(localStorage.mode || "demo"),
    [machineId, setMachineId] = useState(localStorage.machineId || "M-001"),
    [mins, setMins] = useState(60),
    [fold, setFold] = useState(false),
    [dark, setDark] = useState(localStorage.theme === "dark"),
    [field, setField] = useState("temperature_c"),
    [frozen, freeze] = useState<Row[] | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [online, setOnline] = useState(false),
    [segment, setSegment] = useState(0);
  const visibleRoutes = routes.filter(([name]) => name !== "Fault injection" || mode === "zen");
  const page = Math.max(0, visibleRoutes.findIndex(([name]) => slug(name) === path));
  useEffect(() => {
    if (mode !== "zen" && path === "fault-injection") navigate("/overview", { replace: true });
  }, [path, mode, navigate]);
  const query = useQuery<Data>({
    queryKey: ["state", mode, machineId, mins],
    queryFn: () =>
      request(
        "/api/state?mode=" +
          mode +
          "&machine_id=" +
          machineId +
          "&minutes=" +
          mins,
      ),
    refetchInterval: 5000,
  });
  useEffect(() => {
    let stopped = false,
      ws: WebSocket,
      timer: ReturnType<typeof setTimeout>,
      delay = 1000,
      last = -1;
    function connect() {
      ws = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/ws/live?mode=" +
          mode +
          "&machine_id=" +
          machineId,
      );
      ws.onopen = () => {
        delay = 1000;
        setOnline(true);
      };
      ws.onmessage = (e) => {
        const rev = JSON.parse(e.data).revision;
        if (rev !== last) {
          last = rev;
          client.invalidateQueries({ queryKey: ["state"] }, { cancelRefetch: false });
        }
      };
      ws.onclose = () => {
        setOnline(false);
        if (!stopped) {
          timer = setTimeout(connect, delay);
          delay = Math.min(15000, delay * 2);
        }
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ws.close();
    };
  }, [mode, machineId]);
  useEffect(() => {
    freeze(null);
    setMessage("");
    setSegment(0);
  }, [mode, machineId, page, mins]);
  const d = query.data,
    machines = d?.machines || [],
    currentMachine: Machine = d?.machine || {
      id: machineId,
      name: "DC Geared Motor",
      device_id: "ESP32-001",
      spec: "12 V DC · Motor test bench",
      kind: "dc_motor",
    },
    isAc = currentMachine.kind === "ac_load",
    activeSignals = isAc
      ? signals.filter(([k]) => !["temperature_c", "vibration_rms"].includes(k))
      : signals;
  useEffect(() => {
    if (machines.length && !machines.some((m) => m.id === machineId)) {
      setMachineId("M-001");
      localStorage.machineId = "M-001";
    }
  }, [machines, machineId]);
  useEffect(() => {
    if (!activeSignals.some(([k]) => k === field) && field !== "health" && field !== "performance") {
      setField(activeSignals[0][0]);
    }
  }, [isAc, field]);
  const r = d?.latest || ({} as Row),
    rows = d?.rows || [],
    active = d?.alerts.filter((a) => a.status !== "Resolved") || [],
    fresh = Date.now() / 1000 - r.time < 20,
    connected = !!r.time && fresh && !query.isError;
  const series = [
    ...activeSignals.map(([k, n, u]) => [k, n, u]),
    ["health", "Machine health", "/100"],
    ["performance", "Energy performance", "/100"],
  ];
  const line = series.find((s) => s[0] === field) || series[0];
  async function act(url: string, method = "POST", payload?: any) {
    setBusy(true);
    try {
      await request(
        "/api/" + url + "?mode=" + mode + "&machine_id=" + machineId,
        method,
        payload,
      );
      await query.refetch();
      setMessage("Updated successfully");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  function action(label: string, url: string, method = "POST") {
    return (
      <Button disabled={busy} onClick={() => act(url, method)}>
        {label}
      </Button>
    );
  }
  function download(format: string) {
    return (
      <a
        className="button"
        href={
          "/api/reports/export/" +
          format +
          "?mode=" +
          mode +
          "&machine_id=" +
          machineId +
          "&minutes=" +
          mins
        }
      >
        <Download size={15} />
        {format.toUpperCase()} export
      </a>
    );
  }
  function gauge(key: string, name: string, icon: React.ReactNode) {
    const value = r[key],
      energy = key === "performance";
    return (
      <article className={"score " + (energy ? "energy" : "")}>
        <div className="score-title">
          {icon}
          {name}
        </div>
        <div
          className="ring"
          style={
            { "--value": (value || 0) * 3.6 + "deg" } as React.CSSProperties
          }
        >
          <div>
            <b>{fmt(value, 0)}</b>
            <small>/ 100</small>
          </div>
        </div>
        <div className="score-foot">
          {value == null
            ? "Awaiting calibration"
            : energy
              ? value >= 80
                ? "Within baseline"
                : "Baseline deviation"
              : r.condition}
        </div>
        <small className="score-detail">
          {value != null && rows[0]?.[key] != null
            ? (value - rows[0][key] >= 0 ? "+" : "") +
              (value - rows[0][key]) +
              " pts this window"
            : "Awaiting comparison"}{" "}
          · {tm(r.time)}
        </small>
      </article>
    );
  }
  function sensorCards() {
    return (
      <div className="signals">
        {activeSignals.map(([k, n, u, I]) => (
          <article className="sensor" key={k}>
            <div className="sensor-label">
              <I size={16} />
              {n}
            </div>
            <strong>
              {fmt(
                r[k],
                ["vibration_rms", "power_w", "energy_wh"].includes(k) ? 2 : 1,
              )}{" "}
              <small>{u}</small>
            </strong>
            <Spark rows={rows} field={k} />
            <footer>
              {d?.baseline[k]
                ? "Baseline " + fmt(d.baseline[k].mean, 2) + " " + u
                : k === "energy_wh"
                  ? "Integrated energy"
                  : "Awaiting baseline"}
              <i className={connected && r[k] != null ? "on" : ""} />
            </footer>
            {d?.baseline[k]?.mean && typeof r[k] === "number" ? (
              <small className="reading-detail">
                {fmt(100 * (r[k] / d.baseline[k].mean - 1), 1)}% deviation ·{" "}
                {tm(r.time)}
              </small>
            ) : null}
          </article>
        ))}
      </div>
    );
  }
  function chart() {
    return (
      <section className="panel">
        <div className="section-head">
          <h2>Signal trend</h2>
          <select
            aria-label="Chart signal"
            value={field}
            onChange={(e) => setField(e.target.value)}
          >
            {series.map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <Trend
          rows={frozen || rows}
          field={line[0]}
          title={line[1]}
          unit={line[2]}
        />
      </section>
    );
  }
  function status() {
    const sensorRows = isAc
      ? [["AC_Meter", "Utility grid AC voltage, current & power", "ac_meter"]]
      : [
          ["INA219", "Voltage & current", "ina219"],
          ["MPU6050", "Vibration & acceleration", "mpu6050"],
          ["DS18B20", "Surface temperature", "ds18b20"],
        ];
    return (
      <section className="panel">
        <h2>Sensor status</h2>
        {sensorRows.map(([n, a, k]) => (
          <div className="sensor-row" key={n}>
            <div className="chipicon">
              <Cpu size={19} />
            </div>
            <div>
              <b>{n.replaceAll("_", " ")}</b>
              <small>{a}</small>
            </div>
            <span className="tag">
              {connected && r.sensor_status?.[k] ? "Online" : "Offline"}
            </span>
          </div>
        ))}
      </section>
    );
  }
  function alertList() {
    return (
      <section className="panel">
        <h2>Notification history</h2>
        {d?.alerts.length ? (
          d.alerts.map((a) => (
            <div key={a.id} className="listrow">
              <span>
                <b>{a.signal.replaceAll("_", " ")}</b>
                <small>
                  {tm(a.time)} · {a.level} · {a.status}
                </small>
              </span>
              <div>
                {a.status === "Open" &&
                  action(
                    "Acknowledge",
                    "alerts/" + a.id + "/acknowledge",
                    "PATCH",
                  )}
                {a.status !== "Resolved" &&
                  action("Resolve", "alerts/" + a.id + "/resolve", "PATCH")}
              </div>
            </div>
          ))
        ) : (
          <p className="empty">No alerts recorded in this mode.</p>
        )}
      </section>
    );
  }
  function decision() {
    let a = d?.decision;
    return (
      <section className="panel">
        <div className="section-head">
          <h2>Maintenance recommendation</h2>
          <Cpu size={19} />
        </div>
        <h3>{r.condition || "Awaiting telemetry"}</h3>
        <p>
          {r.advice || "A recommendation will appear after a reading arrives."}
        </p>
        <small>Rule-based evaluation · {tm(r.time)}</small>
        {page === 5 && (
          <>
            <hr />
            <h3>Decision engine</h3>
            <p>
              {d?.von
                ? "Von endpoint configured"
                : "Von endpoint unavailable · deterministic fallback enabled"}
            </p>
            {action("Evaluate latest evidence", "ai/decision")}
            {a?.time && (
              <p>
                {a.source} · {tm(a.time)} · {a.condition}
                <br />
                {a.advice}
                {a.model && (
                  <>
                    <br />
                    Model {a.model} · Suggested {a.model_condition} · Confidence{" "}
                    {fmt(100 * a.model_confidence, 1)}% · {a.latency_ms} ms
                    <br />
                    Inspection probability{" "}
                    {fmt(100 * a.inspection_probability, 1)}% · Priority{" "}
                    {fmt(a.priority, 2)}
                  </>
                )}
              </p>
            )}
          </>
        )}
      </section>
    );
  }
  return (
    <div className={"app " + (dark ? "dark " : "") + (fold ? "fold" : "")}>
      <aside>
        <div className="brand">
          <span>
            <AudioWaveform />
          </span>
          <strong>Relay</strong>
        </div>
        <div className="navgroup">WORKSPACE</div>
        <nav>
          {visibleRoutes.map(([name, I], i) => (
            <React.Fragment key={name}>
              {i === 6 && <div className="navgroup">OPERATIONS</div>}
              <NavLink
                title={name}
                className={i === page ? "selected" : ""}
                to={"/" + slug(name)}
              >
                <I size={18} />
                <span>{name}</span>
                {i === page && <i />}
              </NavLink>
            </React.Fragment>
          ))}
        </nav>
        <div className="sidefoot">
          <i className={online ? "on" : ""} />
          <span>{online ? "Stream connected" : "REST polling"}</span>
          <button aria-label="Collapse sidebar" onClick={() => setFold(!fold)}>
            <PanelLeftClose size={17} />
          </button>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <button
              aria-label="Toggle navigation"
              onClick={() => setFold(!fold)}
            >
              <Menu size={17} />
            </button>
            <span>Workspace</span>
            <ChevronRight size={14} />
            <b>{routes[page][0]}</b>
          </div>
          <div>
            <label className="mode">
              <i />
              <select
                aria-label="Data source"
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value);
                  localStorage.mode = e.target.value;
                }}
              >
                <option value="demo">Demo mode</option>
                <option value="zen">Zen circuit</option><option value="hardware">Live hardware</option>
              </select>
            </label>
            <button
              title="Toggle theme"
              onClick={() => {
                setDark(!dark);
                localStorage.theme = dark ? "light" : "dark";
              }}
            >
              <SunMoon size={17} />
            </button>
            <NavLink title="Notifications" to="/alerts">
              <Bell size={17} />
            </NavLink>
          </div>
        </header>
        <div className="content">
          <div className="title">
            <div>
              <div className="kicker">
                <span /> MACHINE INTELLIGENCE
              </div>
              <h1>{page === 0 ? "Machine overview" : routes[page][0]}</h1>
              <p>
                {
                  [
                    "Operating condition, sensor telemetry and energy performance.",
                    "Explore incoming measurements from each sensor.",
                    "Assess condition against the healthy calibration.",
                    "Track electrical consumption and baseline-relative performance.",
                    "Inspect threshold violations and model findings.",
                    "Review evidence and maintenance decisions.",
                    "Browse the readings collected during this period.",
                    "Review and manage machine notifications.",
                    "Export telemetry and machine condition summaries.",
                    "Manage the simulator, healthy baseline and anomaly model.",
                    "Change the running circuit and observe the measured response.",
                  ][page]
                }
              </p>
            </div>
            <div className="toolbar">
              {machines.length > 1 && (
                <label className="period">
                  <Box size={15} />
                  <select
                    aria-label="Machine"
                    value={machineId}
                    onChange={(e) => {
                      setMachineId(e.target.value);
                      localStorage.machineId = e.target.value;
                    }}
                  >
                    {machines.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id} · {m.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="period">
                <Clock3 size={15} />
                <select
                  aria-label="Time window"
                  value={mins}
                  onChange={(e) => setMins(+e.target.value)}
                >
                  {[
                    [15, "Last 15 minutes"],
                    [60, "Last hour"],
                    [1440, "Last 24 hours"],
                    [10080, "Last 7 days"],
                  ].map(([v, n]) => (
                    <option key={v} value={v}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          {query.isError && (
            <p role="alert">Backend disconnected. Retrying connection…</p>
          )}
          {message && (
            <div className="notice" role="status">
              {message}
              <button onClick={() => setMessage("")}>Dismiss</button>
            </div>
          )}
          {d && r.time && !connected && (
            <p className="notice" role="status">
              Telemetry stale · Last reading{" "}
              {new Date(r.time * 1000).toLocaleString()}
            </p>
          )}
          {!d ? (
            <section className="panel">Connecting to telemetry…</section>
          ) : (
            <>
              {page === 0 && (
                <>
                  {machines.length > 1 && (
                    <div className="fleet">
                      {machines.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={
                            "fleet-card" + (m.id === machineId ? " active" : "")
                          }
                          onClick={() => {
                            setMachineId(m.id);
                            localStorage.machineId = m.id;
                          }}
                        >
                          <div className="fleet-top">
                            <span>{m.id}</span>
                            <i className={m.connected ? "on" : ""} />
                          </div>
                          <b>{m.name}</b>
                          <small>
                            {m.power_w != null
                              ? fmt(m.power_w, 1) + " W"
                              : "No data"}{" "}
                            · {m.condition || "Unavailable"}
                          </small>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="summary">
                    <article className="asset">
                      <div className="asset-top">
                        <span className="asset-id">
                          <Box size={14} /> {currentMachine.id}
                        </span>
                        <span className="tag">
                          <i className={connected ? "on" : ""} />
                          {connected ? "Tracking" : "Offline"}
                        </span>
                      </div>
                      <h2>{currentMachine.name}</h2>
                      <p>{currentMachine.spec}</p>
                      {!isAc && <Motor />}
                      <div className="asset-foot">
                        <Radio size={14} />
                        {mode === "demo"
                          ? "Simulated telemetry"
                          : mode === "zen"
                            ? "Zen Circuit Lab · " + currentMachine.device_id
                            : currentMachine.device_id}
                        <span>{tm(r.time)}</span>
                      </div>
                    </article>
                    {gauge(
                      "health",
                      "Machine health",
                      <HeartPulse size={17} />,
                    )}
                    {gauge(
                      "performance",
                      "Energy performance",
                      <Zap size={17} />,
                    )}
                  </div>
                  <div className="section-head block">
                    <h2>Sensor telemetry</h2>
                    <NavLink to="/live-monitoring">
                      Live monitoring <ChevronRight size={14} />
                    </NavLink>
                  </div>
                  {sensorCards()}
                  <div className="split">
                    {chart()}
                    {status()}
                  </div>
                  <div className="split">
                    {decision()}
                    <section className="panel">
                      <h2>Active alerts</h2>
                      <h3>{active.length}</h3>
                      <NavLink to="/alerts">Review alerts →</NavLink>
                    </section>
                  </div>
                </>
              )}
              {page === 0 && (
                <OperatingWindow
                  rows={rows}
                  last={r}
                  online={connected}
                  decision={d.decision}
                />
              )}{" "}
              {page === 1 && (
                <>
                  {sensorCards()}
                  <div className="actions">
                    <button onClick={() => freeze(frozen ? null : rows)}>
                      {frozen ? <Play size={15} /> : <Pause size={15} />}{" "}
                      {frozen ? "Resume chart" : "Pause chart"}
                    </button>
                    {download("csv")}
                  </div>
                  {chart()}
                  <div className="split">
                    {status()}
                    {!isAc && (
                      <section className="panel">
                        <h2>Acceleration axes</h2>
                        {["x", "y", "z"].map((k) => (
                          <p key={k}>
                            Axis {k.toUpperCase()}　
                            {fmt(r["acceleration_" + k], 2)} m/s²
                          </p>
                        ))}
                      </section>
                    )}
                  </div>
                </>
              )}
              {(page === 2 || page === 3) && (
                <>
                  <div className="split">
                    {gauge(
                      page === 2 ? "health" : "performance",
                      routes[page][0],
                      <Gauge size={17} />,
                    )}
                    <section className="panel">
                      <h2>
                        {page === 2
                          ? "Parameter contributions"
                          : "Electrical demand"}
                      </h2>
                      {page === 2 ? (
                        Object.entries(r.components || {}).map(([k, v]) => (
                          <div className="metric" key={k}>
                            {signals.find((s) => s[0] === k)?.[1]}
                            <progress value={Number(v)} max={100} />
                            {String(v)}
                          </div>
                        ))
                      ) : (
                        <>
                          <h3>{fmt(r.power_w, 2)} W</h3>
                          <p>
                            Expected power　{fmt(d.baseline.power_w?.mean, 2)} W
                          </p>
                          <p>
                            Window consumption　
                            {fmt(
                              rows.length
                                ? rows.at(-1)!.energy_wh - rows[0].energy_wh
                                : null,
                              3,
                            )}{" "}
                            Wh
                          </p>
                        </>
                      )}
                    </section>
                  </div>
                  <section className="panel">
                    <h2>Score history</h2>
                    <Trend
                      rows={rows}
                      field={page === 2 ? "health" : "performance"}
                      title={routes[page][0]}
                      unit="/100"
                    />
                  </section>
                  {decision()}
                </>
              )}
              {page === 4 && (
                <section className="panel">
                  <h2>Detected anomalies</h2>
                  <p>
                    Isolation Forest ·{" "}
                    {d.trained ? "Trained" : "Awaiting training"}
                  </p>
                  {rows.filter((x) => x.violations.length || x.ml === "Anomaly")
                    .length === 0 ? (
                    <p className="empty">No anomalies in this window.</p>
                  ) : (
                    rows
                      .filter((x) => x.violations.length || x.ml === "Anomaly")
                      .reverse()
                      .map((x) => (
                        <div className="listrow" key={x.time}>
                          {tm(x.time)}
                          <b>{x.condition}</b>
                          {x.violations.map((v: any) => v.signal).join(", ") ||
                            x.ml}
                        </div>
                      ))
                  )}
                </section>
              )}
              {page === 1 && (
                <WindowStats
                  rows={frozen || rows}
                  field={field}
                  label={line[1]}
                  unit={line[2]}
                />
              )}{" "}
              {page === 5 && decision()}
              {page === 10 && mode === "zen" && <FaultInjection machines={machines} onCalibrate={id => {
                setMachineId(id);
                localStorage.machineId = id;
                navigate("/settings-calibration");
              }} />}
              {page === 6 && (
                <section className="panel">
                  <div className="section-head">
                    <h2>Telemetry log</h2>
                    {download("csv")}
                  </div>
                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          {[
                            "Time",
                            ...activeSignals.map((s) => s[1] + " (" + s[2] + ")"),
                            "Condition",
                          ].map((s) => (
                            <th key={s}>{s}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows
                          .slice()
                          .reverse()
                          .slice(segment * 30, segment * 30 + 30)
                          .map((x) => (
                            <tr key={x.time}>
                              <td>{tm(x.time)}</td>
                              {activeSignals.map(([k]) => (
                                <td key={k}>{fmt(x[k], 2)}</td>
                              ))}
                              <td>{x.condition}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="actions">
                    <button
                      disabled={!segment}
                      onClick={() => setSegment(segment - 1)}
                    >
                      <ChevronLeft />
                    </button>
                    {rows.length} readings
                    <button
                      disabled={(segment + 1) * 30 >= rows.length}
                      onClick={() => setSegment(segment + 1)}
                    >
                      <ChevronRight />
                    </button>
                  </div>
                </section>
              )}
              {page === 7 && alertList()}
              {page === 8 && (
                <section className="panel">
                  <h2>Machine condition report</h2>
                  <p>
                    {currentMachine.name} · {currentMachine.id} · {mode} ·{" "}
                    {rows.length} readings in the selected window
                  </p>
                  <p>Latest condition　{r.condition || "Unavailable"}</p>
                  <div className="actions">
                    {download("pdf")}
                    {download("csv")}
                  </div>
                </section>
              )}
              {page === 4 && <Evaluation mode={mode} machineId={machineId} />}{" "}
              {page === 9 && (
                <>
                  {mode === "demo" && (
                    <section className="panel">
                      <h2>Demo control panel</h2>
                      <div className="settings">
                        <label>
                          Scenario
                          <select
                            value={d.settings.scenario}
                            onChange={(e) =>
                              act("demo/scenario", "POST", {
                                scenario: e.target.value,
                              })
                            }
                          >
                            {d.scenarios.map((s) => (
                              <option key={s}>{s}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Simulation speed
                          <select
                            value={d.settings.speed}
                            onChange={(e) =>
                              act("demo/scenario", "POST", {
                                speed: +e.target.value,
                              })
                            }
                          >
                            {[1, 2, 5].map((s) => (
                              <option key={s} value={s}>
                                {s}×
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="actions">
                        {action(
                          d.settings.running
                            ? "Stop simulation"
                            : "Start simulation",
                          "demo/" + (d.settings.running ? "stop" : "start"),
                        )}
                        <button
                          onClick={() =>
                            confirm(
                              "Replace the demo history with a fresh session?",
                            ) && act("demo/reset")
                          }
                        >
                          Reset demo
                        </button>
                      </div>
                    </section>
                  )}
                  <section className="panel">
                    <h2>Healthy calibration</h2>
                    <p>
                      Collect {d.calibration.target} complete samples during known healthy
                      operation. {d.calibration.version
                        ? `Current baseline version ${d.calibration.version}.`
                        : "The first baseline is saved when calibration finishes."}
                    </p>
                    <p>
                      {d.calibration.active
                        ? "Collecting " +
                          d.calibration.progress +
                          " / " + d.calibration.target + " samples"
                        : d.calibration.version ? "Calibration complete" : "Idle"}
                    </p>
                    {action(
                      d.calibration.active
                        ? "Cancel calibration"
                        : "Start calibration",
                      "calibration/" +
                        (d.calibration.active ? "cancel" : "start"),
                    )}
                  </section>
                  <section className="panel">
                    <h2>Isolation Forest</h2>
                    <p>
                      {d.trained ? "Model trained" : "Model awaiting training"}{" "}
                      · Trains on this mode’s healthy calibration samples.
                    </p>
                    {action("Train model", "ml/train")}
                  </section>
                  <PolicyForm key={mode + "-" + machineId} mode={mode} machineId={machineId} />
                </>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <HashRouter>
      <App />
    </HashRouter>
  </QueryClientProvider>,
);

