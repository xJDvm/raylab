import { defineConfig } from "@playwright/test";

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
  use: {
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
