import { locale, t } from './i18n';
import { setClockFormat } from './ui/clock';

export type Clock = '24' | '12';
let currentClock: Clock = '24';
export function readClock(): Clock {
  try {
    if (localStorage.getItem('computedeck.clock') === '12') return '12';
  } catch {
    return currentClock;
  }
  return '24';
}
currentClock = readClock();
setClockFormat(currentClock);
export function saveClock(value: Clock) {
  currentClock = value;
  setClockFormat(value);
  try {
    localStorage.setItem('computedeck.clock', value);
  } catch {
    /* Keep rendering without device storage. */
  }
}
/** A name or a date that stays on one line, also between Chinese characters. */
export const unbroken = (text: string) => [...text].join('\u2060');
/** A GPU model as people say it: "L4", "RTX 4090"; tools report it with its maker. */
export function gpuModel(type: string | null | undefined) {
  return type?.replace(/\bNVIDIA (GeForce )?/gi, '') ?? '';
}

/** A name as it stands inside a sentence; "CPU memory" and "SSH" keep their capitals. */
export const midSentence = (text: string) =>
  text.replace(/^\p{Lu}(?!\p{Lu})/u, (first) => first.toLowerCase());

/** Whether two names mean one model: a cluster's "H100" is a machine's "NVIDIA H100". */
export const sameModel = (one: string | null | undefined, other: string) =>
  gpuModel(one).toLowerCase() === gpuModel(other).toLowerCase();

const dates = new Map<string, Intl.DateTimeFormat>();
const numbers = new Map<string, Intl.NumberFormat>();
function dateFormatter(options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify([locale(), options]);
  if (!dates.has(key)) dates.set(key, new Intl.DateTimeFormat(locale(), options));
  return dates.get(key)!;
}
/** Shared local date/time formatting, including chart ticks and Activity day headings. */
export function formatDate(value: Date | number, options: Intl.DateTimeFormatOptions) {
  const hour12 = currentClock === '12';
  // One spelling everywhere: 02:41, or 2:41 AM.
  const hour = options.hour && (hour12 ? 'numeric' : '2-digit');
  // Chinese sets the weekday apart: 12月22日 周二.
  return dateFormatter({ hour12, ...options, hour })
    .format(value)
    .replace(/日(?=周)/, '日 ');
}
export function number(value: number, options: Intl.NumberFormatOptions = {}) {
  const key = JSON.stringify([locale(), options]);
  if (!numbers.has(key)) numbers.set(key, new Intl.NumberFormat(locale(), options));
  return numbers.get(key)!.format(value);
}
export function relativeTime(value: string | null | undefined, now = Date.now()) {
  if (!value) return t('time.never');
  const delta = Date.parse(value) - now;
  if (delta > 0) {
    const minutes = Math.max(1, Math.floor(delta / 60000));
    if (minutes < 60) return t('time.inMinutes', { count: minutes });
    if (minutes < 1440) return t('time.inHours', { count: Math.floor(minutes / 60) });
    return t('time.inDays', { count: Math.floor(minutes / 1440) });
  }
  const minutes = Math.max(0, Math.floor(-delta / 60000));
  if (!Number.isFinite(minutes)) return t('time.unknown');
  if (minutes < 1) return t('time.justNow');
  if (minutes < 60) return t('time.minutesAgo', { count: minutes });
  if (minutes < 1440) return t('time.hoursAgo', { count: Math.floor(minutes / 60) });
  return t('time.daysAgo', { count: Math.floor(minutes / 1440) });
}
/** A day as people say it, with its year only when that is not this one. */
const day = (value: Date): Intl.DateTimeFormatOptions => ({
  year: value.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  month: 'short',
  day: 'numeric',
});
export function dateTime(value: string | null | undefined) {
  if (!value) return t('status.unknown');
  if (!Number.isFinite(Date.parse(value))) return value;
  const date = new Date(value);
  return formatDate(date, { ...day(date), hour: 'numeric', minute: '2-digit' });
}
export function calendarDate(value: Date) {
  return dateFormatter(day(value)).format(value);
}
export function clockTime(value: number) {
  return dateFormatter({ hour12: currentClock === '12', timeStyle: 'short' }).format(value);
}
export function absoluteTime(value: string) {
  return dateFormatter({
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: currentClock === '12',
    timeZoneName: 'long',
  }).format(new Date(value));
}
export function money(value: number | null, currency: string, lowerBound = false) {
  if (value === null) return t('money.unknown');
  if (lowerBound) value += 1e-9 * Math.max(1, Math.abs(value));
  try {
    return number(value, {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
      roundingMode: lowerBound ? 'floor' : 'halfExpand',
    });
  } catch {
    return `${currency} ${number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false, roundingMode: lowerBound ? 'floor' : 'halfExpand' })}`;
  }
}

/** Money that is said to be about so much: whole units from ten up. */
export function roughMoney(value: number, currency: string) {
  if (value < 10) return money(value, currency);
  const whole = Math.round(value);
  try {
    return number(whole, { style: 'currency', currency, maximumFractionDigits: 0 });
  } catch {
    return `${currency} ${number(whole)}`;
  }
}

export function duration(seconds: number, style: 'table' | 'prose' = 'prose') {
  if (!Number.isFinite(seconds) || seconds < 0) return t('status.unknown');
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  if (style === 'table')
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
  if (whole < 60) return t('cost.duration.seconds', { count: whole });
  if (whole >= 86400)
    return [
      t('cost.duration.days', { count: Math.floor(whole / 86400) }),
      hours % 24 ? t('cost.duration.hours', { count: hours % 24 }) : '',
    ]
      .filter(Boolean)
      .join(' ');
  return [
    hours ? t('cost.duration.hours', { count: hours }) : '',
    minutes || !hours ? t('cost.duration.minutes', { count: minutes }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function percentage(value: number | null | undefined) {
  return value == null ? t('status.unknown') : `${Math.round(value)}%`;
}
/** Compact elapsed time, rounded down: minutes below an hour, otherwise days and hours. */
export function runDuration(hours: number) {
  const minutes = Math.floor(hours * 60);
  if (minutes < 60) return t('cost.duration.minutes', { count: minutes });
  const days = Math.floor(minutes / 1440);
  const remainingHours = Math.floor(minutes / 60) % 24;
  return [
    days ? t('cost.duration.days', { count: days }) : '',
    remainingHours ? t('cost.duration.hours', { count: remainingHours }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}
