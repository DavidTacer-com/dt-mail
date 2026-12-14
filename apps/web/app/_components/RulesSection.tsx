"use client";
import { folderTree, useFolderDialog } from "../_lib/folders";
import { useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, type BlockedSender, type Rule } from "../_lib/api/types";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { draftOf, emptyDraft, inputOf, moved, useRulePrefill, withEnabled, type MoveChoice, type RuleDraft } from "../_lib/rules";
import { useMailboxes } from "../_lib/use-mailboxes";
import { useConfirm } from "./ConfirmDialog";
import { Icon } from "./Icon";
import { SettingsSection, useSettings } from "./SettingsDialog";

const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60 md:min-h-10";
const field = "min-h-11 w-full rounded-control border border-line bg-paper px-3 md:min-h-10";
const iconButton = "grid size-11 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink disabled:opacity-40 md:size-9";

/** The form's open state: a new rule (with an optional prefill) or one being edited. */
type Editing = { id: null; draft: RuleDraft } | { id: string; draft: RuleDraft } | null;

/**
 * Settings → Pravila (TASK-060, ADR-079): the user's rules for new Inbox mail in order (on/off, up/down, edit, delete),
 * the form for a new or changed rule, and the blocked senders with "Odblokiraj". A rule made from a message ("Ustvari
 * pravilo iz tega sporočila") opens here with the sender filled in.
 */
export function RulesSection() {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const ask = useConfirm((s) => s.ask);
  const { list: mailboxes, byId } = useMailboxes();
  const rules = useQuery({ queryKey: ["rules"], queryFn: () => api.rules() });
  const blocked = useQuery({ queryKey: ["blocked-senders"], queryFn: () => api.blockedSenders() });
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const open = useSettings((s) => s.open);

  // A prefill from a message is taken once, when the settings open.
  useEffect(() => {
    if (!open) return;
    const p = useRulePrefill.getState().take();
    if (p) setEditing({ id: null, draft: emptyDraft(p) });
  }, [open]);

  const setRules = (items: Rule[]) => queryClient.setQueryData<Rule[]>(["rules"], items);
  const fail = () => setError(t("settings.rules.saveError"));

  // Shown at once, put back if the api refuses.
  const toggle = (r: Rule, enabled: boolean) => {
    setError(null);
    const put = (v: boolean) => queryClient.setQueryData<Rule[]>(["rules"], (d) => d?.map((x) => (x.id === r.id ? { ...x, enabled: v } : x)));
    put(enabled);
    api.updateRule(r.id, withEnabled(r, enabled)).then(
      (u) => queryClient.setQueryData<Rule[]>(["rules"], (d) => d?.map((x) => (x.id === u.id ? u : x))),
      () => {
        put(!enabled);
        fail();
      },
    );
  };
  const move = (r: Rule, by: -1 | 1) => {
    setError(null);
    api.reorderRules(moved((rules.data ?? []).map((x) => x.id), r.id, by)).then(setRules, fail);
  };
  const remove = (r: Rule) =>
    ask({
      title: t("settings.rules.deleteTitle"),
      body: t("settings.rules.deleteBody"),
      confirmLabel: t("settings.rules.delete"),
      onConfirm: () => {
        setError(null);
        api.deleteRule(r.id).then(() => setRules((rules.data ?? []).filter((x) => x.id !== r.id)), fail);
      },
    });
  const unblock = (b: BlockedSender) => {
    setError(null);
    api.unblockSender(b.id).then(() => queryClient.setQueryData<BlockedSender[]>(["blocked-senders"], (d) => d?.filter((x) => x.id !== b.id)), fail);
  };

  const summary = (r: Rule) => {
    const c = r.conditions;
    const when = [c.from && t("settings.rules.when.from", { v: c.from }), c.to && t("settings.rules.when.to", { v: c.to }), c.subject && t("settings.rules.when.subject", { v: c.subject }), c.hasAttachment && t("settings.rules.when.attachment")].filter(Boolean).join(t("settings.rules.and"));
    const a = r.actions;
    const then = [a.moveTo && t(`settings.rules.move.${a.moveTo}`), a.markRead && t("settings.rules.do.markRead"), a.star && t("settings.rules.do.star")].filter(Boolean).join(", ");
    return { when, then };
  };

  return (
    <SettingsSection title={t("settings.rules")} anchor="rules">
      <p className="text-muted">{t("settings.rules.hint")}</p>
      {rules.isError && <p role="alert" className="text-danger">{t("settings.rules.loadError")}</p>}
      {rules.data && rules.data.length === 0 && !editing && <p data-testid="rules-empty" className="text-muted">{t("settings.rules.empty")}</p>}
      {rules.data && rules.data.length > 0 && (
        <ol className="flex flex-col divide-y divide-line">
          {rules.data.map((r, i) => {
            const s = summary(r);
            return (
              <li key={r.id} data-testid="rule" className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                <input type="checkbox" className="size-5 accent-ink" checked={r.enabled} aria-label={t("settings.rules.enabled")} onChange={(e) => toggle(r, e.target.checked)} />
                <div className={`min-w-0 flex-1 ${r.enabled ? "" : "text-muted"}`}>
                  <p className="break-words">
                    <span className="font-semibold">{s.when}</span> → {s.then}
                  </p>
                  <p className="text-sm text-muted">
                    {r.mailboxId ? (byId.get(r.mailboxId)?.address ?? "") : t("settings.rules.allMailboxes")}
                    {r.folderMissing && <span className="text-danger"> · {t("settings.rules.folderMissing")}</span>}
                  </p>
                </div>
                <div className="flex items-center max-md:basis-full max-md:pl-6">
                  <button type="button" className={iconButton} disabled={i === 0} aria-label={t("settings.rules.up")} onClick={() => move(r, -1)}>
                    <Icon name="chevronUp" size={18} />
                  </button>
                  <button type="button" className={iconButton} disabled={i === rules.data.length - 1} aria-label={t("settings.rules.down")} onClick={() => move(r, 1)}>
                    <Icon name="chevronDown" size={18} />
                  </button>
                  <button type="button" className={`${button} px-3 hover:bg-hover`} onClick={() => setEditing({ id: r.id, draft: draftOf(r) })}>
                    {t("settings.rules.edit")}
                  </button>
                  <button type="button" className={`${button} px-3 text-danger hover:bg-hover`} onClick={() => remove(r)}>
                    {t("settings.rules.delete")}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {editing ? (
        <RuleForm
          key={editing.id ?? "new"}
          editing={editing}
          mailboxes={mailboxes.map((m) => ({ id: m.id, address: m.address }))}
          onCancel={() => setEditing(null)}
          onSaved={(rule, queued) => {
            setEditing(null);
            setRules(editing.id ? (rules.data ?? []).map((x) => (x.id === rule.id ? rule : x)) : [...(rules.data ?? []), rule]);
            setNotice(queued ? t("settings.rules.queued") : null);
          }}
        />
      ) : (
        <button type="button" data-testid="rule-new" className={`${button} flex items-center gap-2 self-start border border-line px-4 hover:bg-hover`} onClick={() => { setNotice(null); setEditing({ id: null, draft: emptyDraft() }); }}>
          <Icon name="plus" size={18} />
          {t("settings.rules.new")}
        </button>
      )}
      {notice && <p role="status" className="text-sm text-muted">{notice}</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}

      <h4 className="mt-2 font-semibold">{t("settings.blocked")}</h4>
      <p className="text-sm text-muted">{t("settings.blocked.hint")}</p>
      {blocked.data && blocked.data.length === 0 && <p data-testid="blocked-empty" className="text-muted">{t("settings.blocked.empty")}</p>}
      {blocked.data && blocked.data.length > 0 && (
        <ul className="flex flex-col divide-y divide-line">
          {blocked.data.map((b) => (
            <li key={b.id} data-testid="blocked-sender" className="flex items-center gap-2 py-1.5">
              <span className="min-w-0 flex-1 truncate">{b.kind === "domain" ? t("settings.blocked.domain", { v: b.value }) : b.value}</span>
              <button type="button" className={`${button} px-3 hover:bg-hover`} onClick={() => unblock(b)}>
                {t("blocked.unblock")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

/** The "Ustvari novo mapo" entry of the folder select. */
const NEW_FOLDER = "__new__";

/** A new rule or changes to one: conditions (all must match), actions, mailbox, and on create "also apply to existing". */
function RuleForm({ editing, mailboxes, onCancel, onSaved }: { editing: NonNullable<Editing>; mailboxes: { id: string; address: string }[]; onCancel: () => void; onSaved: (rule: Rule, queued: number) => void }) {
  const { t } = useT();
  const api = useApi();
  const id = useId();
  const [d, setD] = useState<RuleDraft>(editing.draft);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const folders = useQuery({ queryKey: ["folders", d.mailboxId], queryFn: () => api.folders(d.mailboxId!), enabled: d.move === "folder" && !!d.mailboxId });
  // User folders as a tree by name (TASK-067), then any other folder a rule may move into (by path).
  const own = folderTree(folders.data ?? []);
  const others = (folders.data ?? []).filter((f) => !f.manageable && (f.specialUse === null || !["inbox", "drafts", "sent"].includes(f.specialUse)));
  const showFolder = useFolderDialog((s) => s.show);
  const set = (patch: Partial<RuleDraft>) => setD((x) => ({ ...x, ...patch }));

  const save = () => {
    const r = inputOf(d);
    if ("problem" in r) return setProblem(t(`settings.rules.problem.${r.problem}`));
    setProblem(null);
    setBusy(true);
    const call = editing.id ? api.updateRule(editing.id, r.input).then((rule) => ({ rule, queued: 0 })) : api.createRule(r.input, d.applyToExisting).then((rule) => ({ rule: rule as Rule, queued: rule.queued }));
    call.then(
      ({ rule, queued }) => onSaved(rule, queued),
      (error) => {
        setBusy(false);
        const issue = error instanceof ApiError ? error.details[0]?.issue : undefined;
        setProblem(issue === "too_many" ? t("settings.rules.problem.tooMany") : t("settings.rules.saveError"));
      },
    );
  };

  const text = (key: "from" | "to" | "subject") => (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-semibold">{t(`settings.rules.field.${key}`)}</span>
      <input type="text" data-testid={`rule-${key}`} maxLength={200} value={d[key]} onChange={(e) => set({ [key]: e.target.value })} className={field} />
    </label>
  );
  const check = (key: "hasAttachment" | "markRead" | "star" | "applyToExisting" | "enabled", label: string) => (
    <label className="flex min-h-11 items-center gap-3">
      <input type="checkbox" data-testid={`rule-${key}`} className="size-5 accent-ink" checked={d[key]} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <form
      data-testid="rule-form"
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-control border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h4 id={`${id}-title`} className="font-semibold">{t(editing.id ? "settings.rules.editTitle" : "settings.rules.newTitle")}</h4>
      <label className="flex flex-col gap-1">
        <span className="text-sm font-semibold">{t("settings.rules.field.mailbox")}</span>
        <select data-testid="rule-mailbox" value={d.mailboxId ?? ""} onChange={(e) => set({ mailboxId: e.target.value || null, folderId: null })} className={field}>
          <option value="">{t("settings.rules.allMailboxes")}</option>
          {mailboxes.map((m) => (
            <option key={m.id} value={m.id}>
              {m.address}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm text-muted">{t("settings.rules.conditions")}</legend>
        {text("from")}
        {text("to")}
        {text("subject")}
        {check("hasAttachment", t("settings.rules.field.hasAttachment"))}
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm text-muted">{t("settings.rules.actions")}</legend>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-semibold">{t("settings.rules.field.move")}</span>
          <select data-testid="rule-move" value={d.move} onChange={(e) => set({ move: e.target.value as MoveChoice })} className={field}>
            {(["none", "archive", "spam", "trash", "folder"] as const).map((m) => (
              <option key={m} value={m}>
                {t(`settings.rules.move.${m}`)}
              </option>
            ))}
          </select>
        </label>
        {d.move === "folder" &&
          (d.mailboxId ? (
            <label className="flex flex-col gap-1">
              <span className="text-sm font-semibold">{t("settings.rules.field.folder")}</span>
              <select
                data-testid="rule-folder"
                value={d.folderId ?? ""}
                onChange={(e) => {
                  if (e.target.value !== NEW_FOLDER) return set({ folderId: e.target.value || null });
                  // "Ustvari novo mapo": the folder dialog, then the new folder is the rule's (TASK-067).
                  showFolder({ kind: "create", mailboxId: d.mailboxId!, onCreated: (f) => set({ folderId: f.id }) });
                }}
                className={field}
              >
                <option value="" />
                {own.map((r) => (
                  <option key={r.folder.id} value={r.folder.id}>
                    {`${"\u00a0\u00a0".repeat(r.depth)}${r.folder.name}`}
                  </option>
                ))}
                {others.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name === f.path ? f.name : f.path}
                  </option>
                ))}
                <option value={NEW_FOLDER}>{t("settings.rules.createFolder")}</option>
              </select>
            </label>
          ) : (
            <p className="text-sm text-muted">{t("settings.rules.problem.mailbox")}</p>
          ))}
        {check("markRead", t("settings.rules.do.markRead"))}
        {check("star", t("settings.rules.do.star"))}
      </fieldset>
      {check("enabled", t("settings.rules.enabled"))}
      {!editing.id && check("applyToExisting", t("settings.rules.applyToExisting"))}
      {problem && <p role="alert" className="text-danger">{problem}</p>}
      <div className="flex gap-2">
        <button type="submit" data-testid="rule-save" disabled={busy} className={`${button} bg-ink px-4 text-inverse hover:opacity-90`}>
          {t("settings.rules.save")}
        </button>
        <button type="button" onClick={onCancel} className={`${button} border border-line px-4 hover:bg-hover`}>
          {t("settings.rules.cancel")}
        </button>
      </div>
    </form>
  );
}
