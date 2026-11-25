import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Workspace packages resolve to their TypeScript sources in tests (see package.json "exports").
    conditions: ["@dt-mail/source"],
  },
  // Node-side tests resolve through the SSR environment, which has its own conditions list.
  ssr: { resolve: { conditions: ["@dt-mail/source"], externalConditions: ["@dt-mail/source"] } },
  test: {
    include: ["{apps,packages}/*/src/**/*.test.ts", "apps/web/app/**/*.test.ts"],
    // Integration tests need the local services and run with `pnpm test:int` (vitest.int.config.ts).
    exclude: ["**/node_modules/**", "**/*.int.test.ts"],
    passWithNoTests: false,
  },
});
