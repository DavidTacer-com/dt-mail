import { randomUUID } from "node:crypto";
import type { HttpRequest as Request, HttpResponse as Response, Next as NextFunction } from "./http.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY = Symbol("requestId");

type WithId = Request & { [KEY]?: string };

/** The client's `X-Request-Id` when it is a UUID, otherwise a new one. */
export function chooseRequestId(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value && UUID.test(value) ? value.toLowerCase() : randomUUID();
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const id = chooseRequestId(req.headers["x-request-id"]);
  (req as WithId)[KEY] = id;
  res.setHeader("X-Request-Id", id);
  next();
}

export function requestIdOf(req: Request): string {
  return (req as WithId)[KEY] ?? chooseRequestId(undefined);
}
