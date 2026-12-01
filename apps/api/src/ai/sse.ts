import { toErrorBody } from "../common/error.filter.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { requestIdOf } from "../common/request-id.js";
import type { AiEvent, AiLoopEvent } from "./gateway.js";

// The one SSE helper of AI features (TASK-026-2, ADR-014: `/api/v1/ai` streams). `start` runs before any byte is
// written, so a refusal (off, quota, rate limit, size) is the normal JSON error with its status. Then:
//   event: delta  data: {"text"}                                         (repeated)
//   event: done   data: {"stopReason","inputTokens","outputTokens","model","mode","omittedBlocks","cut"}
//   event: error  data: {"code","message","requestId","details"?}       (instead of done; the stream ends)
// The assistant's tool loop (TASK-029) adds `tool`, `source`, `draft` and `proposal` events between them, and its `done`
// carries `steps` and `limit` instead of `omittedBlocks` and `cut`.
// and a `: ping` comment every 15 s. A client that disconnects aborts the provider call (metered as aborted).

export const SSE_DESCRIPTION =
  "`text/event-stream`: `event: delta` `{text}` (repeated), then `event: done` `{stopReason, inputTokens, outputTokens, model, mode, omittedBlocks, cut}` " +
  "or `event: error` `{code, message, requestId, details?}`; `: ping` every 15 s. Refusals before the stream starts are JSON errors.";

const HEARTBEAT_MS = 15_000;

export async function sendAiStream(req: HttpRequest, res: HttpResponse, start: (signal: AbortSignal) => Promise<AsyncIterable<AiEvent | AiLoopEvent>>): Promise<void> {
  const abort = new AbortController();
  const onClose = () => abort.abort(new Error("client closed"));
  res.on("close", onClose);
  let stream: AsyncIterable<AiEvent | AiLoopEvent>;
  try {
    stream = await start(abort.signal);
  } catch (err) {
    res.off("close", onClose);
    throw err;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
  const write = (event: string, data: unknown) => {
    if (!res.writableEnded && !abort.signal.aborted) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, HEARTBEAT_MS);
  try {
    for await (const e of stream) {
      if (abort.signal.aborted) break;
      const { type, ...data } = e;
      write(type === "text" ? "delta" : type, data);
    }
  } catch (err) {
    const requestId = requestIdOf(req);
    const { status, body } = toErrorBody(err, requestId);
    if (status >= 500 && body.error.code === "internal") {
      // Same shape as the error filter's line: no body, no content.
      process.stderr.write(`${JSON.stringify({ msg: "request failed", requestId, method: req.method, route: req.route?.path ?? "unmatched", status, errorClass: err instanceof Error ? err.constructor.name : typeof err })}\n`);
    }
    write("error", body.error);
  } finally {
    clearInterval(heartbeat);
    res.off("close", onClose);
    if (!res.writableEnded) res.end();
  }
}
