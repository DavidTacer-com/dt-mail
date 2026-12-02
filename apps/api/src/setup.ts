import { createRequire } from "node:module";
import { RequestMethod, type INestApplication } from "@nestjs/common";
import type { OpenAPIObject } from "@nestjs/swagger";
import { ErrorFilter } from "./common/error.filter.js";
import { requestIdMiddleware } from "./common/request-id.js";
import { validationPipe } from "./common/validation.js";
import { buildOpenApiDocument } from "./openapi.js";
import { API_PREFIX } from "./prefix.js";

// express.json from the Express that @nestjs/platform-express runs on (no second copy, no new dependency).
const nestExpress = createRequire(createRequire(import.meta.url).resolve("@nestjs/platform-express"));
const largeJson = (nestExpress("express") as { json(o: { limit: string }): (req: unknown, res: unknown, next: (e?: unknown) => void) => void }).json({ limit: "5mb" });
const signatureJson = (nestExpress("express") as { json(o: { limit: string }): (req: unknown, res: unknown, next: (e?: unknown) => void) => void }).json({ limit: "512kb" });
const mcpJson = (nestExpress("express") as { json(o: { limit: string }): (req: unknown, res: unknown, next: (e?: unknown) => void) => void }).json({ limit: "256kb" });
/** The MCP endpoint's bodies up to 256 KB (TASK-042-2, ADR-068); a larger one is 413 before anything runs. */
function mcpJsonParser(req: unknown, res: unknown, next: (e?: unknown) => void): void {
  mcpJson(req, res, next);
}
/**
 * Signature HTML up to 200 000 characters before cleaning (TASK-041b, ADR-070: pasted HTML code carries style blocks
 * and comments), so up to 512 KB on the signature routes only.
 */
function signatureJsonParser(req: unknown, res: unknown, next: (e?: unknown) => void): void {
  signatureJson(req, res, next);
}
/** Named: Nest skips its own parser only for a middleware called `jsonParser`, which this must not be taken for. */
function draftsJsonParser(req: unknown, res: unknown, next: (e?: unknown) => void): void {
  largeJson(req, res, next);
}

/** Everything main.ts, tests and the OpenAPI CLI share, so they see the same app. */
export function configureApp(app: INestApplication): OpenAPIObject {
  // `/api/mcp` (TASK-042) is a JSON-RPC endpoint beside the REST api, not part of `/api/v1`.
  app.setGlobalPrefix(API_PREFIX, { exclude: [{ path: "api/mcp", method: RequestMethod.ALL }] });
  // Client IP for rate limits from X-Forwarded-For, trusted only from loopback and private addresses (Caddy on the
  // host reaches the container through the Docker bridge). DT_TRUST_PROXY overrides (Express "trust proxy" syntax).
  (app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void }).set(
    "trust proxy",
    process.env.DT_TRUST_PROXY ?? "loopback, uniquelocal",
  );
  // Draft bodies up to 5 MB (HTML up to 2 million characters, TASK-018); every other route keeps Express's 100 KB, also
  // the public ones. This parser runs first and marks the body parsed, so Nest's own json parser skips it.
  app.use(`/${API_PREFIX}/drafts`, draftsJsonParser);
  app.use("/api/mcp", mcpJsonParser);
  app.use(`/${API_PREFIX}/mailboxes/:id/signature`, signatureJsonParser);
  app.use(requestIdMiddleware);
  app.useGlobalPipes(validationPipe());
  app.useGlobalFilters(new ErrorFilter());
  const document = buildOpenApiDocument(app);
  const json = JSON.stringify(document);
  app
    .getHttpAdapter()
    .get(`/${API_PREFIX}/openapi.json`, (_req: unknown, res: { setHeader(k: string, v: string): void; end(b: string): void; statusCode: number }) => {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(json);
    });
  return document;
}
