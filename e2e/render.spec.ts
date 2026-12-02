import { expect, test } from "@playwright/test";

import { distinctCanvasColors, openViewer, sparklinePointCount, startRender } from "./viewer.js";

/** Passes of the completed render. */
const PASSES = 4;

test("renders the cornell scene through all passes", async ({ page }) => {
  await openViewer(page);
  await page.getByTestId("scene").selectOption("cornell");
  await page.locator("#passes").fill(String(PASSES));

  await startRender(page);
  await expect(page.getByTestId("pass")).toContainText(`pass ${PASSES}/${PASSES} `);
  await expect(page.getByTestId("status")).toHaveText("Done");

  await expect.poll(() => distinctCanvasColors(page)).toBeGreaterThan(1);

  // The first pass has no noise estimate, so the sparkline gets one point per later pass.
  expect(await sparklinePointCount(page)).toBe(PASSES - 1);
});

test("cancel stops the job and unlocks the form", async ({ page, request }) => {
  await openViewer(page);
  await page.getByTestId("scene").selectOption("cornell");
  // 4 × 256 is the largest total the server accepts, and it takes far longer than this test.
  await page.locator("#spp").fill("4");
  await page.locator("#passes").fill("256");

  const id = await startRender(page);
  await expect(page.getByTestId("pass")).not.toContainText("pass 0/");

  await page.getByTestId("cancel").click();
  await expect(page.getByTestId("status")).toHaveText("Cancelled");
  await expect(page.getByTestId("render")).toBeEnabled();
  await expect(page.getByTestId("cancel")).toBeDisabled();
  await expect(page.getByTestId("scene")).toBeEnabled();
  await expect(page.locator("#passes")).toBeEnabled();

  const response = await request.get(`/api/jobs/${id}`);
  expect(response.ok()).toBe(true);
  expect(((await response.json()) as { state: string }).state).toBe("cancelled");
});
