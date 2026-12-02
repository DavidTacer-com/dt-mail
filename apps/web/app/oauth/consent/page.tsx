import type { Metadata } from "next";
import { Suspense } from "react";
import { defaultLocale, t } from "@dt-mail/i18n";
import { Consent } from "../../_components/Consent";

export const metadata: Metadata = { title: `${t(defaultLocale, "consent.pageTitle")} · ${t(defaultLocale, "app.name")}`, robots: { index: false } };

export default function ConsentPage() {
  // useSearchParams needs a Suspense boundary for the static build; the page has no server-rendered content anyway.
  return (
    <Suspense>
      <Consent />
    </Suspense>
  );
}
