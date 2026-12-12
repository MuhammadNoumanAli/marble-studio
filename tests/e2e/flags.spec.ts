import { expect, test } from "@playwright/test";

interface FlagLabHook {
  ready: boolean;
  countries: number;
  atlases: number;
  texturesLoaded: number;
  renderer: string;
  preset: string;
  region: string;
  focus: string;
}

test.setTimeout(240_000);

/**
 * Phase 3 exit criteria: every catalog flag must rasterize into the atlas with
 * no missing textures, and the orientation check must be reviewable. The
 * screenshots land in test-results/ for manual inspection.
 */
test("flag lab builds 250 textures across four atlases and renders the orientation check", async ({
  page,
}) => {
  await page.goto("/flags");
  await expect(page.getByRole("heading", { name: "Flag Lab" })).toBeVisible({
    timeout: 120_000,
  });

  await expect(page.getByTestId("flag-lab-status")).toHaveText("250/250", {
    timeout: 180_000,
  });
  await expect(page.getByTestId("flag-lab-missing")).toHaveText("0");
  await expect(page.getByTestId("flag-lab-atlases")).toHaveText("4");
  await expect(page.getByTestId("flag-lab-drawcalls")).toContainText("draw calls");

  await expect(page.getByTestId("flag-lab-canvas")).toBeVisible();
  await expect(page.getByTestId("flag-lab-focus")).toBeVisible();

  await page.waitForFunction(
    () => (window as unknown as { __flagLab?: { ready?: boolean } }).__flagLab?.ready === true,
    undefined,
    { timeout: 180_000 },
  );

  const hook = await page.evaluate(() => {
    const target = window as unknown as { __flagLab?: FlagLabHook };
    return target.__flagLab ?? null;
  });
  expect(hook).toMatchObject({
    ready: true,
    countries: 250,
    atlases: 4,
    texturesLoaded: 250,
  });
  expect(hook?.renderer).not.toBe("loading");
  expect(hook?.renderer).not.toBe("unavailable");

  // Switching material preset and region rebuilds the gallery without losing
  // textures; the focus preview follows the chosen country.
  await page.getByRole("button", { name: "Matte", exact: true }).click();
  await expect
    .poll(async () => {
      const current = await page.evaluate(() => {
        const target = window as unknown as { __flagLab?: FlagLabHook };
        return target.__flagLab ?? null;
      });
      return current?.preset;
    })
    .toBe("matte");
  await expect(page.getByTestId("flag-lab-status")).toHaveText("250/250");

  await page.getByLabel("Region filter").selectOption("EUROPE");
  await expect(page.getByText(/countries in Europe/)).toBeVisible();

  await page.locator("#flag-focus").selectOption("JP");
  await expect(page.getByTestId("flag-lab-focus")).toHaveAttribute(
    "aria-label",
    "Japan marble preview",
  );
  await expect(page.getByAltText("Japan flag source")).toBeVisible();

  await page.screenshot({ path: "test-results/flag-lab-gallery.png" });
  await page.getByTestId("flag-lab-focus").screenshot({
    path: "test-results/flag-lab-focus.png",
  });
});
