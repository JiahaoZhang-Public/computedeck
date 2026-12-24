import type { UsageRollups } from './types';
import { daysTotal, usageDays, usageTotal } from './usage';

type Span = { start: number; end: number };

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** A date as it sorts: the day in the reader's zone, as the page names it. */
const isoDate = (at: Date) =>
  [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');

function field(value: string) {
  // A spreadsheet runs what starts like this as a formula.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * Whole steps for each part that add up to ``steps``. The odd ones go to the parts furthest
 * short over the days so far, so that a platform's days add up to its total too.
 */
function apportion(exact: number[], owed: number[], steps: number) {
  const result = exact.map((value) => Math.floor(value + 1e-6));
  const short = (index: number) => owed[index] + exact[index] - result[index];
  for (let left = steps - sum(result); left; left -= Math.sign(left)) {
    const step = Math.sign(left);
    // A step goes to the part furthest short, and is taken from the one furthest ahead.
    const [pick] = [...result.keys()]
      .filter((index) => exact[index] > 0 && (step > 0 || result[index] > 0))
      .sort((a, b) => step * (short(b) - short(a)));
    if (pick === undefined) break;
    result[pick] += step;
  }
  exact.forEach((value, index) => (owed[index] += value - result[index]));
  return result;
}

/**
 * The shown period for a spreadsheet: a line a day and platform. A day's lines add up to what
 * the table of daily figures says of it, to the cent and the tenth of a GPU-hour.
 *
 * ``rows`` are those of that table and ``name`` what the page calls a platform.
 */
export function costCsv(data: UsageRollups, rows: Span[], name: (key: string) => string) {
  const keys = [...new Set(data.buckets.flatMap((bucket) => Object.keys(bucket.groups)))];
  const from = rows[0].start,
    to = rows[rows.length - 1].end;
  const currencies = keys.map((key) => Object.keys(usageTotal(data, from, to, key).spend));
  const hoursOwed = keys.map(() => 0);
  const moneyOwed = new Map<string, number[]>();
  const lines = ['Date,Name,GPU-hours,Amount,Currency'];
  for (const day of usageDays(from, to)) {
    const totals = keys.map((key) => usageTotal(data, day.start, day.end, key));
    const whole = daysTotal(data, day.start, day.end);
    const hours = apportion(
      totals.map((total) => (total.gpuHours ?? 0) * 10),
      hoursOwed,
      Math.round((whole.gpuHours ?? 0) * 10),
    );
    const money = new Map(
      [...new Set(currencies.flat())].map((currency) => {
        if (!moneyOwed.has(currency))
          moneyOwed.set(
            currency,
            keys.map(() => 0),
          );
        const cents = apportion(
          totals.map((total) => (total.spend[currency] ?? 0) * 100),
          moneyOwed.get(currency)!,
          Math.round((whole.spend[currency] ?? 0) * 100),
        );
        return [currency, cents];
      }),
    );
    keys.forEach((key, index) => {
      const total = totals[index];
      if (!total.observed && !Object.keys(total.spend).length) return;
      const gpuHours = total.gpuHours === null ? '' : (hours[index] / 10).toFixed(1);
      const paid = total.spendKnown ? currencies[index] : [];
      // The hours stand once, however many currencies a platform is paid in.
      for (const [at, currency] of (paid.length ? paid : ['']).entries())
        lines.push(
          [
            isoDate(day.label),
            field(name(key)),
            at ? '' : gpuHours,
            currency && (money.get(currency)![index] / 100).toFixed(2),
            currency,
          ].join(','),
        );
    });
  }
  const dates = [...new Set([isoDate(new Date(from)), isoDate(new Date(to - 1))])];
  return {
    name: `computedeck-cost-${dates.join('-to-')}.csv`,
    // The mark tells Excel that names in other scripts are UTF-8.
    text: `\ufeff${lines.join('\r\n')}\r\n`,
  };
}
