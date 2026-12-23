import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  createElement,
  type ReactNode,
} from "react";
import { LOCALES, type Locale, type Translations } from "./types";
import en from "./locales/en.json";
import { detectLanguage, STORAGE_KEY } from "./detect";

const loaders: Record<Exclude<Locale, "en">, () => Promise<{ default: Translations }>> = {
  es: () => import("./locales/es.json"),
  fr: () => import("./locales/fr.json"),
  pt: () => import("./locales/pt.json"),
  nl: () => import("./locales/nl.json"),
  it: () => import("./locales/it.json"),
  ca: () => import("./locales/ca.json"),
  pl: () => import("./locales/pl.json"),
  da: () => import("./locales/da.json"),
  sv: () => import("./locales/sv.json"),
};

function resolvePluralSuffix(locale: Locale, count: number): string {
  const rules = new Intl.PluralRules(locale);
  const category = rules.select(count);
  // Map CLDR categories to our suffix convention
  switch (category) {
    case "one":
      return "_one";
    case "few":
      return "_few";
    case "many":
      return "_many";
    default:
      return "_other";
  }
}

export type Translate = (key: string, params?: Record<string, string | number>) => string;

function translate(messages: Translations, locale: Locale, key: string, params?: Record<string, string | number>): string {
  let resolved = key;

  // Plural resolution: if params has `count`, try suffixed key
  if (params && "count" in params) {
    const suffix = resolvePluralSuffix(locale, params.count as number);
    const pluralKey = key + suffix;
    if (pluralKey in messages) {
      resolved = pluralKey;
    } else if (key + "_other" in messages) {
      resolved = key + "_other";
    }
  }

  let text = messages[resolved] ?? en[resolved as keyof typeof en] ?? key;

  // Interpolate {{var}}. A function keeps "$&" in a file name literal.
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), () => String(v));
    }
  }

  return text;
}

/** The public texts in English, for signed-in pages, which are not translated. */
export const english: Translate = (key, params) => translate(en, "en", key, params);

interface I18nContextValue {
  locale: Locale;
  setLocale: (l: Locale) => void;
  /** False until the first texts are in, so a notice never starts in English and then changes. */
  ready: boolean;
  t: Translate;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectLanguage);
  const [messages, setMessages] = useState<Translations>(en);
  const [ready, setReady] = useState(locale === "en");

  useEffect(() => {
    if (locale === "en") {
      setMessages(en);
      return;
    }
    let cancelled = false;
    loaders[locale]()
      .then((mod) => {
        // Discard a stale response if the locale changed (or unmounted) before
        // this dynamic import resolved - prevents out-of-order overwrites.
        if (cancelled) return;
        setMessages({ ...en, ...mod.default });
      })
      .catch(() => {
        // Chunk failed to load (network/offline) - fall back to English.
        if (cancelled) return;
        setMessages(en);
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  const setLocale = useCallback((l: Locale) => {
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch {
      // localStorage may be unavailable - persistence is best-effort.
    }
    setLocaleState(l);
  }, []);

  const t = useCallback<Translate>((key, params) => translate(messages, locale, key, params), [messages, locale]);

  return createElement(I18nContext.Provider, { value: { locale, setLocale, ready, t } }, children);
}

export function useTranslation() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useTranslation must be used within LanguageProvider");
  return ctx;
}

export const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  pt: "Português",
  nl: "Nederlands",
  it: "Italiano",
  ca: "Català",
  pl: "Polski",
  da: "Dansk",
  sv: "Svenska",
};

export { LOCALES, type Locale };
