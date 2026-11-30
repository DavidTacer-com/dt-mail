"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AiAssistRequest, AiStreamDone } from "./api";
import { useApi } from "./api-context";

/**
 * Whether AI calls would be accepted now (`GET /ai/settings` `ready`; the same query as Settings → AI pomočnik, TASK-027).
 * Unknown while loading or when the settings cannot be read: the AI controls stay hidden then.
 */
export function useAiReady(): { ready: boolean; known: boolean } {
  const api = useApi();
  const q = useQuery({ queryKey: ["ai", "settings"], queryFn: () => api.aiSettings(), staleTime: 60_000, retry: false });
  return { ready: q.data?.ready === true, known: q.isSuccess };
}

export type AiRun =
  | { state: "idle" }
  | { state: "streaming"; text: string }
  | { state: "done"; text: string; end: AiStreamDone }
  | { state: "error"; text: string; error: unknown };

/**
 * One streamed AI answer at a time (TASK-028): `start` stops the previous one, `stop` keeps what arrived, unmounting stops
 * it. Usage and quota change with every call, so the settings query is refreshed at the end.
 */
export function useAiStream() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [run, setRun] = useState<AiRun>({ state: "idle" });
  const current = useRef<AbortController | null>(null);

  useEffect(() => () => current.current?.abort(), []);

  const start = useCallback(
    async (request: AiAssistRequest): Promise<AiRun> => {
      current.current?.abort();
      const ac = new AbortController();
      current.current = ac;
      let text = "";
      setRun({ state: "streaming", text });
      let result: AiRun;
      try {
        const end = await api.aiStream(
          request,
          (piece) => {
            if (ac.signal.aborted) return;
            text += piece;
            setRun({ state: "streaming", text });
          },
          ac.signal,
        );
        result = { state: "done", text, end };
      } catch (error) {
        // Stopped by the user (or replaced by a new call): keep what arrived as a finished answer.
        result = ac.signal.aborted ? { state: "done", text, end: { stopReason: "stopped", omittedBlocks: 0, cut: false } } : { state: "error", text, error };
      }
      if (current.current === ac) {
        current.current = null;
        setRun(result);
        void queryClient.invalidateQueries({ queryKey: ["ai", "settings"] });
      }
      return result;
    },
    [api, queryClient],
  );

  const stop = useCallback(() => current.current?.abort(), []);
  const reset = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setRun({ state: "idle" });
  }, []);

  return { run, start, stop, reset };
}
