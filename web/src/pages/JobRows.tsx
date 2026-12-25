import type { ReactNode } from 'react';
import { ClockText } from '../data/ClockText';
import {
  arrayField,
  arrayLabel,
  holdsAllocation,
  PENDING_STATES,
  relativeTime,
  runKey,
} from '../domain';
import type { JobArray } from '../domain';
import { causeCounts, causeText, failureEnd, schedulerId } from '../failures';
import { gpuModel } from '../format';
import { groupLabel } from '../groups';
import type { Group } from '../groups';
import { t } from '../i18n';
import type { MessageKey } from '../i18n';
import {
  elapsedNow,
  endBy,
  endsByText,
  expectedStart,
  jobElapsed,
  jobReason,
  jobSeconds,
  jobTime,
  jobWaiting,
  waitedNow,
  paused,
  relativeStart,
  timeLeft,
  usedOf,
  waitsOnItself,
} from '../jobFacts';
import { statusLabel } from '../labels';
import type { FailedJob, Job } from '../types';
import { Item } from '../ui/board';
import './job-list.css';

/** What every row of a list is read against. */
export type Lens = {
  groups: Group[];
  /** Logins whose job list is not current; their rows are last-known jobs. */
  stale?: Set<string>;
  /** The owner to name on a row: null for the reader's own. */
  owner: (job: Pick<Job, 'user' | 'cluster_id'>) => string | null;
  /** The account, where a search found the job by it. */
  account?: (job: Job) => string | false;
};

/** How much a name stands for ("train · 30 tasks"): the dot stays with the name, the words whole. */
export function NameNote({ children }: { children?: ReactNode }) {
  return children ? (
    <span className="job-note">
      {'\u00a0· '}
      <span className="nowrap">{children}</span>
    </span>
  ) : null;
}

/**
 * The parts of a quiet line: it breaks between them and never inside "2 h 11 min" or "a-gpu-06".
 * Its text reads "a · b · c", and no line of it begins or ends with a dot. The node and the
 * scheduler's number come last: a phone leaves them to the panel.
 */
export function joined(
  parts: ReactNode[],
  { node, id, after = false }: { node?: ReactNode; id?: string | null; after?: boolean } = {},
) {
  const more = [node, id && `#${id}`].filter(Boolean);
  const shown = parts.filter(Boolean);
  return [...shown, ...more].map((part, index) => (
    <span key={index} className={index < shown.length ? 'part' : 'part more'}>
      {(after || index > 0) && <span className="sep"> · </span>}
      {part}
    </span>
  ));
}
const pending = (job: Job) => PENDING_STATES.includes(job.state.toUpperCase());

export function driverOf(groups: Group[], sourceId: string) {
  return (
    groups.flatMap((group) => group.sources).find((source) => source.id === sourceId)?.driver ?? ''
  );
}

/** What a job asked for, as far as its record says. */
type Gpus = Partial<Pick<Job, 'gpu_count' | 'gpu_type'>>;

/** "8 × H100"; a job without GPUs says nothing about them. */
export function gpuText(job: Gpus) {
  const model = gpuModel(job.gpu_type);
  if (job.gpu_count == null) return model || null;
  return job.gpu_count ? `${job.gpu_count} × ${model || 'GPU'}` : null;
}

/** A row names the model; the memory it comes with is in the job's details. */
export function rowGpu(job: Gpus) {
  return gpuText(job)?.replace(/ \d+ ?GB$/, '') ?? null;
}

/** The GPUs of each task, where the tasks all ask for the same. */
export function eachGpu(jobs: Gpus[]) {
  const texts = new Set(jobs.map(rowGpu));
  const [{ gpu_count, gpu_type }] = jobs;
  return texts.size === 1 && gpu_count
    ? t('jobs.gpuEach', {
        gpus: gpu_count,
        model: gpuModel(gpu_type).replace(/ \d+ ?GB$/, '') || 'GPU',
      })
    : null;
}

/** "train-sweep · 60 tasks": the name leads and the number stays quiet beside it. */
function Named({ name, note }: { name: string; note?: string }) {
  const start = /^.* \/(?= )/.exec(name)?.[0] ?? '';
  return (
    <>
      {/* On a phone "vit-pretrain / stage 2" breaks after its slash, not inside "vit-pretrain". */}
      {start && <span className="nowrap">{start}</span>}
      {name.slice(start.length)}
      <NameNote>{note}</NameNote>
    </>
  );
}

/** How much of its time limit a running job has used: the figures, and a bar under them. */
export function Progress({ used, limit }: { used: number; limit: number }) {
  const share = Math.min(1, used / limit);
  return (
    <span className={share > 0.9 ? 'job-progress near' : 'job-progress'}>
      {usedOf({ used, limit })}
      <i aria-hidden="true">
        <b style={{ width: `${share * 100}%` }} />
      </i>
    </span>
  );
}

/** Why a queued job waits, in words. */
export function waitReason(job: Job, groups: Group[]) {
  return jobReason(job, driverOf(groups, job.source_id))?.label ?? t('job.short.waiting');
}

/** "starts in about 3 h" where the scheduler expects it, else how long it has waited. */
function queuedTime(jobs: Job[], groups: Group[]): ReactNode {
  const starts = jobs
    .filter((job) => !waitsOnItself(job, driverOf(groups, job.source_id)))
    .map(expectedStart)
    .filter((at) => at != null)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  if (starts.length)
    return <ClockText>{() => t('jobs.starts', { relative: relativeStart(starts[0]) })}</ClockText>;
  const oldest = [...jobs].sort(
    (a, b) => Date.parse(a.submitted_at ?? '') - Date.parse(b.submitted_at ?? ''),
  )[0];
  if (jobWaiting(oldest) === '—') return null;
  return <ClockText>{() => t('jobs.waitingFor', { time: waitedNow(oldest) })}</ClockText>;
}

/** A login that did not answer: what was last known, and how long ago. */
function lastKnown(job: Job) {
  const key: MessageKey = holdsAllocation(job)
    ? 'jobs.runningAgo'
    : pending(job)
      ? 'jobs.queuedAgo'
      : 'jobs.seenAgo';
  return {
    end: (
      <ClockText>
        {() => <span className="job-old">{t(key, { time: relativeTime(job.observed_at) })}</span>}
      </ClockText>
    ),
  };
}

/** What is happening with one job, and the time that goes with it. */
function progress(
  job: Job,
  lens: Lens,
): { what?: ReactNode; whatSub?: ReactNode; end?: ReactNode } {
  if (lens.stale?.has(job.source_id)) return lastKnown(job);
  if (pending(job))
    return {
      what: <span className="muted">{waitReason(job, lens.groups)}</span>,
      end: queuedTime([job], lens.groups),
    };
  if (job.ended_at || job.end) return { what: statusLabel(job.state), end: <EndedAt job={job} /> };
  // A running job has run on since its login was read.
  const ran = () => ({ ...job, elapsed: elapsedNow(job) });
  const elapsed = () => jobElapsed(ran().elapsed);
  const soFar =
    elapsed() === '—' ? null : <ClockText>{() => t('jobs.soFar', { time: elapsed() })}</ClockText>;
  if (paused(job))
    return {
      what: <span className="muted">{t('jobs.paused.by')}</span>,
      end: jobSeconds(job) ? soFar : null,
    };
  if (!holdsAllocation(job)) return { what: statusLabel(job.state), end: soFar };
  const end = endBy(job);
  return {
    what: timeLeft(job) && <ClockText>{() => <Progress {...timeLeft(ran())!} />}</ClockText>,
    end: end == null ? soFar : <ClockText>{() => endsByText(end)}</ClockText>,
  };
}

export function JobRow({
  job,
  lens,
  selected,
  onOpen,
  inRun,
  here,
}: {
  job: Job;
  lens: Lens;
  selected: boolean;
  onOpen: (job: Job) => void;
  /** Listed inside its run's panel: the run and the group it is in say the rest. */
  inRun?: 'why' | 'plain';
  /** Listed inside its node's panel: the cluster and the node are the panel's own. */
  here?: boolean;
}) {
  const state = progress(job, lens);
  return (
    <Item
      name={
        inRun ? (
          t('job.taskName', { task: job.array_index ?? job.id })
        ) : (
          <>
            <Named name={job.name} />
            {job.array_index && <span className="job-note"> [{job.array_index}]</span>}
          </>
        )
      }
      sub={
        inRun ? (
          job.node
        ) : (
          <>
            {joined(
              [
                !here && groupLabel(lens.groups, job.cluster_id),
                rowGpu(job),
                lens.owner(job),
                lens.account?.(job),
              ],
              { node: !here && !pending(job) && job.node, id: schedulerId(job) },
            )}
          </>
        )
      }
      // In a run, the group says the state; only a reason that is not every task's is its own.
      {...(inRun
        ? { what: inRun === 'why' && pending(job) ? state.what : undefined, end: state.end }
        : state)}
      onOpen={() => onOpen(job)}
      selected={selected}
      detail={{ 'data-detail-key': 'job', 'data-detail-id': job.id }}
    />
  );
}

/** The section a run stands in: with what runs, waits or is paused, or with the rest. */
export type RunPart = 'running' | 'pending' | 'paused' | 'other';

/** How many tasks a run's row stands for: "3 of 60 tasks" where a filter left only some. */
function taskCount(count: number, of?: number) {
  return of ? t('jobs.run.some', { count, total: of }) : t('jobs.run.tasks', { count });
}

/** One run of array tasks, as far as it belongs to the section it stands in. */
export function RunRow({
  array,
  of,
  part,
  lens,
  selected,
  onOpen,
}: {
  array: JobArray;
  /** The tasks of the whole run, where a filter left only some of them. */
  of?: number;
  part: RunPart;
  lens: Lens;
  selected: boolean;
  onOpen?: (array: JobArray) => void;
}) {
  const running = array.jobs.filter(holdsAllocation);
  const waiting = array.jobs.filter(pending);
  const held = array.jobs.filter(paused).length;
  // "4 running · 25 queued · 1 paused": the whole run, wherever its row stands.
  const kinds = joined([
    running.length > 0 && t('jobs.run.on', { count: running.length }),
    waiting.length > 0 && t('jobs.run.queued', { count: waiting.length }),
    held > 0 && t('jobs.run.held', { count: held }),
  ]);
  const old = array.jobs.find((job) => lens.stale?.has(job.source_id));
  const shown = (): { what?: ReactNode; whatSub?: ReactNode; end?: ReactNode } => {
    if (old) return lastKnown(old);
    if (part === 'pending') {
      const reason = array.pendingReasons[0];
      return {
        what: (
          <span className="muted">
            {reason ? waitReason(reason, lens.groups) : t('job.short.waiting')}
          </span>
        ),
        whatSub: waiting.length < array.jobs.length && kinds,
        end: queuedTime(waiting, lens.groups),
      };
    }
    if (part === 'paused') return { what: kinds };
    if (part === 'other')
      return {
        what: joined(
          [...new Set(array.jobs.map((job) => job.state))].map((state) =>
            t('jobs.run.other', {
              count: array.jobs.filter((job) => job.state === state).length,
              state: statusLabel(state),
            }),
          ),
        ),
      };
    // The task nearest its limit: what the order by end goes by.
    const ends = running.flatMap((job) => endBy(job) ?? []);
    const end = ends.length ? Math.min(...ends) : null;
    return {
      what: kinds,
      end: end != null && (
        <span className={running.length > 1 ? 'first-end' : undefined}>
          <ClockText>
            {() =>
              running.length > 1
                ? t('jobs.run.firstEnds', { ends: endsByText(end) })
                : endsByText(end)
            }
          </ClockText>
        </span>
      ),
    };
  };
  const user = arrayField(array.jobs, 'user');
  const owner = user.mixed ? t('jobs.array.mixed') : lens.owner(array.jobs[0]);
  return (
    <Item
      name={<Named name={array.name} note={taskCount(array.jobs.length, of)} />}
      sub={
        <>
          {joined(
            [
              groupLabel(lens.groups, array.cluster_id),
              eachGpu(array.jobs),
              owner,
              lens.account?.(array.jobs[0]),
            ],
            { id: array.jobs[0].array_id },
          )}
        </>
      }
      {...shown()}
      onOpen={onOpen && (() => onOpen(array))}
      selected={selected}
      detail={{ 'data-detail-key': 'array', 'data-detail-id': array.id }}
    />
  );
}

/** When a failure ended. A time without a zone is shown as written, never as an age. */
function EndedAt({ job }: { job: Job }) {
  const value = job.ended_at || job.end;
  if (value && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value))
    return <span title={jobTime(value)}>{value.replace('T', ' ').slice(5, 16)}</span>;
  return <ClockText>{() => failureEnd(job)}</ClockText>;
}

/**
 * The failures of one name or array, the latest first, as one row. A run of tasks opens the
 * run; the same name failing again opens the latest one, and the panel steps through them.
 */
export function FailedRow({
  jobs,
  run: address = runKey(jobs[0]),
  of,
  lens,
  selected,
  onOpen,
  onOpenArray,
}: {
  jobs: FailedJob[];
  /** What opens these tasks, where they are not the whole run, and how many that has. */
  run?: string | null;
  of?: number;
  lens: Lens;
  /** The open panel's job or array id, if it is one of these. */
  selected: boolean;
  onOpen: (job: Job) => void;
  onOpenArray: (id: string) => void;
}) {
  const [latest] = jobs;
  const run = jobs.length > 1 ? address : null;
  const repeated = jobs.length > 1 && !run;
  const causes = causeCounts(jobs, (job) => driverOf(lens.groups, job.source_id));
  const owner = arrayField(jobs, 'user').mixed ? t('jobs.array.mixed') : lens.owner(latest);
  return (
    <Item
      name={
        <Named
          name={
            jobs.length === 1 && latest.array_id
              ? `${latest.name} ${arrayLabel(latest.array_index ?? latest.array_id)}`
              : latest.name
          }
          note={
            run
              ? taskCount(jobs.length, of)
              : repeated
                ? t('jobs.run.times', { count: jobs.length })
                : undefined
          }
        />
      }
      sub={
        <>
          {joined(
            [
              groupLabel(lens.groups, latest.cluster_id),
              run ? eachGpu(jobs) : rowGpu(latest),
              owner,
              lens.account?.(latest),
            ],
            {
              node: jobs.length === 1 && latest.node,
              id: run ? latest.array_id : schedulerId(latest),
            },
          )}
        </>
      }
      what={
        <span className="job-cause">
          {causes.length === 1
            ? causeText(latest, driverOf(lens.groups, latest.source_id))
            : joined(
                causes.map(({ kind, jobs }) => t(`cause.count.${kind}`, { count: jobs.length })),
              )}
        </span>
      }
      end={<EndedAt job={latest} />}
      onOpen={() => (run ? onOpenArray(run) : onOpen(latest))}
      selected={selected}
      detail={{
        'data-detail-key': run ? 'array' : 'failure',
        'data-detail-id': run ?? latest.id,
        // Folded repeats stand for each of them, in order, to the panel's previous and next.
        ...(repeated && { 'data-detail-members': JSON.stringify(jobs.map((job) => job.id)) }),
      }}
    />
  );
}
