import { expectedStart, jobReason, relativeStart, waitedNow } from './jobFacts';
import { locale, t, type MessageKey } from './i18n';
import { inTerms } from './labels';
import { memoryShort, wallUnknown } from './plan';
import type { PlanOption, PlanRequest, QosRule, Verdict } from './plan';
import type { Job, NodeSummary } from './types';

const RULES: Record<QosRule['kind'], Partial<Record<QosRule['effect'], MessageKey>>> = {
  perJob: { limit: 'plan.why.perJob' },
  jobs: { limit: 'plan.why.jobs' },
  submit: { limit: 'plan.why.submit' },
  group: {
    limit: 'plan.why.groupLimit',
    busy: 'plan.why.groupBusy',
    doubt: 'plan.why.groupUnknown',
  },
  typed: { doubt: 'plan.why.typed' },
};

/**
 * Why a queue is not simply "should start now", a sentence each; none when its figures (held
 * against the limit, maximum time) already say it.
 */
export function explain(option: PlanOption, request: PlanRequest, nodes: NodeSummary) {
  const parts: string[] = [];
  const key: Record<Verdict, MessageKey | null> = {
    likely: null,
    possible:
      option.headroom == null
        ? 'plan.why.possibleLimit'
        : option.freeGpus == null
          ? 'plan.why.possibleFree'
          : null,
    behind: 'plan.why.behind',
    busy: option.jobLimit
      ? 'plan.why.jobLimit'
      : memoryShort(option, request)
        ? 'plan.why.memoryShort'
        : 'plan.why.busy',
    memory: 'plan.why.memory',
    limit: null,
    wall: null,
    unknown: wallUnknown(option, request) ? null : 'plan.why.unknown',
    unavailable: null,
    denied: 'plan.why.denied',
    none: request.gpuType ? 'plan.why.none' : 'plan.why.noGpus',
  };
  // In words of nodes: "0 usable · 2 unavailable" reads as a count of something else.
  if (option.verdict === 'unavailable')
    parts.push(
      nodes.abnormal < nodes.nodes
        ? t('plan.down.some')
        : nodes.nodes === 2
          ? t('plan.down.both')
          : t('plan.down.all', { count: nodes.nodes }),
    );
  const { rule } = option;
  const ruleText = rule && RULES[rule.kind][rule.effect];
  // "Room for about 0" is no room.
  const none = option.verdict === 'behind' && (option.headroomAfterQueue ?? 1) <= 0;
  const reason = none ? 'plan.why.behindFull' : key[option.verdict];
  if (rule && ruleText)
    parts.push(t(ruleText, { count: rule.limit, limit: rule.limit, used: rule.used }));
  else if (reason) {
    // Where not every node was read there may be more free: "at least", as the page says it.
    const atLeast =
      reason === 'plan.why.possibleLimit' && option.freeGpusPartial && option.freeGpus != null;
    parts.push(
      t(atLeast ? 'plan.why.possibleLimit.part' : reason, {
        free: option.freeGpus ?? t('status.unknown'),
        headroom: option.headroom,
        queued: option.queuedForRoom,
        count: option.queuedForRoom,
        left:
          option.headroomAfterQueue == null
            ? t('status.unknown')
            : Math.max(0, option.headroomAfterQueue),
        used: option.used,
        limit: option.limit,
        max: option.maxWallHours == null ? null : duration(option.maxWallHours),
        model: request.gpuType,
        job: option.jobLimit?.name,
        memory: request.memory,
      }),
    );
  }
  if (option.contradiction) parts.push(contradictionText(option));
  if (option.scattered && option.verdict === 'possible') parts.push(t('plan.why.scattered'));
  if (
    (option.verdict === 'likely' || option.verdict === 'possible') &&
    option.queuedForRoom == null &&
    (option.queuedGpus == null ||
      (request.gpuType && option.headroom != null && option.headroomAfterQueue == null))
  )
    parts.push(t('plan.why.queueUnknown'));
  if (option.source.cluster_state === 'degraded') parts.push(t('plan.why.degraded'));
  return parts.map((text) => inTerms(text, option.source.driver));
}

/** Sentences of one paragraph: Chinese puts no space between them. */
export function joined(sentences: (string | false | null | undefined)[]) {
  return sentences.filter(Boolean).join(sentenceGap());
}

/** What stands between two sentences: Chinese full stops need no space after them. */
export const sentenceGap = () => (locale() === 'zh-CN' ? '' : ' ');

export function duration(hours: number) {
  return hours >= 48 && hours % 24 === 0
    ? t('plan.days', { count: hours / 24 })
    : t('plan.hours', { count: Math.round(hours * 10) / 10 });
}

/** "Cluster A · login bob · queue long". */
export function optionName({ source, qos }: PlanOption) {
  return [
    source.name,
    source.username && t('plan.option.login', { name: source.username }),
    qos && inTerms(t('plan.option.qos', { name: qos }), source.driver),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The reader's job that waits on a limit these figures do not show, its reason in words. */
export function contradictionText({ contradiction, source }: PlanOption) {
  if (!contradiction) return '';
  const { job, reason } = contradiction;
  const why = jobReason({ state: 'PENDING', reason }, source.driver)?.label ?? reason;
  // Inside the sentence its first letter is small.
  return t('plan.why.contradiction', { job, reason: why.charAt(0).toLowerCase() + why.slice(1) });
}

/**
 * How the queued job the request came from waits now. Known facts only: an unknown duration or
 * reason is left out, and nothing is promised to start.
 */
export function queuedLine({
  job,
  cluster,
  driver,
  current,
}: {
  job: Job;
  cluster: string;
  driver: string;
  /** The job was in the latest collection of its login. */
  current: boolean;
}) {
  const time = current ? waitedNow(job) : '—';
  const waiting = t(
    !current
      ? 'plan.answer.last'
      : time === '—'
        ? 'plan.answer.waitingNoTime'
        : 'plan.answer.waiting',
    { name: job.name, time, cluster, user: job.user },
  );
  const reason = current ? jobReason(job, driver) : null;
  const expected = current && expectedStart(job);
  return joined([
    reason && reason.label !== t('job.short.waiting')
      ? t('plan.answer.reason', { waiting, reason: reason.label })
      : t('plan.answer.noReason', { waiting }),
    expected && t('plan.answer.expected', { when: relativeStart(expected) }),
  ]);
}
