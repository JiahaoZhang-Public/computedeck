// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { endBy, endsByText, jobReason, limitHolders, paused, usedOf } from './jobFacts';
import { ArrayDetail, JobDetail } from './pages/Details';
import { JobsPage } from './pages/Jobs';
import { OverviewPage } from './pages/Overview';
import { JobViewEditor } from './pages/JobViewEditor';
import { PinnedViews } from './pages/PinnedViews';
import { listedJobs } from './domain';
import { jobMatcher } from './jobViews';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { JobView } from './jobViews';
import type { Job } from './types';

// Views are read from the browser's storage, which a render to markup has none of.
const saved = vi.hoisted(() => ({ views: [] as unknown[] }));
vi.mock('./jobViews', async (original) => ({
  ...(await original<typeof import('./jobViews')>()),
  useJobViews: () => ({ views: saved.views, save: () => true }),
}));

const data = serverDemo();
const running = data.jobs.find((job) => job.state === 'RUNNING' && !job.array_id)!;
const ctx = {
  data,
  groups: groupsOf(data),
  group: 'all',
  query: '',
  demo: true,
  attention: [],
  webPlugins: [],
  tools: [],
  drivers: [],
  plugin: {},
  openJob: () => {},
  setGroup: () => {},
} as unknown as Ctx;
/** The words of the markup, without its tags. */
const words = (html: string) => html.replace(/<[^>]+>/g, '');

afterEach(() => {
  setLocale('en');
  vi.useRealTimers();
});

describe('when a running job must end', () => {
  const now = new Date(2026, 11, 23, 8, 0).getTime();
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 20).getTime();

  it('says the clock today, the day within a week, the date after, never what is left', () => {
    expect(endsByText(at(23, 20), now)).toBe('ends by 20:20');
    expect(endsByText(at(24, 8), now)).toBe('ends by Thu 08:20');
    expect(endsByText(at(30, 8), now)).toBe('ends by Dec 30');
    expect(endsByText(at(23, 7), now)).toBe(t('jobs.atLimit'));
    setLocale('zh-CN');
    // A digit and the Chinese word after it stay on one line.
    expect(endsByText(at(23, 20), now)).toBe('最晚 20:20\u00a0结束');
  });

  it('counts the rest of the limit from when the job was last seen', () => {
    const seen = new Date(now).toISOString();
    const job = { elapsed: '02:00:00', time_limit: '06:00:00', observed_at: seen };
    expect(endBy(job)).toBe(now + 4 * 3600_000);
    expect(endBy({ ...job, time_limit: 'UNLIMITED' })).toBeNull();
  });

  it('says elapsed and limit in one unit while the limit is under two days', () => {
    expect(usedOf({ used: 12 * 3600 + 42 * 60, limit: 86400 })).toBe('12 h 42 min of 24 h');
    expect(usedOf({ used: 30 * 3600, limit: 7 * 86400 })).toBe('1 d 6 h of 7 d');
  });
});

describe('what a queued job waits behind', () => {
  const held = data.jobs.find((job) => job.state === 'PENDING' && /Assoc|QOS/.test(job.reason!))!;

  it('names the running jobs that count against the same limit', () => {
    const holders = limitHolders(held, data.jobs);
    expect(holders.length).toBeGreaterThan(0);
    for (const job of holders) {
      expect(job.source_id).toBe(held.source_id);
      expect(job.state).toBe('RUNNING');
    }
    // A queue's limit is not filled by what runs in another queue.
    const elsewhere = holders.map((job) => ({ ...job, qos: 'other', account: 'other' }));
    expect(limitHolders(held, elsewhere)).toEqual([]);
  });

  it('lists them in the panel, and promises no start even when one is sent', () => {
    const later = new Date(Date.now() + 3600_000).toISOString();
    const html = renderToStaticMarkup(
      <JobDetail job={{ ...held, expected_start_at: later }} ctx={ctx} />,
    );
    expect(html).toContain(t('job.holders'));
    expect(words(html)).toContain(limitHolders(held, data.jobs)[0].name);
    expect(html).not.toContain(words(t('job.expects', { relative: '' })));
    // Running it elsewhere does not take it out of the queue.
    expect(html).toContain(t('job.second'));
  });
});

describe('a job the scheduler paused', () => {
  const some = data.jobs.find((job) => job.state === 'SUSPENDED')!;

  it('has a tab and a section of its own, outside what runs and waits', () => {
    expect(paused(some)).toBe(true);
    expect(paused(running)).toBe(false);
    const listing = (jobs: Job[]) =>
      renderToStaticMarkup(<JobsPage ctx={{ ...ctx, data: { ...data, jobs } }} />);
    // The example's paused task stands in its run, with what runs, which says it has one.
    const inRun = listing(data.jobs);
    expect(words(inRun)).toContain(t('jobs.run.held', { count: 1 }));
    expect(inRun).not.toContain(t('jobs.tab.paused'));
    // A paused job of its own.
    const alone = data.jobs.map((job) =>
      job === some ? { ...job, array_id: null, array_index: null } : job,
    );
    const html = listing(alone);
    expect(html).toContain(`<h2>${t('jobs.tab.paused')}<`);
    const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]+)/g)].map((match) => match[1]);
    expect(tabs).toEqual(
      (
        [
          'jobs.tab.active',
          'status.RUNNING',
          'status.PENDING',
          'jobs.tab.paused',
          'jobs.tab.failed',
        ] as const
      ).map((key) => t(key)),
    );
    expect(listing(data.jobs.filter((job) => !paused(job)))).not.toContain(t('jobs.tab.paused'));
  });
});

describe('a run with tasks of several kinds', () => {
  const kinds = () =>
    [
      t('jobs.run.on', { count: 4 }),
      t('jobs.run.queued', { count: 25 }),
      t('jobs.run.held', { count: 1 }),
    ].join(' · ');

  it('is one row that says each, counted once in the tab it stands under', () => {
    const html = renderToStaticMarkup(<JobsPage ctx={ctx} />);
    expect(words(html).split(kinds())).toHaveLength(2);
    const running = html
      .split('<section')
      .find((part) => part.includes(`<h2>${t('status.RUNNING')}<`))!;
    const count = running.match(/<li class="item/g)!.length;
    expect(html).toContain(`>${t('status.RUNNING')}<span>${count}</span>`);
  });

  it('stands beside the count of what waits, one figure on both pages and in the tab', () => {
    const note = t('jobs.queuedIn', { count: 25 });
    const jobs = words(renderToStaticMarkup(<JobsPage ctx={ctx} />));
    expect(jobs).toContain(`${t('status.PENDING')}${t('jobs.count', { count: 3 })}`);
    expect(jobs).toContain(note);
    expect(jobs).toContain(`${t('status.PENDING')}3`);
    const overview = words(renderToStaticMarkup(<OverviewPage ctx={ctx} />)).replaceAll(
      '\u00a0',
      ' ',
    );
    expect(overview).toContain(`${t('overview.queued', { count: 3 })} ›${note}`);
  });

  it('is one running job on the Overview, with none queued beside it', () => {
    const only = { ...data, jobs: data.jobs.filter((job) => job.array_id), recent_failures: [] };
    const overview = words(renderToStaticMarkup(<OverviewPage ctx={{ ...ctx, data: only }} />));
    expect(overview.split(kinds())).toHaveLength(2);
    expect(overview).toContain(t('overview.running', { count: 1 }));
    expect(overview).not.toContain(t('overview.queued', { count: 1 }));
  });
});

it('finds a job by its account, its GPU type and the words of why it waits', () => {
  const held = data.jobs.find((job) => job.reason === 'AssocMaxJobsLimit')!;
  const job = { ...held, account: 'astro-lab', gpu_type: 'Q9000' };
  const found = (query: string) => jobMatcher(query, ctx.groups, data.jobs)(job);
  for (const query of ['astro-lab', 'q9000', jobReason(job, 'slurm')!.label])
    expect(found(query), query).toBe(true);
  expect(found('nothing like it')).toBe(false);
  // The search box asks the same of every row.
  const query = jobReason(held, 'slurm')!.label;
  const html = words(renderToStaticMarkup(<JobsPage ctx={{ ...ctx, query }} />));
  expect(html).toContain(held.name);
  expect(html).not.toContain(running.name);
});

it.each(['en', 'zh-CN'] as const)('finds a failed job by the words of its row in %s', (locale) => {
  setLocale(locale);
  const failures = data.recent_failures!;
  const names = (query: string) => [
    ...new Set(failures.filter(jobMatcher(query, ctx.groups, failures)).map((job) => job.name)),
  ];
  // Every ending is a failure; the cause tells them apart.
  expect(names('failed')).toEqual([...new Set(failures.map((job) => job.name))]);
  expect(names(t('cause.error'))).toEqual(['train-sweep']);
  expect(names(t('cause.memory'))).toEqual(['llm-sft / long context']);
});

it('says the account on a row only where the search found the job by it', () => {
  const job = data.jobs.find((item) => item.account && !item.name.includes(item.account))!;
  const page = (query: string) => words(renderToStaticMarkup(<JobsPage ctx={{ ...ctx, query }} />));
  expect(page(job.account!)).toContain(job.account);
  expect(page(job.name)).not.toContain(job.account);
});

describe('a run that lost a node', () => {
  const failed = data.recent_failures!.filter((job) => job.name === 'train-sweep');
  const lost = failed.find((job) => job.state === 'NODE_FAIL')!;
  const node = lost.node!;

  it.each(['en', 'zh-CN'] as const)('gives the option that leaves the node out in %s', (locale) => {
    setLocale(locale);
    const html = renderToStaticMarkup(<ArrayDetail jobs={failed as Job[]} ctx={ctx} />);
    // The command runs again only the task the node was lost under, without that node, and asks
    // for what the task had.
    const gres = `--gres=gpu:${lost.gpu_type}:${lost.gpu_count}`;
    const size = `${gres} -c ${lost.cpu_count} -t ${lost.time_limit}`;
    const same = `sbatch -p gpu -q normal -A ${lost.account} ${size}`;
    expect(words(html)).toContain(`${same} --array=0 --exclude=${node} YOUR-SCRIPT.sh`);
    expect(words(html)).toContain(t('job.advice.nodeExclude'));
    const one = renderToStaticMarkup(
      <JobDetail job={failed.find((job) => job.state === 'NODE_FAIL')!} ctx={ctx} />,
    );
    expect(words(one)).toContain(t('job.failedNode', { node }));
    expect(words(one)).toContain(`${same} --array=0 --exclude=${node} YOUR-SCRIPT.sh`);
  });
});

it('gives commands for only the tasks of an array that a filter left', () => {
  const tasks = data.jobs.filter((job) => job.array_id === '48300');
  const some = tasks.filter((job) => job.node === 'a-gpu-04');
  const html = words(renderToStaticMarkup(<ArrayDetail jobs={some} of={30} ctx={ctx} />));
  expect(tasks).toHaveLength(30);
  expect(html).toContain(t('jobs.run.some', { count: 2, total: 30 }));
  expect(html).toContain('scancel 48300_1 48300_2');
  expect(html).not.toMatch(/48300(?!_)\b.{0,3}(?:ssh|sbatch)|scancel 48300(?!_)/);
});

it('gives "Mine" its pressed state to assistive technology', () => {
  const html = renderToStaticMarkup(<JobsPage ctx={ctx} />);
  expect(html).toMatch(new RegExp(`aria-pressed="false"[^>]*>${t('jobs.mine')}<`));
});

describe('a saved view', () => {
  const view: JobView = {
    name: 'Picked',
    pinned: true,
    state: 'all',
    sort: '',
    scope: { kind: 'selection', members: [['cluster-gone', 'example:cluster-gone:4242']] },
  };

  it('names a member that is gone without the ids it is stored under', () => {
    const html = renderToStaticMarkup(
      <JobViewEditor
        ctx={ctx}
        state="all"
        view={view}
        views={[view]}
        close={() => {}}
        save={() => true}
      />,
    );
    expect(words(html)).toContain(`${t('views.removedSource')} · 4242 · ${t('views.unseen')}`);
    expect(words(html)).not.toContain('example:cluster-gone');
  });

  it('says nothing of a state it has no job in, rather than an unknown count', () => {
    saved.views = [view];
    const html = renderToStaticMarkup(<PinnedViews ctx={ctx} listing={listedJobs(data)} />);
    saved.views = [];
    expect(words(html)).toContain('Picked');
    expect(words(html)).not.toContain(t('status.unknown'));
    expect(words(html)).not.toContain(t('overview.failedJobs', { count: 0 }));
  });
});
