import { expect, type Page } from "@playwright/test";

/**
 * Opens the viewer and waits until the server has listed its scenes, which is
 * when the Render button becomes enabled.
 */
export async function openViewer(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("render")).toBeEnabled();
}

/**
 * Clicks Render and returns the id of the job the server created.
 *
 * @throws {Error} if the response does not carry a job id.
 */
export async function startRender(page: Page): Promise<string> {
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/jobs",
  );
  await page.getByTestId("render").click();
  const body: unknown = await (await created).json();
  if (typeof body !== "object" || body === null || !("id" in body) || typeof body.id !== "string") {
    throw new Error("POST /api/jobs did not return a job id");
  }
  return body.id;
}

/**
 * Counts the distinct RGBA values on the canvas. A blank canvas and a uniform
 * fill both count as one value.
 */
export function distinctCanvasColors(page: Page): Promise<number> {
  return page.getByTestId("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext("2d");
    if (context === null) {
      throw new Error("canvas has no 2D context");
    }
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return new Set(new Uint32Array(pixels.buffer)).size;
  });
}

/** Number of points of the noise sparkline. */
export async function sparklinePointCount(page: Page): Promise<number> {
  const points = await page.locator('[data-testid="noise"] polyline').getAttribute("points");
  return (points ?? "").split(" ").filter((point) => point !== "").length;
}
