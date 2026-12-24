import { expect, test } from "@playwright/test";

const backendBase = process.env.SWARCRAFT_E2E_API_URL ?? "http://127.0.0.1:8000";

test("stopping a recording creates a timeline clip and triggers no download", async ({ page, context, request }) => {
  const health = await request.get(`${backendBase}/api/health`).catch(() => null);
  test.skip(!health?.ok(), "The Docker backend must be running for the recording integration test.");
  await context.grantPermissions(["microphone"]);
  await page.goto("/");
  await expect(page.getByText("SwarCraft", { exact: false })).toBeVisible();
  await expect(page.getByTitle("Arm track").first()).toBeVisible();
  await page.getByTitle("Arm track").first().click();
  const recordButton = page.getByTestId("record-button");
  await recordButton.click();
  await expect(recordButton).toHaveAttribute("data-record-state", "recording", { timeout: 15_000 });
  await page.waitForTimeout(1_200);
  const downloadPromise = page.waitForEvent("download", { timeout: 2_000 }).then(() => true).catch(() => false);
  await recordButton.click();
  await expect(page.getByTestId("studio-toast")).toContainText("Recording saved as an editable timeline clip", { timeout: 30_000 });
  await expect(page.getByTestId("timeline-clip")).toHaveCount(1);
  expect(await downloadPromise).toBe(false);
});
