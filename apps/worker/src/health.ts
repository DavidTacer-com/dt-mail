import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { healthReport } from "@dt-mail/core";

export interface HealthServer {
  /** Port the server listens on (useful when started with port 0 in tests). */
  port: number;
  close(): Promise<void>;
}

/**
 * Serves `GET /healthz` only, for the container healthcheck and the deploy hook (TASK-003).
 * Not published outside the container network.
 */
export async function startHealthServer(port: number, startedAt: Date, host = "0.0.0.0"): Promise<HealthServer> {
  const server: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      const body = JSON.stringify(healthReport("worker", process.env.DT_GIT_SHA, startedAt));
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(body);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("not found");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
  };
}
