import { expect, test } from "@playwright/test";

const API_ORIGIN = "http://127.0.0.1:4400";

// A fixed 20-country roster keeps the reload assertions deterministic.
const ROSTER = [
  "US",
  "JP",
  "BR",
  "DE",
  "FR",
  "GB",
  "IT",
  "ES",
  "CA",
  "MX",
  "AR",
  "AU",
  "NZ",
  "ZA",
  "EG",
  "IN",
  "CN",
  "KR",
  "SE",
  "CH",
] as const;

interface ParticipantRecord {
  countryCode: string;
  seedIndex: number;
  displayName: string;
  colorPrimary: string;
  colorSecondary: string | null;
  marbleSize: number;
  marbleMass: number;
  material: string;
}

interface RaceRecord {
  id: string;
  participantCount: number;
  configHash: string;
}

test.setTimeout(240_000);

test("designer saves and reloads 20 countries with exact colors, material and flags", async ({
  page,
  request,
}) => {
  const projectResponse = await request.post(`${API_ORIGIN}/api/projects`, {
    data: { name: `Designer E2E ${Date.now()}` },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const project = (await projectResponse.json()) as { id: string; name: string };

  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole("heading", { name: project.name })).toBeVisible();
  await page.getByRole("link", { name: /Race Designer/ }).click();
  await expect(page.getByRole("heading", { name: "Race Designer" })).toBeVisible();

  // The race is created from the empty state; the roster starts empty and the
  // save button stays disabled until the 2-participant minimum is met.
  await page.getByRole("button", { name: "Create race", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create race" });
  await dialog.getByTestId("race-name").fill("E2E Twenty Heat");
  await dialog.getByTestId("race-type").selectOption("FINISH_LINE");
  await dialog.getByTestId("race-create-submit").click();
  await expect(dialog).toBeHidden();

  const count = page.getByTestId("designer-selected-count");
  await expect(count).toHaveText("0 / 100", { timeout: 60_000 });
  await expect(page.getByTestId("designer-save")).toBeDisabled();

  await page.getByTestId("country-checkbox-US").check();
  await expect(count).toHaveText("1 / 100");
  await expect(page.getByTestId("designer-save")).toBeDisabled();
  await expect(page.getByText("Add at least 2 countries to save.")).toBeVisible();

  for (const code of ROSTER) {
    if (code !== "US") {
      await page.getByTestId(`country-checkbox-${code}`).check();
    }
  }
  await expect(count).toHaveText("20 / 100");
  await expect(page.getByTestId("designer-save")).toBeEnabled();

  // Custom appearance for two countries; the rest keep their deterministic
  // starter colors.
  await page.getByTestId("participant-primary-US").fill("#112233");
  await page.getByTestId("participant-secondary-US").fill("#445566");
  await page.getByTestId("participant-material-US").selectOption("glossy");
  await page.getByTestId("participant-size-US").fill("0.31");
  await page.getByTestId("participant-primary-JP").fill("#0a0b0c");
  await page.getByTestId("participant-secondary-JP").fill("#f1e2d3");
  await page.getByTestId("participant-material-JP").selectOption("matte");
  await page.getByTestId("participant-size-JP").fill("0.18");

  // Invalid hex is caught client-side before any request is sent.
  await page.getByTestId("participant-primary-JP").fill("not-a-color");
  await page.getByTestId("designer-save").click();
  await expect(page.getByTestId("designer-error")).toContainText(/six-digit hex/i);
  await page.getByTestId("participant-primary-JP").fill("#0a0b0c");

  const saveResponsePromise = page.waitForResponse(
    (response) => response.url().includes("/participants") && response.request().method() === "PUT",
  );
  await page.getByTestId("designer-save").click();
  const saveResponse = await saveResponsePromise;
  expect(saveResponse.ok()).toBeTruthy();
  const saved = (await saveResponse.json()) as {
    participantCount: number;
    configHash: string;
  };
  expect(saved.participantCount).toBe(20);
  expect(saved.configHash).toMatch(/^[0-9a-f]{64}$/);

  const savedHash = page.getByTestId("designer-saved-hash");
  await expect(savedHash).toHaveAttribute("title", saved.configHash);
  await expect(page.getByTestId("designer-save")).toBeDisabled();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);

  // Full reload: the roster is re-fetched and every value must match exactly.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Race Designer" })).toBeVisible();
  await expect(count).toHaveText("20 / 100", { timeout: 60_000 });
  await expect(page.locator("[data-testid^='participant-row-']")).toHaveCount(20);
  await expect(savedHash).toHaveAttribute("title", saved.configHash);

  await expect(page.getByTestId("participant-primary-US")).toHaveValue("#112233");
  await expect(page.getByTestId("participant-secondary-US")).toHaveValue("#445566");
  await expect(page.getByTestId("participant-material-US")).toHaveValue("glossy");
  await expect(page.getByTestId("participant-size-US")).toHaveValue("0.31");
  await expect(page.getByTestId("participant-primary-JP")).toHaveValue("#0a0b0c");
  await expect(page.getByTestId("participant-material-JP")).toHaveValue("matte");
  await expect(page.getByTestId("participant-size-JP")).toHaveValue("0.18");

  await expect(page.getByTestId("participant-row-US").locator("img")).toHaveAttribute(
    "src",
    /\/flags\/us\.png$/,
  );
  await expect(page.getByTestId("participant-row-JP").locator("img")).toHaveAttribute(
    "src",
    /\/flags\/jp\.png$/,
  );

  await page.screenshot({ path: "test-results/designer-roster.png" });

  // Database-level verification of the same snapshot.
  const racesResponse = await request.get(`${API_ORIGIN}/api/projects/${project.id}/races`);
  const races = (await racesResponse.json()) as RaceRecord[];
  expect(races).toHaveLength(1);
  const race = races[0];
  if (!race) {
    throw new Error("The created race is missing from the project race list");
  }
  expect(race.participantCount).toBe(20);
  expect(race.configHash).toBe(saved.configHash);

  const rosterResponse = await request.get(`${API_ORIGIN}/api/races/${race.id}/participants`);
  const roster = (await rosterResponse.json()) as ParticipantRecord[];
  expect(roster).toHaveLength(20);
  expect(roster.map((row) => row.countryCode)).toEqual([...ROSTER]);
  const byCode = new Map(roster.map((row) => [row.countryCode, row]));
  expect(byCode.get("US")).toMatchObject({
    colorPrimary: "#112233",
    colorSecondary: "#445566",
    material: "glossy",
    marbleSize: 0.31,
  });
  expect(byCode.get("JP")).toMatchObject({
    colorPrimary: "#0a0b0c",
    colorSecondary: "#f1e2d3",
    material: "matte",
    marbleSize: 0.18,
  });
  for (const [index, row] of roster.entries()) {
    expect(row.seedIndex).toBe(index);
  }

  await request.delete(`${API_ORIGIN}/api/projects/${project.id}`);
});
