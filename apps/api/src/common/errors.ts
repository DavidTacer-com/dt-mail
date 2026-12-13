import { applyDecorators, HttpException } from "@nestjs/common";
import { ApiProperty, ApiPropertyOptional, ApiResponse } from "@nestjs/swagger";

/** Every error code of `/api/v1` with its HTTP status (ADR-022). Add new codes here. Clients branch on `code` only. */
export const ERROR_CODES = {
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  idempotency_in_progress: 409,
  idempotency_key_reuse: 422,
  rate_limited: 429,
  internal: 500,
  unavailable: 503,
  // AI gateway (TASK-026, ADR-059).
  /** AI is off for the caller, or the chosen mode cannot be used (`details[0].issue`: off, no_key, managed_not_allowed). */
  ai_off: 403,
  /** Content over the per-call cap, or rejected by the provider as too large. */
  ai_input_too_large: 413,
  /** The provider rejected the key (BYOK). */
  ai_key_invalid: 422,
  /** The managed plan's monthly token quota is used up. */
  ai_quota_exceeded: 429,
  /** The provider failed (`details[0].issue`: rate_limited, overloaded, unavailable, timeout, network, permission, bad_request). */
  ai_provider_error: 502,
  // Attachment preview (TASK-053, ADR-074).
  /** The attachment's type has no preview, or its bytes do not prove the type it claims: download it instead. */
  preview_unavailable: 415,
  /** The attachment is larger than a preview of its kind serves: download it instead. */
  preview_too_large: 413,
  // One-click unsubscribe (TASK-061, ADR-080).
  /** The sender's unsubscribe endpoint could not be reached, refused the request, or is not allowed; one answer for all. */
  unsubscribe_failed: 502,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ErrorDetail {
  field: string;
  issue: string;
}

/** Thrown by handlers and pipes; the global filter turns it into the error body. */
export class ApiException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: ErrorDetail[],
  ) {
    super(message, ERROR_CODES[code]);
  }
}

export class ErrorDetailDto implements ErrorDetail {
  @ApiProperty({ type: String, example: "limit" }) field!: string;
  @ApiProperty({ type: String, example: "max" }) issue!: string;
}

export class ApiErrorBodyDto {
  @ApiProperty({ type: String, enum: Object.keys(ERROR_CODES) }) code!: ErrorCode;
  @ApiProperty({ type: String, description: "English, for developers; clients show text by code" }) message!: string;
  @ApiProperty({ type: String, format: "uuid" }) requestId!: string;
  @ApiPropertyOptional({ type: () => [ErrorDetailDto] }) details?: ErrorDetailDto[];
}

export class ApiErrorDto {
  @ApiProperty({ type: () => ApiErrorBodyDto }) error!: ApiErrorBodyDto;
}

/** Declares error responses of an operation; `internal` is always added. */
export function ApiErrors(...codes: ErrorCode[]): MethodDecorator & ClassDecorator {
  const statuses = new Set<number>([...codes, "internal" as const].map((c) => ERROR_CODES[c]));
  return applyDecorators(
    ...[...statuses].sort().map((status) =>
      ApiResponse({
        status,
        type: ApiErrorDto,
        description: Object.entries(ERROR_CODES)
          .filter(([c, s]) => s === status && (codes as string[]).concat("internal").includes(c))
          .map(([c]) => c)
          .join(", "),
      }),
    ),
  ) as MethodDecorator & ClassDecorator;
}
