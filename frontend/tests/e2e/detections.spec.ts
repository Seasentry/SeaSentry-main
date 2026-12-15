import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { authenticate, mockWorkspace } from "./fixtures";

const rows = (page: Page) => page.locator(".det-row");

test.describe("detections view", () => {
  test.beforeEach(async ({ page, context }) => {
    await authenticate(context);
    await mockWorkspace(page);
    await page.goto("/detections");
    await expect(rows(page)).toHaveCount(4);
  });

  test("labels the data as real, with header stats and a newest-first list", async ({ page }) => {
    await expect(page.locator(".demo-badge--map")).toHaveText(/real sentinel-1 data/i);
    const summary = page.getByRole("group", { name: "Summary" });
    await expect(summary).toContainText("Measured area");

    const times = await page.locator(".det-row time").evaluateAll((els) => els.map((el) => Date.parse(el.getAttribute("datetime") ?? "")));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  test("filters by region and confidence", async ({ page }) => {
    await page.getByLabel("Region").selectOption("Absheron");
    await expect(rows(page)).toHaveCount(2);
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(rows(page)).toHaveCount(4);
    await page.getByRole("slider", { name: /min\. confidence/i }).fill("0.7");
    await expect(page.locator(".det-field--range output")).toHaveText("70%");
    await expect(rows(page)).toHaveCount(1);
  });

  test("opens the real radar image with outline toggle, scale bar, credit and scene id", async ({ page }) => {
    await rows(page).first().click();
    await expect(page).toHaveURL(/detection=/);
    const sar = page.locator(".sar-view");
    await expect(sar.locator("img.sar-canvas")).toBeVisible();
    await expect(sar.locator(".demo-badge")).toContainText(/real sentinel-1/i);
    await expect(sar.locator(".sar-scale")).toContainText(/m|km/);
    await expect(sar.locator(".sar-credit")).toContainText("Contains modified Copernicus Sentinel data");
    const outline = sar.locator(".sar-mask");
    await expect(outline).toBeVisible();
    await page.getByRole("switch", { name: /detector outline/i }).uncheck();
    await expect(outline).toBeHidden();
    await expect(page.locator(".facts")).toContainText("Confidence");
    await expect(page.locator(".facts")).toContainText("S1");
    await page.getByRole("button", { name: "All detections" }).click();
    await expect(rows(page)).toHaveCount(4);
  });

  test("has no WCAG A/AA violations", async ({ page }) => {
    const { violations } = await new AxeBuilder({ page }).exclude(".leaflet-container").withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
});
