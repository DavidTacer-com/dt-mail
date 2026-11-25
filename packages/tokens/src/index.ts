/**
 * Design tokens as platform-neutral data (ADR-013).
 * Values are placeholders until TASK-014 (design system).
 */
export const tokens = {
  color: {
    light: {
      brand: "#1f5fbf",
      surface: "#ffffff",
      text: "#1a1d23",
    },
    dark: {
      brand: "#7aa7ec",
      surface: "#15171c",
      text: "#e8eaef",
    },
  },
} as const;

export type Theme = keyof typeof tokens.color;
export type ColorToken = keyof (typeof tokens.color)["light"];

/** CSS custom properties for one theme, e.g. `--dt-color-brand`. */
export function cssVariables(theme: Theme): Record<`--dt-color-${ColorToken}`, string> {
  const c = tokens.color[theme];
  return {
    "--dt-color-brand": c.brand,
    "--dt-color-surface": c.surface,
    "--dt-color-text": c.text,
  };
}
