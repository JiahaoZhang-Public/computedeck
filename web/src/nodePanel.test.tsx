// @vitest-environment jsdom
// A node's panel: its address and keys, and that it claims only what the cluster reported.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { api } from './api';
import { groupsOf } from './groups';
import { relativeTime } from './format';
import { setLocale, t } from './i18n';
import { hostNames } from './nodeFacts';
import { JobDetail } from './pages/JobPanel';
import { NodeDetail } from './pages/NodePanel';
import type { Ctx } from './pages/shared';
import { serverDashboard, serverDemo } from './test-server';
import type { ComputeNode, Dashboard, Job, Source } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));

const now = new Date().toISOString();
const hourAgo = new Date(Date.now() - 3600_000).toISOString();
const source = (extra: Partial<Source> = {}): Source => ({
  id: 'a-alice',
  name: 'A',
  driver: 'slurm',
  kind: 'cluster',
  cluster_id: 'a',
  username: 'alice',
  ssh_alias: 'a',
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
/** A node of 8 GPUs, 6 of them in use. */
const node = (extra: Partial<ComputeNode> = {}): ComputeNode => ({
  id: 'a:g1',
  source_id: 'a-alice',
  cluster_id: 'a',
  name: 'g1',
  state: 'mixed',
  gpu_count: 8,
  gpu_allocated: 6,
  gpu_type: 'H100',
  cpu_count: 32,
  cpu_allocated: 4,
  partitions: ['gpu'],
  observed_at: now,
  ...extra,
});
const job = (extra: Partial<Job> = {}): Job => ({
  id: 'a:1',
  source_id: 'a-alice',
  cluster_id: 'a',
  name: 'train',
  user: 'alice',
  account: '',
  partition: 'gpu',
  qos: 'normal',
  state: 'RUNNING',
  gpu_count: 2,
  gpu_type: 'H100',
  cpu_count: 4,
  node: 'g1',
  elapsed: '1:00',
  reason: null,
  gpu_utilization: null,
  cpu_utilization: null,
  memory_utilization: null,
  observed_at: now,
  ...extra,
});
const dash = (extra: Partial<Dashboard>): Dashboard =>
  serverDashboard({
    mode: 'live',
    sources: [source()],
    jobs: [],
    instances: [],
    nodes: [node()],
    history: [],
    updated_at: now,
    refreshing: false,
    ...extra,
  });
const context = (data: Dashboard) =>
  ({
    data,
    groups: groupsOf(data),
    demo: false,
    readOnly: false,
    nodes: [],
    tools: [],
    webPlugins: [],
    drivers: [],
    plugin: {},
    copy: () => {},
    diagnose: () => {},
    openJob: () => {},
  }) as unknown as Ctx;
/** The panel of the first node of a dashboard. */
const panel = (extra: Partial<Dashboard>) => {
  const data = dash(extra);
  const element = document.createElement('div');
  element.innerHTML = renderToStaticMarkup(<NodeDetail node={data.nodes[0]} ctx={context(data)} />);
  return element;
};
const answer = (page: Element) => page.querySelector('.pane-answer')!.textContent;
/** What the jobs section says under its rows. */
const said = (page: Element) =>
  [...page.querySelectorAll('.job-rows > p.meta')].map((line) => line.textContent);

afterEach(() => setLocale('en'));

describe.each(['en', 'zh-CN'] as const)('a node panel in %s', (locale) => {
  beforeEach(() => setLocale(locale));

  it('says what is free, who of the listed jobs holds the rest, and where to look next', () => {
    const page = panel({ jobs: [job()] });
    expect(answer(page)).toBe(t('node.free', { free: 2, count: 8 }));
    expect(page.textContent).toContain(t('node.cores', { free: 28, count: 32 }));
    expect(page.querySelector('.job-rows .item-name strong')?.textContent).toBe('train');
    expect(said(page)).toEqual([t('node.others', { count: 4 })]);
    expect(page.querySelector('.drawer-actions a')?.getAttribute('href')).toBe('#/plan?model=H100');
    // This node does not say its memory, so nothing is said of it.
    expect(page.textContent).not.toMatch(/memory|内存/i);
  });

  it('says free memory as it says free cores', () => {
    const page = panel({
      nodes: [node({ memory_mb: 512 * 1024, memory_allocated_mb: 332 * 1024 })],
    });
    expect(page.textContent).toContain(
      t('node.memory', { memory: t('clusters.ofCount', { used: 180, count: '512 GB' }) }),
    );
  });

  it.each([
    ['a job that does not say its GPUs', [job({ gpu_count: null })]],
    ['a job over several nodes', [job({ node: 'g[1-2]' })]],
  ])('counts no GPUs as others’ beside %s', (_, jobs) => {
    const page = panel({ jobs });
    expect(page.querySelectorAll('.job-rows .item')).toHaveLength(1);
    expect(said(page)).toEqual([]);
  });

  it('claims no use it was not told', () => {
    const unknownUse = panel({ nodes: [node({ gpu_allocated: null })], jobs: [job()] });
    expect(answer(unknownUse)).toBe(t('clusters.use.unknown'));
    expect(unknownUse.querySelector('.cells')).toBeNull();
    expect(said(unknownUse)).toEqual([]);
    const unknownCount = panel({ nodes: [node({ gpu_count: null, gpu_allocated: null })] });
    expect(answer(unknownCount)).toBe(t('node.countUnknown'));
    expect(unknownCount.querySelector('.cells')).toBeNull();
    const noCores = panel({ nodes: [node({ cpu_allocated: null })] });
    expect(noCores.textContent).not.toContain('CPU');
  });

  it('says a node that is out is out, with no cores to offer and where Slurm has the reason', () => {
    const page = panel({ nodes: [node({ state: 'down*', gpu_allocated: 0 })] });
    expect(answer(page)).toBe(t('clusters.state.down'));
    expect(page.querySelector('.pane-answer')?.classList).toContain('red');
    expect(page.textContent).toContain(t('node.note.down'));
    expect(page.textContent).not.toContain('CPU');
    expect(page.querySelector('.node-reason code')?.textContent).toBe('ssh alice@a sinfo -R -n g1');
  });

  it("gives the scheduler's reason and its age in place of the command", () => {
    const at = new Date(Date.now() - 5 * 3600_000).toISOString();
    const page = panel({
      nodes: [node({ state: 'drained', gpu_allocated: 0, reason: 'Kernel update', reason_at: at })],
    });
    expect(page.textContent).toContain(`Kernel update · ${relativeTime(at)}`);
    expect(page.querySelector('.node-reason')).toBeNull();
  });

  it('asks nothing of a node that is only off until a job wants it', () => {
    const page = panel({
      nodes: [node({ state: 'IDLE+CLOUD+POWERED_DOWN', gpu_allocated: 0 })],
    });
    expect(answer(page)).toBe(t('node.onDemand'));
    expect(page.querySelector('.node-reason, code')).toBeNull();
  });

  it('names a login without a job list beside the GPUs it cannot account for', () => {
    const page = panel({
      sources: [source(), source({ id: 'a-bob', username: 'bob', error: { code: 'ssh_timeout' } })],
      jobs: [job()],
    });
    expect(said(page)).toEqual([
      t('node.others', { count: 4 }),
      t('jobs.missing.text', { sources: 'A · bob' }),
    ]);
  });

  it('dates a node that only a silent login remembers', () => {
    const page = panel({
      sources: [source({ stale: true, last_success: hourAgo })],
      nodes: [node({ observed_at: hourAgo })],
    });
    expect(answer(page)).toBe(t('node.old'));
    expect(page.textContent).toContain(
      t('node.lastSeen', {
        age: t('time.hoursAgo', { count: 1 }),
        what: t('node.free', { free: 2, count: 8 }),
      }),
    );
    expect(page.querySelector('.cells')).toBeNull();
    expect(page.querySelector('.drawer-actions .primary')?.textContent).toBe(t('clusters.fix'));
  });

  it('offers a job’s node by name only where the node list has it', () => {
    const data = dash({ jobs: [job()] });
    const shown = (of: Job) => {
      const element = document.createElement('div');
      element.innerHTML = renderToStaticMarkup(<JobDetail job={of} ctx={context(data)} />);
      return element;
    };
    expect(shown(job()).querySelector('button.node-name')?.textContent).toBe('g1');
    const elsewhere = shown(job({ node: 'gpu-[1-2]' }));
    expect(elsewhere.querySelector('button.node-name')).toBeNull();
    expect(elsewhere.textContent).toContain('gpu-[1-2]');
  });
});

it('reads Slurm’s folded node lists', () => {
  expect(hostNames('gpu[01-03,07],login')).toEqual(['gpu01', 'gpu02', 'gpu03', 'gpu07', 'login']);
  expect(hostNames('r[1-2]n[3-4]')).toEqual(['r1n3', 'r1n4', 'r2n3', 'r2n4']);
  expect(hostNames('a-gpu-02')).toEqual(['a-gpu-02']);
  expect(hostNames('')).toEqual([]);
});

describe('the address of a node’s panel', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const data = serverDemo();
    vi.mocked(api).mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      return [];
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const settle = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, 20));
      await vi.dynamicImportSettled();
    });
  const open = async (hash: string) => {
    window.history.replaceState(null, '', `/?demo=true${hash}`);
    await act(async () => root.render(<App />));
    await settle();
  };
  const title = () => container.querySelector('#detail-title')?.textContent;
  const press = async (key: string) => {
    const at = container.querySelector('#detail-title')!;
    await act(async () => at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    await settle();
  };
  const id = (name: string) => `example%3Acluster-b%3A${name}`;

  it('opens that node, with its jobs, and steps through the cluster’s nodes by J and K', async () => {
    await open(`#/resources?node=${id('b-gpu-02')}`);
    expect(title()).toBe('b-gpu-02');
    expect(container.querySelector('.node-panel .pane-answer')?.textContent).toBe(
      t('node.free', { free: 0, count: 8 }),
    );
    expect(container.querySelector('.node-panel .job-rows strong')?.textContent).toContain(
      'vit-pretrain',
    );
    await press('j');
    expect(title()).toBe('b-gpu-03');
    await press('k');
    expect(title()).toBe('b-gpu-02');
    await press('Escape');
    expect(title()).toBeUndefined();
    expect(window.location.hash).toBe('#/resources');
  });

  it('closes on Back, and goes on to a job from the node’s row', async () => {
    await open('#/resources?tab=nodes');
    const name = () =>
      container.querySelector<HTMLButtonElement>('[data-detail-id="example:cluster-b:b-gpu-04"]')!;
    await act(async () => name().click());
    await settle();
    expect(title()).toBe('b-gpu-04');
    await act(async () => window.history.back());
    await settle();
    expect(title()).toBeUndefined();
    await act(async () => name().click());
    await settle();
    await act(async () =>
      container.querySelector<HTMLElement>('.node-panel .job-rows .item-open')!.click(),
    );
    await settle();
    expect(window.location.hash).toContain('job=');
    expect(window.location.hash).not.toContain('node=');
    // The job's line names its node, which leads back.
    await act(async () => container.querySelector<HTMLElement>('.drawer .node-name')!.click());
    await settle();
    expect(title()).toBe('b-gpu-04');
  });

  it('says so when no login lists such a node', async () => {
    await open(`#/resources?node=${id('nope')}`);
    expect(container.textContent).toContain(t('drawer.unavailable'));
    expect(container.querySelector('.node-panel')).toBeNull();
  });
});
