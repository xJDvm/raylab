import { defineConfig } from "@playwright/test";

/** Host of the e2e render server; loopback only, like the production default. */
const HOST = "127.0.0.1";

/** Port of the e2e render server, fixed so that the base URL is known before it starts. */
const PORT = 8791;

// Optional: set PW_CHROMIUM to use an existing Chromium binary instead of the
// one managed by Playwright. The path is read from the environment only and is
// never written into this repository.
const chromium = process.env.PW_CHROMIUM;

export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: [["list"]],
  // A pass of a path-traced frame takes seconds and a whole render takes minutes, so both the
  // test and its assertions on render progress wait longer than the Playwright defaults.
  timeout: 180_000,
  expect: { timeout: 60_000 },
  use: {
    baseURL: `http://${HOST}:${PORT}`,
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
  webServer: {
    command: "npm run build && npm start",
    url: `http://${HOST}:${PORT}/healthz`,
    env: { RAYLAB_HOST: HOST, RAYLAB_PORT: String(PORT) },
    reuseExistingServer: false,
    timeout: 180_000,
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
