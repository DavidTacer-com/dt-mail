"use client";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MessageKey } from "@dt-mail/i18n";
import { ApiError } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { safeNext } from "../_lib/auth";
import { useT } from "../_lib/i18n";
import { Lockup } from "./BrandMark";
import { Preferences } from "./Preferences";

/** Branch on the error code (ADR-022); a network failure reads as "server unreachable". */
function errorKey(error: unknown): MessageKey {
  if (!(error instanceof ApiError)) return "auth.error.unavailable";
  if (error.code === "unauthenticated") return "auth.error.invalid";
  if (error.code === "rate_limited") return "auth.error.rate";
  if (error.code === "unavailable") return "auth.error.unavailable";
  return "auth.error.other";
}

/** Read at use time (not useSearchParams), so the form itself is in the prerendered HTML. */
const nextTarget = () => safeNext(new URLSearchParams(window.location.search).get("next"));

export function SignIn() {
  const { t } = useT();
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  // Already signed in (bookmark, back button): go to the app instead of creating a second session.
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  useEffect(() => {
    if (me.isSuccess) router.replace(nextTarget());
  }, [me.isSuccess, router]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api.signIn(String(form.get("email") ?? "").trim(), String(form.get("password") ?? ""));
      queryClient.clear();
      router.replace(nextTarget());
    } catch (err) {
      setError(errorKey(err));
      setBusy(false);
    }
  }

  const field =
    "mt-1.5 min-h-12 w-full rounded-control border border-field bg-surface px-3.5 py-2.5 font-normal text-ink focus:outline-2 focus:outline-offset-1 focus:outline-ink";
  return (
    <main className="flex min-h-dvh flex-col bg-paper px-4 pt-12 pb-6 text-ink md:pt-[16vh]">
      {/* Anchored from the top, so an error line never shifts the block. */}
      <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col gap-8">
        <Lockup />
        <div>
          <h1 className="font-read text-[28px] font-semibold md:text-[32px]">{t("auth.title")}</h1>
          <p className="mt-2 text-muted">{t("auth.intro")}</p>
        </div>
        {/* method=post: even before hydration the password can never end up in a URL. */}
        <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
          <label className="font-semibold">
            {t("auth.email")}
            <input name="email" type="email" inputMode="email" autoComplete="username" required className={field} />
          </label>
          <label className="font-semibold" htmlFor="password">
            {t("auth.password")}
          </label>
          <div className="relative -mt-2.5">
            <input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              className={`${field} mt-0 pr-20`}
            />
            <button
              type="button"
              aria-controls="password"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute inset-y-0 right-0 min-w-16 px-3 font-semibold underline underline-offset-4"
            >
              {showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-danger">
              {t(error)}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="mt-2 min-h-12 rounded-control bg-ink px-4 py-3 font-semibold text-inverse hover:opacity-90 disabled:opacity-60"
          >
            {busy ? t("auth.submitting") : t("auth.submit")}
          </button>
        </form>
      </div>
      <footer className="mx-auto mt-10 w-full max-w-[400px] text-sm text-muted">
        <Preferences />
      </footer>
    </main>
  );
}
