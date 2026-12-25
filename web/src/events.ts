import { statusLabel } from './labels';
import type { DeckEvent } from './types';
import { formatMessage, t } from './i18n';
import type { MessageKey } from './i18n';
import { dateTime, formatDate, midSentence, money } from './format';
import { alarm, failureState, stateName } from './standing';

export const OUTCOME_LABELS: Record<string, MessageKey> = {
  completed: 'event.outcome.completed',
  cancelled: 'event.outcome.cancelled',
  failed: 'event.outcome.failed',
  timeout: 'event.outcome.timeout',
  out_of_memory: 'event.outcome.out_of_memory',
  node_fail: 'event.outcome.node_fail',
  boot_fail: 'event.outcome.boot_fail',
  deadline: 'event.outcome.deadline',
  preempted: 'event.outcome.preempted',
  unknown: 'event.outcome.unknown',
};

const CHANGE_LABELS: Record<string, Record<string, MessageKey>> = {
  'change.source': {
    added: 'event.change.source.added',
    edited: 'event.change.source.edited',
    enabled: 'event.change.source.enabled',
    disabled: 'event.change.source.disabled',
    removed: 'event.change.source.removed',
  },
  'change.node': {
    added: 'event.change.node.added',
    edited: 'event.change.node.edited',
    removed: 'event.change.node.removed',
  },
  'change.instance': {
    added: 'event.change.instance.added',
    edited: 'event.change.instance.edited',
    removed: 'event.change.instance.removed',
  },
  'change.tool': {
    on: 'event.change.tool.on',
    off: 'event.change.tool.off',
    settings: 'event.change.tool.settings',
  },
  'change.import': { imported: 'event.change.import' },
  'change.token': { on: 'event.change.token.on', off: 'event.change.token.off' },
};

const FIELD_LABELS: Record<string, MessageKey> = {
  name: 'source.form.name',
  cluster_id: 'source.form.cluster',
  interval_minutes: 'event.field.interval',
  enabled: 'source.form.enabled',
  node_id: 'source.form.node',
  ssh_alias: 'source.form.sshAliasLabel',
  username: 'job.user',
  host: 'instance.form.host',
  port: 'instance.form.port',
  platform: 'instance.form.platform',
  external_id: 'instance.form.externalId',
  gpu_count: 'instance.form.gpuCount',
  gpu_type: 'instance.form.gpuType',
  hourly_cost: 'instance.form.price',
  monitoring: 'event.field.monitoring',
  currency: 'instance.form.currency',
  options: 'event.change.options',
};

export function changeFieldLabel(field: string): string {
  return FIELD_LABELS[field] ? t(FIELD_LABELS[field]) : field;
}

/** Whole days from one moment's day to another's, by the local calendar. */
export const daysBetween = (from: Date, to: Date) =>
  Math.round(
    (new Date(to).setHours(0, 0, 0, 0) - new Date(from).setHours(0, 0, 0, 0)) / 86_400_000,
  );

/** "Today", "Yesterday", else the date; a list of days says the month short. */
export function dayName(at: Date, month: 'long' | 'short' = 'long') {
  const days = daysBetween(at, new Date());
  return days === 0
    ? t('history.today')
    : days === 1
      ? t('history.yesterday')
      : formatDate(at, { weekday: 'short', month, day: 'numeric' });
}

export type EventTone = 'green' | 'amber' | 'red' | 'gray';

function jobLabel(job: DeckEvent['data']['job']) {
  const element = job?.array_id ? (job.id?.split(':').at(-1) ?? job.array_index) : null;
  return (job?.name || job?.id || '') + (job?.name && element ? ` [${element}]` : '');
}

function outcomeCounts(outcomes: Record<string, number> = {}) {
  return Object.entries(outcomes)
    .sort(
      ([a], [b]) =>
        Number(['completed', 'cancelled', 'unknown'].includes(a)) -
        Number(['completed', 'cancelled', 'unknown'].includes(b)),
    )
    .map(([outcome, count]) => `${count} ${t(OUTCOME_LABELS[outcome] ?? 'event.outcome.unknown')}`)
    .join(' · ');
}

/** The summary represents the entire batch, never just the first member's node or result. */
export function activityJob(event: DeckEvent) {
  const { data, group, type } = event;
  if (!type.startsWith('job.')) return null;
  const first = group?.names[0];
  let name = jobLabel(data.job);
  if (group) {
    if (!first) name = t('activity.jobs', { count: group.count });
    else if (first.count === group.count) name = `${first.name} ×${group.count}`;
    else name = t('activity.jobBatch', { name: first.name, count: group.count });
  }
  if (!name) return null;

  let state: string;
  if (type === 'job.finished') {
    const outcomes = Object.keys(group?.outcomes ?? {});
    if (group && !outcomes.length) state = t('notify.event.finished');
    else if (outcomes.length > 1) state = outcomeCounts(group?.outcomes);
    else
      state = t(
        OUTCOME_LABELS[outcomes[0] ?? data.outcome ?? 'unknown'] ?? 'event.outcome.unknown',
      );
  } else if (type === 'job.started') state = t('activity.started');
  else if (type === 'job.ended') state = t('activity.leftQueue');
  else if (type === 'job.failed')
    state = group || !data.job?.state ? t('event.outcome.failed') : statusLabel(data.job.state);
  else return null;
  return { name, state, node: group ? null : data.job?.node };
}

/**
 * What happened, in a few words, for a list row. With `detail`, the full sentence (the period,
 * the scheduler's state and exit code, the collection error) for the event's pane.
 */
export function eventText(event: DeckEvent, detail = false): string {
  if (event.type.startsWith('change.')) {
    const key = CHANGE_LABELS[event.type]?.[event.data.action ?? ''];
    const said = t(key ?? 'event.change.unknown', {
      name: event.data.name ?? event.data.subject_id ?? '',
      sources: event.data.counts?.sources ?? '—',
      nodes: event.data.counts?.nodes ?? '—',
      instances: event.data.counts?.instances ?? '—',
    });
    // A Chinese name stands against the Chinese before it; a Latin one is set apart.
    return said.replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, '$1');
  }
  if (event.group) {
    const names = event.group.names
      .map(({ name, count }) => `${name} ×${count}`)
      .join(t('common.listSeparator'));
    const labels: Record<string, MessageKey> = {
      'job.started': 'notify.event.started',
      'job.finished': 'notify.event.finished',
      'job.failed': 'notify.event.failed',
      'job.ended': 'notify.event.ended',
      'source.failed': 'notify.event.sourceFailed',
      'source.recovered': 'notify.event.sourceRecovered',
    };
    const text = t(names ? 'event.groupWithNames' : 'event.group', {
      count: event.group.count,
      type: labels[event.type] ? t(labels[event.type]) : event.type,
      names,
    });
    const outcomes = outcomeCounts(event.group.outcomes);
    return outcomes ? `${text} · ${outcomes}` : text;
  }
  const job = event.data.job;
  const name = jobLabel(job);
  const source = event.data.source_name ?? event.source_id ?? '';
  switch (event.type) {
    case 'source.gap': {
      const checked = event.data.failures_checked_from;
      const unchecked =
        checked &&
        event.data.unobserved_from &&
        Date.parse(checked) > Date.parse(event.data.unobserved_from);
      // What happened, in a few words; the period and what could not be checked are details.
      if (detail)
        return t(unchecked ? 'event.sourceGapUnchecked' : 'event.sourceGap', {
          source,
          from: dateTime(event.data.unobserved_from),
          to: dateTime(event.data.unobserved_to),
          time: dateTime(checked),
        });
      return t('event.short.sourceGap', { source });
    }
    case 'service.gap':
      return detail
        ? t('event.serviceGap', {
            from: dateTime(event.data.from),
            to: dateTime(event.data.to),
          })
        : t('event.short.serviceGap');
    case 'job.started':
      return job?.node
        ? t('event.jobStartedOn', { job: name, node: job.node })
        : t('event.jobStarted', { job: name });
    case 'job.finished': {
      const outcome = t(OUTCOME_LABELS[event.data.outcome ?? 'unknown'] ?? 'event.outcome.unknown');
      const text = t('event.jobFinished', { job: name, outcome });
      return detail && event.data.outcome === 'unknown'
        ? `${text} · ${t(event.data.outcome_reason === 'outcomes_unavailable' ? 'event.outcomesUnavailable' : event.data.outcome_reason === 'outside_lookback' ? 'event.outsideLookback' : 'event.outcomeNotReported')}`
        : text;
    }
    case 'job.ended':
      return t('event.jobEnded', { job: name });
    case 'job.failed': {
      const said = { job: name, state: statusLabel(job?.state ?? '') };
      if (!detail) return t('event.short.jobFailed', said);
      // A zero beside "failed" reads as success: the scheduler ended the job itself.
      const code = job?.exit_code;
      return code && !/^0(:0)?$/.test(code)
        ? t('event.jobFailed', { ...said, code })
        : t('event.jobFailedNoCode', said);
    }
    case 'source.failed': {
      // The state stands inside a sentence here.
      const state = midSentence(stateName(failureState(event.data.error)));
      return detail
        ? t('event.sourceFailed', { source, state, error: formatMessage(event.data.error) })
        : t('event.short.sourceFailed', { source, state });
    }
    case 'source.recovered':
      return t('event.sourceRecovered', { source });
    case 'cluster.down':
      return t('event.clusterDown', { source });
    case 'cost.limit': {
      const currency = event.data.currency ?? '';
      const limit = money(event.data.limit ?? null, currency);
      return detail
        ? t('event.costLimitDetail', { amount: money(event.data.amount ?? null, currency), limit })
        : t('event.costLimit', { limit });
    }
    default:
      return event.type;
  }
}

export function eventTone(event: DeckEvent): EventTone {
  if (event.group) {
    const tones =
      event.type === 'job.finished' && event.group.outcomes
        ? Object.keys(event.group.outcomes).map((outcome) =>
            eventTone({ ...event, group: undefined, data: { outcome } }),
          )
        : event.group.events.map(eventTone);
    return tones.includes('red')
      ? 'red'
      : tones.length > 0 && tones.every((tone) => tone === 'green')
        ? 'green'
        : 'gray';
  }
  if (event.type === 'job.finished') {
    if (event.data.outcome === 'completed') return 'green';
    if (event.data.outcome === 'cancelled' || event.data.outcome === 'unknown') return 'gray';
    return 'red';
  }
  if (event.type === 'source.failed') return alarm(failureState(event.data.error)) ?? 'red';
  if (['job.failed', 'cluster.down'].includes(event.type)) return 'red';
  if (event.type === 'job.started' || event.type === 'source.recovered') return 'green';
  return 'gray';
}

/** Retain pre-upgrade endings alongside new reconciled events. */
export function activityEvents(events: DeckEvent[]): DeckEvent[] {
  return [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function eventTimeTitle(event: DeckEvent): string {
  if (event.group) return groupTime(event, dateTime);
  const delay = event.data.observed_at
    ? Math.floor((Date.parse(event.data.observed_at) - Date.parse(event.at)) / 60000)
    : 0;
  const stamp = dateTime(event.at);
  if (event.type === 'job.started' && !event.data.started_at)
    return `${stamp} · ${t('event.observedStartTime')}`;
  if (event.type === 'job.finished' && !event.data.ended_at)
    return `${stamp} · ${t('event.observedTime')}`;
  return delay > 0 ? `${stamp} · ${t('event.seenLater', { minutes: delay })}` : stamp;
}

function ownTime(event: DeckEvent): string | null {
  if (event.type === 'job.finished') return event.data.ended_at ?? null;
  if (event.type === 'job.started') return event.data.started_at ?? null;
  return event.at;
}

function eventClock(at: string): string {
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString()
    ? formatDate(date, { hour: '2-digit', minute: '2-digit' })
    : dateTime(at);
}

/** One moment, or "between 12:09 and 13:08". */
export function timeRange(start: string, end: string, format = eventClock): string {
  return Date.parse(start) === Date.parse(end)
    ? format(start)
    : t('event.between', { start: format(start), end: format(end) });
}

function groupTime(event: DeckEvent, format = eventClock, compact = false): string {
  const group = event.group!;
  const unknown = group.events.find((child) => !ownTime(child) && child.data.since);
  const since = group.since ?? unknown?.data.since;
  const text = since
    ? timeRange(since, event.data.observed_at ?? unknown?.data.observed_at ?? event.at, format)
    : timeRange(group.first_at, group.last_at, format);
  const observed = group.observed_time ?? group.events.some((child) => !ownTime(child));
  if (compact && observed) return t('event.observedShort', { time: text });
  return observed
    ? `${text} · ${t(event.type === 'job.started' ? 'event.observedStartTime' : 'event.observedTime')}`
    : text;
}

/** A batch with an end or start nobody saw: only the period it happened in can be said. */
export const periodOnly = ({ group }: DeckEvent): boolean =>
  !!group && (!!group.since || group.events.some((child) => !ownTime(child) && !!child.data.since));

export function eventTimeText(event: DeckEvent): string | null {
  if (event.group) return groupTime(event);
  const own = ownTime(event);
  if (!own) return seenTime(event);
  return event.type === 'job.finished' ? t('event.endedAt', { time: eventClock(own) }) : null;
}

/** When something was noticed whose own time nobody reported. */
function seenTime({ at, data }: DeckEvent, format = eventClock): string {
  const seen = data.observed_at ?? at;
  return data.since
    ? timeRange(data.since, seen, format)
    : t('event.observedShort', { time: format(seen) });
}

// Use the same clock in every row. Keep the observation qualifier when the
// scheduler did not report an exact time and preserve the full range for batches.
export function activityTime(event: DeckEvent, format = eventClock): string {
  if (event.group) return groupTime(event, format, true);
  const at = ownTime(event);
  return at ? format(at) : seenTime(event, format);
}

/** The time of day alone, for rows that already stand under their day. */
export const clockTime = (at: string) =>
  formatDate(new Date(at), { hour: '2-digit', minute: '2-digit' });
