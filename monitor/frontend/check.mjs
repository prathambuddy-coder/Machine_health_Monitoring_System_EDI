import { chromium, expect } from "@playwright/test";
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(process.env.RELAY_TEST_URL || "http://127.0.0.1:8765");
  await page.getByText("DC Geared Motor", { exact: true }).first().waitFor();
  const faultLink = page.locator("nav").getByTitle("Fault injection");
  await expect(faultLink).toHaveCount(0);
  for (const width of [1440, 768, 414, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )
    )
      throw Error("Horizontal overflow at " + width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const link of await page.locator("nav a").all()) {
    await link.click();
    await page.locator("h1").waitFor();
  }
  await page.getByLabel("Data source").selectOption("zen");
  await faultLink.click();
  await expect(page.getByRole("heading", {name: "Nominal operation"})).toBeVisible();
  await expect(page.locator(".fault-panel .fleet-card")).toHaveCount(4);
  await page.getByLabel("Target TV").selectOption("M-004");
  await page.getByRole("button", {name: "Load drop"}).click();
  await expect(page.getByRole("heading", {name: "Active fault · Load drop · M-004"})).toBeVisible();
  await page.getByLabel("Temperature (°C)").fill("52");
  await page.getByRole("button", {name: "Inject", exact: true}).click();
  await expect(page.getByText("Temperature sensor · T = 52")).toBeVisible();
  await page.getByRole("button", {name: "Restore nominal"}).click();
  await expect(page.getByRole("heading", {name: "Nominal operation"})).toBeVisible();
  await page.getByLabel("Data source").selectOption("hardware");
  await expect(page).toHaveURL(/#\/overview$/);
  await expect(faultLink).toHaveCount(0);
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByText("Awaiting measurements", { exact: true }).waitFor();
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "Navigation, five widths, Zen fault controls and hardware empty state passed.",
  );
} finally {
  await browser.close();
}
