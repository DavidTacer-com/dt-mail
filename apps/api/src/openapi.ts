import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";

/** The `/api/v1` contract (ADR-013, ADR-022). Security schemes are declared now and used from TASK-007. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle("DT Mail API")
    .setVersion("1")
    .addServer("/")
    .addCookieAuth("__Host-dt_session", { type: "apiKey", in: "cookie" }, "cookie")
    .addBearerAuth({ type: "http", scheme: "bearer" }, "bearer")
    .build();
  return withIdempotencyHeader(SwaggerModule.createDocument(app, config));
}

const MUTATING = ["post", "put", "patch", "delete"] as const;

/**
 * Every authenticated mutating operation accepts `Idempotency-Key` (ADR-013): the global interceptor applies it, so
 * the document declares the header and its error responses (400, 409, 422) on every such POST, PUT, PATCH and DELETE.
 */
export function withIdempotencyHeader(document: OpenAPIObject): OpenAPIObject {
  const errorRef = { $ref: "#/components/schemas/ApiErrorDto" };
  for (const item of Object.values(document.paths)) {
    for (const method of MUTATING) {
      const op = item[method];
      // Public operations (no security) ignore the header: no principal to scope the key to.
      if (!op || !op.security?.length) continue;
      op.parameters = [
        ...(op.parameters ?? []),
        {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description: "1–255 printable ASCII; a retry with the same key and body replays the stored response for 24 h",
          schema: { type: "string", minLength: 1, maxLength: 255 },
        },
      ];
      op.responses["400"] ??= { description: "validation_failed", content: { "application/json": { schema: errorRef } } };
      op.responses["409"] ??= { description: "idempotency_in_progress", content: { "application/json": { schema: errorRef } } };
      op.responses["422"] ??= { description: "idempotency_key_reuse", content: { "application/json": { schema: errorRef } } };
    }
  }
  return document;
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
