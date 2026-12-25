// What a cluster node's record says, in the words the list and the node's panel share.
import { holdsAllocation } from './domain';
import { number } from './format';
import { t } from './i18n';
import type { MessageKey } from './i18n';
import type { ComputeNode, Job } from './types';
import type { NodeCells } from './ui/board';

/** Scheduler words for a node that cannot take work, most serious first. */
const TROUBLE: [RegExp, MessageKey][] = [
  [/down/, 'clusters.state.down'],
  [/not_resp|\*/, 'clusters.state.silent'],
  [/drain/, 'clusters.state.drain'],
  [/maint/, 'clusters.state.maint'],
  [/reserved/, 'clusters.state.reserved'],
];
/** Scheduler words for a working node without GPU counts, fullest first. */
const WORKING: [RegExp, MessageKey][] = [
  [/alloc/, 'clusters.state.full'],
  [/mix/, 'clusters.state.mixed'],
  [/idle/, 'clusters.idle'],
];

/** The plain label for a node's state; `null` when the scheduler's word is not a common one. */
export function nodeStateKey(node: ComputeNode): MessageKey | null {
  if (/^FUTURE$/i.test(node.state)) return 'clusters.future';
  if (node.health_reason === 'no_partition') return 'clusters.noPartition';
  if (node.health === 'on_demand') return 'clusters.onDemand';
  // Power flags say how a node saves energy, not that it is down.
  const words = node.state.toLowerCase().replace(/power(?:ed|ing)?_(?:down|up)/g, '');
  const trouble = TROUBLE.find(([pattern]) => pattern.test(words))?.[1];
  // An unavailable node is never called free or in use, whatever else its state lists.
  if (trouble || node.health === 'unavailable') return trouble ?? null;
  // The GPU counts decide, so the word never contradicts the number beside it.
  const { gpu_count: count, gpu_allocated: used, health } = node;
  if (health === 'usable' && count && used != null)
    return used >= count ? 'clusters.state.full' : used ? 'clusters.state.mixed' : 'clusters.idle';
  return WORKING.find(([pattern]) => pattern.test(words))?.[1] ?? null;
}

/** States that say all there is to say: the scheduler's own word and reason add nothing. */
export const PLANNED: (MessageKey | null)[] = [
  'clusters.noPartition',
  'clusters.future',
  'clusters.onDemand',
];

/** A node that is out for a reason only the cluster can tell. */
export const unexplained = (node: ComputeNode) =>
  node.health === 'unavailable' && !node.reason && !PLANNED.includes(nodeStateKey(node));

/** A node's state as its row reads: plain words, or the scheduler's own for an uncommon state. */
export function nodeStateText(node: ComputeNode) {
  const key = nodeStateKey(node);
  return key ? t(key) : node.state;
}

/** GPUs of a node that a job could get now; null when the node cannot take work or does not say. */
export const freeGpus = ({ health, gpu_count: count, gpu_allocated: used }: ComputeNode) =>
  health === 'usable' && count && used != null ? Math.max(0, count - used) : null;

/** CPU cores a job could get now, under the same conditions. */
export const freeCores = ({ health, cpu_count: count, cpu_allocated: used }: ComputeNode) =>
  health === 'usable' && count != null && used != null ? Math.max(0, count - used) : null;

const TB = 1024 ** 2;

/** "180 of 512 GB", as people say it: a unit both figures share is said once. Rounded down. */
export function memoryText(free: number, total: number) {
  // Nothing free of a large node is "0 of 2 TB".
  const units = [free || total, total].map((mb) => (mb >= TB ? 'TB' : 'GB'));
  const [used, count] = [free, total].map((mb, index) =>
    number(units[index] === 'TB' ? Math.floor((mb * 10) / TB) / 10 : Math.floor(mb / 1024)),
  );
  return t('clusters.ofCount', {
    used: units[0] === units[1] ? used : `${used} ${units[0]}`,
    count: `${count} ${units[1]}`,
  });
}

/** A node's GPUs as cells; a node that does not say how many are in use has none. */
export function cellsOf(node: ComputeNode): NodeCells | null {
  const count = node.gpu_count;
  const usable = node.health === 'usable';
  if (!count || (usable && node.gpu_allocated == null) || node.health === 'unknown') return null;
  const used = usable ? Math.min(count, node.gpu_allocated!) : 0;
  const demand = node.health === 'on_demand' ? count : 0;
  return {
    key: node.id,
    used,
    free: usable ? count - used : 0,
    off: usable ? 0 : count - demand,
    demand,
    title: `${node.name} · ${usable ? t('clusters.nodeUse', { used, count }) : nodeStateText(node)}`,
  };
}

/** One name out of Slurm's folded "gpu-[01-04,07]"; any other name is itself. */
function unfold(name: string): string[] {
  const folded = /^([^[]*)\[([\d,-]+)\](.*)$/.exec(name);
  if (!folded) return [name];
  const [, head, ranges, tail] = folded;
  const ends = unfold(tail);
  return ranges.split(',').flatMap((range) => {
    const [from, to = from] = range.split('-');
    // No cluster has ranges of this size: a bound against a garbled list.
    const length = Math.min(4096, Math.max(0, Number(to) - Number(from) + 1));
    return Array.from({ length }, (_, index) =>
      String(Number(from) + index).padStart(from.length, '0'),
    ).flatMap((number) => ends.map((end) => head + number + end));
  });
}

/** The node names in a scheduler's list: "a,b", or Slurm's folded "a-gpu-[01-04,07],b". */
export function hostNames(list: string): string[] {
  // A comma inside brackets belongs to a range.
  return (list.match(/(?:[^,[\]]|\[[^\]]*\])+/g) ?? []).flatMap((name) => unfold(name.trim()));
}

export function jobsOnNode(jobs: Job[], node: ComputeNode) {
  return jobs.filter(
    (job) =>
      job.cluster_id === node.cluster_id && !!job.node && hostNames(job.node).includes(node.name),
  );
}

/**
 * GPUs in use on a node that these jobs, all on it, do not account for. Null where that cannot be
 * told: the node did not say its use, or a job did not say its GPUs or spreads them over several
 * nodes.
 */
export function otherGpus(node: ComputeNode, jobs: Job[]) {
  if (node.health !== 'usable' || node.gpu_allocated == null) return null;
  let listed = 0;
  for (const job of jobs.filter(holdsAllocation)) {
    if (job.gpu_count == null || (job.gpu_count > 0 && hostNames(job.node!).length > 1))
      return null;
    listed += job.gpu_count;
  }
  return Math.max(0, node.gpu_allocated - listed);
}
