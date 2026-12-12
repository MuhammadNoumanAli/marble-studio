import { expect, test } from "@playwright/test";

interface DiagnosticResult {
  done: boolean;
  frames: number;
  nonBlackRatio: number | null;
  error: string | null;
  diagnostics: {
    webglVersion: number;
    rendererString: string;
    maxTextureSize: number;
    gpuTimerAvailable: boolean;
    contextLosses: number;
  };
  classification: { rendererClass: string; label: string };
}

test.setTimeout(240_000);

/**
 * G2.5/G2.6: headless Chromium must produce a non-black WebGL2 frame at the
 * preview resolution with MAX_TEXTURE_SIZE ≥ 2048 (flag atlas requirement,
 * docs/08 §8.3.1). The project is configured with the ANGLE/D3D11 flags from
 * docs/08 §8.3.7; the renderer string and classification are recorded, not
 * assumed.
 */
test("headless Chromium renders a non-black WebGL2 diagnostic frame", async ({
  page,
}, testInfo) => {
  await page.goto("/bench.html?scenario=diagnostic&frames=120&warmupMs=1000&preset=low", {
    waitUntil: "commit",
    timeout: 120_000,
  });

  await expect
    .poll(async () => page.evaluate("window.__marbleBench?.done === true").catch(() => false), {
      timeout: 180_000,
    })
    .toBe(true);

  const result = (await page.evaluate("window.__marbleBench")) as DiagnosticResult;
  expect(result.error).toBeNull();
  expect(result.diagnostics.webglVersion).toBe(2);
  expect(result.diagnostics.maxTextureSize).toBeGreaterThanOrEqual(2048);
  expect(result.nonBlackRatio ?? 0).toBeGreaterThan(0.005);
  expect(result.frames).toBeGreaterThanOrEqual(120);
  expect(result.classification.rendererClass, result.classification.label).not.toBe("software");

  testInfo.annotations.push(
    { type: "renderer", description: result.diagnostics.rendererString },
    { type: "classification", description: result.classification.label },
    {
      type: "non-black",
      description: `${((result.nonBlackRatio ?? 0) * 100).toFixed(1)}% of pixels`,
    },
  );
  await testInfo.attach("diagnostic-frame", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});
