import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { defaultLocale, t } from "@dt-mail/i18n";
import { cssText, tokens } from "@dt-mail/tokens";
import "@fontsource/literata/400.css";
import "@fontsource/literata/600.css";
import "@fontsource/source-sans-3/400.css";
import "@fontsource/source-sans-3/600.css";
import "@fontsource/source-sans-3/700.css";
import "./globals.css";
import { Providers } from "./_components/Providers";
import { themeBootstrap } from "./_lib/ui-store";

export const metadata: Metadata = {
  title: t(defaultLocale, "app.name"),
  description: t(defaultLocale, "app.description"),
  applicationName: t(defaultLocale, "app.name"),
  // Home Screen app on iOS (TASK-022-1, ADR-057): its own window; the status bar keeps its own strip (no content
  // under it), so the shell needs no top inset in portrait.
  appleWebApp: { capable: true, title: t(defaultLocale, "app.name"), statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  // The whole screen; the shell pads the safe-area insets (notch in landscape, home indicator).
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: tokens.color.light.surface },
    { media: "(prefers-color-scheme: dark)", color: tokens.color.dark.surface },
  ],
};

/** Token variables per theme; <html data-theme> is set before paint by themeBootstrap. */
const themeCss = `:root, :root[data-theme="light"] { ${cssText("light")} color-scheme: light; }
:root[data-theme="dark"] { ${cssText("dark")} color-scheme: dark; }`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang={defaultLocale} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
        <style dangerouslySetInnerHTML={{ __html: themeCss }} />
      </head>
      <body className="bg-paper font-ui text-ink">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
