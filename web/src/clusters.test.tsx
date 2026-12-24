// @vitest-environment jsdom
// The Clusters page: most free GPUs first, words that never contradict the numbers, and old or
// missing data said as such.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { api } from './api';
import { duration } from './format';
import { groupsOf } from './groups';
import { listText, setLocale, t } from './i18n';
import { ClustersPage } from './pages/Clusters';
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
  capabilities: ['jobs', 'nodes', 'qos_limits'],
  qos: [
    {
      name: 'normal',
      access: 'verified',
      limits: { MaxTRESPU: 'gres/gpu=8' },
      origin: 'test',
    },
  ],
  ...extra,
});
/** A node of 8 GPUs. */
const node = (name: string, extra: Partial<ComputeNode> = {}): ComputeNode => ({
  id: `a:${name}`,
  source_id: 'a-alice',
  cluster_id: 'a',
  name,
  state: 'mixed',
  gpu_count: 8,
  gpu_allocated: 2,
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
    nodes: [node('g1')],
    history: [],
    updated_at: now,
    refreshing: false,
    ...extra,
  });
const context = (data: Dashboard, extra: Partial<Ctx> = {}) =>
  ({
    data,
    groups: groupsOf(data),
    demo: false,
    group: 'all',
    query: '',
    attention: [],
    webPlugins: [],
    drivers: [],
    setGroup: () => {},
    setQuery: () => {},
    configure: () => {},
    diagnose: () => {},
    searchRef: { current: null },
    ...extra,
  }) as unknown as Ctx;
const render = (data: Dashboard, extra: Partial<Ctx> = {}) => {
  const element = document.createElement('div');
  element.innerHTML = renderToStaticMarkup(<ClustersPage ctx={context(data, extra)} />);
  return element;
};
/** The page as a browser draws it: the address opens tables, which a static render does not read. */
const mount = async (data: Dashboard, extra: Partial<Ctx> = {}) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.createElement('div');
  await act(async () => createRoot(element).render(<ClustersPage ctx={context(data, extra)} />));
  return element;
};
const cards = (page: Element) => [...page.querySelectorAll('.cluster-card')];
const heading = (card: Element) => card.querySelector('h2')!.textContent;
const figure = (card: Element) => card.querySelector('.cluster-free p')?.textContent;
const notes = (card: Element) =>
  [...card.querySelectorAll('.cluster-free .meta')].map((line) => line.textContent);
/** The node table's rows as text, cell by cell. */
const rows = (page: Element) =>
  [...page.querySelectorAll('.node-table tbody tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent),
  );
const free = (count: number, of: number) =>
  `${t('clusters.freeFigure', { count })} ${t('clusters.ofTotal', { count: of })}`;

beforeEach(() => window.history.replaceState(null, '', '#/resources'));
afterEach(() => {
  setLocale('en');
  vi.useRealTimers();
});

describe.each(['en', 'zh-CN'] as const)('cluster cards in %s', (locale) => {
  beforeEach(() => setLocale(locale));

  it('puts the cluster with most free GPUs first and clusters without cells last', () => {
    const b = source({ id: 'b-alice', cluster_id: 'b', name: 'B' });
    const c = source({ id: 'c-alice', cluster_id: 'c', name: 'C' });
    const page = render(
      dash({
        sources: [source(), b, c],
        nodes: [
          node('g1', { gpu_allocated: 6 }),
          node('g2', { id: 'b:g2', source_id: 'b-alice', cluster_id: 'b' }),
          node('g3', {
            id: 'c:g3',
            source_id: 'c-alice',
            cluster_id: 'c',
            state: 'down',
            gpu_allocated: 0,
          }),
        ],
      }),
    );
    expect(cards(page).map(heading)).toEqual(['B', 'A', t('clusters.row.down', { name: 'C' })]);
    expect(cards(page).map(figure)).toEqual([free(6, 8), free(2, 8), undefined]);
  });

  it('counts free GPUs of the usable ones and says in words what is left out', () => {
    const [card] = cards(
      render(
        dash({
          nodes: [
            node('g1'),
            node('g2', { state: 'drained', gpu_allocated: 0 }),
            node('g3', { state: 'IDLE+CLOUD+POWERED_DOWN', gpu_allocated: 0 }),
          ],
        }),
      ),
    );
    expect(figure(card)).toBe(free(6, 8));
    // One line under the figure, however much it leaves out.
    expect(notes(card)).toEqual([
      `${t('clusters.moreOut', { count: 8 })} · ${t('clusters.moreOnDemand', { count: 8 })}`,
    ]);
    // One cell for each GPU: free, in use, out of service, and on demand, which is no fault.
    const count = (kind: string) => card.querySelectorAll(`.cells i.${kind}`).length;
    expect([count('free'), count('used'), count('off'), count('demand')]).toEqual([6, 2, 8, 8]);
    expect(card.querySelector('.cells [title]')?.getAttribute('title')).toBe(
      `g1 · ${t('clusters.nodeUse', { used: 2, count: 8 })}`,
    );
  });

  it('says first how many of the free GPUs the reader may use', () => {
    const asked = source({ capabilities: ['jobs', 'nodes', 'qos_limits', 'qos_access'] });
    const nodes = [node('g1', { gpu_allocated: 2 }), node('g2', { gpu_allocated: 0 })];
    const lead = (jobs: Job[]) => figure(cards(render(dash({ sources: [asked], nodes, jobs })))[0]);
    // 14 are free, and the login may use 8 at once; the free ones follow in the card's notes.
    expect(lead([])).toBe(t('overview.may', { count: 8 }));
    expect(lead([job()])).toBe(t('overview.may', { count: 6 }));
    expect(lead([job({ gpu_count: 8 })])).toBe(t('overview.may.gpus'));
  });

  it('calls a planned reservation reserved, not out of service', () => {
    const [card] = cards(
      render(dash({ nodes: [node('g1'), node('g2', { state: 'idle+reserved' })] })),
    );
    expect(notes(card)).toEqual([t('clusters.moreReserved', { count: 8 })]);
  });

  it('says Full when nothing is free and Unknown when the use is not known', () => {
    const [full] = cards(render(dash({ nodes: [node('g1', { gpu_allocated: 8 })] })));
    expect(figure(full)).toBe(
      `${t('clusters.state.full')} ${t('clusters.gpuCount', { count: 8 })}`,
    );
    expect(full.textContent).not.toContain(t('clusters.freeFigure', { count: 0 }));
    const [unknown] = cards(render(dash({ nodes: [node('g1', { gpu_allocated: null })] })));
    expect(figure(unknown)).toContain(t('status.unknown'));
    expect(unknown.querySelector('.free-text')).toBeNull();
    expect(unknown.querySelectorAll('.cells i')).toHaveLength(0);
  });

  it('draws each GPU model of a mixed cluster on its own line', () => {
    const [card] = cards(
      render(dash({ nodes: [node('g1'), node('g2', { gpu_type: 'A100', gpu_allocated: 8 })] })),
    );
    expect(
      [...card.querySelectorAll('.cluster-model .meta')].map((line) => line.textContent),
    ).toEqual([
      `H100 · ${t('clusters.freeFigure', { count: 6 })}`,
      `A100 · ${t('clusters.freeFigure', { count: 0 })}`,
    ]);
  });

  it.each([
    ['down+not_responding', 'clusters.row.down'],
    ['drained', 'clusters.row.drain'],
    ['idle+maint', 'clusters.row.maint'],
    ['idle+reserved', 'clusters.row.reserved'],
  ] as const)('makes a cluster whose nodes are all %s one row that says so', (state, title) => {
    const [card] = cards(render(dash({ nodes: [node('g1', { state, gpu_allocated: 0 })] })));
    expect(card.classList).toContain('cluster-row');
    expect(heading(card)).toBe(t(title, { name: 'A' }));
    // No figure and no cells: an outage never reads as "0 free".
    expect(card.querySelector('.figure, .cells')).toBeNull();
    expect(card.textContent).not.toContain(t('clusters.logins'));
  });

  it.each([
    // Read once, so the page shows its rows; before that it shows what stands in the way.
    [
      { status: 'error', error: { code: 'ssh_timeout' }, last_success: hourAgo },
      'source.cause.timeout',
    ],
    [{ enabled: false }, 'clusters.row.paused'],
    [{ capabilities: ['jobs'] }, 'clusters.row.unknown'],
  ] as const)('says why a login with %o gives no GPUs', (extra, title) => {
    const [card] = cards(render(dash({ sources: [source(extra as Partial<Source>)] })));
    expect(heading(card)).toBe(t(title, { name: 'A' }));
    expect(card.querySelector('.figure, .cells')).toBeNull();
  });

  it('dates the last known figures of a cluster that went silent', () => {
    // An hour to the second, however long the file took to get here.
    vi.setSystemTime(Date.parse(hourAgo) + 3600_000);
    const data = dash({
      sources: [source({ stale: true, last_success: hourAgo })],
      nodes: [node('g1', { observed_at: hourAgo })],
    });
    const diagnose = vi.fn();
    const [card] = cards(render(data, { diagnose }));
    expect(heading(card)).toBe(t('source.cause.stale', { name: 'A', age: duration(3600) }));
    expect(card.textContent).toContain(
      t('clusters.row.lastKnown', {
        free: 6,
        count: 8,
        age: t('time.hoursAgo', { count: 1 }),
      }),
    );
    expect(card.querySelector('.button')?.textContent).toBe(t('clusters.fix'));
  });

  it('leaves the last figures out when a node did not say its use', () => {
    const [card] = cards(
      render(
        dash({
          sources: [source({ stale: true, last_success: hourAgo })],
          nodes: [node('g1', { gpu_allocated: null })],
        }),
      ),
    );
    expect(card.textContent).toContain(
      t('clusters.row.lastAnswered', { age: t('time.hoursAgo', { count: 1 }) }),
    );
  });

  it.each([
    ['disabled', { enabled: false }],
    ['unsupported', { capabilities: ['jobs'] }],
  ] as const)('shows no nodes retained from a %s login', async (_, extra) => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const page = await mount(dash({ sources: [source(extra as Partial<Source>)] }));
    expect(rows(page)).toEqual([]);
    expect(page.textContent).not.toContain('g1');
  });

  it.each([
    ['failed', { error: { code: 'ssh_timeout' } }],
    ['stale', { stale: true }],
  ] as const)('dates the nodes retained from a %s login', async (_, extra) => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const page = await mount(
      dash({
        sources: [source(extra as Partial<Source>)],
        nodes: [node('g1', { observed_at: hourAgo })],
      }),
    );
    expect(rows(page)[0][4]).toBe(
      `${t('clusters.state.mixed')} · ${t('time.hoursAgo', { count: 1 })}`,
    );
  });

  it('keeps the words of the node table in step with its numbers', async () => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const page = await mount(
      dash({
        nodes: [
          node('g0', { state: 'mixed', gpu_allocated: 0 }),
          node('g1', { state: 'idle', gpu_allocated: 3 }),
          node('g2', { state: 'mixed', gpu_allocated: 8 }),
          node('g3', { state: 'MIXED+POWER_DOWN' }),
          node('g4', { state: 'idle*', gpu_allocated: 0 }),
          node('g5', { state: 'FUTURE', gpu_allocated: 0 }),
          node('g6', { state: 'IDLE', partitions: [], gpu_allocated: 0 }),
          node('g7', { state: 'new_scheduler_state' }),
        ],
      }),
    );
    expect(rows(page).map((row) => [row[1], row[4]])).toEqual(
      (
        [
          [8, t('clusters.idle')],
          [5, t('clusters.state.mixed')],
          [0, t('clusters.state.full')],
          [6, t('clusters.state.mixed')],
          // A node that cannot take work has no free GPUs to speak of.
          [null, t('clusters.state.silent')],
          [null, t('clusters.future')],
          [null, t('clusters.noPartition')],
        ] as const
      )
        .map(([free, state]) => [
          free === null ? '' : t('clusters.ofCount', { used: free, count: 8 }),
          state,
        ])
        .concat([[t('status.unknown'), 'new_scheduler_state']]),
    );
    // The filter counts the nodes the card's figure is made of, partly used ones too.
    const tabs = [...page.querySelectorAll('.cluster-card [role="tab"]')].map(
      (tab) => tab.textContent,
    );
    expect(tabs).toEqual([
      `${t('filter.all')}8`,
      `${t('clusters.withFree')}3`,
      `${t('clusters.abnormalTab')}3`,
    ]);
    // The scheduler's own word stays one hover away.
    expect(page.querySelector('.node-table td [title]')?.getAttribute('title')).toBe('mixed');
    expect([...page.querySelectorAll('.node-table th')].map((th) => th.textContent)).toEqual([
      t('clusters.col.node'),
      t('clusters.freeUnit'),
      t('clusters.col.freeCores'),
      t('job.partition'),
      t('clusters.col.state'),
    ]);
    // Free cores, as free GPUs are counted: none to speak of on a node that is out.
    expect(rows(page).map((row) => row[2])).toEqual([
      ...Array.from({ length: 4 }, () => t('clusters.ofCount', { used: 28, count: 32 })),
      '',
      '',
      '',
      t('status.unknown'),
    ]);
  });

  it('shows free memory beside the cores once a node says it, in GB or TB', async () => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const GB = 1024;
    const sized = (name: string, total: number, taken: number) =>
      node(name, { memory_mb: total * GB, memory_allocated_mb: taken * GB });
    const page = await mount(
      dash({
        nodes: [
          sized('g1', 512, 332),
          sized('g2', 2048, 819),
          sized('g3', 2048, 1536),
          sized('g4', 2048, 2048),
          node('g5'),
        ],
      }),
    );
    expect(page.querySelector('.node-table th:nth-child(4)')?.textContent).toBe(
      t('clusters.col.freeMemory'),
    );
    const of = (used: number | string, count: string) => t('clusters.ofCount', { used, count });
    expect(rows(page).map((row) => row[3])).toEqual([
      of(180, '512 GB'),
      // 1229 of 2048 GB: tenths of a TB, rounded down, and the unit said once.
      of(1.2, '2 TB'),
      of('512 GB', '2 TB'),
      of(0, '2 TB'),
      // A node that does not say its memory is not one with none.
      t('status.unknown'),
    ]);
  });

  it('never calls a node that cannot take work free or in use', async () => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const states = [
      ['down*', 'clusters.state.down'],
      ['drained', 'clusters.state.drain'],
      ['mixed+drain', 'clusters.state.drain'],
      ['idle+maint', 'clusters.state.maint'],
      ['idle+reserved', 'clusters.state.reserved'],
      ['idle+inval', null],
    ] as const;
    const page = await mount(
      dash({ nodes: states.map(([state], index) => node(`g${index}`, { state })) }),
    );
    // With no node that can take work there is nothing free to count, so no columns for it.
    const headers = (table: Element) =>
      [...table.querySelectorAll('.node-table th')].map((th) => th.textContent);
    expect(headers(page)).toEqual([
      t('clusters.col.node'),
      t('job.partition'),
      t('clusters.col.state'),
    ]);
    // The scheduler's own word is in the node's panel; one with no plain label stays here.
    expect(Object.fromEntries(rows(page).map((row) => [row[0], row[2]]))).toEqual(
      Object.fromEntries(states.map(([state, key], index) => [`g${index}`, key ? t(key) : state])),
    );
    // Beside a node that can, the columns are there and the others' cells stay empty.
    const mixed = await mount(
      dash({
        nodes: [node('up'), ...states.map(([state], index) => node(`g${index}`, { state }))],
      }),
    );
    expect(headers(mixed)).toContain(t('clusters.freeUnit'));
    const out = rows(mixed).filter((row) => row[0] !== 'up');
    expect(out.map((row) => [row[1], row[2]])).toEqual(states.map(() => ['', '']));
  });

  it('shows the login limits and use, and opens the login from there', async () => {
    window.history.replaceState(null, '', '#/resources?tab=accounts');
    const diagnose = vi.fn();
    const page = await mount(dash({ jobs: [job()] }), { diagnose });
    const table = page.querySelector('.cluster-accounts-table')!;
    expect([...table.querySelectorAll('th')].map((th) => th.textContent)).toContain(
      t('clusters.col.qos'),
    );
    expect(table.querySelector('.cluster-limits')?.textContent).toBe(
      `normal ${t('clusters.ofCount', { used: 2, count: 8 })}`,
    );
    const login = table.querySelector<HTMLButtonElement>('td .link')!;
    // The only login there is not told from another.
    expect(login.textContent).toBe('alice');
    await act(async () => login.click());
    expect(diagnose).toHaveBeenCalledOnce();
    expect(page.querySelector('.cluster-foot p')?.textContent).toBe(
      t('clusters.use.first', { used: 2, limit: 8, queue: 'normal' }),
    );
  });

  it('says the reader uses none only when every login was read', () => {
    const [idle] = cards(render(dash({})));
    expect(idle.querySelector('.cluster-foot p')?.textContent).toBe(
      t('clusters.use.none', { limit: 8, queue: 'normal' }),
    );
    const [partial] = cards(
      render(dash({ sources: [source(), source({ id: 'a-bob', username: 'bob', stale: true })] })),
    );
    expect(partial.querySelector('.cluster-foot p')?.textContent).not.toBe(
      t('clusters.use.none', { limit: 8, queue: 'normal' }),
    );
  });

  it('names whose logins hold the GPUs, and who is reading', async () => {
    const logins = [source(), source({ id: 'a-bob', username: 'bob' })];
    const elsewhere = source({ id: 'b-alice', cluster_id: 'b', name: 'B' });
    const foot = (data: Dashboard) => cards(render(data))[0].querySelector('.cluster-foot p')!;
    // The name most logins sign in with is the reader's.
    expect(foot(dash({ sources: [...logins, elsewhere] })).textContent).toContain(
      listText([t('clusters.use.you'), 'bob']),
    );
    window.history.replaceState(null, '', '#/resources?tab=accounts');
    const page = await mount(dash({ sources: [...logins, elsewhere] }));
    const marked = [...page.querySelectorAll('.cluster-accounts-table td .link')];
    expect(marked.map((login) => login.textContent)).toContain(
      t('clusters.login.you', { name: 'alice' }),
    );
    // A tie says nothing about who reads, so nobody is marked.
    const untold = foot(dash({ sources: logins })).textContent!;
    expect(untold).toContain('alice');
    expect(untold).not.toContain(t('clusters.use.you'));
    // Another person's only login here is theirs, never "you".
    const theirs = dash({
      sources: [
        source({ username: 'bob' }),
        source({ id: 'b', cluster_id: 'b' }),
        source({ id: 'c', cluster_id: 'c' }),
      ],
    });
    const card = cards(render(theirs)).find((item) => heading(item) === 'A')!;
    expect(card.querySelector('.cluster-foot p')?.textContent).toContain(
      t('clusters.use.other', { login: 'bob', count: '0' }),
    );
  });

  it('says where to read why a node is out, with a command for that login', async () => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const page = await mount(
      dash({ nodes: [node('g1'), node('g2', { state: 'drained', gpu_allocated: 0 })] }),
      { nodes: [] },
    );
    const alias = source().ssh_alias;
    expect(page.querySelector('.node-reason code')?.textContent).toBe(
      `ssh alice@${alias} sinfo -R`,
    );
    const fine = await mount(dash({}), { nodes: [] });
    expect(fine.querySelector('.node-reason')).toBeNull();
  });

  it("says why a node is out in the scheduler's words, and then asks nothing", async () => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const why = 'GPU 3 fell off the bus and the vendor has been asked for a new board';
    const page = await mount(
      dash({
        nodes: [
          node('g1'),
          node('g2', { state: 'drained', gpu_allocated: 0, reason: why }),
          // A label that says all there is to say has no reason to ask for.
          node('g3', { state: 'future', gpu_allocated: 0 }),
        ],
      }),
      { nodes: [] },
    );
    expect(page.querySelector('.node-table span.meta[title]')?.textContent).toBe(
      ` · ${why.slice(0, 47).trimEnd()}…`,
    );
    expect(page.querySelector('.node-reason')).toBeNull();
  });

  it('filters the nodes of one card without opening the others', async () => {
    window.history.replaceState(null, '', '#/resources');
    const page = await mount(
      dash({
        sources: [source(), source({ id: 'b', cluster_id: 'b', name: 'B' })],
        nodes: [
          ...Array.from({ length: 5 }, (_, index) => node(`g${index}`)),
          node('h0', { cluster_id: 'b', source_id: 'b' }),
        ],
      }),
    );
    const show = page.querySelector<HTMLButtonElement>('.cluster-views [aria-expanded]')!;
    await act(async () => show.click());
    const free = page.querySelectorAll<HTMLButtonElement>('.cluster-card [role="tab"]')[1];
    await act(async () => free.click());
    expect(free.getAttribute('aria-selected')).toBe('true');
    expect(page.querySelectorAll('.node-table')).toHaveLength(1);
    expect(window.location.hash).toBe('#/resources');
  });

  it('opens a node from its row or its squares, as one step that Back undoes', async () => {
    window.history.replaceState(null, '', '#/resources?tab=nodes');
    const page = await mount(dash({ nodes: [node('g1'), node('g2')] }));
    const push = vi.spyOn(window.history, 'pushState');
    const name = page.querySelector<HTMLButtonElement>('.node-table tbody .link')!;
    // A key reaches the name, not the row; the two say which node they open.
    expect([name.dataset.detailKey, name.dataset.detailId]).toEqual(['node', 'a:g1']);
    expect(page.querySelector('.node-table tr[tabindex]')).toBeNull();
    await act(async () => name.click());
    expect(window.location.hash).toBe('#/resources?tab=nodes&node=a%3Ag1');
    expect(push).toHaveBeenCalledOnce();
    expect(page.querySelector('.node-table tr.selected .link')?.getAttribute('aria-current')).toBe(
      'true',
    );
    // From node to node is no new step.
    await act(async () => page.querySelectorAll<HTMLElement>('.cells > span')[1].click());
    expect(window.location.hash).toBe('#/resources?tab=nodes&node=a%3Ag2');
    expect(push).toHaveBeenCalledOnce();
    expect(page.querySelector('.cells [data-open="at"]')?.getAttribute('title')).toContain('g2');
    push.mockRestore();
  });

  it('shows the clusters a search finds and says how many nodes, or that none match', async () => {
    const data = dash({
      sources: [source(), source({ id: 'b-alice', cluster_id: 'b', name: 'B' })],
      nodes: [
        node('g1'),
        node('g2'),
        node('h1', { id: 'b:h1', source_id: 'b-alice', cluster_id: 'b' }),
      ],
    });
    const status = (page: Element) => page.querySelector('.toolbar [role="status"]')?.textContent;
    const found = await mount(data, { query: 'g' });
    expect(status(found)).toBe(t('clusters.found', { count: 3 }));
    const one = await mount(data, { query: 'h1' });
    expect(status(one)).toBe(t('clusters.found', { count: 1 }));
    expect(cards(one).map(heading)).toEqual(['B']);
    const none = await mount(data, { query: 'zzzz' });
    expect(status(none)).toBe(t('clusters.nodes.noMatch'));
    // Nothing shown, so no key and no note about figures.
    expect(cards(none)).toHaveLength(0);
    expect(none.querySelector('.data-line')).toBeNull();
    // The search box is named by the words it shows, then by what it searches.
    expect(none.querySelector('input')?.getAttribute('aria-label')).toBe(t('clusters.searchNodes'));
    expect(t('clusters.searchNodes').startsWith(t('search.placeholder'))).toBe(true);
  });

  it('keeps the toolbar above the note and the note above the cards', async () => {
    const data = dash({
      sources: [source()],
      nodes: Array.from({ length: 13 }, (_, index) => node(`g${index}`)),
    });
    const page = render(data);
    expect([...page.firstElementChild!.parentElement!.children].map((el) => el.className)).toEqual([
      'toolbar bare',
      'data-line',
      'cluster-cards',
    ]);
  });

  it('offers a picker when there are many clusters', () => {
    const many = Array.from({ length: 9 }, (_, index) =>
      source({ id: `s${index}`, cluster_id: `c${index}`, name: `Site ${index}` }),
    );
    const page = render(dash({ sources: many, nodes: [] }));
    expect(page.querySelector('.toolbar select')?.getAttribute('aria-label')).toBe(
      t('filter.byGroup'),
    );
    expect(cards(page)).toHaveLength(9);
  });
});

describe('the address of a node', () => {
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
  const open = async (url: string) => {
    window.history.replaceState(null, '', url);
    await act(async () => root.render(<App />));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
  };
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(
      (item) => item.textContent === label,
    )!;
    await act(async () => button.click());
  };
  const names = () => rows(container).map((row) => row[0]);

  it('shows that node of that cluster, with a way back to all of them', async () => {
    await open('/?demo=true#/resources?group=example%3Acluster-b&tab=nodes&q=b-gpu-07');
    expect(cards(container).map(heading)).toEqual(['Cluster B']);
    expect(names()).toEqual(['b-gpu-07']);
    await click(t('clusters.showAllNodes'));
    expect(names()).toHaveLength(8);
    expect(window.location.hash).not.toContain('q=');
  });

  it('opens and closes the nodes of one cluster', async () => {
    await open('/?demo=true#/resources');
    expect(rows(container)).toHaveLength(0);
    const toggle = () => cards(container)[0].querySelector<HTMLButtonElement>('[aria-expanded]')!;
    await act(async () => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().textContent).toBe(t('clusters.hideNodes'));
    expect(rows(container).length).toBeGreaterThan(0);
    // The logins open right under their button, not below all the nodes.
    const button = (key: 'clusters.logins' | 'clusters.hideLogins') =>
      [...cards(container)[0].querySelectorAll('button')].find(
        (each) => each.textContent === t(key),
      );
    await act(async () => button('clusters.logins')!.click());
    expect(button('clusters.hideLogins')!.getAttribute('aria-expanded')).toBe('true');
    const tables = [...cards(container)[0].querySelectorAll('table')];
    expect(tables[0].textContent).toContain(t('clusters.col.qos'));
    await act(async () => button('clusters.hideLogins')!.click());
    await act(async () => toggle().click());
    expect(rows(container)).toHaveLength(0);
  });
});
