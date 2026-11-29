"use client";
import { locales } from "@dt-mail/i18n";
import { useT } from "../_lib/i18n";
import { useUi, type ThemePref } from "../_lib/ui-store";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";

/** ARIA radio group: one tab stop (the checked option), arrow keys move and select. */
function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string; content: React.ReactNode }[];
  onChange: (v: T) => void;
}) {
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const next = (i + step + options.length) % options.length;
    onChange(options[next]!.value);
    e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="flex rounded-control border border-line p-0.5">
      {options.map((o) => (
        <Tooltip key={o.value} label={o.label}>
        <button
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.label}
          tabIndex={value === o.value ? 0 : -1}
          onClick={() => onChange(o.value)}
          className="flex h-11 min-w-11 items-center md:h-8 md:min-w-8 justify-center rounded-[4px] border border-transparent px-2 text-sm font-semibold text-muted hover:text-ink aria-checked:border-ink aria-checked:bg-surface aria-checked:text-ink"
        >
          {o.content}
        </button>
        </Tooltip>
      ))}
    </div>
  );
}

export function Preferences() {
  const { t, locale } = useT();
  const { themePref, setThemePref, setLocale } = useUi();
  const themes: { value: ThemePref; icon: "monitor" | "sun" | "moon" }[] = [
    { value: "system", icon: "monitor" },
    { value: "light", icon: "sun" },
    { value: "dark", icon: "moon" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented
        label={t("shell.theme")}
        value={themePref}
        onChange={setThemePref}
        options={themes.map((o) => ({ value: o.value, label: t(`shell.theme.${o.value}`), content: <Icon name={o.icon} size={18} /> }))}
      />
      <Segmented
        label={t("shell.language")}
        value={locale}
        onChange={setLocale}
        options={locales.map((l) => ({ value: l, label: l === "sl" ? "Slovenščina" : "English", content: l.toUpperCase() }))}
      />
    </div>
  );
}
