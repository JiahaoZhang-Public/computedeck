import { instanceLifecycle, ownMachine } from './domain';
import { listText, t } from './i18n';
import type { Dashboard, Instance } from './types';

/** Machines that may run now and are in no rate or sum: nobody has said what they cost. */
export function notCounted({ summary, sources }: Dashboard, instances: Instance[]) {
  const unpriced = new Set((summary.spend?.unpriced ?? []).map(({ subject }) => subject.id));
  // The service leaves a machine entered by hand or read over SSH out of the spending until it
  // has a price, so it is not among those it names.
  const own = (item: Instance) => {
    const source = sources.find(({ id }) => id === item.source_id);
    return ownMachine(item, source) && !item.same_node && (item.manual || !!source?.enabled);
  };
  const running = (item: Instance) => Number(instanceLifecycle(item.state) === 'held');
  const names = instances
    .filter(
      (item) =>
        instanceLifecycle(item.state) !== 'not_held' &&
        item.hourly_cost == null &&
        (unpriced.has(item.id) || own(item)),
    )
    .sort((a, b) => running(b) - running(a))
    .map((item) => item.name);
  if (!names.length) return '';
  const said =
    names.length > 4
      ? [...names.slice(0, 3), t('partial.others', { count: names.length - 3 })]
      : names;
  return t('usage.notCounted', { names: listText(said) });
}
