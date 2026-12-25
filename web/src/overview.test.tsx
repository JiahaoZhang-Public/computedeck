// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { OverviewPage } from './pages/Overview';
import { Needs } from './pages/OverviewSide';
import { SetupGuide, Unread } from './pages/SetupGuide';
import type { Ctx } from './pages/shared';
import { serverDashboard, serverDemo } from './test-server';
import type { Attention, Dashboard, Instance, Source } from './types';

const now = new Date().toISOString();
const source = (id: string, extra: Partial<Source> = {}): Source => ({
  id,
  name: id,
  driver: 'slurm',
  kind: 'cluster',
  cluster_id: id,
  username: 'alice',
  ssh_alias: id,
  credential: '',
  enabled: true,
  status: 'ready',
  last_success: now,
  last_attempt: null,
  error: null,
  interval_minutes: 10,
  capabilities: ['jobs', 'nodes'],
  qos: [],
  ...extra,
});

/** Clusters of one node of eight GPUs each, with this many of them free. */
const clusters = (...free: number[]) =>
  serverDashboard({
    mode: 'live',
    sources: free.map((_, index) => source(`c${index}`)),
    nodes: free.map((count, index) => ({
      id: `c${index}:n`,
      source_id: `c${index}`,
      cluster_id: `c${index}`,
      name: 'n',
      state: count === 8 ? 'idle' : 'mixed',
      gpu_count: 8,
      gpu_allocated: 8 - count,
      gpu_type: 'a100',
      cpu_count: 32,
      cpu_allocated: 0,
      partitions: ['gpu'],
      observed_at: now,
    })),
    jobs: [],
    instances: [],
    history: [],
    updated_at: now,
    refreshing: false,
  });

const ctx = (data: Dashboard, more: Partial<Ctx> = {}) =>
  ({
    data,
    groups: groupsOf(data),
    demo: false,
    group: 'all',
    query: '',
    attention: data.attention ?? [],
    webPlugins: [],
    tools: [],
    drivers: [],
    plugin: {},
    ...more,
  }) as unknown as Ctx;

/** An element's markup as a reader without a mouse or pictures meets it. */
const dom = (markup: string) => new DOMParser().parseFromString(markup, 'text/html').body;
const overview = (data: Dashboard) => dom(renderToStaticMarkup(<OverviewPage ctx={ctx(data)} />));
const texts = (from: Element, selector: string) =>
  [...from.querySelectorAll(selector)].map((element) => element.textContent);

beforeEach(() => setLocale('en'));

describe('the free GPUs', () => {
  it('lists the clusters with the most free first and counts the rest', () => {
    const page = overview(clusters(1, 8, 0, 3, 5, 2, 4));
    expect(page.querySelector('.answer')!.textContent).toContain('23');
    expect(texts(page, '.free-count')).toEqual(
      [8, 5, 4, 3].map((count) => t('overview.free.count', { count })),
    );
    // A full cluster has no row and is not among the ones still to see.
    expect(page.querySelector('.free-places > a')!.textContent).toBe(
      t('overview.free.more', { count: 2 }),
    );
  });

  it('keeps the answer and the way to a place when every cluster is full', () => {
    const page = overview(clusters(0, 0));
    expect(page.querySelector('.answer')!.textContent).toContain('0');
    expect(page.querySelector('.free-places')).toBeNull();
    expect(page.querySelector('.button.primary')!.getAttribute('href')).toBe('#/plan');
  });

  it('leads with what the reader may use, and says what is free beside it', () => {
    const data = clusters(8, 4);
    for (const item of data.sources) {
      item.capabilities = ['jobs', 'nodes', 'qos_limits', 'qos_access'];
      const limits: Record<string, string> = item.id === 'c0' ? { MaxTRESPU: 'gres/gpu=2' } : {};
      item.qos = [{ name: 'normal', limits, access: 'verified', origin: 'test' }];
    }
    const page = overview(serverDashboard(data));
    const places = page.querySelector('.free-places')!.textContent;
    expect(places).toContain(t('overview.may', { count: 2 }));
    expect(places).toContain(t('overview.free.count', { count: 8 }));
    // Where no limit is known, nothing is promised.
    expect(places).not.toContain(t('overview.may', { count: 4 }));
  });

  it('answers with the running machines and their price where there is no cluster', () => {
    const data = serverDemo();
    data.sources = data.sources.filter((item) => item.kind !== 'cluster');
    data.nodes = [];
    data.jobs = [];
    const page = overview(serverDashboard(data));
    const running = data.instances.filter((item: Instance) => item.hourly_cost != null);
    expect(running.length).toBeGreaterThan(0);
    const card = page.querySelector('.cloud-lead')!.parentElement!;
    expect(card.textContent).toMatch(/machines, \d+ running/);
    expect(texts(card, '.item').join()).toContain('/h');
    // Nothing of jobs, which only a cluster has.
    expect(page.querySelector('.home-jobs')).toBeNull();
  });
});

describe('machines without a cluster', () => {
  /** The example's one machine read over SSH: one of its four GPUs is free. */
  const lab = () => {
    const data = serverDemo();
    data.sources = data.sources.filter((item) => item.driver === 'ssh');
    data.instances = data.instances.filter((item) => item.source_id === data.sources[0].id);
    data.nodes = [];
    data.jobs = [];
    return data;
  };
  const button = (page: Element) => page.querySelector('.button.primary')!.getAttribute('href');

  it('leads with the free GPUs and offers a place for a job', () => {
    const page = overview(serverDashboard(lab()));
    expect(page.querySelector('.answer')!.textContent).toContain(
      t('overview.free.answer', { count: 1, value: '' }).trim(),
    );
    expect(button(page)).toBe('#/plan');
  });

  it('counts a machine that does not answer and leads to the machines', () => {
    const data = lab();
    data.sources[0] = { ...data.sources[0], status: 'error', error: { code: 'ssh_timeout' } };
    data.instances = [];
    const page = overview(serverDashboard(data));
    expect(page.textContent).toContain(t('cloud.failedAll', { count: 1 }));
    expect(button(page)).toBe('#/cloud');
  });
});

describe('before anything was read', () => {
  const unread = (extra: Partial<Source>) => {
    const data = clusters(8);
    data.sources = [source('c0', { last_success: null, status: 'refreshing', ...extra })];
    data.nodes = [];
    return serverDashboard(data);
  };

  const first = (data: Dashboard, more: Partial<Ctx> = {}) =>
    dom(renderToStaticMarkup(<Unread ctx={ctx(data, more)} />));

  it('leaves the figures out until there is one, not even a zero', () => {
    expect(overview(unread({})).querySelector('.answer, .home-jobs, .home-grid')).toBeNull();
  });

  it('names what it is waiting for', () => {
    const page = first(unread({}));
    expect(page.querySelector('h2')!.textContent).toBe(t('overview.waiting'));
    expect(page.querySelector('a[href="#/sources"]')!.textContent).toBe('c0');
  });

  it('lists what failed with its cause and a way to fix it', () => {
    const failed = unread({ status: 'error', error: { code: 'ssh_timeout' } });
    const page = first(failed);
    expect(page.querySelector('h2')!.textContent).toBe(t('setup.unread'));
    expect(page.querySelector('li')!.textContent).toContain(
      t('source.cause.timeout', { name: 'c0' }),
    );
    expect(page.querySelector('li button')!.textContent).toBe(t('clusters.fix'));
    // Beside one that is still being read, only that one is waited for.
    failed.sources.push(source('c1', { last_success: null, status: 'refreshing' }));
    const both = first(serverDashboard(failed));
    expect(both.querySelector('a[href="#/sources"]')!.textContent).toBe('c1');
    expect(both.querySelectorAll('li')).toHaveLength(1);
  });

  it('says that every connection is paused', () => {
    const page = first(unread({ enabled: false }));
    expect(page.querySelector('h2')!.textContent).toBe(t('overview.paused'));
  });
});

/** One fault of each kind that decides whether it is the reader's to do something about. */
const fault = (key: string, extra: Partial<Attention> = {}): Attention => ({
  key,
  kind: 'source_failed',
  subject: { kind: 'source', id: 'c0', name: 'c0' },
  severity: 'error',
  message: { code: 'attention_source_failed' },
  details: [{ code: 'ssh_authentication' }],
  since: now,
  observed_at: now,
  next_attempt: null,
  action: 'diagnose',
  ...extra,
});
const faults = [
  fault('refused'),
  fault('outage', { kind: 'cluster_unavailable' }),
  fault('limited', { details: [{ code: 'http_status', status: 429 }] }),
  fault('broken-provider', { details: [{ code: 'http_status', status: 503 }] }),
  fault('hidden', { muted: { state: 'acknowledged', at: now, until: null } }),
];
const needs = (more: Partial<Ctx> = {}) => {
  const data = clusters(8);
  Object.assign(data.sources[0], { status: 'error', error: { code: 'ssh_authentication' } });
  return dom(renderToStaticMarkup(<Needs ctx={ctx(data, { attention: faults, ...more })} />));
};
const listed = (from: Element, selector: string) =>
  [...from.querySelectorAll(selector)].map((row) => row.getAttribute('data-attention'));

describe('what needs the reader', () => {
  it('lists only what the reader can act on, and keeps what they hid at its foot', () => {
    const side = needs();
    expect(listed(side, '.needs-card > ul > li')).toEqual(['refused', 'outage']);
    expect(listed(side, '.attention-muted li')).toEqual(['hidden']);
    const row = side.querySelector('li[data-attention="refused"]')!;
    expect(row.querySelector('.attention-title')!.textContent).toBe(
      t('source.cause.key', { name: 'c0' }),
    );
    expect(row.querySelector('.attention-open .button')!.textContent).toBe(t('overview.fix'));
    expect(row.querySelector('.attention-dismiss')).not.toBeNull();
  });

  it('only opens, and hides nothing, for a reader without write access', () => {
    const side = needs({ readOnly: true });
    const row = side.querySelector('li[data-attention="refused"]')!;
    expect(row.querySelector('.attention-open .button')!.textContent).toBe(t('overview.open'));
    expect(side.querySelectorAll('li button')).toHaveLength(side.querySelectorAll('li').length);
  });

  it('has no card when nothing needs the reader', () => {
    expect(needs({ attention: faults.slice(2, 4) }).querySelector('.needs-card')).toBeNull();
  });
});

describe('the first start', () => {
  const guide = (more: Partial<Ctx> = {}) =>
    dom(renderToStaticMarkup(<SetupGuide ctx={ctx(clusters(), more)} />));

  it('offers one primary way in', () => {
    expect(guide().querySelectorAll('.button.primary')).toHaveLength(1);
  });

  it('offers a reader without write access nothing to press', () => {
    const page = guide({ readOnly: true });
    expect(page.querySelector('button')).toBeNull();
    expect(page.textContent).toBe(t('health.noSourcesConnected'));
  });
});
