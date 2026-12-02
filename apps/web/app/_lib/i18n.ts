"use client";
import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { defaultLocale, t as translate, tn as translatePlural, type Locale, type MessageKey, type Params, type PluralKey } from "@dt-mail/i18n";
import { useApi } from "./api-context";
import { useUi } from "./ui-store";

export function useLocale(): Locale {
  const chosen = useUi((s) => s.locale);
  const api = useApi();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  return chosen ?? me.data?.locale ?? defaultLocale;
}

export function useT() {
  const locale = useLocale();
  const t = useCallback((key: MessageKey, params?: Params) => translate(locale, key, params), [locale]);
  const tn = useCallback((key: PluralKey, count: number, params?: Params) => translatePlural(locale, key, count, params), [locale]);
  return { locale, t, tn };
}

/** "pred 2 min" / "2 min ago" */
export function relativeTime(locale: Locale, iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const abs = Math.abs(seconds);
  if (abs < 45) return rtf.format(0, "second");
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  return rtf.format(Math.round(seconds / 86400), "day");
}
