"use client";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, type View } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { assistErrorKey, fixInSettings } from "../_lib/ai-assist";
import { applyEvent, conversation, emptyAnswer, stepKey, useAssistant, type AssistantEntry, type PreparedDraft, type Proposal } from "../_lib/assistant";
import { useT } from "../_lib/i18n";
import { listHref } from "../_lib/search";
import { useToast } from "../_lib/toast";
import { useAiReady } from "../_lib/use-ai";
import { Icon, type IconName } from "./Icon";
import { useOpenCompose, usePhone } from "./Composer";
import { useSettings } from "./SettingsDialog";
import { Tooltip } from "./Tooltip";

// The assistant panel (TASK-029, ADR-062): a side panel on desktop, a full-screen sheet on phones, opened from the header
// only when AI is ready. Answers stream in with the tool steps as status lines; the threads used are linked; a prepared
// draft opens in the docked composer; a proposed action runs only after "Potrdi", through the normal action API with
// undo. The conversation lives in this tab's memory only (`useAssistant`).

const PANEL_ID = "assistant-panel";
/** The running turn, kept outside React so it survives closing the panel; a new question or "Ustavi" aborts it. */
let running: AbortController | null = null;

export function AssistantButton({ className = "" }: { className?: string }) {
  const { t } = useT();
  const { ready } = useAiReady();
  const { open, setOpen } = useAssistant();
  if (!ready) return null;
  return (
    <Tooltip label={t("assistant.open")}>
      <button
        type="button"
        aria-label={t("assistant.open")}
        aria-expanded={open}
        aria-controls={open ? PANEL_ID : undefined}
        onClick={() => setOpen(!open)}
        className={`grid size-11 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink aria-expanded:bg-ink aria-expanded:text-inverse ${className}`}
      >
        <Icon name="sparkle" size={20} />
      </button>
    </Tooltip>
  );
}

function useAsk(scope: { mailboxId: string | undefined; domain: string | undefined }) {
  const api = useApi();
  const queryClient = useQueryClient();
  return (question: string) => {
    const { entries, push, update } = useAssistant.getState();
    running?.abort();
    const ac = new AbortController();
    running = ac;
    const user = { id: crypto.randomUUID(), role: "user" as const, text: question };
    const answer = emptyAnswer(crypto.randomUUID());
    push(user);
    push(answer);
    const messages = conversation([...entries, user]);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const request = { messages, ...(scope.mailboxId ? { mailboxId: scope.mailboxId } : scope.domain ? { domain: scope.domain } : {}), ...(tz ? { tz } : {}) };
    api
      .assistant(
        request,
        (text) => !ac.signal.aborted && update(answer.id, (a) => ({ ...a, text: a.text + text })),
        (e) => !ac.signal.aborted && update(answer.id, (a) => applyEvent(a, e)),
        ac.signal,
      )
      .then(
        (end) => update(answer.id, (a) => ({ ...a, status: "done", limit: end.limit })),
        (error: unknown) => update(answer.id, (a) => (ac.signal.aborted ? { ...a, status: "stopped" } : { ...a, status: "error", error })),
      )
      .finally(() => {
        if (running === ac) running = null;
        // Usage and quota changed; a prepared draft shows in Osnutki.
        for (const key of [["ai", "settings"], ["views"], ["threads"]]) void queryClient.invalidateQueries({ queryKey: key });
      });
  };
}

/** One pattern for everything the assistant hands over (as the composer assist's preview, TASK-028): tinted, labelled. */
function Card({ icon, label, testId, status, tone, children }: { icon: IconName; label: string; testId: string; status?: boolean; tone?: "danger"; children: React.ReactNode }) {
  return (
    <div data-testid={testId} className="rounded-control border border-line bg-notice text-sm">
      <p role={status ? "status" : undefined} className={`flex items-center gap-2 px-3 pt-2.5 font-semibold ${tone === "danger" ? "text-danger" : "text-muted"}`}>
        <Icon name={icon} size={16} />
        {label}
      </p>
      <div className="flex flex-col gap-1.5 px-3 pt-1.5 pb-3">{children}</div>
    </div>
  );
}

function DraftCard({ draft, onOpen }: { draft: PreparedDraft; onOpen: () => void }) {
  const { t } = useT();
  const openCompose = useOpenCompose();
  const fresh = new Set(draft.newRecipients);
  return (
    <Card icon="compose" label={t("assistant.draft.label")} testId="assistant-draft">
      <p className="font-semibold">{draft.subject || t("assistant.draft.noSubject")}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted">{t("compose.to")}:</span>
        {draft.to.map((a) => (
          <span key={a} className="flex items-center gap-1.5 break-all font-semibold">
            {a}
            {fresh.has(a) && (
              <span className="flex shrink-0 items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-xs font-semibold text-danger">
                <Icon name="alert" size={12} />
                {t("assistant.draft.newTag")}
              </span>
            )}
          </span>
        ))}
      </p>
      {fresh.size > 0 && (
        <p role="note" className="flex items-start gap-2 text-danger">
          <Icon name="alert" size={16} />
          <span>{t("assistant.draft.new")}</span>
        </p>
      )}
      {draft.excerpt && <p className="line-clamp-3 border-l-2 border-line pl-2.5 font-read text-[15px] leading-[1.5] whitespace-pre-line">{draft.excerpt.replace(/\n\s*\n/g, "\n")}</p>}
      <div className="mt-1.5">
        <button
          type="button"
          onClick={() => {
            openCompose({ draftId: draft.draftId });
            onOpen();
          }}
          className="min-h-11 rounded-control border border-ink/35 bg-surface px-3.5 font-semibold hover:bg-hover"
        >
          {t("assistant.draft.open")}
        </button>
      </div>
    </Card>
  );
}

function ProposalCard({ answerId, proposal, href, onNavigate }: { answerId: string; proposal: Proposal; href: (threadId: string) => string; onNavigate: () => void }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const setProposal = useAssistant((s) => s.setProposal);
  const refetch = () => {
    for (const key of ["views", "folders", "threads", "thread"]) void queryClient.invalidateQueries({ queryKey: [key] });
  };
  const label = proposal.action === "move" ? t("assistant.proposal.move", { folder: proposal.folderName ?? "" }) : t(`action.${proposal.action}`);
  const open = proposal.state === "pending" || proposal.state === "running";
  const card = useRef<HTMLDivElement>(null);
  // The outcome stays in sight after Potrdi / Prekliči (a toast may cover the bottom of a phone sheet).
  useEffect(() => {
    if (!open) card.current?.scrollIntoView({ block: "center" });
  }, [open]);
  const confirm = async () => {
    setProposal(answerId, proposal.id, "running");
    try {
      const result = proposal.action === "move" ? await api.moveThreads(proposal.threadIds, proposal.folderId ?? "") : await api.threadAction(proposal.threadIds, proposal.action);
      setProposal(answerId, proposal.id, "done");
      const token = result.undo?.token;
      const undo = async () => {
        try {
          await api.restoreThreads(token!);
          toast({ message: t("toast.undone") });
        } catch (error) {
          toast({ message: t(error instanceof ApiError && error.status === 404 ? "toast.undoExpired" : "toast.failed"), error: true });
        } finally {
          refetch();
        }
      };
      toast({ message: t(proposal.action === "move" ? "assistant.done.move" : `done.${proposal.action}`), ...(token ? { undo: () => void undo() } : {}) });
    } catch {
      setProposal(answerId, proposal.id, "failed");
      toast({ message: t("toast.failed"), error: true });
    } finally {
      refetch();
    }
  };
  return (
    <Card
      icon={open ? "sparkle" : proposal.state === "done" ? "check" : proposal.state === "failed" ? "alert" : "close"}
      label={t(open ? "assistant.proposal.label" : proposal.state === "done" ? "assistant.proposal.labelDoneState" : proposal.state === "failed" ? "assistant.proposal.labelFailed" : "assistant.proposal.labelCancelled")}
      testId="assistant-proposal"
      status={!open}
      {...(proposal.state === "failed" ? { tone: "danger" as const } : {})}
    >
      <span ref={card} aria-hidden className="-mt-1.5 block" />
      <p className="font-semibold">{label}</p>
      <ul className="flex flex-col gap-1">
        {(proposal.threads ?? proposal.threadIds.map((threadId) => ({ threadId, subject: null, from: null }))).map((th) => (
          <li key={th.threadId} className="min-w-0">
            <Link href={href(th.threadId)} onClick={onNavigate} className="underline underline-offset-4">
              {th.subject?.trim() || t("assistant.noSubject")}
            </Link>
            {th.from && <span className="text-muted"> · {th.from}</span>}
          </li>
        ))}
      </ul>
      {open && (
        <>
          <p className="text-muted">{t("assistant.proposal.safe")}</p>
          <div className="mt-1.5 flex gap-2">
            <button type="button" disabled={proposal.state === "running"} onClick={() => void confirm()} className="min-h-11 rounded-control bg-ink px-4 font-semibold text-inverse disabled:opacity-60">
              {t("assistant.proposal.confirm")}
            </button>
            <button type="button" disabled={proposal.state === "running"} onClick={() => setProposal(answerId, proposal.id, "cancelled")} className="min-h-11 rounded-control border border-ink/35 bg-surface px-4 font-semibold hover:bg-hover">
              {t("assistant.proposal.cancel")}
            </button>
          </div>
        </>
      )}
    </Card>
  );
}

function Steps({ a }: { a: AssistantEntry }) {
  const { t } = useT();
  const streaming = a.status === "streaming";
  const list = (
    <ul className="flex flex-col gap-1.5 pt-1.5">
      {a.steps.map((s, i) => (
        <li key={i} data-step={s.name} className={`flex items-center gap-2 ${s.ok && (s.done || streaming) ? "" : "text-danger"}`}>
          {s.done || !streaming ? (
            <Icon name={s.done && s.ok ? "check" : "alert"} size={14} />
          ) : (
            <span aria-hidden className="grid size-3.5 place-items-center">
              <span className="size-2 animate-pulse rounded-full bg-ink" />
            </span>
          )}
          {t(stepKey(s.name, s.done || !streaming))}
        </li>
      ))}
    </ul>
  );
  if (streaming) return <div className="text-sm text-muted">{list}</div>;
  // A failed turn keeps its steps open, with the failed one marked.
  if (a.status === "error") return <div className="text-sm text-muted">{list}</div>;
  // A finished turn folds its steps into one line, so the answer sits under the question.
  return (
    <details className="text-sm text-muted">
      <summary className="-my-1 flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded-control hover:text-ink [&::-webkit-details-marker]:hidden">
        <Icon name="check" size={14} />
        {t("assistant.steps", { n: String(a.steps.length) })}
        <Icon name="chevron" size={14} />
      </summary>
      {list}
    </details>
  );
}

function Answer({ a, href, onNavigate, onRetry }: { a: AssistantEntry; href: (threadId: string) => string; onNavigate: () => void; onRetry: () => void }) {
  const { t, locale } = useT();
  const streaming = a.status === "streaming";
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short" }) : null);
  return (
    <li data-testid="assistant-answer" className="flex flex-col gap-3" aria-busy={streaming}>
      {a.steps.length > 0 && <Steps a={a} />}
      {!a.text && streaming && a.steps.length === 0 && <p className="text-muted">{t("assistant.working")}</p>}
      {a.text && <div className="leading-relaxed whitespace-pre-wrap">{a.text.trim()}</div>}
      {a.sources.length > 0 && (
        <nav aria-label={t("assistant.sources")} className="text-sm">
          <p className="font-semibold text-muted">{t("assistant.sources")}</p>
          <ul className="mt-1 flex flex-col gap-1.5">
            {a.sources.map((s) => (
              <li key={s.threadId} className="min-w-0">
                <Link href={href(s.threadId)} onClick={onNavigate} className="font-semibold underline underline-offset-4">
                  {s.subject?.trim() || t("assistant.noSubject")}
                </Link>
                {(s.from || s.date) && <span className="text-muted"> · {[s.from, day(s.date)].filter(Boolean).join(" · ")}</span>}
              </li>
            ))}
          </ul>
        </nav>
      )}
      {a.drafts.map((d) => (
        <DraftCard key={d.draftId} draft={d} onOpen={onNavigate} />
      ))}
      {a.proposals.map((p) => (
        <ProposalCard key={p.id} answerId={a.id} proposal={p} href={href} onNavigate={onNavigate} />
      ))}
      {a.limit && <p className="text-sm text-muted">{t("assistant.limit")}</p>}
      {a.status === "stopped" && <p className="text-sm text-muted">{t("assistant.stopped")}</p>}
      {a.status === "error" && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <p className="flex items-center gap-1.5 text-danger">
            <Icon name="alert" size={16} />
            {t(assistErrorKey(a.error))}
          </p>
          {fixInSettings(a.error) ? (
            <button type="button" onClick={() => useSettings.getState().show("ai")} className="min-h-11 rounded-control border border-ink/35 bg-surface px-3.5 font-semibold hover:bg-hover">
              {t("assist.err.settings")}
            </button>
          ) : (
            <button type="button" onClick={onRetry} className="min-h-11 rounded-control border border-ink/35 bg-surface px-3.5 font-semibold hover:bg-hover">
              {t("assist.again")}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function AssistantPanel({ view, mailboxId, domain }: { view: View; mailboxId: string | undefined; domain: string | undefined }) {
  const { t } = useT();
  const titleId = useId();
  const phone = usePhone();
  const { open, setOpen, entries, clear } = useAssistant();
  const { ready } = useAiReady();
  const ask = useAsk({ mailboxId, domain });
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const busy = entries.some((e) => e.role === "assistant" && e.status === "streaming");
  const last = entries.at(-1);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [entries]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);
  // On a phone the sheet covers the whole screen: the toast (undo of a confirmed action) sits just above its input
  // form instead of over it (TASK-043). Same variable the full-screen composer uses (TASK-038).
  const form = useRef<HTMLFormElement>(null);
  const shown = open && ready;
  useEffect(() => {
    const el = form.current;
    if (!shown || !phone || !el) return;
    const publish = () => document.documentElement.style.setProperty("--dt-toast-bottom", `${Math.ceil(el.getBoundingClientRect().height) + 12}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty("--dt-toast-bottom");
    };
  }, [shown, phone]);
  if (!open || !ready) return null;

  const submit = (q = text) => {
    if (!q.trim() || busy) return;
    ask(q.trim());
    setText("");
  };
  // On a phone the sheet covers the app: it gives way when the user goes to a thread or a draft.
  const onNavigate = () => phone && setOpen(false);
  const href = (thread: string) => listHref({ view, mailboxId, domain, q: null, thread });
  const lastQuestion = [...entries].reverse().find((e) => e.role === "user")?.text;

  return (
    <aside
      id={PANEL_ID}
      role="dialog"
      aria-modal={phone || undefined}
      aria-labelledby={titleId}
      className="fixed inset-0 z-40 flex flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:inset-y-0 md:right-0 md:left-auto md:z-20 md:w-[400px] md:border-l md:border-line md:pt-0 md:pb-0 md:shadow-lg"
    >
      <header className="flex items-center gap-1 border-b border-line py-2 pr-2 pl-4">
        <Icon name="sparkle" size={18} />
        <h2 id={titleId} className="ml-1.5 min-w-0 flex-1 truncate font-semibold">
          {t("assistant.title")}
        </h2>
        {entries.length > 0 && (
          <button
            type="button"
            onClick={() => {
              running?.abort();
              clear();
            }}
            className="min-h-11 min-w-11 rounded-control px-2.5 text-sm font-semibold underline underline-offset-4 md:min-h-9"
          >
            {t("assistant.new")}
          </button>
        )}
        <Tooltip label={t("assistant.close")}>
          <button type="button" aria-label={t("assistant.close")} onClick={() => setOpen(false)} className="grid size-11 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink md:size-9">
            <Icon name="close" size={18} />
          </button>
        </Tooltip>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {entries.length === 0 ? (
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-muted">{t("assistant.intro")}</p>
            {(["assistant.example.1", "assistant.example.2"] as const).map((k) => (
              <button key={k} type="button" onClick={() => submit(t(k))} className="flex min-h-11 items-center gap-2.5 rounded-control bg-notice px-3 py-2 text-left font-semibold hover:bg-hover">
                <Icon name="sparkle" size={16} />
                {t(k)}
              </button>
            ))}
          </div>
        ) : (
          <ol aria-label={t("assistant.title")} className="flex flex-col gap-5">
            {entries.map((e) =>
              e.role === "user" ? (
                <li key={e.id} className="self-end rounded-control bg-hover px-3.5 py-2 whitespace-pre-wrap">
                  <span className="sr-only">{t("assistant.you")}: </span>
                  {e.text}
                </li>
              ) : (
                <Answer key={e.id} a={e} href={href} onNavigate={onNavigate} onRetry={() => lastQuestion && submit(lastQuestion)} />
              ),
            )}
          </ol>
        )}
        <div ref={end} />
        {/* Screen readers hear when an answer is complete, not every streamed word. */}
        <p className="sr-only" role="status">
          {last?.role === "assistant" && last.status === "done" ? last.text : ""}
        </p>
      </div>
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="border-t border-line p-3"
      >
        <div className="flex items-stretch gap-2">
          <label className="min-w-0 flex-1">
            <span className="sr-only">{t("assistant.input")}</span>
            <textarea
              ref={input}
              rows={2}
              maxLength={4000}
              value={text}
              placeholder={t("assistant.placeholder")}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              className="block max-h-40 w-full resize-none rounded-control border border-line bg-surface px-3 py-2 text-ink outline-none placeholder:text-muted focus:outline-2 focus:outline-ink"
            />
          </label>
          {busy ? (
            <button type="button" onClick={() => running?.abort()} className="min-h-11 shrink-0 rounded-control border border-line px-3.5 font-semibold hover:bg-hover">
              {t("assist.stop")}
            </button>
          ) : (
            <button type="submit" disabled={!text.trim()} className="min-h-11 shrink-0 rounded-control bg-ink px-3.5 font-semibold text-inverse disabled:bg-hover disabled:text-muted">
              {t("assistant.send")}
            </button>
          )}
        </div>
        <p className="mt-2 text-[13px] text-muted">{t("assist.note")}</p>
      </form>
    </aside>
  );
}
