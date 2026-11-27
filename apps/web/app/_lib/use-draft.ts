"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, type Draft } from "./api";
import { useApi } from "./api-context";
import { draftInput, isEmpty, type ComposeFields } from "./compose";

export type SaveStatus = "idle" | "saving" | "saved" | "error" | "invalid" | "conflict";

/** Typing pauses this long before a save; the api merges IMAP uploads within 10 s anyway (api.md §Drafts). */
export const AUTOSAVE_MS = 1500;
const RETRY_MS = 5000;

/**
 * Autosave of one draft (ADR-002: the api stores it and queues the IMAP upload). One request at a time, the latest
 * fields win; `version` follows every response, and a 409 means it was saved elsewhere meanwhile (`conflict`).
 * Nothing is saved for an untouched new message.
 */
export function useDraftSave(initialId: string | null, initialVersion: number, onCreated: (id: string) => void) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SaveStatus>(initialId ? "saved" : "idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const id = useRef(initialId);
  const version = useRef(initialVersion);
  const fields = useRef<ComposeFields | null>(null);
  const dirty = useRef(false);
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopped = useRef(false);
  /** After a 409 nothing is saved until the user chose whose version to keep. */
  const conflicted = useRef(false);
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (inflight.current) {
      await inflight.current;
      if (dirty.current) return flush();
      return;
    }
    const f = fields.current;
    if (!dirty.current || !f || stopped.current || conflicted.current) return;
    if (!id.current && isEmpty(f)) return;
    dirty.current = false;
    setStatus("saving");
    const input = draftInput(f);
    const created = !id.current;
    inflight.current = (id.current ? api.updateDraft(id.current, { ...input, version: version.current }) : api.createDraft(input))
      .then((d: Draft) => {
        id.current = d.id;
        version.current = d.version;
        setSavedAt(new Date());
        setStatus(dirty.current ? "saving" : "saved");
        if (created) {
          onCreatedRef.current(d.id);
          void queryClient.invalidateQueries({ queryKey: ["views"] });
        }
        queryClient.setQueryData(["draft", d.id], d);
      })
      .catch((error: unknown) => {
        dirty.current = true; // keep the change; it is saved with the next attempt
        if (error instanceof ApiError && error.status === 409) {
          conflicted.current = true;
          setStatus("conflict");
        }
        else if (error instanceof ApiError && error.status === 400) setStatus("invalid");
        else {
          setStatus("error");
          timer.current = setTimeout(() => void flush(), RETRY_MS);
        }
      })
      .finally(() => {
        inflight.current = null;
      });
    // Typing during the request set a new timer (change); errors wait for RETRY_MS or the next change, never loop.
    await inflight.current;
  }, [api, queryClient]);

  /** Every edit: remember the fields and save after a pause. */
  const change = useCallback(
    (next: ComposeFields) => {
      fields.current = next;
      dirty.current = true;
      setStatus((s) => (s === "conflict" ? s : "saving"));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [flush],
  );

  /** The 409 case: keep my version (on top of the stored one) or take the stored one. */
  const resolveConflict = useCallback(
    async (keep: "mine" | "theirs"): Promise<Draft | null> => {
      if (!id.current) return null;
      const stored = await api.draft(id.current);
      version.current = stored.version;
      conflicted.current = false;
      if (keep === "theirs") {
        dirty.current = false;
        setStatus("saved");
        return stored;
      }
      dirty.current = true;
      setStatus("saving");
      await flush();
      return null;
    },
    [api, flush],
  );

  /** Discard: stop saving and delete the stored draft (if one was created). */
  const discard = useCallback(async () => {
    stopped.current = true;
    clearTimeout(timer.current);
    if (inflight.current) await inflight.current.catch(() => undefined);
    if (id.current) {
      await api.deleteDraft(id.current);
      queryClient.removeQueries({ queryKey: ["draft", id.current] });
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
    }
  }, [api, queryClient]);

  // A window that goes away (closed, or replaced beyond the window limit) still saves what was typed.
  useEffect(() => () => void flush(), [flush]);

  // Leaving the page with an unsaved change asks first.
  useEffect(() => {
    if (status !== "saving" && status !== "error" && status !== "invalid" && status !== "conflict") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [status]);

  return { status, savedAt, change, flush, discard, resolveConflict, draftId: () => id.current, hasChanges: () => dirty.current };
}
