"use client";
import { useId, useState, type ReactNode } from "react";
import { addRecipients, parseRecipients, type Recipient } from "../_lib/compose";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";

/**
 * To / Cc / Bcc: typed entries become chips on comma, semicolon, Enter, Tab or leaving the field; a pasted list is
 * split. Invalid entries stay as marked chips (never sent), so nothing typed is lost silently.
 */
export function RecipientField({
  label,
  value,
  onChange,
  autoFocus,
  after,
}: {
  label: string;
  value: Recipient[];
  onChange: (next: Recipient[]) => void;
  autoFocus?: boolean;
  after?: ReactNode;
}) {
  const { t } = useT();
  const id = useId();
  const [text, setText] = useState("");
  const invalid = value.filter((r) => !r.valid);
  const commit = (raw: string) => {
    const parsed = parseRecipients(raw);
    if (parsed.length) onChange(addRecipients(value, parsed));
    setText("");
  };
  return (
    // Label column | chips and input (wrapping, with the error under them) | Kp/Skp: the toggle never takes a row.
    <div className="flex items-start gap-1.5 border-b border-line px-4">
      <label htmlFor={id} className="mr-1 w-[3.75rem] shrink-0 py-2.5 text-muted">
        {label}
      </label>
      <div className="min-w-0 flex-1">
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 py-1.5">
        <ul aria-label={label} className="contents">
          {value.map((r) => (
            <li
              key={r.address}
              title={r.valid ? r.address : t("compose.invalidAddress", { address: r.address })}
              className={`flex max-w-full items-center gap-1 rounded-control py-0.5 pr-0.5 pl-2 text-[15px] ${r.valid ? "bg-chip text-chip-ink" : "border border-danger text-danger"}`}
            >
              <span className="truncate">{r.name ?? r.address}</span>
              {!r.valid && <span className="sr-only">{t("compose.invalidShort")}</span>}
              <button
                type="button"
                aria-label={t("compose.removeRecipient", { address: r.address })}
                onClick={() => onChange(value.filter((x) => x !== r))}
                className="grid size-7 place-items-center rounded-control hover:bg-hover"
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
        <input
          id={id}
          type="text"
          inputMode="email"
          autoComplete="off"
          autoFocus={autoFocus}
          value={text}
          aria-invalid={invalid.length > 0}
          aria-describedby={invalid.length ? `${id}-err` : undefined}
          onChange={(e) => {
            const v = e.target.value;
            if (/[,;\n]$/.test(v) && (v.match(/"/g)?.length ?? 0) % 2 === 0) commit(v);
            else setText(v);
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (/[,;\n]/.test(pasted)) {
              e.preventDefault();
              commit(text + pasted);
            }
          }}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && text.trim()) {
              if (e.key === "Enter") e.preventDefault();
              commit(text);
            } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
          }}
          onBlur={() => text.trim() && commit(text)}
          className="w-16 min-w-0 flex-1 bg-transparent py-1 outline-none"
        />
      </div>
      {invalid.length > 0 && (
        <p id={`${id}-err`} className="pb-2.5 text-[14px] leading-snug text-danger">
          {t("compose.invalidList", { addresses: invalid.map((r) => r.address).join(", ") })}
        </p>
      )}
      </div>
      {after && <div className="shrink-0 py-2.5">{after}</div>}
    </div>
  );
}
