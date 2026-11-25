import en from "./en.json" with { type: "json" };
import sl from "./sl.json" with { type: "json" };

export const locales = ["sl", "en"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "sl";

export type MessageKey = keyof typeof sl;

export const catalogues: Record<Locale, Record<MessageKey, string>> = { sl, en };

export function t(locale: Locale, key: MessageKey): string {
  return catalogues[locale][key];
}
