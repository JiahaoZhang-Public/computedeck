import { useEffect, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import {
  findView,
  hasMissingLogin,
  jobMatcher,
  soughtAccount,
  jobScope,
  useJobViews,
  viewLink,
  type JobView,
} from '../jobViews';
import { JobViewEditor } from './JobViewEditor';
import { useRouteParam } from '../useRouteParam';
import { historyHash, latestAt, recordStart, shortDay, useEndedJobs } from '../record';
import { groupLabel, sourceLabel } from '../groups';
import { listText, t } from '../i18n';
import type { MessageKey } from '../i18n';
import {
  clustersUnread,
  groupArrays,
  jobsMissing,
  listedJobs,
  partialCount,
  runKey,
  uniqueJobs,
} from '../domain';
import type { JobArray } from '../domain';
import { failureCoverage, failuresByName } from '../failures';
import { taskRanges } from '../jobCommands';
import { jobSortValues, ownership, paused, queuedInRuns, soonestFirst } from '../jobFacts';
import type { FailedJob, Job } from '../types';
import { Chips, Empty, Panel } from '../ui';
import { List } from '../ui/board';
import { useSort } from '../ui/SortHeader';
import { formatSort, parseSort } from '../ui/sort';
import { FailedRow, JobRow, RunRow } from './JobRows';
import type { Lens, RunPart } from './JobRows';
import { LazyMenuButton } from './LazyMenu';
import { closeLayer, openLayer } from '../layers/routes';
import { routeHash } from '../routes';
import { PartialNote, silent } from './PartialNote';
import type { Ctx } from './shared';
import { useSteadyRow } from './steadyRow';
import { ClustersPaused, NotConnected, Unread } from './SetupGuide';
import { JobsNotCollected, SearchBox } from './shared';
import './job-list.css';

/** The part of the list a job stands in; `old`: its login gave no current list. */
type Part = RunPart | 'old';
const TABS = ['all', 'running', 'pending', 'paused', 'failed'] as const;
type Tab = (typeof TABS)[number];
/** The orders the menu offers; a link may ask for any column the list knows. */
const ORDERS = [
  ['', 'jobs.sort.default'],
  ['name', 'jobs.sort.name'],
  ['-gpu', 'jobs.sort.gpu'],
] as const;
/** The note's words for the order chosen: whole sentences for the menu's own, so Chinese reads. */
const SORTED: Partial<Record<string, MessageKey>> = {
  name: 'jobs.sorted.name',
  gpu: 'jobs.sorted.gpu',
  ends: 'jobs.sorted.ends',
};
const COLUMN_NAMES = {
  name: 'jobs.col.job',
  user: 'job.user',
  cluster: 'job.cluster',
  queue: 'job.queue',
  gpu: 'jobs.col.gpu',
  state: 'jobs.col.state',
  time: 'jobs.col.timing',
  ends: 'jobs.col.timing',
} as const;

/**
 * How much the toolbar has room for. Below 28rem the cluster filter moves into the menu, so that
 * search keeps room for a word; below 14rem (large text) "Mine" goes there too. Where the line
 * cannot hold them all, search and the filters take the next one.
 */
function useRoom() {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<'cramped' | 'narrow' | 'all'>('all');
  useEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const width = entry.contentRect.width / rem;
      setRoom(width < 14 ? 'cramped' : width < 28 ? 'narrow' : 'all');
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, room] as const;
}

/** For whoever asked the search how to be told when a job ends: where the button for it is. */
function RemindHow({ ctx }: { ctx: Ctx }) {
  const { running_ids, pending_ids, missing_source_ids } = ctx.data.summary.jobs;
  // Only a job that runs or waits has the button.
  if (running_ids.length || pending_ids.length) {
    const label = t(running_ids.length ? 'watch.job' : 'watch.queued');
    return <p>{t('jobs.remind', { button: label })}</p>;
  }
  return (
    <p>
      {/* With a list that was not read, whether a job runs is not known. */}
      {!missing_source_ids.length && t('jobs.noneNow')}{' '}
      {t('jobs.remindRule', { rule: t('notify.tell.finished') })}{' '}
      <a className="link" href={`${routeHash('notify')}?rule=finished`}>
        {t('toolbox.open', { name: t('nav.notify') })}
      </a>
    </p>
  );
}

export function JobsPage({ ctx }: { ctx: Ctx }) {
  const [remind] = useRouteParam('remind');
  return (
    <>
      {remind && !ctx.readOnly && <RemindHow ctx={ctx} />}
      <JobsBody ctx={ctx} />
    </>
  );
}

function JobsBody({ ctx }: { ctx: Ctx }) {
  // With no cluster to read from there is nothing to filter, sort or count.
  const clusters = ctx.data.sources.filter((source) => source.kind === 'cluster');
  if (!clusters.length)
    return <NotConnected ctx={ctx} title={t('setup.none')} text={t('setup.none.jobs')} />;
  if (!clusters.some((source) => source.enabled)) return <ClustersPaused />;
  if (clustersUnread(ctx.data)) return <Unread ctx={ctx} />;
  return <JobsLive ctx={ctx} />;
}

function JobsLive({ ctx }: { ctx: Ctx }) {
  const { data, group, query, groups } = ctx;
  const [viewName] = useRouteParam('view');
  const { views, save } = useJobViews(ctx);
  const view = findView(views, viewName);
  const { jobs: listed, stale } = listedJobs(data);
  const recent = data.recent_failures ?? [];
  const known = [...listed, ...recent];
  const scope = view && jobScope(view.scope, groups, data.sources, known);
  // The view dialog has its own history entry: Back closes it and stays on the page.
  const [editing] = useRouteParam('editor');
  const closeEditor = () => closeLayer(['editor']);
  const [requestedTab, setTab] = useRouteParam('state', 'all');
  const tab = TABS.find((item) => item === requestedTab) ?? 'all';
  const values = jobSortValues(groups);
  const sort = useSort('sort', values);
  const [mineParam, setMine] = useRouteParam('mine');
  const [openJob] = useRouteParam('job');
  const [openFailure] = useRouteParam('failure');
  const [openArray] = useRouteParam('array');
  const [bar, room] = useRoom();
  const steady = useSteadyRow();
  const clusters = groups.filter(
    (item) => item.kind === 'cluster' && (!scope || item.sources.some(scope.source)),
  );
  const inView = (clusterId: string) => group === 'all' || clusterId === group;
  const viewLogins = data.sources.filter(
    (source) => source.enabled && source.kind === 'cluster' && (!scope || scope.source(source)),
  );
  const owners = ownership(data.sources, known);
  // A view that keeps to the reader's own jobs says so in its summary; it has no button.
  const viewMine = view?.scope.kind === 'filter' && !!view.scope.mine;
  const mine = !viewMine && mineParam === '1' && owners.others;
  // As in a view: somebody else's login going quiet takes nothing from the reader's own jobs.
  const logins = viewLogins.filter(
    ({ cluster_id, username }) =>
      inView(cluster_id) && (!mine || owners.mine({ user: username ?? '', cluster_id })),
  );
  const missing = jobsMissing(data).filter((source) => logins.includes(source));
  const missingLogin = !!view && hasMissingLogin(view.scope, viewLogins);
  const collected = logins.some((source) => !missing.includes(source));
  const found = jobMatcher(query, groups, known);
  // What nothing listed answers may have ended: History is asked.
  const record = useEndedJobs(known.some(found) ? '' : query, ctx.demo, group);
  const inScope = (job: Job) =>
    inView(job.cluster_id) &&
    (!scope || scope.job(job)) &&
    (!mine || owners.mine(job)) &&
    found(job);
  const scoped = listed.filter(inScope);
  const runningIds = new Set(data.summary.jobs.running_ids);
  const pendingIds = new Set(data.summary.jobs.pending_ids);
  const pausedIds = new Set(listed.filter(paused).map((job) => job.id));
  const covered = (data.failure_history_sources ?? []).filter((id) =>
    logins.some((source) => source.id === id),
  );
  // Each name or run once, in the order chosen for the page; else the latest first.
  const failed = new Map<Job | JobArray, FailedJob[]>(
    failuresByName(recent.filter(inScope)).map((jobs) => [jobs[0], jobs]),
  );
  const failures = sort.rows([...failed.keys()]).map((job) => failed.get(job)!);
  const summary = group === 'all' ? data.summary : data.summary.groups[group];
  const narrowed = !!(query || scope || mine);
  const partial = missing.length || Number(missingLogin);
  // With no login read, what was last known is listed but is no count of anything.
  // Under a filter it counts what matches, 0 too, so the search box beside it stays in place.
  // What is listed is counted as it is: that more may exist is said once, above the list.
  const figure = (found: number, incomplete = partial) =>
    incomplete && !((found || narrowed) && collected) ? undefined : found;
  // Failure records are partial while some login in view does not provide them.
  const unrecorded = failureCoverage(data).missing.filter(({ subject }) =>
    logins.some((source) => source.id === subject.id),
  );
  // Without any source of failure records the number of failures is unknown, so none is shown.
  const failureCount = covered.length
    ? figure(failures.length, unrecorded.length || (view && missingLogin) ? 1 : 0)
    : undefined;
  // A locally saved link must never silently broaden to all jobs on a different device.
  if (viewName && !view)
    return (
      <Empty
        title={t('views.unavailable')}
        action={
          <a className="button" href="#/jobs">
            {t('views.all')}
          </a>
        }
      />
    );

  // Under "Mine" every row would say the same name.
  const lens: Lens = {
    groups,
    stale,
    owner: mine ? () => null : owners.owner,
    account: soughtAccount(query),
  };
  const has = (row: Job | JobArray, ids: Set<string>) =>
    'jobs' in row ? row.jobs.some((job) => ids.has(job.id)) : ids.has(row.id);
  // A run that the search or the view cut: its rows stand for the tasks that are left, and open them.
  const everything = uniqueJobs(known);
  const cut = new Set(everything.filter((job) => !inScope(job)).map(runKey));
  const some = (jobs: Job[]) => {
    const run = runKey(jobs[0]);
    if (!run || !cut.has(run)) return undefined;
    const ranges = taskRanges(jobs.map((job) => job.array_index));
    if (!ranges) return undefined;
    return { id: `${run}~${ranges}`, of: everything.filter((job) => runKey(job) === run).length };
  };
  const rows = sort.current ? sort.rows(groupArrays(scoped)) : soonestFirst(groupArrays(scoped));
  // One row for what was submitted once: a run stands where the furthest of its tasks are, and
  // its row says how many there are of each kind. What a silent login had stands apart.
  const partOf = (row: Job | JobArray): Part =>
    stale.has(('jobs' in row ? row.jobs[0] : row).source_id)
      ? 'old'
      : has(row, runningIds)
        ? 'running'
        : has(row, pendingIds)
          ? 'pending'
          : has(row, pausedIds)
            ? 'paused'
            : 'other';
  const partRows = (part: Part) => rows.filter((row) => partOf(row) === part);
  // A tab only for what stands under it: a run with tasks running or queued stands with those.
  // Asked of the whole list too, so that the tab keeps its place under a filter.
  const anyPaused = [...groupArrays(listed), ...rows].some((row) => partOf(row) === 'paused');
  // A job is what was submitted, a run being one, and it counts once, with what runs. The tasks
  // of it that wait are listed under what is queued, with a heading of their own.
  const alsoQueued = partRows('running').filter(
    (row): row is JobArray => 'jobs' in row && has(row, pendingIds),
  );
  const size = {
    running: partRows('running').length,
    pending: partRows('pending').length,
    paused: partRows('paused').length,
  };
  // All counts what the tab lists, a run with failed tasks and others once.
  const submitted = new Set([
    ...rows.map((row) => row.id),
    ...failures.map(([job]) => (job.array_id ? `${job.cluster_id}:${job.array_id}` : job.id)),
  ]);
  const counts = {
    running: figure(size.running),
    // Where only tasks of running arrays wait, those arrays are what the tab lists.
    pending: figure(size.pending || alsoQueued.length),
    paused: figure(size.paused),
  };
  /** How many the chosen tab lists. */
  const matching =
    { all: submitted.size, failed: failures.length, ...size }[tab] +
    (tab === 'pending' ? alsoQueued.length : 0);
  const rowsOf = (part: Part, of = partRows(part)) =>
    of.map((row) => {
      if (!('jobs' in row))
        return (
          <JobRow
            key={row.id}
            job={row}
            lens={lens}
            selected={row.id === openJob}
            onOpen={ctx.openJob}
          />
        );
      const left = some(row.jobs);
      const array = left ? { ...row, id: left.id } : row;
      return (
        <RunRow
          key={row.id}
          array={array}
          of={left?.of}
          part={part === 'old' ? 'other' : part}
          lens={lens}
          selected={array.id === openArray}
          onOpen={ctx.openArray}
        />
      );
    });
  const failedRows = failures.map((jobs) => {
    const left = some(jobs);
    const run = left?.id ?? runKey(jobs[0]);
    return (
      <FailedRow
        key={jobs[0].id}
        jobs={jobs}
        run={run}
        of={left?.of}
        lens={lens}
        selected={
          jobs.some((job) => job.id === openFailure || job.id === openJob) || openArray === run
        }
        onOpen={ctx.openJob}
        // A run opens by its id alone; the app gathers its tasks.
        onOpenArray={(id) => ctx.openArray({ id } as JobArray)}
      />
    );
  });
  const listGroup = (
    title: string,
    total: string | undefined,
    items: ReactNode[],
    more: ReactNode[] = [],
    notes: (string | undefined)[] = [],
  ) =>
    items.length + more.length > 0 && (
      <Panel title={title || undefined} count={total} className="job-rows">
        {items.length > 0 && <List label={title || undefined}>{items}</List>}
        {more.length > 0 && (
          <>
            <h3>{t('jobs.group.alsoQueued')}</h3>
            <List label={t('jobs.group.alsoQueued')}>{more}</List>
          </>
        )}
        {notes.filter(Boolean).map((note) => (
          <p key={note} className="meta">
            {note}
          </p>
        ))}
      </Panel>
    );
  /** A heading's figure with what it counts. */
  const counted = (value: number | string | undefined) =>
    value === undefined ? undefined : t('jobs.count', { count: value });
  const sections = {
    failed: listGroup(
      t('jobs.group.failed'),
      tab === 'all' ? counted(failureCount) : undefined,
      failedRows,
    ),
    running: listGroup(
      tab === 'all' ? t('status.RUNNING') : '',
      tab === 'all' ? counted(counts.running) : undefined,
      rowsOf('running'),
    ),
    pending: listGroup(
      // The Overview's figure for queued GPUs leads here, so it is here too.
      tab === 'all'
        ? t('status.PENDING')
        : !narrowed && summary?.known_requested
          ? t('jobs.gpusAsked', {
              count: partialCount(summary.requested, summary.known_requested),
            })
          : '',
      tab === 'all' ? counted(counts.pending) : undefined,
      rowsOf('pending'),
      tab === 'pending' ? rowsOf('pending', alsoQueued) : [],
      [
        tab === 'all' && alsoQueued.length
          ? queuedInRuns(
              alsoQueued.length,
              alsoQueued.flatMap((row) => row.jobs).filter((job) => pendingIds.has(job.id)).length,
            )
          : undefined,
        // The queue of a cluster is longer than this list.
        t('jobs.others'),
      ],
    ),
    paused: listGroup(
      t('jobs.tab.paused'),
      tab === 'all' ? counted(counts.paused) : undefined,
      rowsOf('paused'),
    ),
    other: listGroup(t('jobs.group.other'), undefined, rowsOf('other')),
    old: listGroup(t('jobs.noList'), counted(partRows('old').length), rowsOf('old')),
  };
  const since = recordStart(data.record_since);
  /** Whether History has what the search did not find here. */
  const inHistory = record.asking
    ? t('search.looking')
    : record.events.length
      ? t('jobs.search.inHistory', { date: shortDay(latestAt(record.events)) })
      : record.none && since
        ? t('search.notInHistory', { date: since })
        : record.failed
          ? t('activity.error')
          : '';
  /** What stands where the rows would be: the reason there are none. */
  const nothing = () => {
    if (query)
      return (
        <Empty
          title={t(record.events.length ? 'jobs.empty.current' : 'jobs.empty.query')}
          text={inHistory}
          action={
            <div className="row-actions">
              {record.events.length > 0 && (
                <a className="button primary" href={historyHash(query, group)}>
                  {t('jobs.search.showHistory')}
                </a>
              )}
              <button className="button" onClick={() => ctx.setQuery('')}>
                {t('search.clear')}
              </button>
            </div>
          }
        />
      );
    if (tab === 'failed')
      return (
        <Empty
          title={covered.length ? t('jobs.failures.none') : t('jobs.failures.unavailable')}
          text={covered.length ? undefined : t('jobs.failures.unavailableHint')}
        />
      );
    if (missing.length)
      return <JobsNotCollected groups={groups} missing={missing} partial={collected} />;
    if (view) return <Empty title={t('views.noMatches')} />;
    if (tab !== 'all') return <Empty title={t(`jobs.empty.${tab}`)} />;
    return (
      <Empty title={t('jobs.empty')} text={listed.length ? t('jobs.empty.filtered') : undefined} />
    );
  };

  const order = formatSort(sort.current);
  const clusterChoices = [{ key: 'all', label: t('jobs.allClusters') }, ...clusters];
  const hasClusterChoice = clusters.length > 1 || (!!view && group !== 'all');
  // Where the line cannot hold them, the filters not in use are in the menu instead.
  const clusterInMenu = room !== 'all' && hasClusterChoice && group === 'all';
  const mineInMenu = room === 'cramped' && owners.others && !viewMine && !mine;
  const viewsSection = t('jobs.menu.views');
  const menu = [
    ...(mineInMenu
      ? [
          {
            id: 'mine',
            label: t('jobs.mine'),
            role: 'menuitemcheckbox' as const,
            checked: false,
            action: () => setMine('1'),
          },
        ]
      : []),
    ...(clusterInMenu
      ? clusterChoices.map((item) => ({
          id: `cluster ${item.key}`,
          label: item.label,
          role: 'menuitemradio' as const,
          checked: group === item.key,
          action: () => ctx.setGroup(item.key),
          section: t('job.cluster'),
        }))
      : []),
    ...(tab === 'failed'
      ? []
      : ORDERS.map(([value, label]) => ({
          id: `sort ${value}`,
          label: t(label),
          role: 'menuitemradio' as const,
          checked: order === value,
          action: () => sort.set(parseSort(value, Object.keys(values))),
          section: t('jobs.menu.sort'),
        }))),
    ...(views.length
      ? [
          { name: '', label: t('views.all'), href: '#/jobs' },
          ...views.map((item) => ({ name: item.name, label: item.name, href: viewLink(item) })),
        ].map((item) => ({
          id: `view ${item.name}`,
          label: item.label,
          role: 'menuitemradio' as const,
          // "All jobs" is where nothing is chosen or typed.
          checked: item.name ? view?.name === item.name : !view && !narrowed && tab === 'all',
          action: () => {
            window.location.hash = item.href;
          },
          section: viewsSection,
        }))
      : []),
    {
      id: 'save',
      label: t(view ? 'views.edit' : 'views.save'),
      action: () => openLayer({ editor: '1' }),
      section: viewsSection,
    },
  ];
  const source = view?.scope.kind === 'prefix' ? logins[0] : undefined;
  return (
    <div className="jobs-page" data-step-all {...steady}>
      {editing && (
        <JobViewEditor
          ctx={ctx}
          state={tab}
          view={view}
          views={views}
          close={closeEditor}
          save={(next: JobView[], selected?: JobView) => {
            if (!save(next)) return false;
            if (selected && !view) ctx.notify(t('views.saved', { name: selected.name }));
            const to = selected ? viewLink(selected) : '#/jobs';
            // The dialog's history entry becomes the view's, so Back does not open it again.
            if (to === window.history.state?.layerBase) closeEditor();
            else {
              window.history.replaceState(null, '', to);
              window.dispatchEvent(new HashChangeEvent('hashchange'));
            }
            return true;
          }}
        />
      )}
      <div className="toolbar jobs-bar" ref={bar}>
        {/* What runs, waits and is paused adds up to what there is now; failures stand apart. */}
        <Chips<Tab>
          label={t('jobs.tabs')}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: t('jobs.tab.active') },
            { value: 'running', label: t('status.RUNNING'), count: counts.running },
            { value: 'pending', label: t('status.PENDING'), count: counts.pending },
            // It keeps its place at zero under a filter, so that Failed does not move.
            ...(anyPaused || tab === 'paused'
              ? [{ value: 'paused' as const, label: t('jobs.tab.paused'), count: counts.paused }]
              : []),
            { value: 'failed', label: t('jobs.tab.failed'), count: failureCount },
          ]}
        />
        {/* One group, so that where the line is too short they move down together. */}
        <div className="jobs-find">
          <SearchBox ctx={ctx} placeholder={t('jobs.search')} />
          {hasClusterChoice && !clusterInMenu && (
            <select
              value={group}
              onChange={(event) => ctx.setGroup(event.target.value)}
              aria-label={t('jobs.byCluster')}
            >
              {clusterChoices.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
          {owners.others && !viewMine && !mineInMenu && (
            <button
              type="button"
              className="button"
              aria-pressed={mine}
              onClick={() => setMine(mine ? '' : '1')}
            >
              {t('jobs.mine')}
            </button>
          )}
          <LazyMenuButton className="icon-button" aria-label={t('jobs.more')} items={menu}>
            <Ellipsis size={18} aria-hidden="true" />
          </LazyMenuButton>
        </div>
      </div>
      {tab === 'failed' ? (
        covered.length > 0 &&
        unrecorded.length > 0 && (
          <p className="partial-note">
            <a href="#/sources">
              {t('jobs.unrecorded', {
                names: listText(
                  unrecorded.map(({ subject }) =>
                    sourceLabel(
                      groups,
                      logins.find((source) => source.id === subject.id)!,
                    ),
                  ),
                ),
              })}
            </a>
          </p>
        )
      ) : (
        <PartialNote
          ctx={ctx}
          hint={t('partial.jobs')}
          items={[
            ...missing.map(silent),
            // "All" lists the failures too.
            ...(tab === 'all' && covered.length ? unrecorded : []),
          ]}
        />
      )}
      {(view || sort.current) && (
        <p className="meta toolbar">
          {view && (
            <>
              <span>
                {[
                  view.name,
                  ...(view.scope.kind === 'prefix'
                    ? [
                        source ? sourceLabel(groups, source) : view.scope.source,
                        view.scope.prefix + '…',
                      ]
                    : view.scope.kind === 'selection'
                      ? [t('views.selectedCount', { count: view.scope.members.length })]
                      : [
                          view.scope.group === 'all'
                            ? t('jobs.allClusters')
                            : groupLabel(groups, view.scope.group),
                          view.scope.query,
                          view.scope.mine && t('jobs.mine'),
                        ]),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <a className="link" href="#/jobs">
                {t('views.all')}
              </a>
            </>
          )}
          {sort.current && (
            <>
              <span>
                {SORTED[sort.current.column]
                  ? t(SORTED[sort.current.column]!)
                  : t('jobs.sortedBy', {
                      column: t(COLUMN_NAMES[sort.current.column as keyof typeof COLUMN_NAMES]),
                    })}
              </span>
              <button type="button" className="link" onClick={() => sort.set(null)}>
                {t('jobs.sort.reset')}
              </button>
            </>
          )}
        </p>
      )}
      {missingLogin && (
        <p className="panel-note" role="status">
          {t('views.missingLogin')}
        </p>
      )}
      <p className="sr-only" role="status">
        {(narrowed || group !== 'all' || tab !== 'all') &&
          (matching
            ? t('jobs.count', { count: matching })
            : (!record.asking && inHistory) || t('jobs.empty.query'))}
      </p>
      {(tab === 'all' || tab === 'failed') && sections.failed}
      {(tab === 'all' || tab === 'running') && sections.running}
      {(tab === 'all' || tab === 'pending') && sections.pending}
      {(tab === 'all' || tab === 'paused') && sections.paused}
      {tab === 'all' && sections.other}
      {tab === 'all' && sections.old}
      {!matching && <Panel>{nothing()}</Panel>}
    </div>
  );
}
