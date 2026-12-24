import { ownMachine } from '../domain';
import { gpuModel } from '../format';
import { t } from '../i18n';
import { allMachines, freeOnMachines, machineStateName, type Machine } from '../machines';
import { routeHash } from '../routes';
import { alarm, readingOff, stateName } from '../standing';
import { Item, List } from '../ui/board';
import { joined } from './JobRows';
import { TurnOn } from './machineParts';
import { Unread } from './SetupGuide';
import type { Ctx } from './shared';
import './cloud.css';

/** Why none of a machine's GPUs can be offered. */
function whyNot({ item, source, state }: Machine) {
  if (!item || state !== 'held') {
    const tone = (state === 'failing' || state === 'refused') && alarm(state);
    return <span className={tone ? `${tone}-text` : 'muted'}>{machineStateName(state)}</span>;
  }
  const why = readingOff(item)
    ? stateName('off')
    : !ownMachine(item, source)
      ? t('plan.none.account')
      : item.gpu_count === 0
        ? t('cloud.noGpu')
        : t('plan.none.noReading');
  return <span className="muted">{why}</span>;
}

/** Machines or cloud accounts, no cluster, and nothing to offer: what there is, and why not. */
export function NoMachine({ ctx }: { ctx: Ctx }) {
  const { data } = ctx;
  const machines = allMachines(data);
  const items = machines.flatMap(({ item }) => item ?? []);
  const off = !ctx.readOnly && items.some(readingOff);
  // Seconds after they are added, nothing is known of them yet.
  const unread = machines.every(({ state }) => state === 'unread');
  // An account that never answered is why there is nothing to list.
  if (!machines.length && data.sources.every((source) => !source.last_success))
    return <Unread ctx={ctx} />;
  return (
    <section className="panel job-rows">
      <div className="cloud-lead">
        <h2 className="figure">
          {t(
            !machines.length
              ? 'plan.none.noMachine'
              : unread
                ? 'plan.none.unread'
                : freeOnMachines(data, machines).known
                  ? 'plan.none.title'
                  : 'plan.row.freeUnknown',
          )}
        </h2>
        <p className="muted">{t('plan.none.text')}</p>
      </div>
      {machines.length > 0 && (
        // The same space under the rows as under the words above them.
        <div className="cloud-lead">
          <List label={t('overview.machines')}>
            {machines.map((machine) => {
              const { key, name, item, source } = machine;
              return (
                <Item
                  key={key}
                  name={<span title={name}>{name}</span>}
                  sub={joined([
                    item?.platform,
                    !!item?.gpu_count && `${item.gpu_count} × ${gpuModel(item.gpu_type) || 'GPU'}`,
                  ])}
                  what={whyNot(machine)}
                  onOpen={() => (item ? ctx.openInstance(item) : ctx.diagnose(source))}
                  detail={{
                    'data-detail-key': item ? 'instance' : 'source',
                    'data-detail-id': key,
                  }}
                />
              );
            })}
          </List>
        </div>
      )}
      <p className="toolbar">
        <TurnOn ctx={ctx} items={items} primary />
        {machines.length > 0 ? (
          <a className={off ? 'button' : 'button primary'} href={routeHash('cloud')}>
            {t('overview.machines.open')}
          </a>
        ) : (
          !ctx.readOnly && (
            <button className="button primary" onClick={() => ctx.configure()}>
              {t('source.add')}
            </button>
          )
        )}
      </p>
    </section>
  );
}
