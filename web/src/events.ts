import { statusLabel } from './labels';
import type { DeckEvent, Job } from './types';
import { formatMessage, t } from './i18n';
import type { MessageKey } from './i18n';
import { dateTime, formatDate } from './format';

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
};

const FIELD_LABELS: Record<string, MessageKey> = {
  name: 'source.form.name',
  cluster_id: 'source.form.cluster',
  interval_minutes: 'source.form.interval',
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
  currency: 'instance.form.currency',
  options: 'event.change.options',
};

export function changeFieldLabel(field: string): string {
  return FIELD_LABELS[field] ? t(FIELD_LABELS[field]) : field;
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
    return t(key ?? 'event.change.unknown', {
      name: event.data.name ?? event.data.subject_id ?? '',
      sources: event.data.counts?.sources ?? '—',
      nodes: event.data.counts?.nodes ?? '—',
      instances: event.data.counts?.instances ?? '—',
    });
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
    case 'job.failed':
      return detail
        ? t('event.jobFailed', {
            job: name,
            state: statusLabel(job?.state ?? ''),
            code: job?.exit_code ?? '—',
          })
        : t('event.short.jobFailed', { job: name, state: statusLabel(job?.state ?? '') });
    case 'source.failed':
      return detail
        ? t('event.sourceFailed', { source, error: formatMessage(event.data.error) })
        : t('event.short.sourceFailed', { source });
    case 'source.recovered':
      return t('event.sourceRecovered', { source });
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
  if (event.type === 'job.failed' || event.type === 'source.failed') return 'red';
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

export function eventTimeText(event: DeckEvent): string | null {
  if (event.group) return groupTime(event);
  const own = ownTime(event);
  if (own && event.type === 'job.finished') return t('event.endedAt', { time: eventClock(own) });
  if (!own && event.data.since)
    return timeRange(event.data.since, event.data.observed_at ?? event.at);
  if (!own)
    return t('event.observedShort', { time: eventClock(event.data.observed_at ?? event.at) });
  return null;
}

// Use the same clock in every row. Keep the observation qualifier when the
// scheduler did not report an exact time and preserve the full range for batches.
export function activityTime(event: DeckEvent): string {
  if (event.group) return groupTime(event, eventClock, true);
  const at = ownTime(event);
  return at ? eventClock(at) : (eventTimeText(event) ?? eventClock(event.at));
}

/** An immutable event snapshot, with missing fields kept unknown. */
export function eventJob(event: DeckEvent): Job | null {
  const row = event.data.job;
  if (!row?.id || !['job.started', 'job.finished', 'job.failed', 'job.ended'].includes(event.type))
    return null;
  const job: Job = {
    source_id: event.source_id ?? '',
    cluster_id: event.data.cluster_id ?? '',
    name: row.id,
    user: event.data.username ?? '',
    account: '',
    partition: null,
    qos: null,
    state: 'unknown',
    gpu_count: null,
    gpu_type: null,
    cpu_count: null,
    node: null,
    elapsed: '',
    reason: null,
    gpu_utilization: null,
    cpu_utilization: null,
    memory_utilization: null,
    observed_at: null,
    ...row,
    id: row.id,
  };
  if (event.type === 'job.finished') {
    job.state =
      event.data.state ?? (event.data.outcome === 'unknown' ? 'unknown' : (row.state ?? 'unknown'));
    job.exit_code = event.data.exit_code === undefined ? row.exit_code : event.data.exit_code;
    job.ended_at = event.data.ended_at;
    if (event.data.outcome === 'unknown') {
      job.end = null;
      job.reason = null;
    }
  }
  if (event.type === 'job.ended') {
    job.state = 'unknown';
    job.end = null;
    job.ended_at = null;
  }
  return job;
}
