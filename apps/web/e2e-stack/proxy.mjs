// Stack E2E only (TASK-032): one origin like Caddy in prod — /api/* to the api, everything else to the standalone web
// server. Plain Node http, no dependency. Usage: node proxy.mjs <listen> <web port> <api port>
import http from "node:http";

const [listen, web, api] = process.argv.slice(2).map(Number);
http
  .createServer((req, res) => {
    const port = req.url?.startsWith("/api/") ? api : web;
    const upstream = http.request({ host: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  })
  .listen(listen, "127.0.0.1", () => process.stdout.write(`proxy on ${listen}\n`));
