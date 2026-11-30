"use client";
import { useT } from "../_lib/i18n";
import { Lockup } from "./BrandMark";

export function OfflineScreen() {
  const { t } = useT();
  return (
    <main className="flex min-h-dvh flex-col bg-paper px-4 pt-[max(3rem,env(safe-area-inset-top))] pb-6 text-ink md:pt-[16vh]">
      <div className="mx-auto flex w-full max-w-[400px] flex-col gap-8">
        <Lockup />
        <div>
          <h1 className="font-read text-[28px] font-semibold md:text-[32px]">{t("pwa.offline.title")}</h1>
          <p className="mt-2 text-muted">{t("pwa.offline.body")}</p>
        </div>
        <button
          type="button"
          // The page the user wanted, not /offline (the service worker answered the original address with this page).
          onClick={() => window.location.reload()}
          className="min-h-12 rounded-control bg-ink px-4 py-3 font-semibold text-inverse hover:opacity-90"
        >
          {t("pwa.offline.retry")}
        </button>
      </div>
    </main>
  );
}
