"use client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { createApi, isUnauthenticated } from "../_lib/api";
import { ApiProvider, useApi } from "../_lib/api-context";
import { useLocale } from "../_lib/i18n";
import { tenantCss } from "../_lib/tenant-theme";
import { resolveTheme, useUi } from "../_lib/ui-store";
import { ServiceWorkerSetup } from "./ServiceWorkerSetup";

/** Keeps <html data-theme> in step with the preference and the system setting. */
function ThemeSync() {
  const pref = useUi((s) => s.themePref);
  const hydrated = useUi((s) => s.hydrated);
  useEffect(() => {
    if (!hydrated) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => (document.documentElement.dataset.theme = resolveTheme(pref, media.matches));
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [pref, hydrated]);
  return null;
}

function TenantTheme() {
  const api = useApi();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  const css = tenantCss(me.data?.tenant.theme.tokens);
  return css ? <style data-dt-tenant-theme>{css}</style> : null;
}

function LangSync() {
  const locale = useLocale();
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
        defaultOptions: { queries: { staleTime: 30_000, retry: (count, error) => !isUnauthenticated(error) && count < 1 } },
      }));
  const [api] = useState(() => createApi(typeof window === "undefined" ? null : window.location));
  const hydrate = useUi((s) => s.hydrate);
  useEffect(() => hydrate(), [hydrate]);
  return (
    <QueryClientProvider client={client}>
      <ApiProvider api={api}>
        <ThemeSync />
        <TenantTheme />
        <LangSync />
        <ServiceWorkerSetup />
        {children}
      </ApiProvider>
    </QueryClientProvider>
  );
}
