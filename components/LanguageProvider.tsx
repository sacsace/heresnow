"use client";

import {
  STORAGE_KEY,
  type Locale,
  pickMessages,
  translate,
  type Messages,
} from "@/lib/i18n/dictionaries";
import { DEFAULT_LOCALE, normalizeLocale } from "@/lib/i18n/locale";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

type I18nContextValue = {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (path: string) => string;
  messages: Messages;
};

const I18nContext = createContext<I18nContextValue | null>(null);

function readStoredLocale(initialLocale: Locale): Locale {
  if (typeof window === "undefined") return initialLocale;
  try {
    const s = localStorage.getItem(STORAGE_KEY);
    const normalized = normalizeLocale(s);
    if (normalized) return normalized;
  } catch {
    /* ignore */
  }
  return initialLocale;
}

export function LanguageProvider({
  children,
  initialLocale = DEFAULT_LOCALE,
}: {
  children: ReactNode;
  initialLocale?: Locale;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const storedLocale = readStoredLocale(initialLocale);
    if (storedLocale !== initialLocale) {
      document.cookie = STORAGE_KEY + "=" + storedLocale + "; path=/; max-age=31536000; SameSite=Lax";
    }
    setLocaleState(storedLocale);
    setMounted(true);
  }, [initialLocale]);

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch {
      /* Storage can be unavailable even when cookies work. */
    }
    document.cookie = STORAGE_KEY + "=" + l + "; path=/; max-age=31536000; SameSite=Lax";
  }, []);

  useEffect(() => {
    if (!mounted) return;
    document.documentElement.lang = locale === "ko" ? "ko" : "en";
  }, [locale, mounted]);

  const messages = useMemo(() => pickMessages(locale), [locale]);
  const t = useCallback((path: string) => translate(messages, path), [messages]);

  const value = useMemo(
    () => ({ locale, setLocale, t, messages }),
    [locale, setLocale, t, messages]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within LanguageProvider");
  }
  return ctx;
}
