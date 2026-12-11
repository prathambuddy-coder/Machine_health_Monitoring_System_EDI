import { chromium } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { randomUUID, randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const root = new URL("../", import.meta.url);
const circuit = JSON.parse(await readFile(new URL("zen/circuit.json", root), "utf8"));
const sketch = await readFile(new URL("zen/telemetry.ino", root), "utf8");
const board = circuit.comps.find((c) => c.type === "esp32");
board.props.code = board.props.fw = sketch;

// Complete the virtual 12 V supply in a working copy. The shared original is retained.
const ground = circuit.wires.find((w) => w.a.c === 40 && w.a.t === 5 && w.b.c === 59);
if (ground) ground.b = { c: 53, t: 1 };
if (!circuit.wires.some((w) => w.a.c === 53 && w.a.t === 0 && w.b.c === 59)) {
  circuit.wires.push({ a: { c: 53, t: 0 }, b: { c: 59, t: 0 }, color: "red", kind: "wire", gauge: "22" });
}
// ENA is controlled by GPIO33 in this sketch.
const driver = circuit.comps.find((c) => c.type === "l298n");
if (driver) driver.props.jA = false;

const APPL_LABELS = {
  tv: ['LED TV 43"', 100],
  fridge: ["Refrigerator", 150],
  rice: ["Rice cooker", 600],
  aircon: ["Aircon 1 HP", 900],
  iron: ["Flat iron", 1000],
  kettle: ["Electric kettle", 1500],
};

const AC_MACHINES = circuit.comps
  .filter((c) => c.type === "appl")
  .sort((a, b) => a.id - b.id)
  .map((c, idx) => ({ compId: c.id, machineId: `M-00${idx + 2}`, index: idx + 1 }));

const url = "https://zencircuitlab.com/#c=" + deflateRawSync(JSON.stringify(circuit)).toString("base64url");
const key = (await readFile(process.env.RELAY_ZEN_KEY_FILE || new URL("data/zen-bridge.key", root), "utf8")).trim();
const relay = process.env.RELAY_URL || "http://127.0.0.1:8765";

const managedProps = {22: ["T"], 17: ["vib", "sea"], 53: ["V", "on"],
  70: ["V", "f", "on"], 65: ["kind", "on"], 68: ["kind", "on"], 69: ["kind", "on"]};
const nominal = Object.fromEntries(Object.entries(managedProps).map(([id, keys]) => {
  const { props } = circuit.comps.find(c => c.id === Number(id));
  return [id, Object.fromEntries(keys.map(key => [key, props[key]]))];
}));

async function syncFault(page, revision) {
  const response = await fetch(relay + "/api/zen/fault", {
    headers: { "X-API-Key": key }, signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw Error("Fault configuration HTTP " + response.status);
  const state = await response.json();
  if (state.revision === revision) return revision;
  await page.evaluate(({ nominal, changes }) => {
    const edits = Object.entries(nominal).map(([id, defaults]) => {
      const component = compById(Number(id));
      if (!component?.props) throw Error("Missing Zen component " + id);
      return [component.props, { ...defaults, ...changes[id] }];
    });
    for (const [props, desired] of edits) Object.assign(props, desired);
  }, { nominal, changes: state.changes });
  console.log(state.preset === "Nominal" ? "Zen fault cleared. Nominal circuit restored."
    : "Applied Zen fault: " + state.preset + (state.target ? " · " + state.target : ""));
  return state.revision;
}

async function postPacket(packet, page) {
  while (!page.isClosed()) {
    try {
      const response = await fetch(relay + "/api/zen/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": key },
        body: JSON.stringify(packet),
        signal: AbortSignal.timeout(5000),
      });
      if (response.status >= 400 && response.status < 500) {
        throw new RangeError("Relay rejected the Zen packet: HTTP " + response.status + " " + (await response.text()));
      }
      if (!response.ok) throw Error("Relay unavailable");
      return;
    } catch (err) {
      if (err instanceof RangeError) throw err;
      await delay(2000);
    }
  }
}

const browser = await chromium.launch({
  channel: "msedge",
  headless: process.argv.includes("--headless"),
  args: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
});
try {
  const page = await browser.newPage();
  await page.goto(url, { waitUntil: "commit", timeout: 120000 });
  await page.waitForFunction(
    () => typeof compById === "function" && compById(9)?.type === "esp32" && compById(47)?.type === "motor",
    null,
    { timeout: 120000 },
  );
  await page.evaluate(() => openMonitor(compById(9)));
  let last = -1,
    lastAcTime = -1,
    run = randomUUID(),
    acRun = randomUUID(),
    seq = Date.now() * 1024 + randomInt(1024),
    reported = false,
    reportedAc = false,
    empty = 0;
  let priorLine = "";
  let faultRevision, nextFaultPoll = 0, faultError = "";
  console.log(`Connected to the Zen workbench. Tracking M-001 + ${AC_MACHINES.length} AC machines.`);
  while (!page.isClosed()) {
    if (Date.now() >= nextFaultPoll) {
      try {
        faultRevision = await syncFault(page, faultRevision);
        faultError = "";
      } catch (err) {
        if (err.message !== faultError) console.warn("Zen fault sync:", err.message);
        faultError = err.message;
      }
      nextFaultPoll = Date.now() + (faultError ? 3000 : 1000);
    }
    const snap = await page.evaluate((acDefs) => {
      const lines = typeof compById === "function" ? compById(9)?.st?.rt?.lines : null;
      const log = Array.isArray(lines) && lines.length ? lines.join("\n") : document.getElementById("monLog")?.innerText || "";
      const simSec = typeof simT === "number" && Number.isFinite(simT) ? simT : null;
      const grid = typeof compById === "function" ? compById(70) : null;
      const ac = acDefs.map((d) => {
        const c = typeof compById === "function" ? compById(d.compId) : null;
        return {
          compId: d.compId,
          machineId: d.machineId,
          index: d.index,
          kind: c?.props?.kind || "tv",
          on: !!c?.props?.on,
          burnt: !!c?.st?.burnt,
          gridOn: grid ? !!grid.props?.on : true,
          gridV: grid?.props?.V ?? 230,
          gridF: grid?.props?.f ?? 50,
          vrms: c?.r?.vrms ?? null,
          powerW: c?.st?.p ?? c?.r?.P ?? null,
        };
      });
      return { log, simSec, ac };
    }, AC_MACHINES);

    const line = snap.log.trim().split(/\r?\n/).filter((s) => s.startsWith("RELAY,")).at(-1);
    if (line && line !== priorLine) {
      const values = line.slice(6).split(",").map(Number);
      if (values.length === 10 && values.every(Number.isFinite)) {
        const [ms, ina, v, ma, temp, n, x, y, z, rms] = values;
        if (ms < last) run = randomUUID();
        const electrical = ina === 1 && v >= 0 && ma >= -0.05 && ma <= 3200;
        const thermal = temp >= -55 && temp <= 125 && temp !== 85;
        const imu = n === 16;
        const packet = {
          machine_id: "M-001",
          device_id: "ZEN-ESP32",
          machine_name: "DC Geared Motor",
          machine_spec: "12 V DC · Motor test bench",
          run_id: run,
          sequence_id: ++seq,
          simulation_seconds: ms / 1000,
          voltage_v: electrical ? v : null,
          current_ma: electrical ? Math.max(0, ma) : null,
          temperature_c: thermal ? temp : null,
          vibration_rms: imu ? rms : null,
          acceleration_x: imu ? x : null,
          acceleration_y: imu ? y : null,
          acceleration_z: imu ? z : null,
          sensor_status: { ina219: electrical, mpu6050: imu, ds18b20: thermal },
        };
        await postPacket(packet, page);
        if (!reported) {
          console.log("First live Zen DC packet accepted:", JSON.stringify(packet));
          reported = true;
        }
        last = ms;
        priorLine = line;
      }
    } else if (!line && ++empty % 20 === 0) {
      console.log("Zen serial status:", snap.log.slice(-450));
    }

    if (snap.simSec !== null && snap.simSec !== lastAcTime && snap.ac.length) {
      if (snap.simSec < lastAcTime) acRun = randomUUID();
      if (lastAcTime < 0 || snap.simSec - lastAcTime >= 0.8) {
        for (const m of snap.ac) {
          const [label, ratedW] = APPL_LABELS[m.kind] || ["AC Appliance", 100];
          const ok = Number.isFinite(m.vrms) && Number.isFinite(m.powerW) && !m.burnt;
          const vrms = ok ? Math.max(0, m.vrms) : null;
          const powerW = ok ? Math.max(0, m.powerW) : null;
          const currentMa = ok && vrms > 1 ? (powerW / vrms) * 1000 : ok ? 0 : null;
          const packet = {
            machine_id: m.machineId,
            device_id: `ZEN-AC-${m.compId}`,
            machine_name: `AC Load ${m.index} · ${label}`,
            machine_spec: `${m.gridV} V ${m.gridF} Hz · ${ratedW} W · ${m.on && m.gridOn ? "Active" : "Standby"}`,
            run_id: acRun,
            sequence_id: ++seq,
            simulation_seconds: snap.simSec,
            voltage_v: vrms !== null ? Number(vrms.toFixed(2)) : null,
            current_ma: currentMa !== null ? Number(currentMa.toFixed(2)) : null,
            power_w: powerW !== null ? Number(powerW.toFixed(3)) : null,
            sensor_status: { ac_meter: ok },
          };
          await postPacket(packet, page);
          if (!reportedAc) {
            console.log("First live Zen AC packet accepted:", JSON.stringify(packet));
            reportedAc = true;
          }
        }
        lastAcTime = snap.simSec;
      }
    }
    await delay(400);
  }
} finally {
  await browser.close();
}
