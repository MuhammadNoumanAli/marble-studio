import { expect, test } from "@playwright/test";

test("dashboard counts and project lifecycle use database data", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  const projectsValue = page.getByTestId("stat-projects");
  await expect(projectsValue).toBeVisible();
  const before = Number((await projectsValue.textContent())?.replaceAll(",", "") ?? "0");

  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();

  const name = `E2E Project ${Date.now()}`;
  const renamed = `${name} renamed`;

  await page.getByRole("button", { name: "New project" }).click();
  const createDialog = page.getByRole("dialog", { name: "Create project" });
  await createDialog.getByLabel("Project name").fill(name);
  await createDialog
    .getByLabel("Description (optional)")
    .fill("Created by the Playwright smoke test");
  await createDialog.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible();

  await page.getByRole("button", { name: `Rename ${name}` }).click();
  const renameDialog = page.getByRole("dialog", { name: "Rename project" });
  await renameDialog.getByLabel("Project name").fill(renamed);
  await renameDialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("link", { name: renamed, exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page.getByTestId("stat-projects")).toHaveText(String(before + 1));

  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: `Delete ${renamed}` }).click();
  await page
    .getByRole("dialog", { name: "Delete project" })
    .getByRole("button", { name: "Delete project" })
    .click();
  await expect(page.getByRole("link", { name: renamed, exact: true })).toHaveCount(0);
});
