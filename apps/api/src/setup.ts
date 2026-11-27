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
