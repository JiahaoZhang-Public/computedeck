import { sameModel } from './format';
import { formatMessage, t } from './i18n';
export {
  relativeTime,
  dateTime,
  calendarDate,
  clockTime,
  money,
  runDuration,
  percentage,
} from './format';
import type { ComputeNode, Dashboard, GpuRow, Instance, Job, QosLimit, Source } from './types';

export function uniqueJobs(jobs: Job[]): Job[] {
  return [...new Map(jobs.map((job) => [job.id, job])).values()];
}
export function sourceHasData(source: Source, capability: string) {
  return (
    source.enabled &&
    !!source.last_success &&
    !source.stale &&
    !source.error &&
    ['ready', 'syncing'].includes(source.status) &&
    source.capabilities.includes(capability)
  );
}
/**
 * Slurm states in which a job holds its GPUs: starting on its nodes (CONFIGURING), running,
 * and finishing until the scheduler releases them (COMPLETING).
 */
export const RUNNING_STATES = ['CONFIGURING', 'RUNNING', 'COMPLETING', 'R', 'CF', 'CG'];
export const PENDING_STATES = ['PENDING', 'PD', 'Q', 'PEND', 'QUEUED'];
export function holdsAllocation(job: Pick<Job, 'state'>) {
  return RUNNING_STATES.includes(job.state.toUpperCase());
}
/** Instance GPU allocation lifecycle; kept in parity with drivers/cloud.py. */
export const INSTANCE_LIFECYCLE = {
  running: 'held',
  reported_running: 'held',
  stopped: 'not_held',
  terminated: 'not_held',
  deleted: 'not_held',
  desired_stopped: 'not_held',
  desired_terminated: 'not_held',
  desired_running: 'unknown',
  unknown: 'unknown',
  missing: 'unknown',
} as const;

export function instanceLifecycle(state: string | null | undefined) {
  const key = state?.toLowerCase() ?? '';
  return Object.hasOwn(INSTANCE_LIFECYCLE, key)
    ? INSTANCE_LIFECYCLE[key as keyof typeof INSTANCE_LIFECYCLE]
    : 'unknown';
}
/** Enabled cluster logins without a current job list, as selected by the server. */
export function jobsMissing(data: Pick<Dashboard, 'summary' | 'sources'>) {
  const ids = new Set(data.summary.jobs.missing_source_ids);
  return data.sources.filter((source) => ids.has(source.id));
}

/** Current jobs followed by the last known jobs of enabled, unmeasured logins. */
export function listedJobs(data: Pick<Dashboard, 'summary' | 'jobs'>) {
  const ids = new Set(data.summary.jobs.listed_ids);
  const currentIds = new Set(data.summary.jobs.current_ids);
  const jobs = uniqueJobs(data.jobs.filter((job) => ids.has(job.id)));
  return {
    jobs: [
      ...sortJobs(jobs.filter((job) => currentIds.has(job.id))),
      ...sortJobs(jobs.filter((job) => !currentIds.has(job.id))),
    ],
    stale: new Set(data.summary.jobs.missing_source_ids),
  };
}

/** How many jobs there are: exact when no login in scope lacks a current job list. */
export function jobCount(current: number, missing: number) {
  return missing ? partialCount(null, current) : current;
}

/** What is known of a total. That some of it is not known is said once on the page, in words. */
export function partialCount(total: number | null, known: number | null) {
  return total ?? (known || t('status.unknown'));
}

export function jobGpuResources(job: Job) {
  const pending = PENDING_STATES.includes(job.state.toUpperCase());
  return {
    requested: pending ? job.gpu_count : null,
    allocated: holdsAllocation(job) ? job.gpu_count : pending ? 0 : null,
  };
}
export function uniqueNodes(nodes: ComputeNode[]) {
  const result = new Map<string, ComputeNode>();
  for (const node of nodes) {
    const key = `${node.cluster_id}:${node.name}`;
    const previous = result.get(key);
    if (!previous || (node.observed_at ?? '') >= (previous.observed_at ?? ''))
      result.set(key, node);
  }
  return [...result.values()];
}

/**
 * Memory in MB a job could get now; null when the node cannot take work or does not say. Here, not
 * beside freeGpus in nodeFacts: plan.ts loads with the start page.
 */
export const freeMemory = ({ health, memory_mb: total, memory_allocated_mb: used }: ComputeNode) =>
  health === 'usable' && total != null && used != null ? Math.max(0, total - used) : null;

/**
 * A cluster's nodes as its logins list them: those of a current list first, then those that only
 * a login without one still remembers (`old`). A paused login, or one that does not list nodes,
 * shows none.
 */
export function clusterNodes(data: Pick<Dashboard, 'sources' | 'nodes'>, clusterId: string) {
  const logins = data.sources.filter(
    (source) =>
      source.enabled && source.cluster_id === clusterId && source.capabilities.includes('nodes'),
  );
  const listing = new Set(logins.map((source) => source.id));
  const current = new Set(
    logins.filter((source) => sourceHasData(source, 'nodes')).map((source) => source.id),
  );
  const own = data.nodes.filter(
    (node) => node.cluster_id === clusterId && listing.has(node.source_id),
  );
  const seen = uniqueNodes(own.filter((node) => current.has(node.source_id)));
  const names = new Set(seen.map((node) => node.name));
  const old = uniqueNodes(own.filter((node) => !names.has(node.name)));
  return { nodes: [...seen, ...old], old: new Set(old.map((node) => node.id)) };
}
/**
 * GPUs an instance holds: those with processes or significant memory use over SSH, the
 * allocation a provider lists otherwise. A machine added by hand counts only what an SSH
 * check measured, never the GPUs typed in.
 */
export function instanceAllocation(instance: Instance): number | null {
  return instance.manual || instance.metrics_scope === 'host_visible'
    ? (instance.gpu_allocated ?? null)
    : instance.gpu_count;
}
/** Running, with GPUs whose use is neither reported nor seen in its processes. */
export const notMeasured = (instances: Instance[]) =>
  instances.filter(
    (item) =>
      instanceLifecycle(item.state) === 'held' &&
      item.gpu_count !== 0 &&
      item.gpu_utilization == null &&
      !((item.manual || item.metrics_scope === 'host_visible') && item.gpu_allocated != null),
  );
/** The hourly price applies while an instance runs; a stopped or terminated one is not billed at it. */
export function runningPrice(item: Instance): number | null {
  return instanceLifecycle(item.state) === 'held' ? item.hourly_cost : null;
}
export function runningSince(item: Instance) {
  if (instanceLifecycle(item.state) !== 'held') return null;
  for (const [origin, at] of [
    ['provider', item.started_at],
    ['observed', item.seen_running_since],
  ] as const) {
    if (at && Number.isFinite(Date.parse(at))) return { at, origin };
  }
  return null;
}
/** Freeze estimates at the last listing when collection is no longer current. */
export function runningHours(item: Instance, source?: Source, now = Date.now()) {
  const since = runningSince(item);
  if (!since) return null;
  const current = source ? sourceHasData(source, 'instances') : false;
  const asOf = current ? null : (source?.last_success ?? null);
  const end = current ? now : asOf ? Date.parse(asOf) : NaN;
  const hours = (Math.min(end, now) - Date.parse(since.at)) / 3600000;
  return Number.isFinite(hours) && hours >= 0 ? { ...since, hours, asOf } : null;
}
export function costThisRun(item: Instance, source?: Source, now = Date.now()) {
  const run = runningHours(item, source, now);
  const price = runningPrice(item);
  return run && price != null && item.currency ? price * run.hours : null;
}
export function elapsedSeconds(value: string | null | undefined) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec((value ?? '').trim());
  if (!match) return 0;
  const [, days = '0', hours = '0', minutes, seconds] = match;
  return Number(days) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}
export function sortJobs(jobs: Job[]): Job[] {
  const rank = (job: Job) =>
    holdsAllocation(job) ? 0 : job.state.toUpperCase() === 'PENDING' ? 1 : 2;
  return [...jobs].sort(
    (a, b) => rank(a) - rank(b) || elapsedSeconds(b.elapsed) - elapsedSeconds(a.elapsed),
  );
}

export type JobArray = {
  id: string;
  name: string;
  cluster_id: string;
  array_id: string;
  jobs: Job[];
  running: number;
  pending: number;
  other: number;
  heldGpus: number | string;
  unknownGpus: number;
  /** What the queued elements ask for; a lower bound when some do not say. */
  requestedGpus: number | string;
  qos: string | null;
  qosMixed: boolean;
  partition: string | null;
  partitionMixed: boolean;
  pendingReasons: Job[];
};

/** Never looked at, though it could be: a different thing from a reading that says nothing. */
export const unchecked = (item: Instance) =>
  item.ssh_status === 'unverified' && !item.last_probe_attempt && !!item.host;

export function arrayLabel(id: string): string {
  return id.endsWith('[]') ? id : `[${id}]`;
}

/** A shared array fact; unknown values are distinct from differing values. */
export function arrayField(jobs: Job[], field: 'user' | 'qos' | 'partition' | 'account') {
  const value = jobs[0]?.[field] ?? null;
  const mixed = jobs.some((job) => (job[field] ?? null) !== value);
  return { value: mixed ? null : value, mixed };
}

/**
 * Fold an ordered list: items that share a key become one list in the first one's place.
 * An item without a key, or the only one with its key, stays as it is.
 */
export function foldRepeats<T>(items: T[], keyOf: (item: T) => string | null): (T | T[])[] {
  const members = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key == null) continue;
    const same = members.get(key) ?? [];
    same.push(item);
    members.set(key, same);
  }
  const shown = new Set<T[]>();
  return items.flatMap((item): (T | T[])[] => {
    const key = keyOf(item);
    const same = key == null ? undefined : members.get(key);
    if (!same || same.length < 2) return [item];
    if (shown.has(same)) return [];
    shown.add(same);
    return [same];
  });
}

export function runKey(job: Pick<Job, 'cluster_id' | 'array_id'>) {
  return job.array_id ? `${job.cluster_id}:${job.array_id}` : null;
}

/**
 * Whether a panel's address names this task: it names a whole run, or "cluster:48200~3,30-39" for
 * the tasks of it that a search or a view left.
 */
export function inRun(job: Job, address: string) {
  const [run, some] = address.split('~');
  const index = Number(job.array_index);
  return (
    runKey(job) === run &&
    (!some ||
      some.split(',').some((range) => {
        const [from, to = from] = range.split('-').map(Number);
        return index >= from && index <= to;
      }))
  );
}

/** Group the already filtered, ordered list; the first element determines each group's rank. */
export function groupArrays(jobs: Job[]): (Job | JobArray)[] {
  return foldRepeats(jobs, runKey).map((elements): Job | JobArray => {
    if (!Array.isArray(elements)) return elements;
    const [job] = elements;
    const held = elements.filter(holdsAllocation);
    const pending = elements.filter((item) => PENDING_STATES.includes(item.state.toUpperCase()));
    const known = held.reduce((sum, item) => sum + (item.gpu_count ?? 0), 0);
    const unknown = held.filter((item) => item.gpu_count == null).length;
    const asked = pending.reduce((sum, item) => sum + (item.gpu_count ?? 0), 0);
    const unasked = pending.some((item) => item.gpu_count == null);
    const reasons = new Map<string, Job[]>();
    for (const item of pending) {
      if (item.reason == null) continue;
      const same = reasons.get(item.reason) ?? [];
      same.push(item);
      reasons.set(item.reason, same);
    }
    const qos = arrayField(elements, 'qos');
    const partition = arrayField(elements, 'partition');
    return {
      id: `${job.cluster_id}:${job.array_id}`,
      name: job.name,
      cluster_id: job.cluster_id,
      array_id: job.array_id!,
      jobs: elements,
      running: held.length,
      pending: pending.length,
      other: elements.length - held.length - pending.length,
      heldGpus: partialCount(unknown ? null : known, known),
      unknownGpus: unknown,
      requestedGpus: partialCount(unasked ? null : asked, asked),
      qos: qos.value,
      qosMixed: qos.mixed,
      partition: partition.value,
      partitionMixed: partition.mixed,
      pendingReasons: [...reasons.values()]
        .sort((a, b) => b.length - a.length)
        .map((items) => items[0]),
    };
  });
}
/** GPU entries in a Slurm TRES list; typed and total entries are distinct constraints. */
export function gpuTres(tres: string | null | undefined) {
  return (tres ?? '').split(',').flatMap((entry) => {
    const match = /^gres\/gpu(?::([^=]+))?=(\d+|N)$/.exec(entry.trim());
    return match
      ? [
          {
            model: (match[1] ?? '').toLowerCase(),
            value: match[2] === 'N' ? Infinity : Number(match[2]),
          },
        ]
      : [];
  });
}

/** A total limit, or the strictest total/model limit when a model is selected. */
export function qosGpuLimit(qos: QosLimit, model = ''): number | null {
  const tres = qos.limits?.MaxTRESPU;
  if (!tres) return null;
  const entries = gpuTres(tres);
  const applicable = entries.filter(
    (entry) => !entry.model || (model && entry.model === model.toLowerCase()),
  );
  if (applicable.length) return Math.min(...applicable.map((entry) => entry.value));
  // A typed-only limit does not establish a total limit for an unspecified model.
  if (!model && entries.some((entry) => entry.model)) return null;
  return /(?:^|,)\s*gres\/gpu(?::[^=,]+)?=/.test(tres) && !entries.length ? null : Infinity;
}

/**
 * This login's use against MaxTRESPU, when the scheduler reports it: Slurm under `usage`,
 * a Kubernetes quota as `UsedTRESPU` among its limits.
 */
export function qosUsedTres(qos: QosLimit): string | null {
  return qos.usage?.MaxTRESPU ?? qos.limits?.UsedTRESPU ?? null;
}

/** GPUs counted against the total limit, when reported by the scheduler. */
export function qosGpuUsed(qos: QosLimit): number | null {
  return gpuTres(qosUsedTres(qos)).find((entry) => !entry.model)?.value ?? null;
}

export function gpuMatchesModel(gpu: GpuRow, model: string) {
  return !model || sameModel(gpu.name, model);
}

/** Only the driver's explicit free state is evidence; unknown never becomes free. */
export function freeGpuIndexes(instance: Instance, model: string) {
  return (instance.gpus ?? [])
    .filter((gpu) => gpu.in_use === false && gpuMatchesModel(gpu, model))
    .flatMap((gpu) => (gpu.index == null ? [] : [gpu.index]));
}

/** Entered by hand or read over SSH, not a provider's listing: its price is only what was given. */
export const ownMachine = (item: Instance, source: Source | undefined) =>
  !!item.manual || !source || source.driver === 'ssh';

/** Rented machines that nobody can tell to be idle: how busy their GPUs are is not known. */
export const unwatched = (data: Pick<Dashboard, 'sources'>, instances: Instance[]) =>
  notMeasured(instances).filter(
    (item) =>
      !ownMachine(
        item,
        data.sources.find(({ id }) => id === item.source_id),
      ),
  );

export function lowUseText(item: Instance, settings = { threshold: 10, window_minutes: 60 }) {
  const usage = item.low_use;
  if (!usage || usage.state !== 'low') return '';
  return formatMessage({
    code: 'instance_low_use',
    threshold: settings.threshold,
    minutes: usage.covered_minutes,
    samples: usage.samples,
    origin: usage.origin,
    currency: item.currency,
    cost: item.hourly_cost == null ? null : (item.hourly_cost * usage.covered_minutes) / 60,
  });
}

/** Clusters are connected and none was ever read: nothing to list yet, not even a zero. */
export function clustersUnread({ sources }: Dashboard) {
  const clusters = sources.filter((source) => source.kind === 'cluster' && source.enabled);
  return clusters.length > 0 && clusters.every((source) => !source.last_success);
}
/** No machine, and no account or SSH host that could report one. */
export const noMachines = ({ instances, sources }: Dashboard) =>
  !instances.length &&
  !sources.some((source) => source.kind === 'cloud' || source.driver === 'ssh');
