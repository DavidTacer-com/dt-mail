import type { INestApplication } from "@nestjs/common";
import type { OpenAPIObject } from "@nestjs/swagger";
import { ErrorFilter } from "./common/error.filter.js";
import { requestIdMiddleware } from "./common/request-id.js";
import { validationPipe } from "./common/validation.js";
import { buildOpenApiDocument } from "./openapi.js";
import { API_PREFIX } from "./prefix.js";

/** Everything main.ts, tests and the OpenAPI CLI share, so they see the same app. */
export function configureApp(app: INestApplication): OpenAPIObject {
  app.setGlobalPrefix(API_PREFIX);
  // Client IP for rate limits from X-Forwarded-For, trusted only from loopback and private addresses (Caddy on the
  // host reaches the container through the Docker bridge). DT_TRUST_PROXY overrides (Express "trust proxy" syntax).
  (app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void }).set(
    "trust proxy",
    process.env.DT_TRUST_PROXY ?? "loopback, uniquelocal",
  );
  // JSON bodies up to 5 MB (draft HTML up to 2 million characters, TASK-018); Express's default is 100 KB. Registered
  // before Nest's own parser, which then skips json. Multipart uploads have their own limit (uploads.controller.ts).
  (app as unknown as { useBodyParser(type: "json", options: { limit: string }): void }).useBodyParser("json", { limit: "5mb" });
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
