import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

// One id per build: the service worker's version (TASK-022, `app/sw.js/route.ts`), so every deploy is a new worker.
const buildId = process.env.DT_BUILD_ID ?? randomUUID().slice(0, 12);

const config = (phase: string): NextConfig => ({
  reactStrictMode: true,
  env: { NEXT_PUBLIC_DT_BUILD: buildId },
  poweredByHeader: false,
  // Self-contained server for the Docker image (TASK-003); traced from the repo root so workspace packages are included.
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  // `next dev` only: forward /api/v1 to a separately running api (`DT_API_ORIGIN=http://localhost:3001`). Never part of
  // a build (rewrites are baked into it); in prod Caddy routes /api/* on the same host.
  // The consent page of AI clients (TASK-042) is never shown in a frame (clickjacking of "Dovoli").
  async headers() {
    return [{ source: "/oauth/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "X-Frame-Options", value: "DENY" }] }];
  },
  async rewrites() {
    const origin = process.env.DT_API_ORIGIN;
    return phase === PHASE_DEVELOPMENT_SERVER && origin
      ? [{ source: "/api/v1/:path*", destination: `${origin}/api/v1/:path*` }]
      : [];
  },
});

export default config;
