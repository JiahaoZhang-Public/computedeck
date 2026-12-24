import type start from './locales/en';
import type pages from './locales/en.pages';

export type Locale = 'en' | 'zh-CN';
export type MessageKey = keyof typeof start | keyof typeof pages;
export type Params = Record<string, string | number | null | undefined>;
/** A server notice: `code` is translated as `msg.<code>`; `detail` is untranslated remote text. */
export type Message = { code: string; detail?: string | null; [param: string]: unknown };

export const locales: { value: Locale; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'zh-CN', label: '中文' },
];
type Words = Partial<Record<MessageKey, string>>;
type Part = 'start' | 'pages';
// Two files a language: the start page's words, and the words only the other pages use.
const files: Record<Locale, Record<Part, () => Promise<{ default: Words }>>> = {
  en: { start: () => import('./locales/en'), pages: () => import('./locales/en.pages') },
  'zh-CN': {
    start: () => import('./locales/zh-CN'),
    pages: () => import('./locales/zh-CN.pages'),
  },
};
const dictionaries: Partial<Record<Locale, Words>> = {};
const loaded = new Set<string>();
const pending: Record<string, Promise<void>> = {};
// Once a page has asked for its words, every language chosen later needs both files.
let pagesWanted = false;

function loadWords(locale: Locale, part: Part): Promise<void> {
  const name = `${locale} ${part}`;
  if (loaded.has(name)) return Promise.resolve();
  return (pending[name] ??= files[locale][part]()
    .then((module) => {
      dictionaries[locale] = { ...dictionaries[locale], ...module.default };
      loaded.add(name);
    })
    .catch((error: unknown) => {
      delete pending[name];
      throw error;
    }));
}

/** Fetch only a requested dictionary; failed requests can be retried. */
export async function loadLocale(locale: Locale): Promise<void> {
  await loadWords(locale, 'start');
  if (pagesWanted) await loadWords(locale, 'pages');
}

/** What a page beyond the start page waits for, whichever language is current by then. */
export async function loadPageWords(): Promise<void> {
  pagesWanted = true;
  while (!loaded.has(`${current} pages`)) await loadWords(current, 'pages');
}

export function localeLoaded(locale: Locale): boolean {
  return loaded.has(`${locale} start`);
}
const STORAGE_KEY = 'computedeck.locale';
const SERVER_STORAGE_KEY = 'computedeck.serverLocale';
let current: Locale = 'en';

export function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh-CN';
}

/** The viewer's own choice on this device, if any. */
export function storedLocale(): Locale | null {
  return readStoredLocale(STORAGE_KEY);
}

function readStoredLocale(key: string): Locale | null {
  try {
    const value = window.localStorage.getItem(key);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

/** A startup hint only; the next settings response remains authoritative. */
export function rememberedServerLocale(): Locale | null {
  return readStoredLocale(SERVER_STORAGE_KEY);
}

export function rememberServerLocale(locale: Locale) {
  try {
    window.localStorage.setItem(SERVER_STORAGE_KEY, locale);
  } catch {
    /* Storage is optional; the server default still applies to this page. */
  }
}

/** The browser's own language, where neither the viewer nor the server chose one. */
export const browserLocale = (): Locale => (navigator.language?.startsWith('zh') ? 'zh-CN' : 'en');

export function startupLocale(): Locale {
  return storedLocale() ?? rememberedServerLocale() ?? browserLocale();
}

export function storeLocale(locale: Locale) {
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    /* Private windows may block storage; the choice then lasts for this page only. */
  }
}

export function setLocale(locale: Locale) {
  if (!localeLoaded(locale)) throw new Error(`Load the ${locale} dictionary before selecting it`);
  current = locale;
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
}

export function locale(): Locale {
  return current;
}

const han = /[\u3400-\u9fff\uf900-\ufaff]/;
const latinStart = /^[A-Za-z0-9]/;
const latinEnd = /[A-Za-z0-9.]$/;

function fill(template: string, params?: Params) {
  if (!params) return template;
  return template.replace(/( ?)\{(\w+)\}( ?)/g, (match, lead, name: string, trail, at: number) => {
    if (params[name] == null) return match;
    const value = String(params[name]);
    // Chinese text puts a space between Han characters and a Latin name or number, and none
    // between Han characters, whatever the sentence was written for.
    const space = (beside: string, latin: RegExp, edge: string, written: string) =>
      !han.test(beside) ? written : latin.test(value) ? ' ' : han.test(edge) ? '' : written;
    return (
      space(template[at - 1] ?? '', latinStart, value[0] ?? '', lead) +
      value +
      space(template[at + match.length] ?? '', latinEnd, value.at(-1) ?? '', trail)
    );
  });
}

export function t(key: MessageKey, params?: Params): string {
  // A `<key>.one` variant, where present, is used for a count of exactly 1.
  const one = `${key}.one`;
  const dictionary = dictionaries[current]!;
  const chosen = params?.count === 1 && one in dictionary ? (one as MessageKey) : key;
  // The key itself would be a mistake here; start-words.test.ts keeps it from happening.
  const text = fill(dictionary[chosen] ?? key, params);
  // A Chinese line may break at a space, but not between a number and its unit ("1 小时").
  return current === 'zh-CN' ? text.replace(/(?<=\d) (?=[\u3400-\u9fff])/g, '\u00a0') : text;
}

/** Text a driver or plugin supplies in several languages; English is the fallback. */
export function localized(text: Record<string, string> | undefined, params?: Params): string {
  if (!text) return '';
  return fill(text[current] ?? text.en ?? '', params);
}

/** "A, B and C" in the reader's language. */
export function listText(items: string[]): string {
  const format = new Intl.ListFormat(locale(), { type: 'conjunction' });
  // Chinese sets its "and" apart from Latin letters and digits on either side of it.
  return format
    .formatToParts(items)
    .map(({ value }, index, parts) =>
      value === '和'
        ? `${/[!-~€£]$/.test(parts[index - 1].value) ? ' ' : ''}和${/^[!-~€£]/.test(parts[index + 1].value) ? ' ' : ''}`
        : value,
    )
    .join('');
}

export function hasKey(key: string): key is MessageKey {
  return key in dictionaries[current]!;
}

/** Compact low-use duration, rounded down and omitting zero parts. */
export function lowUseDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remainder = Math.floor(minutes % 60);
  return [
    hours ? t('lowUse.duration.hours', { count: hours }) : '',
    remainder || !hours ? t('lowUse.duration.minutes', { count: remainder }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Render a server message (or a legacy plain string) in the current language. */
export function formatMessage(value: Message | string | null | undefined): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  const key = `msg.${value.code}`;
  const params: Params = {};
  for (const [name, param] of Object.entries(value))
    if (typeof param === 'string' || typeof param === 'number') params[name] = param;
  if (value.code === 'attention_instance_low_use' || value.code === 'instance_low_use') {
    params.duration = lowUseDuration(Number(value.minutes));
    params.origin_note = value.origin === 'provider' ? t('lowUse.provider') : '';
    params.cost_note = '';
    if (typeof value.cost === 'number' && typeof value.currency === 'string') {
      let cost: string;
      try {
        cost = new Intl.NumberFormat(current, {
          style: 'currency',
          currency: value.currency,
        }).format(value.cost);
      } catch {
        cost = `${value.cost.toFixed(2)} ${value.currency}`;
      }
      params.cost_note = t('lowUse.cost', { cost });
    }
  }
  // "ConnectError" names a piece of this program, not what went wrong.
  const inner = /^[A-Z][A-Za-z]*(Error|Timeout|Exception)$/.test(String(value.detail ?? ''));
  let text =
    value.code === 'send_failed' && inner
      ? t('msg.send_unanswered')
      : hasKey(key)
        ? t(key, params)
        : value.code;
  // A failure beyond a jump host names the hop, so the right machine gets checked.
  if (typeof value.via === 'string' && value.via) text += t('msg.via', { name: value.via });
  return value.detail && !inner && !text.includes(value.detail)
    ? t('msg.detail', { text, detail: value.detail })
    : text;
}

/** Errors thrown by `api()` carry the server message so it can be re-rendered. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: Message | string | null,
  ) {
    super(typeof detail === 'string' ? detail : (detail?.code ?? `HTTP ${status}`));
  }
}

export function errorText(reason: unknown, fallback: MessageKey): string {
  if (reason instanceof ApiError)
    return formatMessage(reason.detail) || t('error.http', { status: reason.status });
  if (reason instanceof Error && reason.message) return reason.message;
  return t(fallback);
}
