import { afterEach, describe, expect, it } from 'vitest';
import { duration } from './format';
import { setLocale, t } from './i18n';
import {
  causeCounts,
  causeKind,
  causeText,
  exitCode,
  failedOnResources,
  failureEnd,
  failureExplanation,
  inspectionCommand,
  schedulerId,
} from './failures';
import { eventJob } from './eventJob';
import type { DeckEvent, Job } from './types';

const job = (extra: Partial<Job> = {}) =>
  ({
    id: 'cluster-a:1001',
    cluster_id: 'cluster-a',
    state: 'FAILED',
    reason: null,
    ...extra,
  }) as Job;
afterEach(() => setLocale('en'));

describe.each(['en', 'zh-CN'] as const)('failure facts in %s', (locale) => {
  it.each([
    ['OUT_OF_MEMORY', 'memory'],
    ['TIMEOUT', 'timeout'],
    ['DEADLINE', 'timeout'],
    ['NODE_FAIL', 'node'],
    ['BOOT_FAIL', 'node'],
    ['PREEMPTED', 'preempted'],
  ] as const)('takes the reported %s cause over a signal', (state, kind) => {
    setLocale(locale);
    for (const driver of ['slurm', 'pbs', 'lsf', 'kubernetes']) {
      const failed = job({ state, exit_signal: 9, exit_code: '0:9' });
      expect(causeKind(failed, driver)).toBe(kind);
      // Words only: the codes belong to the details.
      expect(causeText(failed, driver)).not.toMatch(/SIGKILL|0:9|_/);
      expect(failureExplanation(failed, driver)).toEqual({ summary: causeText(failed, driver) });
    }
  });
  it('names a time limit where the scheduler reported one', () => {
    setLocale(locale);
    expect(causeText(job({ state: 'TIMEOUT', time_limit: '02:00:00' }), 'slurm')).toBe(
      t('cause.timeoutLimit', { limit: duration(7200) }),
    );
    expect(causeText(job({ state: 'TIMEOUT' }), 'slurm')).toBe(t('cause.timeout'));
  });
  it('guesses no cause the driver did not report', () => {
    setLocale(locale);
    for (const status of [1, 125])
      expect(causeKind(job({ reason: 'Error', exit_status: status }), 'kubernetes')).toBe('error');
    expect(causeKind(job({ exit_signal: 9 }), 'slurm')).toBe('killed');
    expect(causeKind(job({ exit_status: 127 }), 'lsf')).toBe('command');
    expect(causeKind(job({ exit_code: '-3' }), 'pbs')).toBe('scheduler');
    // A reason of its own that says nothing keeps the hints quiet.
    expect(causeKind(job({ reason: 'Error', exit_signal: 9 }), 'kubernetes')).toBe('unknown');
    for (const code of ['137', '0:9', '265', '-3', '256', 'unknown', null, undefined]) {
      const failed = job({ exit_code: code });
      expect(causeKind(failed, 'kubernetes')).toBe('unknown');
      expect(failureExplanation(failed, 'kubernetes')).toEqual({ summary: null });
    }
    expect(causeKind(job({ exit_status: 137, exit_code: '137' }), 'lsf')).toBe('unknown');
    expect(causeKind(job({ state: 'CANCELLED' }), 'slurm')).toBe('cancelled');
    expect(failureExplanation(job({ state: 'CANCELLED' }), 'slurm')).toBeNull();
    expect(causeKind(job({ state: 'COMPLETED' }), 'slurm')).toBeNull();
    expect(failureExplanation(job({ state: 'COMPLETED' }), 'slurm')).toBeNull();
  });
  it('reads a split exit code as words and leaves any other code as written', () => {
    setLocale(locale);
    // Slurm's "exit:signal" as the driver split it; the raw code stays available as a tooltip.
    expect(exitCode(job({ exit_code: '1:0', exit_status: 1, exit_signal: 0 }))).toEqual({
      text: t('failure.exit', { status: 1 }),
      title: '1:0',
    });
    expect(exitCode(job({ exit_code: '0:9', exit_status: 0, exit_signal: 9 }))).toEqual({
      text: t('failure.signal', { signal: 9 }),
      title: '0:9',
    });
    // No signal guess from a raw code: 137 stays an exit status unless the driver says otherwise.
    expect(exitCode(job({ exit_code: '137', exit_status: 137 })).text).toBe(
      t('failure.exit', { status: 137 }),
    );
    expect(exitCode(job({ exit_code: '-3' }))).toEqual({ text: '-3', title: undefined });
    expect(exitCode(job())).toEqual({ text: null, title: undefined });
    // A job the scheduler ended keeps the scheduler's code: its state already names the cause.
    const killed = { exit_code: '0:125', exit_status: 0, exit_signal: 125 };
    expect(exitCode(job({ state: 'OUT_OF_MEMORY', ...killed }))).toEqual({
      text: '0:125',
      title: undefined,
    });
    // Its zeros would read as success, so a failure shows none; a finished job keeps them.
    for (const state of ['TIMEOUT', 'FAILED'])
      expect(exitCode(job({ state, exit_code: '0:0', exit_status: 0, exit_signal: 0 })).text).toBe(
        null,
      );
    expect(exitCode(job({ state: 'COMPLETED', exit_code: '0:0', exit_status: 0 })).text).toBe(
      t('failure.exit', { status: 0 }),
    );
  });
  it('does not treat a naive scheduler time as the browser local time', () => {
    setLocale(locale);
    expect(failureEnd(job({ end: '2026-01-05T10:00:00' }))).toBe(
      t('job.schedulerTime', { time: '2026-01-05T10:00:00' }),
    );
    expect(
      failureEnd(job({ end: '2026-01-05T10:00:00', ended_at: new Date().toISOString() })),
    ).not.toContain('2026-01-05');
  });
});

it('counts the causes of a run, the commonest first', () => {
  const tasks = [
    job({ id: 'a:1', state: 'NODE_FAIL' }),
    job({ id: 'a:2', exit_status: 1 }),
    job({ id: 'a:3', exit_status: 1 }),
  ];
  expect(causeCounts(tasks, () => 'slurm')).toEqual([
    { kind: 'error', jobs: [tasks[1], tasks[2]] },
    { kind: 'node', jobs: [tasks[0]] },
  ]);
});

describe('ids', () => {
  it("reads the scheduler's id from the row id", () => {
    expect(schedulerId(job())).toBe('1001');
    expect(schedulerId(job({ id: 'cluster-a:research/train-abc' }))).toBe('research/train-abc');
    expect(schedulerId(job({ id: 'wrong:1' }))).toBeNull();
  });
});

it('expects another place to help only when the scheduler ended the job', () => {
  for (const state of [
    'OUT_OF_MEMORY',
    'TIMEOUT',
    'DEADLINE',
    'NODE_FAIL',
    'BOOT_FAIL',
    'PREEMPTED',
  ])
    expect(failedOnResources(job({ state }))).toBe(true);
  expect(failedOnResources(job({ state: 'timeout' }))).toBe(true);
  // A program that exits on its own, or was cancelled, would end the same way anywhere.
  for (const state of ['FAILED', 'CANCELLED', 'COMPLETED', 'toString'])
    expect(failedOnResources(job({ state }))).toBe(false);
});

it('builds one copy-only command per driver and shell-quotes untrusted arguments', () => {
  expect(inspectionCommand(job(), 'slurm')).toBe(
    "sacct -j '1001' --format=JobID,State,ExitCode,Elapsed,Timelimit,ReqMem,MaxRSS,NodeList,WorkDir",
  );
  expect(inspectionCommand(job({ id: 'cluster-a:1001[2].server' }), 'pbs')).toBe(
    "qstat -fx '1001[2].server'",
  );
  expect(inspectionCommand(job({ id: 'cluster-a:1001[2]' }), 'lsf')).toBe("bhist -l '1001[2]'");
  expect(
    inspectionCommand(job({ id: 'cluster-a:research/train-abc', name: 'train' }), 'kubernetes'),
  ).toBe("kubectl describe pod -n 'research' 'train-abc'");
  // The cluster the connection reads, which need not be the current one of kubectl.
  expect(
    inspectionCommand(job({ id: 'cluster-a:research/train-abc' }), 'kubernetes', 'lab@eu'),
  ).toBe("kubectl --context='lab@eu' describe pod -n 'research' 'train-abc'");
  expect(inspectionCommand(job({ id: "cluster-a:1'; touch /tmp/example" }), 'lsf')).toBe(
    "bhist -l '1'\\''; touch /tmp/example'",
  );
  expect(inspectionCommand(job(), 'third-party')).toBeNull();
  expect(inspectionCommand(job({ id: 'wrong:1' }), 'slurm')).toBeNull();
});

it('preserves partial event snapshots without fabricating resources or an unknown outcome', () => {
  const event = {
    type: 'job.finished',
    source_id: 'a-alice',
    data: {
      cluster_id: 'a',
      outcome: 'unknown',
      state: null,
      exit_code: null,
      job: { id: 'a:1', state: 'RUNNING' },
    },
  } as DeckEvent;
  expect(eventJob(event)).toMatchObject({
    state: 'unknown',
    exit_code: null,
    gpu_count: null,
    ended_at: undefined,
    end: null,
  });
  expect(eventJob({ ...event, type: 'source.failed' })).toBeNull();
});
