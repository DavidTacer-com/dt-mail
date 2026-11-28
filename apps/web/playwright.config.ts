import { defineConfig, devices } from "@playwright/test";

/**
 * E2E for the web app against the server that ships: the standalone build, with static assets copied the way the
 * Dockerfile does (`pnpm build` first). See docs/technical/web.md.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: { baseURL: "http://127.0.0.1:3100", trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command:
      "rm -rf .next/standalone/apps/web/.next/static && cp -r .next/static .next/standalone/apps/web/.next/static && rm -rf .next/standalone/apps/web/public && cp -r public .next/standalone/apps/web/public && PORT=3100 HOSTNAME=127.0.0.1 node .next/standalone/apps/web/server.js",
    url: "http://127.0.0.1:3100/healthz",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
