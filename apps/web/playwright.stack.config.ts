import { defineConfig, devices } from "@playwright/test";

/**
 * Beta E2E against the real local stack (TASK-032): Postgres, Dovecot and Mailpit from docker-compose.yml, the built
 * api and worker, the standalone web server, and a small proxy giving them one origin (as Caddy does in prod).
 * Run with `pnpm test:e2e:stack` (infra/local/stack-e2e.sh prepares the stack). Not the mocked suite in ./e2e.
 */
const root = "../..";
const env = {
  PGHOST: "127.0.0.1",
  PGPORT: "5432",
  PGUSER: "dtmail",
  PGDATABASE: "dtmail",
  PGPASSWORD: process.env.DT_LOCAL_PG_PASSWORD ?? "dtmail-local",
  DT_VAULT_KEYS_FILE: `${process.cwd()}/${root}/infra/local/vault/vault-keys`,
};

export default defineConfig({
  testDir: "./e2e-stack",
  fullyParallel: false,
  forbidOnly: true,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  // localhost (not 127.0.0.1): the api's tenant is chosen by host, and Chromium keeps Secure cookies on http://localhost.
  use: { baseURL: "http://localhost:3200", trace: "retain-on-failure", screenshot: "only-on-failure", ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
  webServer: [
    // A connected app's send waits 5 s here instead of 60 (TASK-042c), so the stack test sees Mailpit receive it.
    { command: `node ${root}/apps/api/dist/main.js`, env: { ...env, PORT: "3001", DT_MCP_SEND_UNDO_SECONDS: "5" }, url: "http://127.0.0.1:3001/api/v1/health", reuseExistingServer: false, timeout: 60_000 },
    { command: `node ${root}/apps/worker/dist/main.js`, env, wait: { stdout: /sync runner started/ }, reuseExistingServer: false, timeout: 60_000 },
    {
      command:
        "rm -rf .next/standalone/apps/web/.next/static && cp -r .next/static .next/standalone/apps/web/.next/static && rm -rf .next/standalone/apps/web/public && cp -r public .next/standalone/apps/web/public && PORT=3100 HOSTNAME=127.0.0.1 node .next/standalone/apps/web/server.js",
      url: "http://127.0.0.1:3100/healthz",
      reuseExistingServer: false,
      timeout: 60_000,
    },
    { command: "node e2e-stack/proxy.mjs 3200 3100 3001", url: "http://127.0.0.1:3200/healthz", reuseExistingServer: false, timeout: 30_000 },
  ],
});
