"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import type { OauthRequest } from "../_lib/api/types";
import { isUnauthenticated } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { PRIVACY_URL } from "../_lib/ai-settings";
import { useT } from "../_lib/i18n";
import { Lockup } from "./BrandMark";

type Scope = OauthRequest["scopes"][number];
/** Offered unticked: the user has to tick them (ADR-076); the api also grants them only when the decision names them. */
const OPT_IN: readonly Scope[] = ["mail.send"];

const button = "min-h-12 flex-1 rounded-control px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60";

/**
 * Consent for an AI client (TASK-042-1, ADR-068). Shows the self-declared name as not verified, the host the browser
 * returns to in large type, when the client was first registered, the account and its mailbox count, and the scopes
 * (mail.read fixed, the others can be unticked; mail.send starts unticked, with a warning, TASK-042c). "Zavrni" is the primary button and has focus at start; Enter and
 * Escape deny. The page is never framed (`frame-ancestors 'none'` from next.config).
 */
export function Consent() {
  const { t, locale } = useT();
  const api = useApi();
  const router = useRouter();
  // From the router (not window.location): after sign-in the page is reached by a client-side navigation.
  const id = useSearchParams().get("r") ?? "";
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  const request = useQuery({ queryKey: ["oauth", "request", id], queryFn: () => api.oauthRequest(id), enabled: me.isSuccess && !!id, retry: false });
  const [unticked, setUnticked] = useState<Set<Scope>>(new Set(OPT_IN));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const denyRef = useRef<HTMLButtonElement>(null);

  const signedOut = isUnauthenticated(me.error);
  useEffect(() => {
    if (signedOut) router.replace(`/sign-in?next=${encodeURIComponent(`/oauth/consent?r=${id}`)}`);
  }, [signedOut, router, id]);
  useEffect(() => {
    if (request.data) denyRef.current?.focus();
  }, [request.data]);

  async function decide(approve: boolean) {
    if (!request.data || busy) return;
    setBusy(true);
    setError(false);
    try {
      const scopes = request.data.scopes.filter((s) => !unticked.has(s));
      const to = await api.decideOauthRequest(id, approve, approve ? scopes : undefined);
      setLeaving(true);
      window.location.assign(to);
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  const r = request.data;
  const registered = r ? new Date(r.clientRegisteredAt) : null;
  const today = registered ? registered.toDateString() === new Date().toDateString() : false;
  const name = r?.clientName ?? t("consent.unknownApp");

  return (
    <main className="flex min-h-dvh flex-col bg-paper px-4 pt-12 pb-6 text-ink md:pt-[12vh]">
      <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col gap-6">
        <Lockup />
        {(request.isError || (me.isSuccess && !id)) && (
          <p role="alert" data-testid="consent-expired" className="text-danger">
            {t("consent.expired")}
          </p>
        )}
        {r && !leaving && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void decide(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") void decide(false);
            }}
            className="flex flex-col gap-5"
          >
            <div>
              <h1 className="font-read text-[26px] leading-tight font-semibold md:text-[30px]">{t("consent.title", { app: name })}</h1>
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
                <span className="rounded-control border border-line px-2 py-0.5 font-semibold text-ink">{t("consent.unverified")}</span>
                {t("consent.unverifiedHint")}
              </p>
            </div>
            <div className="rounded-control border border-line bg-surface p-4">
              <p className="text-sm text-muted">{t("consent.redirect")}</p>
              <p data-testid="consent-host" className="mt-1 text-2xl font-semibold break-all">
                {r.redirectHost}
              </p>
              <p className="mt-2 text-sm text-muted">
                {today ? t("consent.registeredToday") : t("consent.registered", { date: registered!.toLocaleDateString(locale, { dateStyle: "long" }) })}
              </p>
            </div>
            {r.loopbackOnly && (
              <p role="note" data-testid="consent-loopback" className="rounded-control border border-danger p-3 text-danger">
                {t("consent.loopback")}
              </p>
            )}
            <div className="flex flex-col gap-1 text-sm">
              {me.data?.user.email && <p>{t("consent.account", { address: me.data.user.email })}</p>}
              <p>{t("consent.mailboxes", { count: r.mailboxCount })}</p>
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 font-semibold">{t("consent.scopes")}</legend>
              {r.scopes.map((s) => {
                const fixed = s === "mail.read";
                return (
                  <label key={s} className="flex min-h-11 items-center gap-3">
                    <input
                      type="checkbox"
                      name="scope"
                      value={s}
                      className="size-5 accent-ink"
                      checked={fixed || !unticked.has(s)}
                      disabled={fixed || busy}
                      onChange={(e) => {
                        const next = new Set(unticked);
                        if (e.target.checked) next.delete(s);
                        else next.add(s);
                        setUnticked(next);
                      }}
                    />
                    <span>
                      {t(`consent.scope.${s}`)}
                      {fixed && <span className="text-muted"> ({t("consent.required")})</span>}
                    </span>
                  </label>
                );
              })}
              {r.scopes.includes("mail.send") && (
                <p role="note" data-testid="consent-send-warning" className="rounded-control border border-danger p-3 text-sm text-danger">
                  {t("consent.sendWarning")}
                </p>
              )}
            </fieldset>
            <p className="text-sm text-muted">
              {t("consent.note")}{" "}
              <a href={PRIVACY_URL} className="underline underline-offset-4">
                {t("consent.privacy")}
              </a>
            </p>
            {error && (
              <p role="alert" className="text-danger">
                {t("consent.error")}
              </p>
            )}
            {/* Deny is the form's default (Enter) and the visually primary button; Allow is the plain one. */}
            <div className="flex flex-col gap-3 sm:flex-row-reverse">
              <button ref={denyRef} type="submit" disabled={busy} data-testid="consent-deny" className={`${button} bg-ink text-inverse hover:opacity-90`}>
                {t("consent.deny")}
              </button>
              <button type="button" disabled={busy} data-testid="consent-allow" onClick={() => void decide(true)} className={`${button} border border-line bg-surface hover:bg-hover`}>
                {t("consent.allow")}
              </button>
            </div>
          </form>
        )}
        {leaving && <p role="status">{t("consent.redirecting")}</p>}
      </div>
    </main>
  );
}
