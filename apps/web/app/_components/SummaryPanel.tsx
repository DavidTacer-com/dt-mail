"use client";
import { useEffect, useId, useRef, useState } from "react";
import { assistErrorKey, fixInSettings, summaryLines } from "../_lib/ai-assist";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { useAiStream } from "../_lib/use-ai";
import { Icon, type IconName } from "./Icon";
import { useSettings } from "./SettingsDialog";
import { Tooltip } from "./Tooltip";

function PanelButton({ icon, label, onClick, expanded }: { icon: IconName; label: string; onClick: () => void; expanded?: boolean }) {
  return (
    <Tooltip label={label}>
      <button type="button" aria-label={label} aria-expanded={expanded} onClick={onClick} className="grid size-11 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink md:size-9">
        <Icon name={icon} size={18} />
      </button>
    </Tooltip>
  );
}

/**
 * The AI summary of a thread (TASK-028): asked for with "Povzetek" in the thread toolbar, streamed into this panel above
 * the messages. Collapsible, with copy and regenerate. `nonce` changes when the user asks again from the toolbar.
 */
export function SummaryPanel({ threadId, nonce, onClose }: { threadId: string; nonce: number; onClose: () => void }) {
  const { t, locale } = useT();
  const titleId = useId();
  const { run, start, stop } = useAiStream();
  const [open, setOpen] = useState(true);
  const toast = useToast((s) => s.show);
  const panel = useRef<HTMLElement>(null);

  const ask = () => {
    setOpen(true);
    void start({ feature: "summarize", body: { threadId, locale } });
  };
  // Asked from the toolbar (first time, or again): (re)start and bring the panel into view.
  const askRef = useRef(ask);
  askRef.current = ask;
  useEffect(() => {
    askRef.current();
    panel.current?.scrollIntoView({ block: "nearest" });
  }, [threadId, nonce]);

  const text = run.state === "idle" ? "" : run.text;
  const lines = summaryLines(text);
  const streaming = run.state === "streaming";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text.trim());
      toast({ message: t("assist.summary.copied") });
    } catch {
      toast({ message: t("assist.err.generic") });
    }
  };

  return (
    <section ref={panel} aria-labelledby={titleId} data-testid="ai-summary" className="mb-4 rounded-control border border-line bg-surface">
      <header className="flex items-center gap-1 py-1 pr-1 pl-3">
        <Icon name="sparkle" size={18} />
        <h3 id={titleId} className="ml-1.5 min-w-0 flex-1 truncate text-sm font-semibold">
          {t("assist.summary.title")}
        </h3>
        {streaming ? (
          <button type="button" onClick={stop} className="min-h-11 md:min-h-9 rounded-control px-2.5 text-sm font-semibold underline underline-offset-4">
            {t("assist.stop")}
          </button>
        ) : (
          <>
            {run.state === "done" && text.trim() && <PanelButton icon="copy" label={t("assist.summary.copy")} onClick={() => void copy()} />}
            <PanelButton icon="restore" label={t("assist.summary.regenerate")} onClick={ask} />
          </>
        )}
        <PanelButton icon="chevron" label={t(open ? "assist.summary.collapse" : "assist.summary.expand")} expanded={open} onClick={() => setOpen((o) => !o)} />
        <PanelButton icon="close" label={t("assist.summary.close")} onClick={onClose} />
      </header>
      {open && (
        <div className="border-t border-line px-4 py-3" aria-busy={streaming}>
          {lines.length === 0 && streaming && <p className="text-muted">{t("assist.working")}</p>}
          {lines.length > 0 && (
            <div className="flex flex-col gap-1.5 leading-relaxed">
              {groups(lines).map((g, i) =>
                g.kind === "list" ? (
                  <ul key={i} className="ml-5 list-disc space-y-1 marker:text-muted">
                    {g.items.map((item, j) => (
                      <li key={j}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p key={i} className={g.kind === "heading" ? "mt-2 font-semibold" : ""}>
                    {g.kind === "heading" ? g.text.replace(/:$/, "") : g.text}
                  </p>
                ),
              )}
            </div>
          )}
          {run.state === "done" && run.end.omittedBlocks > 0 && <p className="mt-3 text-sm text-muted">{t("assist.summary.omitted")}</p>}
          {run.state === "done" && text.trim() && <p className="mt-3 text-sm text-muted">{t("assist.summary.note")}</p>}
          {run.state === "error" && (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="text-danger">{t(assistErrorKey(run.error))}</p>
              {fixInSettings(run.error) ? (
                <button type="button" onClick={() => useSettings.getState().show("ai")} className="font-semibold underline underline-offset-4">
                  {t("assist.err.settings")}
                </button>
              ) : (
                <button type="button" onClick={ask} className="font-semibold underline underline-offset-4">
                  {t("assist.again")}
                </button>
              )}
            </div>
          )}
          {/* Screen readers hear the end once, not every streamed word. */}
          <p className="sr-only" role="status">
            {run.state === "done" ? t("assist.summary.title") : ""}
          </p>
        </div>
      )}
    </section>
  );
}

type Group = { kind: "list"; items: string[] } | { kind: "heading" | "text"; text: string };

/** Consecutive bullets form one list. */
function groups(lines: ReturnType<typeof summaryLines>): Group[] {
  const out: Group[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (l.kind === "bullet") {
      if (last?.kind === "list") last.items.push(l.text);
      else out.push({ kind: "list", items: [l.text] });
    } else out.push({ kind: l.kind, text: l.text });
  }
  return out;
}
