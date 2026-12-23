import { useClock } from '../ui/clock';
import { useRouteParam } from '../useRouteParam';
import { ClockText } from '../data/ClockText';
import type { ToastAction } from '../layers/Toasts';
import { Fragment, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { History, Search, X } from 'lucide-react';
import type {
  Attention,
  CollectionNode,
  Dashboard,
  DeckEvent,
  DriverInfo,
  FailedJob,
  Health,
  Instance,
  Job,
  Source,
  Tool,
} from '../types';
import type { SourcePreset } from '../forms';
import type { Group } from '../groups';
import { groupLabel, sourceList } from '../groups';
import type { Filter, Page } from '../routes';
import { routeHash } from '../routes';
import type { Locale } from '../i18n';
import { hasLayer } from '../layers/stack';
import { listRows } from '../shortcuts';
import { t } from '../i18n';
import type { PluginProps, WebPlugin } from '../plugins';
import {
  arrayField,
  arrayLabel,
  costThisRun,
  dateTime,
  jobGpuResources,
  money,
  PENDING_STATES,
  relativeTime,
  runDuration,
  runningHours,
} from '../domain';
import type { JobArray } from '../domain';
import { exitCode, failureEnd, failurePeriod, groupFailures, schedulerId } from '../failures';
import type { FailureGroup } from '../failures';
import { jobElapsed, jobReason, jobTime, jobWaiting } from '../jobFacts';
import { Empty, Status } from '../ui';
import { SortHeader } from '../ui/SortHeader';
import type { TableSort } from '../ui/SortHeader';
import { UnmeasuredLinks } from './UnmeasuredLinks';

export type Ctx = {
  actions: CtxActions;
  data: Dashboard;
  groups: Group[];
  demo: boolean;
  readOnly?: boolean;
  remote: boolean;
  /** Display name of the service host in remote mode. */
  serverName: string;
  /** Last dashboard request failed. Retained jobs are only a snapshot. */
  disconnected?: boolean;
  busy: boolean;
  group: Filter;
  setGroup: (group: Filter) => void;
  query: string;
  setQuery: (query: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  attention: Attention[];
  openAttention: (item: Attention) => void;
  /** Dismiss until it changes, snooze, or restore; local to the page in example mode. */
  muteAttention: (
    item: Attention,
    action: 'acknowledge' | 'snooze' | 'clear',
    until?: '1h' | 'tomorrow',
  ) => Promise<void>;
  diagnose: (source: Source) => void;
  health: Health | null;
  locale: Locale;
  pendingLocale?: Locale | null;
  changeLocale: (locale: Locale) => void;
  plugin: PluginProps;
  navigate: (page: Page, group?: Filter) => void;
  /** Web plugins whose server plugin is on (built in or loaded at run time). */
  webPlugins: WebPlugin[];
  /** Descriptions of the installed drivers. */
  drivers: DriverInfo[];
  /** Machines that collect sources for this service over SSH. */
  nodes: CollectionNode[];
  /** Fetch the dashboard, tools and machines again. */
  reload: () => Promise<void>;
  /** Plugins in the Toolbox, on or off. */
  tools: Tool[];
  /** Set until `tools` has arrived once: empty then means unknown, not none. */
  toolsPending?: 'loading' | 'failed';
  /** Switch a tool or save its settings; rejects with the server's message. */
  updateTool: (id: string, body: unknown) => Promise<Tool>;
  /** Open the source form: edit `source`, or add one, optionally of a driver, cluster or kind. */
  configure: (source?: Source, preset?: SourcePreset) => void;
  /** Collect one source now. */
  collect: (source: Source) => Promise<void>;
  collectSource: Ctx['collect'];
  testSource: (
    source: Source,
  ) => Promise<import('../ConnectionChecks').Diagnostic[] | undefined | void>;
  pauseSource: (source: Source) => Promise<void>;
  sourceInFlight: Readonly<Record<string, 'test' | 'collect'>>;
  addInstance: () => void;
  showSSH: () => void;
  openJob: (job: Job) => void;
  openEvent: (event: DeckEvent) => void;
  openArray: (array: JobArray) => void;
  openInstance: (item: Instance) => void;
  copy: import('../copy').Copy;
  notify: (text: string, tone?: 'ok' | 'error', action?: ToastAction) => void;
  backup: () => Promise<void>;
  toggleDemo: () => void;
};

export type CtxActions = Pick<
  Ctx,
  | 'setGroup'
  | 'setQuery'
  | 'openAttention'
  | 'muteAttention'
  | 'diagnose'
  | 'changeLocale'
  | 'navigate'
  | 'reload'
  | 'updateTool'
  | 'configure'
  | 'collect'
  | 'collectSource'
  | 'testSource'
  | 'pauseSource'
  | 'addInstance'
  | 'showSSH'
  | 'openJob'
  | 'openEvent'
  | 'openArray'
  | 'openInstance'
  | 'copy'
  | 'notify'
  | 'backup'
  | 'toggleDemo'
>;

export function SearchBox({
  ctx,
  placeholder,
  maxLength,
}: {
  ctx: Ctx;
  placeholder: string;
  maxLength?: number;
}) {
  const { searchRef, query, setQuery } = ctx;
  return (
    <label className="search">
      <Search size={14} />
      <input
        ref={searchRef}
        maxLength={maxLength}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // Down goes to the list below; Enter opens its row when only one is left.
          if (['ArrowDown', 'Enter'].includes(event.key) && !event.nativeEvent.isComposing) {
            const field = event.currentTarget;
            const rows = listRows().filter(
              (row) => field.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
            );
            if (!rows.length || (event.key === 'Enter' && rows.length > 1)) return;
            event.preventDefault();
            rows[0].focus();
            if (event.key === 'Enter') rows[0].click();
          }
          // Escape empties the field, unless a pane or dialog is open: that closes first and
          // the search stays as it is.
          if (event.key === 'Escape' && query && !hasLayer()) {
            event.stopPropagation();
            setQuery('');
          }
        }}
        // One word in the field; what it searches is its name and tooltip.
        placeholder={t('search.placeholder')}
        aria-label={placeholder}
        title={placeholder}
      />
      {query ? (
        <button className="icon-button" aria-label={t('search.clear')} onClick={() => setQuery('')}>
          <X size={12} />
        </button>
      ) : (
        <kbd>/</kbd>
      )}
    </label>
  );
}

/** A real filter, not a view: one small chip in the toolbar ("All clusters", then each one). */
export function GroupFilter({
  ctx,
  options,
  allLabel,
}: {
  ctx: Ctx;
  options: Group[];
  allLabel: string;
}) {
  if (options.length < 2) return null;
  return (
    <select
      className="chip"
      aria-label={t('filter.byGroup')}
      value={ctx.group}
      onChange={(event) => ctx.setGroup(event.target.value)}
    >
      <option value="all">{allLabel}</option>
      {options.map((item) => (
        <option key={item.key} value={item.key}>
          {item.label}
        </option>
      ))}
    </select>
  );
}

/**
 * Shown instead of "No jobs" while cluster logins have no current job list. `partial`: other
 * logins in view do have one.
 */
export function JobsNotCollected({
  groups,
  missing,
  partial,
}: {
  groups: Group[];
  missing: Source[];
  partial: boolean;
}) {
  return (
    <Empty
      title={partial ? t('jobs.missing.titleSome') : t('jobs.missing.title')}
      text={t('jobs.missing.text', { sources: sourceList(groups, missing) })}
      action={
        <a className="link" href={routeHash('sources')}>
          {t('overview.manageSources')}
        </a>
      }
    />
  );
}

/** The one exception a row may carry: its jobs are the last ones collected, not current. */
export function StaleMark({ at }: { at: string | null | undefined }) {
  return (
    <span className="stale-mark" title={t('cloud.staleSince', { time: relativeTime(at) })}>
      <History size={13} aria-hidden="true" />
      <span className="sr-only">
        <ClockText>{() => t('cloud.staleSince', { time: relativeTime(at) })}</ClockText>
      </span>
    </span>
  );
}

/** "8 × H100": count and model in one cell; a queued job's requested count is muted. */
function GpuCell({
  count,
  type,
  requested,
}: {
  count: ReactNode;
  type?: string | null;
  requested?: boolean;
}) {
  const text = type ? (
    <>
      {count} × {type}
    </>
  ) : (
    count
  );
  if (!requested) return <>{text}</>;
  return (
    <span className="requested" title={t('jobs.gpu.requested')}>
      {text}
      <span className="sr-only"> {t('jobs.gpu.requested')}</span>
    </span>
  );
}

/** Beside a job list that is partly unknown: one mark that names whose jobs are missing. */
export function JobsMissingNote({
  ctx,
  missing,
  staleRows,
  staleCount = 0,
  value,
}: {
  ctx: Ctx;
  missing: Source[];
  staleRows: boolean;
  staleCount?: number;
  /** The partial count that opens the list ("≥ 36"). */
  value?: string | number;
}) {
  const ids = new Set(missing.map((source) => source.id));
  const items = ctx.data.summary.queued_unmeasured.filter((item) => ids.has(item.subject.id));
  return (
    <UnmeasuredLinks
      ctx={ctx}
      value={value}
      items={
        items.length
          ? items
          : missing.map((source) => ({
              subject: { kind: 'source' as const, id: source.id, name: source.name },
              reason: { code: 'summary_source_stale' },
            }))
      }
      label={t('jobs.missing.count', { count: missing.length })}
      note={
        (staleRows || staleCount > 0) &&
        [
          staleRows && t('jobs.missing.stale'),
          staleCount > 0 && t('jobs.lastKnownCount', { count: staleCount }),
        ]
          .filter(Boolean)
          .join(' ')
      }
    />
  );
}

/** Restore the list's focus before its last expansion removes the controls. */
export function MoreJobs({
  list,
  limit,
  setLimit,
}: {
  list: RefObject<HTMLDivElement | null>;
  limit: number;
  setLimit: (next: number) => void;
}) {
  function show(next: number) {
    list.current?.focus({ preventScroll: true });
    setLimit(next);
  }
  return (
    <>
      <button type="button" className="button" onClick={() => show(limit + 50)}>
        {t('jobs.array.showMore')}
      </button>
      <button type="button" className="button" onClick={() => show(Infinity)}>
        {t('jobs.array.showAll')}
      </button>
    </>
  );
}

export function JobsTable({
  jobs,
  groups,
  onOpen,
  onOpenArray,
  compact = false,
  empty,
  stale,
  sort,
}: {
  jobs: (Job | JobArray)[];
  groups: Group[];
  onOpen: (job: Job) => void;
  onOpenArray?: (array: JobArray) => void;
  /** Array elements omit shared facts and use their index as the card title. */
  compact?: boolean;
  empty: ReactNode;
  /** Logins whose job list is not current; their rows are last-known jobs, tagged as such. */
  stale?: Set<string>;
  /** Makes the headers sort the list; without it the jobs stay in the order given. */
  sort?: TableSort<Job | JobArray>;
}) {
  // The open drawer's row is marked, so the list shows which job the panel describes.
  const [openJob] = useRouteParam('job');
  if (!jobs.length) return <>{empty}</>;
  const rows = sort ? sort.rows(jobs) : jobs;
  return (
    <div className="table-wrap">
      <table
        data-detail-list
        className={`table ${compact ? 'array-elements-table' : 'jobs-table'} stack-on-phone meta-on-phone`}
      >
        <thead>
          <tr>
            <SortHeader sort={sort} column="name">
              {t(compact ? 'jobs.array.element' : 'jobs.col.job')}
            </SortHeader>
            {!compact && (
              <>
                <SortHeader sort={sort} column="user" className="panel-hide col-mid">
                  {t('job.user')}
                </SortHeader>
                <SortHeader sort={sort} column="cluster" className="panel-hide col-high">
                  {t('job.cluster')}
                </SortHeader>
                <SortHeader
                  sort={sort}
                  column="queue"
                  className="panel-hide col-low"
                  title={t('jobs.col.clusterQosHint')}
                >
                  {t('job.queue')}
                </SortHeader>
              </>
            )}
            <SortHeader sort={sort} column="gpu" first="desc" className="num">
              GPU
            </SortHeader>
            <SortHeader sort={sort} column="state">
              {t('jobs.col.state')}
            </SortHeader>
            <th>{t('jobs.col.nodeReason')}</th>
            <SortHeader sort={sort} column="time" first="desc" className="num panel-hide">
              {t('jobs.col.timing')}
            </SortHeader>
          </tr>
        </thead>
        <tbody>
          {rows.map((job) => {
            if ('jobs' in job)
              return (
                <ArrayRow
                  key={job.id}
                  array={job}
                  groups={groups}
                  stale={stale}
                  onOpen={onOpenArray}
                />
              );
            const gpu = jobGpuResources(job);
            // The same queued states the job pane and GPU counts recognise (PD, Q, QUEUED …).
            const pending = PENDING_STATES.includes(job.state.toUpperCase());
            const old = !!stale?.has(job.source_id);
            const driver =
              groups.flatMap((group) => group.sources).find((source) => source.id === job.source_id)
                ?.driver ?? '';
            const explanation = pending ? jobReason(job, driver) : null;
            return (
              <tr
                key={job.id}
                data-detail-key="job"
                data-detail-id={job.id}
                className={['clickable', old && 'stale-row', job.id === openJob && 'selected']
                  .filter(Boolean)
                  .join(' ')}
                tabIndex={0}
                onClick={() => onOpen(job)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') onOpen(job);
                }}
              >
                <td>
                  <strong
                    className={compact ? 'mono' : 'truncate'}
                    title={compact ? undefined : job.name}
                  >
                    {compact ? (job.array_index ?? '—') : job.name}
                  </strong>
                </td>
                {!compact && (
                  <>
                    <td className="panel-hide col-mid" data-label={t('job.user')}>
                      {job.user || '—'}
                    </td>
                    <td className="panel-hide col-high" data-label={t('job.cluster')}>
                      {groupLabel(groups, job.cluster_id)}
                    </td>
                    <td className="panel-hide col-low" data-label={t('job.queue')}>
                      {job.qos || '—'}
                    </td>
                  </>
                )}
                <td className="num" data-label="GPU">
                  <GpuCell
                    count={(pending ? gpu.requested : gpu.allocated) ?? '—'}
                    type={compact ? null : job.gpu_type}
                    requested={pending}
                  />
                </td>
                <td data-label={t('jobs.col.state')}>
                  <Status state={job.state} />
                  {old && <StaleMark at={job.observed_at} />}
                </td>
                <td
                  className={pending ? 'fill reason' : 'fill'}
                  data-label={t('jobs.col.nodeReason')}
                >
                  {/* What, not why: a short reason label; the sentence is in the job's pane. */}
                  <span className="clamp">
                    {pending ? (explanation?.label ?? t('job.short.waiting')) : job.node || '—'}
                  </span>
                </td>
                <td className="num panel-hide" data-label={t('jobs.col.timing')}>
                  {pending ? jobWaiting(job) : jobElapsed(job.elapsed)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ArrayRow({
  array,
  groups,
  stale,
  onOpen,
}: {
  array: JobArray;
  groups: Group[];
  stale?: Set<string>;
  onOpen?: (array: JobArray) => void;
}) {
  const [openArray] = useRouteParam('array');
  const old = array.jobs.some((job) => stale?.has(job.source_id));
  const observed = array.jobs.some((job) => !job.observed_at)
    ? null
    : array.jobs.map((job) => job.observed_at!).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const reason = array.pendingReasons[0];
  const user = arrayField(array.jobs, 'user');
  const types = [...new Set(array.jobs.map((job) => job.gpu_type || ''))];
  const gpuType = types.length === 1 ? types[0] : null;
  const queued = !array.running && array.pending > 0;
  const unknownGpus =
    array.unknownGpus > 0 ? t('jobs.array.unknownGpus', { count: array.unknownGpus }) : undefined;
  const driver =
    groups.flatMap((group) => group.sources).find((source) => source.id === reason?.source_id)
      ?.driver ?? '';
  return (
    <tr
      className={['clickable array-row', old && 'stale-row', array.id === openArray && 'selected']
        .filter(Boolean)
        .join(' ')}
      data-detail-key="array"
      data-detail-id={array.id}
      tabIndex={0}
      onClick={() => onOpen?.(array)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen?.(array);
      }}
    >
      <td>
        <strong className="truncate" title={`${array.name} ${arrayLabel(array.array_id)}`}>
          {array.name}
        </strong>
      </td>
      <td className="panel-hide col-mid" data-label={t('job.user')}>
        {user.mixed ? t('jobs.array.mixed') : user.value || '—'}
      </td>
      <td className="panel-hide col-high" data-label={t('job.cluster')}>
        {groupLabel(groups, array.cluster_id)}
      </td>
      <td className="panel-hide col-low" data-label={t('job.queue')}>
        {array.qosMixed ? t('jobs.array.mixed') : array.qos || '—'}
      </td>
      <td className="num" data-label="GPU">
        <span title={unknownGpus}>
          <GpuCell
            count={queued ? array.requestedGpus : array.heldGpus}
            type={gpuType}
            requested={queued}
          />
        </span>
        {unknownGpus && <span className="sr-only">, {unknownGpus}</span>}
      </td>
      <td data-label={t('jobs.col.state')}>
        {/* One short summary; the per-state counts are in the array's pane. */}
        <span className="array-states">
          {array.running > 0
            ? t('jobs.array.summary', { count: array.jobs.length, running: array.running })
            : array.pending > 0
              ? t('jobs.array.summaryQueued', { count: array.jobs.length, pending: array.pending })
              : t('jobs.array.total', { count: array.jobs.length })}
        </span>
        {old && <StaleMark at={observed} />}
      </td>
      <td
        className={reason || array.pending ? 'fill reason' : 'fill'}
        data-label={t('jobs.col.nodeReason')}
      >
        <span className="clamp">
          {reason
            ? (jobReason(reason, driver)?.label ?? t('job.short.waiting'))
            : array.pending
              ? t('job.short.waiting')
              : '—'}
        </span>
      </td>
      <td className="num panel-hide phone-hide" data-label={t('jobs.col.timing')}>
        —
      </td>
    </tr>
  );
}

export function FailuresTable({
  jobs,
  groups,
  onOpen,
}: {
  jobs: FailedJob[];
  groups: Group[];
  onOpen?: (job: Job) => void;
}) {
  // One cause is one row. The open drawer's row is marked; a folded group that holds it opens.
  const [linked] = useRouteParam('failure');
  const rows = groupFailures(jobs);
  const holder =
    rows.find(
      (row): row is FailureGroup => 'jobs' in row && row.jobs.some((job) => job.id === linked),
    )?.id ?? null;
  const [open, setOpen] = useState<string[]>([]);
  const [held, setHeld] = useState<string | null>(null);
  if (holder !== held) {
    setHeld(holder);
    if (holder && !open.includes(holder)) setOpen([...open, holder]);
  }
  return (
    <div className="table-wrap">
      <table data-detail-list className="table stack-on-phone meta-on-phone">
        <thead>
          <tr>
            <th>{t('jobs.col.job')}</th>
            {/* Beside an open pane the row keeps its name, result and time, as the job list does. */}
            <th className="panel-hide col-mid">{t('job.user')}</th>
            <th className="panel-hide col-high">{t('job.cluster')}</th>
            <th className="panel-hide col-low" title={t('jobs.col.clusterQosHint')}>
              {t('job.queue')}
            </th>
            <th>{t('jobs.col.result')}</th>
            <th>{t('jobs.col.exitCode')}</th>
            <th>{t('jobs.col.ended')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (!('jobs' in row))
              return (
                <FailureRow
                  key={row.id}
                  job={row}
                  groups={groups}
                  selected={row.id === linked}
                  onOpen={onOpen}
                />
              );
            const [latest] = row.jobs;
            const expanded = open.includes(row.id);
            const user = arrayField(row.jobs, 'user');
            const qos = arrayField(row.jobs, 'qos');
            const toggle = () =>
              setOpen(expanded ? open.filter((id) => id !== row.id) : [...open, row.id]);
            return (
              <Fragment key={row.id}>
                <tr
                  className="clickable fold-row"
                  // Folded, the row stands for these, in this order, to the pane's previous and next.
                  data-detail-members={
                    expanded ? undefined : JSON.stringify(row.jobs.map((job) => job.id))
                  }
                  tabIndex={0}
                  aria-expanded={expanded}
                  onClick={toggle}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') toggle();
                  }}
                >
                  <td>
                    <span className="with-mark">
                      <strong className="truncate" title={latest.name}>
                        {latest.name}
                      </strong>
                      <span
                        className="count"
                        title={t('jobs.failures.same', { count: row.jobs.length })}
                      >
                        {t('jobs.failures.times', { count: row.jobs.length })}
                      </span>
                    </span>
                  </td>
                  <td className="panel-hide col-mid" data-label={t('job.user')}>
                    {user.mixed ? t('jobs.array.mixed') : user.value || '—'}
                  </td>
                  <td className="panel-hide col-high" data-label={t('job.cluster')}>
                    {groupLabel(groups, latest.cluster_id)}
                  </td>
                  <td className="panel-hide col-low" data-label={t('job.queue')}>
                    {qos.mixed ? t('jobs.array.mixed') : qos.value || '—'}
                  </td>
                  <td data-label={t('jobs.col.result')}>
                    <Status state={latest.state} />
                  </td>
                  <td title={exitCode(latest).title} data-label={t('jobs.col.exitCode')}>
                    {exitCode(latest).text ?? '—'}
                  </td>
                  {/* The latest end, like any other row; the whole period is the tooltip. */}
                  <td title={failurePeriod(row)} data-label={t('jobs.col.ended')}>
                    <ClockText>{() => failureEnd(latest)}</ClockText>
                  </td>
                </tr>
                {expanded &&
                  row.jobs.map((job) => (
                    <FailureRow
                      key={job.id}
                      job={job}
                      groups={groups}
                      selected={job.id === linked}
                      onOpen={onOpen}
                      member={{ user: user.mixed, qos: qos.mixed }}
                    />
                  ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * One failed job. Under its group's row (`member`) it is the scheduler's id and the end time:
 * what that row already says for all of them is left out, and the user and queue are named
 * only where they differ within the group.
 */
function FailureRow({
  job,
  groups,
  selected,
  onOpen,
  member,
}: {
  job: FailedJob;
  groups: Group[];
  selected: boolean;
  onOpen?: (job: Job) => void;
  member?: { user: boolean; qos: boolean };
}) {
  const said = { user: !!member && !member.user, qos: !!member && !member.qos, rest: !!member };
  const cell = (names: string, hidden: boolean) =>
    [names, hidden && 'no-value'].filter(Boolean).join(' ') || undefined;
  return (
    <tr
      data-detail-key={onOpen ? 'failure' : undefined}
      data-detail-id={job.id}
      className={cell(
        [onOpen && 'clickable', member && 'fold-member', selected && 'selected']
          .filter(Boolean)
          .join(' '),
        false,
      )}
      tabIndex={onOpen ? 0 : undefined}
      onClick={() => onOpen?.(job)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen?.(job);
      }}
    >
      <td>
        {member ? (
          <strong className="mono">{schedulerId(job) ?? job.id}</strong>
        ) : (
          <strong className="truncate" title={job.name}>
            {job.name}
          </strong>
        )}
      </td>
      <td className={cell('panel-hide col-mid', said.user)} data-label={t('job.user')}>
        {!said.user && (job.user || '—')}
      </td>
      <td className={cell('panel-hide col-high', said.rest)} data-label={t('job.cluster')}>
        {!said.rest && groupLabel(groups, job.cluster_id)}
      </td>
      <td className={cell('panel-hide col-low', said.qos)} data-label={t('job.queue')}>
        {!said.qos && (job.qos || '—')}
      </td>
      <td className={cell('', said.rest)} data-label={t('jobs.col.result')}>
        {!said.rest && <Status state={job.state} />}
      </td>
      {/* "exit 1" or "signal 9"; the scheduler's raw code is the tooltip. */}
      <td
        className={cell('', said.rest)}
        title={said.rest ? undefined : exitCode(job).title}
        data-label={t('jobs.col.exitCode')}
      >
        {!said.rest && (exitCode(job).text ?? '—')}
      </td>
      <td title={jobTime(job.ended_at || job.end)} data-label={t('jobs.col.ended')}>
        <ClockText>{() => failureEnd(job)}</ClockText>
      </td>
    </tr>
  );
}

/** The full estimate and its qualifications in the instance drawer. */
export function InstanceRunCost({ item, source }: { item: Instance; source?: Source }) {
  useClock();
  const run = runningHours(item, source);
  const cost = costThisRun(item, source);
  if (!run) return <>—</>;
  return (
    <>
      <span className="sub">
        {t(run.origin === 'provider' ? 'cost.runningFor' : 'cost.observedFor', {
          duration: runDuration(run.hours),
        })}
      </span>
      <span className="sub">
        {cost == null ? '—' : t('cost.estimate', { cost: money(cost, item.currency) })}
      </span>
      {run.asOf && <span className="sub">{t('cost.asOf', { time: dateTime(run.asOf) })}</span>}
      {cost != null && <span className="sub">{t('cost.excludes')}</span>}
    </>
  );
}

/** Scheduler-managed hosts remain inspectable, but are counted with their cluster. */
export function MachineNodeNote({ item }: { item: Instance }) {
  return item.same_node ? (
    <span className="sub">
      {t('instance.sameNode', { node: item.same_node.name, cluster: item.same_node.cluster_name })}
    </span>
  ) : null;
}
