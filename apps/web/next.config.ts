import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

const config = (phase: string): NextConfig => ({
  reactStrictMode: true,
  poweredByHeader: false,
  // Self-contained server for the Docker image (TASK-003); traced from the repo root so workspace packages are included.
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  // `next dev` only: forward /api/v1 to a separately running api (`DT_API_ORIGIN=http://localhost:3001`). Never part of
  // a build (rewrites are baked into it); in prod Caddy routes /api/* on the same host.
  async rewrites() {
    const origin = process.env.DT_API_ORIGIN;
    return phase === PHASE_DEVELOPMENT_SERVER && origin
      ? [{ source: "/api/v1/:path*", destination: `${origin}/api/v1/:path*` }]
      : [];
  },
});

export default config;
