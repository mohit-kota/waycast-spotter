import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const plan = JSON.parse(
  readFileSync(new URL("./fixtures/plan.json", import.meta.url), "utf8"),
);
const heatmap = JSON.parse(
  readFileSync(new URL("./fixtures/heatmap.json", import.meta.url), "utf8"),
);

test("plan, choose routes, inspect weather and scrub without refetching", async ({
  page,
}, testInfo) => {
  let heatRequests = 0;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/plan", (route) => route.fulfill({ json: plan }));
  await page.route("**/api/heatmap/*", (route) => {
    heatRequests++;
    return route.fulfill({ json: heatmap });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(
    page.getByRole("region", { name: "Route options" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Recommended route/ }),
  ).toHaveAttribute("aria-pressed", "true");
  const slider = page.getByRole("slider", {
    name: "Forecast hours after departure",
  });
  await expect(slider).toBeEnabled();
  await slider.fill("24");
  await expect(slider).toHaveValue("24");
  await page.getByRole("button", { name: /Route option 1/ }).click();
  await expect(
    page.getByRole("button", { name: /Route option 1/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Inspect checkpoint at mile 0.0" })
    .click();
  await expect(
    page.getByRole("button", { name: "Close checkpoint details" }),
  ).toBeVisible();
  await expect(page.locator(".weather-readings")).toContainText("mph");
  await page.getByRole("button", { name: "Close checkpoint details" }).click();
  await page.locator(".map-stage").scrollIntoViewIfNeeded();
  await expect(page.locator(".map")).toHaveAttribute("aria-busy", "false", {
    timeout: 30000,
  });
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect
    .poll(async () =>
      page
        .locator(".map")
        .evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBeGreaterThan(500);
  await page.waitForTimeout(3000);
  await page.screenshot({
    path: `../output/${testInfo.project.name}-results.png`,
    fullPage: testInfo.project.name === "desktop",
  });
  expect(heatRequests).toBe(1);
  expect(errors).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("rules dialog is keyboard dismissible and trip input remains editable", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "How it works" }).click();
  await expect(page.getByRole("dialog")).toContainText("No Travel");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Swap origin and destination" })
    .click();
  await expect(page.getByRole("combobox", { name: "Origin" })).toHaveValue(
    "Denver, Colorado, United States",
  );
  await page.getByRole("combobox", { name: "Origin" }).fill("Nowhere");
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByRole("alert")).toContainText("Choose both places");
});

test("provider failure is visible and offers another attempt", async ({
  page,
}) => {
  await page.route("**/api/plan", (route) =>
    route.fulfill({
      status: 503,
      json: { error: "Weather provider unavailable. Please try again." },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Weather provider unavailable",
  );
  await expect(
    page.getByRole("button", { name: "Compare routes" }),
  ).toBeEnabled();
});
