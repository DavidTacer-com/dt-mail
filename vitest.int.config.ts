import { defineConfig } from "vitest/config";

// Integration tests against the local services from docker-compose.yml (TASK-002).
// Start them with `pnpm env:up && pnpm env:seed`. A missing service fails the run; nothing is skipped.
export default defineConfig({
  resolve: { conditions: ["@dt-mail/source"] },
  // Node-side tests resolve through the SSR environment; without this, workspace packages resolve to dist/, which CI
  // does not build in the integration job (same block as vitest.config.ts).
  ssr: { resolve: { conditions: ["@dt-mail/source"], externalConditions: ["@dt-mail/source"] } },
  test: {
    include: ["{apps,packages}/*/src/**/*.int.test.ts"],
    passWithNoTests: false,
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
