import { defaultLocale, t } from "@dt-mail/i18n";

export default function HomePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-2 p-8">
      <h1 className="text-3xl font-semibold text-brand">{t(defaultLocale, "app.name")}</h1>
      <p>{t(defaultLocale, "app.tagline")}</p>
    </main>
  );
}
