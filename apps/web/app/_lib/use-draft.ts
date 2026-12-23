"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, conflictIssue, type Draft, type DraftInput } from "./api";
import { useApi } from "./api-context";
import { draftInput, isEmpty, unchanged, type ComposeFields } from "./compose";

/** `locked`: the draft is being sent (or was sent) elsewhere: the api refuses edits, nothing more is saved. */
export type SaveStatus = "idle" | "saving" | "saved" | "error" | "invalid" | "conflict" | "locked";

/** Typing pauses this long before a save; the api merges IMAP uploads within 10 s anyway (api.md §Drafts). */
export const AUTOSAVE_MS = 1500;
const RETRY_MS = 5000;

/** One write whose outcome is not known yet: resent unchanged, with its key, until the api answers. */
interface Pending {
  id: string | null;
  version: number;
  input: DraftInput;
  /** The forwarded part is removed (TASK-078): sent with every update, harmless when already gone. */
  dropForwarded: boolean;
  key: string;
}

/**
 * Autosave of one draft (ADR-002: the api stores it and queues the IMAP upload). One request at a time, the latest
 * fields win; `version` follows every response.
 * - Network or 5xx: the same request (same body, same Idempotency-Key) is retried every 5 s, so a create whose
 *   response was lost is replayed by the api instead of making a second draft, and an update cannot conflict with itself.
 * - 409 `idempotency_in_progress`: retried like a network failure (TASK-018c).
 * - 409: saved elsewhere meanwhile (`conflict`); nothing is saved until the user chose whose version to keep.
 *   409 with issue `sending`/`sent`: a send froze the draft (`locked`); nothing more is saved.
 * - 404 on update: deleted elsewhere; the text is kept by creating the draft again.
 * - 400: `invalid` until the next change. An untouched new window (or one typed and cleared again) is never stored, a
 *   reply with only its prefilled To, subject and quote neither (TASK-018f).
 */
export function useDraftSave(initialId: string | null, initialVersion: number, onCreated: (id: string) => void) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SaveStatus>(initialId ? "saved" : "idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const id = useRef(initialId);
  const version = useRef(initialVersion);
  const fields = useRef<ComposeFields | null>(null);
  /** Fields the window started with (signature, quote, a reply's To and subject): a new window still equal to them is empty. */
  const startFields = useRef<ComposeFields | null>(null);
  /** The window was opened fresh (not from a stored draft): only such a window is discarded when left untouched. */
  const fresh = initialId === null;
  const dirty = useRef(false);
  const pending = useRef<Pending | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopped = useRef(false);
  const unmounted = useRef(false);
  const conflicted = useRef(false);
  const locked = useRef(false);
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (inflight.current) {
      await inflight.current;
      // A failed request waits for its retry timer; only newer edits go out right away.
      if (dirty.current && !pending.current) return flush();
      return;
    }
    if (stopped.current || conflicted.current) return;
    let req = pending.current;
    if (!req) {
      const f = fields.current;
      if (!dirty.current || !f) return;
      dirty.current = false;
      if (!id.current && (isEmpty(f, startFields.current?.text ?? "") || (startFields.current !== null && unchanged(f, startFields.current)))) {
        setStatus("idle");
        return;
      }
      req = { id: id.current, version: version.current, input: draftInput(f), dropForwarded: !!f.dropForwarded, key: crypto.randomUUID() };
      pending.current = req;
    }
    const sent = req;
    setStatus((s) => (s === "error" ? s : "saving")); // a retry keeps the error on screen until it succeeds
    inflight.current = (sent.id ? api.updateDraft(sent.id, { ...sent.input, version: sent.version, ...(sent.dropForwarded ? { dropForwarded: true } : {}) }, sent.key) : api.createDraft(sent.input, sent.key))
      .then((d: Draft) => {
        pending.current = null;
        id.current = d.id;
        version.current = d.version;
        setSavedAt(new Date());
        setStatus(dirty.current ? "saving" : "saved");
        // Edits made while a retried request was out had no timer of their own (see change).
        if (dirty.current && !unmounted.current) timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
        if (!sent.id) {
          onCreatedRef.current(d.id);
          void queryClient.invalidateQueries({ queryKey: ["views"] });
          void queryClient.invalidateQueries({ queryKey: ["folders"] });
        }
        queryClient.setQueryData(["draft", d.id], d);
      })
      .catch((error: unknown) => {
        const status = error instanceof ApiError ? error.status : 0;
        // A key still in progress (its earlier request was cut off by an api restart) is not a conflict: retry it.
        const inProgress = status === 409 && error instanceof ApiError && error.code === "idempotency_in_progress";
        if (status === 0 || status >= 500 || status === 429 || inProgress) {
          setStatus("error"); // keep `pending`: the same request goes again
          if (!unmounted.current) timer.current = setTimeout(() => void flush(), RETRY_MS);
          return;
        }
        pending.current = null;
        dirty.current = true; // the fields are not stored; they go with the next attempt
        const issue = conflictIssue(error);
        if (issue === "sending" || issue === "sent") {
          conflicted.current = true;
          locked.current = true;
          setStatus("locked");
        } else if (status === 409) {
          conflicted.current = true;
          setStatus("conflict");
        } else if (status === 404 && sent.id) {
          id.current = null;
          version.current = 0;
          if (!unmounted.current) timer.current = setTimeout(() => void flush(), 0);
        } else setStatus("invalid");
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
      setStatus((s) => (s === "conflict" || s === "error" || s === "locked" ? s : "saving"));
      if (pending.current) return; // a failed request is retried first; the newer fields follow it
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [flush],
  );

  /** The editor's text for content it started with (no edit happened yet). */
  const start = useCallback((next: ComposeFields) => {
    // The content the window starts with is never an edit, whatever was reported before it (TASK-018g).
    dirty.current = false;
    fields.current = next;
    startFields.current = next;
  }, []);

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
      await flush();
      return null;
    },
    [api, flush],
  );

  /** Discard: stop saving and delete the stored draft (if one was created; already gone counts as done). */
  const discard = useCallback(async () => {
    stopped.current = true;
    clearTimeout(timer.current);
    if (inflight.current) await inflight.current;
    try {
      if (id.current) await api.deleteDraft(id.current);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        stopped.current = false; // still open and still saving
        if (dirty.current || pending.current) timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
        throw error;
      }
    }
    if (id.current) {
      queryClient.removeQueries({ queryKey: ["draft", id.current] });
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
    }
  }, [api, flush, queryClient]);

  // A window that goes away still saves what was typed (one attempt; the store keeps unsaved windows open).
  useEffect(
    () => () => {
      unmounted.current = true;
      void flush();
    },
    [flush],
  );

  const unsaved = status === "saving" || status === "error" || status === "invalid" || status === "conflict"; // not "locked": nothing can be saved
  // Leaving the page with an unsaved change asks first.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  /** Sending: no autosave may change the draft once the send request is out (the api would refuse it anyway). */
  const stop = useCallback(() => {
    stopped.current = true;
    clearTimeout(timer.current);
  }, []);
  /** A send (here or elsewhere) froze the draft: nothing more is saved and the window may close. */
  const lock = useCallback(() => {
    stopped.current = true;
    conflicted.current = true;
    locked.current = true;
    clearTimeout(timer.current);
    setStatus("locked");
  }, []);
  /** The send was refused: saving goes on (a change made meanwhile is saved after the usual pause). */
  const resume = useCallback(() => {
    stopped.current = false;
    if (dirty.current && !unmounted.current) timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
  }, [flush]);

  return {
    status,
    stop,
    resume,
    lock,
    version: () => version.current,
    locked: () => locked.current,
    savedAt,
    unsaved,
    change,
    start,
    flush,
    discard,
    resolveConflict,
    draftId: () => id.current,
    /** Opened fresh and nothing the user wrote is in it (TASK-018f): closing discards instead of saving. */
    untouched: () => fresh && (!fields.current || !startFields.current || unchanged(fields.current, startFields.current)),
    hasChanges: () => dirty.current || pending.current !== null,
    /** A write failed on the way and goes again with the same key (network, 5xx): worth waiting for before a send. */
    retrying: () => pending.current !== null,
  };
}
