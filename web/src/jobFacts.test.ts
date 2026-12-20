import { afterEach, expect, it } from 'vitest';
import { duration } from './format';
import {
  arrayStates,
  jobElapsed,
  jobReason,
  jobTime,
  jobWaiting,
  queueEstimate,
  reasonCode,
  reasonKind,
  relativeStart,
  startEstimateLabel,
} from './jobFacts';
import { setLocale, t } from './i18n';
import type { Job } from './types';

afterEach(() => setLocale('en'));

it.each([' (details)', ',details', ':details', ' details', ''])(
  'uses the same reason classification with suffix %s',
  (suffix) => {
    const reason = `AssocMaxJobsLimit${suffix}`;
    expect(reasonCode(reason)).toBe('AssocMaxJobsLimit');
    expect(reasonKind(reasonCode(reason), 'slurm')).toBe('personalLimit');
    expect(jobReason({ state: 'PENDING', reason }, 'slurm')?.kind).toBe(
      reasonKind(reasonCode(reason), 'slurm'),
    );
    expect(reasonKind(reasonCode(reason), 'pbs')).toBe('unknown');
    expect(reasonKind(reasonCode(null), 'slurm')).toBe('unknown');
  },
);

it.each(['en', 'zh-CN'] as const)('explains scheduler limits and next steps in %s', (locale) => {
  setLocale(locale);
  const result = jobReason({ state: 'PENDING', reason: 'QOSMaxGRESPerUser' }, 'slurm');
  expect(result?.summary).toBe(t('job.explain.personalLimit'));
  expect(result?.next).toBe(t('job.next.personalLimit'));
  const unknown = jobReason({ state: 'PENDING', reason: 'SiteSpecificCode' }, 'slurm');
  expect(unknown?.summary).toBe(t('job.explain.unknown'));
  expect(jobReason({ state: 'PENDING', reason: 'Priority' }, 'pbs')?.summary).toBe(
    t('job.explain.unknown'),
  );
});
it.each(['OUT_OF_MEMORY', 'TIMEOUT', 'NODE_FAIL', 'FAILED', 'PREEMPTED'])(
  'gives a next step for %s',
  (state) => {
    expect(jobReason({ state, reason: null }, '')?.next).toBeTruthy();
  },
);
it('rounds an expected start down and keeps a past estimate in the past', () => {
  const now = Date.parse('2026-01-05T12:00:00Z');
  expect(relativeStart('2026-01-05T15:20:00Z', now)).toBe(
    t('job.startEstimate.inHours', { count: 3 }),
  );
  expect(relativeStart('2026-01-05T12:00:30Z', now)).toBe(t('job.startEstimate.soon'));
  expect(relativeStart('2026-01-05T11:59:20Z', now)).toBe(t('job.startEstimate.justPassed'));
  expect(relativeStart('2026-01-05T08:40:00Z', now)).toBe(
    t('job.startEstimate.hoursAgo', { count: 3 }),
  );
  expect(relativeStart('2026-01-05T12:00:00', now)).toBeNull();
  expect(startEstimateLabel({ expected_start_at: null, queue_unknown: null }, now)).toBe(
    t('job.startEstimate.unknown'),
  );
  expect(startEstimateLabel({ queue_unknown: 'private_data' }, now)).toBe(
    t('job.startEstimate.notCollected'),
  );
  const hidden = '2026-01-05T15:20:00Z';
  expect(
    startEstimateLabel({ expected_start_at: hidden, queue_unknown: 'private_data' }, now),
  ).toBe(
    t('job.startEstimate', {
      time: jobTime(hidden),
      relative: t('job.startEstimate.inHours', { count: 3 }),
    }),
  );
});
it('does not interpret scheduler-local text in the browser timezone', () => {
  expect(jobTime('Jan 5 10:00')).toBe(t('job.schedulerTime', { time: 'Jan 5 10:00' }));
  expect(jobTime(null)).toBe('—');
});
it('bounds waits by observation time and preserves unknown timestamps', () => {
  const job = {
    state: 'PENDING',
    submitted_at: '2026-01-05T10:00:00+04:00',
    observed_at: '2026-01-05T08:30:00Z',
    started_at: null,
  } as Job;
  expect(jobWaiting(job)).toBe(duration(2.5 * 3600));
  expect(jobElapsed('1-06:12:04')).toBe(duration(30 * 3600 + 12 * 60 + 4));
  expect(jobElapsed('00:42:00')).toBe(duration(42 * 60));
  expect(jobElapsed('about an hour')).toBe('about an hour');
  expect(jobElapsed(null)).toBe('—');
  expect(jobWaiting({ ...job, state: 'RUNNING' })).toBe('—');
  expect(jobWaiting({ ...job, submitted_at: '2026-01-05T10:00:00' })).toBe('—');
  expect(jobWaiting({ ...job, observed_at: '2025-01-01T00:00:00Z' })).toBe('—');
});

it.each([
  'QOSMaxSubmitJobPerUserLimit',
  'QOSMaxCpuPerUserLimit',
  'AssocMaxJobsLimit',
  'AssocMaxSubmitJobLimit',
])('shares the personal-limit class for %s with the planner', (reason) => {
  for (const locale of ['en', 'zh-CN'] as const) {
    setLocale(locale);
    expect(jobReason({ state: 'PENDING', reason: `${reason} (details)` }, 'slurm')).toMatchObject({
      kind: 'personalLimit',
      summary: t('job.explain.personalLimit'),
    });
  }
});

it.each(['AssocMaxGRESPerUser', 'AssocMaxCpuPerUserLimit'])(
  'leaves undocumented reason %s unexplained',
  (reason) => {
    expect(jobReason({ state: 'PENDING', reason }, 'slurm')?.kind).toBe('unknown');
  },
);

it.each(['en', 'zh-CN'] as const)(
  'counts array elements under the job list state words in %s',
  (locale) => {
    setLocale(locale);
    const jobs = ['PENDING', 'RUNNING', 'PD', 'SUSPENDED', 'CONFIGURING', 'PENDING'].map(
      (state) => ({ state }) as Job,
    );
    // Running leads, then queued, then any other state by name: never "pending" or "other".
    expect(arrayStates(jobs)).toEqual([
      { label: t('status.RUNNING'), value: 2 },
      { label: t('status.PENDING'), value: 3 },
      { label: t('status.SUSPENDED'), value: 1 },
    ]);
    // A state with no element is left out, rather than shown as zero.
    expect(arrayStates([{ state: 'PENDING' } as Job])).toEqual([
      { label: t('status.PENDING'), value: 1 },
    ]);
    if (locale === 'en') expect(arrayStates(jobs)[1].label).toBe('Queued');
  },
);

it('words a queue estimate by how many jobs are ahead and tied', () => {
  const line = (ahead: number, ties: number, kind = 'priority') =>
    queueEstimate({ partition: 'gpu', ahead, ties }, kind);
  expect(line(0, 0)).toBe(t('job.queue.front', { partition: 'gpu' }));
  expect(line(0, 0, 'resources')).toBe(t('job.queue.resources', { partition: 'gpu' }));
  expect(line(1, 0)).toContain('About 1 job ahead');
  expect(line(3, 2)).toBe(t('job.queue.range', { partition: 'gpu', count: 3, max: 5 }));
  expect(line(0, 1)).toContain('Up to 1 job ahead');
  expect(line(0, 2)).toContain('Up to 2 jobs ahead');
});
