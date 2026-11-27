import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Self-contained server for the Docker image (TASK-003); traced from the repo root so workspace packages are included.
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  // Local development only: forward /api/v1 to a separately running api (`DT_API_ORIGIN=http://localhost:3001`).
  // In prod Caddy routes /api/* on the same host, so the variable is unset there.
  async rewrites() {
    const origin = process.env.DT_API_ORIGIN;
    return origin ? [{ source: "/api/v1/:path*", destination: `${origin}/api/v1/:path*` }] : [];
  },
};

export default config;
