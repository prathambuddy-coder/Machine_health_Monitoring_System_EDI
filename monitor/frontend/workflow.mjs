import { chromium, expect } from "@playwright/test";

// Run against the isolated server started by browser_test.py.
const origin = process.env.RELAY_TEST_URL;
if (!origin || !process.env.RELAY_TEST_KEY) throw Error("Use monitor/browser_test.py");
const browser = await chromium.launch({channel:"msedge"});
try {
  const page=await browser.newPage();
  await page.goto(origin);
  await page.locator('nav').getByTitle("Settings & calibration").click();
  await page.getByLabel(/Scenario/).selectOption("Abnormal vibration");
  await page.getByLabel("Simulation speed").selectOption("5");
  await page.locator('nav').getByTitle("Alerts",{exact:true}).click();
  await expect(page.getByText("vibration rms",{exact:true})).toBeVisible({timeout:15000});
  await page.getByRole("button",{name:"Acknowledge"}).first().click();
  await expect(page.getByText(/Acknowledged/).first()).toBeVisible();
  await page.getByRole("button",{name:"Resolve",exact:true}).first().click();
  await expect(page.getByText(/Resolved/).first()).toBeVisible();
  await page.getByLabel("Data source").selectOption("hardware");
  await page.locator('nav').getByTitle("Overview",{exact:true}).click();
  const res=await page.request.post(origin+"/api/sensors/ingest",{headers:{"X-API-Key":process.env.RELAY_TEST_KEY},data:{machine_id:"M-001",device_id:"ESP32-001",sequence_id:7,voltage_v:12,current_ma:280,temperature_c:41.2,vibration_rms:.24,sensor_status:{ina219:true,mpu6050:true,ds18b20:true}}});
  if(!res.ok())throw Error("Ingest failed");
  await expect(page.locator(".sensor").filter({hasText:"Surface temperature"})).toContainText("41.2",{timeout:12000});
  await page.locator('nav').getByTitle("Reports",{exact:true}).click();
  const download=page.waitForEvent("download");
  await page.getByText("PDF export",{exact:true}).click();
  if((await download).suggestedFilename()!=="relay-hardware.pdf")throw Error("Unexpected report");
  console.log("Browser workflow passed: fault simulation, alert acknowledgement/resolution, hardware API to dashboard, PDF export.");
}finally{await browser.close()}


