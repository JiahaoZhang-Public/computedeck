import { ClockText } from '../data/ClockText';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useVisibleInterval } from '../useVisibleInterval';
import type { DeckEvent } from '../types';
import { api } from '../api';
import { formatMessage, listText, localized, t } from '../i18n';
import { dateTime, duration, formatDate, money } from '../format';
import {
  activityEvents,
  activityJob,
  activityTime,
  periodOnly,
  changeFieldLabel,
  clockTime,
  daysBetween,
  eventText,
  eventTone,
  eventTimeTitle,
  OUTCOME_LABELS,
  dayName,
} from '../events';
import { eventJob } from '../eventJob';
import { causeKind, causeText, exitCode, failureCoverage, schedulerId } from '../failures';
import type { CauseKind } from '../failures';
import { jobElapsed, ownership } from '../jobFacts';
import { jobsMissing, uniqueJobs } from '../domain';
import { Chips, Panel } from '../ui';
import { routeHash } from '../routes';
import { failureState, stateName } from '../standing';
import { setRouteParams, useRouteParam } from '../useRouteParam';
import { useRefresh } from '../refresh';
import { latestAt, recordQuery, recordStart, shortDay } from '../record';
import { listRows } from '../shortcuts';
import { usePlace } from '../focusPlace';
import type { Ctx } from './shared';
import { SearchBox } from './shared';
import { eachGpu, joined, NameNote, rowGpu } from './JobRows';
import { PartialNote, silent } from './PartialNote';
import { useSteadyRow } from './steadyRow';
import type { MessageKey } from '../i18n';
import '../ui/board.css';
import './job-list.css';
import './activity.css';

/** A batch's outcome as a kind of failure; one that did not fail has none. */
const FAILED_AS: Record<string, CauseKind> = {
  failed: 'error',
  timeout: 'timeout',
  deadline: 'timeout',
  out_of_memory: 'memory',
  node_fail: 'node',
  boot_fail: 'node',
  preempted: 'preempted',
};

const CONNECTION_NEWS: Partial<Record<string, MessageKey>> = {
  // Named by the state the failure left the connection in.
  'source.failed': 'status.error',
  'source.recovered': 'activity.collectionRestored',
  'source.gap': 'history.noData',
};

/** What happened to a job, or to a batch of them: the causes of failures, then the rest. */
function jobNews(event: DeckEvent): string {
  const { data, group, type } = event;
  if (type === 'job.started')
    return !group && data.job?.node
      ? t('history.startedOn', { node: data.job.node })
      : t('activity.started');
  if (type === 'job.ended') return t('activity.leftQueue');
  const job = eventJob(event);
  if (!group) {
    if (job && causeKind(job, data.driver ?? '')) return causeText(job, data.driver ?? '');
    const outcome = data.outcome ?? 'unknown';
    if (outcome === 'unknown') return t('job.outcomeUnknown');
    return t(OUTCOME_LABELS[outcome] ?? 'event.outcome.unknown');
  }
  const counts = new Map<string, number>();
  for (const [outcome, count] of Object.entries(group.outcomes ?? {})) {
    const key = FAILED_AS[outcome] ?? outcome;
    counts.set(key, (counts.get(key) ?? 0) + count);
  }
  if (!counts.size) return t(type === 'job.failed' ? 'event.outcome.failed' : 'job.state.ended');
  const failed = (key: string) => Object.values(FAILED_AS).includes(key as CauseKind);
  return [...counts]
    .sort(([a, x], [b, y]) => Number(failed(b)) - Number(failed(a)) || y - x)
    .map(([key, count]) =>
      failed(key)
        ? t(`cause.count.${key as CauseKind}`, { count })
        : t('event.count', { count, what: t(OUTCOME_LABELS[key] ?? 'event.outcome.unknown') }),
    )
    .join(' · ');
}

/** "2 d": how long nothing was known, where both ends of the time are. */
function gap(from: string | undefined, to: string | undefined) {
  const seconds = (Date.parse(to ?? '') - Date.parse(from ?? '')) / 1000;
  return Number.isFinite(seconds) ? duration(seconds) : null;
}

/** How long a job that ended had run, and the code it left with where that was not success. */
function ending(event: DeckEvent) {
  const job = event.group || event.type === 'job.started' ? null : eventJob(event);
  if (!job) return [];
  const ran = jobElapsed(job.elapsed);
  const exit = exitCode(job);
  return [
    // A job that merely left the queue was last seen mid-run: how long it ran is not known.
    event.type !== 'job.ended' && ran !== '—' && t('job.ranFor', { time: ran }),
    // Only a code that reads in words, and not a success: the state already says that.
    !!exit.title && !/^0(:0)?$/.test(exit.title) && exit.text,
  ];
}

/** The scheduler's number of the job, or of the whole array a batch is. */
function eventId(event: DeckEvent) {
  const job = eventJob(event) ?? event.data.job;
  if (!activityJob(event) || !job?.id || !event.data.cluster_id) return null;
  if (event.group)
    return event.group.names[0]?.count === event.group.count ? job.array_id : undefined;
  return schedulerId({ id: job.id, cluster_id: event.data.cluster_id });
}

/** How many tasks of a run the dashboard still knows of. */
function runSize(cluster: string | undefined, array: string, data: Ctx['data']) {
  const known = uniqueJobs([...data.jobs, ...(data.recent_failures ?? [])]);
  return known.filter((job) => job.cluster_id === cluster && job.array_id === array).length;
}

/** One event in words: what it is about, what happened to it, and where. */
function story(event: DeckEvent, ctx: Ctx, owner: string | null) {
  const { data, group } = event;
  const { sources } = ctx.data;
  if (activityJob(event)) {
    const first = group?.names[0];
    const whole = !!first && first.count === group!.count;
    return {
      name: group
        ? (first?.name ?? t('activity.jobs', { count: group.count }))
        : activityJob(event)!.name,
      note:
        group && first
          ? whole
            ? t(
                !data.job?.array_id
                  ? 'jobs.run.times'
                  : runSize(data.cluster_id, data.job.array_id, ctx.data) > group.count
                    ? 'history.tasks'
                    : 'jobs.run.tasks',
                { count: group.count },
              )
            : t('activity.jobs', { count: group.count })
          : null,
      what: jobNews(event),
      tone: eventTone(event) === 'red' ? 'job-cause' : undefined,
      where: [
        data.source_name ?? sources.find((item) => item.id === event.source_id)?.name,
        eventGpus(event),
        owner,
      ],
      record: ending(event),
      id: eventId(event),
    };
  }
  if (event.type === 'service.gap' && !group) {
    const time = gap(data.from, data.to);
    return {
      name: 'ComputeDeck',
      what: time ? t('history.off', { duration: time }) : eventText(event),
      tone: 'job-old',
    };
  }
  if (event.type === 'cluster.down')
    return { name: data.source_name ?? '—', what: t('activity.wentDown'), tone: 'job-cause' };
  if (event.type === 'cost.limit')
    return {
      name: t('nav.usage'),
      what: t('activity.costPassed', { limit: money(data.limit ?? null, data.currency ?? '') }),
    };
  const connection = CONNECTION_NEWS[event.type];
  if (!group && connection) {
    const origin = data.source_name ?? sources.find((item) => item.id === event.source_id)?.name;
    return {
      name: [origin || event.source_id || t('event.source'), data.username]
        .filter(Boolean)
        .join(' · '),
      what:
        event.type === 'source.gap'
          ? t(connection, {
              duration: gap(data.unobserved_from, data.unobserved_to) ?? '—',
              time: clockTime(data.unobserved_to ?? event.at),
            })
          : event.type === 'source.failed'
            ? stateName(failureState(data.error))
            : t(connection),
      // Red where the reader has to act; otherwise the login's figures are old from here on.
      tone:
        event.type === 'source.recovered'
          ? undefined
          : event.type === 'source.failed' && eventTone(event) === 'red'
            ? 'job-cause'
            : 'job-old',
    };
  }
  const tool =
    event.type === 'change.tool'
      ? ctx.tools.find((tool) => tool.id === data.subject_id)
      : undefined;
  return {
    name: eventText(tool ? { ...event, data: { ...data, name: localized(tool.name) } } : event),
    where: [data.username],
    tone: undefined,
  };
}

/**
 * The time a row stands at. A batch stands at its latest, with the whole period in the title;
 * one known only as a period keeps saying so. In a day's list, what came later says its date.
 */
function rowTime(event: DeckEvent, dayEnd?: number) {
  const group = event.group;
  if (dayEnd && Date.parse(event.at) >= dayEnd)
    return formatDate(new Date(event.at), {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  // A period, "between 12:00 and 16:00", is said in full: the exact time is not known.
  if (!group || periodOnly(event)) return activityTime(event, clockTime);
  const time = clockTime(group.last_at);
  return group.observed_time ? t('event.observedShort', { time }) : time;
}

/** From when to when a job ran that has ended: the times of day, each with its day where they differ. */
function ranAt({ type, group, data }: DeckEvent) {
  const { started_at: from, ended_at: to } = data;
  if (group || (type !== 'job.finished' && type !== 'job.failed')) return null;
  if (!from || !to || !(Date.parse(from) <= Date.parse(to))) return null;
  const days = daysBetween(new Date(from), new Date(to));
  if (!days) return { began: clockTime(from) };
  const day: Intl.DateTimeFormatOptions =
    days < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' };
  const at = (time: string) => `${formatDate(new Date(time), day)} ${clockTime(time)}`;
  return { began: `${at(from)} `, ended: ` ${at(to)}` };
}

/** The GPUs of the job, or of each task where all that are known ask for the same. */
function eventGpus({ data, group }: DeckEvent) {
  if (!group) return data.job ? rowGpu(data.job) : null;
  const jobs = group.events.flatMap((event) => event.data.job ?? []);
  return jobs.length ? eachGpu(jobs) : null;
}

/** Whose job an event is about, when it is not the reader's own. */
function eventOwner(event: DeckEvent, ctx: Ctx) {
  const { data } = event;
  const user = data.job?.user ?? data.username;
  const cluster =
    data.job?.cluster_id ??
    ctx.data.sources.find((item) => item.id === event.source_id)?.cluster_id;
  return user && cluster
    ? ownership(ctx.data.sources, ctx.data.jobs).owner({ user, cluster_id: cluster })
    : null;
}

/**
 * A batch names its first 50 events; the others are read from the log by their ids, newest
 * first, until none is wanting.
 */
async function readRest(ids: number[], shown: DeckEvent[], demo: boolean) {
  const wanted = new Set(ids);
  for (const event of shown) wanted.delete(event.id);
  const found: DeckEvent[] = [];
  let before = Math.max(...wanted) + 1;
  while (wanted.size) {
    const page = await api<DeckEvent[]>(
      `/events?demo=${demo}&delivery=true&include=changes&limit=200&before_id=${before}`,
    );
    for (const event of page) if (wanted.delete(event.id)) found.push(event);
    const last = page.at(-1)?.id;
    if (last == null || last >= before) break;
    before = last;
  }
  return found;
}

/** The events of a batch: those it came with, and the rest when asked for. */
function Batch({
  event,
  ctx,
  quiet,
  dayEnd,
}: {
  event: DeckEvent;
  ctx: Ctx;
  quiet: boolean;
  dayEnd?: number;
}) {
  const group = event.group!;
  const [rest, setRest] = useState<DeckEvent[]>([]);
  const [busy, setBusy] = useState(false);
  // Sixty rows that say the same are not poured out at once.
  const [all, setAll] = useState(group.count <= 12);
  const known = [...group.events, ...rest];
  const events = all ? known : known.slice(0, 10);
  const hidden = group.count - events.length;
  async function show() {
    if (busy) return;
    setAll(true);
    if (group.count <= known.length) return;
    setBusy(true);
    try {
      const found = await readRest(group.ids, known, ctx.demo);
      setRest((before) => [...before, ...found]);
      // What the log no longer keeps cannot be shown; say so rather than offer it again.
      if (!found.length) ctx.notify(t('history.restGone'));
    } catch {
      ctx.notify(t('activity.error'), 'error');
    }
    setBusy(false);
  }
  return (
    <ul className="list activity">
      {events.map((child) => (
        <ActivityRow key={child.id} event={child} ctx={ctx} quiet={quiet} dayEnd={dayEnd} inBatch />
      ))}
      {hidden > 0 && (
        <li className="history-rest">
          <button type="button" className="button" aria-disabled={busy || undefined} onClick={show}>
            {t(busy ? 'common.loading' : 'history.showRest', { count: hidden })}
          </button>
        </li>
      )}
    </ul>
  );
}

/** What changed between collections: jobs that started, ended or failed, sources that broke. */
function ActivityRow({
  event,
  ctx,
  inBatch,
  quiet = false,
  dayEnd,
}: {
  event: DeckEvent;
  ctx: Ctx;
  /** Where one day is listed: the moment it ends. */
  dayEnd?: number;
  /** Listed inside its batch, whose row says where. */
  inBatch?: boolean;
  /** Among everything, a connection's trouble is not coloured: the jobs come first. */
  quiet?: boolean;
}) {
  const [open] = useRouteParam('event');
  const told = story(event, ctx, eventOwner(event, ctx));
  const { name, note, what, id } = told;
  const tone = quiet && isLink(event) ? undefined : told.tone;
  // Inside a batch its row has said where.
  const where = ((!inBatch && told.where) || []).filter(Boolean);
  const said = [
    ...(what?.split(' · ') ?? []).map((part) => <span className={tone}>{part}</span>),
    ...(told.record ?? []).filter(Boolean),
  ];
  // The columns of a row under Current: the name and where, what happened, when.
  const content = (
    <>
      <span className="item-name">
        <strong>
          {name}
          <NameNote>{note}</NameNote>
        </strong>
        {(where.length > 0 || id) && <small>{joined(where, { id })}</small>}
      </span>
      {said.length > 0 && <span className="item-what">{joined(said)}</span>}
      <span className="item-end">
        <ClockText>
          {() => {
            const ran = ranAt(event);
            const from = ran ? `${dateTime(event.data.started_at)} – ` : '';
            return (
              <time dateTime={event.at} title={from + eventTimeTitle(event)}>
                {/* It breaks only after the dash. */}
                {ran && (
                  <>
                    <span className="nowrap">{ran.began}–</span>
                    <wbr />
                  </>
                )}
                <span className="nowrap">{ran?.ended ?? rowTime(event, dayEnd)}</span>
              </time>
            );
          }}
        </ClockText>
      </span>
    </>
  );
  if (event.group || !eventJob(event))
    return (
      <li className="item activity-group">
        <details>
          <summary className="item-open event-row" data-place={event.id}>
            {content}
          </summary>
          {event.group ? (
            <Batch event={event} ctx={ctx} quiet={quiet} dayEnd={dayEnd} />
          ) : (
            <EventDetails event={event} ctx={ctx} />
          )}
        </details>
      </li>
    );
  const selected = open === String(event.id);
  return (
    <li className={selected ? 'item selected' : 'item'}>
      <button
        type="button"
        className="item-open activity-job event-row"
        aria-current={selected || undefined}
        data-place={event.id}
        data-detail-key="event"
        data-detail-id={event.id}
        onClick={() => ctx.openEvent(event)}
      >
        {content}
      </button>
    </li>
  );
}

const isLink = (event: DeckEvent) =>
  !event.group && (event.type === 'source.failed' || event.type === 'source.recovered');

/** A day's connections going and coming back, as one line that opens to each. */
function Connections({ events, ctx, place }: { events: DeckEvent[]; ctx: Ctx; place: string }) {
  // Each connection once, by how its day ended; the newest event comes first.
  const last = new Map([...events].reverse().map((event) => [event.source_id, event]));
  const ended = (type: string) =>
    listText(
      [...last.values()]
        .filter((event) => event.type === type)
        .map((event) => story(event, ctx, eventOwner(event, ctx)).name),
    );
  const lost = ended('source.failed');
  const restored = ended('source.recovered');
  return (
    <li className="item activity-group">
      <details>
        <summary className="item-open event-row" data-place={place}>
          <span className="item-name">
            <strong>
              {t('activity.filter.sources')}
              <NameNote>{t('history.changes', { count: events.length })}</NameNote>
            </strong>
          </span>
          <span className="item-what muted">
            {joined([
              lost && t('history.lost', { names: lost }),
              restored && t('history.restored', { names: restored }),
            ])}
          </span>
          <span className="item-end">
            {rowTime(events.at(-1)!)}–{rowTime(events[0])}
          </span>
        </summary>
        <ul className="list activity">
          {events.map((event) => (
            <ActivityRow key={event.id} event={event} ctx={ctx} quiet />
          ))}
        </ul>
      </details>
    </li>
  );
}

function ActivityError({ retry }: { retry: () => void }) {
  return (
    <p className="panel-note red" role="alert">
      {t('activity.error')}{' '}
      <button className="button" onClick={retry}>
        {t('common.retry')}
      </button>
    </p>
  );
}

/** Fields an edit changed; enabling or disabling alone is already the event's text. */
function changedFields(event: DeckEvent) {
  return ['change.source', 'change.node', 'change.instance'].includes(event.type)
    ? (event.data.fields ?? []).filter(
        (field) =>
          event.data.action === 'edited' ||
          (['enabled', 'disabled'].includes(event.data.action ?? '') && field !== 'enabled'),
      )
    : [];
}

/** What a row that is not about one job opens in place. */
function EventDetails({ event, ctx }: { event: DeckEvent; ctx: Ctx }) {
  const data = event.data;
  const source = ctx.data.sources.find((item) => item.id === event.source_id);
  const machine =
    event.type === 'change.instance' &&
    ctx.data.instances.find((item) => item.id === data.subject_id);
  // The row says what happened; the full sentence (period, error) is here.
  const full = eventText(event, true);
  const error = data.error ? formatMessage(data.error) : '';
  const facts: [MessageKey, string | number | null | undefined][] = [
    ['event.source', data.source_name],
    ['event.costsMost', event.type === 'cost.limit' ? data.name : null],
    ['sources.col.login', data.username],
    ['event.observedAt', dateTime(data.observed_at ?? event.at)],
    ['activity.errorDetail', full.includes(error) ? null : error],
    [
      'event.changedLabel',
      changedFields(event).map(changeFieldLabel).join(t('common.listSeparator')) || null,
    ],
    [
      'activity.notified',
      (event.delivery ?? [])
        .map((status) => t(`notify.status.${status}`))
        .join(t('common.listSeparator')) || null,
    ],
  ];
  return (
    <div className="activity-details">
      {full !== eventText(event) && <p className="activity-detail-text">{full}</p>}
      <dl className="kv">
        {facts
          .filter(([, value]) => value != null && value !== '')
          .map(([key, value]) => (
            <div key={key}>
              <dt>{t(key)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      <div className="row-actions">
        {source && (
          <button className="link" onClick={() => ctx.diagnose(source)}>
            {t('activity.openSource')}
          </button>
        )}
        {machine && (
          <button className="link" onClick={() => ctx.openInstance(machine)}>
            {t('activity.openMachine')}
          </button>
        )}
        {event.type === 'cost.limit' && (
          <a className="link" href={routeHash('usage')}>
            {t('activity.openCost')}
          </a>
        )}
        {event.type === 'change.node' && ctx.nodes.some((item) => item.id === data.subject_id) && (
          <a className="link" href={routeHash('sources')}>
            {t('activity.openSource')}
          </a>
        )}
      </div>
    </div>
  );
}

// What the toolbar offers; the last two stay working addresses, and "All" lists what they do.
const categories = ['jobs', 'failed', 'sources', 'changes'] as const;
const linked = [...categories, 'gaps', 'plugins'] as const;
const outcomes = {
  failed: 'event.outcome.failed',
  completed: 'event.outcome.completed',
  started: 'activity.started',
} as const;
const pageSize = 30;

/** Local midnight, `back` days ago; -1 is the coming one. */
function midnight(back: number) {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - back);
  return day;
}

export function ActivityPage({ ctx }: { ctx: Ctx }) {
  // It opens under Jobs, so it opens on jobs.
  const [requestedCategory] = useRouteParam('type', 'jobs');
  const category = linked.includes(requestedCategory as (typeof linked)[number])
    ? (requestedCategory as (typeof linked)[number])
    : '';
  const [requestedRange] = useRouteParam('range', '24h');
  const range = ['24h', '7d', '30d'].includes(requestedRange) ? requestedRange : '24h';
  const { query } = ctx;
  const [requestedOutcome] = useRouteParam('outcome');
  // How jobs went, from the Overview's "since your last visit" links.
  const outcome =
    category === 'jobs' && requestedOutcome in outcomes
      ? (requestedOutcome as keyof typeof outcomes)
      : null;
  const [job] = useRouteParam('job_filter');
  const [from] = useRouteParam('from');
  const [to] = useRouteParam('to');
  const windowed =
    !!from &&
    !!to &&
    Number.isFinite(Date.parse(from)) &&
    Number.isFinite(Date.parse(to)) &&
    Date.parse(from) < Date.parse(to);
  // The days that can be picked, and the one the address asks for, if it is exactly one.
  const oneDay = Array.from({ length: 30 }, (_, back) => back);
  const picked = windowed
    ? oneDay.find(
        (back) =>
          Date.parse(from) === midnight(back).getTime() &&
          Date.parse(to) === midnight(back - 1).getTime(),
      )
    : undefined;
  const period = windowed && picked === undefined;
  const steady = useSteadyRow();
  // The list is rebuilt for every filter; the line that reports it stays, so it is heard.
  const [listedText, setListedText] = useState('');
  const [search, setSearch] = useState(query);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  const params = new URLSearchParams({
    demo: String(ctx.demo),
    group: '1',
    delivery: 'true',
    range,
  });
  // Edits of settings are left out unless asked for: All holds them like the rest.
  if (!category || category === 'changes' || category === 'plugins')
    params.set('include', 'changes');
  if (windowed) {
    params.delete('range');
    params.set('since', from);
    params.set('until', to);
    // A day lists what ran on it, however much later it ended.
    if (picked !== undefined) params.set('overlap', '1');
  }
  if (category) params.set('category', category);
  if (outcome) params.set('outcome', outcome);
  if (ctx.group !== 'all') params.set('cluster_id', ctx.group);
  // The rows write a job number with "#" in front; typed that way it finds the job too.
  if (search) params.set('q', recordQuery(search));
  if (job) params.set('job', job);
  // The same question over everything kept: asked when the range or the day shows nothing.
  let wider = '';
  if ((search || job) && (windowed || range !== '30d')) {
    const all = new URLSearchParams(params);
    for (const name of ['since', 'until', 'overlap']) all.delete(name);
    all.set('range', '30d');
    wider = all.toString();
  }
  // With nothing else narrowing, what is not found is not in the record.
  const wholeRecord =
    !!search && (category === 'jobs' || !category) && !outcome && !job && ctx.group === 'all';
  // "Show 30 days" goes with what it showed: the focus then takes the first row.
  const toFirstRef = useRef(false);
  const clear = () =>
    setRouteParams({
      type: null,
      outcome: null,
      range: null,
      group: null,
      q: null,
      job_filter: null,
      from: null,
      to: null,
    });
  const filtered = Boolean(category !== 'jobs' || query || job || windowed || ctx.group !== 'all');
  return (
    <div className="history-page" {...steady}>
      <div className="toolbar jobs-bar history-bar">
        <Chips<string>
          label={t('activity.eventType')}
          value={category}
          onChange={(type) =>
            setRouteParams({ type: type === 'jobs' ? null : type || 'all', outcome: null })
          }
          options={[
            // What the page opens with stands first; everything comes last.
            ...linked
              .filter((value, index) => index < categories.length || category === value)
              .map((value) => ({ value, label: t(`activity.filter.${value}`) })),
            { value: '', label: t('filter.all') },
          ]}
        />
        <div className="jobs-find">
          <SearchBox ctx={ctx} placeholder={t('activity.search')} maxLength={64} />
          <select
            aria-label={t('activity.range')}
            value={picked !== undefined ? `day:${picked}` : period ? '' : range}
            onChange={(event) => {
              const { value } = event.target;
              const back = value.startsWith('day:') ? Number(value.slice(4)) : null;
              setRouteParams({
                range: back != null || value === '24h' ? null : value,
                from: back == null ? null : midnight(back).toISOString(),
                to: back == null ? null : midnight(back - 1).toISOString(),
              });
            }}
          >
            {period && <option value="">{t('history.between')}</option>}
            {['24h', '7d', '30d'].map((value) => (
              <option key={value} value={value}>
                {t(`activity.range.${value}` as MessageKey)}
              </option>
            ))}
            <optgroup label={t('history.oneDay')}>
              {oneDay.map((back) => (
                <option key={back} value={`day:${back}`}>
                  {dayName(midnight(back), 'short')}
                </option>
              ))}
            </optgroup>
          </select>
          {(ctx.groups.length > 1 || ctx.group !== 'all') && (
            <select
              aria-label={t('filter.byGroup')}
              value={ctx.group}
              onChange={(event) => ctx.setGroup(event.target.value)}
            >
              <option value="all">{t('activity.allGroups')}</option>
              {ctx.groups.map((group) => (
                <option key={group.key} value={group.key}>
                  {group.label}
                </option>
              ))}
              {ctx.group !== 'all' && !ctx.groups.some((group) => group.key === ctx.group) && (
                <option value={ctx.group}>{ctx.group}</option>
              )}
            </select>
          )}
        </div>
      </div>
      {(category === 'jobs' || !category) && (!windowed || picked === 0) && (
        <PartialNote
          ctx={ctx}
          hint={t('partial.jobs')}
          items={[
            ...jobsMissing(ctx.data).map(silent),
            ...failureCoverage(ctx.data).missing,
          ].filter(
            ({ subject }) =>
              ctx.group === 'all' ||
              ctx.data.sources.some(
                (source) => source.id === subject.id && source.cluster_id === ctx.group,
              ),
          )}
        />
      )}
      {(outcome || period || job) && (
        <p className="meta toolbar">
          <span>
            {[
              outcome && t(outcomes[outcome]),
              period && `${dateTime(from)} – ${dateTime(to)}`,
              job && t('activity.forJob', { job: job.split(':').at(-1) }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <button type="button" className="link" onClick={clear}>
            {t('activity.clear')}
          </button>
        </p>
      )}
      <p className="sr-only" role="status">
        {filtered ? listedText : ''}
      </p>
      <ActivityFeed
        key={params.toString()}
        query={params.toString()}
        ctx={ctx}
        jobsFirst={!category || category === 'failed'}
        failures={category === 'failed'}
        day={
          picked !== undefined && category !== 'sources' && category !== 'changes'
            ? picked
            : undefined
        }
        filtered={filtered}
        range={range}
        wider={wider}
        since={wholeRecord ? recordStart(ctx.data.record_since) : null}
        toFirstRef={toFirstRef}
        clear={clear}
        onListed={setListedText}
      />
    </div>
  );
}

function ActivityFeed({
  query,
  ctx,
  jobsFirst,
  failures,
  day: picked,
  filtered,
  range,
  wider,
  since,
  toFirstRef,
  clear,
  onListed,
}: {
  query: string;
  ctx: Ctx;
  /** Jobs and trouble are mixed here: a day's connections are summed under the jobs. */
  jobsFirst: boolean;
  /** Chosen as failed: the jobs stand before the connections, whenever they were lost. */
  failures: boolean;
  /** The one day listed, so many days ago. */
  day?: number;
  filtered: boolean;
  range: string;
  /** The question over all that is kept; empty where this list is already that. */
  wider: string;
  /** The day the record starts, where finding nothing means that it is not in it. */
  since: string | null;
  toFirstRef: { current: boolean };
  clear: () => void;
  /** How many events are listed, or that none match; empty while they load. */
  onListed: (text: string) => void;
}) {
  const [rows, setRows] = useState<DeckEvent[] | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const [fresh, setFresh] = useState<DeckEvent[]>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const current = useRef<DeckEvent[] | null>(null);
  const active = useRef(true);
  const inFlight = useRef<'poll' | 'older' | 'reload' | null>(null);
  const loadId = useRef(0);
  const retry = useRef<'poll' | 'older' | 'reload'>('poll');
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const load = useCallback(
    async (mode: 'poll' | 'older' | 'reload' = 'poll') => {
      // User actions can supersede a poll; a late poll must not overwrite their result.
      if (inFlight.current && (mode === 'poll' || inFlight.current !== 'poll')) return;
      inFlight.current = mode;
      const id = ++loadId.current;
      if (mode !== 'poll') setBusy(true);
      retry.current = mode;
      const previous = current.current;
      const checking = mode === 'poll' && previous !== null;
      const cursor =
        mode === 'older' && previous?.length
          ? `&before_id=${previous.at(-1)!.id}`
          : checking
            ? `&after_id=${previous[0]?.id ?? 0}`
            : '';
      try {
        const result = await api<DeckEvent[]>(
          `/events?${query}&limit=${checking ? 200 : pageSize}${cursor}`,
        );
        if (!active.current || id !== loadId.current) return;
        if (checking) setFresh(result);
        else {
          const next = mode === 'older' ? [...(previous ?? []), ...result] : result;
          current.current = next;
          setRows(next);
          setMore(result.length === pageSize);
          setFresh([]);
        }
        setError(false);
      } catch {
        if (active.current && id === loadId.current) setError(true);
        return false;
      } finally {
        if (id === loadId.current) {
          inFlight.current = null;
          if (active.current && mode !== 'poll') setBusy(false);
        }
      }
    },
    [query],
  );
  usePlace(rows !== null);
  useVisibleInterval(load, 15000, ctx.data.token);
  useRefresh(useCallback(() => load('reload'), [load]));
  const listed = rows && activityEvents(rows);
  const size = listed?.length;
  // Nothing here, so where else: undefined until History has answered.
  const [elsewhere, setElsewhere] = useState<DeckEvent[]>();
  useEffect(() => {
    if (size !== 0 || !wider) return;
    let late = false;
    void api<DeckEvent[]>(`/events?${wider}&limit=200`).then(
      (found) => !late && setElsewhere(found),
      () => !late && setElsewhere([]),
    );
    return () => {
      late = true;
    };
  }, [size, wider]);
  useEffect(() => {
    if (size === undefined || !toFirstRef.current) return;
    toFirstRef.current = false;
    listRows()[0]?.focus();
  }, [size, toFirstRef]);
  const asking = !!wider && !elsewhere;
  const match = elsewhere?.length ? shortDay(latestAt(elsewhere)) : null;
  const nowhere = !match && since;
  const nothing = asking
    ? t('common.loading')
    : match
      ? t('history.outsideRange', { date: match })
      : nowhere
        ? t('history.notRecorded', { date: since })
        : t(
            filtered
              ? 'activity.filtered'
              : range === '30d'
                ? 'activity.empty'
                : range === '7d'
                  ? 'activity.empty7d'
                  : 'activity.empty24h',
          );
  const report = size === undefined ? '' : size ? t('history.listed', { count: size }) : nothing;
  useEffect(() => onListed(report), [report, onListed]);
  const days = new Map<string, DeckEvent[]>();
  // One day's list is one card: what ran on it and ended later stands under it too.
  const dayEnd = picked === undefined ? undefined : midnight(picked - 1).getTime();
  for (const event of listed ?? []) {
    const day = dayName(picked === undefined ? new Date(event.at) : midnight(picked));
    days.set(day, [...(days.get(day) ?? []), event]);
  }
  const count = fresh.reduce(
    (total, event) =>
      total + (event.group ? event.group.ids.filter((id) => id > (rows?.[0]?.id ?? 0)).length : 1),
    0,
  );
  return (
    <div className="history">
      {error && <ActivityError retry={() => void load(retry.current)} />}
      {rows === null && !error && (
        <p className="panel-note" role="status">
          {t('common.loading')}
        </p>
      )}
      <div className="activity-arrivals" aria-live="polite">
        {count > 0 && (
          <button
            className="button"
            onClick={() => {
              feedRef.current?.focus();
              void load('reload');
            }}
            disabled={busy}
          >
            {t('activity.new', { count: `${count}${fresh.length === 200 ? '+' : ''}` })}
            <span aria-hidden="true"> ↑</span>
          </button>
        )}
      </div>
      {listed?.length === 0 && (
        <Panel>
          <p className="panel-note">
            {nothing} {/* Someone may look here for the job just submitted. */}
            {!asking && !match && filtered && `${t('activity.unrecorded')} `}
            {asking ? null : match || (!filtered && range !== '30d') ? (
              <button
                className="link"
                onClick={() => {
                  toFirstRef.current = true;
                  setRouteParams({ range: '30d', from: null, to: null });
                }}
              >
                {t('activity.show30d')}
              </button>
            ) : (
              filtered && (
                <button className="link" onClick={clear}>
                  {t('activity.clear')}
                </button>
              )
            )}
          </p>
        </Panel>
      )}
      <div
        ref={feedRef}
        role="group"
        tabIndex={-1}
        aria-label={t('activity.title')}
        data-detail-list
      >
        {[...days]
          .sort(([, a], [, b]) => Date.parse(b[0].at) - Date.parse(a[0].at))
          .map(([day, events]) => {
            const links = jobsFirst ? events.filter(isLink) : [];
            const folded = links.length > 1;
            const ordered = failures
              ? [...events].sort((a, b) => Number(isLink(a)) - Number(isLink(b)))
              : events;
            return (
              <Panel key={day} title={day} className="job-rows">
                {dayEnd !== undefined && <p className="meta">{t('history.dayRuns')}</p>}
                <ul className="list activity">
                  {/* The fold stands where the latest change in it does. */}
                  {ordered.map((event) =>
                    !folded || !isLink(event) ? (
                      <ActivityRow
                        key={event.id}
                        event={event}
                        ctx={ctx}
                        quiet={jobsFirst}
                        dayEnd={dayEnd}
                      />
                    ) : (
                      event === links[0] && (
                        <Connections key="links" events={links} ctx={ctx} place={`links ${day}`} />
                      )
                    ),
                  )}
                </ul>
              </Panel>
            );
          })}
      </div>
      {more && (
        <button
          className="button activity-feed-action"
          disabled={busy}
          onClick={() => {
            feedRef.current?.focus();
            void load('older');
          }}
        >
          {t(busy ? 'common.loading' : 'activity.older')}
        </button>
      )}
    </div>
  );
}
