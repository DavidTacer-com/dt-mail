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
  // No service worker unless a spec allows it (pwa.spec.ts): the app's own worker must not stand between a page and
  // the `page.route` mocks of the other specs.
  use: { baseURL: "http://127.0.0.1:3100", trace: "retain-on-failure", screenshot: "only-on-failure", serviceWorkers: "block" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      // CI on a feature PR limits the mobile project to some specs (infra/ci/e2e-run.sh); unset = every spec.
      ...(process.env.E2E_MOBILE_SPECS
        ? { testMatch: process.env.E2E_MOBILE_SPECS.split(",").map((n) => new RegExp(`/${n.replace(/[^\w-]/g, "")}\\.spec\\.ts$`)) }
        : {}),
    },
  ],
  webServer: {
    command:
      "rm -rf .next/standalone/apps/web/.next/static && cp -r .next/static .next/standalone/apps/web/.next/static && rm -rf .next/standalone/apps/web/public && cp -r public .next/standalone/apps/web/public && PORT=3100 HOSTNAME=127.0.0.1 node .next/standalone/apps/web/server.js",
    url: "http://127.0.0.1:3100/healthz",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
