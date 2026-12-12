import { expect, test } from "@playwright/test";

// WebGL initialisation and the Rapier WASM module can take several seconds on
// the documented 15 W target machine, so these checks use a longer budget than
// the default 30 s.
test.setTimeout(180_000);

test("simulation lab runs, pauses, steps one tick and resets", async ({ page }) => {
  await page.goto("/simulation");
  await expect(page.getByRole("heading", { name: "Simulation Lab" })).toBeVisible({
    timeout: 120_000,
  });

  const canvas = page.locator("canvas[aria-label='Marble simulation viewport']");
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(200);
  expect(box?.height ?? 0).toBeGreaterThan(100);

  const state = page.getByTestId("sim-state");
  await expect(state).toHaveText("Running", { timeout: 120_000 });
  await expect(page.getByTestId("stat-marbles")).toHaveText("10");
  await expect(page.getByTestId("stat-renderer")).not.toHaveText("unavailable");

  // The tick counter must advance while running.
  const tick = page.getByTestId("stat-tick");
  await expect(tick).toHaveText(/^\d+$/);
  const initialTick = Number(await tick.textContent());
  await expect
    .poll(async () => Number(await tick.textContent()), { timeout: 20_000 })
    .toBeGreaterThan(initialTick);

  // Pause freezes the simulation; the state badge and tick both stop.
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(state).toHaveText("Paused");
  const pausedTick = Number(await tick.textContent());
  await page.waitForTimeout(500);
  await expect(tick).toHaveText(String(pausedTick));

  // Step advances exactly one fixed 1/60 s tick.
  await page.getByRole("button", { name: "Step" }).click();
  await expect(tick).toHaveText(String(pausedTick + 1));

  // Reset returns to tick 0 without restarting the loop.
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(tick).toHaveText("0");
  await expect(page.getByTestId("stat-sim-time")).toHaveText("0.00 s");
  await expect(state).toHaveText("Paused");

  await expect(canvas).toBeVisible();
});

test("switching preset reinitialises the viewport at the preset resolution", async ({ page }) => {
  await page.goto("/simulation");
  await expect(page.getByTestId("sim-state")).toHaveText("Running", { timeout: 120_000 });
  await expect(page.getByText("Low · 1280×720 · 30 FPS target")).toBeVisible();

  await page.getByRole("button", { name: "Medium" }).click();
  await expect(page.getByText("Medium · 1600×900 · 30 FPS target")).toBeVisible({
    timeout: 120_000,
  });
  await expect(page.getByTestId("sim-state")).toHaveText("Running", { timeout: 60_000 });
});
