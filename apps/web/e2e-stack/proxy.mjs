// Stack E2E only (TASK-032): one origin like Caddy in prod — /api/* to the api, everything else to the standalone web
// server. Plain Node http, no dependency. Keeps the Host header (the api picks the tenant by host and checks Origin).
// Usage: node proxy.mjs <listen> <web port> <api port>
import http from "node:http";

const [listen, web, api] = process.argv.slice(2).map(Number);
http
  .createServer((req, res) => {
    const port = req.url?.startsWith("/api/") ? api : web;
    const upstream = http.request({ host: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
      r.on("error", () => res.destroy());
    });
    upstream.on("error", () => {
      // Before the answer started: a clean 502; after: cut the connection, never a truncated 200.
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    req.on("error", () => upstream.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  })
  .listen(listen, "127.0.0.1", () => process.stdout.write(`proxy on ${listen}\n`));
