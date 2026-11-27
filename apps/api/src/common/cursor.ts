import { ApiException } from "./errors.js";

// Opaque pagination cursors (ADR-022): base64url of `{ "v": 1, ...position }`. A cursor only carries a position; it is
// not a security boundary, because every query filters by tenant and user itself. So there is no signature.

export const CURSOR_VERSION = 1;
export const CURSOR_MAX_LENGTH = 512;

export type CursorField = (value: unknown) => boolean;
export type CursorShape = Readonly<Record<string, CursorField>>;
export type CursorPosition<S extends CursorShape> = { [K in keyof S]: string | number };

const INT8_MAX = 9223372036854775807n;

/** Field checks for cursor shapes. */
export const cursorField = {
  /** A non-negative int8 as a decimal string (pg returns bigint as string); larger values would fail in SQL (500). */
  bigint: ((v) => typeof v === "string" && /^(0|[1-9][0-9]{0,18})$/.test(v) && BigInt(v) <= INT8_MAX) as CursorField,
  uuid: ((v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) as CursorField,
  /** ISO 8601 timestamp as produced by `Date.toISOString()`. */
  timestamp: ((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && !Number.isNaN(Date.parse(v))) as CursorField,
} as const;

export function encodeCursor(position: Record<string, string | number>): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, ...position }), "utf8").toString("base64url");
}

const invalid = () => new ApiException("validation_failed", "Invalid cursor", [{ field: "cursor", issue: "invalid" }]);

/** Decodes strictly: base64url only, JSON object, version 1, exactly the keys of `shape`, each passing its check. */
export function decodeCursor<S extends CursorShape>(cursor: string, shape: S): CursorPosition<S> {
  if (cursor.length === 0 || cursor.length > CURSOR_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const { v, ...position } = value as Record<string, unknown>;
  if (v !== CURSOR_VERSION) throw invalid();
  const keys = Object.keys(position);
  if (keys.length !== Object.keys(shape).length) throw invalid();
  for (const key of keys) {
    const check = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (!check || !check(position[key])) throw invalid();
  }
  return position as CursorPosition<S>;
}
