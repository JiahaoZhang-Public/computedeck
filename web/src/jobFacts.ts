import {
  arrayField,
  dateTime,
  elapsedSeconds,
  holdsAllocation,
  jobGpuResources,
  PENDING_STATES,
} from './domain';
import type { JobArray } from './domain';
import { calendarDate, clockTime, duration, formatDate } from './format';
import { groupLabel } from './groups';
import type { Group } from './groups';
import { t } from './i18n';
import type { MessageKey } from './i18n';
import { statusLabel } from './labels';
import type { Job, Source } from './types';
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
export function reasonCode(reason: string | null | undefined) {
  return (reason ?? '').split(/[ ,:(]/)[0];
}

export function reasonKind(code: string, driver: string) {
  return (driver === 'slurm' ? SLURM_REASONS[code] : undefined) ?? 'unknown';
}

/** "Your limit is full" says which one, where the scheduler's code does. */
function shortReason(kind: string, code: string) {
  if (kind !== 'personalLimit') return kind;
  if (/GRES/.test(code)) return 'gpuLimit';
  return /Jobs|SubmitJob/.test(code) ? 'jobLimit' : kind;
}

/** Why a queued job waits and what to do about it, in words; null for a job that is not queued. */
export function jobReason(job: Pick<Job, 'state' | 'reason'>, driver: string) {
  if (!PENDING_STATES.includes(job.state.toUpperCase())) return null;
  // A code nobody translated stays in the job's details; the row only says that it waits.
  const code = reasonCode(job.reason);
  const kind = reasonKind(code, driver);
  return {
    kind,
    label:
      kind === 'unknown'
        ? t('job.short.waiting')
        : t(`job.short.${shortReason(kind, code)}` as MessageKey),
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

/**
 * When the scheduler expects a queued job to start, while that is still ahead. A job a limit
 * holds back starts when the limit frees, which no estimate of the scheduler's knows.
 */
export function expectedStart(job: Pick<Job, 'state' | 'expected_start_at' | 'reason'>) {
  const held = /Limit$/.test(reasonKind(reasonCode(job.reason), 'slurm'));
  const at =
    !held && PENDING_STATES.includes(job.state.toUpperCase()) ? job.expected_start_at : null;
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

/** A wait goes on until `now` where the job's login is current, else until it was last seen. */
function waitSeconds(job: Job, now?: number) {
  const start = instant(job.submitted_at);
  const end = PENDING_STATES.includes(job.state.toUpperCase())
    ? (now ?? instant(job.observed_at))
    : instant(job.started_at);
  if (start == null || end == null || end < start) return null;
  return Math.floor((end - start) / 60000) * 60;
}

export function jobWaiting(job: Job, now?: number) {
  const seconds = waitSeconds(job, now);
  return seconds == null ? '—' : duration(seconds);
}

/** How long a queued job has waited by now, for a login whose data is current. */
export const waitedNow = (job: Job, now = Date.now()) => jobWaiting(job, now);

const ELAPSED = /^(?:\d+-)?(?:\d+:)?\d+:\d+$/;

/** A scheduler's "1-06:12:04" as "1 d 6 h": every duration on a page reads the same way. */
export function jobElapsed(value: string | null | undefined) {
  if (!value) return '—';
  return ELAPSED.test(value.trim()) ? duration(elapsedSeconds(value)) : value;
}

/**
 * How long a running job has run by now, as its scheduler writes it: what was counted when it
 * was read, and the time since, up to its limit. For a login whose data is current.
 */
export function elapsedNow(
  job: Pick<Job, 'state' | 'elapsed' | 'time_limit' | 'observed_at'>,
  now = Date.now(),
) {
  const seen = instant(job.observed_at);
  if (!holdsAllocation(job) || seen == null || !ELAPSED.test(job.elapsed?.trim() ?? ''))
    return job.elapsed;
  const seconds = Math.min(
    elapsedSeconds(job.time_limit) || Infinity,
    elapsedSeconds(job.elapsed) + Math.max(0, Math.floor((now - seen) / 1000)),
  );
  const two = (value: number) => String(value % 60).padStart(2, '0');
  return `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60))}:${two(seconds)}`;
}

/** What a job list's Time column shows, in seconds: queued or run so far; null when unknown. */
export function jobSeconds(job: Job) {
  if (PENDING_STATES.includes(job.state.toUpperCase())) return waitSeconds(job);
  return ELAPSED.test(job.elapsed?.trim() ?? '') ? elapsedSeconds(job.elapsed) : null;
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
      // A partial count sorts as what is known; a word has no number and stays unknown.
      if ('jobs' in row) {
        const queued = !row.running && row.pending > 0;
        return Number(queued ? row.requestedGpus : row.heldGpus);
      }
      const gpu = jobGpuResources(row);
      if (PENDING_STATES.includes(row.state.toUpperCase())) return gpu.requested;
      // An ended job holds none; its row says what it had.
      return gpu.allocated ?? (row.ended_at || row.end ? row.gpu_count : null);
    },
    state: (row) => {
      if (!('jobs' in row)) return statusLabel(row.state);
      return row.running ? statusLabel('RUNNING') : row.pending ? statusLabel('PENDING') : null;
    },
    time: (row) => ('jobs' in row ? null : jobSeconds(row)),
    // Of a run, the first of its tasks to give its GPUs back.
    ends: (row) => {
      const ends = ('jobs' in row ? row.jobs : [row])
        .filter(holdsAllocation)
        .flatMap((job) => endBy(job) ?? []);
      return ends.length ? Math.min(...ends) : null;
    },
  };
}

/** The order a list has by itself: what gives its GPUs back first leads, what waits follows. */
export function soonestFirst<Row extends Job | JobArray>(rows: Row[]): Row[] {
  const { ends } = jobSortValues([]);
  const at = new Map(rows.map((row) => [row, (ends(row) as number | null) ?? Infinity]));
  return [...rows].sort((a, b) => (at.get(a) === at.get(b) ? 0 : at.get(a)! - at.get(b)!));
}

// Another queue does not lift these: the job itself asks to be held back.
const OWN_WAITS = ['dependency', 'dependencyFailed', 'hold', 'begin', 'array'];

export function waitsOnItself(job: Job, driver: string) {
  return OWN_WAITS.includes(jobReason(job, driver)?.kind ?? '');
}

type Login = Pick<Source, 'kind' | 'enabled' | 'username' | 'cluster_id'>;
const clusterLogins = (sources: Login[]) =>
  sources.filter((source) => source.kind === 'cluster' && source.enabled && source.username);

/** Who is reading: the name most cluster logins sign in with. Null when the logins do not say. */
export function readerName(sources: Login[]): string | null {
  const uses = new Map<string, number>();
  for (const { username } of clusterLogins(sources))
    uses.set(username, (uses.get(username) ?? 0) + 1);
  const [first, second] = [...uses].sort((a, b) => b[1] - a[1]);
  return first && first[1] !== second?.[1] ? first[0] : null;
}

/** Whether to say "(you)" beside a login: only where a cluster has others to tell it from. */
export function marksYou(name: string, cluster: string, sources: Login[]) {
  const others = clusterLogins(sources).some(
    (source) => source.cluster_id === cluster && source.username !== name,
  );
  return others && name === readerName(sources);
}

/** The reader's own job: their name, or a cluster's own login where that name has none. */
export function isMine(job: Pick<Job, 'user' | 'cluster_id'>, reader: string, sources: Login[]) {
  if (job.user === reader) return true;
  const here = clusterLogins(sources).filter((source) => source.cluster_id === job.cluster_id);
  return (
    !here.some((source) => source.username === reader) &&
    here.some((source) => source.username === job.user)
  );
}

/** How long a running job may still run: the rest of its time limit, or null if either is unknown. */
export function timeLeft(job: Pick<Job, 'elapsed' | 'time_limit'>) {
  const limit = elapsedSeconds(job.time_limit);
  if (!limit || !ELAPSED.test(job.elapsed?.trim() ?? '')) return null;
  return { limit, used: elapsedSeconds(job.elapsed) };
}

/** When a running job must end: what was left of its limit when it was last seen. */
export function endBy(job: Pick<Job, 'elapsed' | 'time_limit' | 'observed_at' | 'started_at'>) {
  const time = timeLeft(job);
  if (!time) return null;
  const seen = instant(job.observed_at);
  if (seen != null) return seen + Math.max(0, time.limit - time.used) * 1000;
  const started = instant(job.started_at);
  return started == null ? null : started + time.limit * 1000;
}

/**
 * A moment as a sentence says it, with the form of the sentence to use: the time today, with
 * the day for the next three, else the date: "Tue" five days ahead could be the one just gone.
 */
export function momentOf(at: number, now = Date.now()) {
  const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  if (days === 0) return { form: '' as const, time: clockTime(at) };
  return days < 4
    ? { form: '.day' as const, day: formatDate(at, { weekday: 'short' }), time: clockTime(at) }
    : { form: '.date' as const, date: calendarDate(new Date(at)) };
}

/** "ends by 08:20", "ends by Thu 08:20", "ends by Dec 30": a bound, never a countdown. */
export function endsByText(at: number, now = Date.now()) {
  if (at < now - 60_000) return t('jobs.atLimit');
  const { form, ...said } = momentOf(at, now);
  return t(`jobs.endsBy${form}`, said);
}

/** The jobs whose end makes room for others: a task's place goes to the next of its own run. */
export function givesRoom(holders: Job[], jobs: Job[]) {
  const waiting = new Set(
    jobs
      .filter((job) => job.array_id && PENDING_STATES.includes(job.state.toUpperCase()))
      .map((job) => `${job.source_id} ${job.array_id}`),
  );
  return holders.filter((job) => !waiting.has(`${job.source_id} ${job.array_id}`));
}

/**
 * The latest moment by which running jobs that hold a limit have given back enough of it, from
 * their time limits: `gpus` more of them, or with null a slot for one more job. Null when it
 * cannot be said.
 */
export function freesAt(holders: Job[], gpus: number | null, now = Date.now()): number | null {
  const ends = holders
    .map((job) => ({ at: endBy(job), count: job.gpu_count ?? 0 }))
    .filter((end): end is { at: number; count: number } => end.at != null && end.at >= now)
    .sort((a, b) => a.at - b.at);
  if (gpus == null) return ends[0]?.at ?? null;
  let freed = 0;
  return ends.find(({ count }) => (freed += count) >= gpus)?.at ?? null;
}

/** Under a limit of less than two days, it and the time used of it are said in hours. */
function span(seconds: number, limit: number) {
  if (seconds < 86400 || limit >= 2 * 86400) return duration(seconds);
  const minutes = Math.floor(seconds / 60) % 60;
  return [
    t('cost.duration.hours', { count: Math.floor(seconds / 3600) }),
    minutes ? t('cost.duration.minutes', { count: minutes }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** "12 h 42 min of 24 h" */
export function usedOf({ used, limit }: { used: number; limit: number }) {
  return t('jobs.usedOf', { used: span(used, limit), limit: span(limit, limit) });
}

/** A job's time limit as its scheduler writes it: "24 h", as beside its bar. */
export function jobLimit(value: string | null | undefined) {
  const seconds = value && ELAPSED.test(value.trim()) ? elapsedSeconds(value) : 0;
  return seconds ? span(seconds, seconds) : jobElapsed(value);
}

/** Stopped for a while by the scheduler, to go on later: neither running nor waiting. */
export function paused(job: Pick<Job, 'state'>) {
  return ['SUSPENDED', 'S'].includes(job.state.toUpperCase());
}

/**
 * The running jobs that count against the limit that holds a queued one: those of the same
 * login in its queue for a queue's limit, and of its account for an association's.
 */
export function limitHolders(job: Job, jobs: Job[]) {
  const key = reasonCode(job.reason).startsWith('Assoc') ? 'account' : 'qos';
  return jobs.filter(
    (other) =>
      other.source_id === job.source_id && other[key] === job[key] && holdsAllocation(other),
  );
}

/**
 * Whose the listed jobs are. Where several people have some, every row names its owner, the
 * reader's too; else only a job that is not the reader's does.
 */
export function ownership(sources: Login[], jobs: Pick<Job, 'user' | 'cluster_id'>[]) {
  const reader = readerName(sources);
  const mine = (job: Pick<Job, 'user' | 'cluster_id'>) => !reader || isMine(job, reader, sources);
  const several = new Set(jobs.map((job) => job.user)).size > 1;
  return {
    mine,
    /** Some listed job is somebody else's, so "Mine" has something to leave out. */
    others: !jobs.every(mine),
    owner: (job: Pick<Job, 'user' | 'cluster_id'>) =>
      several || !mine(job) ? job.user || null : null,
  };
}

/** The queued tasks of the runs that stand with what runs, said under what else is queued. */
export function queuedInRuns(runs: number, tasks: number) {
  return runs > 1
    ? t('jobs.queuedToo', { arrays: runs, count: tasks })
    : t('jobs.queuedIn', { count: tasks });
}
