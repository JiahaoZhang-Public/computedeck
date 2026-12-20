import { describe, expect, it } from 'vitest';
import { groupsOf } from './groups';
import { jobScope, summarizeView, viewLink } from './jobViews';
import type { JobScope, JobView } from './jobViews';
import { serverDemo } from './test-server';
import { listedJobs } from './domain';

function view(scope: JobScope): JobView {
  return { name: 'First run & tuning', state: 'pending', sort: '-gpu', pinned: true, scope };
}

describe('experiment membership', () => {
  const data = serverDemo();
  const groups = groupsOf(data);
  const { jobs, stale } = listedJobs(data);
  const first = jobs[0];
  const other = { ...first, source_id: 'other-login', cluster_id: 'other-cluster' };

  it('matches prefixes only within the chosen login, even for identical job names', () => {
    const matches = jobScope(
      { kind: 'prefix', prefix: first.name.slice(0, 3), source: first.source_id },
      groups,
    );
    expect(matches.job(first)).toBe(true);
    expect(matches.job(other)).toBe(false);
    expect(matches.job({ ...first, name: 'unrelated' })).toBe(false);
  });
  it('keeps the source when reviewing individual scheduler IDs', () => {
    const members = jobScope({ kind: 'selection', members: [[first.source_id, first.id]] }, groups);
    expect(members.job(first)).toBe(true);
    expect(members.job(other)).toBe(false);
    expect(members.job({ ...first, id: 'other' })).toBe(false);
  });
  it('counts array elements once, and never counts a stale record as active', () => {
    const summary = summarizeView(view({ kind: 'filter', group: 'all', query: '' }), data, groups);
    expect(summary.running).toBe(data.summary.known_running);
    expect(summary.running).toBeLessThan(data.summary.jobs.running_ids.length);
    expect(summary.pending).toBe(data.summary.known_pending);
    expect(summary.lastKnown).toBe(jobs.filter((job) => stale.has(job.source_id)).length);
    expect(summary.lastKnown).toBeGreaterThan(0);
    expect(summary.incomplete).toBe(true);
    expect(summary.failed).toBe(data.recent_failures!.length);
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
  it('carries tab and sort in a local link without publishing membership', () => {
    const link = viewLink(view({ kind: 'selection', members: [[first.source_id, first.id]] }));
    expect(link).toBe('#/jobs?view=First+run+%26+tuning&state=pending&sort=-gpu');
    expect(link).not.toContain(first.source_id);
  });
});
