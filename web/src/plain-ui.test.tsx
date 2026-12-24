// @vitest-environment jsdom
// Guards the plain visual language: no identity tiles, no icons beside button words, no
// headings or tags that restate what the layout already shows.
import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupsOf } from './groups';
import { computeHealth } from './health';
import { HealthPanel } from './HealthPanel';
import { setLocale, t } from './i18n';
import { CloudPage } from './pages/Cloud';
import { ClustersPage } from './pages/Clusters';
import { OverviewPage } from './pages/Overview';
import { PlanPage } from './pages/Plan';
import { SourcesPage } from './pages/Sources';
import { UsagePage } from './pages/Usage';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { Dashboard } from './types';

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(async (path: string) =>
    path.startsWith('/history') ? { rollups: { end: new Date().toISOString(), buckets: [] } } : [],
  ),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setLocale('en');
});

function context(data: Dashboard) {
  return {
    data,
    groups: groupsOf(data),
    demo: false,
    group: 'all',
    query: '',
    attention: [],
    webPlugins: [],
    tools: [],
    drivers: [],
    nodes: [],
    plugin: {},
    locale: 'en',
    searchRef: { current: null },
    setGroup: vi.fn(),
    setQuery: vi.fn(),
    navigate: vi.fn(),
    openJob: vi.fn(),
    openArray: vi.fn(),
    openEvent: vi.fn(),
    openInstance: vi.fn(),
    openAttention: vi.fn(),
    diagnose: vi.fn(),
    configure: vi.fn(),
    collect: vi.fn(),
    copy: vi.fn(),
    reload: vi.fn(),
    notify: vi.fn(),
  } as unknown as Ctx;
}

async function show(node: ReactNode) {
  await act(async () => root.render(node));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

const pages: [string, (ctx: Ctx) => ReactNode][] = [
  ['Overview', (ctx) => <OverviewPage ctx={ctx} />],
  ['Clusters', (ctx) => <ClustersPage ctx={ctx} />],
  ['Cloud', (ctx) => <CloudPage ctx={ctx} />],
  ['Where to run', (ctx) => <PlanPage ctx={ctx} />],
  ['Usage', (ctx) => <UsagePage ctx={ctx} />],
  ['Sources', (ctx) => <SourcesPage ctx={ctx} />],
];

describe.each(['en', 'zh-CN'] as const)('plain interface in %s', (locale) => {
  it.each(pages)('%s has no identity tiles and no icon beside a button word', async (_, page) => {
    setLocale(locale);
    await show(page(context(serverDemo())));
    // Names stand alone: no coloured monogram tile in tables, cards or headers. The frozen
    // RankedBars kit still renders its mark; styles.css hides it there.
    expect(host.querySelector('.provider-mark:not(.ranked-bars *)')).toBeNull();
    // An icon stays only when it is the control itself: worded buttons and links carry none.
    const worded = [...host.querySelectorAll('.button, .link, .primary-button')].filter((control) =>
      control.textContent?.trim(),
    );
    for (const control of worded) expect(control.querySelector('svg.lucide')).toBeNull();
    // Section headings name the section; a count appears only as a partial-count trigger.
    for (const count of host.querySelectorAll('.panel-header h2 .count'))
      expect(count.querySelector('button.partial')).not.toBeNull();
  });

  it('shows estimates without an Estimate tag where every figure is one', async () => {
    setLocale(locale);
    for (const [, page] of pages.filter(([name]) => ['Where to run', 'Usage'].includes(name))) {
      await show(page(context(serverDemo())));
      for (const tag of host.querySelectorAll('.panel-header .tag'))
        expect(['Estimate', '估算']).not.toContain(tag.textContent);
    }
  });
});

describe('what needs a look comes first', () => {
  it('lists Where to run places and queues by the verdict each shows', async () => {
    // With a run time the verdict decides; without one the longest queue with room leads.
    window.history.replaceState(null, '', '/?demo=true#/plan?hours=1');
    await show(<PlanPage ctx={context(serverDemo())} />);
    // Green can start, amber is a wait, the rest is quiet: never in another order. A full job
    // limit is a wait too, said without a colour.
    const rank = (item: Element) =>
      item.classList.contains('ok')
        ? 0
        : item.classList.contains('wait') || item.textContent === t('overview.may.jobs')
          ? 1
          : 2;
    const sorted = (items: Element[]) => {
      const ranks = items.map(rank);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      return ranks;
    };
    const places = sorted([...host.querySelectorAll('.plan-options .plan-state')]);
    expect(places.length).toBeGreaterThan(2);
    const bodies = [...host.querySelectorAll('.plan-queues tbody')];
    expect(bodies.length).toBeGreaterThan(2);
    for (const body of bodies) sorted([...body.querySelectorAll('.plan-verdict')]);
  });

  it('lists only what is out of date in the health panel, a failure first', async () => {
    const data = serverDemo();
    await show(
      <HealthPanel
        state={computeHealth(data, null, null, false, true)}
        data={data}
        busy={false}
        refresh={vi.fn()}
        close={vi.fn()}
      />,
    );
    const late = data.sources.filter(
      (source) => source.error || source.stale || !source.last_success,
    );
    expect(late.length).toBeGreaterThan(1);
    expect(late.length).toBeLessThan(data.sources.length);
    const order = [...document.querySelectorAll('.health-panel li a')].map((link) =>
      data.sources.find((source) =>
        link.getAttribute('href')!.endsWith(`source=${encodeURIComponent(source.id)}`),
      )!,
    );
    expect(order).toHaveLength(late.length);
    const failed = order.map((source) => !!source.error);
    expect(failed[0]).toBe(true);
    expect(failed).toEqual([...failed].sort().reverse());
  });
});
