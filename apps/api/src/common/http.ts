import type { IncomingMessage, ServerResponse } from "node:http";

// The parts of Express's request and response the api uses (no @types/express dependency).
export type HttpRequest = IncomingMessage & { route?: { path?: string }; method?: string };
export type HttpResponse = ServerResponse & {
  status(code: number): HttpResponse;
  json(body: unknown): HttpResponse;
};
export type Next = (error?: unknown) => void;
