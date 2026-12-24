import { describe, expect, it } from 'vitest';
import { groupsOf } from './groups';
import { jobMatcher, jobScope, summarizeView, viewLink } from './jobViews';
import type { JobScope, JobView } from './jobViews';
import { serverDemo } from './test-server';
import { groupArrays, listedJobs } from './domain';
import { failuresByName } from './failures';
import { isMine, readerName } from './jobFacts';

function view(scope: JobScope): JobView {
  return { name: 'First run & tuning', state: 'pending', sort: '-gpu', pinned: true, scope };
}

describe('experiment membership', () => {
  const data = serverDemo();
  const groups = groupsOf(data);
  const { jobs } = listedJobs(data);
  const first = jobs[0];
  const other = { ...first, source_id: 'other-login', cluster_id: 'other-cluster' };

  it('matches prefixes only within the chosen login, even for identical job names', () => {
    const matches = jobScope(
      { kind: 'prefix', prefix: first.name.slice(0, 3), source: first.source_id },
      groups,
      data.sources,
      jobs,
    );
    expect(matches.job(first)).toBe(true);
    expect(matches.job(other)).toBe(false);
    expect(matches.job({ ...first, name: 'unrelated' })).toBe(false);
  });
  it('keeps the source when reviewing individual scheduler IDs', () => {
    const members = jobScope(
      { kind: 'selection', members: [[first.source_id, first.id]] },
      groups,
      data.sources,
      jobs,
    );
    expect(members.job(first)).toBe(true);
    expect(members.job(other)).toBe(false);
    expect(members.job({ ...first, id: 'other' })).toBe(false);
  });
  it('takes a whole task id for that task alone, and part of one for all it begins', () => {
    const task = jobs.find((job) => job.id.endsWith(':48300_1'))!;
    const found = (query: string) => jobs.filter(jobMatcher(query, groups, jobs));
    for (const query of ['48300_1', '#48300_1', `48300_1 ${task.name.split(' ')[0]}`])
      expect(found(query), query).toEqual([task]);
    expect(found('48300_').length).toBe(jobs.filter((job) => job.array_id === '48300').length);
    // A view saved with the id keeps to the task too.
    const view = jobScope(
      { kind: 'filter', group: 'all', query: '48300_1' },
      groups,
      data.sources,
      jobs,
    );
    expect(jobs.filter(view.job)).toEqual([task]);
  });
  it('counts what was submitted, a run once, as the Jobs page does', () => {
    const summary = summarizeView(view({ kind: 'filter', group: 'all', query: '' }), data, groups);
    const { stale } = listedJobs(data);
    const { running_ids: running, pending_ids: pending } = data.summary.jobs;
    const rows = groupArrays(jobs.filter((job) => !stale.has(job.source_id)));
    const some = (row: (typeof rows)[number], ids: string[]) =>
      ('jobs' in row ? row.jobs : [row]).some((job) => ids.includes(job.id));
    expect(summary.running).toBe(rows.filter((row) => some(row, running)).length);
    // A run with tasks of both kinds counts once, with what runs, as in the Jobs page's tabs.
    expect(rows.some((row) => some(row, running) && some(row, pending))).toBe(true);
    expect(summary.pending).toBe(
      rows.filter((row) => some(row, pending) && !some(row, running)).length,
    );
    expect(summary.pending).toBeLessThan(data.summary.known_pending);
    expect(summary.incomplete).toBe(true);
    expect(summary.failed).toBe(failuresByName(data.recent_failures!).length);
    expect(summary.failed).toBeLessThan(data.recent_failures!.length);
  });
  it('keeps a member that disappeared distinct from a known failure', () => {
    const lost = view({
      kind: 'selection',
      members: [
        [first.source_id, 'not-in-the-queue'],
        [first.source_id, first.id],
      ],
    });
    const summary = summarizeView(lost, data, groups);
    expect(summary.unseen).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.running).toBe(1);
  });
  it('shows partial totals if a selected login has been removed', () => {
    const scope = view({
      kind: 'selection',
      members: [
        [first.source_id, first.id],
        ['removed-login', 'missing-job'],
      ],
    });
    const summary = summarizeView(scope, data, groups);
    expect(summary.running).toBe(1);
    expect(summary.unseen).toBe(1);
    expect(summary.incomplete).toBe(true);
    expect(summary.failuresPartial).toBe(true);
  });
  it('keeps a view saved with "Mine" to the reader’s own jobs and logins', () => {
    const reader = readerName(data.sources)!;
    const everyone = view({ kind: 'filter', group: 'all', query: '' });
    const own = view({ kind: 'filter', group: 'all', query: '', mine: true });
    const scope = jobScope(own.scope, groups, data.sources, jobs);
    const kept = jobs.filter(scope.job);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(jobs.length);
    expect(kept.every((job) => isMine(job, reader, data.sources))).toBe(true);
    // Somebody else's login is not one the view has to hear from.
    const others = data.sources.filter(
      (source) => source.kind === 'cluster' && source.username && source.username !== reader,
    );
    expect(others.some((source) => !scope.source(source))).toBe(true);
    expect(summarizeView(own, data, groups).failed).toBeLessThanOrEqual(
      summarizeView(everyone, data, groups).failed,
    );
  });
  it('carries tab and sort in a local link without publishing membership', () => {
    const link = viewLink(view({ kind: 'selection', members: [[first.source_id, first.id]] }));
    expect(link).toBe('#/jobs?view=First+run+%26+tuning&state=pending&sort=-gpu');
    expect(link).not.toContain(first.source_id);
  });
});

it('takes a searched number from where a number starts, and only what the reader sees', () => {
  const data = serverDemo();
  const groups = groupsOf(data);
  const { jobs } = listedJobs(data);
  const stage = jobs.find((job) => job.name.endsWith('stage 2'))!;
  // The id that the app holds names the cluster as well, and its digits are not on the row.
  const found = (query: string) => jobMatcher(query, groups, jobs)(stage);
  expect(found('stage 2')).toBe(true);
  expect(found('stage 1')).toBe(false);
});
