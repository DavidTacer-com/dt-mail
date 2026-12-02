"use client";
import { useEffect, useId, useState } from "react";
import type { SignaturePreview } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { PREVIEW_DELAY_MS, removedAnything, removedNames, SIGNATURE_INPUT_MAX } from "../_lib/signature";
import { MailFrame } from "./MailFrame";

/**
 * The "HTML koda" mode of the signature settings (TASK-041b, ADR-070): a code field for the HTML of a designed
 * signature, a live preview of what the api would store (cleaned on the server, shown in the same sandboxed frame as
 * mail) and a note on what the cleaning removed. `onPreview` reports the cleaned size for the form's size check.
 */
export function SignatureHtmlField({ mailboxId, value, onChange, onPreview, invalid, describedBy }: {
  mailboxId: string;
  value: string;
  onChange: (code: string) => void;
  onPreview: (preview: SignaturePreview | null) => void;
  invalid: boolean;
  describedBy?: string | undefined;
}) {
  const { t, tn } = useT();
  const api = useApi();
  const id = useId();
  const [preview, setPreview] = useState<SignaturePreview | null>(null);
  const [state, setState] = useState<"idle" | "pending" | "failed">("idle");

  useEffect(() => {
    let stale = false;
    if (!value.trim()) {
      setPreview(null);
      onPreview(null);
      setState("idle");
      return;
    }
    setState("pending");
    const timer = setTimeout(() => {
      api.previewSignature(mailboxId, value, "html").then(
        (p) => {
          if (stale) return;
          setPreview(p);
          onPreview(p);
          setState("idle");
        },
        () => {
          if (!stale) setState("failed");
        },
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // onPreview is the form's setter; the preview follows the code only.
  }, [api, mailboxId, value]);

  const removed = preview?.removed ?? null;
  const names = removed ? removedNames(removed) : [];
  return (
    <div className="grid gap-4">
      <div>
        <label htmlFor={`${id}-code`} className="mb-1 block font-semibold">
          {t("signature.htmlCode")}
        </label>
        <textarea
          id={`${id}-code`}
          data-autofocus
          value={value}
          maxLength={SIGNATURE_INPUT_MAX}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          dir="ltr"
          rows={10}
          aria-invalid={invalid}
          aria-describedby={[`${id}-hint`, describedBy].filter(Boolean).join(" ")}
          onChange={(e) => onChange(e.target.value)}
          placeholder={'<table cellpadding="0" cellspacing="0">…</table>'}
          className="block min-h-48 w-full resize-y rounded-control border border-field bg-surface px-3 py-2 font-mono text-[13px] leading-[1.45] text-ink focus:outline-2 focus:outline-offset-1 focus:outline-ink aria-[invalid=true]:border-danger"
        />
        <p id={`${id}-hint`} className="mt-1 text-sm text-muted">
          {t("signature.htmlHint")}
        </p>
      </div>
      <section aria-labelledby={`${id}-preview`} className="grid gap-1">
        <h3 id={`${id}-preview`} className="font-semibold">
          {t("signature.preview")}
        </h3>
        <div data-signature-preview className="grid gap-[0.7em] rounded-control border border-line bg-paper px-3 py-2.5 font-read text-[16px] leading-[1.5]">
          <p className="text-muted">{t("signature.previewText")}</p>
          {preview?.html ? (
            <MailFrame html={preview.html} title={t("signature.htmlPreviewFrame")} ownImages />
          ) : (
            <p className="text-muted italic">{state === "pending" ? t("signature.htmlPreparing") : t("signature.previewNone")}</p>
          )}
        </div>
        <div role="status" aria-live="polite" className="text-sm text-muted">
          {state === "failed" ? (
            <span className="text-danger">{t("signature.htmlPreviewFailed")}</span>
          ) : state === "pending" && preview ? (
            t("signature.htmlPreparing")
          ) : preview && value.trim() ? (
            removedAnything(removed) ? (
              <span data-signature-removed>
                {t("signature.htmlRemoved")}{" "}
                {[
                  ...names.map((n) => ({ n, code: true })),
                  ...(removed!.images ? [{ n: tn("signature.htmlImages", removed!.images), code: false }] : []),
                  ...(removed!.links ? [{ n: tn("signature.htmlLinks", removed!.links), code: false }] : []),
                ].map(({ n, code }, i) => (
                  <span key={i}>
                    {i > 0 && ", "}
                    {code ? <code className="font-mono text-[13px] text-ink">{n}</code> : n}
                  </span>
                ))}
              </span>
            ) : (
              <span data-signature-removed>{t("signature.htmlNothingRemoved")}</span>
            )
          ) : null}
        </div>
      </section>
    </div>
  );
}
