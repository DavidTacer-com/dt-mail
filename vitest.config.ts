import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Workspace packages resolve to their TypeScript sources in tests (see package.json "exports").
    conditions: ["@dt-mail/source"],
  },
  test: {
    include: ["{apps,packages}/*/src/**/*.test.ts"],
    passWithNoTests: false,
  },
});
