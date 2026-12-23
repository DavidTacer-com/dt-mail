"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import type { Draft, Identity, Upload } from "../_lib/api";
import { MailFrame } from "./MailFrame";
import { useApi } from "../_lib/api-context";
import { attachmentProblem, fieldsFromDraft, quoteStart, settled, signatureFor, signatureHead, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, mergeAttachmentStates, readyAttachment, type ComposeFields, type ComposeInit } from "../_lib/compose";
import { useCompose, type ComposeWindow } from "../_lib/compose-store";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { useDraftSave, type SaveStatus } from "../_lib/use-draft";
import { retryDelay, SEND_RETRY_BUDGET_MS, sendErrorOf, useSendDraft, waitUnit, type SendError } from "../_lib/send";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";
import { useConfirm } from "./ConfirmDialog";
import { MailboxMarker } from "./MailboxMarker";
import { useMailboxes } from "../_lib/use-mailboxes";
import { RecipientField } from "./RecipientField";
import { RichEditor } from "./RichEditor";
import { AiAssist } from "./AiAssist";
import { useAiReady } from "../_lib/use-ai";
import { fileSize } from "../_lib/format";
import { senderLabel } from "../_lib/sender-name";
import { useSchedule } from "../_lib/schedule";

interface Pending {
  key: string;
  name: string;
  size: number;
  error?: "too_large" | "too_many" | "failed";
}

/** What the editor serialises for the empty first line a new message starts with (above the signature). */
const EMPTY_LINE = "<p></p>";


function initialFields(init: ComposeInit | undefined, identities: Identity[]): ComposeFields {
  const identity = identities.find((i) => i.mailboxId === init?.mailboxId) ?? identities.find((i) => i.isDefault) ?? identities[0];
  // A new message starts with the sender's signature; a reply starts with an empty line, the signature, then the quote
  // (TASK-018e) — each only when the identity uses its signature there (TASK-041).
  const signature = signatureFor(identity, init?.html ? "reply" : "new");
  const html = init?.html
    ? init.html.startsWith(EMPTY_LINE) ? EMPTY_LINE + signature + init.html.slice(EMPTY_LINE.length) : init.html
    : signature ? `${EMPTY_LINE}${signature}` : "";
  return {
    mailboxId: identity?.mailboxId ?? init?.mailboxId ?? "",
    to: init?.to ?? [],
    cc: init?.cc ?? [],
    bcc: [],
    subject: init?.subject ?? "",
    html,
    text: "",
    attachments: [],
    replyToMessageId: init?.replyToMessageId ?? null,
    forwardOfMessageId: null,
  };
}

/** How often a window asks for its forwarded attachments while the worker still fetches them (TASK-018d). */
export const ATTACHMENT_POLL_MS = 1500;

function StatusLine({ status, savedAt }: { status: SaveStatus; savedAt: Date | null }) {
  const { t, locale } = useT();
  const time = savedAt ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(savedAt) : "";
  if (status === "error" || status === "invalid" || status === "locked")
    return (
      <p role="alert" className="text-sm text-danger">
        {t(status === "error" ? "compose.saveError" : status === "locked" ? "compose.locked" : "compose.saveInvalid")}
      </p>
    );
  const saved = status === "saved" && time ? t("compose.saved", { time }) : "";
  // Only "saved" is announced (politely); "saving" would speak on every pause in typing.
  return (
    <p className="text-sm text-muted">
      <span aria-hidden>{status === "saving" ? t("compose.saving") : saved}</span>
      <span role="status" className="sr-only">{saved}</span>
    </p>
  );
}

/** Why "Pošlji" did not send, in place of the save status (an alert, so it is read out at once). */
function SendErrorLine({ error }: { error: SendError }) {
  const { t, tn } = useT();
  let text: string;
  if (error.kind === "rateLimited") {
    if (error.retryAfter === null) text = t("send.error.rateLimitedLater");
    else {
      const w = waitUnit(error.retryAfter);
      text = t("send.error.rateLimited", { wait: tn(w.unit === "minutes" ? "send.wait.minutes" : "send.wait.hours", w.count) });
    }
  } else text = t(`send.error.${error.kind}`);
  return (
    <p role="alert" className="text-sm text-danger">
      {text}
    </p>
  );
}

type Layout = "docked" | "expanded";

function Form({ win, draft, identities, layout, mobileVisible, phone, onLayout }: {
  win: ComposeWindow;
  draft: Draft | null;
  identities: Identity[];
  layout: Layout;
  mobileVisible: boolean;
  phone: boolean;
  onLayout: (l: Layout) => void;
}) {
  const { t, locale } = useT();
  // AI controls (TASK-028) once the settings are known; the panel itself says when AI is off.
  const aiKnown = useAiReady().known;
  const api = useApi();
  const { close, setMinimized, setDraftId, setUnsaved } = useCompose();
  const toast = useToast((s) => s.show);
  const titleId = useId();
  const [fields, setFields] = useState<ComposeFields>(() => (draft ? fieldsFromDraft(draft) : initialFields(win.init, identities)));
  const ref = useRef(fields);
  const [showCc, setShowCc] = useState(fields.cc.length > 0 || fields.bcc.length > 0);
  const [pending, setPending] = useState<Pending[]>([]);
  const [editorKey, setEditorKey] = useState(0);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const uploads = useRef(new Set<Promise<unknown>>());
  const save = useDraftSave(draft?.id ?? null, draft?.version ?? 0, (id) => setDraftId(win.key, id));
  const sendDraft = useSendDraft();
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<SendError | null>(null);
  /** A failed save or send is being retried (TASK-018c): "Pošiljanje …" stays and the status line says why. */
  const [retrying, setRetrying] = useState(false);
  const failToast = useRef<number | null>(null);
  /** One Idempotency-Key per draft version: a retry after a lost answer is replayed by the api, not sent twice. */
  const sendButton = useRef<HTMLButtonElement>(null);
  const sendKey = useRef<{ draftId: string; version: number; key: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  /**
   * The signature block this window inserted, as the editor serialised it: the identity it belongs to, its HTML and what
   * follows it (empty for a new message, the quote of a reply). Null when the body came from a stored draft or a forward.
   */
  const signature = useRef<{ mailboxId: string; html: string; tail: string } | null>(null);
  // A stored draft keeps what it has; a forward the api has just made (`fresh`) starts like a new window: an empty line
  // and its mailbox's signature, which "Od" may still swap (TASK-041).
  const signatureAtStart = useRef((!draft || (!!win.fresh && draft.version === 1)) && (!win.init?.html || win.init.html.startsWith(EMPTY_LINE)));
  const quoted = !!win.init?.html;
  /** Replies, reply all and forwards use the "replies and forwards" signature option; a new message the other. */
  const signatureKind = quoted || !!draft?.forwardOfMessageId ? "reply" : "new";

  // The store keeps a window with unsaved changes open when more windows are opened (B4 in review round 1).
  useEffect(() => setUnsaved(win.key, save.unsaved), [save.unsaved, setUnsaved, win.key]);

  // Forwarded attachments the worker still fetches (TASK-018d): their states follow the stored draft until all are in.
  const preparing = fields.attachments.some((a) => a.state === "pending");
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!preparing) return;
    let stopped = false;
    const tick = async () => {
      const id = saveRef.current.draftId();
      if (!id) return;
      try {
        const stored = await api.draft(id);
        if (stopped) return;
        const next = mergeAttachmentStates(ref.current.attachments, stored.attachments);
        if (next === ref.current.attachments) return;
        ref.current = { ...ref.current, attachments: next };
        setFields(ref.current);
      } catch {
        // the next tick asks again
      }
    };
    const timer = setInterval(() => void tick(), ATTACHMENT_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [preparing, api]);

  // Focus goes back to whatever opened the window (Novo sporočilo, Odgovori, …) when it closes.
  const opener = win.opener;
  useEffect(() => {
    const node = root.current;
    return () => {
      // After the commit that removed the window (and the page's inert), so the opener can take focus again.
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || node?.contains(document.activeElement))) opener.focus();
    };
  }, [opener]);

  /** The signature and quote this window inserted, while they are still the untouched end of the body (the AI's "own text" stops there). */
  const aiTail = () => {
    const s = signature.current;
    const head = s ? signatureHead(ref.current.html, s) : null;
    return s && head !== null ? ref.current.html.slice(head.length) : null;
  };

  /** The editor's own HTML and text for the content it started with: stored without counting as an edit. */
  const started = ({ html, text }: { html: string; text: string }) => {
    if (signatureAtStart.current) {
      signatureAtStart.current = false;
      if (html.startsWith(EMPTY_LINE)) {
        // A reply: the signature ends where the quote starts.
        const cut = quoted ? quoteStart(html, EMPTY_LINE.length) : html.length;
        if (cut >= 0) signature.current = { mailboxId: ref.current.mailboxId, html: html.slice(EMPTY_LINE.length, cut), tail: html.slice(cut) };
      }
    }
    const next = { ...ref.current, html, text };
    ref.current = next;
    setFields(next);
    save.start(next);
  };

  /**
   * "Od" changed (TASK-038): the old identity's signature gives way to the new one's, but only while the signature block
   * is still the tail of the body exactly as inserted. Edited, deleted or moved: it is left alone, like the text above it.
   */
  const changeFrom = (mailboxId: string) => {
    const old = signature.current;
    const editor = editorRef.current;
    const next = identities.find((i) => i.mailboxId === mailboxId);
    update({ mailboxId });
    if (!old || !editor || !next || old.mailboxId === mailboxId) return;
    const head = signatureHead(ref.current.html, old);
    if (head === null) {
      signature.current = null; // edited: the block is the user's now
      return;
    }
    editor.commands.setContent(head + signatureFor(next, signatureKind) + old.tail, { emitUpdate: true });
    // The editor's own serialisation of the new block (it may differ from the raw signature HTML).
    const now = settled(editor.getHTML(), old.tail);
    const tail = settled(old.tail, old.tail);
    const cut = now.length - tail.length;
    signature.current = now.startsWith(head) && now.endsWith(tail) && cut >= head.length ? { mailboxId, html: now.slice(head.length, cut), tail } : null;
  };

  const update = (patch: Partial<ComposeFields>) => {
    setSendError(null);
    const next = { ...ref.current, ...patch };
    ref.current = next;
    setFields(next);
    save.change(next);
  };

  // Uploads still running count toward the api's limits (25 MB together, 50 files).
  const reserved = useRef({ bytes: 0, files: 0 });
  const attach = async (files: FileList | null) => {
    const run = (async () => {
      for (const file of Array.from(files ?? [])) {
        const key = `${file.name}-${file.size}-${Math.random()}`;
        const used = ref.current.attachments.reduce((n, a) => n + a.size, 0) + reserved.current.bytes;
        const count = ref.current.attachments.length + reserved.current.files;
        const error = file.size + used > MAX_ATTACHMENT_BYTES ? "too_large" : count >= MAX_ATTACHMENTS ? "too_many" : undefined;
        if (error) {
          setPending((p) => [...p, { key, name: file.name, size: file.size, error }]);
          continue;
        }
        setPending((p) => [...p, { key, name: file.name, size: file.size }]);
        reserved.current = { bytes: reserved.current.bytes + file.size, files: reserved.current.files + 1 };
        try {
          const upload: Upload = await api.upload(file);
          setPending((p) => p.filter((x) => x.key !== key));
          update({ attachments: [...ref.current.attachments, readyAttachment(upload)] });
        } catch {
          setPending((p) => p.map((x) => (x.key === key ? { ...x, error: "failed" } : x)));
        } finally {
          reserved.current = { bytes: reserved.current.bytes - file.size, files: reserved.current.files - 1 };
        }
      }
    })();
    uploads.current.add(run);
    if (fileInput.current) fileInput.current.value = "";
    await run;
    uploads.current.delete(run);
  };

  const finish = async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    await Promise.allSettled([...uploads.current]); // a file still uploading belongs to the draft being closed
    if (save.untouched()) {
      // Opened and closed without writing (TASK-018f): no draft, and one saved meanwhile (typed, then undone) is deleted.
      try {
        await save.discard();
      } catch {
        closingRef.current = false;
        setClosing(false);
        toast({ message: t("compose.discardFailed"), error: true });
        return;
      }
      close(win.key);
      return;
    }
    await save.flush();
    closingRef.current = false;
    setClosing(false);
    if (save.hasChanges() && !save.locked()) return; // not saved: the status line says why; the window stays open
    close(win.key);
    if (save.draftId()) toast({ message: t("compose.closedSaved") });
  };

  /**
   * Pošlji: finish uploads, store the latest fields, then ask the api to send after the undo window (TASK-018b).
   * The window closes only once the api accepted the send (the outbox row exists); the countdown toast offers the undo.
   * A save or send that fails on the way (network, 5xx, a deploy) is retried with the same key while "Pošiljanje …"
   * shows (TASK-018c); a final failure keeps the window open with its content, says why and offers "Poskusi znova".
   */
  /** `at`: a scheduled send (TASK-065) at that time instead of the undo window; a retry keeps it (never sends early). */
  const lastAt = useRef<Date | undefined>(undefined);
  const send = async (at?: Date) => {
    if (closingRef.current) return;
    lastAt.current = at;
    const all = [...ref.current.to, ...ref.current.cc, ...ref.current.bcc];
    if (all.some((r) => !r.valid)) return setSendError({ kind: "invalid" });
    if (!all.length) return setSendError({ kind: "required" });
    // Forwarded attachments still being fetched, failed or over 25 MB together: the api would refuse; say why here.
    const problem = attachmentProblem(ref.current.attachments);
    if (problem) return setSendError({ kind: problem === "pending" ? "attachmentsPending" : problem === "failed" ? "attachmentsFailed" : "attachmentsTooLarge" });
    closingRef.current = true;
    setSending(true);
    setSendError(null);
    if (failToast.current !== null) useToast.getState().dismiss(failToast.current);
    failToast.current = null;
    let failed: SendError | null = null;
    try {
      await Promise.allSettled([...uploads.current]);
      // An autosave in flight is awaited; one that failed on the way is retried (same key) before the send goes.
      const started = Date.now();
      await save.flush();
      for (let attempt = 1; save.retrying() && !save.locked() && Date.now() - started + retryDelay(attempt) <= SEND_RETRY_BUDGET_MS; attempt++) {
        setRetrying(true);
        await new Promise((r) => setTimeout(r, retryDelay(attempt)));
        await save.flush();
      }
      const draftId = save.draftId();
      if (save.locked()) {
        setSendError({ kind: "sending" });
        return;
      }
      if (!draftId || save.hasChanges()) {
        failed = { kind: "save" };
        return setSendError(failed);
      }
      const version = save.version();
      const prev = sendKey.current;
      const key = prev && prev.draftId === draftId && prev.version === version ? prev.key : crypto.randomUUID();
      sendKey.current = { draftId, version, key };
      save.stop();
      try {
        await sendDraft(draftId, { key, onRetry: () => setRetrying(true), budgetMs: Math.max(0, SEND_RETRY_BUDGET_MS - (Date.now() - started)), ...(at ? { at } : {}) });
      } catch (error) {
        const reason = sendErrorOf(error);
        // Already being sent or sent (another tab): nothing here may change it any more; the window may close.
        if (reason.kind === "sending" || reason.kind === "sent") save.lock();
        else save.resume();
        if (reason.kind === "failed") failed = reason;
        setSendError(reason);
        return;
      }
      close(win.key);
    } finally {
      closingRef.current = false;
      setSending(false);
      setRetrying(false);
      // A send that did not go out says so where it is seen even with the window minimized, with a retry.
      if (failed) {
        failToast.current = toast({
          title: t("send.failed.title"),
          message: t(`send.error.${failed.kind}` as "send.error.failed"),
          error: true,
          sticky: true,
          action: { label: t("send.retry"), run: () => void retryRef.current() },
        });
      }
      // Refused: the form was inert while sending, so focus went away; it returns to Pošlji (no-op once closed).
      requestAnimationFrame(() => sendButton.current?.focus());
    }
  };
  const retryRef = useRef(send);
  retryRef.current = () => {
    setMinimized(win.key, false);
    return send(lastAt.current);
  };
  // The failure toast belongs to this window: it goes when the window does (sent, discarded or closed).
  useEffect(() => () => {
    if (failToast.current !== null) useToast.getState().dismiss(failToast.current);
  }, []);

  const discard = async () => {
    if (closingRef.current) return;
    try {
      await save.discard();
      close(win.key);
      toast({ message: t("compose.discarded") });
    } catch {
      toast({ message: t("compose.discardFailed"), error: true });
    }
  };

  const conflict = async (keep: "mine" | "theirs") => {
    let stored: Draft | null;
    try {
      stored = await save.resolveConflict(keep);
    } catch {
      toast({ message: t("compose.conflictFailed"), error: true });
      return;
    }
    if (stored) {
      const next = fieldsFromDraft(stored);
      ref.current = next;
      setFields(next);
      signature.current = null; // the stored body replaces it
      setEditorKey((k) => k + 1); // the editor takes its content once; a new key loads the stored body
    }
  };

  // Focus lands where writing starts: the first empty address field, else the body (RichEditor autofocus).
  const focusBody = fields.to.length > 0;
  const focusOnOpen = useRef(!focusBody);
  useEffect(() => {
    if (focusOnOpen.current) root.current?.querySelector<HTMLInputElement>("input[type=text]")?.focus();
  }, []);

  // A full-screen composer on a phone: toasts sit just above its bottom bar (formatting + send row, safe area included)
  // instead of over it (TASK-038). The bar's height is published as a CSS variable the Toaster reads.
  const onPhoneScreen = phone && mobileVisible;
  useEffect(() => {
    if (!onPhoneScreen) return;
    let observer: ResizeObserver | undefined;
    let frame = 0;
    // The bar mounts with the editor, a moment after the window: look for it until it is there.
    const attach = () => {
      const dock = root.current?.querySelector<HTMLElement>("[data-compose-dock]");
      if (!dock) {
        frame = requestAnimationFrame(attach);
        return;
      }
      const publish = () => document.documentElement.style.setProperty("--dt-toast-bottom", `${Math.ceil(dock.getBoundingClientRect().height) + 12}px`);
      publish();
      observer = new ResizeObserver(publish);
      observer.observe(dock);
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.documentElement.style.removeProperty("--dt-toast-bottom");
    };
  }, [onPhoneScreen]);

  // The window says what it is; the subject is shown once, in its own field.
  const title = t(fields.forwardOfMessageId ? "compose.mode.forward" : fields.replyToMessageId ? "compose.mode.reply" : draft ? "compose.mode.draft" : "compose.new");
  const minimized = win.minimized && layout === "docked";
  const identity = identities.find((i) => i.mailboxId === fields.mailboxId);
  const forwardedHtml = fields.dropForwarded ? "" : (draft?.forwardedHtml ?? "");
  const askConfirm = useConfirm((s) => s.ask);
  /**
   * "Odstrani posredovano sporočilo" (TASK-078): the forwarded part is not sent, and its inline images go with it; the
   * files stay (each has its own ×). It cannot be brought back (the next save drops it on the api), so it asks first.
   */
  const removeForwarded = () =>
    askConfirm({
      title: t("compose.removeForwarded"),
      body: t("compose.removeForwardedBody"),
      confirmLabel: t("compose.removeForwardedConfirm"),
      onConfirm: () => update({ dropForwarded: true, attachments: ref.current.attachments.filter((a) => !a.inline) }),
    });
  // Inline images of a forwarded HTML go with it; only files are chips.
  const files = fields.attachments.filter((a) => !a.inline);
  const tooLarge = attachmentProblem(fields.attachments) === "tooLarge";
  // The sender's mailbox colour, as on its threads in All inboxes.
  const fromMarker = useMailboxes().byId.get(fields.mailboxId)?.marker;
  // Already a recipient in any of the three fields: not suggested again (TASK-039).
  const taken = [...fields.to, ...fields.cc, ...fields.bcc];
  const ccToggle = !showCc && (
    <button type="button" onClick={() => setShowCc(true)} className="ml-auto shrink-0 px-1 text-sm font-semibold text-muted underline underline-offset-4 hover:text-ink">
      {t("compose.showCc")}
    </button>
  );

  const frame =
    layout === "expanded"
      ? "md:fixed md:inset-x-0 md:top-10 md:bottom-10 md:z-40 md:mx-auto md:w-[min(920px,calc(100vw-4rem))] md:rounded-[8px]"
      : minimized
        ? "md:w-[260px] md:rounded-t-[8px]"
        : "md:h-[min(640px,calc(100dvh-4rem))] md:w-[min(560px,calc(100vw-2rem))] md:rounded-t-[8px]";
  return (
    <div
      ref={root}
      role="dialog"
      data-composer
      aria-modal={layout === "expanded" || phone}
      aria-labelledby={titleId}
      aria-busy={sending || undefined}
      // While the send request is out nothing may change the draft (typing would be lost, discard would race it).
      inert={sending}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          void finish();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          void send();
        }
      }}
      className={
        `${mobileVisible ? "fixed inset-0 z-40 flex" : "hidden"} min-h-0 flex-col overflow-hidden bg-surface text-ink ${layout === "expanded" ? "" : "md:relative md:inset-auto md:z-auto"} md:flex md:border md:border-field md:shadow-[0_16px_40px_rgb(30_28_23/0.24),0_2px_6px_rgb(30_28_23/0.12)] dark:md:border-field dark:md:shadow-[0_16px_40px_rgb(0_0_0/0.65)] ${frame}`
      }
    >
      <header className="flex items-center gap-1 border-b border-line bg-paper py-1.5 pr-1.5 pl-4">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-muted">
          {title}
        </h2>
        <Tooltip label={win.minimized ? t("compose.restore") : t("compose.minimize")}><button type="button" aria-label={win.minimized ? t("compose.restore") : t("compose.minimize")} onClick={() => setMinimized(win.key, !win.minimized)} className={`hidden size-9 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink ${layout === "docked" ? "md:grid" : ""}`}>
          <Icon name="minimize" size={18} />
        </button></Tooltip>
        <Tooltip label={layout === "expanded" ? t("compose.dock") : t("compose.expand")}><button type="button" aria-label={layout === "expanded" ? t("compose.dock") : t("compose.expand")} onClick={() => onLayout(layout === "expanded" ? "docked" : "expanded")} className={`hidden size-9 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink md:grid`}>
          <Icon name={layout === "expanded" ? "collapse" : "expand"} size={18} />
        </button></Tooltip>
        <Tooltip label={t("compose.close")} shortcut={["Esc"]}><button type="button" aria-label={t("compose.close")} disabled={closing} onClick={() => void finish()} className="grid size-9 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink">
          <Icon name="close" size={18} />
        </button></Tooltip>
      </header>
      {!minimized && (
        <>
          {save.status === "conflict" && (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-notice px-4 py-2.5 text-sm">
              <span className="flex-1">{t("compose.conflict")}</span>
              <button type="button" onClick={() => void conflict("theirs")} className="font-bold underline underline-offset-4">
                {t("compose.conflictTheirs")}
              </button>
              <button type="button" onClick={() => void conflict("mine")} className="font-bold underline underline-offset-4">
                {t("compose.conflictMine")}
              </button>
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {identities.length > 1 ? (
              <label className="flex min-h-11 items-center gap-1.5 border-b border-line px-4">
                <span className="mr-1 w-[3.75rem] shrink-0 text-muted">{t("compose.from")}</span>
                {fromMarker !== undefined && <MailboxMarker marker={fromMarker} className="size-2.5" />}
                <select value={fields.mailboxId} onChange={(e) => changeFrom(e.target.value)} className="min-w-0 flex-1 appearance-none bg-transparent py-2 pr-6">
                  {identities.map((i) => (
                    <option key={i.mailboxId} value={i.mailboxId}>
                      {senderLabel(i)}
                    </option>
                  ))}
                </select>
                <span aria-hidden className="pointer-events-none -ml-6 text-muted"><Icon name="chevron" size={18} /></span>
              </label>
            ) : (
              identity && (
                <p className="flex min-h-11 items-center gap-1.5 border-b border-line px-4">
                  <span className="mr-1 w-[3.75rem] shrink-0 text-muted">{t("compose.from")}</span>
                  <span className="truncate">{senderLabel(identity)}</span>
                </p>
              )
            )}
            <RecipientField label={t("compose.to")} value={fields.to} onChange={(to) => update({ to })} after={ccToggle} taken={taken} />
            {showCc && (
              <>
                <RecipientField label={t("compose.cc")} value={fields.cc} onChange={(cc) => update({ cc })} taken={taken} />
                <RecipientField label={t("compose.bcc")} value={fields.bcc} onChange={(bcc) => update({ bcc })} taken={taken} />
              </>
            )}
            {/* A divider under Zadeva as under Od and Za: it reads as a field, not as the start of the body (TASK-037). */}
            <label className="flex min-h-11 items-start gap-1.5 border-b border-line px-4">
              <span className="mr-1 w-[3.75rem] shrink-0 py-2.5 leading-snug text-muted">{t("compose.subject")}</span>
              {/* A one-line textarea that grows (field-sizing), so a long subject wraps instead of being cut. */}
              <textarea
                rows={1}
                value={fields.subject}
                maxLength={998}
                onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                onChange={(e) => update({ subject: e.target.value.replace(/[\r\n]+/g, " ") })}
                className="w-full min-w-0 resize-none bg-transparent py-2.5 leading-snug outline-none [field-sizing:content]"
              />
            </label>
            <RichEditor key={editorKey} editorRef={editorRef} roomy={!!forwardedHtml} initialHtml={fields.html} label={t("compose.body")} autofocus={focusBody} onStart={started} onChange={({ html, text }) => update({ html, text })}
              dockClassName={forwardedHtml ? "sticky bottom-0 bg-surface" : ""}
              assist={aiKnown ? (editor, close) => <AiAssist editor={editor} replyToMessageId={fields.replyToMessageId} tail={aiTail} onClose={close} /> : undefined}
              footer={
          <footer className="flex flex-wrap items-center gap-2 px-4 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-md:pb-[max(1rem,env(safe-area-inset-bottom))]">
            {/* One split button (TASK-066): Pošlji and its arrow share height and fill, round only the outer corners and meet at a 1 px divider; the focus ring sits inside each half so the shape never breaks. */}
            <div className="flex h-11 items-stretch">
              <button
                ref={sendButton}
                type="button"
                aria-disabled={sending}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                onClick={() => void send()}
                className="flex h-11 items-center gap-2 rounded-l-control bg-ink px-5 font-semibold text-inverse hover:opacity-90 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-inverse aria-disabled:cursor-default aria-disabled:opacity-60"
              >
                {sending ? t("send.inProgress") : t("compose.send")}
              </button>
              <SendOptions disabled={sending} onSchedule={() => useSchedule.getState().ask({ onPick: (at) => void send(at) })} />
            </div>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => void attach(e.target.files)} />
            <Tooltip label={t("compose.attach")}><button type="button" aria-label={t("compose.attach")} onClick={() => fileInput.current?.click()} className="grid size-10 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink">
              <Icon name="clip" />
            </button></Tooltip>
            {/* A refusal can be long: on a phone it gets its own row above the buttons. */}
            <div className={`min-w-0 flex-1 px-1 ${sendError ? "max-md:order-first max-md:basis-full" : ""}`}>
              {sendError ? <SendErrorLine error={sendError} /> : retrying ? <p role="status" className="text-sm text-muted">{t("send.retrying")}</p> : <StatusLine status={save.status} savedAt={save.savedAt} />}
            </div>
            <Tooltip label={t("compose.discard")}><button type="button" aria-label={t("compose.discard")} onClick={() => void discard()} className="grid size-10 place-items-center rounded-control text-muted hover:bg-hover hover:text-danger">
              <Icon name="trash" />
            </button></Tooltip>
          </footer>
              }
            >
            {(preparing || tooLarge) && (
              <p role={tooLarge ? "alert" : "status"} className={`border-t border-line px-4 pt-3 text-sm ${tooLarge ? "text-danger" : "text-muted"}`}>
                {tooLarge ? t("compose.attachmentsTooLarge") : t("compose.preparingAttachments")}
              </p>
            )}
            {(files.length > 0 || pending.length > 0) && (
              <ul aria-label={t("read.attachments")} className={`flex flex-wrap gap-2 px-4 py-3 ${preparing || tooLarge ? "" : "border-t border-line"}`}>
                {files.map((a) => (
                  <li key={a.id} className={`flex max-w-full items-center gap-2 rounded-control border py-1.5 pr-1 pl-3 text-sm ${a.state === "failed" ? "border-danger text-danger" : "border-line"}`}>
                    <Icon name="clip" size={16} />
                    <span className="max-w-[24ch] truncate">{a.filename}</span>
                    {a.state === "pending" ? (
                      <span role="status" className="text-muted">{t("compose.preparing")}</span>
                    ) : a.state === "failed" ? (
                      <span role="alert">{t(a.errorCode === "too_large" ? "compose.forwardTooLarge" : "compose.forwardUnavailable")}</span>
                    ) : (
                      <span className="text-muted">{fileSize(a.size, locale)}</span>
                    )}
                    <button type="button" aria-label={t("compose.removeAttachment", { name: a.filename })} onClick={() => update({ attachments: ref.current.attachments.filter((x) => x.id !== a.id) })} className="grid size-7 place-items-center rounded-control hover:bg-hover">
                      <Icon name="close" size={14} />
                    </button>
                  </li>
                ))}
                {pending.map((p) => (
                  <li key={p.key} className={`flex max-w-full items-center gap-2 rounded-control border py-1.5 pr-1 pl-3 text-sm ${p.error ? "border-danger text-danger" : "border-line text-muted"}`}>
                    <span className="max-w-[24ch] truncate">{p.name}</span>
                    <span role={p.error ? "alert" : "status"}>
                      {p.error === "too_large" ? t("compose.tooLarge") : p.error === "too_many" ? t("compose.tooMany") : p.error === "failed" ? t("compose.uploadFailed") : t("compose.uploading")}
                    </span>
                    {p.error && (
                      <button type="button" aria-label={t("compose.dismissUpload", { name: p.name })} onClick={() => setPending((x) => x.filter((y) => y !== p))} className="grid size-7 place-items-center rounded-control hover:bg-hover">
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {/* The forwarded message as it will be sent, below what the user writes and the files; not editable (TASK-018d),
                but it can be removed as a whole (TASK-078). */}
            {forwardedHtml && (
              <section aria-labelledby={`${titleId}-fwd`} className="px-4 pt-1 pb-3">
                {/* Read-only, set apart like a quote: a caption with its remove button and a rule on the left. */}
                <div className="mb-1 flex items-center gap-2">
                  <p id={`${titleId}-fwd`} className="text-sm text-muted">{t("compose.forwardedPart")}</p>
                  <Tooltip label={t("compose.removeForwarded")}>
                    <button type="button" data-remove-forwarded="" aria-label={t("compose.removeForwarded")} onClick={removeForwarded} className="grid size-8 place-items-center rounded-control text-muted hover:bg-hover hover:text-danger focus-visible:outline-2 focus-visible:outline-ink">
                      <Icon name="trash" size={16} />
                    </button>
                  </Tooltip>
                </div>
                <div className="border-l-2 border-line pl-3">
                  <MailFrame html={forwardedHtml} title={t("compose.forwardedPart")} />
                </div>
              </section>
            )}
            </RichEditor>
          </div>
        </>
      )}
    </div>
  );
}

/** One window: waits for the sender identities (and the stored draft when one is reopened), then shows the form. */
export function Composer({ win, layout, mobileVisible, phone, onLayout }: { win: ComposeWindow; layout: Layout; mobileVisible: boolean; phone: boolean; onLayout: (l: Layout) => void }) {
  const { t } = useT();
  const api = useApi();
  const close = useCompose((s) => s.close);
  const identities = useQuery({ queryKey: ["identities"], queryFn: () => api.identities(), staleTime: 5 * 60_000 });
  // Opened from a draft: read it once (a window that created its draft keeps its own state, it is not refetched).
  const [openedFrom] = useState(win.draftId);
  const draft = useQuery({ queryKey: ["draft", openedFrom], queryFn: () => api.draft(openedFrom!), enabled: !!openedFrom, staleTime: Infinity, gcTime: 0 });
  const failed = identities.isError || draft.isError;
  if (identities.data && (!openedFrom || draft.data))
    return <Form win={win} draft={draft.data ?? null} identities={identities.data} layout={layout} mobileVisible={mobileVisible} phone={phone} onLayout={onLayout} />;
  return (
    <div
      role="dialog"
      data-composer
      aria-label={t("compose.new")}
      className={
        `${mobileVisible ? "fixed inset-0 z-40 flex" : "hidden"} flex-col gap-3 bg-surface p-5 md:relative md:inset-auto md:flex md:w-[min(560px,calc(100vw-2rem))] md:rounded-t-[8px] md:border md:border-line md:shadow-lg`
      }
    >
      {failed ? (
        <div role="alert">
          <p className="text-danger">{t("compose.loadError")}</p>
          <div className="mt-2 flex gap-4">
            <button type="button" onClick={() => void (identities.isError ? identities.refetch() : draft.refetch())} className="font-semibold underline underline-offset-4">
              {t("shell.retry")}
            </button>
            <button type="button" onClick={() => close(win.key)} className="font-semibold underline underline-offset-4">
              {t("compose.close")}
            </button>
          </div>
        </div>
      ) : (
        <p className="text-muted">{t("compose.loading")}</p>
      )}
    </div>
  );
}

const PHONE = "(max-width: 767px)";

/** True below 768 px, where the newest composer takes the screen (and the page behind becomes inert). */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(PHONE);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

/** Whether the page behind the composer must be inert: a full-screen window on a phone or the expanded window. */
export function useComposerCoversPage(): boolean {
  const phone = usePhone();
  const { windows, expanded } = useCompose();
  return windows.some((w) => w.key === expanded) || (phone && windows.some((w) => !w.minimized));
}

/** Opens a composer; says so when every open window still has unsaved changes and none can give way. */
export function useOpenCompose() {
  const { t } = useT();
  const open = useCompose((s) => s.open);
  const toast = useToast((s) => s.show);
  return (w: { draftId?: string; init?: ComposeInit; fresh?: boolean }) => {
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (!open({ ...w, opener })) toast({ message: t("compose.tooManyWindows"), error: true });
  };
}

/** Bottom-right dock (≥ 768 px), newest on the right; below 768 px the newest window takes the screen. */
export function ComposeDock() {
  const { windows, expanded, setExpanded, setMinimized } = useCompose();
  const { t } = useT();
  const phone = usePhone();
  if (!windows.length) return null;
  // A phone shows the newest window that is not minimized; a minimized one (the app opened a thread from a
  // notification) waits behind a button that brings it back.
  const shown = [...windows].reverse().find((w) => !w.minimized);
  const parked = phone && !shown ? windows[windows.length - 1] : undefined;
  const expandedOpen = windows.some((w) => w.key === expanded);
  return (
    <>
      {expandedOpen && <div aria-hidden className="fixed inset-0 z-30 hidden bg-[rgb(30_28_23/0.35)] md:block dark:bg-black/55" />}
      <div className="md:fixed md:right-4 md:bottom-0 md:z-30 md:flex md:max-w-[calc(100vw-2rem)] md:flex-row-reverse md:items-end md:gap-3">
        {[...windows].reverse().map((w) => (
          <Composer
            key={w.key}
            win={w}
            layout={w.key === expanded ? "expanded" : "docked"}
            mobileVisible={phone ? w === shown : w === windows[windows.length - 1]}
            phone={phone}
            onLayout={(l) => setExpanded(l === "expanded" ? w.key : null)}
          />
        ))}
      </div>
      {parked && (
        <button type="button" onClick={() => setMinimized(parked.key, false)} className="fixed bottom-5 left-4 z-10 flex items-center gap-2 rounded-control border border-line bg-surface px-4 py-3 font-semibold text-ink shadow-lg md:hidden">
          <Icon name="compose" size={18} />
          {t("compose.restoreDraft")}
        </button>
      )}
    </>
  );
}

/**
 * The arrow beside Pošlji (TASK-065): a disclosure with "Načrtuj pošiljanje", which opens the schedule dialog. Escape or
 * a click outside closes it; Escape returns focus to the arrow.
 */
function SendOptions({ disabled, onSchedule }: { disabled: boolean; onSchedule: () => void }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>("[data-schedule]")?.focus();
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  return (
    <div
      ref={box}
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <Tooltip label={t("compose.sendOptions")}>
        <button
          ref={button}
          type="button"
          aria-label={t("compose.sendOptions")}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-disabled={disabled}
          onClick={() => !disabled && setOpen((o) => !o)}
          className="grid h-11 w-10 place-items-center rounded-r-control border-l border-inverse/30 bg-ink text-inverse hover:opacity-90 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-inverse aria-disabled:opacity-60"
        >
          <Icon name="chevron" size={18} />
        </button>
      </Tooltip>
      {open && (
        <div id={panelId} className="absolute bottom-full left-0 z-20 mb-1 min-w-56 rounded-control border border-line bg-surface p-1 shadow-lg">
          <button
            type="button"
            data-schedule
            onClick={() => {
              setOpen(false);
              button.current?.focus();
              onSchedule();
            }}
            className="flex min-h-11 w-full items-center gap-2.5 rounded-control px-3 text-left font-semibold text-ink hover:bg-hover"
          >
            <Icon name="scheduled" size={18} />
            {t("schedule.title")}
          </button>
        </div>
      )}
    </div>
  );
}
