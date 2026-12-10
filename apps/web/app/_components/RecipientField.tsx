"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ContactSuggestion } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { addRecipients, parseRecipient, parseRecipients, type Recipient } from "../_lib/compose";
import { useT } from "../_lib/i18n";
import { moveActive, suggestionRecipient, suggestLimit, suggestQuery, SUGGEST_DEBOUNCE_MS, visibleSuggestions } from "../_lib/suggest";
import { recipientText } from "../_lib/clipboard";
import { Icon } from "./Icon";
import { PersonPopover } from "./PersonPopover";

/**
 * To / Cc / Bcc: typed entries become chips on comma, semicolon, Enter, Tab or leaving the field; a pasted list is
 * split. Invalid entries stay as marked chips (never sent), so nothing typed is lost silently.
 *
 * Suggestions (TASK-039): from the first character, after a 120 ms pause, the people the user sent to or got mail from
 * (`GET /contacts/suggest`) appear in a combobox under the field. ↑/↓ move (nothing is highlighted until then), Enter
 * or Tab adds the highlighted one, Tab with none highlighted and a half-typed entry adds the first, Escape closes the
 * list (and not the composer), a click adds. `taken` = the recipients of all three fields, hidden from the list.
 */
export function RecipientField({
  label,
  value,
  onChange,
  autoFocus,
  after,
  taken,
}: {
  label: string;
  value: Recipient[];
  onChange: (next: Recipient[]) => void;
  autoFocus?: boolean;
  after?: ReactNode;
  taken?: Recipient[];
}) {
  const { t, tn } = useT();
  const api = useApi();
  const id = useId();
  const listId = `${id}-suggestions`;
  const [text, setText] = useState("");
  const [items, setItems] = useState<ContactSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  /** The chip a Backspace / arrow key selected (by address): Cmd/Ctrl+C copies it, Backspace or Delete removes it (TASK-057). */
  const [selected, setSelected] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const used = taken ?? value;
  const usedCount = useRef(used.length);
  usedCount.current = used.length;
  const invalid = value.filter((r) => !r.valid);
  const visible = visibleSuggestions(items, used);
  const showList = open && visible.length > 0;

  // The lookup follows the text after a short pause; an answer for text that has changed since is dropped.
  useEffect(() => {
    const q = suggestQuery(text);
    if (q === null) {
      setItems([]);
      setActive(-1);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api
        .suggestContacts(q, suggestLimit(usedCount.current))
        .then((found) => {
          if (!current) return;
          setItems(found);
          setActive(-1);
          setOpen(true);
        })
        // Suggestions are a convenience: when the lookup fails the field simply works as before.
        .catch(() => current && setItems([]));
    }, SUGGEST_DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text, api]);

  const close = () => {
    setOpen(false);
    setActive(-1);
  };
  const commit = (raw: string) => {
    const parsed = parseRecipients(raw);
    if (parsed.length) onChange(addRecipients(value, parsed));
    setText("");
    close();
  };
  const remove = (r: Recipient) => onChange(value.filter((x) => x !== r));
  /** "Uredi": the chip goes back into the field as text ("Name <address>"), ready to be changed and committed again. */
  const edit = (r: Recipient) => {
    remove(r);
    setText(recipientText(r));
    setSelected(null);
    requestAnimationFrame(() => input.current?.focus());
  };
  const pick = (s: ContactSuggestion) => {
    onChange(addRecipients(value, [suggestionRecipient(s)]));
    setText("");
    setItems([]);
    close();
  };
  return (
    // Label column | chips and input (wrapping, with the error under them) | Kp/Skp: the toggle never takes a row.
    <div className="relative flex items-start gap-1.5 border-b border-line px-4">
      <label htmlFor={id} className="mr-1 w-[3.75rem] shrink-0 py-2.5 text-muted">
        {label}
      </label>
      <div className="min-w-0 flex-1">
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 py-1.5">
        <ul aria-label={label} className="contents">
          {value.map((r) => (
            <li
              key={r.address}
              data-selected={selected === r.address || undefined}
              title={r.valid ? undefined : t("compose.invalidAddress", { address: r.address })}
              className={`flex max-w-full items-center gap-1 rounded-control py-0.5 pr-0.5 pl-2 text-[15px] ${r.valid ? "bg-chip text-chip-ink" : "border border-danger text-danger"} ${selected === r.address ? "ring-2 ring-ink" : ""}`}
            >
              <PersonPopover
                name={r.name}
                address={r.address}
                className="max-w-full truncate"
                actions={[
                  { key: "edit", label: t("person.edit"), icon: "compose", run: () => edit(r) },
                  { key: "remove", label: t("person.remove"), icon: "trash", run: () => remove(r) },
                ]}
              />
              {!r.valid && <span className="sr-only">{t("compose.invalidShort")}</span>}
              <button
                type="button"
                aria-label={t("compose.removeRecipient", { address: r.address })}
                onClick={() => remove(r)}
                className="grid size-7 place-items-center rounded-control hover:bg-hover"
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
        <input
          ref={input}
          id={id}
          type="text"
          role="combobox"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={showList && active >= 0 ? `${id}-option-${active}` : undefined}
          inputMode="email"
          autoComplete="off"
          autoFocus={autoFocus}
          value={text}
          aria-invalid={invalid.length > 0}
          aria-describedby={invalid.length ? `${id}-err` : undefined}
          onCopy={(e) => {
            const chip = selected && value.find((r) => r.address === selected);
            if (!chip) return;
            e.clipboardData.setData("text/plain", recipientText(chip));
            e.preventDefault();
          }}
          onChange={(e) => {
            setSelected(null);
            const v = e.target.value;
            if (/[,;\n]$/.test(v) && (v.match(/"/g)?.length ?? 0) % 2 === 0) commit(v);
            else {
              setText(v);
              setOpen(true);
              setActive(-1);
            }
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (/[,;\n]/.test(pasted)) {
              e.preventDefault();
              commit(text + pasted);
            }
          }}
          onKeyDown={(e) => {
            // A selected chip: Backspace/Delete remove it, ←/→ move the selection, Escape or any other key drops it.
            if (selected && !text) {
              const at = value.findIndex((r) => r.address === selected);
              if (e.key === "Backspace" || e.key === "Delete") {
                e.preventDefault();
                const next = value[at + (e.key === "Backspace" ? -1 : 1)];
                onChange(value.filter((_, i) => i !== at));
                setSelected(next?.address ?? null);
                return;
              }
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                setSelected(value[at + (e.key === "ArrowLeft" ? -1 : 1)]?.address ?? (e.key === "ArrowLeft" ? selected : null));
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setSelected(null);
                return;
              }
              if (!e.metaKey && !e.ctrlKey && e.key.length === 1) setSelected(null);
            }
            if (!text && value.length && (e.key === "Backspace" || (e.key === "ArrowLeft" && !selected))) {
              e.preventDefault();
              setSelected(value[value.length - 1]!.address);
              return;
            }
            // Keys the list uses are handled here and stop: the composer's Escape (save and close) and any list-wide
            // arrow keys elsewhere on the page must not also react to them.
            if ((e.key === "ArrowDown" || e.key === "ArrowUp") && visible.length) {
              e.preventDefault();
              e.stopPropagation();
              if (!showList) setOpen(true);
              setActive(showList ? moveActive(active, e.key, visible.length) : e.key === "ArrowDown" ? 0 : visible.length - 1);
              return;
            }
            if (e.key === "Escape" && showList) {
              e.preventDefault();
              e.stopPropagation();
              close();
              return;
            }
            if (showList && (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey))) {
              const chosen = active >= 0 ? visible[active] : e.key === "Tab" && text.trim() && !parseRecipient(text)?.valid ? visible[0] : undefined;
              if (chosen) {
                e.preventDefault();
                e.stopPropagation();
                pick(chosen);
                return;
              }
            }
            if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && text.trim()) {
              if (e.key === "Enter") e.preventDefault();
              commit(text);
            }
          }}
          onBlur={() => {
            close();
            setSelected(null);
            if (text.trim()) commit(text);
          }}
          className="w-16 min-w-0 flex-1 bg-transparent py-1 outline-none"
        />
      </div>
      {invalid.length > 0 && (
        <p id={`${id}-err`} className="pb-2.5 text-[14px] leading-snug text-danger">
          {t("compose.invalidList", { addresses: invalid.map((r) => r.address).join(", ") })}
        </p>
      )}
      <span role="status" className="sr-only">
        {selected ? t("compose.chipSelected", { address: selected }) : showList ? tn("compose.suggestionsCount", visible.length) : ""}
      </span>
      {showList && (
        // A mouse press must not move focus out of the input (that would commit the half-typed text as a chip).
        <ul
          id={listId}
          role="listbox"
          aria-label={t("compose.suggestionsLabel")}
          onMouseDown={(e) => e.preventDefault()}
          className="absolute inset-x-2 top-full z-30 mt-px max-h-[min(24rem,50vh)] overflow-y-auto rounded-control border border-line bg-surface p-1 text-sm shadow-lg"
        >
          {visible.map((s, i) => (
            <li
              key={s.address}
              id={`${id}-option-${i}`}
              role="option"
              aria-selected={i === active}
              onClick={() => pick(s)}
              onMouseMove={() => i !== active && setActive(i)}
              className={`flex min-h-11 cursor-pointer items-baseline gap-2 rounded-control px-3 py-2 md:min-h-10 ${i === active ? "bg-selected" : "hover:bg-hover"}`}
            >
              {s.name && <span className="min-w-0 shrink-0 truncate font-semibold text-ink max-sm:max-w-[45%]">{s.name}</span>}
              <span className={`min-w-0 truncate ${s.name ? "text-muted" : "text-ink"}`}>{s.address}</span>
            </li>
          ))}
        </ul>
      )}
      </div>
      {after && <div className="shrink-0 py-2.5">{after}</div>}
    </div>
  );
}
