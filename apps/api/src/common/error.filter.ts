import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from "@nestjs/common";
import type { HttpRequest, HttpResponse } from "./http.js";
import { ApiException, ERROR_CODES, type ErrorCode, type ErrorDetail } from "./errors.js";
import { requestIdOf } from "./request-id.js";

const BY_STATUS: Record<number, ErrorCode> = {
  400: "validation_failed",
  401: "unauthenticated",
  403: "forbidden",
  404: "not_found",
  405: "not_found",
  409: "conflict",
  413: "validation_failed",
  415: "validation_failed",
  429: "rate_limited",
  503: "unavailable",
};

/** Fixed messages for errors Nest or Express raise: their own text can echo the request (body, path, query). */
const FIXED_MESSAGE: Partial<Record<ErrorCode, string>> = {
  validation_failed: "Malformed request",
  unauthenticated: "Authentication required",
  forbidden: "Forbidden",
  not_found: "Not found",
  conflict: "Conflict",
  rate_limited: "Too many requests",
};

export interface ErrorBody {
  error: { code: ErrorCode; message: string; requestId: string; details?: ErrorDetail[] };
}

/** Maps any thrown value to the one error format (ADR-022). Pure, so it is unit-tested without HTTP. */
export function toErrorBody(exception: unknown, requestId: string): { status: number; body: ErrorBody } {
  if (exception instanceof ApiException) {
    const error: ErrorBody["error"] = { code: exception.code, message: exception.message, requestId };
    if (exception.details?.length) error.details = exception.details;
    return { status: exception.getStatus(), body: { error } };
  }
  if (exception instanceof HttpException && exception.getStatus() < 500) {
    const status = exception.getStatus();
    const code = BY_STATUS[status] ?? "validation_failed";
    // The status always matches the code's canonical status, so clients see one pairing.
    return { status: ERROR_CODES[code], body: { error: { code, message: FIXED_MESSAGE[code] ?? "Request failed", requestId } } };
  }
  if (exception instanceof HttpException && exception.getStatus() === 503) {
    return { status: 503, body: { error: { code: "unavailable", message: "Service unavailable", requestId } } };
  }
  return { status: 500, body: { error: { code: "internal", message: "Internal error", requestId } } };
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<HttpRequest>();
    const res = http.getResponse<HttpResponse>();
    const requestId = requestIdOf(req);
    const { status, body } = toErrorBody(exception, requestId);
    if (status >= 500) {
      // One JSON line, no body, headers or query values (DEVELOPMENT-RULES §17).
      const route = req.route?.path ?? "unmatched";
      const errorClass = exception instanceof Error ? exception.constructor.name : typeof exception;
      process.stderr.write(`${JSON.stringify({ msg: "request failed", requestId, method: req.method, route, status, errorClass })}\n`);
    }
    res.status(status).setHeader("X-Request-Id", requestId).json(body);
  }
}
