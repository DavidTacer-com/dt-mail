import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";

/** The `/api/v1` contract (ADR-013, ADR-022). Security schemes are declared now and used from TASK-007. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle("DT Mail API")
    .setVersion("1")
    .addServer("/")
    .addCookieAuth("dt_session", { type: "apiKey", in: "cookie" }, "cookie")
    .addBearerAuth({ type: "http", scheme: "bearer" }, "bearer")
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** Deterministic JSON: keys sorted at every level, 2-space indent, trailing newline. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
          )
        : v;
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}
