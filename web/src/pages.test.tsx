import { setLocale, t } from './i18n';
import type { MessageKey } from './i18n';
import { ClustersPage } from './pages/Clusters';
import { PlanPage } from './pages/Plan';
import { CostView } from './pages/Usage';
import { serverDashboard, serverDemo } from './test-server';
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { groupsOf } from './groups';
import { CloudPage } from './pages/Cloud';
import { jobElapsed, jobReason } from './jobFacts';
import { eventJob } from './eventJob';
import { money, relativeTime } from './domain';
import { ArrayDetail, InstanceDetail, JobDetail } from './pages/Details';
import { JobsPage } from './pages/Jobs';
import { OverviewPage } from './pages/Overview';
import type { Ctx } from './pages/shared';
import { gpuText, JobRow } from './pages/JobRows';
import { diagnosis } from './pages/JobPanel';
import { shutText } from './sourceHelp';
import type { Dashboard, DeckEvent, Instance, Job, Source } from './types';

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
const job = (id: string, extra: Partial<Job> = {}): Job => ({
  id: `a:${id}`,
  source_id: 'a-alice',
  cluster_id: 'a',
  name: `train-${id}`,
  user: 'alice',
  account: '',
  partition: 'gpu',
  qos: 'normal',
  state: 'RUNNING',
  gpu_count: 1,
  gpu_type: 'a100',
  cpu_count: 1,
  node: 'g1',
  elapsed: '1:00',
  reason: null,
  gpu_utilization: null,
  cpu_utilization: null,
  memory_utilization: null,
  observed_at: hourAgo,
  ...extra,
});
const dash = (extra: Partial<Dashboard>): Dashboard =>
  serverDashboard({
    mode: 'live',
    sources: [source()],
    jobs: [],
    instances: [],
    nodes: [],
    history: [],
    updated_at: now,
    refreshing: false,
    ...extra,
  });
const ctx = (input: Dashboard) =>
  ({
    data: serverDashboard(input),
    groups: groupsOf(input),
    demo: false,
    group: 'all',
    query: '',
    attention: [],
    webPlugins: [],
    tools: [],
    drivers: [],
    plugin: {},
    setGroup: () => {},
    openJob: () => {},
    openArray: () => {},
    configure: () => {},
  }) as unknown as Ctx;
/** What a reader sees, without the tags. */
const words = (html: string) => html.replace(/<[^>]+>/g, '');
/** Markup without names and tooltips: what a sighted reader sees without hovering. */
const visible = (html: string) => html.replace(/\s(?:aria-label|title)="[^"]*"/g, '');
/** "Label=count" for each job state tab. */
const tabs = (html: string) =>
  [...html.matchAll(/role="tab"[^>]*>([^<]*)<span>([^<]*)<\/span>/g)].map(
    (match) => `${match[1]}=${match[2]}`,
  );
/** The rows of a job list, as their markup. */
const rows = (html: string): string[] => html.match(/<li class="item[^"]*">.*?<\/li>/g) ?? [];
/** The text of a row's part: its name, what is happening, or its time. */
const part = (row: string, name: 'name' | 'what' | 'end') =>
  row
    .match(
      new RegExp(
        `<span class="item-${name}">(.*?)</span>(?=<span class="item-|</(?:button|a|div)>)`,
      ),
    )?.[1]
    .replace(/<\/strong><small>/, ' | ')
    .replace(/<[^>]+>/g, '') ?? '';
/** The count of each job state tab, by the state. */
const states = (html: string) =>
  tabs(html).filter((tab) => /^(Running|Queued|运行中|排队中)=/.test(tab));

/** The clusters with free GPUs, one row each; nothing when no cluster has any. */
function overviewPlaces(html: string) {
  return html.match(/<div class="free-places"[^>]*>.*?<\/ul>/s)?.[0] ?? '';
}
/** The Overview's answer as read. */
const answer = (html: string) =>
  html.match(/<p class="answer">.*?<\/p>/s)![0].replace(/<[^>]*>/g, '');
/** The spaces beside a figure are drawn, not written. */
const said = (text: string) => text.replace(/\s/g, '');
/** The panel of a job list under a heading, as its markup. */
const section = (html: string, title: string) =>
  html.split('<section').find((panel) => panel.includes(`<h2>${title}<`)) ?? '';
/** The one line about what did not answer. */
const partialNote = (html: string) => html.match(/<p class="partial-note">.*?<\/p>/s)?.[0] ?? '';

// The only cluster login is failing (SSH timeout); its last snapshot still lists 3 jobs.
const failing = source({
  status: 'error',
  error: { code: 'ssh_timeout' },
  last_success: hourAgo,
  stale: true,
});

describe('jobs of a cluster whose collection is not current', () => {
  it('gives no count, not 0, and lists the last-known jobs as old', () => {
    const data = dash({
      sources: [failing],
      jobs: [job('1'), job('2'), job('3', { state: 'PENDING' })],
    });
    const html = renderToStaticMarkup(<JobsPage ctx={ctx(data)} />);
    expect(states(html)).toEqual([]);
    expect(html).not.toMatch(/No jobs/);
    // They stand under a heading that says they are not current, each with when it was seen.
    const old = rows(section(html, t('jobs.noList')));
    expect(old).toHaveLength(3);
    expect(rows(html)).toHaveLength(3);
    expect(part(old[0], 'end')).toBe(t('jobs.runningAgo', { time: relativeTime(hourAgo) }));
    expect(part(old[2], 'end')).toBe(t('jobs.queuedAgo', { time: relativeTime(hourAgo) }));
    // One line says who did not answer.
    expect(html.match(/class="partial-note"/g)).toHaveLength(1);
    expect(html).toContain(t('partial.silent', { names: 'A' }));
  });

  it('says the jobs were not collected instead of "No jobs"', () => {
    const html = renderToStaticMarkup(<JobsPage ctx={ctx(dash({ sources: [failing] }))} />);
    expect(html).not.toMatch(/No jobs/);
    expect(html).toContain('No job list yet');
    expect(html).toContain('No current job list from A · alice');
  });

  it('counts what it lists and says once that there may be more while another login is current', () => {
    const b = source({ id: 'b-bob', cluster_id: 'b', name: 'B', username: 'bob' });
    const data = dash({
      sources: [failing, b],
      jobs: [
        job('1'),
        job('b1', { id: 'b:1', source_id: 'b-bob', cluster_id: 'b' }),
        job('b2', { id: 'b:2', source_id: 'b-bob', cluster_id: 'b' }),
      ],
    });
    const html = renderToStaticMarkup(<JobsPage ctx={ctx(data)} />);
    // What a silent login had is not counted as running.
    expect(states(html)).toEqual(['Running=2']);
    expect(html.split(t('partial.jobs'))).toHaveLength(2);
    // Only its job stands apart as not current.
    expect(rows(section(html, t('status.RUNNING')))).toHaveLength(2);
    expect(rows(html)).toHaveLength(3);
    const old = rows(section(html, t('jobs.noList')));
    expect(old).toHaveLength(1);
    expect(part(old[0], 'name')).toContain('train-1');
  });

  it('keeps exact counts and plain rows while every login is current', () => {
    const html = renderToStaticMarkup(
      <JobsPage ctx={ctx(dash({ jobs: [job('1'), job('2', { state: 'PENDING' })] }))} />,
    );
    expect(states(html)).toEqual(['Running=1', 'Queued=1']);
    expect(rows(html)).toHaveLength(2);
    expect(html).not.toContain('partial-note');
    expect(html).not.toContain(t('jobs.noList'));
  });

  it('does not tell a collected cluster without jobs to connect a cluster', () => {
    const html = renderToStaticMarkup(<JobsPage ctx={ctx(dash({}))} />);
    expect(states(html)).toEqual(['Running=0', 'Queued=0']);
    expect(html).toContain('No jobs');
    expect(html).not.toContain('Connect a cluster');
  });

  it('leaves out the jobs of a disabled login', () => {
    const data = dash({
      sources: [source({ enabled: false, status: 'unconfigured', stale: true })],
      jobs: [job('1')],
    });
    const html = renderToStaticMarkup(<JobsPage ctx={ctx(data)} />);
    expect(html).not.toContain('train-1');
    expect(html).toContain(t('setup.paused'));
  });

  it('does not say "nothing is running" on the overview', () => {
    const empty = renderToStaticMarkup(<OverviewPage ctx={ctx(dash({ sources: [failing] }))} />);
    expect(empty).not.toContain(t('overview.jobs.none'));
    expect(empty).toContain(t('overview.jobs.unknown'));
    const html = renderToStaticMarkup(
      <OverviewPage ctx={ctx(dash({ sources: [failing], jobs: [job('1')] }))} />,
    );
    // What was seen last is not listed or counted as running here: the Jobs page has it.
    expect(html).not.toContain('train-1');
    expect(html).not.toContain(t('overview.running', { count: 1 }));
    expect(html).toContain(t('overview.jobs.unknown'));
    expect(partialNote(html)).toContain('A');
  });
});

function clusterData(states: string[], state: Source['cluster_state'] = 'available') {
  return dash({
    sources: [
      source({
        cluster_state: state,
        capabilities: ['jobs', 'nodes', 'qos_limits', 'qos_access'],
        qos: [
          {
            name: 'normal',
            access: 'verified',
            limits: { MaxTRESPU: 'gres/gpu=8' },
            origin: 'test',
          },
        ],
      }),
    ],
    nodes: states.map((state, i) => ({
      id: `a:${i}`,
      source_id: 'a-alice',
      cluster_id: 'a',
      name: `node-${i}`,
      state,
      gpu_count: 8,
      gpu_allocated: state === 'mixed' ? 2 : 0,
      gpu_type: 'example',
      cpu_count: 32,
      cpu_allocated: 0,
      partitions: ['gpu'],
      observed_at: now,
    })),
  });
}

describe('the last SSH check of a machine', () => {
  const twoMinutesAgo = new Date(Date.now() - 2 * 60_000).toISOString();
  const machine: Instance = {
    id: 'manual:lab-box1',
    source_id: 'manual',
    platform: 'Lab workstation',
    name: 'dev-box',
    state: 'running',
    gpu_count: 2,
    gpu_allocated: 1,
    gpu_type: 'RTX 4090',
    gpu_utilization: 40,
    cpu_utilization: 10,
    memory_utilization: 20,
    host: '192.0.2.20',
    port: 22,
    username: 'alice',
    ssh_alias: 'cd-lab-workstation-box1',
    identity_file: null,
    hourly_cost: null,
    currency: 'USD',
    observed_at: twoMinutesAgo,
    ssh_status: 'reachable',
    last_probe_attempt: twoMinutesAgo,
    metrics_scope: 'host_visible',
    manual: true,
  };
  const drawer = (item: Instance) =>
    renderToStaticMarkup(
      <InstanceDetail
        item={item}
        ctx={ctx(dash({ instances: [item] }))}
        onProbe={async () => {}}
        onEdit={() => {}}
        onDelete={async () => {}}
      />,
    );

  it('shows when it was checked and how many GPUs were assigned', () => {
    const html = drawer(machine);
    expect(html).toContain('Reachable');
    expect(html).toContain('checked 2 min ago');
    expect(html).toMatch(/GPUs a program holds<\/dt><dd>1</);
    const page = renderToStaticMarkup(
      <CloudPage ctx={ctx(dash({ sources: [], instances: [machine] }))} />,
    );
    // A machine that answers says nothing about it in the list; the panel has the check.
    expect(page).not.toContain('Reachable');
    expect(page).not.toContain('checked 2 min ago');
  });

  it('says why the GPUs assigned are unknown instead of showing 0', () => {
    const html = drawer({
      ...machine,
      gpu_allocated: null,
      probe_warnings: [{ code: 'gpu_processes_unavailable', detail: 'rocm-smi' }],
    });
    expect(words(html)).toContain('GPUs a program holdsUnknown');
    expect(html).toContain('GPU processes unavailable: rocm-smi');
  });

  it('leaves the busy count out for a provider instance, which holds what it rents', () => {
    const html = drawer({ ...machine, manual: false, metrics_scope: undefined });
    expect(html).not.toContain('GPUs assigned');
  });
});

afterEach(() => setLocale('en'));
describe.each(['en', 'zh-CN'] as const)('Overview order in %s', (locale) => {
  it.each([false, true])('leads with the free GPUs, then jobs (example mode: %s)', (demo) => {
    setLocale(locale);
    const data = serverDemo();
    const context = ctx(data);
    context.demo = demo;
    context.webPlugins = [
      { id: 'test-aside', overview: () => <aside data-testid="overview-aside" /> },
    ];
    const html = renderToStaticMarkup(<OverviewPage ctx={context} />);
    const free = html.indexOf('class="panel free-card"');
    const jobs = html.indexOf('home-jobs');
    expect(free).toBeGreaterThan(-1);
    expect(jobs).toBeGreaterThan(free);
    // The reader's own limits lead, not what is free: 28 and 20 are, and 8 may be used.
    expect(said(answer(html))).toBe(said(t('overview.may.answer', { value: 8 })));
    // A login did not answer: the line under the figure says so, the figure carries no mark.
    expect(partialNote(html)).toContain(t('partial.hint'));
    const places = overviewPlaces(html);
    expect(places.indexOf('Cluster B')).toBeLessThan(places.indexOf('Cluster A'));
    expect(places).toContain(t('overview.free.count', { count: 28 }));
    // The one queue that gives so many is named with its cluster.
    expect(places).toContain(t('overview.may.in', { queue: 'long' }));
    expect(places).toContain('href="#/resources');
    // One primary button, and no figure tiles, cluster list or history beside it.
    expect(html.match(/button primary/g)).toHaveLength(1);
    expect(html).toContain('href="#/plan"');
    expect(html).not.toMatch(/class="stat|jobs-table|trend-chart|activity/);
    if (demo) expect(html).not.toContain('data-testid="overview-aside"');
    else expect(html.indexOf('data-testid="overview-aside"')).toBeGreaterThan(jobs);
  });
});

describe.each(['en', 'zh-CN'] as const)('server summary rendering in %s', (locale) => {
  it('shows a healthy resting cluster without an outage or double-counted GPUs', () => {
    setLocale(locale);
    const context = ctx(clusterData(['IDLE+CLOUD+POWERED_DOWN', 'IDLE+POWERING_UP']));
    // The Overview shows what is free only; the breakdown is on the cluster card and the plan.
    const overview = renderToStaticMarkup(<OverviewPage ctx={context} />);
    expect(overview).not.toContain('16 unavailable · 16 total');
    expect(overview).not.toContain(t('plan.verdict.unavailable'));
    const clusters = renderToStaticMarkup(<ClustersPage ctx={context} />);
    const plan = renderToStaticMarkup(<PlanPage ctx={context} />);
    // Nothing runs there yet, so the card counts what would start, not "0 free".
    expect(words(clusters)).toContain(`16 ${t('clusters.startOnDemand')}`);
    expect(plan).toContain(t('plan.why.onDemand', { count: 16 }));
    for (const html of [clusters, plan]) {
      expect(html).not.toContain('16 unavailable · 16 total');
      expect(html).not.toContain(t('plan.verdict.unavailable'));
    }
  });

  it('labels on-demand GPUs separately from free capacity', () => {
    setLocale(locale);
    const context = ctx(clusterData(['mixed', 'IDLE+CLOUD+POWERED_DOWN', 'FUTURE', 'ERROR']));
    expect(renderToStaticMarkup(<OverviewPage ctx={context} />)).not.toContain(
      t('summary.unknownNodes', { count: 2 }),
    );
    const clustersHtml = renderToStaticMarkup(<ClustersPage ctx={context} />);
    const plan = renderToStaticMarkup(<PlanPage ctx={context} />);
    expect(words(clustersHtml)).toContain(
      `${t('clusters.freeFigure', { count: 6 })} ${t('clusters.ofTotal', { count: 8 })}`,
    );
    expect(clustersHtml).toContain(t('clusters.moreOnDemand', { count: 8 }));
    expect(plan).toContain(t('plan.why.onDemand', { count: 8 }));
    for (const html of [clustersHtml, plan])
      expect(html).not.toContain(t('summary.unknownNodes', { count: 2 }));
  });

  it('shows the same all-down capacity on Overview, Clusters and Where to run', () => {
    setLocale(locale);
    const context = ctx(clusterData(Array(70).fill('down+not_responding'), 'unavailable'));
    const overview = renderToStaticMarkup(<OverviewPage ctx={context} />);
    const clusters = renderToStaticMarkup(<ClustersPage ctx={context} />);
    const plan = renderToStaticMarkup(<PlanPage ctx={context} />);
    // No page reads the outage as 0 of 560 usable GPUs.
    for (const html of [overview, clusters, plan]) expect(html).not.toContain('0 / 560');
    // All three agree: no usable GPUs. A cluster that is down has no row among the free ones.
    expect(answer(overview)).toContain('0');
    expect(overviewPlaces(overview)).toBe('');
    expect(clusters).toContain(`<h2>${t('clusters.row.down', { name: 'A' })}</h2>`);
    expect(clusters).not.toContain('class="figure');
    expect(plan).toContain(t('plan.down.all', { count: 70 }));
    expect(plan).toContain(t('plan.verdict.unavailable'));
  });

  it('leaves a cluster that is switched off out of the free GPUs', () => {
    setLocale(locale);
    const data = clusterData(['idle']);
    // Each asks the server's own code, which starts Python: one page for one state of the data.
    const page = () => renderToStaticMarkup(<OverviewPage ctx={ctx(serverDashboard(data))} />);
    const eight = said(t('overview.free.answer', { value: 8 }));
    data.sources.push(source({ id: 'b-alice', cluster_id: 'b', name: 'B' }));
    // B answered but listed no node, so its GPUs are not in the figure, and the page says so.
    const listed = page();
    expect(said(answer(listed))).toBe(eight);
    expect(partialNote(listed)).toContain(t('partial.free', { names: 'B' }));
    expect(partialNote(listed)).toContain(t('partial.hint'));
    data.sources[1].enabled = false;
    const off = page();
    expect(said(answer(off))).toBe(eight);
    expect(partialNote(off)).toBe('');
  });

  it.each(['error', 'stale'] as const)(
    'keeps the outage wording when another login is %s',
    (status) => {
      setLocale(locale);
      const data = clusterData(['down'], 'unavailable');
      data.sources.push(
        source({
          id: 'a-bob',
          username: 'bob',
          status,
          error: status === 'error' ? { code: 'ssh_timeout' } : null,
          stale: status === 'stale',
        }),
      );
      const context = ctx(data);
      // The other login's state leads the status, but the outage still shows: no free row on
      // the Overview, and the card says what holds the GPUs back.
      const overview = renderToStaticMarkup(<OverviewPage ctx={context} />);
      const card = renderToStaticMarkup(<ClustersPage ctx={context} />).split('</section>')[0];
      expect(overviewPlaces(overview)).toBe('');
      expect(card).toContain(t('clusters.row.down', { name: 'A' }));
      expect(card).not.toContain('0 / 8');
      // It names the login it is about: the others were read as usual.
      expect(partialNote(overview)).toContain('bob');
    },
  );

  it.each(['empty', 'failed', 'stale', 'unsupported'])(
    'uses a quiet placeholder for %s node data',
    (condition) => {
      setLocale(locale);
      const data = clusterData(condition === 'empty' ? [] : ['mixed']);
      if (condition === 'failed') data.sources[0].error = { code: 'ssh_timeout' };
      if (condition === 'stale') data.sources[0].stale = true;
      if (condition === 'unsupported') data.sources[0].capabilities = ['jobs'];
      const context = ctx(data);
      const overview = renderToStaticMarkup(<OverviewPage ctx={context} />);
      const clusters = renderToStaticMarkup(<ClustersPage ctx={context} />).split('</section>')[0];
      expect(context.data.summary.nodes.nodes).toBe(0);
      // Free GPUs are not known: the answer says so, never "0 free"; the cluster is a row in words.
      expect(answer(overview)).toBe(t('overview.free.unknown'));
      expect(overviewPlaces(overview)).toBe('');
      expect(clusters).toContain('class="panel cluster-card cluster-row"');
      expect(clusters).not.toContain('class="figure');
      for (const html of [overview, clusters]) expect(html).not.toContain('meter-track');
    },
  );

  it.each(['new_scheduler_state'])('keeps the usable subtotal when a node is %s', (state) => {
    setLocale(locale);
    const context = ctx(clusterData(['mixed', state], 'unknown'));
    const overview = renderToStaticMarkup(<OverviewPage ctx={context} />);
    const clusters = renderToStaticMarkup(<ClustersPage ctx={context} />);
    expect(answer(overview)).toBe(t('overview.free.unknown'));
    expect(clusters).toContain(`<strong class="figure ">${t('status.unknown')}</strong>`);
    expect(words(clusters)).toContain(t('summary.unknownNodes', { count: 1 }));
  });

  it.each([
    ['available', ['mixed', 'mixed', 'mixed', 'drained'], 24, 6],
    ['degraded', ['mixed', ...Array(9).fill('drained')], 8, 2],
  ] as const)(
    'shows what is free on an %s cluster without escalating individual drained nodes',
    (state, states, usable, allocated) => {
      setLocale(locale);
      const context = ctx(clusterData([...states], state));
      const overview = overviewPlaces(renderToStaticMarkup(<OverviewPage ctx={context} />));
      const clusters = renderToStaticMarkup(<ClustersPage ctx={context} />);
      expect(overview).toContain(t('overview.free.count', { count: usable - allocated }));
      expect(words(clusters)).toContain(
        `${t('clusters.freeFigure', { count: usable - allocated })} ${t('clusters.ofTotal', { count: usable })}`,
      );
      const out = states.length * 8 - usable;
      // Drained nodes lower the free count. Overview draws their cells as outlines, named for a
      // screen reader; the card says it in words.
      expect(overview).toContain(t('overview.cells.off', { count: out }));
      expect(clusters).toContain(t('clusters.moreOut', { count: out }));
    },
  );

  it('shows allocation over usable GPUs without a zero-unavailable line for a healthy cluster', () => {
    setLocale(locale);
    const context = ctx(clusterData(['mixed', 'mixed']));
    const overview = overviewPlaces(renderToStaticMarkup(<OverviewPage ctx={context} />));
    const clusters = renderToStaticMarkup(<ClustersPage ctx={context} />);
    expect(overview).toContain(t('overview.free.count', { count: 12 }));
    expect(words(clusters)).toContain(
      `${t('clusters.freeFigure', { count: 12 })} ${t('clusters.ofTotal', { count: 16 })}`,
    );
    // "0 out of service" is never a visible line.
    const zero = t('overview.cells.off', { count: 0 });
    for (const html of [overview, clusters]) expect(visible(html)).not.toContain(zero);
  });

  it('renders server figures without deriving them again from rows', () => {
    setLocale(locale);
    const context = ctx(serverDemo());
    context.data.summary.groups['example:cluster-b'].nodes.unallocated = 123;
    context.data.summary.spend = { applies: true, rates: { USD: 87.5 }, priced: 2, unpriced: [] };
    const overview = renderToStaticMarkup(<OverviewPage ctx={context} />);
    expect(overviewPlaces(overview)).toContain(t('overview.free.count', { count: 123 }));
    const cost = renderToStaticMarkup(<CostView ctx={context} range="7d" notice={<p />} />);
    expect(cost).toContain(t('usage.now', { rates: money(87.5, 'USD') }));
  });
});

describe.each(['en', 'zh-CN'] as const)('scheduler field names in %s', (locale) => {
  it.each([
    ['slurm', ['Account', 'Partition', 'Queue (QoS)'], ['计费账户', '分区', 'QoS']],
    ['pbs', ['Account', 'Queue'], ['计费账户', '队列']],
    ['lsf', ['Project', 'Queue'], ['项目', '队列']],
    [
      'kubernetes',
      ['Namespace', 'Node pool', 'Priority class'],
      ['命名空间', '节点池', '优先级类'],
    ],
    ['plugin-scheduler', ['Account', 'Partition', 'Queue (QoS)'], ['计费账户', '分区', 'QoS']],
    ['constructor', ['Account', 'Partition', 'Queue (QoS)'], ['计费账户', '分区', 'QoS']],
    ['toString', ['Account', 'Partition', 'Queue (QoS)'], ['计费账户', '分区', 'QoS']],
    ['__proto__', ['Account', 'Partition', 'Queue (QoS)'], ['计费账户', '分区', 'QoS']],
    ['', ['Account', 'Partition', 'Queue (QoS)'], ['计费账户', '分区', 'QoS']],
  ])(
    'uses the job source driver %s, with neutral labels for plugins and missing sources',
    (driver, en, zh) => {
      setLocale(locale);
      const queued = driver === 'pbs' || driver === 'lsf';
      const item = job('terms', {
        account: 'research',
        partition: 'gpu',
        qos: queued ? 'gpu' : 'normal',
      });
      // A different login comes first: lookup must use source_id, not the first cluster login.
      const data = dash({
        sources: [source({ id: 'other-login' }), ...(driver ? [source({ driver })] : [])],
      });
      const html = renderToStaticMarkup(<JobDetail job={item} ctx={ctx(data)} />);
      const fields = [...html.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]+)<\/dd>/g)].map((match) => [
        match[1],
        match[2],
      ]);
      const names = locale === 'en' ? en : zh;
      expect(fields).toContainEqual([names[0], 'research']);
      expect(fields).toContainEqual([names[1], 'gpu']);
      if (queued) {
        expect(fields.filter(([, value]) => value === 'gpu')).toHaveLength(1);
        expect(html).not.toContain(`<dt>${t('job.qos')}</dt>`);
      } else expect(fields).toContainEqual([names[2], 'normal']);
      expect(html).not.toContain('Slurm Account');
    },
  );

  it('says nothing of scheduler fields that are empty, never a dash for them', () => {
    setLocale(locale);
    const html = renderToStaticMarkup(
      <JobDetail job={job('empty', { account: '', partition: '', qos: '' })} ctx={ctx(dash({}))} />,
    );
    for (const key of ['job.account', 'job.partition', 'job.qos'] as const)
      expect(html).not.toContain(`<dt>${t(key)}</dt>`);
    expect(html).not.toContain('<dd>—</dd>');
  });
});

it.each(['en', 'zh-CN'] as const)(
  'says an all-down cluster in words of nodes, not of unknown totals, in %s',
  (locale) => {
    setLocale(locale);
    const data = clusterData(['down', 'drained'], 'unavailable');
    data.nodes[1].gpu_count = null;
    const context = ctx(data);
    const overview = renderToStaticMarkup(<OverviewPage ctx={context} />);
    const card = renderToStaticMarkup(<ClustersPage ctx={context} />).split('</section>')[0];
    const plan = renderToStaticMarkup(<PlanPage ctx={context} />);
    // Where to run counts nodes, so an unknown GPU count never becomes a figure.
    expect(plan).toContain(t('plan.down.both'));
    // The Overview lists no cluster to go to; the card says it is down.
    expect(overviewPlaces(overview)).toBe('');
    expect(card).toContain(t('clusters.row.down', { name: 'A' }));
    // Nowhere is the one known node's 8 GPUs passed off as the unavailable total.
    for (const html of [overview, card, plan])
      expect(html).not.toContain(t('overview.cells.off', { count: 8 }));
  },
);

it('names the missing login when current pending GPU counts are unknown and no jobs run', () => {
  const data = dash({
    sources: [source(), source({ id: 'a-bob', username: 'bob', stale: true })],
    jobs: [job('queued', { state: 'PENDING', gpu_count: null })],
  });
  const html = renderToStaticMarkup(<OverviewPage ctx={ctx(data)} />);
  // What is listed is counted, and the page says whose jobs are missing.
  expect(html).toContain(t('overview.queued', { count: 1 }));
  expect(partialNote(html)).toContain('bob');
});

it('lists each hand-added machine with its state and names secondary cloud logins', async () => {
  const { SourcesPage } = await import('./pages/Sources');
  const data = serverDemo();
  data.instances = [
    data.instances[0],
    ...data.instances.slice(1, 3).map((instance, index) => ({
      ...instance,
      platform: index ? ' runpod ' : 'RunPod',
      manual: true,
      monitoring: true,
      source_id: 'manual',
      state: 'unknown',
      ssh_status: index ? 'error' : 'unverified',
      last_probe_attempt: null,
      host: 'gpu-box',
    })),
  ];
  const context = { ...ctx(data), nodes: [], serverName: t('where.local') };
  const html = renderToStaticMarkup(<SourcesPage ctx={context} />);
  const rows = [...html.matchAll(/<button[^>]*data-detail-key="instance".*?<\/button>/g)];
  expect(rows).toHaveLength(2);
  for (const [index, [row]] of rows.entries()) {
    expect(row).toContain(data.instances[index + 1].name);
    expect(row).toContain(t('connections.byHand'));
    expect(row).toContain(t(index ? 'status.error' : 'health.notCollected'));
  }
  expect(html).toContain('RunPod secondary');
});

it('lists a machine that SSH cannot enter with the connections to put right', async () => {
  const { SourcesPage } = await import('./pages/Sources');
  const data = serverDemo();
  const item = data.attention!.find((entry) => entry.kind === 'instance_ssh_failed')!;
  const machine = data.instances.find((entry) => entry.id === item.subject.id)!;
  const html = (attention: Dashboard['attention']) => {
    const shown = { ...data, attention };
    const context = { ...ctx(shown), attention: attention!, nodes: [], serverName: '' };
    return renderToStaticMarkup(<SourcesPage ctx={context} />);
  };
  const told = html([item]);
  expect(told).toContain(shutText(machine.name, machine.ssh_error));
  expect(told).toContain(`aria-label="${t('connections.fixNamed', { name: machine.name })}"`);
  // The reader was told and hid it.
  expect(html([{ ...item, muted: { state: 'acknowledged', at: '', until: null } }])).not.toContain(
    t('connections.fixNamed', { name: machine.name }),
  );
});

describe.each(['en', 'zh-CN'] as const)('array summaries in %s', (locale) => {
  it.each(['slurm', 'pbs', 'lsf'])(
    'uses %s terms for shared drawer facts, including equal partition and QoS values',
    (driver) => {
      setLocale(locale);
      const jobs = [0, 1].map((index) =>
        job(String(index), { array_id: '1234', qos: 'long', partition: 'long' }),
      );
      const context = ctx(dash({ sources: [source({ driver })], jobs }));
      const html = renderToStaticMarkup(<ArrayDetail jobs={jobs} ctx={context} />);
      // The run's id and cluster head the pane; the shared facts left are in Details.
      expect(html).toContain(t('job.arrayShort', { id: '1234' }));
      const facts = html.match(/<dl class="kv">.*?<\/dl>/)![0];
      const labels = [...facts.matchAll(/<dt>(.*?)<\/dt>/g)].map((match) => match[1]);
      expect(labels).toEqual([
        t('job.user'),
        ...(driver === 'slurm' ? [t('job.qos'), t('job.partition')] : [t('job.queue')]),
        t(driver === 'lsf' ? 'job.project' : 'job.account'),
      ]);
      expect(html.match(/<dd>long<\/dd>/g)).toHaveLength(driver === 'slurm' ? 2 : 1);
    },
  );

  it.each(['RUNNING', 'PENDING', 'SUSPENDED'])(
    'summarizes %s tasks in one row and counts them in the run panel',
    (state) => {
      setLocale(locale);
      const jobs = [0, 1].map((index) =>
        job(String(index), {
          array_id: '1234',
          state,
          reason: state === 'PENDING' ? 'Resources' : null,
        }),
      );
      const context = ctx(dash({ jobs }));
      const [row, ...more] = rows(renderToStaticMarkup(<JobsPage ctx={context} />));
      expect(more).toHaveLength(0);
      expect(part(row, 'name')).toContain(`train-0\u00a0· ${t('jobs.run.tasks', { count: 2 })}`);
      // One summary: how many run or are paused; why a run that only waits does.
      expect(part(row, 'what')).toBe(
        state === 'PENDING'
          ? t('job.short.resources')
          : state === 'RUNNING'
            ? t('jobs.run.on', { count: 2 })
            : t('jobs.run.held', { count: 2 }),
      );
      // The panel says how many of the run's tasks each state has, in one sentence.
      const pane = renderToStaticMarkup(<ArrayDetail jobs={jobs} ctx={context} />);
      expect(
        pane.match(/<summary>.*?<\/summary>/g)!.map((item) => item.replace(/<[^>]+>/g, '')),
      ).toEqual([
        state === 'PENDING'
          ? // The head of the panel says why they wait.
            t('jobs.run.waiting', { count: 2 })
          : state === 'SUSPENDED'
            ? t('jobs.run.paused', { count: 2 })
            : t('jobs.run.running', { count: 2 }),
        t('job.commands'),
        t('drawer.details'),
      ]);
    },
  );

  it('groups after search, and counts a run once in the tabs', () => {
    setLocale(locale);
    const elements = Array.from({ length: 3 }, (_, index) =>
      job(String(index), {
        array_id: '1234',
        array_index: String(index),
        name: index < 2 ? 'selected' : 'excluded',
        state: index === 2 ? 'PENDING' : 'RUNNING',
        gpu_count: index === 0 ? null : 2,
      }),
    );
    const data = dash({ jobs: elements });
    const context = ctx(data);
    const kinds = (running: number, queued = 0) =>
      [t('jobs.run.on', { count: running }), queued ? t('jobs.run.queued', { count: queued }) : '']
        .filter(Boolean)
        .join(' · ');
    let html = renderToStaticMarkup(<JobsPage ctx={context} />);
    // "All" has no number of its own.
    expect(tabs(html).join()).not.toContain(t('jobs.tab.active'));
    // Partly running and partly waiting, the run is one row, and each tab counts what it lists.
    expect(states(html)).toEqual([`${t('status.RUNNING')}=1`, `${t('status.PENDING')}=1`]);
    expect(rows(html).map((row) => part(row, 'what'))).toEqual([kinds(2, 1)]);
    context.query = '1234'; // Matches array_id even though the element ids differ.
    html = renderToStaticMarkup(<JobsPage ctx={context} />);
    expect(rows(html)).toHaveLength(1);
    context.query = 'selected';
    html = renderToStaticMarkup(<JobsPage ctx={context} />);
    expect(rows(html).map((row) => part(row, 'what'))).toEqual([kinds(2)]);
    expect(html).not.toContain('excluded');
    expect(tabs(html)).toContain(`${t('status.RUNNING')}=1`);
    context.query = 'excluded';
    html = renderToStaticMarkup(<JobsPage ctx={context} />);
    expect(rows(html)).toHaveLength(1);
    expect(rows(html)[0]).toContain('data-detail-key="job"');
    expect(rows(html)[0]).toContain('data-detail-id="a:2"');
  });

  it('shows unknown fields honestly and keeps the partition in the array drawer', () => {
    setLocale(locale);
    const cases = [
      { id: '1234', qos: null, partitions: [null, null] },
      { id: '1235', qos: 'long', partitions: ['long', 'long'] },
      { id: '1236', qos: 'long', partitions: ['gpu', 'gpu'] },
      { id: '1237', qos: 'long', partitions: ['long', 'gpu'] },
      { id: '1238', qos: 'long', partitions: [null, null] },
    ];
    const data = dash({
      jobs: cases.flatMap(({ id, qos, partitions }) =>
        partitions.map((partition, index) =>
          job(`${id}_${index}`, {
            array_id: id,
            array_index: String(index),
            qos,
            partition,
          }),
        ),
      ),
    });
    const context = ctx(data);
    const listed = rows(renderToStaticMarkup(<JobsPage ctx={context} />));
    expect(listed).toHaveLength(cases.length);
    for (const { id } of cases)
      expect(listed.filter((row) => row.includes(`data-detail-id="a:${id}"`))).toHaveLength(1);
    // Queue and partition are not in the row; the run panel states them, mixed or unknown.
    const partition = (id: string) => {
      const jobs = data.jobs.filter((item) => item.array_id === id);
      const drawer = renderToStaticMarkup(<ArrayDetail jobs={jobs} ctx={context} />);
      const at = drawer.indexOf(`<dt>${t('job.partition')}</dt><dd>`);
      expect(at).toBeGreaterThan(-1);
      return drawer.slice(at).match(/<dd>(.*?)<\/dd>/)?.[1];
    };
    expect(partition('1234')).toBe(t('status.unknown'));
    expect(partition('1235')).toBe('long');
    expect(partition('1236')).toBe('gpu');
    expect(partition('1237')).toBe(t('jobs.array.mixed'));
    expect(partition('1238')).toBe(t('status.unknown'));
  });

  it('lists three running rows, an array as one, and marks it when a task is old', () => {
    setLocale(locale);
    const elements = Array.from({ length: 12 }, (_, index) =>
      job(`1234_${index}`, {
        array_id: '1234',
        array_index: String(index),
        elapsed: '2:00:00',
        source_id: index === 11 ? 'a-bob' : 'a-alice',
      }),
    );
    const data = dash({
      jobs: [...elements, ...Array.from({ length: 9 }, (_, index) => job(`ordinary-${index}`))],
      sources: [source(), source({ id: 'a-bob', username: 'bob', stale: true })],
    });
    const html = renderToStaticMarkup(<OverviewPage ctx={ctx(data)} />);
    const shown = rows(html).filter((row) => row.includes('data-detail-key'));
    expect(shown).toHaveLength(3);
    const run = shown.find((row) => row.includes('data-detail-key="array"'))!;
    expect(run).toContain(t('jobs.run.tasks', { count: 12 }));
    expect(run).toContain(t('jobs.runningAgo', { time: relativeTime(hourAgo) }));
    expect(run).not.toContain('job-progress');
  });
});

it.each(['en', 'zh-CN'] as const)(
  'shows failure facts, known limits and log paths without live meters in %s',
  (locale) => {
    setLocale(locale);
    const item = job('failed', {
      state: 'FAILED',
      end: null,
      exit_code: '0:9',
      exit_status: 0,
      exit_signal: 9,
      elapsed: '01:00:00',
      time_limit: '02:00:00',
      log_path: '/work/train.log',
      gpu_utilization: 80,
    });
    const data = dash({ failure_history_observed_at: hourAgo });
    const html = renderToStaticMarkup(<JobDetail job={item} ctx={ctx(data)} />);
    // What happened in words, and how long it ran.
    expect(html).toContain(t('cause.killed'));
    expect(html).toContain(t('job.ranFor', { time: jobElapsed('01:00:00') }));
    expect(html).toContain(`<dt>${t('failure.limit')}</dt><dd>${jobElapsed('02:00:00')}</dd>`);
    expect(html).toContain('/work/train.log');
    expect(html).toContain(t('job.command.copy', { what: t('job.command.accounting') }));
    // Codes, the commands and the times are folded away.
    expect(html.indexOf('>sacct<')).toBeGreaterThan(html.indexOf('<details class="job-commands">'));
    // The exit reads as words; the scheduler's raw code is the tooltip.
    expect(html).toContain(`<dd title="0:9">${t('failure.signal', { signal: 9 })}</dd>`);
    expect(html).not.toContain('>0:9<');
    expect(html).toContain(`<dt>${t('job.updated')}</dt>`);
    // A job that ended has no live meters, and nothing is made up for times not recorded.
    for (const key of ['job.submitted', 'job.started', 'job.waited', 'job.use.gpu'] as const)
      expect(html).not.toContain(`<dt>${t(key)}</dt>`);
    const reported = renderToStaticMarkup(
      <JobDetail
        job={{ ...item, state: 'OUT_OF_MEMORY', reason: 'TERM_MEMLIMIT: raw scheduler detail' }}
        ctx={ctx(data)}
      />,
    );
    // The cause leads in words; the raw detail is only the code in Details.
    expect(reported).toContain(t('cause.memory'));
    expect(reported.indexOf('TERM_MEMLIMIT')).toBeGreaterThan(reported.indexOf('<details'));
    expect(reported).not.toContain('SIGKILL');
  },
);

it.each(['en', 'zh-CN'] as const)(
  'offers another place only where one could help in %s',
  (locale) => {
    setLocale(locale);
    const context = ctx(dash({}));
    const offered = (extra: Partial<Job>) =>
      renderToStaticMarkup(<JobDetail job={job('place', extra)} ctx={context} />).includes(
        t('plan.findAnother'),
      );
    expect(offered({ state: 'PENDING', reason: 'Priority' })).toBe(true);
    // The scheduler ended these for memory, time, a node or preemption.
    for (const state of ['OUT_OF_MEMORY', 'TIMEOUT', 'NODE_FAIL', 'PREEMPTED'])
      expect(offered({ state })).toBe(true);
    // A program's own exit fails the same way anywhere; so does an unexplained failure.
    expect(offered({ state: 'FAILED', exit_code: '1:0', exit_status: 1, exit_signal: 0 })).toBe(
      false,
    );
    expect(offered({ state: 'FAILED' })).toBe(false);
    expect(offered({ state: 'RUNNING' })).toBe(false);
  },
);

it.each(['en', 'zh-CN'] as const)(
  'reads exit codes as words in a failed job’s details, raw code in the tooltip, in %s',
  (locale) => {
    setLocale(locale);
    const context = ctx(dash({}));
    // The fact as [tooltip, text].
    const cell = (extra: Partial<Job>) => {
      const failed = { ...job('exit', { state: 'FAILED' }), end: null, exit_code: null, ...extra };
      return renderToStaticMarkup(<JobDetail job={failed} ctx={context} />)
        .match(new RegExp(`<dt>${t('jobs.col.exitCode')}</dt><dd(?: title="([^"]*)")?>(.*?)</dd>`))
        ?.slice(1);
    };
    const exit = (status: number) => t('failure.exit', { status });
    const signal = (value: number) => t('failure.signal', { signal: value });
    expect(cell({ exit_code: '1:0', exit_status: 1, exit_signal: 0 })).toEqual(['1:0', exit(1)]);
    expect(cell({ exit_code: '0:9', exit_status: 0, exit_signal: 9 })).toEqual(['0:9', signal(9)]);
    expect(cell({ exit_code: '0:125', exit_status: 0, exit_signal: 125 })).toEqual([
      '0:125',
      signal(125),
    ]);
    // A code the driver did not split is shown as written, with nothing to explain in a tooltip.
    expect(cell({ exit_code: '-3' })).toEqual([undefined, '-3']);
    expect(cell({})).toBeUndefined();
    if (locale === 'en') expect([exit(1), signal(9)]).toEqual(['exit 1', 'signal 9']);
  },
);

/** Text as static markup writes it. */
const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');

it.each(['en', 'zh-CN'] as const)(
  'says why a job waits only while it waits, for every word for waiting, in %s',
  (locale) => {
    setLocale(locale);
    const context = ctx(dash({}));
    for (const state of ['PENDING', 'PD', 'Q', 'PEND', 'QUEUED', 'queued']) {
      const item = job('waiting', { state, reason: 'Priority' });
      const reason = jobReason(item, 'slurm')!;
      const html = renderToStaticMarkup(<JobDetail job={item} ctx={context} />);
      // No heading: why it waits leads, and what to do follows as plain text.
      expect(html).toContain(`>${escape(reason.label)}</p>`);
      expect(html).toContain(`<p class="job-advice">${escape(reason.next)}</p>`);
      expect(html).not.toContain('Pending reason');
      // The request stands in the quiet line at the top, beside the cluster.
      expect(html).toContain(gpuText(item));
      const historical = renderToStaticMarkup(
        <JobDetail job={{ ...item, end: hourAgo }} ctx={context} />,
      );
      expect(historical).not.toContain(escape(reason.label));
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'labels a queued row by its short reason and keeps the advice in the job panel in %s',
  (locale) => {
    setLocale(locale);
    // Known kinds use their label; an unknown code reads "Waiting" and stays in Details.
    const cases: [string | null, MessageKey][] = [
      ['Resources', 'job.short.resources'],
      ['QOSMaxGRESPerUser', 'job.short.gpuLimit'],
      ['QOSMaxGRESPerJob', 'job.short.requestLimit'],
      ['JobHeldUser', 'job.short.hold'],
      ['ReqNodeNotAvail, UnavailableNodes:g[1-2]', 'job.short.nodes'],
      ['SiteCustomHold (site detail)', 'job.short.waiting'],
      [null, 'job.short.waiting'],
    ];
    const jobs = cases.map(([reason], index) =>
      job(`queued-${index}`, { state: 'PENDING', node: null, reason }),
    );
    const context = ctx(dash({ jobs }));
    const lens = { groups: context.groups, owner: () => null };
    const html = renderToStaticMarkup(
      <>
        {jobs.map((item) => (
          <JobRow key={item.id} job={item} lens={lens} selected={false} onOpen={() => {}} />
        ))}
      </>,
    );
    expect(rows(html).map((row) => part(row, 'what'))).toEqual(
      cases.map(([, label]) => escape(t(label))),
    );
    // No raw code or detail in a row.
    expect(html).not.toContain('UnavailableNodes');
    expect(html).not.toContain('site detail');
    for (const item of jobs) {
      const pane = renderToStaticMarkup(<JobDetail job={item} ctx={context} />);
      const head = pane.slice(0, pane.indexOf('<details'));
      expect(head).not.toContain('UnavailableNodes');
      expect(head).not.toContain('SiteCustomHold');
      if (item.reason) expect(pane).toContain(`<code>${escape(item.reason)}</code>`);
    }
    // Schedulers' short queued states get the same label as PENDING.
    const short = job('pd', { state: 'PD', node: null, reason: 'Priority' });
    const pd = renderToStaticMarkup(
      <JobRow job={short} lens={lens} selected={false} onOpen={() => {}} />,
    );
    expect(rows(pd).map((row) => part(row, 'what'))).toEqual([escape(t('job.short.priority'))]);
  },
);

it.each(['en', 'zh-CN'] as const)(
  'shows uninterpreted exit codes once and omits missing codes in %s',
  (locale) => {
    setLocale(locale);
    for (const code of ['unknown-code', null]) {
      const html = renderToStaticMarkup(
        <JobDetail
          job={job('failure', { state: 'FAILED', exit_code: code })}
          ctx={ctx(dash({}))}
        />,
      );
      expect(html.split(`<dt>${t('jobs.col.exitCode')}</dt>`).length - 1).toBe(
        code == null ? 0 : 1,
      );
      if (code != null) expect(html.split(code).length - 1).toBe(1);
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'keeps failure next steps and omits missing elapsed time in %s',
  (locale) => {
    setLocale(locale);
    const context = ctx(dash({}));
    for (const state of [
      'OUT_OF_MEMORY',
      'TIMEOUT',
      'DEADLINE',
      'NODE_FAIL',
      'BOOT_FAIL',
      'PREEMPTED',
      'FAILED',
    ]) {
      const item = job('failure', { state, end: null, exit_code: '1:0', elapsed: '' });
      const html = renderToStaticMarkup(<JobDetail job={item} ctx={context} />);
      // The next step stands under the cause, without "What happened" / "Next step" headings.
      expect(html).toContain('<p class="figure pane-answer red">');
      // A scheduler's option in the advice is set as code.
      expect(html.match(/<p class="job-advice">(.*?)<\/p>/)![1].replace(/<\/?code>/g, '')).toBe(
        escape(diagnosis(item, 'slurm').advice),
      );
      expect(html).not.toContain('What happened');
      expect(html).not.toContain('Next step');
      expect(html).not.toContain(t('job.ranFor', { time: '—' }));
    }
    for (const state of ['COMPLETED', 'CANCELLED', 'UNKNOWN']) {
      const html = renderToStaticMarkup(
        <JobDetail job={job('ended', { state, end: hourAgo })} ctx={context} />,
      );
      expect(html).not.toContain('pane-answer red');
      expect(html).not.toContain('job-advice');
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'explains unknown outcomes in full sentences and only offers useful inspection in %s',
  (locale) => {
    setLocale(locale);
    for (const reason of ['outcomes_unavailable', 'outcome_not_reported'] as const) {
      const event: DeckEvent = {
        id: 1,
        type: 'job.finished',
        at: hourAgo,
        source_id: 'a-alice',
        data: {
          driver: 'slurm',
          outcome: 'unknown',
          outcome_reason: reason,
          observed_at: now,
          job: job('ended'),
        },
      };
      const html = renderToStaticMarkup(
        <JobDetail job={eventJob(event)!} event={event} ctx={ctx(dash({}))} />,
      );
      // That it does not say how it ended is said once; why, only where that is a reason.
      expect(html.includes(t('event.unknownUnavailable'))).toBe(reason === 'outcomes_unavailable');
      expect(words(html).includes('sacct -j')).toBe(reason !== 'outcomes_unavailable');
      expect(html).not.toContain('Next step');
      expect(html).toContain(t('event.lastSeenEnded', { time: relativeTime(hourAgo) }));
      expect(html).toContain(`<dt>${t('event.observedAt')}</dt>`);
      expect(html).toContain(`>${relativeTime(now)}</dd>`);
    }
  },
);
