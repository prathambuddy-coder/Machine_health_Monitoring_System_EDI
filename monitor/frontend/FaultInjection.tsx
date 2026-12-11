import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "./Button";
import type { Machine } from "./main";

type Fault = {
  revision: string;
  preset: string;
  target: string | null;
  changes: Record<string, Record<string, string | number | boolean>>;
};
type Command = { preset: string; target?: string; custom?: Record<string, unknown> };
const motorPresets = ["Overheating", "Excess vibration", "Supply sag", "Supply surge", "Supply cut", "Combined DC fault"];
const gridPresets = ["Grid undervoltage", "Grid overvoltage", "Grid blackout"];
const numbers = [
  ["temperature", "Temperature (°C)", -55, 125, 28],
  ["vibration", "Vibration level", 0, 1, 0],
  ["adapter_v", "Adapter (V)", 0, 16, 12],
  ["grid_v", "Grid (V)", 0, 265, 230],
] as const;
const componentNames: Record<string, string> = {
  22: "Temperature sensor", 17: "Motion sensor", 53: "Adapter", 70: "Grid",
  65: "M-002", 68: "M-003", 69: "M-004",
};
async function faultRequest(method: string, command?: Command | null): Promise<Fault> {
  const res = await fetch("/api/zen/fault" + (command === null ? "/clear" : ""), {
    method, headers: { "Content-Type": "application/json" },
    body: command ? JSON.stringify(command) : undefined,
  });
  if (!res.ok) throw Error("Fault configuration request failed (HTTP " + res.status + ")");
  return res.json();
}

export default function FaultInjection({ machines, onCalibrate }: {
  machines: Machine[]; onCalibrate: (id: string) => void;
}) {
  const client = useQueryClient();
  const queryKey = ["zen-fault"];
  const query = useQuery({ queryKey, queryFn: () => faultRequest("GET"), refetchInterval: 2000 });
  const write = useMutation({
    mutationFn: (command: Command | null) => faultRequest("POST", command),
    onSuccess: state => client.setQueryData(queryKey, state),
  });
  const [target, setTarget] = useState("M-002");
  const [formError, setFormError] = useState("");
  const state = query.data;
  const disabled = !state || write.isPending;
  function inject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const custom: Record<string, unknown> = {};
    for (const [name] of numbers) {
      const value = fields.get(name);
      if (typeof value === "string" && value !== "") custom[name] = Number(value);
    }
    if (fields.get("kind")) custom.kind = fields.get("kind");
    if (fields.get("on")) custom.on = fields.get("on") === "on";
    if (!Object.keys(custom).length) {
      setFormError("Enter a value or choose a load change.");
      return;
    }
    setFormError("");
    write.mutate({ preset: "Custom", custom, target: custom.kind || custom.on !== undefined ? target : undefined });
  }
  function buttons(presets: string[], load = false) {
    return <div className="actions">{presets.map(preset =>
      <Button key={preset} disabled={disabled} onClick={() => write.mutate({preset, target: load ? target : undefined})}>
        {preset}
      </Button>)}</div>;
  }
  return <div className="fault-panel">
    <section className="panel" aria-live="polite">
      <div className="section-head"><h2>{!state ? "Reading fault configuration…" :
        state.preset === "Nominal" ? "Nominal operation" : "Active fault · " + state.preset}
        {state?.target && " · " + state.target}</h2>
        <Button disabled={disabled} onClick={() => write.mutate(null)}>Restore nominal</Button></div>
      {state && Object.entries(state.changes).map(([id, props]) =>
        <p key={id}>{componentNames[id]} · {Object.entries(props).map(([k,v]) => k + " = " + v).join(", ")}</p>)}
      {(write.error || query.error) && <p role="alert">{(write.error || query.error)?.message}</p>}
    </section>
    <div className="fleet">{machines.filter(m => /^M-00[1-4]$/.test(m.id)).map(m => {
      const reading = (v: number | null | undefined, unit: string, digits = 1) =>
        v == null ? "—" : v.toFixed(digits) + " " + unit;
      return <article className="fleet-card" key={m.id}>
        <div className="fleet-top">{m.id}<i className={m.connected ? "on" : ""} /></div>
        <b>{m.name}</b><span className="fault-condition">{m.condition || "Unavailable"}</span>
        <small>Health {m.health ?? "—"} / 100 · {m.calibrated ? "Calibrated" : "Uncalibrated"}</small>
        <small>{reading(m.voltage_v, "V")} · {reading(m.power_w, "W")}</small>
        {m.id === "M-001" && <small>{reading(m.temperature_c, "°C")} · {reading(m.vibration_rms, "m/s²", 3)}</small>}
        {!m.connected && <small>Awaiting live telemetry</small>}
        {(!m.calibrated || m.condition === "Unavailable") &&
          <Button onClick={() => onCalibrate(m.id)}>Settings &amp; calibration</Button>}
      </article>;
    })}</div>
    <section className="panel"><h2>DC motor · M-001</h2>{buttons(motorPresets)}</section>
    <section className="panel"><h2>Utility grid · M-002–M-004</h2>{buttons(gridPresets)}</section>
    <section className="panel"><h2>Per-TV AC loads</h2><label className="settings">Target TV
      <select value={target} onChange={e => setTarget(e.target.value)}>
        {["M-002", "M-003", "M-004"].map(id => <option key={id}>{id}</option>)}
      </select></label>{buttons(["Load overload", "Load drop"], true)}</section>
    <section className="panel"><h2>Custom parameters</h2>
      <p>Each injection replaces the previous fault. Blank fields use circuit defaults.</p>
      <form onSubmit={inject}><div className="settings">
        {numbers.map(([name,label,min,max,nominal]) => <label key={name}>{label}
          <input name={name} type="number" min={min} max={max} step="any" placeholder={String(nominal)} />
        </label>)}
        <label>{target} appliance<select name="kind"><option value="">Circuit default</option>
          {["tv", "rice", "kettle", "fridge", "aircon", "iron"].map(kind => <option key={kind}>{kind}</option>)}
        </select></label>
        <label>{target} power<select name="on"><option value="">Circuit default</option>
          <option value="on">On</option><option value="off">Off</option></select></label>
      </div><Button disabled={disabled}>Inject</Button>
      {formError && <p role="alert">{formError}</p>}</form>
    </section>
  </div>;
}
