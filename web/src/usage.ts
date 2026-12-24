import type { UsageRollups } from './types';

export type UsageTotal = {
  gpuHours: number | null;
  spend: Record<string, number>;
  observed: number;
  gpuObserved: number;
  gpuPartial: boolean;
  spendPartial: boolean;
  spendKnown: boolean;
};

const HOUR = 3600000;

/**
 * The period of the whole page: days counted back, or a calendar week (from Monday) or month.
 * The last week and the last month are over.
 */
export type Range = '24h' | '7d' | '30d' | 'week' | 'lastweek' | 'month' | 'lastmonth';
/** What the page offers. The 30 days of older links still open. */
export const RANGES: Range[] = ['24h', '7d', 'week', 'lastweek', 'month', 'lastmonth'];
export const DAYS = { '24h': 1, '7d': 7, '30d': 30 };
export const isOver = (range: Range) => range === 'lastweek' || range === 'lastmonth';

/** Old bookmarks named ranges in hours or days; without a choice the page shows a week. */
export function readRange(value: string): Range {
  if (value === '24') return '24h';
  return value === '30d' || RANGES.includes(value as Range) ? (value as Range) : '7d';
}

/** Local midnight that begins the period, seen from ``now``. */
export function rangeStart(range: Range, now: number) {
  if (range in DAYS) return periodStart(now, DAYS[range as keyof typeof DAYS]);
  const first = new Date(periodStart(now, 1));
  if (range === 'week' || range === 'lastweek')
    first.setDate(first.getDate() - ((first.getDay() + 6) % 7) - (range === 'lastweek' ? 7 : 0));
  else first.setMonth(first.getMonth() - (range === 'lastmonth' ? 1 : 0), 1);
  return first.getTime();
}

/** Where the period ends: now, unless it is over. */
export function rangeEnd(range: Range, now: number) {
  if (!isOver(range)) return now;
  const next = new Date(rangeStart(range, now));
  if (range === 'lastweek') next.setDate(next.getDate() + 7);
  else next.setMonth(next.getMonth() + 1);
  return next.getTime();
}

/** The start of the period of the same kind before the one that begins at ``start``. */
export const earlierStart = (range: Range, start: number) =>
  rangeStart(range === 'lastweek' ? 'week' : range === 'lastmonth' ? 'month' : range, start - 1);

/** Hours of history that reach back to ``start``, with one to spare for a slow clock. */
export const hoursSince = (start: number, now: number) => Math.ceil((now - start) / HOUR) + 1;

/** Clip hourly integrals to the selected range. Boundary hours are prorated. */
export function usageTotal(
  rollups: UsageRollups,
  start: number,
  end: number,
  key?: string,
): UsageTotal {
  const total: UsageTotal = {
    gpuHours: null,
    spend: {},
    observed: 0,
    gpuObserved: 0,
    gpuPartial: false,
    spendPartial: false,
    spendKnown: false,
  };
  for (const bucket of rollups.buckets) {
    const left = Date.parse(bucket.at),
      right = Date.parse(bucket.end);
    const seconds = Math.max(0, Math.min(end, right) - Math.max(start, left)) / 1000;
    if (!seconds) continue;
    const fraction = (seconds * 1000) / (right - left);
    const groups = key
      ? bucket.groups[key]
        ? [bucket.groups[key]]
        : []
      : Object.values(bucket.groups);
    total.observed +=
      (key ? (groups[0]?.observed_seconds ?? 0) : bucket.observed_seconds) * fraction;
    total.spendKnown ||=
      groups.some((group) => Object.keys(group.spend).length > 0) ||
      (groups.length > 0 && groups.every((group) => group.spend_known));
    for (const group of groups) {
      total.gpuObserved += group.gpu_observed_seconds * fraction;
      if (group.gpu_hours != null)
        total.gpuHours = (total.gpuHours ?? 0) + group.gpu_hours * fraction;
      total.gpuPartial ||= group.gpu_partial;
      total.spendPartial ||= group.spend_partial;
      for (const [currency, amount] of Object.entries(group.spend)) {
        total.spend[currency] = (total.spend[currency] ?? 0) + amount * fraction;
      }
    }
  }
  const missing = total.observed < (end - start) / 1000 - 0.001;
  total.gpuPartial ||= missing;
  total.spendPartial ||= missing;
  return total;
}

/** Calendar days in the viewer's timezone, including DST and unrecorded days. */
export function usageDays(start: number, end: number) {
  const days: { start: number; end: number; label: Date }[] = [];
  const cursor = new Date(start);
  cursor.setHours(0, 0, 0, 0);
  while (cursor.getTime() < end) {
    const left = cursor.getTime();
    const label = new Date(left);
    cursor.setDate(cursor.getDate() + 1);
    days.push({ start: Math.max(start, left), end: Math.min(end, cursor.getTime()), label });
  }
  return days;
}

/** Local midnight that begins a period of `days` calendar days, today included. */
export function periodStart(end: number, days: number) {
  const first = new Date(end);
  first.setHours(0, 0, 0, 0);
  first.setDate(first.getDate() - (days - 1));
  return first.getTime();
}

function usageHours(start: number, end: number) {
  const hours: ReturnType<typeof usageDays> = [];
  for (let at = start; at < end; at += HOUR)
    hours.push({ start: at, end: at + HOUR, label: new Date(at) });
  return hours;
}

/**
 * The bars of a period: each calendar day up to now, each hour of today, or each day of this
 * week or month. What is still to come of it is there with no length, so a morning or the 1st
 * does not stretch across the whole axis.
 */
export function periodSlots(range: Range, now: number): ReturnType<typeof usageDays> {
  const start = rangeStart(range, now);
  const end = rangeEnd(range, now);
  if (range !== '24h' && range !== 'week' && range !== 'month') return usageDays(start, end);
  const next = new Date(start);
  if (range === 'month') next.setMonth(next.getMonth() + 1);
  else next.setDate(next.getDate() + (range === 'week' ? 7 : 1));
  const whole =
    range === '24h' ? usageHours(start, next.getTime()) : usageDays(start, next.getTime());
  return whole.map((slot) => ({ ...slot, end: Math.max(slot.start, Math.min(slot.end, end)) }));
}

/** The days of a period that nothing was recorded on, as runs that touch. */
export function missingDays(rollups: UsageRollups, slots: ReturnType<typeof usageDays>) {
  const runs: { start: number; end: number }[] = [];
  for (const slot of slots) {
    if (slot.end <= slot.start || usageTotal(rollups, slot.start, slot.end).observed) continue;
    const last = runs.at(-1);
    if (last?.end === slot.start) last.end = slot.end;
    else runs.push({ start: slot.start, end: slot.end });
  }
  return runs;
}

/** What a period of the Cost page adds up to; the Overview shows the same figure. */
export function periodTotal(rollups: UsageRollups, range: Range) {
  const end = Date.parse(rollups.end);
  return daysTotal(rollups, rangeStart(range, end), end);
}

/** As money is shown. */
const cents = (amount = 0) => Number(amount.toFixed(2));

/** A total that adds up its days as they are shown, money to the cent and hours to a tenth, so
 * that a day is the same in every sum. */
export function daysTotal(rollups: UsageRollups, start: number, end: number): UsageTotal {
  const total = usageTotal(rollups, start, end);
  const days = usageDays(start, end).map((day) => usageTotal(rollups, day.start, day.end));
  for (const currency of Object.keys(total.spend))
    total.spend[currency] = cents(days.reduce((sum, day) => sum + cents(day.spend[currency]), 0));
  if (total.gpuHours !== null)
    total.gpuHours = days.reduce((sum, day) => sum + Math.round((day.gpuHours ?? 0) * 10), 0) / 10;
  return total;
}

/** Hours to a tenth that add up to ``sum``: the longest takes what rounding leaves over, where
 * it shows least, so that a part reads the same in every list. */
export function tenths(parts: number[], sum: number): number[] {
  const result = parts.map((part) => Math.round(part * 10));
  const most = parts.indexOf(Math.max(...parts));
  if (most >= 0) result[most] += Math.round(sum * 10) - result.reduce((all, part) => all + part, 0);
  return result.map((part) => part / 10);
}

/** Hours to a tenth that add up to what their cluster is said to have, so that it has the same
 * whether it is listed by login or by account. Where the names cover less of it, they stand
 * for themselves. */
export function tenthsWithin(
  parts: { cluster: string; hours: number }[],
  clusters: Record<string, number>,
): number[] {
  const shown = new Map<object, number>();
  for (const cluster of new Set(parts.map((part) => part.cluster))) {
    const own = parts.filter((part) => part.cluster === cluster);
    const hours = own.map((part) => part.hours);
    const sum = hours.reduce((all, part) => all + part, 0);
    const said = clusters[cluster] ?? sum;
    tenths(hours, Math.abs(said - sum) < 1 ? said : sum).forEach((value, index) =>
      shown.set(own[index], value),
    );
  }
  return parts.map((part) => shown.get(part)!);
}

/** Parts of ``whole``, their money to the cent, their hours to a tenth, and adding up to it. */
export function partsOf(whole: UsageTotal, parts: UsageTotal[]): UsageTotal[] {
  const hours = tenths(
    parts.map((part) => part.gpuHours ?? 0),
    whole.gpuHours ?? 0,
  );
  const result = parts.map((part, index) => ({
    ...part,
    gpuHours: part.gpuHours === null ? null : hours[index],
    spend: { ...part.spend },
  }));
  for (const [currency, sum] of Object.entries(whole.spend))
    shares(
      parts.map((part) => part.spend[currency] ?? 0),
      Math.round(sum * 100),
    ).forEach((value, index) => {
      if (currency in result[index].spend) result[index].spend[currency] = value / 100;
    });
  return result;
}

/**
 * Parts of one sum, in whole steps of the precision that sum is shown in, so that what is shown
 * adds up to it: the parts that lose most to rounding down take the steps left over.
 */
export function shares(parts: number[], steps: number): number[] {
  const sum = parts.reduce((total, part) => total + part, 0);
  if (!sum) return parts.map(() => 0);
  const exact = parts.map((part) => (part / sum) * steps);
  const result = exact.map(Math.floor);
  let left = steps - result.reduce((total, part) => total + part, 0);
  const order = exact.map((value, index) => [value - result[index], index]);
  for (const [, index] of order.sort(([a], [b]) => b - a)) {
    if (left-- <= 0) break;
    result[index]++;
  }
  return result;
}

/** Collapse only adjacent days with no observations; partial days remain separate. */
export function mergeUnrecordedDays(
  days: ReturnType<typeof usageDays>,
  rollups: UsageRollups,
  key?: string,
) {
  const merged: ReturnType<typeof usageDays> = [];
  let previousMissing = false;
  for (const day of days) {
    const missing = usageTotal(rollups, day.start, day.end, key).observed === 0;
    const previous = merged.at(-1);
    if (missing && previousMissing && previous?.end === day.start) previous.end = day.end;
    else merged.push({ ...day });
    previousMissing = missing;
  }
  return merged;
}
