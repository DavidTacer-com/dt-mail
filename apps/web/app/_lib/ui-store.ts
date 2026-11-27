"use client";
import { create } from "zustand";
import { isLocale, type Locale } from "@dt-mail/i18n";

export type ThemePref = "system" | "light" | "dark";
export const THEME_KEY = "dt.theme";
export const LOCALE_KEY = "dt.locale";

/** Storage can be missing or throw (private mode, blocked site data): the UI must still work. */
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* preference is kept for this page only */
  }
}

interface UiState {
  themePref: ThemePref;
  /** null = follow the user's account locale */
  locale: Locale | null;
  drawerOpen: boolean;
  /** false until the stored preferences are read; ThemeSync waits for it so the bootstrap theme is kept. */
  hydrated: boolean;
  hydrate(): void;
  setThemePref(pref: ThemePref): void;
  setLocale(locale: Locale): void;
  setDrawerOpen(open: boolean): void;
}

export const useUi = create<UiState>((set) => ({
  themePref: "system",
  locale: null,
  drawerOpen: false,
  hydrated: false,
  hydrate() {
    const theme = read(THEME_KEY);
    const locale = read(LOCALE_KEY);
    set({
      themePref: theme === "light" || theme === "dark" ? theme : "system",
      locale: isLocale(locale) ? locale : null,
      hydrated: true,
    });
  },
  setThemePref(themePref) {
    write(THEME_KEY, themePref);
    set({ themePref });
  },
  setLocale(locale) {
    write(LOCALE_KEY, locale);
    set({ locale });
  },
  setDrawerOpen(drawerOpen) {
    set({ drawerOpen });
  },
}));

/** Runs before first paint (inline in <head>), so a dark theme never flashes light. Keep in sync with resolveTheme. */
export const themeBootstrap = `(function(){var p=null;try{p=localStorage.getItem(${JSON.stringify(THEME_KEY)})}catch(e){}
var d=p==="dark"||(p!=="light"&&window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches);
document.documentElement.dataset.theme=d?"dark":"light"})()`;

export function resolveTheme(pref: ThemePref, systemDark: boolean): "light" | "dark" {
  return pref === "system" ? (systemDark ? "dark" : "light") : pref;
}
