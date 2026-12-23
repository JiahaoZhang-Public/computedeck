import { foldRepeats, relativeTime } from './domain';
import { timeRange } from './events';
import { t } from './i18n';
import type { MessageKey } from './i18n';
import { jobTime } from './jobFacts';
import type { Dashboard, FailedJob, Job, Source, Unmeasured } from './types';

const REPORTED: Record<string, MessageKey> = {
  OUT_OF_MEMORY: 'failure.memory',
  TIMEOUT: 'failure.timeout',
  DEADLINE: 'failure.timeout',
  NODE_FAIL: 'failure.node',
  BOOT_FAIL: 'failure.node',
  PREEMPTED: 'failure.preempted',
};
const SCHEDULERS: Record<string, string> = {
  slurm: 'Slurm',
  pbs: 'PBS',
  lsf: 'LSF',
  kubernetes: 'Kubernetes',
};

/** Interpret only driver-normalized facts. A raw exit code is never a signal guess. */
export function failureExplanation(job: Job, driver: string) {
  const cause = REPORTED[job.state.toUpperCase()];
  if (cause)
    return {
      summary: t('failure.reported', {
        scheduler: SCHEDULERS[driver] ?? t('failure.scheduler'),
        cause: t(cause),
      }),
      evidence: null,
    };
  if (job.state.toUpperCase() !== 'FAILED') return null;
  if (job.exit_status != null && job.exit_status >= 1 && job.exit_status <= 125)
    return { summary: t('failure.program', { status: job.exit_status }), evidence: null };
  if (job.reason) return { summary: null, evidence: null };
  if (job.exit_signal === 9)
    return { summary: t('failure.sigkill'), evidence: t('failure.signalEvidence', { signal: 9 }) };
  if (job.exit_status === 127)
    return {
      summary: t('failure.command'),
      evidence: t('failure.statusEvidence', { status: 127 }),
    };
  if (driver === 'pbs' && /^-\d+$/.test(job.exit_code ?? ''))
    return { summary: t('failure.schedulerCode', { code: job.exit_code! }), evidence: null };
  return { summary: null, evidence: null };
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

/** The commonest plain cause of some failures, how many it covers, and the first job it did. */
export function commonCause(jobs: FailedJob[], driver: (job: Job) => string) {
  const causes = new Map<string, FailedJob[]>();
  for (const job of jobs) {
    const cause = failureExplanation(job, driver(job))?.summary ?? t('failure.unreported');
    causes.set(cause, [...(causes.get(cause) ?? []), job]);
  }
  const [cause, same] = [...causes].sort((a, b) => b[1].length - a[1].length)[0];
  const count = same.length;
  const text =
    count === jobs.length ? cause : t('failure.mostly', { count, total: jobs.length, cause });
  return { text, job: same[0] };
}

/**
 * Whether another place could help: the scheduler blames memory, the time limit, a node or
 * preemption. A program that exits on its own would fail the same way anywhere.
 */
export function failedOnResources(job: Pick<Job, 'state'>) {
  return Object.hasOwn(REPORTED, job.state.toUpperCase());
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
  const raw = job.exit_code ?? null;
  const text =
    job.state && failedOnResources({ state: job.state })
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

/** Failures with one cause, the one that ended last first: it stands for the group's row. */
export type FailureGroup = { id: string; jobs: FailedJob[] };

function failureKey(job: FailedJob) {
  return JSON.stringify([
    job.cluster_id,
    job.array_id ? [job.array_id] : job.name,
    job.state,
    job.exit_code,
    job.exit_status ?? null,
    job.exit_signal ?? null,
  ]);
}

const ended = (job: FailedJob) => job.ended_at || job.end || null;

/**
 * One row per cause: failures that share a job name (or array), cluster, state and exit code
 * fold into a group in the first one's place. A cause seen once stays an ordinary row.
 */
export function groupFailures(jobs: FailedJob[]): (FailedJob | FailureGroup)[] {
  const at = (job: FailedJob) => Date.parse(ended(job) ?? '');
  return foldRepeats(jobs, failureKey).map((same): FailedJob | FailureGroup => {
    if (!Array.isArray(same)) return same;
    // Ends that are not all dates keep the order given: the service lists the newest first.
    const dated = same.every((job) => Number.isFinite(at(job)));
    return {
      id: failureKey(same[0]),
      jobs: dated ? [...same].sort((a, b) => at(b) - at(a)) : same,
    };
  });
}

/** When a group's failures ended: one time, or "between 12:09 and 13:08" in full. */
export function failurePeriod({ jobs }: FailureGroup) {
  const first = ended(jobs.at(-1)!);
  const last = ended(jobs[0]);
  return first && last ? timeRange(first, last, jobTime) : jobTime(last);
}

/** The scheduler's own id of a job: its row id without the cluster. */
export function schedulerId(job: Pick<Job, 'id' | 'cluster_id'>) {
  const prefix = `${job.cluster_id}:`;
  return job.id.startsWith(prefix) ? job.id.slice(prefix.length) : null;
}

/** IDs come from driver rows, not display names. Quote every shell argument. */
export function inspectionCommand(job: Job, driver: string): string | null {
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
        ? `kubectl describe pod -n ${quote(namespace)} ${quote(name)}`
        : null;
    }
    default:
      return null;
  }
}
