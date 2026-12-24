// @vitest-environment jsdom
import { clockTime } from './format';
import { serverDashboard, serverDemo } from './test-server';
import { act, Profiler, StrictMode, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Puzzle } from 'lucide-react';
import App from './App';
import { HealthPanel } from './HealthPanel';
import { SourceDiagnosis } from './SourceDiagnosis';
import { attentionText, computeHealth, readAt } from './health';
import { api } from './api';
import { responseTokens } from './data/poll';
import { ApiError, setLocale, t } from './i18n';
import type { MessageKey } from './i18n';
import { registerWebPlugin } from './plugins';
import type { PluginProps } from './plugins';
import { Chart } from './chart/Chart';
import { chartFixture } from './chart/test-data';
import { ChatPage } from './pages/Chat';
import { JobsPage } from './pages/Jobs';
import { dateTime, relativeTime } from './domain';
import { driverInfo } from './drivers';
import { groupsOf } from './groups';
import { sourceState } from './labels';
import { routeParams } from './useRouteParam';
import { UsagePage } from './pages/Usage';
import { NotifyPage } from './pages/Notify';
import { ActivityPage } from './pages/Activity';
import { SourcesPage } from './pages/Sources';
import { EMPTY_RULE } from './notify';
import { changeFieldLabel, OUTCOME_LABELS } from './events';
import type { Ctx } from './pages/shared';
import type { Dashboard, DeckEvent, Health, HistoryPoint, Tool } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
const request = vi.mocked(api);
const now = new Date('2026-10-13T12:00:00Z');

/** The menu's count: connections only the reader can bring back. */
function attentionCount() {
  expect(container.querySelector('#attention .count')).toBeNull();
  return container.querySelector('.nav-count')?.firstChild?.textContent ?? '0';
}

let container: HTMLDivElement;
let root: Root;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function render(node: ReactNode) {
  await act(async () => root.render(<StrictMode>{node}</StrictMode>));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

/** The "⋯" menu trigger in an item's detail pane (the source pane or the instance drawer). */
function moreTrigger(pane: string) {
  const trigger = container.querySelector<HTMLButtonElement>(
    `${pane} .drawer-actions button[aria-label="${t('drawer.more')}"]`,
  );
  expect(trigger).not.toBeNull();
  expect(trigger!.getAttribute('aria-haspopup')).toBe('menu');
  return trigger!;
}

/** Open a detail pane's "⋯" menu with a pointer; returns its item labels. */
async function openMore(pane: string) {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await act(async () => moreTrigger(pane).click());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
}

/** Snooze an attention item from its detail pane's "⋯" menu, as a pointer user would. */
async function snooze(pane: string, until: '1h' | 'tomorrow') {
  const label = t(until === '1h' ? 'attention.oneHour' : 'attention.tomorrow');
  const item = (await openMore(pane)).find((button) => button.textContent === label);
  expect(item).toBeDefined();
  await act(async () => item!.click());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

/** An attention item's row title, as the Overview shows it. */
const rowOf = (item: NonNullable<Dashboard['attention']>[number]) =>
  `#attention li[data-attention="${item.key}"]`;

/** The listed faults: what the reader can act on and has not hidden. */
const activeRows = () => [...container.querySelectorAll('#attention .needs-card > ul > li')];
const firstTitle = () => activeRows()[0].querySelector('.attention-title')!.textContent;
/** The rows folded under the list; one or two are named, more are counted. */
function assertHidden(count: number) {
  const hidden = [...container.querySelectorAll('.attention-muted li')];
  expect(hidden).toHaveLength(count);
  const summary = container.querySelector('.attention-muted > summary')?.textContent;
  if (count > 2) expect(summary).toBe(t('attention.acknowledged', { count }));
  else expect(summary).toContain(t('attention.hidden', { names: '' }).trim());
}

/** The example with a login that answers late first in the list, and a machine hidden. */
function attentionDemo() {
  const data = serverDemo();
  const late = data.attention!.find((item) => item.kind === 'source_stale')!;
  const machine = data.attention!.find((item) => item.kind === 'instance_ssh_failed')!;
  [late.muted, machine.muted] = [machine.muted, late.muted];
  return data;
}

/** The rows "Needs you" lists now. */
function assertListed(count: number) {
  expect(activeRows()).toHaveLength(count);
}

/** Dismiss the first active row; focus moves to the next row, or the section once none is left. */
async function dismissFirst() {
  const next = activeRows()[1]?.querySelector('.attention-open');
  await click('#attention .needs-card li .attention-dismiss');
  if (next) expect(document.activeElement).toBe(next);
  else expect(document.activeElement).toBe(container.querySelector('#attention'));
  expect(container.querySelector('.toasts[role="status"]')?.textContent).toContain(
    t('attention.hiddenToast', { name: '' }),
  );
}

/** Open an attention row's detail (diagnosis, drawer or page). */
async function openAttentionRow(item: NonNullable<Dashboard['attention']>[number]) {
  const row = container.querySelector<HTMLButtonElement>(`${rowOf(item)} .attention-open`);
  expect(row).not.toBeNull();
  await act(async () => row!.click());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

/** Close a detail pane by its own close button; a pushed layer closes by going back. */
async function closePane(pane: string) {
  await click(`${pane} .drawer-header button[aria-label="${t('common.close')}"]`);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(container.querySelector(pane)).toBeNull();
}

/** Run a toast's action (Undo) by its label. */
async function toastAction(label: string) {
  const action = [...container.querySelectorAll<HTMLButtonElement>('.toasts .toast button')].find(
    (button) => button.textContent === label,
  );
  expect(action).toBeDefined();
  await act(async () => action!.click());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

/** Add connection on Cloud and machines, then the machine entered by hand. */
async function openMachineForm() {
  await click(`button[aria-label="${t('source.add')}"]`);
  const manual = [...container.querySelectorAll<HTMLElement>('.modal .choice')].find((choice) =>
    choice.textContent!.includes(t('source.type.manual')),
  )!;
  await act(async () => manual.click());
}

async function click(selector: string) {
  const element = container.querySelector<HTMLElement>(selector);
  expect(element).not.toBeNull();
  await act(async () => element!.click());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

/** Between live and example data without leaving the page: the chip leaves, search enters. */
async function switchMode() {
  if (container.querySelector('.example-mode button')) return click('.example-mode button');
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes(t('setup.demo')),
  );
  expect(option).toBeDefined();
  await act(async () => option!.click());
}

function sample(hoursAgo: number): HistoryPoint {
  return {
    at: new Date(now.getTime() - hoursAgo * 3600000).toISOString(),
    allocated_gpus: 4,
    gpu_utilization: 50,
    coverage_count: 1,
  };
}

function dashboard(name: string): Dashboard {
  return serverDashboard({
    mode: 'live',
    sources: [
      {
        id: 'cluster-a',
        name,
        driver: 'slurm',
        kind: 'cluster',
        cluster_id: 'cluster-a',
        username: 'alice',
        ssh_alias: 'cluster-a',
        credential: '',
        enabled: true,
        status: 'ready',
        last_success: null,
        last_attempt: null,
        error: null,
        interval_minutes: 10,
        capabilities: [],
        qos: [],
      },
    ],
    jobs: [],
    instances: [],
    nodes: [],
    history: [],
    updated_at: null,
    refreshing: false,
  });
}

/** The Activity page's row details are where outcomes and changed fields live. */
function activityContext(): Ctx {
  const data = dashboard('Cluster A');
  return {
    data,
    demo: false,
    group: 'all',
    groups: groupsOf(data),
    tools: [],
    nodes: [],
    query: '',
    searchRef: { current: null },
    setQuery: vi.fn(),
    setGroup: vi.fn(),
    openJob: vi.fn(),
    openEvent: vi.fn(),
    openInstance: vi.fn(),
    diagnose: vi.fn(),
  } as unknown as Ctx;
}

/** The facts in one Activity page row's details, as label → value. */
function activityFacts(row: Element) {
  return Object.fromEntries(
    [...row.querySelectorAll('.activity-details dl.kv > div')].map((fact) => [
      fact.querySelector('dt')!.textContent,
      fact.querySelector('dd')!.textContent,
    ]),
  );
}

function context(id: string, enabled = true): Ctx {
  return {
    tools: [{ id, enabled }],
    demo: false,
    data: { instances: [], summary: {} },
    notify: vi.fn(),
    copy: vi.fn(),
  } as unknown as Ctx;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  HTMLElement.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  setLocale('en');
  request.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('dashboard lifecycle', () => {
  it.each(['en', 'zh-CN'] as const)(
    'matches Jobs tab rows and counts for plugin state aliases in %s',
    async (locale) => {
      setLocale(locale);
      request.mockResolvedValue([]);
      const data = serverDemo();
      const source = data.sources.find((item) => item.kind === 'cluster')!;
      source.enabled = true;
      source.status = 'ready';
      source.error = null;
      source.stale = false;
      source.last_success = now.toISOString();
      source.capabilities = ['jobs'];
      data.sources = [source];
      data.jobs = ['R', 'CF', 'CG', 'PD', 'Q', 'PEND', 'QUEUED', 'COMPLETED'].map((state) => ({
        ...data.jobs[0],
        id: `cluster-a:${state}`,
        name: `train-${state}`,
        source_id: source.id,
        cluster_id: source.cluster_id,
        state,
      }));
      data.instances = [];
      data.nodes = [];
      const ctx = {
        data: serverDashboard(data),
        groups: groupsOf(data),
        group: 'all',
        query: '',
        configure: vi.fn(),
        openJob: vi.fn(),
        setGroup: vi.fn(),
      } as unknown as Ctx;
      await render(<JobsPage ctx={ctx} />);
      for (const [index, states] of [
        [2, ['R', 'CF', 'CG']],
        [3, ['PD', 'Q', 'PEND', 'QUEUED']],
      ] as const) {
        await click(`[role="tab"]:nth-child(${index})`);
        expect(
          container.querySelector('[role="tab"][aria-selected="true"] span')?.textContent,
        ).toBe(String(states.length));
        const rows = [...container.querySelectorAll('.job-rows .item-open')];
        expect(rows).toHaveLength(states.length);
        for (const state of states)
          expect(rows.some((row) => row.textContent?.includes(`train-${state}`))).toBe(true);
      }
      ctx.query = 'train-Q';
      await render(<JobsPage ctx={ctx} />);
      expect(container.querySelector('[role="tab"][aria-selected="true"] span')?.textContent).toBe(
        '2',
      );
      expect(container.querySelectorAll('.job-rows .item-open')).toHaveLength(2);
    },
  );

  it('ignores a live response that finishes after switching to example data', async () => {
    const live = deferred<Dashboard>();
    const demo = deferred<Dashboard>();
    request.mockImplementation(async (path) => {
      if (path === '/dashboard?demo=false') return live.promise;
      if (path === '/dashboard?demo=true') return demo.promise;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      return [];
    });
    await render(<App />);
    await switchMode();
    await act(async () => demo.resolve(dashboard('Example cluster')));
    expect(container.textContent).toMatch(/Example\scluster/);
    await act(async () => live.resolve(dashboard('Live cluster')));
    expect(container.textContent).not.toMatch(/Live\scluster/);
    expect(container.textContent).toMatch(/Example\scluster/);
  });

  it.each([
    ['en', false],
    ['en', true],
    ['zh-CN', false],
    ['zh-CN', true],
  ] as const)(
    'keeps a required plugin mounted while switching modes in %s (initial demo: %s)',
    async (language, initialDemo) => {
      const id = `mode-tool-${language}-${initialDemo}`;
      window.history.replaceState(null, '', `/?demo=${initialDemo}#/${id}`);
      window.localStorage.setItem('computedeck.locale', language);
      setLocale(language);
      const pending = deferred<Dashboard>();
      const health: Health = {
        status: 'ok',
        started_at: now.toISOString(),
        database_path: '',
        polling: true,
        ssh_installed: false,
        source_count: 1,
      };
      const mounted = vi.fn();
      const unmounted = vi.fn();
      function PluginPage() {
        const [count, setCount] = useState(0);
        useEffect(() => {
          mounted();
          return () => unmounted();
        }, []);
        return (
          <button data-plugin-counter onClick={() => setCount(count + 1)}>
            {count}
          </button>
        );
      }
      const renderPlugin = vi.fn((props: PluginProps) => {
        expect(props.health).toEqual(health);
        return <PluginPage />;
      });
      registerWebPlugin({
        id,
        requires: id,
        pages: [{ id, label: 'Mode tool', icon: Puzzle, render: renderPlugin }],
      });
      request.mockImplementation(async (path) => {
        if (path === `/dashboard?demo=${!initialDemo}`) return pending.promise;
        if (path.startsWith('/dashboard')) return dashboard('Cluster A');
        if (path === '/settings') return { language };
        if (path === '/health') return health;
        if (path === '/toolbox') return [id, 'notify', 'chat'].map((id) => ({ id, enabled: true }));
        return [];
      });
      await render(<App />);
      await click('[data-plugin-counter]');
      const counter = container.querySelector('[data-plugin-counter]');
      const links = [id, 'chat'].map((page) => container.querySelector(`a[href="#/${page}"]`));
      links.forEach((link) => expect(link).not.toBeNull());
      mounted.mockClear();
      unmounted.mockClear();
      renderPlugin.mockClear();

      await switchMode();
      expect(request).toHaveBeenCalledWith(`/dashboard?demo=${!initialDemo}`);
      const expectPreserved = () => {
        expect(container.querySelector('[data-plugin-counter]')).toBe(counter);
        expect(counter?.textContent).toBe('1');
        links.forEach((link) => expect(container.contains(link)).toBe(true));
        expect(mounted).not.toHaveBeenCalled();
        expect(unmounted).not.toHaveBeenCalled();
        expect(renderPlugin).toHaveBeenCalled();
        expect(renderPlugin.mock.calls.at(-1)?.[0].demo).toBe(!initialDemo);
      };
      expectPreserved();
      await act(async () => pending.resolve(dashboard('Cluster B')));
      expectPreserved();
    },
  );

  it('resolves a plugin deep link after registration and hides it when disabled', async () => {
    window.history.replaceState(null, '', '/#/example-tool');
    let tools = [{ id: 'example-tool', enabled: true }] as Tool[];
    const read = dashboard('Cluster A');
    read.sources[0].last_success = '2026-01-15T12:00:00Z';
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return read;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      if (path === '/toolbox') return tools;
      return [];
    });
    await render(<App />);
    expect(container.textContent).not.toContain('Example plugin page');
    await act(async () =>
      registerWebPlugin({
        id: 'example-tool',
        requires: 'example-tool',
        pages: [
          {
            id: 'example-tool',
            label: 'Example tool',
            icon: Puzzle,
            render: () => <p>Example plugin page</p>,
          },
        ],
      }),
    );
    expect(container.textContent).toContain('Example plugin page');
    tools = [{ id: 'example-tool', enabled: false }] as Tool[];
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(container.textContent).not.toContain('Example plugin page');
    // The page went with its add-on: the address says so instead of passing for Overview.
    expect(container.querySelector('h1')?.textContent).toBe(t('page.notFound'));
    await act(async () => {
      window.history.replaceState(null, '', '/#/jobs');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(container.querySelector('h1')?.textContent).toBe('Jobs');
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', cancelable: true }));
    expect(document.activeElement).toBe(container.querySelector('.search input'));
  });
});

describe('history lifecycle', () => {
  function historyResult(points: HistoryPoint[]) {
    return {
      chart: chartFixture(points),
      rollups: {
        start: new Date(now.getTime() - 168 * 3600000).toISOString(),
        end: now.toISOString(),
        buckets: [],
      },
    };
  }
  function usageContext(demo = false): Ctx {
    const data = dashboard('Cluster A');
    return { data, groups: groupsOf(data), demo, locale: 'en' } as Ctx;
  }
  const lines = () => container.querySelectorAll('.chart-plot .bucket-line');
  const period = (index: number) => click(`.cost-period [role="tab"]:nth-child(${index})`);
  const busy = () => container.querySelector('.cost-lead')!.getAttribute('aria-busy');
  const press = async (plot: Element, key: string) =>
    act(async () => {
      plot.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });

  it('ignores a previous range response and resets errors when selecting another range', async () => {
    const day = deferred<ReturnType<typeof historyResult>>();
    const week = deferred<ReturnType<typeof historyResult>>();
    request.mockImplementation((path) => (path.includes('hours=24') ? day.promise : week.promise));
    window.history.replaceState(null, '', '/#/usage?range=24h');
    await render(<UsagePage ctx={usageContext()} />);
    await period(2);
    await act(async () => week.resolve(historyResult([sample(2), sample(3)])));
    expect(lines()).toHaveLength(2);
    await act(async () => day.reject(new Error('Old request failed')));
    expect(lines()).toHaveLength(2);
    expect(container.textContent).not.toContain(t('chart.failed'));
    await period(1);
    expect(container.textContent).toContain(t('chart.failed'));
    await period(2);
    expect(container.textContent).not.toContain(t('chart.failed'));
    expect(lines()).toHaveLength(2);
  });

  it('does not display history from the previous demo mode while the new range loads', async () => {
    const demo = deferred<ReturnType<typeof historyResult>>();
    request.mockImplementation(async (path) =>
      path.includes('demo=true') ? demo.promise : historyResult([sample(2)]),
    );
    await render(<UsagePage ctx={usageContext()} />);
    expect(lines()).toHaveLength(1);
    await period(1);
    expect(lines()).toHaveLength(1);
    await render(<UsagePage ctx={usageContext(true)} />);
    expect(lines()).toHaveLength(0);
    expect(container.textContent).toContain(t('chart.loading'));
    await act(async () => demo.resolve(historyResult([sample(3), sample(4)])));
    expect(lines()).toHaveLength(2);
  });

  it('keeps plot focus while a range loads and after its buckets arrive', async () => {
    request.mockResolvedValue(historyResult([sample(2)]));
    await render(<UsagePage ctx={usageContext()} />);
    // One request per load: once, and again as the effects are replayed.
    expect(new Set(request.mock.calls.map(([path]) => path))).toEqual(
      new Set([
        '/history?hours=168&rollup=1&breakdown=1&chart=1&demo=false',
        // The seven days before, to compare with.
        '/history?hours=336&rollup=1&demo=false',
      ]),
    );
    const plot = container.querySelector<HTMLDivElement>('.chart-plot')!;
    plot.focus();
    const pending = deferred<ReturnType<typeof historyResult>>();
    request.mockReturnValue(pending.promise);
    await press(plot, '1');
    expect(document.activeElement).toBe(plot);
    expect(busy()).toBe('true');
    const day = historyResult([sample(2), sample(3)]);
    await act(async () => pending.resolve(day));
    expect(container.querySelector('.chart-plot')).toBe(plot);
    expect(document.activeElement).toBe(plot);
    expect(busy()).toBe('false');
    await press(plot, '4');
    expect(window.location.hash).toContain('range=lastweek');
    // Nothing was recorded then, so the plot is gone: its place in the page is kept.
    expect(container.querySelector('.chart-plot')).toBeNull();
    expect(document.activeElement!.textContent).toBe(t('usage.lastWeek'));
  });

  it.each(['next', 'latest'] as const)(
    'keeps focus on the plot when %s returns to the current window',
    async (action) => {
      const end = new Date(now.getTime() - 24 * 3600000).toISOString();
      window.history.replaceState(null, '', `/#/usage?range=24h&end=${encodeURIComponent(end)}`);
      const historical = historyResult([sample(26)]);
      historical.chart.end = end;
      historical.chart.start = new Date(Date.parse(end) - 24 * 3600000).toISOString();
      request.mockResolvedValue(historical);
      await render(<UsagePage ctx={usageContext()} />);
      expect(request.mock.calls[0][0]).toBe(
        `/history?hours=24&rollup=1&breakdown=1&chart=1&demo=false&end=${encodeURIComponent(end)}`,
      );
      const plot = container.querySelector<HTMLDivElement>('.chart-plot')!;
      request.mockResolvedValue(historyResult([sample(2)]));
      if (action === 'next') {
        plot.focus();
        await press(plot, ']');
      } else {
        const latest = container.querySelector<HTMLButtonElement>('.cost-window button')!;
        expect(latest.textContent).toBe(t('chart.latest'));
        latest.focus();
        await act(async () => latest.click());
      }
      expect(document.activeElement).toBe(plot);
      expect(window.location.hash).not.toContain('end=');
    },
  );

  it('refreshes only the chart at bucket boundaries and preserves the loaded rollups', async () => {
    request.mockResolvedValue(historyResult([sample(2)]));
    await render(<UsagePage ctx={usageContext()} />);
    const hourly = historyResult([sample(2)]);
    expect(hourly.chart.bucket_seconds).toBe(300);
    const before = request.mock.calls.length;
    const lead = container.querySelector('.cost-lead')!.innerHTML;
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(request).toHaveBeenCalledTimes(before);
    request.mockResolvedValueOnce({ chart: chartFixture([sample(1)]) });
    await act(async () => vi.advanceTimersByTimeAsync(4 * 60000));
    expect(request).toHaveBeenCalledTimes(before + 1);
    expect(request.mock.calls.at(-1)?.[0]).toBe('/history?hours=168&chart=1&demo=false');
    expect(container.querySelector('.cost-lead')!.innerHTML).toBe(lead);
    await render(<UsagePage ctx={usageContext(true)} />);
    const demoCalls = request.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(request).toHaveBeenCalledTimes(demoCalls);
  });

  it('ignores an old bucket refresh after a new history point has loaded', async () => {
    const ctx = usageContext();
    request.mockResolvedValue(historyResult([sample(2)]));
    await render(<UsagePage ctx={ctx} />);
    const old = deferred<{ chart: ReturnType<typeof chartFixture> }>();
    request.mockImplementation((path) =>
      path.includes('rollup=')
        ? Promise.resolve(historyResult([sample(1), sample(0.5)]))
        : old.promise,
    );
    await act(async () => vi.advanceTimersByTimeAsync(5 * 60000));
    ctx.data.history = [sample(0)];
    await render(<UsagePage ctx={ctx} />);
    expect(lines()).toHaveLength(2);
    await act(async () => old.resolve({ chart: chartFixture([sample(3)]) }));
    expect(lines()).toHaveLength(2);
  });

  it('keeps the last chart on a failed refresh and shows the reason and failure time', async () => {
    const ctx = usageContext();
    request.mockResolvedValue(historyResult([sample(2)]));
    await render(<UsagePage ctx={ctx} />);
    const plot = container.querySelector('.chart-plot');
    expect(plot).not.toBeNull();
    request.mockRejectedValue(new Error('Collection unavailable'));
    ctx.data.history = [sample(0)];
    await render(<UsagePage ctx={ctx} />);
    expect(container.querySelector('.chart-plot')).toBe(plot);
    expect(container.textContent).toContain('Collection unavailable');
    expect(container.textContent).toContain(t('chart.failed'));
    expect(container.textContent).toContain(clockTime(now.getTime()));
  });

  it('keeps server bucket geometry fixed as time passes, and leaves no timer behind', async () => {
    const data = chartFixture([sample(23.999)]);
    await render(<Chart data={data} title="GPU use" />);
    const svg = container.querySelector('svg')!;
    const geometry = svg.innerHTML;
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(container.querySelector('svg')).toBe(svg);
    expect(svg.innerHTML).toBe(geometry);
    await render(null);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('tool lifecycle', () => {
  it('keeps slow chat replies and deduplicates overlapping polls', async () => {
    const first = deferred<unknown[]>();
    const second = deferred<unknown[]>();
    let pending = first;
    request.mockImplementation(async (path) =>
      path === '/plugins/chat' ? { channels: [], max_file_mb: 25 } : pending.promise,
    );
    await render(<ChatPage ctx={context('chat')} />);
    pending = second;
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    const message = {
      id: 5,
      channel: 'general',
      at: now.toISOString(),
      author: 'Alice',
      body: 'First reply',
      attachment: null,
    };
    await act(async () => first.resolve([message]));
    expect(container.querySelectorAll('.chat-message')).toHaveLength(1);
    await act(async () => second.resolve([message, { ...message, id: 6, body: 'Second reply' }]));
    expect(container.querySelectorAll('.chat-message')).toHaveLength(2);
    expect(container.textContent).toContain('Second reply');
  });

  it('reports a failing first Chat load after mount or channel change', async () => {
    request.mockImplementation(async (path) => {
      if (path === '/plugins/chat')
        return {
          channels: [
            { id: 'general', label: 'General', kind: 'general' },
            { id: 'research', label: 'Research', kind: 'group' },
          ],
          max_file_mb: 25,
        };
      throw new Error(
        path.includes('channel=research') ? 'Research unavailable' : 'General unavailable',
      );
    });
    await render(<ChatPage ctx={context('chat')} />);
    expect(container.querySelector('.red-text')?.textContent).toContain('General unavailable');
    await click('.chat-channels button:nth-child(2)');
    expect(container.querySelector('.red-text')?.textContent).toContain('Research unavailable');
    expect(container.textContent).not.toContain('General unavailable');
  });

  it('keeps timed, visibility and focus Chat failures silent after the first load', async () => {
    let failing = false;
    request.mockImplementation(async (path) => {
      if (path === '/plugins/chat') return { channels: [], max_file_mb: 25 };
      if (failing) throw new Error('Temporary tunnel failure');
      return [];
    });
    await render(<ChatPage ctx={context('chat')} />);
    failing = true;
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(request).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.red-text')).toBeNull();
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(request).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.red-text')).toBeNull();
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(request).toHaveBeenCalledTimes(3);
    expect(container.querySelector('.red-text')).toBeNull();
    failing = false;
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(request).toHaveBeenCalledTimes(4);
    expect(container.querySelector('.red-text')).toBeNull();
  });

  it('ignores old chat replies after changing channels and resets the cursor on re-enable', async () => {
    const general = deferred<unknown[]>();
    request.mockImplementation(async (path) => {
      if (path === '/plugins/chat')
        return {
          channels: [
            { id: 'general', label: 'General', kind: 'general' },
            { id: 'research', label: 'Research', kind: 'group' },
          ],
          max_file_mb: 25,
        };
      if (path.includes('channel=general')) return general.promise;
      if (path.includes('after=0'))
        return [
          {
            id: 5,
            channel: 'research',
            at: now.toISOString(),
            author: 'Alice',
            body: 'Current channel',
            attachment: null,
          },
        ];
      return [];
    });
    await render(<ChatPage ctx={context('chat')} />);
    await click('.chat-channels button:nth-child(2)');
    expect(container.textContent).toContain('Current channel');
    await act(async () =>
      general.resolve([
        {
          id: 1,
          channel: 'general',
          at: now.toISOString(),
          author: 'Bob',
          body: 'Old channel',
          attachment: null,
        },
      ]),
    );
    expect(container.textContent).not.toContain('Old channel');
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(request).toHaveBeenCalledWith('/plugins/chat/messages?channel=research&after=5');
    expect(container.querySelectorAll('.chat-message')).toHaveLength(1);
    await render(<ChatPage ctx={context('chat', false)} />);
    expect(vi.getTimerCount()).toBe(0);
    await render(<ChatPage ctx={context('chat')} />);
    expect(container.textContent).toContain('Old channel');
    expect(container.textContent).not.toContain('Current channel');
  });

  it('loads notification settings when enabled', async () => {
    request.mockResolvedValue({
      channels: [],
      rules: [],
      kinds: [],
      event_types: [],
      placeholders: [],
      log: [],
      ai_ready: false,
    });
    await render(<NotifyPage ctx={context('notify', false)} />);
    expect(request).not.toHaveBeenCalled();
    await render(<NotifyPage ctx={context('notify')} />);
    expect(request).toHaveBeenCalledWith('/plugins/notify?demo=false');
    expect(container.textContent).toContain('Add channel');
  });
});

it.each(['en', 'zh-CN'] as const)(
  'keeps age and Refresh during collection, and opens the health panel in %s',
  async (locale) => {
    setLocale(locale);
    const data = serverDemo();
    data.as_of = new Date(now.getTime() - 8 * 60000).toISOString();
    data.sources[0].failures = 2;
    data.sources[0].next_due_at = now.toISOString();
    data.refreshing = true;
    data.collecting = [data.sources[1].id];
    const pending = deferred<{ status: string }>();
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/settings') return { language: locale };
      if (path === '/health')
        return {
          polling: true,
          background_errors: {
            'collector:schedule': { at: now.toISOString(), error: 'schedule failed' },
          },
          unreadable_rows: { snapshots: 2 },
        };
      if (path === '/refresh') return pending.promise;
      return [];
    });
    await render(<App />);
    expect(container.querySelector('.banner.red[role="alert"]')?.textContent).toContain(
      t('health.collectorFault'),
    );
    // A stopped service takes the place of the age, which stays in the tooltip.
    const pill = container.querySelector<HTMLButtonElement>('.health-pill')!;
    expect(pill.textContent).toBe(t('health.collectorFault'));
    expect(pill.title).toBe(dateTime(readAt(data)));
    expect(pill.getAttribute('aria-label')).toBe(
      t('health.accessible', { title: t('health.title'), status: t('health.collectorFault') }),
    );
    // Collection in progress is the Refresh button's busy state and tooltip, not a text count.
    const refresh = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('topbar.refresh')}"]`,
    )!;
    expect(container.querySelector('.collecting-count')).toBeNull();
    expect(container.textContent).not.toContain(t('health.collecting', { count: 1 }));
    // A turning icon and the title; aria-busy is for regions, and the page would never settle.
    expect(refresh.hasAttribute('aria-busy')).toBe(false);
    expect(refresh.querySelector('svg')?.classList.contains('spin')).toBe(true);
    expect(refresh.title).toBe(t('health.collecting', { count: 1 }));
    expect(refresh.disabled).toBe(false);
    await click(`button[aria-label="${t('topbar.refresh')}"]`);
    // It says that it is busy and keeps the focus, which a disabled button would lose.
    expect(refresh.getAttribute('aria-disabled')).toBe('true');
    expect(refresh.disabled).toBe(false);
    await act(async () => pending.resolve({ status: 'running' }));
    expect(refresh.disabled).toBe(false);
    pill.focus();
    await click('.health-pill');
    const panel = container.querySelector('[role="dialog"]')!;
    expect(panel.textContent).toContain(t('health.unreadable', { count: 2 }));
    expect(panel.textContent).toContain('schedule failed');
    // The panel says what is wrong and links to where it is dealt with.
    expect(panel.querySelector('a[href="#/sources"]')?.textContent).toBe(t('nav.sources'));
    const reads = () => request.mock.calls.filter(([path]) => path === '/refresh').length;
    const before = reads();
    await act(async () => panel.querySelector<HTMLButtonElement>('footer button')!.click());
    expect(reads()).toBe(before + 1);
    // Escape closes the panel; the notification goes by Escape once nothing else is open.
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('.toasts')?.textContent).not.toBe('');
    expect(document.activeElement).toBe(pill);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container.querySelector('.toasts')?.textContent).toBe('');
    expect(document.activeElement).toBe(pill);
    for (const page of ['settings', 'toolbox', 'notify', 'chat']) {
      await act(async () => {
        window.location.hash = `#/${page}`;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(container.querySelector('.banner.red[role="alert"]')).toBeNull();
      expect(container.querySelector('.health-pill')).not.toBeNull();
      expect(container.querySelector(`button[aria-label="${t('topbar.refresh')}"]`)).toBeNull();
    }
  },
);

it('panel collection actions only reload example data', async () => {
  const data = serverDemo();
  window.history.replaceState(null, '', '/?demo=true');
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/settings') return { language: 'en' };
    return [];
  });
  await render(<App />);
  await click('.health-pill');
  const actions = container.querySelectorAll<HTMLButtonElement>('.health-panel button.button');
  expect(actions.length).toBeGreaterThan(0);
  for (const button of actions) await act(async () => button.click());
  expect(request.mock.calls.some(([, body]) => body !== undefined)).toBe(false);
});

it.each(['en', 'zh-CN'] as const)(
  'does not repeat Unknown in the pill accessible name in %s',
  async (locale) => {
    setLocale(locale);
    const pending = deferred<Dashboard>();
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return pending.promise;
      if (path === '/settings') return { language: locale };
      return [];
    });
    await render(<App />);
    const pill = container.querySelector<HTMLButtonElement>('.health-pill')!;
    expect(pill.getAttribute('aria-label')).toBe(
      t('health.accessible', {
        title: t('health.title'),
        status: t('health.unknown'),
      }),
    );
    expect(pill.title).toBe(t('health.unknown'));
    await act(async () => pending.resolve(serverDemo()));
  },
);

describe.each(['en', 'zh-CN'] as const)('health panel details in %s', (locale) => {
  it('says how many connections are being updated, and closes only on a press outside', async () => {
    setLocale(locale);
    const data = serverDemo();
    data.sources = [{ ...data.sources[0], status: 'ready' }];
    data.collecting = [data.sources[0].id];
    const close = vi.fn();
    const panel = () => (
      <HealthPanel
        state={computeHealth(data, null, null, false, false)}
        data={data}
        busy={false}
        refresh={vi.fn()}
        close={close}
      />
    );
    const updating = () => t('health.collecting', { count: 1 });
    await render(panel());
    expect(container.textContent).toContain(updating());
    await act(async () => {
      container
        .querySelector('.health-panel')!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      document.body.click();
    });
    expect(close).not.toHaveBeenCalled();
    await act(async () =>
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
    );
    expect(close).toHaveBeenCalledOnce();
    data.collecting = [];
    await render(panel());
    expect(container.textContent).not.toContain(updating());
  });

  it.each([false, true])(
    'labels retained nodes with the oldest age or unknown (missing time: %s)',
    async (missingTime) => {
      setLocale(locale);
      const data = serverDemo();
      const source = data.sources[0];
      data.sources = [{ ...source, capabilities: ['jobs', 'instances'] }];
      const oldest = '2026-10-13T10:00:00Z';
      data.nodes = [
        { ...data.nodes[0], source_id: source.id, observed_at: now.toISOString() },
        {
          ...data.nodes[0],
          id: 'node-b',
          source_id: source.id,
          observed_at: missingTime ? null : oldest,
        },
        { ...data.nodes[0], id: 'node-c', source_id: 'other-source', observed_at: null },
      ];
      await render(
        <HealthPanel
          state={computeHealth(data, null, null, false, false)}
          data={data}
          busy={false}
          refresh={vi.fn()}
          close={vi.fn()}
        />,
      );
      expect(container.textContent).toContain(
        t('health.retained', {
          inventory: t('health.inventory.nodes'),
          time: missingTime ? t('health.unknown') : relativeTime(oldest),
        }),
      );
    },
  );

  it('shows enabled plugin faults with a Toolbox link', async () => {
    setLocale(locale);
    const data = serverDemo();
    const state = computeHealth(
      data,
      {
        status: 'ok',
        started_at: '',
        database_path: '',
        polling: true,
        ssh_installed: true,
        source_count: 1,
        plugins: { notify: { enabled: true } },
        background_errors: { 'notify:events': { at: now.toISOString(), error: 'delivery failed' } },
      },
      null,
      false,
      false,
    );
    expect(state.level).toBe('error');
    expect(state.label).toBe(t('health.pluginFault'));
    await render(
      <HealthPanel state={state} data={data} busy={false} refresh={vi.fn()} close={vi.fn()} />,
    );
    expect(container.textContent).toContain(t('health.pluginFault'));
    expect(container.textContent).toContain('notify:events: delivery failed');
    expect(container.querySelector('a[href="#/toolbox"]')?.textContent).toBe(t('nav.toolbox'));
  });
});

it.each(['en', 'zh-CN'] as const)(
  'renders one server attention count and opens diagnosis without testing in %s',
  async (locale) => {
    const data = serverDemo();
    const source = data.sources[0];
    source.error = { code: 'ssh_timeout' };
    data.attention = [
      {
        key: `source_failed:${source.id}`,
        kind: 'source_failed',
        subject: { kind: 'source', id: source.id, name: source.name },
        severity: 'error',
        message: { code: 'attention_source_failed', name: source.name },
        details: [{ code: 'ssh_timeout' }, 'second detail'],
        since: source.last_success,
        observed_at: source.last_attempt,
        next_attempt: source.next_due_at!,
        action: 'diagnose',
      },
    ];
    data.attention_count = 1;
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/settings') return { language: locale };
      if (path === '/health') return null;
      return [];
    });
    await render(<App />);
    expect(attentionCount()).toBe('1');
    expect(activeRows()).toHaveLength(1);
    // One sentence: whose login, and what is wrong; the rest is one click away.
    const item = activeRows()[0];
    const row = item.querySelector('.attention-open')!;
    const title = t('source.cause.timeout', { name: `${source.name} · ${source.username}` });
    expect(row.querySelector('.attention-title')?.textContent).toBe(title);
    expect(row.textContent).toContain(t('overview.fix'));
    expect(item.querySelector('small')).toBeNull();
    const line = item.textContent;
    expect(line).not.toContain('second detail');
    expect(line).not.toContain(dateTime(source.next_due_at));
    expect(row.hasAttribute('title')).toBe(false);
    expect(item.querySelector('.sr-only')).toBeNull();
    expect(item.innerHTML).not.toContain('second detail');
    // One control: dismiss, named after the row it dismisses.
    const dismiss = item.querySelectorAll<HTMLButtonElement>('button.attention-dismiss');
    expect(dismiss).toHaveLength(1);
    expect(dismiss[0].getAttribute('aria-label')).toBe(t('attention.dismiss', { title }));
    expect(item.querySelectorAll('button')).toHaveLength(2);
    await click('#attention .attention-open');
    // The row opens the source's reading pane, named after the source.
    expect(routeParams().get('source')).toBe(source.id);
    expect(routeParams().get('repair')).toBeNull();
    const dialog = container.querySelector('.drawer:has(.connection-panel)')!;
    expect(dialog.querySelector('h2#modal-title')?.textContent).toBe(
      [source.name, source.username].filter(Boolean).join(' · '),
    );
    expect(container.querySelector('.modal-close')).toBeNull();
    // The cause is the answer, under a heading that already names the login; the absolute next
    // try waits in the schedule.
    expect(dialog.querySelector('.connection-answer .figure')?.textContent).toBe(
      t('source.cause.timeout', { name: source.name }),
    );
    expect(dialog.querySelector('.folds dl.kv')?.textContent).toContain(
      dateTime(source.next_due_at),
    );
    expect(dialog.querySelector('form')).toBeNull();
    expect(request.mock.calls.filter(([path]) => path.endsWith('/check'))).toHaveLength(0);
    const test = dialog.querySelector<HTMLButtonElement>('.drawer-actions .button.primary')!;
    expect(test.textContent).toBe(t('sources.testConnection'));
    await act(async () => test.click());
    expect(
      request.mock.calls.some(
        ([path, body]) =>
          path === `/sources/${encodeURIComponent(source.id)}/check` && body != null,
      ),
    ).toBe(true);
    const firstCalls = request.mock.calls.filter(([path]) => path.endsWith('/check')).length;
    expect(test.disabled).toBe(false);
    await act(async () => test.click());
    expect(request.mock.calls.filter(([path]) => path.endsWith('/check')).length).toBeGreaterThan(
      firstCalls,
    );
  },
);

it('keeps service attention visible before any sources are connected', async () => {
  const data = dashboard('Cluster A');
  data.sources = [];
  data.attention = [
    {
      key: 'service_loop_failed:collector:schedule',
      mutable: false,
      kind: 'service_loop_failed',
      subject: { kind: 'service', id: 'collector:schedule', name: 'collector:schedule' },
      severity: 'error',
      message: { code: 'attention_service_loop_failed', name: 'collector:schedule' },
      details: ['Scheduler stopped'],
      since: null,
      observed_at: null,
      next_attempt: null,
      action: 'health',
    },
  ];
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/settings') return { language: 'en' };
    if (path === '/health') return null;
    return [];
  });
  await render(<App />);
  // The row names the service fault in one line; its cause is in the health panel it opens.
  expect(activeRows()).toHaveLength(1);
  expect(activeRows()[0].querySelector('.attention-title')?.textContent).toBe(
    attentionText(data.attention![0], []),
  );
  // A service fault cannot be dismissed: the row's only button opens it.
  expect(container.querySelector('#attention .attention-dismiss')).toBeNull();
  expect(activeRows()[0].querySelectorAll('button')).toHaveLength(1);
  // With nothing connected the page still says how to start.
  expect(container.querySelector('.first-start')).not.toBeNull();
  await click('#attention .attention-open');
  expect(container.querySelector('.health-panel')).not.toBeNull();
});

it.each(['en', 'zh-CN'] as const)('keeps example diagnosis read-only in %s', async (locale) => {
  setLocale(locale);
  const source = serverDemo().sources[0];
  source.error = { code: 'ssh_timeout' };
  await render(<SourceDiagnosis source={source} demo drivers={[]} />);
  const button = container.querySelector<HTMLButtonElement>('.drawer-actions button')!;
  expect(button.textContent).toBe(t('sources.testConnection'));
  // What is wrong comes before what to press.
  expect(
    container.querySelector('.connection-answer')!.compareDocumentPosition(button) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // As in a machine's panel: grey, with the reason in sight, and nothing is sent.
  expect(button.disabled).toBe(true);
  expect(container.querySelector('.drawer-actions')!.textContent).toContain(
    t('instance.offInDemo'),
  );
  // Only whether the service reads on its own is asked; nothing is run.
  expect(request.mock.calls.filter(([path]) => path !== '/health')).toEqual([]);
});

it.each(['en', 'zh-CN'] as const)('says a failed SSH check with its fix in %s', async (locale) => {
  const data = serverDemo();
  const item = data.attention!.find((entry) => entry.kind === 'instance_ssh_failed')!;
  delete item.muted;
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/settings') return { language: locale };
    if (path === '/health') return null;
    return [];
  });
  await render(<App />);
  const row = container.querySelector(rowOf(item))!;
  expect(row.textContent).toContain(t('source.cause.key', { name: item.subject.name }));
  expect(row.textContent).toContain(t('overview.fix'));
  // No clock in the line; the times are in the detail it opens.
  expect(row.textContent).not.toContain(dateTime(item.observed_at));
});

it.each(['en', 'zh-CN'] as const)(
  'localizes diagnosis for a source never collected in %s',
  async (locale) => {
    setLocale(locale);
    const source = { ...serverDemo().sources[0], username: '', last_success: null };
    Object.assign(source, { error: null, stale: false });
    const driver = {
      ...driverInfo([], source.driver),
      label: { en: 'Example scheduler', 'zh-CN': '示例调度器' },
    };
    await render(<SourceDiagnosis source={source} demo={false} drivers={[driver]} />);
    // Never collected: the state says so and the last update is an honest never.
    expect(sourceState(source)).toBe('configured');
    expect(container.querySelector('.connection-answer .figure')!.textContent).toBe(
      t('status.configured'),
    );
    // The localized driver leads the quiet line; without a login, nothing stands for one.
    expect(container.querySelector('.connection-answer .meta')!.textContent).toBe(
      [driver.label[locale], source.credential, t('time.never')].filter(Boolean).join(' · '),
    );
    expect(container.textContent).not.toContain('{');
    expect(request.mock.calls.filter(([path]) => path !== '/health')).toEqual([]);
  },
);

it.each(['instance', 'toolbox'] as const)('opens the %s attention target', async (action) => {
  const data = serverDemo();
  const instance = data.instances.find((row) => row.id === 'example:runpod:demo-pod')!;
  data.attention = [
    action === 'instance'
      ? data.attention!.find((item) => item.kind === 'instance_ssh_failed')!
      : {
          ...data.attention![0],
          key: 'plugin_error:example',
          kind: 'plugin_error',
          subject: { kind: 'plugin', id: 'example', name: 'Example' },
          message: { code: 'attention_plugin_error', name: 'Example' },
          action,
        },
  ];
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/settings') return { language: 'en' };
    if (path === '/health') return null;
    return [];
  });
  await render(<App />);
  await click('#attention li:not(.failed-jobs, .attention-all) button');
  if (action === 'instance') {
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(instance.name);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(instance.host);
  } else {
    expect(window.location.hash).toBe('#/toolbox');
    await act(async () => window.dispatchEvent(new HashChangeEvent('hashchange')));
    expect(container.querySelector('a[href="#/toolbox"]')?.getAttribute('aria-current')).toBe(
      'page',
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  }
});

describe('visible dashboard polling', () => {
  it.each([false, true])(
    'an unchanged poll makes zero React commits (coarse=%s)',
    async (coarse) => {
      vi.stubGlobal('matchMedia', () => ({
        matches: coarse,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      const data = { ...dashboard('Cluster A'), token: 'live-token' };
      request.mockImplementation(async (path) => {
        if (path.startsWith('/dashboard'))
          return path.includes('since=')
            ? { unchanged: true, token: data.token }
            : structuredClone(data);
        if (path === '/settings') return { language: 'en' };
        if (
          path.startsWith('/health') ||
          path.startsWith('/toolbox') ||
          path.startsWith('/nodes')
        ) {
          if (path.includes('since=')) return { unchanged: true, token: 'aux-token' };
          const value = path === '/health' ? { status: 'ok', polling: true } : [];
          responseTokens.set(value, 'aux-token');
          return value;
        }
        return [];
      });
      window.history.replaceState(null, '', '/#/jobs');
      const commits = vi.fn();
      await render(
        <Profiler id="app" onRender={commits}>
          <App />
        </Profiler>,
      );
      commits.mockClear();
      request.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(coarse ? 30000 : 10000));
      expect(request).toHaveBeenCalledWith('/dashboard?demo=false&since=live-token');
      for (const path of [
        '/health?since=aux-token',
        '/toolbox?since=aux-token',
        '/nodes?demo=false&since=aux-token',
      ])
        expect(request).toHaveBeenCalledWith(path);
      expect(commits).not.toHaveBeenCalled();
    },
  );

  function mockDashboard(data: Dashboard) {
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard'))
        return path.includes(`since=${data.token}`) ? { unchanged: true, token: data.token } : data;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      if (path === '/refresh') return { status: 'started' };
      if (path.endsWith('/probe'))
        return {
          ...data.instances.find((item) => path.includes(encodeURIComponent(item.id))),
          name: 'Probed machine',
        };
      return [];
    });
  }

  it('retains an unchanged dashboard and polls auxiliary state, but sends nothing while hidden', async () => {
    const data = { ...dashboard('Cluster A'), token: 'live-token' };
    mockDashboard(data);
    window.history.replaceState(null, '', '/#/activity?type=jobs');
    await render(<App />);
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(request).toHaveBeenCalledWith('/dashboard?demo=false&since=live-token');
    for (const path of ['/health', '/toolbox', '/nodes?demo=false'])
      expect(request).toHaveBeenCalledWith(path);
    // The page stays: an unchanged answer does not send it back to loading.
    expect(container.querySelector('.history-bar')).not.toBeNull();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    request.mockClear();
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(request).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(request).toHaveBeenCalledWith('/dashboard?demo=false&since=live-token');
    expect(request.mock.calls.some(([path]) => /^\/events\?.*category=jobs/.test(path))).toBe(true);
    request.mockClear();
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(request).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(request).toHaveBeenCalledWith('/dashboard?demo=false&since=live-token');
    await render(null);
    request.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('follows Refresh every second for sixty seconds while collecting, with auxiliaries only every ten', async () => {
    const data = {
      ...serverDemo(),
      mode: 'live' as const,
      token: 'live-token',
      collecting: ['source-a'],
    };
    mockDashboard(data);
    await render(<App />);
    request.mockClear();
    await click(`button[aria-label="${t('topbar.refresh')}"]`);
    expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(request).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/dashboard?demo=false&since=live-token',
    ]);
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(9);
    for (const path of ['/health', '/toolbox', '/nodes?demo=false'])
      expect(request.mock.calls.filter(([each]) => each === path)).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(50000));
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(9999));
    expect(request).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(request).toHaveBeenCalledWith('/dashboard?demo=false&since=live-token');
  });

  it.each(['refresh', 'probe', 'add'] as const)(
    'does not start following after a failed %s',
    async (action) => {
      const data = { ...serverDemo(), mode: 'live' as const, token: 'live-token' };
      mockDashboard(data);
      if (action !== 'refresh') window.history.replaceState(null, '', '/#/cloud');
      await render(<App />);
      if (action === 'probe') await click('.item-open');
      if (action === 'add') await openMachineForm();
      request.mockRejectedValueOnce(new Error('Request failed'));
      if (action === 'refresh') await click(`button[aria-label="${t('topbar.refresh')}"]`);
      if (action === 'probe') await click('.drawer-actions > button.button');
      if (action === 'add') {
        await act(async () => {
          container
            .querySelector('form')!
            .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        });
      }
      expect(container.textContent).toContain('Request failed');
      request.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(9999));
      expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(0);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
    },
  );

  it('lets a slow follow-up finish without piling up requests or discarding its data', async () => {
    const data = { ...dashboard('Cluster A'), token: 'live-token', collecting: ['source-a'] };
    const slow = deferred<Dashboard>();
    let pending = false;
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return pending ? slow.promise : data;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      if (path === '/refresh') return { status: 'started' };
      return [];
    });
    await render(<App />);
    await click(`button[aria-label="${t('topbar.refresh')}"]`);
    pending = true;
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
    await act(async () =>
      slow.resolve({
        ...dashboard('Updated cluster'),
        token: 'next-token',
        collecting: ['source-a'],
      }),
    );
    expect(container.textContent).toContain('Updated cluster');
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(request).toHaveBeenCalledWith('/dashboard?demo=false&since=next-token');
  });

  it.each([1000, 10000])(
    'supersedes a hung poll after ten seconds at the %i ms cadence and ignores its late reply',
    async (cadence) => {
      const original = { ...dashboard('Cluster A'), token: 'live-token', collecting: ['source-a'] };
      const newer = {
        ...dashboard('Updated cluster'),
        token: 'next-token',
        collecting: ['source-a'],
      };
      const hung = deferred<Dashboard>();
      let reply: Dashboard | Promise<Dashboard> = original;
      request.mockImplementation(async (path) => {
        if (path.startsWith('/dashboard')) return reply;
        if (path === '/settings') return { language: 'en' };
        if (path === '/health') return null;
        if (path === '/refresh') return { status: 'started' };
        return [];
      });
      await render(<App />);
      if (cadence === 1000) await click(`button[aria-label="${t('topbar.refresh')}"]`);
      reply = hung.promise;
      request.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(cadence));
      expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
      await act(async () => vi.advanceTimersByTimeAsync(9999));
      expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
      reply = newer;
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(2);
      expect(container.textContent).toContain('Updated cluster');
      await act(async () => hung.resolve(original));
      expect(container.textContent).toContain('Updated cluster');
      expect(container.textContent).not.toContain('Cluster A');
      request.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(cadence));
      expect(request).toHaveBeenCalledWith('/dashboard?demo=false&since=next-token');
    },
  );

  it('drops the previous mode token and refreshes Activity when the token changes', async () => {
    let data = { ...dashboard('Cluster A'), token: 'live-token' };
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard'))
        return path.includes(`since=${data.token}`) ? { unchanged: true, token: data.token } : data;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      return [];
    });
    window.history.replaceState(null, '', '/#/activity?type=jobs');
    await render(<App />);
    request.mockClear();
    data = { ...data, token: 'next-token' };
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(request.mock.calls.some(([path]) => /^\/events\?.*category=jobs/.test(path))).toBe(true);
    request.mockClear();
    await switchMode();
    expect(request).toHaveBeenCalledWith('/dashboard?demo=true');
    expect(request.mock.calls.some(([path]) => path.includes('demo=true&since='))).toBe(false);
  });

  it('keeps relative ages moving when the dashboard and auxiliary state do not change', async () => {
    const data = { ...dashboard('Cluster A'), token: 'live-token', as_of: now.toISOString() };
    mockDashboard(data);
    await render(<App />);
    const before = container.querySelector('.health-pill')!.textContent;
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(container.querySelector('.health-pill')!.textContent).not.toBe(before);
    expect(container.querySelector('.health-pill')!.textContent).toContain(
      t('time.minutesAgo', { count: 1 }),
    );
  });

  it('pauses Chat polling and resumes immediately on visibility and focus', async () => {
    request.mockImplementation(async (path) =>
      path === '/plugins/chat' ? { channels: [], max_file_mb: 25 } : [],
    );
    await render(<ChatPage ctx={context('chat')} />);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    expect(request).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(request).toHaveBeenCalledWith('/plugins/chat/messages?channel=general&after=0');
    request.mockClear();
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(request).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(request).toHaveBeenCalledWith('/plugins/chat/messages?channel=general&after=0');
  });
});

it('announces health without clock chatter and names each link in the health panel', async () => {
  const data = serverDemo();
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/health') return { status: 'ok', polling: true };
    return [];
  });
  await render(<App />);
  const live = container.querySelector('.toasts[role="status"]')!;
  const before = live.textContent;
  expect(before).toBe(''); // Initial inventory is silent; only later transitions announce.
  expect(live.closest('button')).toBeNull();
  expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(live.textContent).toBe(before);
  await click('.health-pill');
  const links = [...container.querySelectorAll<HTMLAnchorElement>('.health-panel li a')];
  expect(links.length).toBeGreaterThan(1);
  expect(new Set(links.map((link) => link.textContent)).size).toBe(links.length);
  for (const link of links) expect(link.getAttribute('href')).toContain('#/sources?source=');
});

it('keeps real host identifiers out of example collection-machine text', async () => {
  const data = serverDemo();
  window.history.replaceState(
    null,
    '',
    `/?demo=true#/sources?source=${encodeURIComponent(data.sources[0].id)}`,
  );
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/health')
      return { status: 'ok', server_host: 'private-host-fixture', polling: true };
    return [];
  });
  await render(<App />);
  expect(container.textContent).not.toContain('private-host-fixture');
  expect(container.querySelector('.drawer:has(.connection-panel)')?.textContent).toContain(
    t('connection.client'),
  );
});

it.each(['queued', 'syncing'])(
  'does not call an active %s source overdue in attention or diagnosis',
  async (state) => {
    const data = serverDemo();
    const source = data.sources.find((source) => source.stale && !source.error)!;
    source.next_due_at = new Date(now.getTime() - 10 * 60000).toISOString();
    source.status = state === 'syncing' ? 'syncing' : 'ready';
    data.collecting = state === 'queued' ? [source.id] : [];
    data.attention = data.attention!.filter((item) => item.subject.id === source.id);
    data.attention[0].next_attempt = source.next_due_at;
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/health') return null;
      return [];
    });
    await render(<App />);
    const next = dateTime(source.next_due_at);
    // The row keeps one relative age; the next try is not inlined.
    expect(container.querySelector('#attention')?.textContent).not.toContain(next);
    await click('#attention li:not(.failed-jobs, .attention-all) button');
    const dialog = container.querySelector('.drawer:has(.connection-panel)')!;
    // The schedule keeps the next try, and does not call it late while it is collecting.
    const nextTry = [...dialog.querySelectorAll('.folds dl.kv > div')].find(
      (fact) => fact.querySelector('dt')?.textContent === t('sources.nextTry'),
    );
    expect(nextTry?.querySelector('dd')?.textContent).toBe(dateTime(source.next_due_at));
    expect(dialog.querySelector('.red-text')).toBeNull();
  },
);

it.each(['en', 'zh-CN'] as const)(
  'saves selected job outcomes from Notify in %s',
  async (locale) => {
    setLocale(locale);
    request.mockResolvedValue({
      channels: [{ id: 'team', name: 'Team', kind: 'webhook', config: {} }],
      rules: [],
      kinds: [],
      event_types: ['job.finished', 'job.started'],
      placeholders: ['outcome'],
      log: [],
      ai_ready: false,
    });
    await render(<NotifyPage ctx={{ ...context('notify'), groups: [], attention: [] }} />);
    const add = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes(t('notify.addRule')),
    );
    await act(async () => add!.click());
    expect(container.textContent).toContain(t('notify.rule.outcomes'));
    expect(container.textContent).toContain(t('notify.rule.outcomesHint'));
    const finished = container.querySelector<HTMLInputElement>(
      'input[name="events"][value="job.finished"]',
    )!;
    finished.checked = false;
    const previewButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === t('notify.preview'),
    )!;
    request.mockResolvedValueOnce({ subject: 'Preview', body: 'Sample', example: true });
    await act(async () => previewButton.click());
    expect(container.textContent).toContain(t('notify.preview.example'));
    // Of the AI model only where the rule asks one.
    expect(container.textContent).not.toContain(t('notify.preview.plain'));
    expect(request).toHaveBeenCalledWith(
      '/plugins/notify/rules/preview',
      expect.objectContaining({ events: ['job.finished'], outcomes: EMPTY_RULE.outcomes }),
    );
    finished.checked = true;
    const outcomes = container.querySelectorAll<HTMLInputElement>('input[name="outcomes"]');
    expect(outcomes).toHaveLength(10);
    // Nothing preset: a new rule about jobs that end is about every outcome.
    expect([...outcomes].filter((checkbox) => checkbox.checked)).toEqual([]);
    for (const checkbox of outcomes) checkbox.checked = checkbox.value === 'timeout';
    container.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'Timeouts';
    await act(async () =>
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    expect(request).toHaveBeenCalledWith(
      '/plugins/notify/rules',
      expect.objectContaining({ events: ['job.finished'], outcomes: ['timeout'] }),
      'POST',
    );
  },
);

it.each(['en', 'zh-CN'] as const)('words saved Notify outcome filters in %s', async (language) => {
  setLocale(language);
  const rule = (id: string, outcomes = EMPTY_RULE.outcomes) => ({
    ...EMPTY_RULE,
    id,
    name: id,
    channels: ['team'],
    outcomes,
  });
  request.mockResolvedValue({
    channels: [{ id: 'team', name: 'Team', kind: 'webhook', config: {} }],
    rules: [
      rule('failures'),
      rule('all', []),
      rule('both', [...EMPTY_RULE.outcomes!, 'completed']),
    ],
    kinds: [],
    event_types: ['job.finished'],
    placeholders: [],
    log: [],
    ai_ready: false,
  });
  await render(<NotifyPage ctx={{ ...context('notify'), groups: [], attention: [] }} />);
  // The idle rule's own line leads to Settings, where its limits are set.
  const summaries = Array.from(container.querySelectorAll('.notify-list li .meta'))
    .filter((row) => !row.querySelector('a'))
    .map((row) => row.textContent);
  const label = t('notify.tell.ended');
  const both = [...EMPTY_RULE.outcomes!, 'completed']
    .map((outcome) => t(OUTCOME_LABELS[outcome]))
    .join(t('common.listSeparator'));
  // The rule that answers "A job fails" says where only; its question says the rest.
  expect(container.querySelector('.notify-list li strong')!.textContent).toBe(
    t('notify.tell.failed'),
  );
  expect(summaries.slice(0, 3)).toEqual([
    '→\u00a0Team',
    `${label} →\u00a0Team`,
    // Success is in it too, so "A job fails" alone would not be the whole truth.
    `${t('notify.rule.filteredOutcomes', { event: label, outcomes: both })} →\u00a0Team`,
  ]);
});

it.each([
  ['en', false],
  ['zh-CN', false],
  ['en', true],
  ['zh-CN', true],
] as const)('expands a collection in Activity in %s (capped: %s)', async (language, capped) => {
  setLocale(language);
  const count = capped ? 60 : 3;
  const children: DeckEvent[] = Array.from({ length: capped ? 50 : 3 }, (_, index) => ({
    id: index + 1,
    type: 'job.finished',
    source_id: 'cluster-a',
    at: now.toISOString(),
    data: {
      outcome: ['completed', 'failed', 'unknown'][index % 3],
      observed_at: now.toISOString(),
      since: '2026-10-13T08:00:00Z',
      job: {
        id: `cluster-a:100_${index}`,
        name: 'sweep',
        array_id: '100',
        array_index: String(index),
      },
    },
  }));
  request.mockResolvedValue([
    {
      ...children[2],
      group: {
        count,
        ids: Array.from({ length: count }, (_, i) => i + 1),
        first_at: now.toISOString(),
        last_at: now.toISOString(),
        names: [{ name: 'sweep', count }],
        events: children,
      },
    },
  ]);
  await render(<ActivityPage ctx={activityContext()} />);
  expect(request).toHaveBeenCalledWith(
    '/events?demo=false&group=1&delivery=true&range=24h&category=jobs&limit=30',
  );
  const summary = container.querySelector('summary')!;
  expect(summary.textContent).toContain(`sweep\u00a0· ${t('jobs.run.tasks', { count })}`);
  expect(summary.textContent).toContain(t('job.state.ended'));
  expect(container.querySelector('details')!.open).toBe(false);
  await click('summary');
  expect(container.querySelector('details')!.open).toBe(true);
  // A long group shows its first ten and a button for the rest.
  expect(container.querySelectorAll('details li')).toHaveLength(capped ? 11 : 3);
  const rest = container.querySelector<HTMLButtonElement>('.history-rest button');
  if (capped) {
    expect(rest!.textContent).toBe(t('history.showRest', { count: 50 }));
    // The others are read from the log by the ids the batch names.
    request.mockResolvedValue(
      Array.from({ length: 10 }, (_, index) => ({ ...children[0], id: 60 - index })),
    );
    await act(async () => rest!.click());
    expect(request).toHaveBeenLastCalledWith(
      '/events?demo=false&delivery=true&include=changes&limit=200&before_id=61',
    );
    expect(container.querySelectorAll('details li')).toHaveLength(60);
    expect(container.querySelector('.history-rest')).toBeNull();
  } else {
    expect(rest).toBeNull();
  }
  for (let index = 0; index < 3; index++) {
    expect(container.querySelectorAll('details li')[index].textContent).toContain(
      `sweep [100_${index}]`,
    );
  }
  for (const outcome of [OUTCOME_LABELS.completed, OUTCOME_LABELS.failed, 'job.outcomeUnknown']) {
    expect(container.querySelector('details')!.textContent).toContain(t(outcome as MessageKey));
  }
  expect(summary.textContent).toContain(
    t('event.between', {
      start: new Date('2026-10-13T08:00:00Z').toLocaleTimeString(language, {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
      }),
      end: now.toLocaleTimeString(language, { hour12: false, hour: '2-digit', minute: '2-digit' }),
    }),
  );
  await click('summary');
  expect(container.querySelector('details')!.open).toBe(false);
});

it.each(['en', 'zh-CN'] as const)(
  'shows grouped Notify delivery counts in %s',
  async (language) => {
    setLocale(language);
    request.mockResolvedValue({
      channels: [],
      rules: [],
      kinds: [],
      event_types: [],
      placeholders: [],
      ai_ready: false,
      log: [{ id: 1, at: now.toISOString(), status: 'grouped', count: 50, digest: 1 }],
    });
    await render(<NotifyPage ctx={{ ...context('notify'), groups: [] }} />);
    expect(container.textContent).toContain(t('notify.status.grouped'));
    expect(container.textContent).toContain(t('notify.groupedCount', { count: 50 }));
  },
);

it.each(['en', 'zh-CN'] as const)(
  'labels suppressed digests without claiming a message in %s',
  async (language) => {
    setLocale(language);
    request.mockResolvedValue({
      channels: [],
      rules: [],
      kinds: [],
      event_types: [],
      placeholders: [],
      ai_ready: false,
      log: [{ id: 1, at: now.toISOString(), status: 'suppressed', count: 600, digest: 1 }],
    });
    await render(<NotifyPage ctx={{ ...context('notify'), groups: [] }} />);
    expect(container.textContent).toContain(t('notify.suppressedCount', { count: 600 }));
    expect(container.textContent).not.toContain(t('notify.groupCount', { count: 600 }));
  },
);

it.each(['en', 'zh-CN'] as const)(
  'shows message counts only for channel deliveries in %s',
  async (language) => {
    setLocale(language);
    request.mockResolvedValue({
      channels: [],
      rules: [],
      kinds: [],
      event_types: [],
      placeholders: [],
      ai_ready: false,
      log: [
        { id: 1, at: now.toISOString(), status: 'failed', count: 3 },
        { id: 2, at: now.toISOString(), status: 'sent', channel: 'team', count: 0 },
        { id: 3, at: now.toISOString(), status: 'sent', channel: 'team', count: 4 },
        { id: 4, at: now.toISOString(), status: 'failed', channel: 'team', count: 5 },
      ],
    });
    await render(<NotifyPage ctx={{ ...context('notify'), groups: [], attention: [] }} />);
    const all = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === t('notify.showAll', { count: 4 }),
    )!;
    await act(async () => all.click());
    expect(container.textContent).not.toContain(t('notify.groupCount', { count: 3 }));
    expect(container.textContent).toContain(t('notify.groupCount', { count: 4 }));
    expect(container.textContent).toContain(t('notify.groupCount', { count: 5 }));
    // The list of what was sent comes last; a row without a subject says so with a dash.
    const sent = [...container.querySelectorAll('.notify-list')].at(-1)!.querySelectorAll('li');
    expect(sent[1].querySelector('.grow > span')!.textContent).toBe('—');
  },
);

it.each(['en', 'zh-CN'] as const)(
  'renders gap rows without job actions in %s',
  async (language) => {
    setLocale(language);
    const rows: DeckEvent[] = [
      {
        id: 2,
        type: 'source.gap',
        at: now.toISOString(),
        source_id: 'cluster-a-alice',
        data: {
          source_name: 'Cluster A',
          unobserved_from: '2026-10-11T08:00:00Z',
          unobserved_to: now.toISOString(),
          failures_checked_from: '2026-10-12T12:00:00Z',
        },
      },
      {
        id: 1,
        type: 'service.gap',
        at: now.toISOString(),
        source_id: null,
        data: { from: '2026-10-12T16:00:00Z', to: now.toISOString() },
      },
    ];
    request.mockResolvedValue(rows);
    // The Activity page lists gaps under their own filter; a row's details carry the period.
    window.history.replaceState(null, '', '/#/activity?type=gaps');
    await render(<ActivityPage ctx={activityContext()} />);
    const details = [...container.querySelectorAll('.activity-detail-text')].map(
      (node) => node.textContent,
    );
    expect(details).toHaveLength(2);
    expect(details[0]).toContain(language === 'en' ? 'No data from' : '的数据');
    expect(details[0]).toContain(dateTime(rows[0].data.unobserved_from));
    expect(details[1]).toContain(language === 'en' ? 'computer was asleep' : '电脑在休眠');
    expect(details[1]).toContain(dateTime(rows[1].data.from));
  },
);

it.each(['en', 'zh-CN'] as const)(
  'links source changes only while their subject exists in %s',
  async (language) => {
    setLocale(language);
    const source = dashboard('Cluster A').sources[0];
    const rows: DeckEvent[] = [
      {
        id: 3,
        type: 'change.source',
        at: now.toISOString(),
        source_id: source.id,
        data: { subject_id: source.id, name: 'Cluster A', action: 'disabled', fields: ['enabled'] },
      },
      {
        id: 2,
        type: 'change.source',
        at: now.toISOString(),
        source_id: 'removed',
        data: { subject_id: 'removed', name: 'Cluster B', action: 'removed', fields: [] },
      },
      {
        id: 1,
        type: 'change.source',
        at: now.toISOString(),
        source_id: 'removed',
        data: { subject_id: 'removed', name: 'Cluster B', action: 'added', fields: [] },
      },
    ];
    request.mockResolvedValue(rows);
    const ctx = activityContext();
    const withSources = (sources: typeof ctx.data.sources) => ({
      ...ctx,
      data: { ...ctx.data, sources },
    });
    const links = () =>
      [...container.querySelectorAll('.activity button')].map((button) => button.textContent);
    window.history.replaceState(null, '', '/#/activity?type=changes');
    await render(<ActivityPage ctx={withSources([source])} />);
    expect(links()).toEqual([t('activity.openSource')]);
    // Your own change is an entry, not a state: nothing marks it.
    expect(container.querySelector('.activity .item-what')).toBeNull();
    expect(container.textContent).toContain(
      language === 'en' ? 'You paused Cluster A' : '你暂停了“Cluster A”',
    );
    // A dashboard poll removes the link even if the Activity rows did not change.
    await render(<ActivityPage ctx={withSources([])} />);
    expect(links()).toEqual([]);
    expect(container.querySelectorAll('.activity > li')).toHaveLength(3);
  },
);

it.each(['en', 'zh-CN'] as const)(
  'uses localized tool names and stored names for removed tools in %s',
  async (language) => {
    setLocale(language);
    const tools = [
      { ...context('notify').tools[0], name: { en: 'Notifications', 'zh-CN': '提醒' } },
      { ...context('chat').tools[0], name: { en: 'Team messages', 'zh-CN': '团队留言' } },
    ];
    const rows: DeckEvent[] = [...tools, { id: 'removed', name: { en: 'Old tool' } }].map(
      (tool, id) => ({
        id,
        type: 'change.tool',
        at: now.toISOString(),
        source_id: null,
        data: { subject_id: tool.id, name: tool.name.en, action: 'on', fields: [] },
      }),
    );
    request.mockResolvedValue(rows);
    await render(<ActivityPage ctx={{ ...activityContext(), tools }} />);
    for (const name of language === 'en'
      ? ['Notifications', 'Team messages', 'Old tool']
      : ['提醒', '团队留言', 'Old tool']) {
      const said = t('event.change.tool.on', { name });
      // A Chinese name stands against the Chinese before it, with no space between.
      expect(container.querySelector('.activity')?.textContent).toContain(
        /^[A-Z]/.test(name) ? said : said.replace(' ', ''),
      );
    }
    // A removed tool keeps its recorded name without needing a new Activity poll.
    await render(<ActivityPage ctx={{ ...activityContext(), tools: [] }} />);
    expect(container.querySelector('.activity')?.textContent).toContain(
      t('event.change.tool.on', { name: 'Notifications' }),
    );
  },
);

it('scrolls only the selected group of connections without hiding the others', async () => {
  const data = serverDemo();
  const ctx = {
    ...context('sources'),
    data,
    groups: groupsOf(data),
    attention: [],
    nodes: [],
    drivers: [],
    demo: true,
  };
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  const first = ctx.groups.find((group) => group.key === 'example:cluster-b')!;
  const second = ctx.groups.find((group) => group.key === 'example:cluster-d')!;
  const row = (key: string) => document.getElementById(`source-group:${key}`);
  await render(<SourcesPage ctx={{ ...ctx, group: first.key }} />);
  expect(row(first.key)).not.toBeNull();
  expect(scroll).toHaveBeenCalledWith({ block: 'start' });
  expect(scroll.mock.contexts.every((element) => element === row(first.key))).toBe(true);
  scroll.mockClear();
  // Updating dashboard data with the same group must not yank the user's scroll position.
  await render(<SourcesPage ctx={{ ...ctx, groups: [...ctx.groups], group: first.key }} />);
  expect(scroll).not.toHaveBeenCalled();
  await render(<SourcesPage ctx={{ ...ctx, group: second.key }} />);
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll.mock.contexts[0]).toBe(row(second.key));
  for (const group of ['all', 'missing']) {
    scroll.mockClear();
    await render(<SourcesPage ctx={{ ...ctx, group }} />);
    expect(scroll).not.toHaveBeenCalled();
    expect(container.textContent).toContain(first.label);
    expect(container.textContent).toContain(second.label);
  }
  const manual = ctx.groups.find((group) => !group.sources.length)!;
  await render(<SourcesPage ctx={{ ...ctx, group: manual.key }} />);
  expect(scroll.mock.contexts).toEqual([row(manual.key)]);
});

it.each(['en', 'zh-CN'] as const)(
  'shows only relevant changed field names in %s',
  async (language) => {
    setLocale(language);
    const row = (type: string, action: string, fields: string[]): DeckEvent => ({
      id: 0,
      type,
      at: now.toISOString(),
      source_id: null,
      data: {
        name: 'Example',
        action,
        fields,
        ...{ credential: 'secret-value', options: { region: 'private-region' } },
      },
    });
    const rows = [
      row('change.source', 'edited', ['credential', 'options']),
      row('change.source', 'disabled', ['enabled']),
      row('change.source', 'added', ['credential']),
      row('change.source', 'enabled', ['enabled', 'interval_minutes', 'options']),
      row('change.source', 'disabled', ['enabled', 'credential']),
      row('change.node', 'edited', ['ssh_alias', 'command']),
      row('change.instance', 'edited', ['host', 'port']),
      row('change.source', 'removed', ['credential']),
      row('change.tool', 'settings', ['credential']),
      row('change.import', 'imported', ['credential']),
      row('change.source', 'edited', []),
    ].map((event, id) => ({ ...event, id }));
    request.mockResolvedValue(rows);
    // The Activity page's row details name only the fields that matter.
    await render(<ActivityPage ctx={activityContext()} />);
    const rendered = [...container.querySelectorAll('.activity > li')];
    expect(rendered).toHaveLength(rows.length);
    const changed = (fields: string[]) =>
      fields.map(changeFieldLabel).join(t('common.listSeparator'));
    for (const [index, fields] of [
      [0, ['credential', 'options']],
      [3, ['interval_minutes', 'options']],
      [4, ['credential']],
      [5, ['ssh_alias', 'command']],
      [6, ['host', 'port']],
    ] as const) {
      expect(rendered[index].querySelector('summary small')).toBeNull();
      expect(activityFacts(rendered[index])[t('event.changedLabel')]).toBe(changed([...fields]));
    }
    for (const index of [1, 2, 7, 8, 9, 10])
      expect(activityFacts(rendered[index])).not.toHaveProperty(t('event.changedLabel'));
    expect(container.textContent).not.toContain('secret-value');
    expect(container.textContent).not.toContain('private-region');
  },
);

it.each(['en', 'zh-CN'] as const)(
  'acknowledges, snoozes and unmutes attention with shared counts in %s',
  async (locale) => {
    const data = attentionDemo();
    // Failed jobs have their own rows and are not dismissed; the quiet line needs none.
    data.recent_failures = [];
    setLocale(locale);
    const healthBefore = computeHealth(data, null, null, false, false);
    request.mockImplementation(async (path, body, method) => {
      if (path.startsWith('/dashboard')) return structuredClone(data);
      if (path === '/settings') return { language: locale };
      if (path === '/health') return null;
      if (path.startsWith('/attention/')) {
        expect(method).toBe('PUT');
        const item = data.attention!.find(
          (row) => row.key === decodeURIComponent(path.slice('/attention/'.length)),
        )!;
        const action = body as { action: string; until?: string; fingerprint?: string };
        expect(action.fingerprint).toBe(action.action === 'clear' ? undefined : item.fingerprint);
        item.muted =
          action.action === 'clear'
            ? null
            : {
                state: action.action === 'snooze' ? 'snoozed' : 'acknowledged',
                at: now.toISOString(),
                until: action.until ? new Date(now.getTime() + 3600000).toISOString() : null,
              };
        data.attention_count = data.attention!.filter((row) => !row.muted).length;
        return { status: 'ok' };
      }
      return [];
    });
    // Before anything is dismissed the top bar counts what the list shows.
    expect(healthBefore).toMatchObject({
      level: 'error',
      count: 6,
      quiet: false,
      label: t('health.attention', { count: 6 }),
    });
    await render(<App />);
    const writes = () => request.mock.calls.filter(([path]) => path.startsWith('/attention/'));
    assertListed(5);
    expect(attentionCount()).toBe('2');
    // Each active row opens its detail or is dismissed: one control, named after the row.
    for (const row of activeRows()) {
      const title = row.querySelector('.attention-title')!.textContent!;
      const buttons = row.querySelectorAll('button');
      expect(buttons).toHaveLength(2);
      expect(buttons[0].matches('.attention-open')).toBe(true);
      expect(buttons[1].matches('.icon-button.attention-dismiss')).toBe(true);
      expect(buttons[1].getAttribute('aria-label')).toBe(t('attention.dismiss', { title }));
      expect(buttons[1].getAttribute('title')).toBe(t('attention.dismiss', { title }));
    }
    expect(container.querySelector('#attention [aria-haspopup="menu"]')).toBeNull();
    expect(container.querySelector('#attention-demo-note')).toBeNull();
    expect(container.querySelector<HTMLDetailsElement>('.attention-muted')!.open).toBe(false);
    assertHidden(1);
    expect(container.querySelector('.attention-muted')?.textContent).toContain(
      t('attention.snoozedUntil', {
        time: dateTime(
          data.attention!.find((item) => item.muted?.state === 'snoozed')!.muted!.until,
        ),
      }),
    );
    // A dismissed row has one Restore instead.
    for (const row of container.querySelectorAll('.attention-muted li')) {
      const restore = row.querySelectorAll('button.button.small');
      expect(restore).toHaveLength(1);
      expect(restore[0].textContent).toBe(t('attention.unmute'));
      expect(restore[0].getAttribute('aria-label')).toBe(
        t('attention.unmuteNamed', {
          title: row.querySelector('.attention-title')!.textContent!,
        }),
      );
      expect(row.querySelector('.attention-dismiss')).toBeNull();
    }
    const key = data.attention![0].key;
    const fingerprint = data.attention![0].fingerprint;
    const title = firstTitle();
    await dismissFirst();
    expect(request).toHaveBeenCalledWith(
      `/attention/${encodeURIComponent(key)}`,
      { action: 'acknowledge', until: undefined, fingerprint },
      'PUT',
    );
    assertListed(4);
    expect(attentionCount()).toBe('1');
    assertHidden(2);
    // Undo in the toast restores it at once.
    await toastAction(t('layer.undo'));
    expect(writes().at(-1)).toEqual([
      `/attention/${encodeURIComponent(key)}`,
      { action: 'clear', until: undefined },
      'PUT',
    ]);
    assertListed(5);
    assertHidden(1);
    expect(firstTitle()).toBe(title);
    // Restore in the Dismissed disclosure does the same later.
    await dismissFirst();
    assertListed(4);
    await click('.attention-muted summary');
    const restored = container.querySelector('.attention-muted li:first-child')!;
    expect(restored.querySelector('.attention-title')?.textContent).toBe(title);
    const nextMuted = container.querySelector('.attention-muted li:nth-child(2) .attention-open');
    await click('.attention-muted li:first-child button.button.small');
    expect(writes().at(-1)).toEqual([
      `/attention/${encodeURIComponent(key)}`,
      { action: 'clear', until: undefined },
      'PUT',
    ]);
    assertListed(5);
    expect(document.activeElement).toBe(nextMuted);
    expect(container.querySelector('.toasts[role="status"]')?.textContent).toContain(
      t('attention.unmutedToast'),
    );
    expect(firstTitle()).toBe(title);
    // Snoozing lives in the detail each row opens: the source pane for a source, the drawer for
    // a machine. Their "⋯" menu offers both durations.
    const lowUse = data.attention!.find((item) => item.action === 'instance' && !item.muted)!;
    const snoozeLabels = [t('attention.oneHour'), t('attention.tomorrow')];
    for (const [until, item, pane, heading] of [
      ['1h', data.attention![0], '.drawer:has(.connection-panel)', '#modal-title'],
      ['tomorrow', lowUse, '.drawer', '#detail-title'],
    ] as const) {
      await openAttentionRow(item);
      expect(container.querySelector(`${pane} ${heading}`)?.textContent).toContain(
        [...data.sources, ...data.instances].find((entry) => entry.id === item.subject.id)!.name,
      );
      const trigger = moreTrigger(pane);
      const before = writes().length;
      await act(async () => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      });
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      // Opening the menu writes nothing; focus moves to its first item.
      expect(writes()).toHaveLength(before);
      assertListed(until === '1h' ? 5 : 4);
      const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      // Both durations are offered, in order, wherever the pane's other actions sit.
      const snoozes = items.filter((entry) => snoozeLabels.includes(entry.textContent ?? ''));
      expect(snoozes.map((entry) => entry.textContent)).toEqual(snoozeLabels);
      expect(document.activeElement).toBe(items[0]);
      await act(async () => snoozes[until === '1h' ? 0 : 1].click());
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(writes().at(-1)).toEqual([
        `/attention/${encodeURIComponent(item.key)}`,
        { action: 'snooze', until, fingerprint: item.fingerprint },
        'PUT',
      ]);
      expect(container.querySelector('.toasts[role="status"]')?.textContent).toContain(
        t('attention.snoozedToast'),
      );
      assertListed(until === '1h' ? 4 : 3);
      // A snoozed item has nothing left to snooze; the menu keeps its other entries.
      const after = (await openMore(pane)).map((entry) => entry.textContent);
      expect(after.length).toBeGreaterThan(0);
      for (const label of snoozeLabels) expect(after).not.toContain(label);
      await act(async () => moreTrigger(pane).click());
      await closePane(pane);
    }
    for (const left of [2, 1, 0]) {
      await dismissFirst();
      assertListed(left);
    }
    // Nothing left to do: no card and no heading, only the way back to what is hidden.
    expect(container.querySelector('#attention .needs-card')).toBeNull();
    expect(container.querySelector('#attention h2')).toBeNull();
    assertHidden(6);
    expect(computeHealth(data, null, null, false, false)).toMatchObject({ count: 1 });
  },
);

it.each(['en', 'zh-CN'] as const)(
  'dismisses example attention on the page only in %s',
  async (locale) => {
    setLocale(locale);
    window.history.replaceState(null, '', '/?demo=true');
    const data = attentionDemo();
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return structuredClone(data);
      if (path === '/settings') return { language: locale };
      if (path === '/health') return null;
      return [];
    });
    // Nothing about attention is ever sent from example mode.
    const sent = () => request.mock.calls.filter(([path]) => path.startsWith('/attention'));
    await render(<App />);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    assertListed(5);
    expect(container.querySelector('#attention-demo-note')).toBeNull();
    const controls = container.querySelectorAll<HTMLButtonElement>('#attention .attention-dismiss');
    expect(controls).toHaveLength(5);
    for (const control of controls) expect(control.disabled).toBe(false);
    const title = firstTitle();
    // Dismiss, then Undo in the toast.
    await dismissFirst();
    assertListed(4);
    assertHidden(2);
    expect(
      container.querySelector('.attention-muted li:first-child .attention-title')?.textContent,
    ).toBe(title);
    await toastAction(t('layer.undo'));
    assertListed(5);
    expect(firstTitle()).toBe(title);
    // Dismiss, then Restore from the Dismissed disclosure.
    await dismissFirst();
    assertListed(4);
    await click('.attention-muted summary');
    await click('.attention-muted li:first-child button.button.small');
    assertListed(5);
    expect(container.querySelector('.toasts[role="status"]')?.textContent).toContain(
      t('attention.unmutedToast'),
    );
    // Snoozing from a machine's drawer is local too.
    const lowUse = data.attention!.find((item) => item.action === 'instance' && !item.muted)!;
    await openAttentionRow(lowUse);
    await snooze('.drawer', 'tomorrow');
    assertListed(4);
    expect(container.querySelector('.toasts[role="status"]')?.textContent).toContain(
      t('attention.snoozedToast'),
    );
    await closePane('.drawer');
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const snoozed = container.querySelector(`.attention-muted ${rowOf(lowUse).split(' ')[1]}`);
    expect(snoozed?.textContent).toContain(
      t('attention.snoozedUntil', { time: dateTime(midnight.toISOString()) }),
    );
    await dismissFirst();
    assertListed(3);
    expect(sent()).toHaveLength(0);
    // Leaving and re-entering example mode starts over.
    await switchMode();
    await switchMode();
    expect(new URLSearchParams(window.location.search).get('demo')).toBe('true');
    assertListed(5);
    expect(firstTitle()).toBe(title);
    // So does a reload.
    await dismissFirst();
    assertListed(4);
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(<App />);
    assertListed(5);
    expect(firstTitle()).toBe(title);
    expect(sent()).toHaveLength(0);
  },
);

it('keeps a failed acknowledgement visible and reports the error', async () => {
  const data = attentionDemo();
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path.startsWith('/attention/')) throw new Error('Save failed');
    if (path === '/health') return null;
    return [];
  });
  await render(<App />);
  const title = firstTitle();
  await click('#attention .needs-card li .attention-dismiss');
  expect(request.mock.calls.some(([path]) => path.startsWith('/attention/'))).toBe(true);
  expect(attentionCount()).toBe('2');
  expect(container.textContent).toContain('Save failed');
  expect(container.textContent).not.toContain(t('attention.hiddenToast', { name: '' }));
  // The row stays where it was, its one control usable again.
  expect(firstTitle()).toBe(title);
  expect(
    container.querySelector<HTMLButtonElement>('#attention .needs-card li .attention-dismiss')
      ?.disabled,
  ).toBe(false);
});

it.each(['en', 'zh-CN'] as const)(
  'reloads changed attention after failed actions and keeps the error in %s',
  async (locale) => {
    const data = attentionDemo();
    let reads = 0;
    request.mockImplementation(async (path, body) => {
      if (path.startsWith('/dashboard')) {
        reads += 1;
        return structuredClone(data);
      }
      if (path === '/settings') return { language: locale };
      if (path === '/health') return null;
      if (path.startsWith('/attention/')) {
        // The cause changed on the server; the row's one line names what is now affected.
        data.attention![0].fingerprint = `changed-${reads}`;
        data.attention![0].details = [`Changed cause ${reads}`];
        data.sources.find((source) => source.id === data.attention![0].subject.id)!.username =
          `Changed cause ${reads}`;
        if ((body as { action: string }).action === 'clear') throw new Error('Save failed');
        throw new ApiError(409, { code: 'attention_changed' });
      }
      return [];
    });
    await render(<App />);
    for (const action of ['acknowledge', 'snooze', 'clear']) {
      const before = reads;
      const current = data.attention![0].fingerprint;
      if (action === 'acknowledge') {
        await click('#attention .needs-card li .attention-dismiss');
      } else if (action === 'snooze') {
        // Snooze is in the source pane the row opens.
        await click('#attention .needs-card li .attention-open');
        await snooze('.drawer:has(.connection-panel)', '1h');
        // It sends the fingerprint of the cause the page reloaded after the first conflict.
        const writes = request.mock.calls.filter(([path]) => path.startsWith('/attention/'));
        expect(writes.at(-1)?.slice(1)).toEqual([
          { action: 'snooze', until: '1h', fingerprint: current },
          'PUT',
        ]);
        await closePane('.drawer:has(.connection-panel)');
      } else {
        await click('.attention-muted summary');
        await click('.attention-muted li:first-child button.button.small');
      }
      expect(reads).toBeGreaterThan(before);
      expect(container.querySelector('#attention')?.textContent).toContain(
        `Changed cause ${before}`,
      );
      expect(container.textContent).toContain(
        action === 'clear' ? 'Save failed' : t('msg.attention_changed'),
      );
      expect(attentionCount()).toBe('2');
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'polls Notify only when on and visible in %s',
  async (language) => {
    setLocale(language);
    const state = {
      channels: [],
      rules: [],
      kinds: [],
      event_types: [],
      placeholders: [],
      ai_ready: false,
      log: [],
    };
    request.mockResolvedValue(state);
    await render(<NotifyPage ctx={context('notify')} />);
    request.mockResolvedValue({
      ...state,
      log: [{ id: 1, at: now.toISOString(), status: 'failed' }],
    });
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(request).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain(t('notify.status.failed'));
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(request).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(request).toHaveBeenCalledTimes(1);
    await render(<NotifyPage ctx={context('notify', false)} />);
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(request).not.toHaveBeenCalled();
    await act(async () => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
  },
);

it.each(['en', 'zh-CN'] as const)(
  'shows linked notification outcomes without inventing missing ones in %s',
  async (language) => {
    setLocale(language);
    const row = {
      id: 1,
      type: 'source.recovered',
      at: now.toISOString(),
      source_id: 'a',
      data: { source_name: 'Cluster A' },
    };
    request.mockResolvedValue([
      { ...row, delivery: ['failed', 'sent', 'grouped', 'suppressed'] },
      { ...row, id: 2 },
    ]);
    // The Activity page's row details list every linked outcome and invent none.
    window.history.replaceState(null, '', '/#/activity?type=sources');
    await render(<ActivityPage ctx={activityContext()} />);
    const shown = container.querySelectorAll('.activity > li');
    expect(shown).toHaveLength(2);
    expect(activityFacts(shown[0])[t('activity.notified')]).toBe(
      ['failed', 'sent', 'grouped', 'suppressed']
        .map((status) => t(`notify.status.${status}` as Parameters<typeof t>[0]))
        .join(t('common.listSeparator')),
    );
    expect(activityFacts(shown[1])).not.toHaveProperty(t('activity.notified'));
    expect(shown[1].textContent).not.toContain(t('notify.status.sent'));
  },
);

it.each(['en', 'zh-CN'] as const)(
  'opens Notifications from its labelled channel warning in %s',
  async (language) => {
    setLocale(language);
    window.history.replaceState(null, '', '/?demo=true');
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return serverDemo();
      if (path === '/settings') return { language };
      if (path === '/health') return null;
      return [];
    });
    await render(<App />);
    const warning = container.querySelector<HTMLButtonElement>(
      '#attention li[data-attention^="notification_failed"] .attention-open',
    )!;
    // The row names the channel; why and the log are on the Notifications page it opens.
    expect(warning.querySelector('.attention-title')?.textContent).toBe(
      t('overview.need.alerts', { name: 'Team alerts' }),
    );
    expect(warning.textContent).not.toContain('send_timeout');
    expect(warning.textContent).not.toContain('{');
    expect(warning.querySelector('.dot.amber')).not.toBeNull();
    await act(async () => warning.click());
    expect(window.location.hash).toBe('#/notify?channel=team');
  },
);

it.each(['probe', 'add'] as const)(
  'reloads after a completed %s without sixty seconds of polling',
  async (action) => {
    const data = { ...serverDemo(), mode: 'live' as const, token: 'live-token' };
    window.history.replaceState(null, '', '/#/cloud');
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path.endsWith('/probe')) {
        data.instances = [{ ...data.instances[0], name: 'Probed machine' }];
        return data.instances[0];
      }
      if (path === '/instances') return data.instances[0];
      return [];
    });
    await render(<App />);
    request.mockClear();
    if (action === 'probe') {
      await click(`.item [data-detail-id="${data.instances[0].id}"]`);
      await click('.drawer-actions > button.button');
      expect(request.mock.calls.some(([path]) => path.endsWith('/probe'))).toBe(true);
      expect(container.querySelector('.drawer')?.textContent).toContain('Probed machine');
    } else {
      await openMachineForm();
      await act(async () => {
        container
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(request.mock.calls.some(([path]) => path === '/instances')).toBe(true);
    }
    expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
    request.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(9999));
    expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(0);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
  },
);

it.each([false, true])(
  'reloads a saved source without duplicate reads (enabled: %s)',
  async (enabled) => {
    window.history.replaceState(null, '', '/#/sources');
    const source = { ...dashboard('Cluster A').sources[0], enabled };
    let data: Dashboard = { ...dashboard('Cluster A'), sources: [] };
    request.mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/drivers') return [driverInfo([], 'slurm')];
      if (path === '/sources') {
        data = { ...data, sources: [source] };
        return source;
      }
      if (path === '/refresh') {
        data = { ...data, collecting: [source.id] };
        return { status: 'started' };
      }
      return [];
    });
    await render(<App />);
    await click('.first-start .button.primary');
    await click('.modal .choice');
    if (!enabled) await click('input[name="enabled"]');
    request.mockClear();
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(
      enabled ? 2 : 1,
    );
    expect(request.mock.calls.filter(([path]) => path === '/refresh')).toHaveLength(
      enabled ? 1 : 0,
    );
    expect(container.textContent).toContain('Cluster A');
    if (enabled) {
      request.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
    }
  },
);

it.each([false, true])('stops following the completed collection (scoped: %s)', async (scoped) => {
  const data = { ...serverDemo(), mode: 'live' as const, token: 'live-token' };
  const target = data.sources[0].id;
  let collecting: string[] = [];
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard'))
      return { ...data, collecting, token: collecting.join(',') || 'done' };
    if (path === '/refresh') {
      collecting = [target, 'unrelated-source'];
      return { status: 'started' };
    }
    return [];
  });
  if (scoped)
    window.history.replaceState(null, '', `/#/sources?source=${encodeURIComponent(target)}`);
  await render(<App />);
  if (scoped) {
    const again = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '.connection-panel + .drawer-actions button',
      ),
    ].find((button) => button.textContent === t('topbar.refresh'))!;
    await act(async () => again.click());
    expect(request).toHaveBeenCalledWith('/refresh', { source_id: target });
  } else {
    await click(`button[aria-label="${t('topbar.refresh')}"]`);
  }
  request.mockClear();
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(3);
  collecting = scoped ? ['unrelated-source'] : [];
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  request.mockClear();
  await act(async () => vi.advanceTimersByTimeAsync(9999));
  expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(0);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(request.mock.calls.filter(([path]) => path.startsWith('/dashboard'))).toHaveLength(1);
});

it('does not stop a new follow-up using a dashboard requested before Refresh', async () => {
  const original = { ...serverDemo(), mode: 'live' as const, token: 'initial', collecting: [] };
  const old = deferred<Dashboard>();
  const started = deferred<Dashboard>();
  let reply: Dashboard | Promise<Dashboard> = original;
  let reads = 0;
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) {
      reads += 1;
      return reply;
    }
    if (path === '/refresh') return { status: 'started' };
    return [];
  });
  await render(<App />);
  const initialReads = reads;
  reply = old.promise;
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(reads).toBe(initialReads + 1);
  reply = started.promise;
  await click(`button[aria-label="${t('topbar.refresh')}"]`);
  expect(reads).toBe(initialReads + 2);
  await act(async () => old.resolve(original));
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(reads).toBe(initialReads + 2);
  reply = { ...original, token: 'pending', collecting: ['source-a'] };
  await act(async () => started.resolve(reply as Dashboard));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(reads).toBe(initialReads + 3);
});

it('leaves the age and the refresh out of the bar until something is connected', async () => {
  request.mockImplementation(async (path) =>
    path.startsWith('/dashboard') ? { ...dashboard('Cluster A'), sources: [], instances: [] } : [],
  );
  await render(<App />);
  expect(container.querySelector('.first-start')).not.toBeNull();
  expect(container.querySelector('.topbar .health-pill')).toBeNull();
});

it('offers nothing to refresh in an empty health panel', async () => {
  window.history.replaceState(null, '', '/?demo=true');
  const data = { ...serverDemo(), sources: [] };
  request.mockImplementation(async (path) => (path.startsWith('/dashboard') ? data : []));
  await render(<App />);
  await click('.health-pill');
  const panel = container.querySelector('.health-panel')!;
  expect(panel.textContent).toContain(t('health.noSourcesConnected'));
  expect(panel.querySelector('footer')).toBeNull();
});

describe.each(['en', 'zh-CN'] as const)('unknown source inventory in %s', (locale) => {
  it('keeps the pill and panel unknown after a 401 with retained dashboard data', async () => {
    setLocale(locale);
    const data = { ...dashboard('Cluster A'), as_of: now.toISOString() };
    let needsToken = false;
    request.mockImplementation(async (path) => {
      if (path === '/settings') return { language: locale };
      if (path.startsWith('/dashboard')) {
        if (needsToken) throw new ApiError(401, { code: 'token_required' });
        return data;
      }
      return [];
    });
    await render(<App />);
    const pill = container.querySelector<HTMLButtonElement>('.health-pill')!;
    // Nothing is wrong: the pill is only the known freshness.
    expect(pill.textContent).toBe(t('health.updated', { time: relativeTime(data.as_of) }));
    expect(pill.textContent).not.toBe(t('health.unknown'));
    needsToken = true;
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(container.querySelector('.token-gate')).not.toBeNull();
    expect(pill.textContent).toBe(t('health.unknown'));
    expect(pill.getAttribute('aria-label')).toBe(
      t('health.accessible', { title: t('health.title'), status: t('health.unknown') }),
    );
    await click('.health-pill');
    expect(container.querySelector('.health-panel > p')!.textContent).toBe(t('health.unknown'));
  });
  it.each(['token gate', 'loading', 'unreachable'])(
    'does not offer source actions while %s',
    async (state) => {
      setLocale(locale);
      const pending = deferred<Dashboard>();
      request.mockImplementation(async (path) => {
        if (path === '/settings') return { language: locale };
        if (path.startsWith('/dashboard')) {
          if (state === 'token gate') throw new ApiError(401, { code: 'token_required' });
          if (state === 'unreachable') throw new Error('Service unreachable');
          return pending.promise;
        }
        return [];
      });
      await render(<App />);
      if (state === 'token gate') expect(container.querySelector('.token-gate')).not.toBeNull();
      await click('.health-pill');
      const panel = container.querySelector('.health-panel')!;
      expect(panel.textContent).not.toContain(t('health.noSourcesConnected'));
      expect(panel.textContent).not.toContain(t('source.add'));
      expect(panel.textContent).not.toContain(t('health.collectAll'));
      expect(request.mock.calls.some(([, body]) => body !== undefined)).toBe(false);
      if (state === 'loading') {
        await act(async () => pending.resolve({ ...dashboard('Cluster A'), sources: [] }));
        expect(panel.textContent).toContain(t('health.noSourcesConnected'));
      }
    },
  );
});

it('brings the page to its top and focuses it from the skip link', async () => {
  request.mockImplementation(async (path) =>
    path.startsWith('/dashboard') ? dashboard('Cluster A') : [],
  );
  await render(<App />);
  const main = container.querySelector('main')!;
  const focus = vi.spyOn(main, 'focus');
  await click('.skip-link');
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
  // Without scrolling again, which would put the first control under the header.
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(document.activeElement).toBe(main);
});

/** The visible button that says exactly this. */
const buttonSaying = (text: string, within = 'body') =>
  [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
    (button) => button.textContent === text,
  );
const press = async (text: string, within?: string) => {
  const button = buttonSaying(text, within);
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
  await act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(100);
  });
};

it('lists cloud accounts only under “Add cloud account”, until something else is asked', async () => {
  request.mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return dashboard('Cluster A');
    if (path === '/drivers')
      return [
        driverInfo([], 'slurm'),
        driverInfo([], 'runpod', 'cloud'),
        driverInfo([], 'ssh', 'cloud'),
      ];
    return [];
  });
  window.history.replaceState(null, '', '/#/cloud');
  await render(<App />);
  await press(t('setup.cloud'), 'main');
  // The form is its own chunk.
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const offered = () =>
    [...container.querySelectorAll('.modal .choice strong')].map((name) => name.textContent);
  expect(container.querySelector('.modal h2')!.textContent).toBe(t('setup.cloud'));
  expect(offered()).toEqual(['runpod']);
  await press(t('source.type.all'), '.modal');
  expect(container.querySelector('.modal h2')!.textContent).toBe(t('source.add'));
  expect(offered().sort()).toEqual(['runpod', 'slurm', 'ssh', t('source.type.manual')].sort());
});

/** One connected cluster whose connection the reader can pause, resume and edit. */
function editableCluster() {
  let data = dashboard('Cluster A');
  request.mockImplementation(async (path, body) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/drivers') return [driverInfo([], 'slurm')];
    if (path === '/sources/cluster-a') {
      const { enabled } = body as { enabled: boolean };
      data = serverDashboard({ ...data, sources: [{ ...data.sources[0], enabled }] });
      return data.sources[0];
    }
    return [];
  });
  window.history.replaceState(null, '', '/#/sources?source=cluster-a');
}
const sourcePane = '.drawer:has(.connection-panel)';

it('leaves one message, not two, after a connection is paused and then resumed', async () => {
  editableCluster();
  await render(<App />);
  const messages = () =>
    [...container.querySelectorAll('.toasts .toast')].map((toast) => toast.textContent);
  const pause = (await openMore(sourcePane)).find(
    (item) => item.textContent === t('sources.pause'),
  )!;
  await act(async () => pause.click());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(messages()).toHaveLength(1);
  expect(messages()[0]).toContain(t('sources.paused'));
  await press(t('sources.resume'), sourcePane);
  expect(messages()).toHaveLength(1);
  expect(messages()[0]).toContain(t('sources.resumed'));
});

it('takes an error off the next page, which it is not about, but not an Undo', async () => {
  editableCluster();
  const answer = request.getMockImplementation()!;
  await render(<App />);
  const messages = () => container.querySelectorAll('.toasts .toast').length;
  const choose = async (label: string) => {
    const item = (await openMore(sourcePane)).find((row) => row.textContent === label)!;
    await act(async () => item.click());
    await act(async () => {
      await vi.dynamicImportSettled();
    });
  };
  const leave = (page: string) =>
    act(async () => {
      window.location.hash = `#/${page}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
  request.mockImplementation(async (path, body) => {
    if (path === '/sources/cluster-a') throw new Error('offline');
    return answer(path, body);
  });
  await choose(t('sources.pause'));
  expect(container.querySelector('.toast.error')).not.toBeNull();
  await leave('jobs');
  expect(messages()).toBe(0);
  request.mockImplementation(answer);
  await leave('sources?source=cluster-a');
  await choose(t('sources.pause'));
  await leave('jobs');
  expect(messages()).toBe(1);
});

it.each(['Escape', '×'])(
  'leaves an edit form by %s for the connection’s panel, asking first once text is typed',
  async (way) => {
    editableCluster();
    await render(<App />);
    const form = () => container.querySelector('dialog form');
    const leave = async () => {
      await act(async () => {
        if (way === '×') container.querySelector<HTMLButtonElement>('.modal-close')!.click();
        else
          form()!
            .querySelector('input')!
            .dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
            );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
    };
    // Nothing typed: straight back.
    await press(t('common.edit'), sourcePane);
    expect(form()).not.toBeNull();
    await leave();
    expect(form()).toBeNull();
    expect(container.querySelector(sourcePane)).not.toBeNull();
    // Something typed: asked first, and nothing is lost by saying no.
    await press(t('common.edit'), sourcePane);
    const field = form()!.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field,
        'Cluster renamed',
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await leave();
    expect(document.body.textContent).toContain(t('form.discard'));
    await press(t('form.keep'));
    expect(form()).not.toBeNull();
    expect(field.value).toBe('Cluster renamed');
    await leave();
    await press(t('form.discardYes'));
    expect(form()).toBeNull();
    expect(container.querySelector(sourcePane)).not.toBeNull();
  },
);
