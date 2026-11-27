import createClient, { type Client, type ClientOptions } from "openapi-fetch";
import type { components, paths } from "./schema.js";

// Typed client for /api/v1 (ADR-013, ADR-022). Uses only the standard fetch API, so web, desktop and Expo share it.

export type { components, paths };
export type ApiErrorBody = components["schemas"]["ApiErrorDto"];
export type ApiErrorCode = ApiErrorBody["error"]["code"];
export type ApiClient = Client<paths>;

export interface ApiClientOptions {
  /** Origin of the API, e.g. `https://dtmail.davidtacer.com` (paths already start with /api/v1). */
  baseUrl: string;
  fetch?: ClientOptions["fetch"];
  headers?: Record<string, string>;
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const config: ClientOptions = { baseUrl: options.baseUrl.replace(/\/+$/, "") };
  if (options.fetch) config.fetch = options.fetch;
  if (options.headers) config.headers = options.headers;
  return createClient<paths>(config);
}

/** True for the one error format of /api/v1; clients branch on `error.code`, never on `message`. */
export function isApiError(body: unknown): body is ApiErrorBody {
  if (!body || typeof body !== "object") return false;
  const error = (body as { error?: unknown }).error;
  return (
    !!error &&
    typeof error === "object" &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { requestId?: unknown }).requestId === "string"
  );
}
