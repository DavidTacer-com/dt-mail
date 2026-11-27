import { defineConfig, devices } from "@playwright/test";

/** E2E for the web app. Runs against the production build (`pnpm build` first); see docs/technical/web.md. */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: { baseURL: "http://localhost:3100", trace: "off" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "pnpm exec next start --port 3100",
    url: "http://localhost:3100/healthz",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
