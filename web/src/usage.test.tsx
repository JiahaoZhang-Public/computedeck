// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { chartFixture } from './chart/test-data';
import { formatDate, midSentence, money, unbroken } from './format';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { CostView, UsagePage } from './pages/Usage';
import type { Ctx } from './pages/shared';
import type { Range } from './usage';
import { serverDemo } from './test-server';
import { RankedBars } from './ui';
import type { UsageBreakdowns, UsageRollups } from './types';
import {
  hoursSince,
  mergeUnrecordedDays,
  periodSlots,
  rangeStart,
  readRange,
  shares,
  usageDays,
  usageTotal,
  missingDays,
  rangeEnd,
} from './usage';
import { setRouteParams } from './useRouteParam';

vi.mock('./api', () => ({ api: vi.fn() }));
let demo: ReturnType<typeof serverDemo>;
beforeAll(() => {
  demo = serverDemo();
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  setLocale('en');
  window.history.replaceState(null, '', '/');
});
const end = Date.parse('2026-01-02T12:00:00Z');
const hour = 3600000;
type Sample = UsageRollups['buckets'][number]['groups'][string];
const sample = (values: Partial<Sample> = {}): Sample => ({
  gpu_hours: 0,
  gpu_observed_seconds: 3600,
  spend: {},
  observed_seconds: 3600,
  gpu_partial: false,
  spend_partial: false,
  spend_known: true,
  ...values,
});
/** One hour unrecorded, then half an hour of Cluster A with money in two currencies. */
function rollups(): UsageRollups {
  return {
    start: new Date(end - 2 * hour).toISOString(),
    end: new Date(end).toISOString(),
    buckets: [
      {
        at: new Date(end - 2 * hour).toISOString(),
        end: new Date(end - hour).toISOString(),
        observed_seconds: 0,
        groups: {},
      },
      {
        at: new Date(end - hour).toISOString(),
        end: new Date(end).toISOString(),
        observed_seconds: 1800,
        groups: {
          'example:cluster-a': sample({
            gpu_hours: 2,
            gpu_observed_seconds: 1800,
            spend: { USD: 1, EUR: 3 },
            observed_seconds: 1800,
            gpu_partial: true,
            spend_partial: true,
          }),
        },
      },
    ],
  };
}
/** Every hour of the last `days` days recorded in full; the figures are in the last one. */
function recorded(groups: Record<string, Partial<Sample>>, days = 8, until = end): UsageRollups {
  const count = days * 24;
  // Earlier hours saw the same groups doing nothing; the unmeasured stay unmeasured.
  const idle = (value: Partial<Sample>) =>
    sample(value.gpu_hours === null ? { gpu_hours: null, gpu_observed_seconds: 0 } : {});
  return {
    start: new Date(until - count * hour).toISOString(),
    end: new Date(until).toISOString(),
    buckets: Array.from({ length: count }, (_, index) => ({
      at: new Date(until - (count - index) * hour).toISOString(),
      end: new Date(until - (count - index - 1) * hour).toISOString(),
      observed_seconds: 3600,
      groups: Object.fromEntries(
        Object.entries(groups).map(([key, value]) => [
          key,
          index === count - 1 ? sample(value) : idle(value),
        ]),
      ),
    })),
  };
}
const paidAndFree = () =>
  recorded({
    'example:cluster-a': { gpu_hours: 300 },
    'example:cluster-b': { gpu_hours: 900 },
    'example:runpod': { gpu_hours: 285, spend: { USD: 173.4 }, spend_partial: true },
    'platform:lab workstation': { gpu_hours: 166, spend: { EUR: 66.6 } },
  });
function breakdowns(account: Record<string, Partial<Sample>> = {}): UsageBreakdowns {
  return {
    login: recorded({
      'example:cluster-b-alice': { gpu_hours: 12 },
      'example:cluster-a-alice': { gpu_hours: 8 },
      'example:cluster-a-bob': { gpu_hours: 2.5, gpu_partial: true },
      // Collected, never measured: unknown, not zero.
      'example:cluster-c-alice': { gpu_hours: null, gpu_observed_seconds: 0, gpu_partial: true },
      'example:runpod-runpod': { gpu_hours: 3 },
      'old-cluster-dana': { gpu_hours: 0 },
    }),
    account: recorded(account),
  };
}
function context(): Ctx {
  const data = structuredClone(demo);
  return {
    data,
    groups: groupsOf(data),
    demo: false,
    readOnly: false,
    openInstance: vi.fn(),
    configure: vi.fn(),
  } as unknown as Ctx;
}
/** No cloud account and no priced machine: nothing here is about money. */
function free() {
  const ctx = context();
  ctx.data.summary.spend = { applies: false, rates: {}, priced: 0, unpriced: [] };
  ctx.data.instances = [];
  return ctx;
}
function dom(html: string) {
  const element = document.createElement('div');
  element.innerHTML = html;
  return element;
}
type Props = Partial<Parameters<typeof CostView>[0]>;
const view = (data: UsageRollups | undefined, props: Props = {}) =>
  dom(
    renderToStaticMarkup(
      <CostView ctx={context()} range="7d" history={data && { rollups: data }} {...props} />,
    ),
  );
const texts = (html: Element, selector: string) =>
  [...html.querySelectorAll(selector)].map((node) => node.textContent);
const answer = (html: Element) => texts(html, '.answer strong');
const section = (html: Element, heading: string) =>
  [...html.querySelectorAll('.panel')].find(
    (panel) => panel.querySelector('h2')?.textContent === heading,
  )!;
/** "What it went on": each row's name, sub-line and money, or its hours where nothing is priced. */
const rows = (html: Element) =>
  [...html.querySelectorAll('.spend-row')].map((row) => [
    row.querySelector('.spend-name strong')!.textContent,
    row.querySelector('.spend-name small')?.textContent ?? '',
    row.querySelector('.spend-money')!.textContent,
    row.querySelector('.spend-hours')?.textContent,
  ]);
const machineRow = (html: Element, name: string) =>
  [...html.querySelectorAll('.spend-machines button')].find(
    (button) => button.querySelector('span')!.textContent === name,
  );
const logins = (html: Element) =>
  [...html.querySelectorAll('.cost-by li')].map((row) => [
    row.querySelector('.with-mark > span:last-child')!.textContent,
    row.querySelector('.ranked-value')!.textContent,
  ]);
/** The daily table as text, a row at a time. */
const table = (html: Element) =>
  [...html.querySelectorAll('.cost-daily tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent),
  );
const unit = (value: string) => t('usage.hoursValue', { value });
const short = { month: 'short', day: 'numeric' } as const;

it('clips hourly buckets, sums currencies separately, and keeps unobserved hours unknown', () => {
  expect(usageTotal(rollups(), end - 2 * hour, end)).toEqual({
    gpuHours: 2,
    spend: { USD: 1, EUR: 3 },
    observed: 1800,
    gpuObserved: 1800,
    gpuPartial: true,
    spendPartial: true,
    spendKnown: true,
  });
  expect(usageTotal(rollups(), end - 2 * hour, end - hour).gpuHours).toBeNull();
  expect(usageTotal(rollups(), end - hour / 2, end).spend).toEqual({ USD: 0.5, EUR: 1.5 });
  expect(usageTotal(rollups(), end - hour, end, 'missing').observed).toBe(0);
});

it('does not turn an unknown cloud cost into known zero from an unrelated cluster', () => {
  const data = rollups();
  const group = data.buckets[1].groups['example:cluster-a'];
  group.spend = {};
  group.spend_known = false;
  data.buckets[1].groups.other = { ...group, spend_known: true, spend_partial: false };
  expect(usageTotal(data, end - hour, end).spendKnown).toBe(false);
});

it('uses local calendar boundaries rather than UTC labels or fixed 24-hour steps', () => {
  const left = new Date(2026, 2, 7, 18).getTime(),
    right = new Date(2026, 2, 10, 6).getTime();
  const days = usageDays(left, right);
  expect(days.map((day) => day.label.getDate())).toEqual([7, 8, 9, 10]);
  expect(days[0].start).toBe(left);
  expect(days.at(-1)?.end).toBe(right);
  expect(days[1].label.getHours()).toBe(0);
  expect(days.reduce((sum, day) => sum + day.end - day.start, 0)).toBe(right - left);
});

it('reads the period from old and new links, a week when none is named', () => {
  for (const value of ['', '7d', '72', '168', '3d', 'nonsense'])
    expect(readRange(value)).toBe('7d');
  expect(['24h', '24', '30d', 'month'].map(readRange)).toEqual(['24h', '24h', '30d', 'month']);
});

it('covers calendar days that include today, and every hour of today', () => {
  const now = new Date(2026, 0, 9, 14, 30).getTime();
  const week = periodSlots('7d', now);
  expect(week.map((day) => day.label.getDate())).toEqual([3, 4, 5, 6, 7, 8, 9]);
  expect(week[0].start).toBe(new Date(2026, 0, 3).getTime());
  expect(week.at(-1)!.end).toBe(now);
  expect(periodSlots('30d', now)).toHaveLength(30);
  const today = periodSlots('24h', now);
  expect(today).toHaveLength(24);
  expect(today[0].start).toBe(new Date(2026, 0, 9).getTime());
  expect(today[14].end).toBe(now);
  // Hours still to come have no length, so nothing can be counted in them.
  expect(today.slice(15).every((slot) => slot.end === slot.start)).toBe(true);
  const month = periodSlots('month', now);
  expect(month).toHaveLength(31);
  expect(month[0].start).toBe(new Date(2026, 0, 1).getTime());
  expect(month[8].end).toBe(now);
  expect(month.slice(9).every((slot) => slot.end === slot.start)).toBe(true);
});

it('takes last week from Monday and last month from its 1st, each to its own end', () => {
  // A Friday.
  const now = new Date(2026, 0, 9, 14, 30).getTime();
  expect(rangeStart('lastweek', now)).toBe(new Date(2025, 11, 29).getTime());
  expect(rangeEnd('lastweek', now)).toBe(new Date(2026, 0, 5).getTime());
  expect(rangeStart('lastmonth', now)).toBe(new Date(2025, 11, 1).getTime());
  expect(rangeEnd('lastmonth', now)).toBe(new Date(2026, 0, 1).getTime());
  expect(periodSlots('lastweek', now)).toHaveLength(7);
  expect(periodSlots('lastmonth', now)).toHaveLength(31);
  // This week goes on to Sunday, its days to come with no length.
  expect(rangeStart('week', now)).toBe(new Date(2026, 0, 5).getTime());
  const week = periodSlots('week', now);
  expect(week).toHaveLength(7);
  expect(week.filter((slot) => slot.end > slot.start)).toHaveLength(5);
  // On a Monday, and on a Sunday, last week is still the whole one before.
  const monday = new Date(2026, 0, 5, 0, 5).getTime();
  expect(rangeStart('lastweek', monday)).toBe(new Date(2025, 11, 29).getTime());
  const sunday = new Date(2026, 0, 11, 23).getTime();
  expect(rangeStart('lastweek', sunday)).toBe(new Date(2025, 11, 29).getTime());
  // The month before one with fewer days.
  const march = new Date(2026, 2, 31, 12).getTime();
  expect(rangeStart('lastmonth', march)).toBe(new Date(2026, 1, 1).getTime());
});

it('names the days nothing was recorded on, those that touch as one', () => {
  const now = new Date(2026, 0, 9, 14, 30).getTime();
  const slots = periodSlots('7d', now);
  const bucket = (day: number) => ({
    ...rollups().buckets[1],
    at: new Date(2026, 0, day, 9).toISOString(),
    end: new Date(2026, 0, day, 10).toISOString(),
  });
  const data = { ...rollups(), buckets: [bucket(3), bucket(6), bucket(8), bucket(9)] };
  expect(missingDays(data, slots).map(({ start, end }) => [start, end])).toEqual([
    [new Date(2026, 0, 4).getTime(), new Date(2026, 0, 6).getTime()],
    [new Date(2026, 0, 7).getTime(), new Date(2026, 0, 8).getTime()],
  ]);
});

it('asks for enough hours to reach the 1st, from its first hour to the 31st', () => {
  for (const [day, hours, asked] of [
    [1, 0, 2],
    [31, 23, 30 * 24 + 25],
  ]) {
    const now = new Date(2026, 0, day, hours, 30).getTime();
    expect(hoursSince(rangeStart('month', now), now)).toBe(asked);
  }
});

it('rounds the parts of a sum so that they add up to it', () => {
  expect(shares([69, 3.4, 27.6], 100)).toEqual([69, 3, 28]);
  expect(shares([100.6, 50.4], 151)).toEqual([101, 50]);
  // A little left unlisted is spread; nothing listed stays nothing.
  expect(shares([69, 3.5], 73)).toEqual([69, 4]);
  expect(shares([0, 0], 5)).toEqual([0, 0]);
});

it('collapses consecutive unrecorded days without merging measured or partly measured days', () => {
  const data = rollups();
  const days = usageDays(end - 30 * 24 * hour, end);
  for (const key of [undefined, 'example:cluster-a']) {
    const merged = mergeUnrecordedDays(days, data, key);
    expect(merged).toHaveLength(2);
    expect(merged[0].start).toBe(days[0].start);
    expect(merged[0].end).toBe(days.at(-1)!.start);
    expect(merged[1]).toEqual(days.at(-1));
    expect(usageTotal(data, merged[1].start, merged[1].end, key).observed).toBe(1800);
  }
  // The table shows the merged span and the measured day.
  expect(table(view(data, { range: '30d' }))).toHaveLength(4);
});

describe.each(['en', 'zh-CN'] as const)('cost in %s', (locale) => {
  it('leads with one large sum per currency, most spent first, and never adds them', () => {
    setLocale(locale);
    const html = view(rollups());
    expect(html.querySelectorAll('.answer')).toHaveLength(1);
    expect(answer(html)).toEqual([money(3, 'EUR'), money(1, 'USD')]);
    // Chinese needs its own spaces around 和 next to the large figures.
    expect(html.querySelector('.cost-answer')!.textContent!.replaceAll('\u00a0', ' ')).toContain(
      locale === 'en' ? ' and ' : ' 和 ',
    );
    // Two hours are recorded, so the sum is of those and not of a week.
    const date = formatDate(end, { month: 'short', day: 'numeric' });
    expect(html.querySelector('.cost-when')!.textContent).toBe(t('usage.since', { date }));
    const week = view(recorded({ 'example:runpod': { spend: { USD: 20 } } }));
    expect(week.querySelector('.cost-when')!.textContent).toBe(t('usage.inDays', { count: 7 }));
    expect(html.textContent).not.toContain(money(4, 'USD'));
    // The bars and the table keep that order, and each chart holds one currency.
    expect(
      [...html.querySelectorAll('.bars-plot')].map((plot) => plot.getAttribute('aria-label')),
    ).toEqual(['EUR', 'USD'].map((currency) => t('usage.costPerDay', { currency })));
    expect(table(html)[0].slice(1, 3)).toEqual(['EUR', 'USD']);
    const flipped = rollups();
    flipped.buckets[1].groups['example:cluster-a'].spend = { USD: 3, EUR: 1 };
    expect(answer(view(flipped))[0]).toBe(money(3, 'USD'));
  });

  it('says what runs now by the hour, and that every figure is an estimate', () => {
    setLocale(locale);
    const line = view(rollups()).querySelector('.cost-lead')!.textContent!;
    for (const [value, currency] of [
      [0.4, 'EUR'],
      [1.04, 'USD'],
    ] as const)
      expect(line).toContain(money(value, currency));
    expect(line).toContain(t('usage.estimate'));
    const ctx = context();
    ctx.data.summary.spend = { applies: true, rates: {}, priced: 0, unpriced: [] };
    expect(view(rollups(), { ctx }).textContent).toContain(t('usage.nowNone'));
    ctx.data.summary.spend.unpriced = structuredClone(demo.summary.spend!.unpriced);
    expect(view(rollups(), { ctx }).textContent).toContain(t('usage.nowUnknown'));
  });

  it('marks a partial period and names what did not answer, else says time is missing', () => {
    setLocale(locale);
    const html = view(rollups());
    // The name stays whole at the end of a line.
    expect(html.querySelector('.partial-note a')!.textContent).toContain('RunPod\u00a0secondary');
    const ctx = context();
    ctx.data.summary.unmeasured = [];
    ctx.data.summary.spend!.unpriced = [];
    for (const item of ctx.data.instances) item.hourly_cost ??= 0;
    expect(view(rollups(), { ctx }).querySelector('.partial-note')!.textContent).toBe(
      t('usage.gapNote'),
    );
    // Recorded throughout, nothing priced is missing: no plus, no note.
    const whole = view(recorded({ 'example:runpod': { spend: { USD: 20 } } }), { ctx });
    expect(whole.querySelector('.partial-note')).toBeNull();
    expect(answer(whole)).toEqual([money(20, 'USD')]);
  });

  it('says of a period that is over and has no record from when there is one', () => {
    setLocale(locale);
    const data = recorded({ 'example:runpod': { spend: { USD: 20 } } }, 1);
    const html = view(data, { range: 'lastmonth' });
    const lead = html.querySelector('.cost-lead')!;
    const day = formatDate(new Date(data.buckets[0].at), { month: 'short', day: 'numeric' });
    expect(lead.textContent).toContain(t('usage.recordStarts', { date: day }));
    // Nothing of today is said of it: no bars, no money and no list of machines.
    expect(html.querySelectorAll('.bars, .spend-row, .cost-use, .partial-note')).toHaveLength(0);
    // Without any record at all it says only that.
    const none = view({ ...data, buckets: [] }, { range: 'lastmonth' });
    expect(none.querySelector('.cost-lead')!.textContent).toContain(t('usage.noRecordHint'));
  });

  it('draws a day without data as missing, not as zero', () => {
    setLocale(locale);
    const chart = view(rollups()).querySelector('.bars')!;
    const marks = [...chart.querySelectorAll('[role="img"]')];
    expect(marks).toHaveLength(7);
    for (const mark of marks.slice(0, 6)) {
      expect(mark.getAttribute('aria-label')).toContain(t('chart.noData'));
      expect(mark.querySelector('i')).toBeNull();
    }
    // A part carries no "+": its name says that time is missing.
    expect(marks[6].getAttribute('aria-label')).toBe(
      `${t('usage.partly', { name: t('chart.range.day') })}: ${money(3, 'EUR')}`,
    );
    expect(chart.querySelector('.bars-gap')!.textContent).toBe(t('chart.noData'));
    // A recorded day that cost nothing is a bar at zero.
    const zero = view(recorded({ 'example:runpod': { spend: { USD: 20 } } })).querySelector(
      '.bars [role="img"]',
    )!;
    expect(zero.getAttribute('aria-label')).not.toContain(t('chart.noData'));
    expect(zero.querySelector('i')!.style.height).toBe('0%');
  });

  it('lists what it went on, dearest first, with the hours and what runs now', () => {
    setLocale(locale);
    const html = view(paidAndFree());
    const got = rows(section(html, t('usage.wentOn')));
    // What cost money, one currency after another, then what has no price. A cluster that
    // costs nothing is not on the bill; its hours stand under GPU use. A machine read over SSH
    // without a price is listed, since it runs.
    expect(got.map((row) => row[0])).toEqual([
      'RunPod',
      'Lab workstation',
      'Lab server',
      'Example EC2',
    ]);
    // Rows are parts of the total, to the cent, and carry no "+".
    expect(got.map((row) => row[2])).toEqual([
      money(173.4, 'USD'),
      money(66.6, 'EUR'),
      t('usage.noPrice'),
      t('usage.noPrice'),
    ]);
    expect(got[0][1]).toBe(`${unit('285.0')} · ${t('usage.runningNow', { count: 2 })}`);
    // Money that buys nothing right now is said where the money is.
    expect(got[1][1]).toBe(
      `${unit('166.0')} · ${t('usage.runningNow', { count: 2 })} · ${t('usage.idleCount', { count: 1 })}`,
    );
  });

  it('says of each running machine only what is known', () => {
    setLocale(locale);
    const ctx = context();
    const html = view(paidAndFree(), { ctx });
    const facts = (name: string) =>
      machineRow(html, name)!.querySelector('.item-what')!.textContent!;
    expect(facts('sd-inference')).toContain(t('usage.hourlyRate', { price: money(0.69, 'USD') }));
    // Seen running, start unknown to the provider: it may be longer.
    expect(facts('batch-inference')).toMatch(
      new RegExp(t('usage.seenRunning', { duration: '.+' })),
    );
    // Added by hand: a price, and no start.
    expect(facts('dev-box')).toContain(t('usage.startUnknown'));
    expect(facts('node-console')).toBe(`4 × A100 80GB · ${t('usage.noPrice')}`);
    // Stopped, unknown and disabled machines are not running now.
    expect(machineRow(html, 'build-box')).toBeUndefined();
    const pod = ctx.data.instances.find((item) => item.name === 'sd-inference')!;
    pod.state = 'unknown';
    expect(machineRow(view(paidAndFree(), { ctx }), 'sd-inference')).toBeUndefined();
    ctx.data.sources.find((item) => item.id === pod.source_id)!.enabled = false;
    expect(machineRow(view(paidAndFree(), { ctx }), 'batch-inference')).toBeUndefined();
  });

  it('splits a platform over its machines so that the rows add up to its total', () => {
    setLocale(locale);
    const ctx = context();
    const item = (name: string) => ctx.data.instances.find((each) => each.name === name)!;
    const ago = (hours: number) => new Date(end - hours * hour).toISOString();
    item('sd-inference').started_at = ago(100);
    item('batch-inference').started_at = null;
    item('batch-inference').seen_running_since = ago(10);
    const parts = (html: HTMLElement, platform: string) =>
      [...section(html, t('usage.wentOn')).querySelectorAll('.spend-list > li')]
        .find((row) => row.querySelector('strong')!.textContent === platform)!
        .querySelectorAll('.spend-machines .item');
    const read = (html: HTMLElement, platform: string) =>
      [...parts(html, platform)].map((row) => [
        row.querySelector('.item-open > span')!.textContent,
        row.querySelector('.item-end')!.textContent,
      ]);
    const paid = (values: Record<string, Partial<Sample>>) => view(recorded(values), { ctx });
    // $69 and $3.50 for the two that run; the other $27.50 went to no machine that is known.
    const html = paid({ 'example:runpod': { spend: { USD: 100 } } });
    expect(read(html, 'RunPod')).toEqual([
      ['sd-inference', money(69, 'USD')],
      ['batch-inference', money(3.5, 'USD')],
      [t('usage.unexplained'), money(27.5, 'USD')],
    ]);
    // Never more than was recorded, and a few cents between readings are not a machine.
    const less = paid({ 'example:runpod': { spend: { USD: 73 } } });
    expect(read(less, 'RunPod').map(([name]) => name)).toEqual(['sd-inference', 'batch-inference']);
    // One whose start nobody knows takes what is left, up to its price for the recorded time.
    const box = paid({ 'platform:lab workstation': { spend: { EUR: 20 } } });
    expect(read(box, 'Lab workstation')).toEqual([
      ['dev-box', money(20, 'EUR')],
      ['node-console', ''],
    ]);
  });

  it('names the running machines that no sum contains', () => {
    setLocale(locale);
    const said = (props?: Props) =>
      view(paidAndFree(), props).querySelector('.cost-lead')!.textContent!;
    const ctx = context();
    const names = ctx.data.instances
      .filter((item) =>
        ctx.data.summary.spend!.unpriced.some(({ subject }) => subject.id === item.id),
      )
      .map((item) => item.name);
    expect(names.length).toBeGreaterThan(0);
    // A price of 0 is a price: such a machine costs nothing, and is not named.
    for (const name of names) expect(said()).toContain(name);
    for (const item of ctx.data.instances) item.hourly_cost ??= 0;
    for (const name of names) expect(said({ ctx })).not.toContain(name);
  });

  it('says what the GPU-hours leave out: unread machines, nodes, and who started what', () => {
    setLocale(locale);
    const ctx = context();
    const history = { rollups: paidAndFree(), breakdowns: breakdowns() };
    ctx.data.summary.spend = { applies: false, rates: {}, priced: 0, unpriced: [] };
    const running = ctx.data.instances.filter((item) => item.state === 'running');
    const rented = running.find((item) => !item.manual && item.metrics_scope !== 'host_visible')!;
    const node = running.find((item) => item !== rented)!;
    ctx.data.instances = [
      rented,
      {
        ...node,
        manual: true,
        same_node: { cluster_name: 'Cluster B', name: 'b-gpu-01' } as never,
      },
    ];
    ctx.data.summary.unmeasured = [
      {
        subject: { kind: 'instance', id: rented.id, name: rented.name },
        reason: { code: 'summary_gpu_unread' },
      },
    ];
    const said = view(undefined, { ctx, history }).textContent!.replaceAll('\u00a0', ' ');
    const plain = (text: string) => text.replaceAll('\u00a0', ' ');
    expect(said).toContain(plain(t('usage.hoursUnknown', { names: rented.name })));
    expect(said).toContain(plain(t('usage.hoursNode', { name: node.name, cluster: 'Cluster B' })));
    expect(said).toContain(plain(t('usage.startedBy')));
    ctx.data.instances = [];
    ctx.data.summary.unmeasured = [];
    expect(view(undefined, { ctx, history }).textContent).not.toContain(t('usage.startedBy'));
  });

  it('draws like currencies on one scale, so that no smaller sum looks larger', () => {
    setLocale(locale);
    const heights = (usd: number, other: number) =>
      [
        ...view(
          recorded({ 'example:runpod': { spend: { USD: usd, EUR: other } } }),
        ).querySelectorAll('.bars-plot'),
      ].map((plot) => {
        const bars = [...plot.querySelectorAll<HTMLElement>('[style*="height"]')];
        const tallest = Math.max(...bars.map((bar) => parseFloat(bar.style.height)));
        const chart = plot.closest<HTMLElement>('.bars')!;
        return tallest * Number(chart.style.getPropertyValue('--share'));
      });
    for (const [usd, other] of [
      [36, 9],
      [16, 12],
      [9, 9],
      [100, 9],
    ]) {
      const [first, second] = heights(usd, other);
      expect(second / first).toBeCloseTo(other / usd, 5);
    }
    // A sum in small units, as yen are, would leave the other flat: that one keeps its own scale.
    expect(Math.min(...heights(20, 9000))).toBeGreaterThan(25);
  });

  it('compares with the same span of the days before, only where it was recorded', () => {
    setLocale(locale);
    const line = (props: Props) =>
      view(recorded({ 'example:runpod': { spend: { USD: 20 } } }), props).querySelector(
        '.cost-lead',
      )!.textContent!;
    const spent = recorded({ 'example:runpod': { spend: { USD: 20 } } }, 14);
    // The seven days before this week, up to this hour of the last one: today is not over.
    const midnight = new Date(spent.buckets.at(-1)!.end);
    midnight.setHours(0, 0, 0, 0);
    midnight.setDate(midnight.getDate() - 6);
    const elapsed = Date.parse(spent.end) - +midnight;
    const until = +midnight - 7 * 86400000 + elapsed;
    const earlier = spent.buckets.filter((bucket) => Date.parse(bucket.end) <= +midnight);
    earlier.filter((bucket) => Date.parse(bucket.end) <= until).at(-1)!.groups[
      'example:runpod'
    ].spend = { USD: 8 };
    // What came later in those days is not compared with.
    const late = earlier.filter((bucket) => Date.parse(bucket.at) >= until).at(-1);
    if (late) late.groups['example:runpod'].spend = { USD: 90 };
    // Chinese writes its dates out, as everywhere else in the app.
    const last = unbroken(formatDate(new Date(until - 1), { month: 'short', day: 'numeric' }));
    const spend = t('usage.up', { spent: money(8, 'USD'), percent: 150 });
    const said = t('usage.beforeDays', { count: 7, date: last, spend });
    expect(line({ longer: { range: '7d', rollups: spent } })).toContain(said);
    expect(line({ longer: { range: '30d', rollups: spent } })).not.toContain(said);
    // A few cents more or less are no change.
    const alike = structuredClone(spent);
    alike.buckets.filter((bucket) => Date.parse(bucket.end) <= until).at(-1)!.groups[
      'example:runpod'
    ].spend = { USD: 19.8 };
    expect(line({ longer: { range: '7d', rollups: alike } })).toContain(
      t('usage.same', { spent: money(19.8, 'USD') }),
    );
    const short = { ...spent, buckets: spent.buckets.slice(-8 * 24) };
    expect(line({ longer: { range: '7d', rollups: short } })).not.toContain(
      money(8, 'USD').slice(1),
    );
    // Less only because some hours were not read is no saving: the sum stands without it.
    const unread = structuredClone(spent);
    for (const bucket of unread.buckets) {
      bucket.groups['example:runpod'].spend = { USD: 1 };
      if (Date.parse(bucket.at) < +midnight || new Date(bucket.at).getDate() % 2) continue;
      if (new Date(bucket.at).getHours() > 4) continue;
      bucket.observed_seconds = 0;
      bucket.groups['example:runpod'].spend = {};
    }
    const compared = view(unread, { longer: { range: '7d', rollups: unread } });
    expect(compared.querySelector('.cost-lead')!.textContent).toContain(
      t('usage.beforeDays', {
        count: 7,
        date: last,
        spend: money(Math.round(elapsed / hour), 'USD'),
      }),
    );
    // A record that begins inside the period says why nothing is compared.
    const begun = view(rollups(), { longer: { range: '7d', rollups: rollups() } });
    const date = formatDate(end, { month: 'short', day: 'numeric' });
    expect(begun.querySelector('.cost-lead')!.textContent).toContain(t('usage.noBefore', { date }));
  });

  it('sums this month from the 1st, and compares it with last month by the same point', () => {
    setLocale(locale);
    const until = new Date(2026, 1, 3, 12).getTime();
    const spent = (days: number) =>
      recorded({ 'example:runpod': { spend: { USD: 20 } } }, days, until);
    const longer = spent(40);
    const january = (day: number, at: number) =>
      longer.buckets.find((bucket) => Date.parse(bucket.at) === +new Date(2026, 0, day, at))!;
    january(2, 9).groups['example:runpod'].spend = { USD: 8 };
    // Later than this point last month: not compared with.
    january(20, 9).groups['example:runpod'].spend = { USD: 90 };
    const html = (data?: UsageRollups) =>
      view(spent(40), { range: 'month', longer: data && { range: 'month', rollups: data } });
    const line = (data?: UsageRollups) => html(data).querySelector('.cost-lead')!;
    expect(html().querySelector('.cost-when')!.textContent).toBe(t('usage.inMonth'));
    expect(answer(html())).toEqual([money(20, 'USD')]);
    // A bar a day, those to come with no figure, and the 1st and every seventh day named.
    expect(html().querySelectorAll('.bars [role="img"]')).toHaveLength(3);
    const spend = t('usage.up', { spent: money(8, 'USD'), percent: 150 });
    const said = t('usage.beforeMonth', { spend });
    expect(line(longer).textContent).toContain(said);
    // Last month hardly recorded: nothing is said of it.
    expect(line(spent(20)).textContent).not.toContain(said.slice(0, 4));
  });

  it('sets this week against last week by the same point, and last week against all of the one before', () => {
    setLocale(locale);
    // Friday noon: this week began on January 5.
    const until = new Date(2026, 0, 9, 12).getTime();
    const data = recorded({ 'example:runpod': { spend: { USD: 20 } } }, 30, until);
    for (const bucket of data.buckets) bucket.groups['example:runpod'].spend = {};
    const spend = (day: Date, amount: number) => {
      data.buckets.find((bucket) => Date.parse(bucket.at) === +day)!.groups[
        'example:runpod'
      ].spend = { USD: amount };
    };
    spend(new Date(2026, 0, 6, 9), 5);
    spend(new Date(2025, 11, 30, 9), 7);
    // Saturday: later than this point last week, and part of all of last week.
    spend(new Date(2026, 0, 3, 9), 30);
    spend(new Date(2025, 11, 27, 9), 11);
    const lead = (range: Range) =>
      view(data, {
        range,
        history: { range, rollups: data },
        longer: { range, rollups: data },
      }).querySelector('.cost-lead')!;
    expect(answer(lead('week'))).toEqual([money(5, 'USD')]);
    const less = t('usage.down', { spent: money(7, 'USD'), percent: 29 });
    expect(lead('week').textContent).toContain(t('usage.beforeWeek', { spend: less }));
    expect(answer(lead('lastweek'))).toEqual([money(37, 'USD')]);
    // Over New Year the years are said, written as every other date is.
    expect(
      lead('lastweek').querySelector('.cost-when')!.textContent!.replace(/\s/g, ' '),
    ).toContain(locale === 'en' ? 'Dec 29, 2025 – Jan 4, 2026' : '2025年12月29日 – 2026年1月4日');
    expect(lead('lastweek').textContent).toContain(
      t('usage.weekBefore', {
        spend: t('usage.up.over', {
          spent: money(11, 'USD'),
          percent: 236,
          period: midSentence(t('usage.lastWeek')),
        }),
      }),
    );
  });

  it('names a machine nobody gets into, which costs all the same, but not in a past week', () => {
    setLocale(locale);
    const ctx = context();
    const machine = ctx.data.instances.find((item) => item.ssh_status === 'error')!;
    const text = (range: Range) =>
      view(recorded({ 'example:runpod': { spend: { USD: 20 } } }), { ctx, range }).textContent!;
    const costs = t('overview.need.costs', {
      price: money(machine.hourly_cost!, machine.currency!),
    });
    expect(text('7d')).toContain(costs);
    expect(text('lastweek')).not.toContain(costs);
  });

  it('compares the 31st with all of a shorter month before', () => {
    setLocale(locale);
    const until = new Date(2026, 2, 31, 12).getTime();
    const data = recorded({ 'example:runpod': { spend: { USD: 20 } } }, 62, until);
    const last = data.buckets.find(
      (bucket) => Date.parse(bucket.at) === +new Date(2026, 1, 28, 23),
    )!;
    last.groups['example:runpod'].spend = { USD: 9 };
    const line = view(data, {
      range: 'month',
      longer: { range: 'month', rollups: data },
    }).querySelector('.cost-lead')!;
    const spend = t('usage.up', { spent: money(9, 'USD'), percent: 122 });
    expect(line.textContent).toContain(t('usage.beforeMonth', { spend }));
  });

  it('lists ended machines with their hours, and last the hours no machine explains', () => {
    setLocale(locale);
    const ctx = context();
    const running = ctx.data.instances.find((item) => item.name === 'gpu-eval')!;
    const machine = {
      name: 'old-eval',
      group: 'example:ec2',
      gpu_type: 'A10G',
      gpu_count: 1,
      last: new Date(end - 2 * hour).toISOString(),
    };
    const hours = (values: Record<string, number>) =>
      recorded(
        Object.fromEntries(
          Object.entries(values).map(([key, gpu_hours]) => [
            key,
            { gpu_hours, spend: {}, spend_known: false },
          ]),
        ),
      );
    const read = (total: number, each: Record<string, number>) => {
      const history = {
        rollups: recorded({ 'example:ec2': { gpu_hours: total } }),
        breakdowns: {
          ...breakdowns(),
          machine: { ...hours(each), machines: { gone: machine } },
        },
      };
      const row = [
        ...view(history.rollups, { ctx, history }).querySelectorAll('.spend-list > li'),
      ].find((item) => item.querySelector('strong')!.textContent === 'Example EC2')!;
      return [...row.querySelectorAll('.spend-machines .item-open')].map((line) => [
        line.querySelector('span')!.textContent,
        line.querySelector('.item-what')!.textContent,
      ]);
    };
    const got = read(10, { [running.id]: 6.04, gone: 3 });
    expect(got.map(([name]) => name)).toEqual(['gpu-eval', 'old-eval', t('usage.unexplained')]);
    // In tenths, as the row's ten hours are, and adding up to them.
    expect(got[0][1]).toContain(unit('6.0'));
    expect(got[1][1]).toContain(unit('3.0'));
    expect(got[1][1]).toContain(t('usage.endedOn', { date: formatDate(end - 2 * hour, short) }));
    expect(got[2][1]).toBe(unit('1.0'));
    // All explained: no last line.
    expect(read(9, { [running.id]: 6, gone: 3 })).toHaveLength(2);
    // Still listed by the provider, in no known state: not said to have ended.
    ctx.data.instances.push({ ...running, id: 'gone', name: 'old-eval', state: 'unknown' });
    expect(read(9, { [running.id]: 6, gone: 3 })[1][1]).toContain(t('machine.stateUnknown'));
  });

  it('leads with GPU-hours, without money, when nothing has a price', () => {
    setLocale(locale);
    const data = recorded({ 'example:cluster-a': { gpu_hours: 3053.4, gpu_partial: true } });
    const html = view(data, { ctx: free() });
    expect(answer(html)).toEqual([(3053).toLocaleString(locale)]);
    expect(html.querySelector('.cost-when')!.textContent).toBe(t('usage.hoursDays', { count: 7 }));
    expect(html.textContent).not.toContain(t('usage.estimate'));
    expect(html.querySelector('.bars-plot')!.getAttribute('aria-label')).toBe(
      t('usage.hoursPerDay'),
    );
    expect(table(html)[0]).toEqual([t('usage.col.day'), t('usage.gpuHours')]);
  });

  it('formats GPU-hours concisely and keeps the unmeasured unknown', () => {
    setLocale(locale);
    for (const [value, text] of [
      // In tenths however many there are, as every other list of the same hours is.
      [2.34, '2.3'],
      [2.39, '2.4'],
      [166 - 1e-12, '166.0'],
      [499.5, '499.5'],
      [2400.09, (2400.1).toLocaleString(locale)],
    ] as const) {
      const html = view(recorded({ 'example:cluster-a': { gpu_hours: value } }), { ctx: free() });
      expect(rows(html)[0][3]).toBe(unit(text));
    }
    const none = view(
      recorded({ 'example:cluster-a': { gpu_hours: null, gpu_observed_seconds: 0 } }),
      { ctx: free() },
    );
    expect(rows(none)[0][3]).toBe(t('status.unknown'));
    expect(none.querySelector('.cost-lead .figure')!.textContent).toContain(t('status.unknown'));
  });

  it('says when there is no history, nothing spent, or no known price', () => {
    setLocale(locale);
    const first = view({ ...rollups(), buckets: [] });
    expect(first.querySelector('.cost-lead .figure')!.textContent).toBe(t('usage.noHistory'));
    expect(first.querySelector('.bars')).toBeNull();
    expect(first.querySelector('.cost-daily')).toBeNull();
    const ctx = context();
    ctx.data.summary.spend = { applies: true, rates: {}, priced: 0, unpriced: [] };
    const data = rollups();
    data.buckets[1].groups['example:cluster-a'].spend = {};
    expect(view(data, { ctx }).querySelector('.cost-lead .figure')!.textContent).toContain(
      t('usage.noSpend'),
    );
    data.buckets[1].groups['example:cluster-a'].spend_known = false;
    expect(view(data, { ctx }).querySelector('.cost-lead .figure')!.textContent).toContain(
      t('status.unknown'),
    );
  });

  it('shows nothing that would change its order while the first history loads', () => {
    setLocale(locale);
    const loading = view(undefined);
    expect(loading.querySelector('[role="status"]')!.textContent).toBe(t('chart.loading'));
    expect(loading.querySelector('.answer, .spend-list, p.meta')).toBeNull();
    // A failed history settles it: what runs now is still known.
    const failed = view(undefined, { notice: <p>offline</p> });
    expect(failed.querySelector('[role="status"]')).toBeNull();
    expect(failed.textContent).toContain(t('usage.estimate'));
    expect(rows(failed).map((row) => row[0])).toEqual([
      'RunPod',
      'Lab workstation',
      'Lab server',
      'Example EC2',
    ]);
  });

  it('keeps the daily figures folded, each cell saying what it lacks', () => {
    setLocale(locale);
    const html = view(rollups());
    const fold = html.querySelector<HTMLDetailsElement>('.cost-daily')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe(t('usage.daily'));
    const got = table(html);
    expect(got[0]).toEqual([t('usage.col.day'), 'EUR', 'USD', t('usage.gpuHours')]);
    // The six days before recording began are one row, and unknown rather than zero.
    expect(got).toHaveLength(4);
    expect(got[1].slice(1)).toEqual([t('chart.noData'), t('chart.noData'), t('chart.noData')]);
    expect(got[1][0]).toContain(' – ');
    expect(got[2].slice(1)).toEqual([money(3, 'EUR'), money(1, 'USD'), '2.0']);
    expect(got[3]).toEqual([t('usage.col.total'), money(3, 'EUR'), money(1, 'USD'), '2.0']);
    // How much of a day was read stands beside it.
    expect(fold.querySelector('tbody tr:last-child th small')!.textContent).toContain('%');
  });

  it('treats microsecond timestamp truncation as full coverage', () => {
    setLocale(locale);
    const data = recorded({ 'example:cluster-a': { gpu_hours: 1 } });
    const last = data.buckets.at(-1)!;
    last.observed_seconds = 3599.999656;
    last.groups['example:cluster-a'].observed_seconds = 3599.999656;
    const html = view(data, { ctx: free() });
    expect(html.querySelectorAll('.cost-daily th small')).toHaveLength(0);
    expect(html.querySelector('.bars-gap')).toBeNull();
  });

  it('rounds spend to the nearest cent and gives removed platforms a readable name', () => {
    setLocale(locale);
    const data = rollups();
    const group = data.buckets[1].groups['example:cluster-a'];
    group.spend = { USD: 1.239 };
    data.buckets[1].groups = { 'platform:lab workstation': group };
    const ctx = context();
    ctx.groups = ctx.groups.filter((item) => item.key !== 'platform:lab workstation');
    ctx.data.instances = [];
    const html = view(data, { ctx });
    expect(rows(html)[0][0]).toBe(t('usage.removedGroup', { name: 'lab workstation' }));
    expect(rows(html)[0][2]).toBe(money(1.24, 'USD'));
    expect(table(html).at(-1)).toContain(money(1.24, 'USD'));
    expect(html.textContent).not.toContain('platform:');
    expect(money(1.239, 'USD')).toBe(money(1.24, 'USD'));
    expect(money(1.239, 'invalid', true)).toBe('invalid 1.23');
  });

  it('ranks GPU-hours by login, dropping the unused and keeping the unmeasured', () => {
    setLocale(locale);
    const html = view(paidAndFree(), {
      history: { rollups: paidAndFree(), breakdowns: breakdowns() },
    });
    expect(logins(html)).toEqual([
      ['Cluster B · alice', '12.0'],
      ['Cluster A · alice', '8.0'],
      ['RunPod', '3.0'],
      ['Cluster A · bob', '2.5'],
      ['Cluster C · alice', t('status.unknown')],
    ]);
    // No scheduler reported an account: the second grouping is not offered.
    expect(html.querySelector('.cost-by [role="tab"]')).toBeNull();
    expect(view(paidAndFree()).querySelector('.cost-by')).toBeNull();
  });

  it('offers accounts only when the period has them, and keeps the choice in the link', async () => {
    setLocale(locale);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const data = breakdowns({
      'example:cluster-b/vision-lab': { gpu_hours: 8 },
      'example:cluster-a/demo-lab': { gpu_hours: 6.5, gpu_partial: true },
    });
    const host = document.createElement('div'),
      root = createRoot(host);
    const ctx = context();
    const render = () =>
      act(async () =>
        root.render(
          <CostView ctx={ctx} range="7d" history={{ rollups: paidAndFree(), breakdowns: data }} />,
        ),
      );
    try {
      await render();
      const tabs = () => [...host.querySelectorAll<HTMLElement>('.cost-by [role="tab"]')];
      expect(tabs().map((tab) => tab.textContent)).toEqual([
        t('connection.path'),
        t('job.account'),
      ]);
      await act(async () => tabs()[1].click());
      expect(window.location.hash).toContain('by=account');
      expect(logins(host)).toEqual([
        // What machines ran, which no account is charged for.
        [t('usage.noAccount'), (1636.5).toLocaleString(locale)],
        ['Cluster B · vision-lab', '8.0'],
        ['Cluster A · demo-lab', '6.5'],
      ]);
      // A link that asks for accounts falls back to logins when there are none.
      data.account = recorded({});
      await render();
      expect(tabs()).toHaveLength(0);
      expect(logins(host)).toHaveLength(5);
      await act(async () => setRouteParams({ by: null }));
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('says what will appear and offers to add a connection when there is none', async () => {
    setLocale(locale);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.mocked(api).mockResolvedValue({ hosts: [] });
    const ctx = context();
    ctx.data.sources = [];
    ctx.data.instances = [];
    const host = document.createElement('div'),
      root = createRoot(host);
    try {
      await act(async () => root.render(<UsagePage ctx={ctx} />));
      expect(host.textContent).toContain(t('setup.none.cost'));
      // It asks for the hosts to suggest, not for a history.
      expect(
        vi.mocked(api).mock.calls.filter(([path]) => path !== '/ssh/hosts?demo=false'),
      ).toEqual([]);
      await act(async () => host.querySelector('button')!.click());
      expect(ctx.configure).toHaveBeenCalledOnce();
      // A read-only view cannot add one.
      await act(async () => root.render(<UsagePage ctx={{ ...ctx, readOnly: true }} />));
      expect(host.querySelector('button')).toBeNull();
      expect(host.textContent).toContain(t('setup.none.cost'));
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each([
    ['', '7d', 168],
    ['?range=24', '24h', 24],
    ['?range=3d', '7d', 168],
    ['?range=30d', '30d', 720],
    // From Monday the 5th, and from the 1st, to the 9th at half past two.
    ['?range=week', 'week', 4 * 24 + 16],
    ['?range=month', 'month', 8 * 24 + 16],
  ] as const)('asks once for the period of the link "%s"', async (query, range, hours) => {
    setLocale(locale);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 9, 14, 30));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    window.history.replaceState(null, '', `/#/usage${query}`);
    vi.mocked(api).mockResolvedValue({ rollups: rollups() });
    const host = document.createElement('div'),
      root = createRoot(host);
    const ctx = context();
    try {
      await act(async () => root.render(<UsagePage ctx={ctx} />));
      // Then once for the period before it, where the service reaches back that far.
      const before = { week: new Date(2025, 11, 22), month: new Date(2025, 11, 1) }[
        range as string
      ];
      const back = before ? hoursSince(before.getTime(), end) : hours * 2;
      const asked = [
        `/history?hours=${hours}&rollup=1&breakdown=1&chart=1&demo=false`,
        ...(range === '30d' ? [] : [`/history?hours=${back}&rollup=1&demo=false`]),
      ];
      expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual(asked);
      // One switch for the whole page, outside any card.
      const chips = [...host.querySelectorAll('.cost-period [role="tab"]')];
      expect(chips.map((chip) => chip.textContent)).toEqual([
        t('chart.range.day'),
        t('chart.range.week'),
        t('usage.thisWeek'),
        t('usage.lastWeek'),
        t('usage.thisMonth'),
        t('usage.lastMonth'),
        // No longer offered, and still named where an older link asks for it.
        ...(range === '30d' ? [t('usage.month')] : []),
      ]);
      expect(chips.findIndex((chip) => chip.getAttribute('aria-selected') === 'true')).toBe(
        ['24h', '7d', 'week', 'lastweek', 'month', 'lastmonth', '30d'].indexOf(range),
      );
      expect(host.querySelector('.panel .panel, .panel .cost-period')).toBeNull();
      // A new collection asks again.
      ctx.data.history = [{ ...ctx.data.history.at(-1)!, at: new Date(end).toISOString() }];
      await act(async () => root.render(<UsagePage ctx={ctx} />));
      expect(api).toHaveBeenCalledTimes(asked.length + 1);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
    }
  });

  it('keeps the period in the link, ignores late answers, retries and opens machines', async () => {
    setLocale(locale);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    window.history.replaceState(null, '', '/?demo=true#/usage');
    const ctx = context();
    let resolveOld!: (value: unknown) => void;
    const old = new Promise((resolve) => {
      resolveOld = resolve;
    });
    vi.mocked(api).mockImplementation((path) =>
      path.includes('hours=168') ? old : Promise.reject(new Error('offline')),
    );
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const tabs = () => host.querySelectorAll<HTMLButtonElement>('.cost-period [role="tab"]');
    try {
      await act(async () => root.render(<UsagePage ctx={ctx} />));
      expect(host.textContent).toContain(t('chart.loading'));
      await act(async () => tabs()[4].click());
      expect(window.location.hash).toContain('range=month');
      await act(async () => resolveOld({ rollups: rollups() }));
      expect(host.textContent).toContain(t('chart.failed'));
      expect(host.querySelector('.bars')).toBeNull();
      vi.mocked(api).mockResolvedValue({ rollups: paidAndFree() });
      await act(async () =>
        [...host.querySelectorAll('button')]
          .find((button) => button.textContent === t('usage.retry'))!
          .click(),
      );
      expect(host.querySelector('.bars')).not.toBeNull();
      // Pressing a platform opens its machines; a machine opens its panel.
      await act(async () => host.querySelector<HTMLElement>('summary')!.click());
      const machine = host.querySelector<HTMLButtonElement>('.spend-machines button')!;
      expect(machine.dataset.detailKey).toBe('instance');
      await act(async () => machine.click());
      expect(ctx.openInstance).toHaveBeenCalledOnce();
      await act(async () => setRouteParams({ range: '24h' }));
      expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
      expect(vi.mocked(api).mock.calls.some(([path]) => path.includes('hours=24&rollup=1'))).toBe(
        true,
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('keeps the words of the figures on screen while another period loads', () => {
    setLocale(locale);
    const html = view(undefined, {
      range: '30d',
      history: { rollups: recorded({ 'example:runpod': { spend: { USD: 20 } } }), range: '7d' },
      busy: true,
    });
    expect(html.querySelector('.cost-when')!.textContent).toBe(t('usage.inDays', { count: 7 }));
    expect(html.querySelector('.cost-lead')!.getAttribute('aria-busy')).toBe('true');
  });

  it('draws GPU use over the period and offers the way back from an older window', () => {
    setLocale(locale);
    const chart = chartFixture(
      [
        {
          at: new Date(end - hour).toISOString(),
          gpu_utilization: 80,
          allocated_gpus: 4,
          coverage_count: 1,
        },
      ],
      new Date(end).toISOString(),
    );
    chart.bucket_seconds = 3600;
    const use = (props: Props) =>
      section(
        view(rollups(), { history: { rollups: rollups(), chart }, ...props }),
        t('usage.machineUse'),
      );
    const live = use({ range: '24h' });
    expect(live.querySelector('.chart-readout')!.textContent).toBe(
      t('chart.busyAverage', { value: '80%' }),
    );
    expect(live.querySelector('.cost-window')).toBeNull();
    expect(use({ end: chart.end }).querySelector('.cost-window button')!.textContent).toBe(
      t('chart.latest'),
    );
  });
});

it('scales ranked values to the largest row, and leaves zero or unknown tracks empty', () => {
  const widths = (values: (number | null)[]) =>
    [
      ...dom(
        renderToStaticMarkup(
          <RankedBars
            items={values.map((value, index) => ({
              key: String(index),
              label: String(index),
              value,
            }))}
          />,
        ),
      ).querySelectorAll<HTMLElement>('.ranked-track i'),
    ].map((bar) => bar.style.width);
  expect(widths([0.4, 0.2])).toEqual(['100%', '50%']);
  expect(widths([0, null])).toEqual(['0%', '0%']);
});

it('ranks the top eight plus a partial Other, and says unknown', () => {
  const html = dom(
    renderToStaticMarkup(
      <RankedBars
        items={Array.from({ length: 10 }, (_, i) => ({
          key: String(i),
          label: `Group ${i}`,
          value: i === 0 ? null : i,
        }))}
      />,
    ),
  );
  const items = [...html.querySelectorAll('li')];
  expect(items).toHaveLength(9);
  expect(items[0].textContent).toContain('Group 9');
  expect(items[8].querySelector('.with-mark > span:last-child')!.textContent).toBe(
    t('usage.other'),
  );
  expect(items[8].querySelector('.ranked-value')!.textContent).toBe('1+');
  expect(items[8].querySelector('.ranked-track.partial')).not.toBeNull();
  const unknown = dom(
    renderToStaticMarkup(<RankedBars items={[{ key: 'x', label: 'X', value: null }]} />),
  );
  expect(unknown.querySelector('.ranked-value')!.textContent).toBe(t('status.unknown'));
  expect(unknown.querySelector('i')!.style.width).toBe('0%');
});
