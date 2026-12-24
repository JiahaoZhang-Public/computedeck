import { expect, it } from 'vitest';
import { costCsv } from './costCsv';
import type { UsageRollups } from './types';
import { daysTotal, partsOf, periodSlots, tenths, tenthsWithin, usageTotal } from './usage';

type Sample = UsageRollups['buckets'][number]['groups'][string];
const hour = 3600000;
const sample = (values: Partial<Sample>): Sample => ({
  gpu_hours: 0,
  gpu_observed_seconds: 3600,
  spend: {},
  observed_seconds: 3600,
  gpu_partial: false,
  spend_partial: false,
  spend_known: true,
  ...values,
});
/** Hourly buckets from local midnight of the first day, each with what ``groups`` says. */
function data(days: number, groups: (hourOfAll: number) => Record<string, Partial<Sample>>) {
  const start = new Date(2026, 0, 1).getTime();
  const count = days * 24;
  const rollups: UsageRollups = {
    start: new Date(start).toISOString(),
    end: new Date(start + count * hour).toISOString(),
    buckets: Array.from({ length: count }, (_, index) => ({
      at: new Date(start + index * hour).toISOString(),
      end: new Date(start + (index + 1) * hour).toISOString(),
      observed_seconds: 3600,
      groups: Object.fromEntries(
        Object.entries(groups(index)).map(([key, value]) => [key, sample(value)]),
      ),
    })),
  };
  const now = start + count * hour;
  return { rollups, start, now };
}
const days = (start: number, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    start: start + index * 24 * hour,
    end: start + (index + 1) * 24 * hour,
  }));
const lines = (text: string) => text.replace('\ufeff', '').trimEnd().split('\r\n');

it('writes a line a day and platform that adds up as the page does', () => {
  // Half a cent over each day: rounded on its own, RunPod's three days would lose one.
  const { rollups, start, now } = data(3, () => ({
    a: { spend: { USD: 0.1002 }, gpu_hours: 0.0021 },
    b: { spend: { USD: 0.1998 }, gpu_hours: 1 },
    cluster: { gpu_hours: 8 },
  }));
  const rows = days(start, 3);
  const file = costCsv(rollups, rows, (key) => ({ a: 'RunPod', b: 'Lab, east' })[key] ?? key);
  expect(file.name).toBe('computedeck-cost-2026-01-01-to-2026-01-03.csv');
  expect(file.text.startsWith('\ufeff')).toBe(true);
  const [header, ...got] = lines(file.text);
  expect(header).toBe('Date,Name,GPU-hours,Amount,Currency');
  expect(got).toHaveLength(9);
  expect(got[0]).toBe('2026-01-01,RunPod,0.1,2.40,USD');
  expect(got[1]).toBe('2026-01-01,"Lab, east",24.0,4.80,USD');
  expect(got[2]).toBe('2026-01-01,cluster,192.0,,');

  const cents = (line: string) => Math.round(Number(line.split(',').at(-2)) * 100);
  const added = (test: (line: string) => boolean) =>
    got.filter(test).reduce((total, line) => total + cents(line), 0);
  // Each day as the daily table writes it, and each platform as its row over the period.
  for (const [index, row] of rows.entries())
    expect(added((line) => line.startsWith(`2026-01-0${index + 1}`))).toBe(
      Math.round(usageTotal(rollups, row.start, row.end).spend.USD * 100),
    );
  for (const [key, name] of [
    ['a', 'RunPod'],
    ['b', 'Lab, east'],
  ])
    expect(added((line) => line.includes(name))).toBe(
      Math.round(usageTotal(rollups, start, now, key).spend.USD * 100),
    );
});

it('adds up: days, platforms and hours give the one figure at the head of the page', () => {
  const { rollups, start, now } = data(9, () => ({
    a: { spend: { USD: 0.0141 } },
    b: { spend: { USD: 0.0093 } },
    c: { spend: { USD: 0.0007 } },
  }));
  const usd = (total: { spend: Record<string, number> }) => Math.round(total.spend.USD * 100);
  const add = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const whole = daysTotal(rollups, start, now);
  const each = days(start, 9).map((day) => daysTotal(rollups, day.start, day.end));
  expect(add(each.map(usd))).toBe(usd(whole));
  const read = (key: string) => usageTotal(rollups, start, now, key);
  expect(add(partsOf(whole, ['a', 'b', 'c'].map(read)).map(usd))).toBe(usd(whole));
  // Each hour alone would round to 0.02 and the day to 0.48.
  const [first] = days(start, 1);
  const hours = Array.from({ length: 24 }, (_, hour) =>
    usageTotal(rollups, start + hour * 3600000, start + (hour + 1) * 3600000),
  );
  expect(add(partsOf(daysTotal(rollups, first.start, first.end), hours).map(usd))).toBe(58);
});

it('adds up GPU-hours in tenths over days, platforms and the names within them', () => {
  const { rollups, start, now } = data(9, () => ({
    a: { gpu_hours: 1 / 3 },
    b: { gpu_hours: 2 / 7 },
    c: { gpu_hours: 0.013 },
  }));
  const add = (values: (number | null)[]) =>
    values.reduce<number>((sum, value) => sum + Math.round((value ?? 0) * 10), 0) / 10;
  const whole = daysTotal(rollups, start, now);
  const each = days(start, 9).map((day) => daysTotal(rollups, day.start, day.end));
  expect(add(each.map((day) => day.gpuHours))).toBe(whole.gpuHours);
  const parts = partsOf(
    whole,
    ['a', 'b', 'c'].map((key) => usageTotal(rollups, start, now, key)),
  );
  expect(add(parts.map((part) => part.gpuHours))).toBe(whole.gpuHours);
  // Every part is within a tenth of what it was, but for the longest, which takes the rest.
  expect(add(tenths([10, 20.04, 0.04, 0.04], 30.2))).toBe(30.2);
  expect(tenths([10, 20.04, 0.04, 0.04], 30.2)).toEqual([10, 20.2, 0, 0]);
  expect(tenths([], 0)).toEqual([]);
  // A cluster has the same hours however it is divided, whoever is the longest in the list.
  const hours = (cluster: string, ...own: number[]) => own.map((hours) => ({ cluster, hours }));
  const said = { b: 40.4, a: 30 };
  expect(tenthsWithin([...hours('b', 40), ...hours('a', 20, 6, 4)], said)).toEqual([
    40.4, 20, 6, 4,
  ]);
  expect(tenthsWithin([...hours('a', 25, 5), ...hours('b', 23, 17)], said)).toEqual([
    25, 5, 23.4, 17,
  ]);
  // Names that were recorded for a part of it only are not stretched.
  expect(tenthsWithin(hours('b', 12, 3), said)).toEqual([12, 3]);
});

it('keeps the hours of today to what their table adds up to', () => {
  const { rollups, now } = data(1, () => ({ a: { spend: { USD: 0.014 }, gpu_hours: 0.14 } }));
  const hourly = periodSlots('24h', now - 1).filter((slot) => slot.end > slot.start);
  const [, only] = lines(costCsv(rollups, hourly, () => 'RunPod').text);
  // The day's own hours and money, which its twenty-four rows share.
  expect(only).toBe('2026-01-01,RunPod,3.4,0.34,USD');
});

it('leaves what is not known empty and never lets a name be a formula', () => {
  const { rollups, start } = data(1, () => ({
    'platform:=1+1': { gpu_hours: null, gpu_observed_seconds: 0, spend_known: false },
    '@sum': { gpu_hours: 1, spend: { USD: 1, EUR: 2 } },
    '-x "y"': { gpu_hours: 0 },
  }));
  const [, ...got] = lines(
    costCsv(rollups, days(start, 1), (key) => key.replace('platform:', '')).text,
  );
  expect(got).toEqual([
    "2026-01-01,'=1+1,,,",
    "2026-01-01,'@sum,24.0,24.00,USD",
    "2026-01-01,'@sum,,48.00,EUR",
    '2026-01-01,"\'-x ""y""",0.0,,',
  ]);
});
