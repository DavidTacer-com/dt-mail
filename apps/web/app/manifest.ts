import type { MetadataRoute } from "next";
import { defaultLocale, t } from "@dt-mail/i18n";
import { tokens } from "@dt-mail/tokens";

/**
 * Web app manifest (TASK-022-1, ADR-057). The manifest holds one colour pair (light); the dark pair is the
 * `theme-color` meta per colour scheme in layout.tsx, which installed apps follow at run time. `id` is fixed, so a
 * later change of `start_url` does not make a second app.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: t(defaultLocale, "app.name"),
    short_name: t(defaultLocale, "app.name"),
    description: t(defaultLocale, "app.description"),
    lang: defaultLocale,
    dir: "ltr",
    start_url: "/mail/inbox",
    scope: "/",
    display: "standalone",
    background_color: tokens.color.light.paper,
    theme_color: tokens.color.light.surface,
    categories: ["productivity", "business"],
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      // The mark sits inside the 80 % safe zone on a full paper tile, so the same images serve as maskable.
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
