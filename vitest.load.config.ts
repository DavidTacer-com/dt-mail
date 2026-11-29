import { defineConfig } from "vitest/config";

// Load tests (TASK-020): `pnpm test:load:search`, against the local Postgres (pnpm env:up). Not part of CI.
export default defineConfig({
  resolve: { conditions: ["@dt-mail/source"] },
  ssr: { resolve: { conditions: ["@dt-mail/source"], externalConditions: ["@dt-mail/source"] } },
  test: {
    include: ["apps/*/src/**/*.load.ts"],
    passWithNoTests: false,
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
