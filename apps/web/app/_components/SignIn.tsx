"use client";
import { useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type { MessageKey } from "@dt-mail/i18n";
import { ApiError } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { safeNext } from "../_lib/auth";
import { useT } from "../_lib/i18n";
import { Lockup } from "./BrandMark";

function errorKey(error: unknown): MessageKey {
  if (!(error instanceof ApiError)) return "auth.error.other";
  if (error.status === 401) return "auth.error.invalid";
  if (error.status === 429) return "auth.error.rate";
  if (error.status === 503) return "auth.error.unavailable";
  return "auth.error.other";
}

export function SignIn() {
  const { t } = useT();
  const api = useApi();
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api.signIn(String(form.get("email") ?? "").trim(), String(form.get("password") ?? ""));
      queryClient.clear();
      router.replace(safeNext(params.get("next")));
    } catch (err) {
      setError(errorKey(err));
      setBusy(false);
    }
  }

  const field = "mt-1.5 w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-ink focus:outline-2 focus:outline-ink";
  return (
    <main className="min-h-dvh bg-paper px-4 py-16 text-ink">
      <div className="mx-auto flex max-w-[400px] flex-col gap-8">
        <Lockup scale={2} />
        <div>
          <h1 className="font-read text-[28px] font-semibold">{t("auth.title")}</h1>
          <p className="mt-2 text-muted">{t("auth.intro")}</p>
        </div>
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate={false}>
          <label className="font-semibold">
            {t("auth.email")}
            <input name="email" type="email" autoComplete="username" required className={field} />
          </label>
          <label className="font-semibold">
            {t("auth.password")}
            <input name="password" type="password" autoComplete="current-password" required className={field} />
          </label>
          {error && (
            <p role="alert" className="text-danger">
              {t(error)}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="mt-2 rounded-control bg-ink px-4 py-3 font-semibold text-inverse hover:opacity-90 disabled:opacity-60"
          >
            {busy ? t("auth.submitting") : t("auth.submit")}
          </button>
        </form>
      </div>
    </main>
  );
}
