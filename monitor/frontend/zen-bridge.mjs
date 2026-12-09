import { chromium } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { randomUUID, randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const root = new URL("../", import.meta.url);
const circuit = JSON.parse(await readFile(new URL("zen/circuit.json", root), "utf8"));
const sketch = await readFile(new URL("zen/telemetry.ino", root), "utf8");
const board = circuit.comps.find(c => c.type === "esp32");
board.props.code = board.props.fw = sketch;
// Complete the virtual supply in a working copy. The shared original is retained.
const ground = circuit.wires.find(w => w.a.c === 40 && w.a.t === 5 && w.b.c === 59);
ground.b = {c:53,t:1};
circuit.wires.push({a:{c:53,t:0},b:{c:59,t:0},color:"red",kind:"wire",gauge:"22"});
// ENA is controlled by GPIO33 in this sketch.
circuit.comps.find(c => c.type === "l298n").props.jA = false;
const url = "https://zencircuitlab.com/#c=" + deflateRawSync(JSON.stringify(circuit)).toString("base64url");
const key = (await readFile(process.env.RELAY_ZEN_KEY_FILE || new URL("data/zen-bridge.key", root),"utf8")).trim();
const relay = process.env.RELAY_URL || "http://127.0.0.1:8765";
const browser = await chromium.launch({channel:"msedge",headless:process.argv.includes("--headless"),args:["--disable-background-timer-throttling","--disable-renderer-backgrounding"]});
try {
  const page = await browser.newPage();
  await page.goto(url,{waitUntil:"commit",timeout:120000});
  await page.waitForFunction(() => typeof compById==="function" && compById(9)?.type==="esp32" && compById(47)?.type==="motor",null,{timeout:120000});
  await page.evaluate(()=>openMonitor(compById(9)));
  let last=-1,run=randomUUID(),seq=Date.now()*1024+randomInt(1024),reported=false,empty=0;
  let priorLine="";
  console.log("Connected to the Zen workbench. Waiting for ESP32 serial output.");
  while(!page.isClosed()) {
    const log = await page.evaluate(() => {
      const lines = typeof compById === "function" ? compById(9)?.st?.rt?.lines : null;
      if (Array.isArray(lines) && lines.length) return lines.join("\n");
      return document.getElementById("monLog")?.innerText || "";
    });
    const line=log.trim().split(/\r?\n/).filter(s=>s.startsWith("RELAY,")).at(-1);
    if(!line || line===priorLine) {
      if(!line && ++empty%20===0) console.log("Zen serial status:",log.slice(-450));
      await delay(500);continue;
    }
    const values=line.slice(6).split(",").map(Number);
    if(values.length!==10 || !values.every(Number.isFinite)){await delay(250);continue;}
    const [ms,ina,v,ma,temp,n,x,y,z,rms]=values;
    if(ms<last) run=randomUUID();
    const electrical=ina===1 && v>=0 && ma>=-0.05 && ma<=3200;
    const thermal=temp>=-55 && temp<=125 && temp!==85;
    const imu=n===16;
    const packet={machine_id:"M-001",device_id:"ZEN-ESP32",run_id:run,sequence_id:++seq,simulation_seconds:ms/1000,
      voltage_v:electrical?v:null,current_ma:electrical?Math.max(0,ma):null,temperature_c:thermal?temp:null,
      vibration_rms:imu?rms:null,acceleration_x:imu?x:null,acceleration_y:imu?y:null,acceleration_z:imu?z:null,
      sensor_status:{ina219:electrical,mpu6050:imu,ds18b20:thermal}};
    let sent=false;
    while(!sent&&!page.isClosed()){
      try{
        const response=await fetch(relay+"/api/zen/ingest",{method:"POST",headers:{"Content-Type":"application/json","X-API-Key":key},body:JSON.stringify(packet),signal:AbortSignal.timeout(5000)});
        if(response.status>=400&&response.status<500) throw new RangeError("Relay rejected the Zen packet: HTTP "+response.status+" "+await response.text());
        if(!response.ok)throw Error("Relay unavailable");
        sent=true;
      }catch(err){if(err instanceof RangeError)throw err;await delay(2000);}
    }
    if(!reported){console.log("First live Zen packet accepted:",JSON.stringify(packet));reported=true;}
    last=ms;priorLine=line;await delay(350);
  }
} finally { await browser.close(); }
