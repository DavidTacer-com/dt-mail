import type { MetadataRoute } from "next";
import { defaultLocale, t } from "@dt-mail/i18n";
import { tokens } from "@dt-mail/tokens";

/** Web app manifest stub: name and icons only; install and offline behaviour come with the PWA (TASK-022). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: t(defaultLocale, "app.name"),
    short_name: t(defaultLocale, "app.name"),
    start_url: "/mail/inbox",
    background_color: tokens.color.light.paper,
    theme_color: tokens.color.light.surface,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
