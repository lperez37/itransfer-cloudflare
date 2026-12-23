import { LOCALES, type Locale } from "./types";

export const STORAGE_KEY = "lang";

export function detectLanguage(): Locale {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // localStorage may be unavailable (private mode, disabled cookies) - ignore.
  }
  if (stored && (LOCALES as readonly string[]).includes(stored)) return stored as Locale;

  const nav = navigator.language || "";
  const base = nav.split("-")[0].toLowerCase();
  if ((LOCALES as readonly string[]).includes(base)) return base as Locale;

  return "en";
}
