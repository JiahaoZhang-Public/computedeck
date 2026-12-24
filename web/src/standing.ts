/** How a connection stands for its reader. The nav count and the Connections page agree on it. */
import { instanceLifecycle, unchecked } from './domain';
import { dateTime } from './format';
import { errorText, t, type MessageKey } from './i18n';
import type { Attention, Instance, Source } from './types';

export type Standing = 'broken' | 'retrying' | 'hidden' | 'paused' | 'new' | 'ok';

/** A cluster that is down is the cluster's trouble, not its connection's. */
const KINDS = ['source_failed', 'source_stale', 'capability_regressed', 'partial_data'];

export function connectionItems(attention: Attention[], source: Source) {
  return attention.filter(
    (item) =>
      item.subject.kind === 'source' && item.subject.id === source.id && KINDS.includes(item.kind),
  );
}

/** What a connection, or a machine, can be. Each has one name and one colour, said everywhere. */
export type State =
  | 'ok'
  | 'paused'
  | 'off'
  | 'unread'
  | 'failing'
  | 'refused'
  | 'keyless'
  | 'limited'
  | 'outage'
  | 'interrupted'
  | 'stale'
  | 'down'
  | 'degraded';

/** Red: the reader must act. Amber: it mends itself, or is a warning. Grey: paused or never read. */
const STATES: Record<State, [MessageKey, '' | 'red' | 'amber' | 'gray']> = {
  ok: ['status.ready', ''],
  paused: ['status.disabled', 'gray'],
  off: ['machine.readingOff', 'gray'],
  unread: ['health.notCollected', 'gray'],
  failing: ['status.error', 'red'],
  refused: ['connections.short.key', 'red'],
  keyless: ['connections.short.noKey', 'red'],
  limited: ['connections.short.limit', 'amber'],
  outage: ['connections.short.down', 'amber'],
  interrupted: ['connections.short.interrupted', 'amber'],
  stale: ['status.stale', 'amber'],
  down: ['connections.short.clusterDown', 'red'],
  degraded: ['status.degraded', 'amber'],
};
export const stateName = (state: State) => t(STATES[state][0]);
export const stateTone = (state: State) => STATES[state][1];
/** The colour of a state that asks for attention; the rest is said in words alone. */
export function alarm(state: State) {
  const tone = stateTone(state);
  return tone === 'red' || tone === 'amber' ? tone : undefined;
}

/** SSH did not take the reader's key; OpenSSH may report that as a plain failure. */
export const sshKeyRefused = (error: Source['error'] | undefined) =>
  !!error &&
  typeof error !== 'string' &&
  (error.code === 'ssh_authentication' ||
    (error.code === 'ssh_failed' && /permission denied/i.test(String(error.detail ?? ''))));

/** What a failure makes of a connection: a limit, an outage and a restart pass by themselves. */
export function failureState(error: Source['error'] | undefined): State {
  if (sshKeyRefused(error)) return 'refused';
  if (!error || typeof error === 'string') return 'failing';
  if (error.code === 'collection_interrupted') return 'interrupted';
  if (error.code === 'credential_rejected') return 'refused';
  if (error.code === 'credential_unavailable') return 'keyless';
  const status = error.code === 'http_status' ? Number(error.status) : 0;
  return status === 429 ? 'limited' : status >= 500 ? 'outage' : 'failing';
}

/** A provider's limit or outage, or a run cut short by a restart: the next try is the fix. */
export const mendsItself = ({ error }: Source) =>
  !['failing', 'refused', 'keyless'].includes(failureState(error));

export function stateOf(source: Source): State {
  if (!source.enabled) return 'paused';
  if (source.error || source.status === 'error') return failureState(source.error);
  if (source.stale) return 'stale';
  if (!source.last_success) return 'unread';
  const cluster = source.cluster_state;
  return cluster === 'unavailable' ? 'down' : cluster === 'degraded' ? 'degraded' : 'ok';
}

/** The colour of one thing that needs the reader: that of its connection's state, where it has one. */
export function attentionTone(item: Attention, sources: Source[]) {
  if (item.kind === 'cluster_unavailable') return 'red';
  const source =
    item.subject.kind === 'source' && sources.find((entry) => entry.id === item.subject.id);
  // Data missing from a connection that answers is a warning too.
  if (source) return stateTone(stateOf(source)) || 'amber';
  return item.kind === 'instance_low_use' || item.severity === 'warn' ? 'amber' : 'red';
}

/** A machine entered by hand with automatic reading off: only a test by hand reads it. */
export const readingOff = (item: Instance) => !!item.manual && !item.monitoring;

/** What SSH says of a machine, where that is the news: it does not get in, or nothing reads it. */
export function machineState(item: Instance): 'failing' | 'refused' | 'off' | 'unread' | undefined {
  const life = instanceLifecycle(item.state);
  if (life !== 'not_held' && item.ssh_status === 'error')
    return sshKeyRefused(item.ssh_error) ? 'refused' : 'failing';
  if (readingOff(item)) return 'off';
  if (life === 'unknown' && unchecked(item)) return 'unread';
}

export function standing(attention: Attention[], source: Source): Standing {
  if (!source.enabled) return 'paused';
  const items = connectionItems(attention, source);
  if (items.length) {
    if (items.every((item) => item.muted)) return 'hidden';
    return mendsItself(source) ? 'retrying' : 'broken';
  }
  return source.last_success ? 'ok' : 'new';
}

/** Machines whose SSH refuses the reader, unless they hid that. */
export function shutMachines(attention: Attention[], instances: Instance[]) {
  return instances.filter((instance) =>
    attention.some(
      (item) =>
        item.kind === 'instance_ssh_failed' && !item.muted && item.subject.id === instance.id,
    ),
  );
}

/** "2 connections and 1 machine need you": each is counted as what it is. */
export function toFixText(connections: number, machines: number) {
  if (!machines) return t('nav.toFix', { count: connections });
  if (!connections) return t('nav.toFix.machines', { count: machines });
  // A headline breaks between the two, never between a number and what it counts.
  const whole = (text: string) => text.replaceAll(' ', '\u00a0');
  return t('nav.toFix.both', {
    connections: whole(t('nav.connections', { count: connections })),
    machines: whole(t('cloud.machines', { count: machines })),
  });
}

/** The panel's ways to hide a connection's problem, or to bring a hidden one back. */
export function hideActions(
  ctx: {
    attention: Attention[];
    muteAttention: (
      item: Attention,
      action: 'acknowledge' | 'snooze' | 'clear',
      until?: '1h' | 'tomorrow',
    ) => Promise<void>;
    notify: (
      text: string,
      tone?: 'ok' | 'error',
      action?: { label: string; undo?: boolean; run: () => void },
    ) => void;
  },
  source: Source,
) {
  const items = ctx.attention.filter(
    (item) =>
      item.subject.kind === 'source' && item.subject.id === source.id && item.mutable !== false,
  );
  const open = items.find((item) => !item.muted);
  const failed = (error: unknown) => ctx.notify(errorText(error, 'error.save'), 'error');
  const run = (done: MessageKey, ...[item, action, until]: Parameters<typeof ctx.muteAttention>) =>
    void ctx
      .muteAttention(item, action, until)
      .then(() =>
        ctx.notify(
          t(done),
          'ok',
          action === 'clear'
            ? undefined
            : {
                label: t('layer.undo'),
                undo: true,
                run: () => void ctx.muteAttention(item, 'clear').catch(failed),
              },
        ),
      )
      .catch(failed);
  if (!open) {
    const muted = items.find((item) => item.muted);
    return muted
      ? [
          {
            id: 'show',
            label: t('connections.show'),
            action: () => run('attention.unmutedToast', muted, 'clear'),
          },
        ]
      : [];
  }
  return [
    {
      id: 'hide',
      label: t('connections.hide'),
      action: () => run('attention.acknowledgedToast', open, 'acknowledge'),
    },
    {
      id: 'snooze-1h',
      label: t('attention.oneHour'),
      action: () => run('attention.snoozedToast', open, 'snooze', '1h'),
    },
    {
      id: 'snooze-tomorrow',
      label: t('attention.tomorrow'),
      action: () => run('attention.snoozedToast', open, 'snooze', 'tomorrow'),
    },
  ];
}

/** What the panel says of a problem its reader has hidden. */
export function hiddenNote(attention: Attention[], source: Source) {
  const items = connectionItems(attention, source);
  if (!items.length || items.some((item) => !item.muted)) return undefined;
  const until = items[0].muted!.until;
  return until
    ? t('attention.snoozedUntil', { time: dateTime(until) })
    : t('connections.hiddenNote');
}
