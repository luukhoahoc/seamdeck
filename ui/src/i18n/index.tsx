import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { en, type MessageKey } from "./en";
import { vi } from "./vi";
import { zh } from "./zh";

export type { MessageKey };
export type Translate = ((key: MessageKey, vars?: Record<string, string | number>) => string) & {
  /** The language in use: dates and numbers format with it, not with the browser's. */
  readonly locale: Lang;
};

/** English is the default and the fallback for any key a catalog misses (BR-X06). */
export const LANGS = ["en", "vi", "zh"] as const;
export type Lang = (typeof LANGS)[number];
const CATALOGS: Record<Lang, Partial<Record<MessageKey, string>>> = { en: {}, vi, zh };

/** `vi-VN` → vi, `zh-Hans-CN`/`zh-TW` → zh, anything else → en. */
export function langOf(locale: string | null | undefined): Lang {
  const lang = (locale ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
  return (LANGS as readonly string[]).includes(lang) ? (lang as Lang) : "en";
}

/** BCP 47 tag for `toLocale*`: the UI's language, so a date never mixes with the text around it. */
export const INTL: Record<Lang, string> = { en: "en", vi: "vi-VN", zh: "zh-CN" };

// Date helpers run outside React (list cells, `ago`): they read the UI language from here. One UI
// per page, so the provider that rendered last owns it.
let intlLocale = "en";
/** The UI language as a BCP 47 tag, for `toLocale*` and `Intl` (never the browser's own). */
export const uiLocale = (): string => intlLocale;

export function createT(locale: string): Translate {
  const lang = langOf(locale);
  const catalog = CATALOGS[lang];
  const t = (key: MessageKey, vars?: Record<string, string | number>) => {
    const text: string = catalog[key] ?? en[key];
    return vars ? text.replace(/\{(\w+)\}/g, (m, name: string) => String(vars[name] ?? m)) : text;
  };
  return Object.assign(t, { locale: lang });
}

const I18nContext = createContext<Translate>(createT("en"));

export function I18nProvider({ locale, children }: { locale: string; children: ReactNode }) {
  const t = useMemo(() => createT(locale), [locale]);
  intlLocale = INTL[t.locale];
  return <I18nContext.Provider value={t}>{children}</I18nContext.Provider>;
}

/**
 * A `t` for one part of the page (Insight has its own language). The app's date locale stays as it
 * is, so dates in that part format with `INTL[t.locale]`.
 */
export function TranslateProvider({ t, children }: { t: Translate; children: ReactNode }) {
  return <I18nContext.Provider value={t}>{children}</I18nContext.Provider>;
}

/** Follows the host app's language, also when the user switches it while seamdeck is open. */
export function HostI18nProvider({
  host,
  children,
}: {
  host: { locale(): string; onLocaleChange?(cb: () => void): () => void };
  children: ReactNode;
}) {
  const locale = useSyncExternalStore(
    (cb) => host.onLocaleChange?.(cb) ?? (() => undefined),
    () => host.locale(),
  );
  return <I18nProvider locale={locale}>{children}</I18nProvider>;
}

export const useT = (): Translate => useContext(I18nContext);
