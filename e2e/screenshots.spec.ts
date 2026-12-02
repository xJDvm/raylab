import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { distinctCanvasColors, openViewer, startRender } from "./viewer.js";

/** Folder of the images that the README shows. */
const DOCS_DIR = new URL("../docs/", import.meta.url);

// Captures are written only on request, so a normal run never touches the docs folder.
test.skip(process.env.SCREENSHOTS !== "1", "set SCREENSHOTS=1 to write docs/*.png");

for (const scene of ["cornell", "spheres"] as const) {
  test(`writes docs/${scene}.png`, async ({ page }) => {
    await openViewer(page);
    await page.getByTestId("scene").selectOption(scene);

    await startRender(page);
    await expect(page.getByTestId("status")).toHaveText("Done");
    await expect.poll(() => distinctCanvasColors(page)).toBeGreaterThan(1);

    await page
      .getByTestId("canvas")
      .screenshot({ path: fileURLToPath(new URL(`${scene}.png`, DOCS_DIR)) });
  });
}
