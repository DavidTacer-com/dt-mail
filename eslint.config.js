// @ts-check
import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import globals from "globals";
import tseslint from "typescript-eslint";

const nodeBuiltins = [
  "assert", "buffer", "child_process", "cluster", "crypto", "dgram", "dns", "events", "fs",
  "fs/promises", "http", "http2", "https", "module", "net", "os", "path", "perf_hooks",
  "process", "readline", "stream", "timers", "tls", "tty", "url", "util", "v8", "vm",
  "worker_threads", "zlib",
];

export default tseslint.config(
  {
    ignores: ["**/node_modules/**", "**/dist/**", "packages/api-client/src/schema.ts", "**/.next/**", "**/next-env.d.ts", "**/coverage/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,ts,tsx}"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "@next/next": nextPlugin },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
    },
    settings: { next: { rootDir: "apps/web" } },
  },
  {
    // packages/core is shared with native clients: no DOM, Node, React or framework APIs (ADR-013).
    files: ["packages/core/src/**/*.ts"],
    ignores: ["packages/core/src/**/*.test.ts"],
    languageOptions: { globals: {} },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            ...nodeBuiltins.map((name) => ({ name, message: "packages/core must not use Node APIs (ADR-013)." })),
            { name: "react", message: "packages/core must stay UI-free (ADR-013)." },
            { name: "react-dom", message: "packages/core must stay UI-free (ADR-013)." },
            { name: "react-native", message: "packages/core must stay UI-free (ADR-013)." },
            { name: "next", message: "packages/core must not depend on Next.js (ADR-013)." },
          ],
          patterns: [
            { group: ["node:*"], message: "packages/core must not use Node APIs (ADR-013)." },
            { group: ["next/*"], message: "packages/core must not depend on Next.js (ADR-013)." },
            { group: ["@nestjs/*"], message: "packages/core must not depend on NestJS (ADR-013)." },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        ...["window", "document", "navigator", "localStorage", "sessionStorage", "process", "Buffer",
          "__dirname", "__filename", "require", "global"].map((name) => ({
          name,
          message: "packages/core must not use DOM or Node globals (ADR-013).",
        })),
      ],
    },
  },
);
// baseline run for TASK-040 (closed unmerged)
