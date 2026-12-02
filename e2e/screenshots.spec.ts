import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { distinctCanvasColors, openViewer, startRender } from "./viewer.js";

/** Folder of the images that the README shows. */
const DOCS_DIR = new URL("../docs/", import.meta.url);

/**
 * Passes and samples per pass of every capture. They are fixed here rather than
 * taken from the viewer, so a capture takes seconds per pass and stays within the
 * test timeout whatever the viewer defaults are.
 */
const PASSES = 4;
const SAMPLES_PER_PASS = 4;

// Captures are written only on request, so a normal run never touches the docs folder.
test.skip(process.env.SCREENSHOTS !== "1", "set SCREENSHOTS=1 to write docs/*.png");

for (const scene of ["cornell", "spheres"] as const) {
  test(`writes docs/${scene}.png`, async ({ page }) => {
    await openViewer(page);
    await page.getByTestId("scene").selectOption(scene);
    await page.locator("#spp").fill(String(SAMPLES_PER_PASS));
    await page.locator("#passes").fill(String(PASSES));

    await startRender(page);
    await expect(page.getByTestId("status")).toHaveText("Done");
    await expect.poll(() => distinctCanvasColors(page)).toBeGreaterThan(1);

    await page
      .getByTestId("canvas")
      .screenshot({ path: fileURLToPath(new URL(`${scene}.png`, DOCS_DIR)) });
  });
}
