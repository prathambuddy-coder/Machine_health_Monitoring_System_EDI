import { chromium } from "@playwright/test";
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:8765");
  await page.getByText("DC Geared Motor", { exact: true }).waitFor();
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
  await page.getByLabel("Data source").selectOption("hardware");
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByText("Awaiting measurements", { exact: true }).waitFor();
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "Ten navigation routes, five widths and hardware empty state passed.",
  );
} finally {
  await browser.close();
}
