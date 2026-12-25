import { readAmount } from './amount';
import { OUTCOME_LABELS } from './events';
import { midSentence, money } from './format';
import { locale, localized, t, type Message, type MessageKey } from './i18n';
import type { Dashboard, Localized, SettingField } from './types';

/** Shapes served by the notifications tool under /api/plugins/notify. */
export interface Channel {
  id: string;
  name: string;
  kind: string;
  config: Record<string, string | number | boolean | null>;
}
export interface ChannelKind {
  kind: string;
  label: Localized;
  fields: SettingField[];
}
export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  events: string[];
  outcomes?: string[];
  clusters: string[];
  users: string[];
  name_pattern: string;
  channels: string[];
  subject: string;
  body: string;
  include_log: boolean;
  agent: boolean;
  instructions: string;
}
export type RuleInput = Omit<Rule, 'id'>;
export interface Delivery {
  id: number;
  at: string;
  status: 'sent' | 'failed' | 'suppressed' | 'dropped' | 'grouped';
  count?: number;
  event?: number;
  digest?: number;
  events?: number[];
  rule?: string;
  rule_name?: string;
  channel?: string;
  channel_name?: string;
  subject?: string;
  error?: Message | null;
  notes?: string[];
  test?: boolean;
  /** What the message is about, where its title can be said in any language. */
  about?: {
    type: string;
    job?: string;
    cluster?: string;
    source?: string;
    machine?: string;
    outcome?: string;
    /** The elements of one array that ended alike. */
    tasks?: number;
    /** The limit a day's cost has passed. */
    limit?: number;
    currency?: string;
  };
}
/** One job, or one array, that sends a message when it ends. */
export interface Watch {
  id: string;
  name: string;
  job: string;
  channels: string[];
  /** It still waits, so its start is told as well. Absent on older services. */
  starts?: boolean;
}
export interface Watches {
  watches: Watch[];
  channels: Pick<Channel, 'id' | 'name' | 'kind'>[];
  /** Whether the service's computer can show notifications. */
  desktop: boolean;
  /** Channels whose latest message did not arrive. Absent on older services. */
  failing?: string[];
  /** Example data sends the whole page instead of that list. */
  log?: Delivery[];
}
export interface NotifyState {
  channels: Channel[];
  rules: Rule[];
  /** Absent on older services. */
  watches?: Watch[];
  kinds: ChannelKind[];
  event_types: string[];
  placeholders: string[];
  log: Delivery[];
  ai_ready: boolean;
  /** Running paid machines of which the idle alert can tell nothing. Absent on older services. */
  unwatched?: string[];
}

export const EMPTY_RULE: RuleInput = {
  name: '',
  enabled: true,
  events: ['job.finished'],
  outcomes: [
    'failed',
    'timeout',
    'out_of_memory',
    'node_fail',
    'boot_fail',
    'deadline',
    'preempted',
  ],
  clusters: [],
  users: [],
  name_pattern: '',
  channels: [],
  subject: '',
  body: '',
  include_log: false,
  agent: false,
  instructions: '',
};

/** What a rule reacts to, in the words of the switches beside it. */
export const EVENT_LABELS: Record<string, MessageKey> = {
  'job.finished': 'notify.tell.ended',
  'job.failed': 'notify.tell.failed',
  'job.started': 'notify.tell.started',
  'job.ended': 'notify.event.ended',
  'source.failed': 'notify.tell.source',
  'source.recovered': 'notify.tell.recovered',
  'machine.idle': 'notify.tell.idle',
  'cluster.down': 'notify.tell.down',
  'cost.limit': 'notify.tell.costLimit',
};

/** The failures every scheduler reports. */
const FAILURES = ['failed', 'timeout', 'out_of_memory', 'node_fail'];

/**
 * What most people want to be told about, in the order the page asks. `titles` are the names
 * a rule was saved under, in either language.
 */
export const SLOTS = [
  {
    id: 'failed',
    label: 'notify.tell.failed',
    name: 'notify.failedJobs',
    titles: ['Failed jobs', '失败的任务'],
    events: ['job.finished'],
    outcomes: EMPTY_RULE.outcomes!,
  },
  {
    id: 'finished',
    label: 'notify.tell.finished',
    name: 'notify.finishedJobs',
    titles: ['Finished jobs', '完成的任务'],
    events: ['job.finished'],
    outcomes: ['completed'],
  },
  {
    id: 'started',
    label: 'notify.tell.started',
    name: 'notify.startedJobs',
    titles: ['Started jobs', '开始的任务'],
    events: ['job.started'],
    outcomes: [],
  },
  {
    id: 'source',
    label: 'notify.tell.source',
    name: 'notify.brokenConnections',
    titles: ['Connection problems', '连接出问题'],
    events: ['source.failed'],
    outcomes: [],
  },
  {
    id: 'idle',
    label: 'notify.tell.idle',
    name: 'notify.idleMachines',
    titles: ['Idle machines', '闲置的机器'],
    events: ['machine.idle'],
    outcomes: [],
  },
  {
    id: 'cost',
    label: 'notify.tell.cost',
    name: 'notify.costlyDays',
    titles: ['Costly days', '花费超限'],
    events: ['cost.limit'],
    outcomes: [],
  },
  {
    id: 'down',
    label: 'notify.tell.down',
    name: 'notify.downClusters',
    titles: ['Clusters down', '停机的集群'],
    events: ['cluster.down'],
    outcomes: [],
  },
] as const satisfies readonly {
  id: string;
  label: MessageKey;
  name: MessageKey;
  titles: readonly string[];
  events: readonly string[];
  outcomes: readonly string[];
}[];
export type Slot = (typeof SLOTS)[number];
/** A question said by itself, away from the amount that completes one of them. */
export const slotText = (slot: Slot) =>
  t(slot.id === 'cost' ? 'notify.tell.costLimit' : slot.label);

/** The plain question a rule answers, if it is one of them with nothing narrowed. */
export function slotOf(rule: Rule): Slot['id'] | undefined {
  if (rule.clusters.length || rule.users.length || rule.name_pattern || rule.agent) return;
  const only = rule.events.length === 1 ? rule.events[0] : undefined;
  const outcomes = rule.outcomes ?? [];
  if (only === 'job.started') return 'started';
  if (only === 'machine.idle') return 'idle';
  if (only === 'cost.limit') return 'cost';
  if (only === 'cluster.down') return 'down';
  if (only === 'job.finished') {
    if (
      FAILURES.every((outcome) => outcomes.includes(outcome)) &&
      outcomes.every((outcome) => EMPTY_RULE.outcomes!.includes(outcome))
    )
      return 'failed';
    return outcomes.length === 1 && outcomes[0] === 'completed' ? 'finished' : undefined;
  }
  const source = ['source.failed', 'source.recovered'];
  if (rule.events.includes('source.failed') && rule.events.every((type) => source.includes(type)))
    return 'source';
}

/** Each question with the rule that answers it, and the rules that answer none of them. */
export function bySlot(rules: Rule[]) {
  const slots = SLOTS.map((slot) => ({
    slot,
    rule: rules.find((rule) => slotOf(rule) === slot.id),
  }));
  const others = rules.filter((rule) => !slots.some((item) => item.rule === rule));
  return { slots, others };
}

/** The rule that answers a question, saved under its own name. */
export function slotRule(slot: Slot, channels: string[]): RuleInput {
  const { events, outcomes } = slot;
  return {
    ...EMPTY_RULE,
    name: t(slot.name),
    events: [...events],
    outcomes: [...outcomes],
    channels,
  };
}

/** A name ComputeDeck gave itself, in whichever language it was in then, reads in this one. */
export function channelName(
  id: string | undefined,
  name: string | undefined,
  away = false,
): string {
  if (id === 'desktop' && (name === 'This computer' || name === '这台电脑'))
    return t(away ? 'watch.server' : 'watch.thisComputer');
  return name ?? id ?? '—';
}
export function ruleName(name: string): string {
  const slot = SLOTS.find((item) => (item.titles as readonly string[]).includes(name));
  return slot ? t(slot.name) : name;
}

/** Channels whose latest message did not arrive, by the log, newest first. */
export function failingIn(log: Delivery[]): string[] {
  const latest = new Map<string, string>();
  for (const { channel, status } of log)
    if (channel && (status === 'sent' || status === 'failed') && !latest.has(channel))
      latest.set(channel, status);
  return [...latest].filter(([, status]) => status === 'failed').map(([channel]) => channel);
}

/** The services a chat webhook can speak to; `json` is any other address. */
export const CHAT_SERVICES = ['slack', 'feishu', 'dingtalk', 'wecom', 'discord'];

/** The service a channel sends through, by which people know it. */
export function serviceOf(channel: Pick<Channel, 'kind' | 'config'>): string {
  return channel.kind === 'webhook' ? String(channel.config?.format ?? 'json') : channel.kind;
}

const SERVICE_NAMES: Record<string, MessageKey> = {
  slack: 'notify.service.slack',
  feishu: 'notify.service.feishu',
  dingtalk: 'notify.service.dingtalk',
  wecom: 'notify.service.wecom',
  discord: 'notify.service.discord',
  email: 'notify.service.email',
  json: 'notify.service.json',
};

/** A service by the name people know; a plugin's own kind by the name it gives. */
export function serviceName(service: string, kinds: ChannelKind[], away: boolean): string {
  if (service === 'desktop') return t(away ? 'watch.server' : 'watch.thisComputer');
  const key = SERVICE_NAMES[service];
  return key ? t(key) : localized(kinds.find((item) => item.kind === service)?.label) || service;
}

/** Why a message did not arrive, as one sentence, and what to do about it. */
export function notDelivered(reason: string, mend = '') {
  const ended = /[.。!?！？]$/.test(reason) ? reason : `${reason}${locale() === 'en' ? '.' : '。'}`;
  return t('notify.notDelivered', { reason: ended, mend }).trim();
}

/** What to do when a channel's messages do not arrive. */
export const mend = (kind: string, code: string | undefined) =>
  t(
    kind === 'desktop'
      ? 'notify.mend.desktop'
      : code === 'credential_unavailable'
        ? 'notify.mend.reference'
        : 'notify.mend',
  );

/** A sent message's title in the reader's language, where the service said what it is about. */
export function sentTitle(row: Delivery): string {
  if (row.test) return t('notify.testSubject');
  const about = row.about;
  if (!about) return row.subject ?? '—';
  const outcome = OUTCOME_LABELS[about.outcome ?? ''] ?? 'event.outcome.unknown';
  const values = {
    job: about.job ?? '—',
    cluster: about.cluster ?? '—',
    source: about.source ?? '—',
    machine: about.machine ?? '—',
    count: about.tasks ?? 0,
    limit: money(about.limit ?? null, about.currency ?? ''),
    outcome: midSentence(t(outcome)),
  };
  if (about.tasks) return t('notify.sent.tasks', values);
  const key = SENT_TITLES[about.type];
  return key ? t(key, values) : (row.subject ?? '—');
}
const SENT_TITLES: Record<string, MessageKey> = {
  'job.finished': 'notify.sent.finished',
  'job.failed': 'notify.sent.failed',
  'job.started': 'notify.sent.started',
  'job.ended': 'notify.sent.ended',
  array: 'notify.sent.array',
  lost: 'notify.sent.lost',
  'source.failed': 'notify.sent.sourceFailed',
  'source.recovered': 'notify.sent.sourceRecovered',
  'machine.idle': 'notify.sent.idle',
  'machine.running': 'notify.sent.running',
  'cost.limit': 'notify.sent.cost',
  'cluster.down': 'notify.sent.down',
};

/** Split "a, b; c" into trimmed, non-empty items. */
export function listOf(value: string): string[] {
  return value
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** The one value that tells a channel apart: an email's recipients. */
export function channelSummary(channel: Channel): string {
  return channel.kind === 'email' ? String(channel.config.recipients ?? '') : '';
}

/** Standard SMTP ports: 465 for implicit TLS (SSL), 587 for submission with or without STARTTLS. */
const SMTP_PORTS = ['465', '587'];

/** What an address says about sending from it, for the services many people have one with. */
const MAIL_SERVERS: Record<string, string> = {
  '126.com': 'smtp.126.com',
  '163.com': 'smtp.163.com',
  'fastmail.com': 'smtp.fastmail.com',
  'foxmail.com': 'smtp.qq.com',
  'gmail.com': 'smtp.gmail.com',
  'icloud.com': 'smtp.mail.me.com',
  'me.com': 'smtp.mail.me.com',
  'qq.com': 'smtp.qq.com',
  'yahoo.com': 'smtp.mail.yahoo.com',
};
export function mailServer(address: string) {
  const host = MAIL_SERVERS[address.trim().toLowerCase().split('@')[1]];
  // Apple's takes STARTTLS only; all of them take SSL otherwise.
  const security = host === 'smtp.mail.me.com' ? 'starttls' : 'ssl';
  return host && { host, security, port: security === 'ssl' ? '465' : '587' };
}

/**
 * The port an email channel form should show after its encryption changes, or null to keep
 * the port. A port the user typed is kept; an untouched standard port follows the encryption,
 * so choosing SSL does not leave the STARTTLS default 587 in place.
 */
export function smtpPortFor(security: string, port: string, touched: boolean): string | null {
  const current = port.trim();
  if (touched || !(current === '' || SMTP_PORTS.includes(current))) return null;
  const next = security === 'ssl' ? '465' : '587';
  return next === current ? null : next;
}

/** The currencies machines are priced in, the one costing most now first. */
export function currenciesInUse(data: Dashboard) {
  const rates = Object.entries(data.summary.spend?.rates ?? {}).sort((a, b) => b[1] - a[1]);
  return [
    ...new Set([
      ...rates.map(([currency]) => currency),
      ...data.instances.flatMap((item) =>
        item.hourly_cost != null && item.currency ? [item.currency] : [],
      ),
      ...Object.keys(data.cost_limits ?? {}),
    ]),
  ];
}

export const hasCostLimit = (data: Dashboard) => Object.keys(data.cost_limits ?? {}).length > 0;

/** What was typed as the limit in this currency, or why it cannot be one. */
export function readLimit(data: Dashboard, text: string, currency: string) {
  const limit = readAmount(text, currency);
  if (!limit?.amount) return { error: t('notify.limit.format') };
  // Each currency in use has a field of its own; with none in use yet, any may be typed.
  if (limit.currency !== currency && currenciesInUse(data).length)
    return { error: t('notify.limit.currency', { currency }) };
  return { limit };
}
