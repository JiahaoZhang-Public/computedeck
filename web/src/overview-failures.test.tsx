// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { groupArrays } from './domain';
import { commonCause, failureCoverage, failuresByName } from './failures';
import { groupsOf } from './groups';
import { attentionCause } from './health';
import { setLocale, t } from './i18n';
import { OverviewPage } from './pages/Overview';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { Dashboard } from './types';

beforeEach(() => setLocale('en'));

const overview = (data: Dashboard) =>
  renderToStaticMarkup(
    <OverviewPage
      ctx={
        {
          data,
          groups: groupsOf(data),
          demo: true,
          group: 'all',
          query: '',
          attention: [],
          webPlugins: [],
          tools: [],
          drivers: [],
          plugin: {},
        } as unknown as Ctx
      }
    />,
  );

/** The "Failed (24 h)" tile as a reader sees it, and whether its figure is in red. */
function tile(data: Dashboard) {
  const page = new DOMParser().parseFromString(overview(data), 'text/html');
  const found = [...page.querySelectorAll('.stat')].find(
    (stat) => stat.querySelector('.stat-label')?.textContent === t('jobs.failed24h'),
  )!;
  return {
    value: found.querySelector('.stat-value')!.textContent,
    hint: found.querySelector('.stat-hint')?.textContent,
    red: found.querySelector('.stat-value')!.classList.contains('red-text'),
    href: found.querySelector('a')!.getAttribute('href'),
  };
}

/** Every cluster login with its failure records read, or the first `uncovered` without. */
function covered(uncovered = 0) {
  const data = serverDemo();
  data.failure_history_sources = data.sources
    .filter((source) => source.kind === 'cluster' && source.enabled)
    .slice(uncovered)
    .map((source) => source.id);
  return data;
}

describe('failed jobs on the Overview', () => {
  it('counts them exactly, in red, and links to the list', () => {
    expect(tile(covered())).toEqual({
      value: '62',
      hint: undefined,
      red: true,
      href: '#/jobs?state=failed',
    });
  });

  it('gives a lower bound while some logins have no records', () => {
    expect(tile(covered(2))).toMatchObject({
      value: '≥ 62',
      hint: t('unmeasured.count', { count: 2 }),
      red: true,
    });
  });

  it('shows 0 only when every login was read', () => {
    const exact = covered();
    exact.recent_failures = [];
    expect(tile(exact)).toMatchObject({ value: '0', red: false });
    const partial = covered(1);
    partial.recent_failures = [];
    expect(tile(partial)).toMatchObject({ value: '—', red: false });
    const none = serverDemo();
    delete none.recent_failures;
    delete none.failure_history_sources;
    expect(tile(none)).toMatchObject({ value: '—', red: false });
    expect(failureCoverage(none).known).toBe(false);
  });

  it('gives each job name or array one row with its cause, at most three', () => {
    const data = covered();
    const [timeout] = data.recent_failures!;
    data.recent_failures!.push({ ...timeout, id: 'old', name: 'fourth', end: '2000-01-01' });
    data.recent_failures!.at(-1)!.ended_at = '2000-01-01T00:00:00Z';
    expect(failuresByName(data.recent_failures!)).toHaveLength(4);
    const html = overview(data);
    expect(html.match(/class="failed-jobs"/g)).toHaveLength(3);
    expect(html).toContain('<strong>train-sweep ×60</strong>');
    expect(html).toContain(
      t('failure.mostly', { count: 59, total: 60, cause: t('failure.program', { status: 1 }) }),
    );
    expect(html).not.toContain('fourth');
    expect(html).toContain(t('overview.allFailures'));
  });

  it('opens a job that failed the way the row says, not merely the latest', () => {
    const sweep = failuresByName(covered().recent_failures!).find((jobs) => jobs.length === 60)!;
    const { job } = commonCause(sweep, () => 'slurm');
    expect(sweep[0].state).toBe('NODE_FAIL');
    expect(job.state).toBe('FAILED');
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
  expect(requested(2, null)).toBe('≥ 2');
  expect(requested(null, null)).toBe('—');
});
