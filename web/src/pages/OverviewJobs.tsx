import type { ReactNode } from 'react';
import { useAwaySince } from '../away';
import { ClockText } from '../data/ClockText';
import { groupArrays, holdsAllocation, listedJobs, PENDING_STATES } from '../domain';
import type { JobArray } from '../domain';
import { failureCoverage, failuresByName } from '../failures';
import { sourceLabel } from '../groups';
import { listText, t } from '../i18n';
import { expectedStart, ownership, queuedInRuns, soonestFirst } from '../jobFacts';
import { routeHash } from '../routes';
import { Panel } from '../ui';
import { Item, List } from '../ui/board';
import { useRouteParam } from '../useRouteParam';
import { FailedRow, joined, JobRow, NameNote, RunRow } from './JobRows';
import type { Ctx } from './shared';
import type { Job } from '../types';

/** Rows of each group; the rest are on the Jobs page. */
const ROWS = 3;

type Listing = ReturnType<typeof listedJobs>;

const isPending = (item: Job) => PENDING_STATES.includes(item.state.toUpperCase());

/**
 * What failed, runs and waits, and how many as far as is known.
 * Counted as submitted, a run being one, as on the Jobs page.
 */
function counts({ data }: Ctx, listing: Listing) {
  const { missing_source_ids: unlisted } = data.summary.jobs;
  // A list no login of a cluster gave is unknown, not empty.
  const logins = data.sources.filter((source) => source.kind === 'cluster' && source.enabled);
  const known = unlisted.length < logins.length;
  const failed = failuresByName(data.recent_failures ?? []);
  const unreported = failureCoverage(data).missing.length;
  const rows = groupArrays(listing.jobs);
  const some = (test: (item: Job) => boolean) =>
    rows.filter((row) => ('jobs' in row ? row.jobs : [row]).some(test));
  // What is listed is counted as it is; the line under the free GPUs says who did not answer.
  const figure = (found: unknown[]) => (known ? found.length : t('status.unknown'));
  // What a silent login had is not known to run now.
  const current = (item: Job) => !listing.stale.has(item.source_id);
  const running = soonestFirst(some((item) => current(item) && holdsAllocation(item)));
  const waiting = known
    ? some((item) => current(item) && isPending(item)).filter((row) => !running.includes(row))
    : [];
  // A run with tasks running is counted there; the tasks of it that wait are in the queue too.
  const alsoWaiting = running.flatMap((row) => {
    const tasks = 'jobs' in row ? row.jobs.filter((job) => current(job) && isPending(job)) : [];
    return tasks.length ? [tasks.length] : [];
  });
  return {
    logins,
    unlisted: unlisted.length,
    known,
    failed,
    unreported,
    runs: failed.length,
    running,
    runningCount: figure(running),
    waiting: waiting.length,
    waitingCount: figure(waiting),
    alsoWaiting,
  };
}

/** What failed, what runs and what waits: one card, the worst first. */
export function JobsCard({ ctx, listing }: { ctx: Ctx; listing: Listing }) {
  const { data } = ctx;
  const [job] = useRouteParam('job');
  const [failure] = useRouteParam('failure');
  const [array] = useRouteParam('array');
  const lastVisit = useAwaySince();
  // The example's failures did not happen while the reader was away.
  const since = ctx.demo ? null : lastVisit;

  const {
    logins,
    unlisted,
    known,
    failed,
    unreported,
    runs,
    running,
    runningCount,
    waiting,
    waitingCount,
    alsoWaiting,
  } = counts(ctx, listing);
  const fresh = since
    ? failed.filter(
        ([latest]) => Date.parse(latest.ended_at || latest.end || '') > Date.parse(since),
      ).length
    : 0;
  const heading =
    fresh === 0
      ? t('overview.failed', { count: runs })
      : fresh === failed.length
        ? t('overview.failed.new', { count: runs })
        : t('overview.failed.some', { count: runs, fresh });

  /** The logins that answer but keep no record of failures. */
  const unrecorded = failureCoverage(data)
    .missing.filter(({ reason }) => reason.code === 'summary_capability_missing')
    .flatMap(({ subject }) => data.sources.find((source) => source.id === subject.id) ?? []);

  const { owner, mine } = ownership(data.sources, [
    ...listing.jobs,
    ...(data.recent_failures ?? []),
  ]);
  const lens = { groups: ctx.groups, stale: listing.stale, owner };
  // The reader's own: when somebody else's job starts is no news here.
  const starts = listing.jobs
    .filter(mine)
    .map((item) => expectedStart(item))
    .filter((at) => at != null)
    .map((at) => Date.parse(at));
  const next = starts.length ? Math.min(...starts) : null;
  const own = running.filter((row) => mine('jobs' in row ? row.jobs[0] : row)).length;

  return (
    <Panel
      title={t('nav.jobs')}
      className="home-jobs job-rows"
      actions={
        <a className="link" href={routeHash('jobs')}>
          {t('overview.allJobs')}
        </a>
      }
    >
      {failed.length > 0 && (
        <>
          <h3>
            {joined([
              heading,
              unrecorded.length > 0 && (
                <span className="job-note">
                  {t('overview.unrecorded', {
                    names: listText(unrecorded.map((source) => sourceLabel(ctx.groups, source))),
                  })}
                </span>
              ),
            ])}
          </h3>
          <List label={heading}>
            {failed.slice(0, ROWS).map((jobs) => (
              <FailedRow
                key={jobs[0].id}
                jobs={jobs}
                lens={lens}
                selected={
                  jobs.some((item) => item.id === failure || item.id === job) ||
                  array === `${jobs[0].cluster_id}:${jobs[0].array_id}`
                }
                onOpen={ctx.openJob}
                // A run opens by its id alone; the app gathers its tasks.
                onOpenArray={(id) => ctx.openArray({ id } as JobArray)}
              />
            ))}
            {failed.length > ROWS && (
              <Item
                href="#/jobs?state=failed"
                name={<More>{t('overview.moreFailed', { count: failed.length - ROWS })}</More>}
              />
            )}
          </List>
        </>
      )}
      {(running.length > 0 || waiting > 0) && (
        <>
          {running.length > 0 && (
            <h3>
              {t('overview.running', { count: runningCount })}
              {own > 0 && own < running.length && (
                <NameNote>{t('overview.yours', { count: own })}</NameNote>
              )}
            </h3>
          )}
          <List>
            {running
              .slice(0, ROWS)
              .map((row) =>
                'jobs' in row ? (
                  <RunRow
                    key={row.id}
                    array={row}
                    part="running"
                    lens={lens}
                    selected={array === row.id}
                    onOpen={ctx.openArray}
                  />
                ) : (
                  <JobRow
                    key={row.id}
                    job={row}
                    lens={lens}
                    selected={job === row.id}
                    onOpen={ctx.openJob}
                  />
                ),
              )}
            {running.length > ROWS && (
              <Item
                href="#/jobs?state=running"
                name={<More>{t('overview.moreRunning', { count: running.length - ROWS })}</More>}
              />
            )}
            {waiting > 0 && (
              <Item
                href="#/jobs?state=pending"
                name={<More>{t('overview.queued', { count: waitingCount })}</More>}
                sub={
                  alsoWaiting.length > 0 &&
                  queuedInRuns(
                    alsoWaiting.length,
                    alsoWaiting.reduce((sum, tasks) => sum + tasks, 0),
                  )
                }
                end={next != null && <ClockText>{() => nextStart(next)}</ClockText>}
              />
            )}
          </List>
        </>
      )}
      {!failed.length && !running.length && !waiting && (
        <p className="meta">
          {t(
            !known && logins.length
              ? 'overview.jobs.unknown'
              : unlisted
                ? 'overview.jobs.noneAnswered'
                : // Without every failure list, "nothing failed" is not known.
                  unreported
                  ? 'overview.jobs.idle'
                  : 'overview.jobs.none',
          )}
        </p>
      )}
    </Panel>
  );
}

/** A row that stands for others: it leads to the page that lists them. */
function More({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <span aria-hidden="true"> ›</span>
    </>
  );
}

/** How far off the scheduler's earliest start is, rounded down. */
function nextStart(at: number) {
  const minutes = Math.floor((at - Date.now()) / 60_000);
  if (minutes < 60) return t('overview.next.minutes', { count: Math.max(1, minutes) });
  if (minutes < 1440) return t('overview.next.hours', { count: Math.floor(minutes / 60) });
  return t('overview.next.days', { count: Math.floor(minutes / 1440) });
}
