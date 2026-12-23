import { relativeTime, sourceHasData } from './domain';
import { expectedStart, jobReason, jobWaiting, relativeStart, waitsOnItself } from './jobFacts';
import { locale, t, type MessageKey } from './i18n';
import {
  comparePlans,
  type PlanObservation,
  type PlanOption,
  type PlanRequest,
  type QosRule,
  type Verdict,
} from './plan';
import type { Job } from './types';

export const RULES: Record<QosRule['kind'], Partial<Record<QosRule['effect'], MessageKey>>> = {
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

type Effect = 'supports' | 'lowers' | 'unknown' | 'neutral' | 'ranking';
export interface PlanFactor {
  key: 'free' | 'oneNode' | 'limit' | 'queue' | 'wall' | 'access' | 'age';
  value: string;
  effect: Effect;
  evidence: PlanObservation[];
}

const number = (value: number | null) =>
  value == null ? t('status.unknown') : value === Infinity ? t('plan.noLimit') : String(value);
const enough = (value: number | null, request: number): Effect =>
  value == null ? 'unknown' : value >= request ? 'supports' : 'lowers';

export function duration(hours: number) {
  return hours >= 48 && hours % 24 === 0
    ? t('plan.days', { count: hours / 24 })
    : t('plan.hours', { count: Math.round(hours * 10) / 10 });
}

/** "login bob · QoS long": what an option submits with on its cluster, each part named. */
export function optionIdentity(option: PlanOption) {
  return [
    option.source.username && t('plan.option.login', { name: option.source.username }),
    option.qos && t('plan.option.qos', { name: option.qos }),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** "Cluster A · login bob · QoS long". */
export function optionName(option: PlanOption) {
  return [option.source.name, optionIdentity(option)].filter(Boolean).join(' · ');
}

export function planFactors(option: PlanOption, request: PlanRequest): PlanFactor[] {
  const { evidence } = option;
  const all = [...evidence.nodes, ...evidence.limits, ...evidence.jobs, ...evidence.access];
  const knownAge = all.every((item) => item.at != null);
  const current = all.every(
    ({ source }) =>
      source.enabled &&
      source.last_success &&
      !source.stale &&
      !source.error &&
      ['ready', 'syncing'].includes(source.status),
  );
  const age = knownAge ? all.map((item) => item.at!).sort()[0] : null;
  const degraded =
    sourceHasData(option.source, 'nodes') && option.source.cluster_state === 'degraded';
  const unavailable =
    sourceHasData(option.source, 'nodes') && option.source.cluster_state === 'unavailable';
  const rules = option.rules
    .map((rule) => {
      const key = RULES[rule.kind][rule.effect];
      return key ? t(key, { count: rule.limit, limit: rule.limit, used: rule.used }) : '';
    })
    .join(locale() === 'zh-CN' ? '' : ' ');
  return [
    {
      key: 'free',
      value: [
        t('plan.factor.freeValue', {
          count: `${option.freeGpusPartial && option.freeGpus != null ? '≥ ' : ''}${number(option.freeGpus)}`,
        }),
        option.onDemandGpus ? t('plan.why.onDemand', { count: option.onDemandGpus }) : '',
        degraded ? t('plan.why.degraded') : '',
        unavailable ? t('plan.why.unavailable') : '',
      ]
        .filter(Boolean)
        .join(locale() === 'zh-CN' ? '' : ' '),
      effect: degraded || unavailable ? 'lowers' : enough(option.freeGpus, request.gpus),
      evidence: evidence.nodes,
    },
    {
      key: 'oneNode',
      value: t('plan.factor.oneNodeValue', {
        count: number(option.largestNodeFree),
        fit:
          option.largestNodeFree == null
            ? t('status.unknown')
            : t(
                option.largestNodeFree >= request.gpus
                  ? 'plan.compare.fits'
                  : 'plan.compare.notFit',
              ),
        requested: request.gpus,
      }),
      // Node fit is a tie-breaker only; it never changes the verdict.
      effect: option.largestNodeFree == null ? 'unknown' : 'ranking',
      evidence: evidence.nodes,
    },
    {
      key: 'limit',
      value: [
        t('plan.factor.limitValue', {
          limit: number(option.limit),
          used: number(option.used),
          room: number(option.headroom),
        }),
        rules,
      ]
        .filter(Boolean)
        .join(locale() === 'zh-CN' ? '' : ' '),
      effect:
        (option.headroom != null && option.headroom < request.gpus) ||
        option.rules.some((rule) => rule.effect === 'limit' || rule.effect === 'busy')
          ? 'lowers'
          : option.headroom == null || option.rules.some((rule) => rule.effect === 'doubt')
            ? 'unknown'
            : 'supports',
      evidence: [...evidence.limits, ...evidence.jobs],
    },
    {
      key: 'queue',
      value: `${t('plan.factor.queueValue', { jobs: number(option.queued), used: number(option.queuedForRoom), room: number(option.headroomAfterQueue) })}${option.contradiction ? `${locale() === 'zh-CN' ? '' : ' '}${t('plan.why.contradiction', option.contradiction)}` : ''}`,
      effect: option.contradiction
        ? 'lowers'
        : option.headroomAfterQueue == null
          ? 'unknown'
          : option.headroom != null &&
              option.headroom >= request.gpus &&
              option.headroomAfterQueue < request.gpus
            ? 'lowers'
            : option.headroom != null && option.headroom < request.gpus
              ? 'neutral'
              : 'supports',
      evidence: [...evidence.jobs, ...evidence.limits],
    },
    {
      key: 'wall',
      value: `${t('plan.factor.wallValue', { max: option.maxWallHours == null ? t('status.unknown') : duration(option.maxWallHours), requested: request.hours == null ? t('plan.factor.notEntered') : duration(request.hours) })}${request.hours == null || option.maxWallHours == null ? ` ${t('plan.factor.wallUnchecked')}` : ''}`,
      effect:
        request.hours == null || option.maxWallHours == null
          ? 'neutral'
          : enough(option.maxWallHours, request.hours),
      evidence: evidence.limits,
    },
    {
      key: 'access',
      value: t(`plan.factor.access.${option.access}`),
      effect: option.access === 'verified' ? 'supports' : 'lowers',
      evidence: evidence.access,
    },
    {
      key: 'age',
      value: t('plan.factor.ageValue', {
        age: age ? relativeTime(age) : t('status.unknown'),
        state: t(current ? 'plan.factor.current' : 'plan.factor.ageNotCurrent'),
      }),
      effect: current ? 'neutral' : 'lowers',
      evidence: all,
    },
  ];
}

/**
 * One sentence on why the best option is listed above the next: the first factor on which
 * they differ, with both values, or an honest tie.
 */
export function planComparison(best: PlanOption, next: PlanOption, request: PlanRequest) {
  // An option whose access was not checked is listed as "Unknown", below every estimate,
  // whatever its other numbers say.
  const factor =
    next.access === 'unknown' && best.access !== 'unknown'
      ? 'access'
      : comparePlans(best, next, request).factor;
  const value = (option: PlanOption) => {
    switch (factor) {
      case 'verdict':
        return option.verdict === 'none'
          ? t(request.gpuType ? 'plan.verdict.none' : 'plan.verdict.noGpus', {
              model: request.gpuType,
            })
          : t(`plan.verdict.${option.verdict}`);
      case 'oneNode':
        return option.largestNodeFree == null
          ? t('status.unknown')
          : t(option.largestNodeFree >= request.gpus ? 'plan.compare.fits' : 'plan.compare.notFit');
      case 'queue':
        return number(option.headroomAfterQueue);
      case 'free':
        return `${option.freeGpusPartial && option.freeGpus != null ? '≥ ' : ''}${number(option.freeGpus)}`;
      case 'access':
        return t(
          option.access === 'verified'
            ? 'plan.compare.verified'
            : option.access === 'not_associated'
              ? 'plan.compare.notVerified'
              : 'plan.compare.accessUnknown',
        );
      case 'tie':
        return '';
    }
  };
  return t(`plan.compare.${factor}`, {
    other: optionName(next),
    best: value(best),
    next: value(next),
  });
}

/** Verdicts of a request that cannot run there as asked. */
export const UNFIT: Verdict[] = ['none', 'unavailable', 'wall', 'limit'];

/** "on Cluster B as bob with QoS long": only what differs or is known. */
function submitWhere(option: PlanOption, job: Job) {
  return [
    option.source.cluster_id !== job.cluster_id &&
      t('plan.answer.on', { name: option.source.name }),
    option.source.username && t('plan.answer.as', { name: option.source.username }),
    option.qos && t('plan.answer.qos', { name: option.qos }),
  ]
    .filter(Boolean)
    .join(locale() === 'zh-CN' ? '' : ' ');
}

/**
 * What to do about a queued job, and below it how the job waits now. Known facts only: an
 * unknown duration or reason is left out, and nothing is promised to start.
 */
export function queueAnswer({
  job,
  cluster,
  driver,
  current,
  offline,
  best,
  others,
  machine,
}: {
  job: Job;
  cluster: string;
  driver: string;
  /** The job was in the latest collection of its login. */
  current: boolean;
  offline: boolean;
  best: PlanOption | null;
  /** Every accessible option other than the queue the job is in. */
  others: PlanOption[];
  /** A machine with enough matching GPUs free. */
  machine: { name: string; free: number; unknown: number } | undefined;
}) {
  const time = current ? jobWaiting(job) : '—';
  const waiting = t(
    !current
      ? 'plan.answer.last'
      : time === '—'
        ? 'plan.answer.waitingNoTime'
        : 'plan.answer.waiting',
    { time, cluster, user: job.user },
  );
  const reason = current ? jobReason(job, driver) : null;
  const parts = [
    reason && reason.label !== t('job.short.waiting')
      ? t('plan.answer.reason', { waiting, reason: reason.label })
      : t('plan.answer.noReason', { waiting }),
  ];
  const expected = current && expectedStart(job);
  if (expected) parts.push(t('plan.answer.expected', { when: relativeStart(expected) }));
  const now = parts.join(locale() === 'zh-CN' ? '' : ' ');
  return { lead: advice(), now };

  function advice() {
    if (waitsOnItself(job, driver)) return t('plan.answer.blocked');
    if (offline) return null;
    if (best)
      return t('plan.answer.submit', {
        where: submitWhere(best, job),
        verdict: t(best.verdict === 'likely' ? 'plan.answer.likely' : 'plan.answer.possible'),
      });
    if (machine)
      return t('plan.answer.machine', {
        name: machine.name,
        count: machine.unknown ? `≥ ${machine.free}` : machine.free,
      });
    if (!others.length) return t('plan.answer.only');
    const unknown = others.filter(
      (option) =>
        !UNFIT.includes(option.verdict) &&
        (option.access === 'unknown' || option.verdict === 'unknown'),
    ).length;
    return unknown ? t('plan.answer.unknown', { count: unknown }) : t('plan.answer.stay');
  }
}
