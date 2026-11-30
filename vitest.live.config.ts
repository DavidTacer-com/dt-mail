import { defineConfig } from "vitest/config";

// Manual live smoke tests against a real AI provider (TASK-026): `pnpm test:live:ai` with DT_AI_LIVE_ANTHROPIC_KEY set in the
// shell. Not part of CI (no key there, and a paid model is never called by automated suites, ADR-014).
export default defineConfig({
  resolve: { conditions: ["@dt-mail/source"] },
  ssr: { resolve: { conditions: ["@dt-mail/source"], externalConditions: ["@dt-mail/source"] } },
  test: { include: ["apps/*/src/**/*.live.ts"], passWithNoTests: false, testTimeout: 120_000 },
});
