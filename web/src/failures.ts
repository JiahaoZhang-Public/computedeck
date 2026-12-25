import { elapsedSeconds, foldRepeats, relativeTime } from './domain';
import { duration } from './format';
import { t } from './i18n';
import { jobTime } from './jobFacts';
import type { Dashboard, FailedJob, Job, Source, Unmeasured } from './types';

/** What stopped a job, only as far as the driver's own facts say. */
export type CauseKind =
  | 'error'
  | 'timeout'
  | 'memory'
  | 'node'
  | 'preempted'
  | 'cancelled'
  | 'killed'
  | 'command'
  | 'scheduler'
  | 'unknown';

const STATE_CAUSES: Record<string, CauseKind> = {
  OUT_OF_MEMORY: 'memory',
  TIMEOUT: 'timeout',
  DEADLINE: 'timeout',
  NODE_FAIL: 'node',
  BOOT_FAIL: 'node',
  PREEMPTED: 'preempted',
};

/** Null for a job that did not fail. A raw exit code is never a signal guess. */
export function causeKind(job: Job, driver: string): CauseKind | null {
  const state = job.state.toUpperCase();
  if (STATE_CAUSES[state]) return STATE_CAUSES[state];
  if (state === 'CANCELLED') return 'cancelled';
  if (state !== 'FAILED') return null;
  if (job.exit_status != null && job.exit_status >= 1 && job.exit_status <= 125) return 'error';
  if (job.reason) return 'unknown';
  if (job.exit_signal === 9) return 'killed';
  if (job.exit_status === 127) return 'command';
  if (driver === 'pbs' && /^-\d+$/.test(job.exit_code ?? '')) return 'scheduler';
  return 'unknown';
}

/** The cause as a short sentence in the reader's words: no state names and no exit codes. */
export function causeText(job: Job, driver: string): string {
  const kind = causeKind(job, driver) ?? 'unknown';
  if (kind !== 'timeout') return t(`cause.${kind}`);
  const limit = elapsedSeconds(job.time_limit);
  return limit ? t('cause.timeoutLimit', { limit: duration(limit) }) : t('cause.timeout');
}

/** Some failures counted by cause, the commonest first: "59 errors", "1 node failure". */
export function causeCounts<T extends Job>(jobs: T[], driver: (job: Job) => string) {
  const kinds = new Map<CauseKind, T[]>();
  for (const job of jobs) {
    const kind = causeKind(job, driver(job)) ?? 'unknown';
    kinds.set(kind, [...(kinds.get(kind) ?? []), job]);
  }
  return [...kinds]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([kind, same]) => ({ kind, jobs: same }));
}

/** Null for a job that did not fail, and a null summary for a cause nobody reported. */
export function failureExplanation(job: Job, driver: string) {
  const kind = causeKind(job, driver);
  if (!kind || kind === 'cancelled') return null;
  return { summary: kind === 'unknown' ? null : causeText(job, driver) };
}

/**
 * The cluster logins whose failures of the last 24 hours are not known, each with why. While
 * one is listed the count is a lower bound; while all are, there is no count.
 */
export function failureCoverage(data: Dashboard) {
  const logins = data.sources.filter((source) => source.kind === 'cluster' && source.enabled);
  const covered = new Set(data.failure_history_sources ?? []);
  const why = (source: Source) =>
    source.error || source.status === 'error'
      ? 'summary_source_failed'
      : !source.last_success
        ? 'summary_not_collected'
        : source.stale
          ? 'summary_source_stale'
          : 'summary_capability_missing';
  const missing: Unmeasured[] = logins
    .filter((source) => !covered.has(source.id))
    .map((source) => ({
      subject: { kind: 'source', id: source.id, name: source.name },
      reason: { code: why(source) },
    }));
  return { logins: logins.length, missing, known: missing.length < logins.length };
}

/** Failures that share a job name or array on one cluster, the latest first. */
export function failuresByName(jobs: FailedJob[]): FailedJob[][] {
  const at = (job: FailedJob) => Date.parse(job.ended_at || job.end || '') || 0;
  return foldRepeats(
    [...jobs].sort((a, b) => at(b) - at(a)),
    (job) => JSON.stringify([job.cluster_id, job.array_id ? [job.array_id] : job.name]),
  ).map((same) => (Array.isArray(same) ? same : [same]));
}

/**
 * Whether another place could help: the scheduler blames memory, the time limit, a node or
 * preemption. A program that exits on its own would fail the same way anywhere.
 */
export function failedOnResources(job: Pick<Job, 'state'>) {
  return Object.hasOwn(STATE_CAUSES, job.state.toUpperCase());
}

/**
 * The exit in words ("signal 9", "exit 1"), from the driver's own split of the code. A code
 * the driver did not split stays as written, and so does the code of a job the scheduler
 * ended itself: its state names the cause, and "exit 0" beside "Timed out" would deny it.
 * `title` is the raw code where the words replace it.
 */
export function exitCode(
  job: Pick<Job, 'exit_code' | 'exit_status' | 'exit_signal'> & Partial<Pick<Job, 'state'>>,
) {
  const state = job.state?.toUpperCase();
  const forced = !!state && failedOnResources({ state });
  // A scheduler writes 0:0 for a job it ended itself: on a failure that would read as success.
  const zero = (forced || state === 'FAILED') && /^0(:0)?$/.test(job.exit_code ?? '');
  const raw = zero ? null : (job.exit_code ?? null);
  const text =
    zero || forced
      ? raw
      : job.exit_signal
        ? t('failure.signal', { signal: job.exit_signal })
        : job.exit_status != null
          ? t('failure.exit', { status: job.exit_status })
          : raw;
  return { text, title: text === raw ? undefined : (raw ?? undefined) };
}

export function failureEnd(job: Job) {
  const value = job.ended_at || job.end;
  return value && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? relativeTime(value) : jobTime(value);
}

/** The scheduler's own id of a job: its row id without the cluster. */
export function schedulerId(job: Pick<Job, 'id' | 'cluster_id'>) {
  const prefix = `${job.cluster_id}:`;
  return job.id.startsWith(prefix) ? job.id.slice(prefix.length) : null;
}

/**
 * IDs come from driver rows, not display names. Quote every shell argument. `context` is the
 * one of kubectl that the connection reads.
 */
export function inspectionCommand(job: Job, driver: string, context?: string): string | null {
  const id = schedulerId(job);
  if (!id || id.startsWith('-')) return null;
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  switch (driver) {
    case 'slurm':
      return `sacct -j ${quote(id)} --format=JobID,State,ExitCode,Elapsed,Timelimit,ReqMem,MaxRSS,NodeList,WorkDir`;
    case 'pbs':
      return `qstat -fx ${quote(id)}`;
    case 'lsf':
      return `bhist -l ${quote(id)}`;
    case 'kubernetes': {
      const [namespace, name] = id.split('/');
      return namespace && name && !name.startsWith('-')
        ? `kubectl ${context ? `--context=${quote(context)} ` : ''}describe pod -n ${quote(namespace)} ${quote(name)}`
        : null;
    }
    default:
      return null;
  }
}
