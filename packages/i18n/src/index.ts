import en from "./en.json" with { type: "json" };
import sl from "./sl.json" with { type: "json" };

export const locales = ["sl", "en"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "sl";

export type MessageKey = keyof typeof sl;
type PluralForm = "one" | "two" | "few" | "other";
/** Keys with plural variants: `list.unread` for `list.unread.one|two|few|other`. */
export type PluralKey = {
  [K in MessageKey]: K extends `${infer Base}.${PluralForm}` ? Base : never;
}[MessageKey];
export type Params = Record<string, string | number>;

export const catalogues: Record<Locale, Record<MessageKey, string>> = { sl, en };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}

function format(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}

export function t(locale: Locale, key: MessageKey, params?: Params): string {
  return format(catalogues[locale][key], params);
}

/** Plural-aware lookup using CLDR rules (Slovenian has one, two, few and other). */
export function tn(locale: Locale, key: PluralKey, count: number, params?: Params): string {
  const rule = new Intl.PluralRules(locale).select(count);
  const form: PluralForm = rule === "one" || rule === "two" || rule === "few" ? rule : "other";
  return format(catalogues[locale][`${key}.${form}` as MessageKey], { count, ...params });
}
