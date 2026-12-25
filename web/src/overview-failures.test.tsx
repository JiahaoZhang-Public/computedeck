// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { groupArrays } from './domain';
import { failureCoverage, failuresByName } from './failures';
import { groupsOf } from './groups';
import { attentionCause } from './health';
import { setLocale, t } from './i18n';
import { OverviewPage } from './pages/Overview';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { Dashboard } from './types';

beforeEach(() => setLocale('en'));

const ctx = (data: Dashboard, more: Partial<Ctx> = {}) =>
  ({
    data,
    groups: groupsOf(data),
    demo: false,
    group: 'all',
    query: '',
    attention: [],
    webPlugins: [],
    tools: [],
    drivers: [],
    plugin: {},
    ...more,
  }) as unknown as Ctx;
const overview = (data: Dashboard) => renderToStaticMarkup(<OverviewPage ctx={ctx(data)} />);
const page = (data: Dashboard) => new DOMParser().parseFromString(overview(data), 'text/html');

/** The heading over the failed runs, as a reader sees it. */
const heading = (data: Dashboard) =>
  page(data).querySelector('.home-jobs ul[aria-label]')?.previousElementSibling?.textContent;
const rows = (data: Dashboard) => [
  ...page(data).querySelectorAll('.home-jobs ul[aria-label] .item-open'),
];

/** Every cluster login with its failure records read, or the first `uncovered` without. */
function covered(uncovered = 0) {
  const data = serverDemo();
  data.failure_history_sources = data.sources
    .filter((source) => source.kind === 'cluster' && source.enabled)
    .slice(uncovered)
    .map((source) => source.id);
  return data;
}

/** Nothing runs or waits, so the card says what it knows about failures. */
function still(data: Dashboard) {
  data.jobs = [];
  data.recent_failures = data.recent_failures && [];
  Object.assign(data.summary, { running: 0, known_running: 0, pending: 0, known_pending: 0 });
  data.summary.jobs.missing_source_ids = [];
  return page(data).querySelector('.home-jobs')!.textContent;
}

describe('failed jobs on the Overview', () => {
  it('counts runs, not tasks', () => {
    expect(covered().recent_failures).toHaveLength(62);
    expect(heading(covered())).toBe(t('overview.failed', { count: 3 }));
  });

  it('counts what is recorded and names the logins that keep no records', () => {
    expect(heading(covered(2))).toContain(t('overview.failed', { count: 3 }));
    expect(heading(covered(2))).toContain('Cluster A · bob');
  });

  it('says nothing failed only when every login was read', () => {
    expect(still(covered())).toContain(t('overview.jobs.none'));
    expect(still(covered(1))).toContain(t('overview.jobs.idle'));
    const none = serverDemo();
    delete none.recent_failures;
    delete none.failure_history_sources;
    expect(still(none)).toContain(t('overview.jobs.idle'));
    expect(failureCoverage(none).known).toBe(false);
  });

  it('gives each job name or array one row with its cause, at most three', () => {
    const data = covered();
    const [timeout] = data.recent_failures!;
    data.recent_failures!.push({ ...timeout, id: 'old', name: 'fourth', end: '2000-01-01' });
    data.recent_failures!.at(-1)!.ended_at = '2000-01-01T00:00:00Z';
    expect(failuresByName(data.recent_failures!)).toHaveLength(4);
    const list = rows(data);
    // The last row leads to the rest.
    expect(list).toHaveLength(4);
    const sweep = list.find((row) => row.textContent!.includes('train-sweep'))!;
    expect(sweep.textContent).toContain(t('jobs.run.tasks', { count: 60 }));
    expect(sweep.textContent).toContain(
      `${t('cause.count.error', { count: 59 })} · ${t('cause.count.node', { count: 1 })}`,
    );
    expect(overview(data)).not.toContain('fourth');
    const all = [...page(data).querySelectorAll('.home-jobs a')].find((link) =>
      link.textContent!.startsWith(t('overview.moreFailed', { count: 1 })),
    )!;
    expect(all.getAttribute('href')).toBe('#/jobs?state=failed');
  });

  it('opens a failed run whole, and a single job by itself', async () => {
    const data = covered();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const openJob = vi.fn();
    const openArray = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => root.render(<OverviewPage ctx={ctx(data, { openJob, openArray })} />));
    const click = (name: string) =>
      act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>('.home-jobs .item-open')]
          .find((item) => item.textContent!.includes(name))!
          .click(),
      );
    await click('train-sweep');
    const task = data.recent_failures!.find((item) => item.name === 'train-sweep')!;
    expect(openArray).toHaveBeenCalledWith({ id: `${task.cluster_id}:${task.array_id}` });
    expect(openJob).not.toHaveBeenCalled();
    await click('vision / baseline');
    expect(openJob).toHaveBeenCalledWith(
      data.recent_failures!.find((item) => item.name === 'vision / baseline'),
    );
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});

it('says why each listed fault is listed', () => {
  const data = serverDemo();
  const cause = (kind: string) =>
    attentionCause(
      data.attention!.find((item) => item.kind === kind)!,
      data,
    );
  expect(cause('instance_low_use')).toBe(
    t('attention.cause.lowUse', { threshold: 10, minutes: 60 }),
  );
  expect(cause('cluster_unavailable')).toBe(t('attention.cause.nodes', { count: 2, total: 2 }));
  expect(cause('source_failed')).toBeTruthy();
});

it('keeps what a queued array requests apart from what it holds', () => {
  const [job] = serverDemo().jobs;
  const element = (id: string, gpus: number | null) => ({
    ...job,
    id,
    array_id: '7',
    state: 'PENDING',
    gpu_count: gpus,
  });
  const requested = (...gpus: (number | null)[]) => {
    const [array] = groupArrays(gpus.map((count, index) => element(String(index), count)));
    return 'jobs' in array && array.requestedGpus;
  };
  expect(requested(2, 2)).toBe(4);
  // What is known of it, as a plain number: that some is missing is said on the page, in words.
  expect(requested(2, null)).toBe(2);
  expect(requested(null, null)).toBe(t('status.unknown'));
});
