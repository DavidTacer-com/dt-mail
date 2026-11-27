import { sanitizeOverrides } from "@dt-mail/tokens";

/**
 * Tenant colours (white-label). Values are validated in @dt-mail/tokens (hex only, known tokens). The brand colour
 * applies in both themes; other overrides only in the light theme, so a tenant palette cannot break dark mode.
 */
export function tenantCss(overrides: unknown): string {
  const valid = sanitizeOverrides(overrides);
  const kebab = (n: string) => n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const decl = (entries: [string, string][]) => entries.map(([k, v]) => `--dt-color-${kebab(k)}: ${v};`).join(" ");
  const { brand, ...rest } = valid;
  const rules: string[] = [];
  // Same specificity as the base theme rules (layout.tsx); this <style> comes later in the document, so it wins.
  if (brand) rules.push(`:root[data-theme="light"], :root[data-theme="dark"] { ${decl([["brand", brand]])} }`);
  if (Object.keys(rest).length) rules.push(`:root[data-theme="light"] { ${decl(Object.entries(rest) as [string, string][])} }`);
  return rules.join("\n");
}
