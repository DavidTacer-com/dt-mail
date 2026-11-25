import type { Metadata } from "next";
import type { CSSProperties, ReactNode } from "react";
import { defaultLocale, t } from "@dt-mail/i18n";
import { cssVariables } from "@dt-mail/tokens";
import "./globals.css";

export const metadata: Metadata = {
  title: t(defaultLocale, "app.name"),
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang={defaultLocale} style={cssVariables("light") as CSSProperties}>
      <body className="bg-surface text-text">{children}</body>
    </html>
  );
}
