import {
  arrayField,
  dateTime,
  elapsedSeconds,
  holdsAllocation,
  jobGpuResources,
  PENDING_STATES,
} from './domain';
import type { JobArray } from './domain';
import { duration } from './format';
import { groupLabel } from './groups';
import type { Group } from './groups';
import { t } from './i18n';
import type { MessageKey } from './i18n';
import { statusLabel } from './labels';
import type { Job } from './types';
import type { SortValues } from './ui/sort';

const SLURM_REASONS: Record<string, string> = {
  Priority: 'priority',
  Resources: 'resources',
  Dependency: 'dependency',
  DependencyNeverSatisfied: 'dependencyFailed',
  BeginTime: 'begin',
  JobHeldUser: 'hold',
  JobHeldAdmin: 'hold',
  JobArrayTaskLimit: 'array',
  QOSMaxGRESPerUser: 'personalLimit',
  QOSMaxCpuPerUserLimit: 'personalLimit',
  QOSMaxJobsPerUserLimit: 'personalLimit',
  QOSMaxSubmitJobPerUserLimit: 'personalLimit',
  AssocMaxJobsLimit: 'personalLimit',
  AssocMaxSubmitJobLimit: 'personalLimit',
  QOSMaxGRESPerJob: 'requestLimit',
  QOSMaxWallDurationPerJobLimit: 'requestLimit',
  QOSGrpGRES: 'groupLimit',
  QOSGrpCpuLimit: 'groupLimit',
  AssocGrpGRES: 'groupLimit',
  PartitionDown: 'partition',
  ReqNodeNotAvail: 'nodes',
  InvalidAccount: 'access',
  InvalidQOS: 'access',
};
const FAILURE_REASONS: Record<string, string> = {
  OUT_OF_MEMORY: 'memory',
  TIMEOUT: 'timeout',
  DEADLINE: 'timeout',
  NODE_FAIL: 'nodeFailure',
  BOOT_FAIL: 'nodeFailure',
  PREEMPTED: 'preempted',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
};

export function reasonCode(reason: string | null | undefined) {
  return (reason ?? '').split(/[ ,:(]/)[0];
}

export function reasonKind(code: string, driver: string) {
  return (driver === 'slurm' ? SLURM_REASONS[code] : undefined) ?? 'unknown';
}

export function jobReason(job: Pick<Job, 'state' | 'reason'>, driver: string) {
  const state = job.state.toUpperCase();
  const kind = PENDING_STATES.includes(state)
    ? reasonKind(reasonCode(job.reason), driver)
    : FAILURE_REASONS[state];
  if (!kind) return null;
  // An unknown reason is labelled by the scheduler's own short code, never the sentence.
  const code = reasonCode(job.reason);
  return {
    kind,
    label:
      kind === 'unknown' ? code || t('job.short.waiting') : t(`job.short.${kind}` as MessageKey),
    summary: t(`job.explain.${kind}` as MessageKey),
    next: t(`job.next.${kind}` as MessageKey),
  };
}

/** One partition's queue estimate as a sentence; `kind` is the pending reason's. */
export function queueEstimate(
  { partition, ahead, ties }: NonNullable<Job['queue']>[number],
  kind: string,
) {
  if (!ahead && !ties)
    return t(kind === 'resources' ? 'job.queue.resources' : 'job.queue.front', { partition });
  if (!ties) return t('job.queue.ahead', { partition, count: ahead });
  const max = ahead + ties;
  // With no job strictly ahead the ties are the whole count: "Up to 1 job", "Up to 3 jobs".
  return ahead
    ? t('job.queue.range', { partition, count: ahead, max })
    : t('job.queue.upTo', { partition, count: max, max });
}

function instant(value: string | null | undefined) {
  if (!value || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function jobTime(value: string | null | undefined) {
  if (!value) return '—';
  return instant(value) == null ? t('job.schedulerTime', { time: value }) : dateTime(value);
}

/** Rough distance to Slurm's expected start, rounded down. A past estimate stays in the past. */
export function relativeStart(value: string, now = Date.now()): string | null {
  const at = instant(value);
  if (at == null) return null;
  const ahead = at >= now;
  const span = Math.floor(Math.abs(at - now) / 60000);
  if (span < 1) return t(ahead ? 'job.startEstimate.soon' : 'job.startEstimate.justPassed');
  if (span < 60)
    return t(ahead ? 'job.startEstimate.inMinutes' : 'job.startEstimate.minutesAgo', {
      count: span,
    });
  if (span < 1440)
    return t(ahead ? 'job.startEstimate.inHours' : 'job.startEstimate.hoursAgo', {
      count: Math.floor(span / 60),
    });
  return t(ahead ? 'job.startEstimate.inDays' : 'job.startEstimate.daysAgo', {
    count: Math.floor(span / 1440),
  });
}

/** When the scheduler expects a queued job to start, while that is still ahead. */
export function expectedStart(job: Pick<Job, 'state' | 'expected_start_at'>) {
  const at = PENDING_STATES.includes(job.state.toUpperCase()) ? job.expected_start_at : null;
  return at && Date.parse(at) > Date.now() ? at : null;
}

/** Slurm's pending start estimate. A hidden queue does not hide the user's own time. */
export function startEstimateLabel(
  job: Pick<Job, 'expected_start_at' | 'queue_unknown'>,
  now = Date.now(),
): string {
  if (job.expected_start_at === undefined) return t('job.startEstimate.notCollected');
  if (!job.expected_start_at) return t('job.startEstimate.unknown');
  const relative = relativeStart(job.expected_start_at, now);
  return t(relative ? 'job.startEstimate' : 'job.startEstimate.absolute', {
    time: jobTime(job.expected_start_at),
    relative,
  });
}

/** Bound a pending wait by the last observation, rather than extending stale data to now. */
function waitSeconds(job: Job) {
  const start = instant(job.submitted_at);
  const end = instant(
    PENDING_STATES.includes(job.state.toUpperCase()) ? job.observed_at : job.started_at,
  );
  if (start == null || end == null || end < start) return null;
  return Math.floor((end - start) / 60000) * 60;
}

export function jobWaiting(job: Job) {
  const seconds = waitSeconds(job);
  return seconds == null ? '—' : duration(seconds);
}

const ELAPSED = /^(?:\d+-)?(?:\d+:)?\d+:\d+$/;

/** A scheduler's "1-06:12:04" as "1 d 6 h": every duration on a page reads the same way. */
export function jobElapsed(value: string | null | undefined) {
  if (!value) return '—';
  return ELAPSED.test(value.trim()) ? duration(elapsedSeconds(value)) : value;
}

/** What a job list's Time column shows, in seconds: queued or run so far; null when unknown. */
export function jobSeconds(job: Job) {
  if (PENDING_STATES.includes(job.state.toUpperCase())) return waitSeconds(job);
  return ELAPSED.test(job.elapsed?.trim() ?? '') ? elapsedSeconds(job.elapsed) : null;
}

/**
 * How many of an array's elements are in each state, named as the job list names them:
 * running, queued, then any other state by its own name. A state with no element is left out.
 */
export function arrayStates(jobs: Job[]) {
  const counts = new Map([
    ['RUNNING', 0],
    ['PENDING', 0],
  ]);
  for (const job of jobs) {
    const state = holdsAllocation(job)
      ? 'RUNNING'
      : PENDING_STATES.includes(job.state.toUpperCase())
        ? 'PENDING'
        : job.state;
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, count]) => count)
    .map(([state, count]) => ({ label: statusLabel(state), value: count }));
}

/**
 * What each column of the job list sorts by, keyed as its headers are. An array's row sorts by
 * what it shows: a value all its elements share, the GPUs it holds or asks for, the state its summary leads
 * with.
 */
export function jobSortValues(groups: Group[]): SortValues<Job | JobArray> {
  return {
    name: (row) => row.name,
    user: (row) => ('jobs' in row ? arrayField(row.jobs, 'user').value : row.user),
    cluster: (row) => groupLabel(groups, row.cluster_id),
    queue: (row) => row.qos,
    gpu: (row) => {
      // A partial "≥ 4" sorts as the 4 that are known; "—" has no number and stays unknown.
      if ('jobs' in row) {
        const queued = !row.running && row.pending > 0;
        return Number(String(queued ? row.requestedGpus : row.heldGpus).replace('≥ ', ''));
      }
      const gpu = jobGpuResources(row);
      return PENDING_STATES.includes(row.state.toUpperCase()) ? gpu.requested : gpu.allocated;
    },
    state: (row) => {
      if (!('jobs' in row)) return statusLabel(row.state);
      return row.running ? statusLabel('RUNNING') : row.pending ? statusLabel('PENDING') : null;
    },
    time: (row) => ('jobs' in row ? null : jobSeconds(row)),
  };
}

// Another queue does not lift these: the job itself asks to be held back.
const OWN_WAITS = ['dependency', 'dependencyFailed', 'hold', 'begin', 'array'];

export function waitsOnItself(job: Job, driver: string) {
  return OWN_WAITS.includes(jobReason(job, driver)?.kind ?? '');
}
