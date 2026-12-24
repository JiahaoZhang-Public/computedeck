// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { dateTime, instanceLifecycle, money, relativeTime, runDuration } from './domain';
import { groupsOf } from './groups';
import { listText, locale, setLocale, t } from './i18n';
import { CloudPage } from './pages/Cloud';
import { InstanceDetail } from './pages/Details';
import { CostView } from './pages/Usage';
import type { Ctx } from './pages/shared';
import { serverDashboard, serverDemo } from './test-server';

let demo: ReturnType<typeof serverDemo>;
beforeAll(() => {
  demo = serverDemo();
});

function fixture() {
  const data = structuredClone(demo);
  const item = data.instances.find((i) => i.name === 'sd-inference')!;
  const source = data.sources.find((s) => s.id === item.source_id)!;
  data.instances = [item];
  data.sources = [source];
  data.jobs = [];
  data.nodes = [];
  item.started_at = '2026-01-01T00:00:00Z';
  item.seen_running_since = '2026-01-01T02:00:00Z';
  source.last_success = '2026-01-01T03:00:00Z';
  data.summary = serverDashboard(data).summary;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T04:00:00Z'));
  const ctx = {
    data,
    groups: groupsOf(data),
    group: 'all',
    query: '',
    demo: true,
    searchRef: { current: null },
    setQuery: vi.fn(),
    setGroup: vi.fn(),
  } as unknown as Ctx;
  const drawer = () =>
    renderToStaticMarkup(
      <InstanceDetail
        item={item}
        ctx={ctx}
        onProbe={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
  const cloud = () => renderToStaticMarkup(<CloudPage ctx={ctx} />);
  return { data, item, source, ctx, drawer, cloud };
}
function parse(html: string) {
  const element = document.createElement('div');
  element.innerHTML = html;
  return element;
}
function text(html: string) {
  return parse(html).textContent!;
}
function firstRow(html: string) {
  return parse(html).querySelector('.item')!;
}
/** What a row says: what the machine is, what it does now, and its price. */
const does = (row: Element) => row.querySelector('.item-what')!.textContent;
const price = (row: Element) => row.querySelector('.item-end')!;
/** How many machines there are and run: under what is free, else the headline itself. */
function lead(html: string) {
  const box = parse(html).querySelector('.cloud-lead');
  return (box?.querySelector('.muted > .part') ?? box?.querySelector('.figure'))?.textContent;
}
/** What follows the count on its line: what an hour costs now, where that can be said. */
function cost(html: string) {
  return [...parse(html).querySelectorAll('.cloud-lead .muted > .part')]
    .slice(1)
    .map((part) => part.textContent!.replace(' · ', ''))
    .join(' · ');
}
const rate = (...amounts: string[]) => t('cloud.rateNow', { amount: listText(amounts) });
/** "1 machine, 1 running": as many as the rows below. */
const counted = (running: string, count = 1) =>
  [t('cloud.machines', { count }), running].join(locale() === 'en' ? ', ' : '，');
/** The lines under it that say what a partial figure leaves out. */
const note = (html: string) =>
  [...parse(html).querySelectorAll('.partial-note')].map((line) => line.textContent).join('\n');
afterEach(() => {
  vi.useRealTimers();
  setLocale('en');
});

describe.each(['en', 'zh-CN'] as const)('cost display in %s', (language) => {
  it('labels provider time, whole-instance and per-GPU prices and estimates on rows and drawers', () => {
    setLocale(language);
    const { drawer, cloud, item } = fixture();
    expect(text(drawer())).toContain(t('cost.perInstance', { price: money(0.69, 'USD') }));
    expect(text(drawer())).toContain(t('cost.perGpu', { price: money(0.345, 'USD') }));
    expect(text(drawer())).toContain(`${t('cost.since')}${dateTime(item.started_at)}`);
    expect(text(drawer())).toContain(t('cost.estimate', { cost: money(2.76, 'USD') }));
    expect(text(drawer())).toContain(t('cost.runningFor', { duration: runDuration(4) }));
    expect(text(drawer())).toContain(t('cost.excludes'));
    // The panel answers with what this run has cost, marked as an estimate.
    const answer = parse(drawer()).querySelector('.machine-answer')?.textContent;
    expect(answer).toContain(
      t('machine.soFar', { cost: t('money.about', { amount: money(2.76, 'USD') }) }),
    );
    expect(answer).toContain(t('machine.notABill'));
    // The row holds the name and platform, the run time and the price; no estimate.
    const row = firstRow(cloud());
    expect(row.querySelector('strong')?.textContent).toBe(item.name);
    expect(row.querySelector('small')?.textContent).toContain(item.platform);
    expect(does(row)).toContain(t('cost.runningFor', { duration: runDuration(4) }));
    expect(price(row).textContent).toBe(t('usage.hourlyRate', { price: money(0.69, 'USD') }));
    expect(row.textContent).not.toContain(money(2.76, 'USD'));
    const detail = parse(drawer());
    const priceRow = [...detail.querySelectorAll('.kv > div')].find(
      (row) => row.querySelector('dt')?.textContent === t('cost.price'),
    )!;
    expect(priceRow).toBeDefined();
    expect(priceRow.querySelector('dd')?.textContent).toContain(
      t('cost.perInstance', { price: money(0.69, 'USD') }),
    );
  });

  it('labels observation-only periods without claiming a lower bound and freezes stale estimates', () => {
    setLocale(language);
    const { item, source, drawer, cloud } = fixture();
    item.started_at = null;
    source.stale = true;
    expect(text(drawer())).toContain(t('cost.observedFor', { duration: runDuration(1) }));
    expect(text(drawer())).toContain(t('cost.estimate', { cost: money(0.69, 'USD') }));
    expect(text(drawer())).toContain(t('cost.asOf', { time: dateTime(source.last_success) }));
    // An estimate, never a lower bound on money.
    expect(text(drawer())).not.toContain(`${money(0.69, 'USD')}+`);
    const row = firstRow(cloud());
    // The frozen row says how old it is, in the colour of old data.
    expect(row.querySelector('.amber-text')?.textContent).toBe(relativeTime(item.observed_at));
    expect(row.textContent).not.toContain(money(0.69, 'USD', true) + '+');
    expect(row.textContent).not.toContain(t('cost.asOf', { time: dateTime(source.last_success) }));
  });

  it('lists missing cost coverage, keeps currencies separate and uses the selected server scope', () => {
    setLocale(language);
    const { data, item, source, ctx, cloud } = fixture();
    data.instances.push(
      { ...item, id: 'unpriced', name: 'Unpriced pod', hourly_cost: null },
      { ...item, id: 'euro', name: 'Euro pod', hourly_cost: 2, currency: 'EUR' },
    );
    ctx.data = serverDashboard(data);
    ctx.query = item.name;
    const html = cloud();
    // One sentence with each currency apart, and no mark on either figure.
    const both = rate(money(0.69, 'USD'), money(2, 'EUR'));
    expect(lead(html)).toBe(counted(t('cloud.running', { count: 3 }), 3));
    expect(cost(html)).toBe(both);
    expect(cost(html)).not.toContain('+');
    expect(parse(html).querySelector('.list')!.textContent).not.toContain('Unpriced pod');
    ctx.group = source.cluster_id;
    expect(cost(cloud())).toBe(both);
    ctx.group = 'missing-group';
    expect(lead(cloud())).toBe(t('cloud.noneRunning'));
    expect(cost(cloud())).toBe('');
  });

  it('shows unknown cost and conditional pricing for uncertain or stopped instances', () => {
    setLocale(language);
    const { item, ctx, drawer, cloud } = fixture();
    for (const state of ['desired_running', 'unknown', 'missing', 'stopped']) {
      item.state = state;
      expect(text(drawer())).toContain(t('cloud.priceWhenRunning', { price: money(0.69, 'USD') }));
      // Not running: not one of the machines the Cost page lists.
      expect(
        parse(
          renderToStaticMarkup(<CostView ctx={ctx} range="7d" notice={<p />} />),
        ).querySelectorAll(`[data-detail-id="${item.id}"]`),
      ).toHaveLength(0);
      for (const html of [drawer(), cloud()]) {
        expect(text(html)).not.toContain(t('cost.estimate', { cost: money(2.76, 'USD') }));
        expect(text(html)).not.toContain(t('cost.runningFor', { duration: runDuration(4) }));
      }
      const row = firstRow(cloud());
      // The state is shown; how busy a machine that may not run is says nothing. SSH does not get
      // into this one, so that is what is said of one that is not known to run.
      expect(does(row)).toBe(
        t(instanceLifecycle(state) === 'not_held' ? 'status.stopped' : 'connections.short.key'),
      );
      expect(row.textContent).not.toContain('—');
      // The price applies only while running: shown muted, not as unknown.
      const muted = price(row).querySelector('.muted');
      expect(muted?.querySelector('[aria-hidden="true"]')?.textContent).toBe(
        t('usage.hourlyRate', { price: money(0.69, 'USD') }),
      );
      // Screen readers and the tooltip get the qualifier the muted style shows.
      const whenRunning = t('cloud.priceWhenRunning', { price: money(0.69, 'USD') });
      expect(muted?.querySelector('.sr-only')?.textContent).toBe(whenRunning);
      expect(muted?.getAttribute('title')).toBe(whenRunning);
      expect(text(drawer())).not.toContain(t('cost.excludes'));
    }
    item.state = 'running';
    item.hourly_cost = null;
    const element = parse(drawer());
    // A provider bills for it, so a missing price is said to be unknown.
    expect(element.querySelector('.machine-answer')?.textContent).toBe(t('usage.noPrice'));
    const priceRow = [...element.querySelectorAll('.kv > div')].find(
      (row) => row.querySelector('dt')?.textContent === t('cost.price'),
    )!;
    expect(priceRow.querySelector('dd')?.textContent).toBe(t('usage.noPrice'));
    expect(element.textContent).not.toContain(money(0, 'USD'));
    expect(element.textContent).not.toContain(t('cost.excludes'));
    // The row says so in the same words, and never a made-up zero.
    expect(price(firstRow(cloud())).textContent).toBe(t('usage.noPrice'));
  });

  it('formats elapsed time as minutes or days and hours', () => {
    setLocale(language);
    for (let minutes = 0; minutes < 60; minutes++) {
      expect(runDuration(minutes / 60)).toBe(
        language === 'en' ? `${minutes} min` : `${minutes}\u00a0分钟`,
      );
    }
    for (const [hours, en, zh] of [
      [1, '1 h', '1\u00a0小时'],
      [23.99, '23 h', '23\u00a0小时'],
      [24, '1 d', '1\u00a0天'],
      [48, '2 d', '2\u00a0天'],
      [76, '3 d 4 h', '3\u00a0天 4\u00a0小时'],
      [720.4, '30 d', '30\u00a0天'],
      [721.4, '30 d 1 h', '30\u00a0天 1\u00a0小时'],
    ] as const)
      expect(runDuration(hours)).toBe(language === 'en' ? en : zh);
  });

  it('distinguishes no priced instance running from unknown cost', () => {
    setLocale(language);
    const { item, data, ctx, cloud } = fixture();
    // What the Cost page says of now, under its answer.
    const now = () =>
      parse(renderToStaticMarkup(<CostView ctx={ctx} range="7d" notice={<p />} />)).querySelector(
        '.cost-lead',
      )!.textContent;
    item.state = 'stopped';
    ctx.data = serverDashboard(data);
    // Nothing priced is running: Cloud claims no rate, and the Cost page says so.
    expect(lead(cloud())).toBe(counted(t('cloud.noneOf')));
    expect(cost(cloud())).toBe('');
    expect(now()).toContain(t('usage.nowNone'));
    item.state = 'running';
    item.hourly_cost = null;
    ctx.data = serverDashboard(data);
    // Running without a price: the rate is unknown, and its row says why.
    expect(lead(cloud())).toBe(counted(t('cloud.running', { count: 1 })));
    expect(cost(cloud())).toBe(t('cloud.rateUnknown'));
    expect(price(firstRow(cloud())).textContent).toBe(t('usage.noPrice'));
    expect(now()).toContain(t('usage.nowUnknown'));
    expect(now()).not.toContain(t('usage.nowNone'));
  });

  it('hides spend for scopes with only SSH or unpriced hand-added machines', () => {
    setLocale(language);
    const { item, source, data, ctx, cloud } = fixture();
    const running = () => counted(t('cloud.running', { count: 1 }));
    source.driver = 'ssh';
    item.hourly_cost = null;
    /** The machines are counted, and nothing is said about money. */
    const spendsNothing = () => {
      ctx.data = serverDashboard(data);
      expect(lead(cloud())).toBe(running());
      expect(cost(cloud())).toBe('');
    };
    spendsNothing();
    source.stale = true;
    spendsNothing();
    data.sources = [];
    item.manual = true;
    item.source_id = 'manual';
    spendsNothing();
    // Priced, but not checked lately: whether it runs is not known, and the line says so.
    item.hourly_cost = 1;
    ctx.data = serverDashboard(data);
    expect(cost(cloud())).toBe(t('cloud.rateUnknown'));
    expect(note(cloud())).toContain(t('partial.states', { names: 'sd-inference' }));
  });

  it('hides spend for disabled-only sources in both fleet and group views', () => {
    setLocale(language);
    const { source, data, ctx, cloud } = fixture();
    source.enabled = false;
    ctx.data = serverDashboard(data);
    expect(parse(cloud()).querySelector('.cloud-lead')!.textContent).not.toContain(
      money(0.69, 'USD'),
    );
    ctx.group = source.cluster_id;
    expect(parse(cloud()).querySelector('.cloud-lead')!.textContent).not.toContain(
      money(0.69, 'USD'),
    );
  });

  it('shows the new example provider states and keeps hand-added rows compact', () => {
    setLocale(language);
    const data = structuredClone(demo);
    const observedPod = data.instances.find((item) => item.name === 'batch-inference')!;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(observedPod.seen_running_since!) + 2 * 3600000));
    const ctx = {
      data,
      groups: groupsOf(data),
      group: 'all',
      query: '',
      demo: true,
      searchRef: { current: null },
    } as unknown as Ctx;
    ctx.data = serverDashboard(data);
    const html = renderToStaticMarkup(<CloudPage ctx={ctx} />);
    const rows = [...parse(html).querySelectorAll('.item')];
    const row = (name: string) =>
      rows.find((entry) => entry.querySelector('strong')?.textContent === name)!;
    // Seen running, not told when it started: at least this long.
    expect(does(row('batch-inference'))).toContain(
      t('cost.runningAtLeast', { duration: runDuration(2) }),
    );
    // Machines entered without a price say so, and whether anything will read them.
    for (const [name, state] of [
      ['build-box', 'health.notCollected'],
      ['ssh-shortcut', 'machine.readingOff'],
    ] as const) {
      expect(row(name).textContent).not.toContain('—');
      expect(price(row(name)).textContent).toBe(t('usage.noPrice'));
      expect(does(row(name))).toBe(t(state));
    }
    // The rate is a plain figure; the machine it leaves out says that its price is unknown.
    const rates = Object.entries(ctx.data.summary.spend!.rates);
    expect(cost(html)).toContain(rate(...rates.map(([currency, value]) => money(value, currency))));
    expect(cost(html)).not.toContain('+');
    expect(price(row('gpu-eval')).textContent).toBe(t('usage.noPrice'));
  });
});

it.each(['en', 'zh-CN'] as const)(
  'rounds the Cloud running rate, and says on its row what it leaves out (%s)',
  (locale) => {
    setLocale(locale);
    const { data, item, cloud } = fixture();
    data.instances.push({ ...item, id: 'unpriced', name: 'Unpriced pod', hourly_cost: null });
    item.hourly_cost = 0.9567;
    data.summary = serverDashboard(data).summary;
    // Rounded to the nearest cent, not cut to $0.95.
    expect(cost(cloud())).toBe(rate(money(0.96, 'USD')));
    const rows = [...parse(cloud()).querySelectorAll('.item')];
    expect(rows.map((row) => price(row).textContent)).toContain(t('usage.noPrice'));
  },
);

it.each(['en', 'zh-CN'] as const)('leaves out a start that nobody knows (%s)', (locale) => {
  setLocale(locale);
  const { item, drawer } = fixture();
  item.manual = true;
  item.started_at = null;
  item.seen_running_since = null;
  expect(drawer()).not.toContain(t('cost.since'));
});
