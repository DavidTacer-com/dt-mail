import { ValidationPipe, type ValidationError } from "@nestjs/common";
import { ApiException, type ErrorDetail } from "./errors.js";

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** Flattens class-validator errors to `{ field, issue }` (nested paths joined with "."). */
export function toDetails(errors: ValidationError[], prefix = ""): ErrorDetail[] {
  return errors.flatMap((e) => {
    const field = prefix ? `${prefix}.${e.property}` : e.property;
    const own = Object.keys(e.constraints ?? {}).map((c) => ({
      field,
      issue: c === "whitelistValidation" ? "unknown_property" : snake(c),
    }));
    return [...own, ...toDetails(e.children ?? [], field)];
  });
}

/** Global pipe: unknown properties are rejected, not dropped (ADR-022). */
export function validationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors) => new ApiException("validation_failed", "Request validation failed", toDetails(errors)),
  });
}
