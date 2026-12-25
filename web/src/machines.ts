/** The machines there are, outside clusters: one count and one state for each, wherever said. */
import { instanceAllocation, instanceLifecycle } from './domain';
import { locale, t, type MessageKey } from './i18n';
import { machineOptions } from './plan';
import { sshKeyRefused, machineState, stateName, stateOf } from './standing';
import type { Dashboard, Instance, Source } from './types';

export type MachineState =
  'held' | 'not_held' | 'unknown' | 'failing' | 'refused' | 'off' | 'unread' | 'paused';

/** A machine that was listed or entered, or an SSH connection with none read from it yet. */
export type Machine = { key: string; name: string; state: MachineState } & (
  { item: Instance; source?: Source } | { item?: undefined; source: Source }
);

function stateOfListed(item: Instance, source: Source | undefined): MachineState {
  if (source && !source.enabled) return 'paused';
  // A connection that fails now says more than the reading it left behind.
  const connection = source?.driver === 'ssh' && stateOf(source);
  if (connection === 'failing' || connection === 'refused') return connection;
  const life = instanceLifecycle(item.state);
  // What SSH says of a machine that is not known to run comes before what its provider says.
  return life === 'unknown' ? (machineState(item) ?? life) : life;
}

export function allMachines({
  instances,
  sources,
}: Pick<Dashboard, 'instances' | 'sources'>): Machine[] {
  const listed = instances.map((item): Machine => {
    const source = sources.find((entry) => entry.id === item.source_id);
    return { key: item.id, name: item.name, item, source, state: stateOfListed(item, source) };
  });
  const unread = sources
    .filter(
      (source) =>
        source.driver === 'ssh' && !instances.some((item) => item.source_id === source.id),
    )
    .map((source): Machine => {
      const failed = sshKeyRefused(source.error) ? 'refused' : source.error && 'failing';
      const state = !source.enabled ? 'paused' : failed || 'unread';
      return { key: source.id, name: source.name, source, state };
    });
  return [...listed, ...unread];
}

/** "8 machines, 6 running": every machine counted is in one of the states it shows. */
export function counted(machines: Machine[]) {
  const total = machines.length;
  if (!total) return t('cloud.noneRunning');
  const count = (...states: MachineState[]) =>
    machines.filter((each) => states.includes(each.state)).length;
  const said = (found: number, some: MessageKey, all: MessageKey) =>
    found > 0 && t(found < total ? some : all, { count: found });
  return [
    t('cloud.machines', { count: total }),
    count('held') > 0 && t('cloud.running', { count: count('held') }),
    // "None running" only where every machine is known not to.
    count('not_held') === total && t('cloud.noneOf'),
    said(count('failing', 'refused'), 'cloud.failedOf', 'cloud.failedAll'),
    said(count('off'), 'cloud.offOf', 'cloud.offAll'),
    said(count('unread'), 'cloud.unreadOf', 'cloud.noneRead'),
    said(count('paused'), 'cloud.pausedOf', 'cloud.pausedAll'),
    count('unknown') > 0 && t('cloud.unknownOf', { count: count('unknown') }),
  ]
    .filter(Boolean)
    .join(locale() === 'en' ? ', ' : '，');
}

/** A state that keeps a machine from being known to run, by the name it has everywhere. */
export function machineStateName(state: MachineState) {
  if (state === 'held') return t('status.running');
  if (state === 'not_held') return t('status.stopped');
  return state === 'unknown' ? t('machine.stateUnknown') : stateName(state);
}

/** Idle by its GPU use, while a program still holds a GPU of it: stopping it ends that program. */
export const idleButHeld = (item: Instance) =>
  item.low_use?.state === 'low' &&
  (item.manual || item.metrics_scope === 'host_visible') &&
  !!instanceAllocation(item);

/** What a running machine's GPUs do, or that nothing measures it; null where it has none. */
export function gpuUseText(item: Instance) {
  if (item.gpu_utilization != null)
    return t('cloud.busy', { value: Math.round(item.gpu_utilization) });
  const used =
    item.manual || item.metrics_scope === 'host_visible' ? instanceAllocation(item) : null;
  if (used != null && item.gpu_count) return t('cloud.gpusInUse', { used, count: item.gpu_count });
  return item.gpu_count === 0 ? null : t('cloud.notMeasured');
}

/** A request any free GPU answers: whether Where to run can offer a machine at all. */
const ANY_GPU = { gpus: 1, gpuType: '', hours: null };

/**
 * What the machines have free now, by the reading of each GPU that Where to run goes by.
 * `known` is false where a machine that may have a free one cannot be told; `why` says what
 * keeps a running one from it, which its state does not.
 */
export function freeOnMachines(
  data: Pick<Dashboard, 'sources' | 'instances'>,
  machines: Machine[],
) {
  const options = machineOptions(data, ANY_GPU);
  const read = new Map(options.map((option) => [option.instance.id, option]));
  const spare = (machine: Machine) => read.get(machine.key)?.free ?? null;
  // One that is stopped, or has no GPU, has none to give.
  const holding = machines.filter(
    ({ item, state }) => state !== 'not_held' && item?.gpu_count !== 0,
  );
  const untold = holding.filter((machine) => read.get(machine.key)?.unknown !== 0);
  const running = untold.find(({ state }) => state === 'held')?.item;
  const why: MessageKey | undefined =
    running &&
    (running.manual || running.metrics_scope === 'host_visible'
      ? 'plan.none.noReading'
      : 'plan.none.account');
  return {
    spare,
    /** Where to run can name a machine for a job. */
    offered: options.some(({ free }) => free > 0),
    free: holding.reduce((sum, machine) => sum + (spare(machine) ?? 0), 0),
    gpus: holding.length > 0,
    known: !untold.length,
    why,
  };
}
