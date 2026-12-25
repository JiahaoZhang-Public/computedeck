import { Suspense } from 'react';
import './cloud.css';
import './overview.css';
import { instanceAllocation, jobsMissing, listedJobs, partialCount, uniqueNodes } from '../domain';
import { failureCoverage } from '../failures';
import { gpuModel, money } from '../format';
import { listText, t } from '../i18n';
import { routeHash } from '../routes';
import { allMachines, freeOnMachines, gpuUseText, machineStateName } from '../machines';
import { readingOff, stateName } from '../standing';
import type { Unmeasured } from '../types';
import { useRouteParam } from '../useRouteParam';
import { lazyPart } from '../app/lazyView';
import { Answer, CellsKey, GpuCells, Item, List } from '../ui/board';
import { cellScale } from '../ui/cells';
import type { NodeCells } from '../ui/board';
import { allowances, mayUse, whereMay } from '../places';
import type { Allowance } from '../places';
import { joined } from './JobRows';
import { JobsCard } from './OverviewJobs';
import { MachinesAnswer, TurnOn } from './machineParts';
import { PartialNote, silent } from './PartialNote';
import type { Ctx } from './shared';
import { useSteadyRow } from './steadyRow';

// Nothing waits for these: they stand beside the answer, or show only on some visits.
const Needs = lazyPart(async () => ({ default: (await import('./OverviewSide')).Needs }));
const Spend = lazyPart(async () => ({ default: (await import('./OverviewSide')).Spend }));
const PinnedViews = lazyPart(async () => ({
  default: (await import('./PinnedViews')).PinnedViews,
}));
// The first run only: its own file, loaded when needed.
const SetupGuide = lazyPart(async () => ({ default: (await import('./SetupGuide')).SetupGuide }));
const Unread = lazyPart(async () => ({ default: (await import('./SetupGuide')).Unread }));

/** Rows a card lists before it sends the reader to the whole list. */
const PLACES = 4;

export function OverviewPage({ ctx }: { ctx: Ctx }) {
  const { data, demo } = ctx;
  const { ref, onClickCapture } = useSteadyRow();
  const asides =
    demo && !__TEST_PLUGIN_SLOTS__ ? [] : ctx.webPlugins.filter((plugin) => plugin.overview);
  // Before anything is connected the dashboard has nothing to say; show how to start, and what
  // the service itself needs.
  if (!demo && !data.sources.length && !data.instances.length)
    return (
      <div className="home">
        <Suspense>
          <SetupGuide ctx={ctx} />
        </Suspense>
        {ctx.attention.length > 0 && (
          <Suspense>
            <Needs ctx={ctx} />
          </Suspense>
        )}
      </div>
    );
  // Nothing was read yet: there is no figure to show, not even a zero.
  if (
    !demo &&
    !data.instances.length &&
    data.sources.every((source) => !source.last_success) &&
    !ctx.attention.some((item) => item.subject.kind !== 'source')
  )
    return (
      <Suspense>
        <Unread ctx={ctx} />
      </Suspense>
    );
  const clusters = ctx.groups.filter(
    (group) => group.kind === 'cluster' && group.sources.some((source) => source.enabled),
  );
  const listing = listedJobs(data);
  return (
    <div className="home" ref={ref} onClickCapture={onClickCapture}>
      {clusters.length ? <FreeGpus ctx={ctx} /> : <Machines ctx={ctx} />}
      <div className="home-grid">
        <div className="home-main">
          {clusters.length > 0 && <JobsCard ctx={ctx} listing={listing} />}
          <Suspense>
            <PinnedViews ctx={ctx} listing={listing} />
          </Suspense>
        </div>
        <Suspense>
          <Needs ctx={ctx} />
        </Suspense>
        <Suspense>
          <Spend ctx={ctx} />
        </Suspense>
      </div>
      {asides.map((plugin) => {
        const Aside = plugin.overview!;
        return (
          <div className="plugin-slot" data-plugin={plugin.id} key={plugin.id}>
            <Aside {...ctx.plugin} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * What the page's partial figures lack: the logins without a current job list or failure list,
 * and the accounts whose prices are not known.
 */
function unanswered(ctx: Ctx, free: Unmeasured[]) {
  return [
    ...free,
    ...jobsMissing(ctx.data).map(silent),
    // A login that keeps no record of failures did answer; the jobs say so at their count.
    ...failureCoverage(ctx.data).missing.filter(
      (item) => item.reason.code !== 'summary_capability_missing',
    ),
    ...(ctx.data.summary.spend?.unpriced ?? []),
  ].filter((item) => item.subject.kind === 'source');
}

/** The GPUs of one cluster as cells, node by node, and what a picture alone would not say. */
function cellsOf(ctx: Ctx, cluster: string) {
  const nodes = uniqueNodes(ctx.data.nodes.filter((node) => node.cluster_id === cluster)).filter(
    (node) => node.gpu_count,
  );
  let used = 0;
  let off = 0;
  let demand = 0;
  const cells: NodeCells[] = nodes.map((node) => {
    const count = node.gpu_count!;
    const taken = node.gpu_allocated;
    if (node.health !== 'usable' || taken == null) {
      const waits = node.health === 'on_demand';
      if (waits) demand += count;
      else off += count;
      return { key: node.id, used: 0, free: 0, off: waits ? 0 : count, demand: waits ? count : 0 };
    }
    used += taken;
    return { key: node.id, used: taken, free: count - taken, off: 0 };
  });
  const models = [...new Set(nodes.flatMap((node) => gpuModel(node.gpu_type) || []))];
  return {
    cells,
    model: models.length > 2 ? t('overview.models', { count: models.length }) : models.join(' · '),
    rest: listText(
      [
        t('overview.cells.used', { count: used }),
        off ? t('overview.cells.off', { count: off }) : '',
        demand ? t('overview.cells.demand', { count: demand }) : '',
      ].filter(Boolean),
    ),
  };
}

/** Of how many, and by whose limits when more than one login is connected. */
function limitsText(ctx: Ctx, count: number, places: { may: Allowance }[]) {
  const mine = [...new Set(places.map(({ may }) => may.login))];
  const logins = ctx.data.sources.filter((source) => source.kind === 'cluster' && source.enabled);
  return logins.some(({ username }) => !mine.includes(username))
    ? t('overview.may.for', { count, names: listText(mine) })
    : t('overview.may.of', { count });
}

/**
 * The answer the page is opened for: how many GPUs the reader can use now, and where. A free GPU
 * that their limits keep from them is no answer; where the limits are not known, all count.
 */
function FreeGpus({ ctx }: { ctx: Ctx }) {
  const places = ctx.groups
    // A cluster that is switched off is not missing from the count.
    .filter((group) => group.kind === 'cluster' && group.sources.some((source) => source.enabled))
    .map(({ key, label }) => {
      const { nodes, unmeasured } = ctx.data.summary.groups[key];
      return { key, label, unmeasured, free: nodes.nodes ? nodes.unallocated : null };
    });
  const known = places.filter((place) => place.free != null);
  const sum = known.reduce((total, { free }) => total + free!, 0);
  const may = allowances(ctx.data, new Map(known.map(({ key, free }) => [key, free!])));
  const open = known
    // Full or silent clusters have no row: there is nothing to go to.
    .filter(({ free }) => free! > 0)
    .map((place) => ({ ...place, may: may.get(place.key)! }))
    .sort((a, b) => (b.may.count ?? 0) - (a.may.count ?? 0) || b.free! - a.free!);
  const sure = open.every((place) => place.may.count != null);
  const usable = sure ? open.reduce((total, place) => total + place.may.count!, 0) : sum;
  const total =
    known.length === places.length ? usable : partialCount(null, known.length ? usable : null);
  // A silent login is named by the note; a cluster that answered without a count is named too,
  // or the total would pass for all there is. With no count at all, the answer says so itself.
  const uncounted = known.length
    ? places.filter((place) => place.free == null && !place.unmeasured.length)
    : [];
  // In which queue so many are to be had is said beside each cluster.
  const giving = open.filter(({ may }) => may.count);
  const shown = (open.length > PLACES + 1 ? open.slice(0, PLACES) : open).map((place) => ({
    ...place,
    ...cellsOf(ctx, place.key),
  }));
  const has = (kind: 'off' | 'demand') =>
    shown.some(({ cells }) => cells.some((node) => !!node[kind]));
  return (
    <section className="panel free-card">
      <h2 className="sr-only">{t('clusters.freeUnit')}</h2>
      {/* No cluster said how many: a sentence, not a figure. */}
      {known.length ? (
        <div>
          <Answer value={total}>
            {t(
              usable === sum
                ? 'overview.free.answer'
                : // A queue's limit is what one job can get: another may still take a second one.
                  giving.length > 1
                  ? 'overview.may.each'
                  : 'overview.may.answer',
              { count: total, value: '{value}' },
            )}
          </Answer>
          {usable < sum && <p className="meta">{limitsText(ctx, sum, open)}</p>}
          {!sure && <p className="meta">{t('overview.free.limits')}</p>}
        </div>
      ) : (
        <p className="answer">{t('overview.free.unknown')}</p>
      )}
      {shown.length > 0 && (
        <div className="free-places" style={cellScale(shown.map(({ cells }) => cells))}>
          <List label={t('clusters.freeUnit')}>
            {shown.map(({ key, label, free, may, cells, model, rest }) => (
              <Item
                key={key}
                href={routeHash('resources', key)}
                // A phone puts the cells under the name, so the model joins the name there.
                name={
                  <span title={label}>
                    <span className="part">{label}</span>
                    {model && (
                      <span className="part phone-only">
                        <span className="sep"> · </span>
                        {model}
                      </span>
                    )}
                  </span>
                }
                sub={model}
                what={<GpuCells small nodes={cells} label={rest} />}
                end={
                  <strong className={may.full ? undefined : 'free-count free-text'}>
                    {may.count === free || !mayUse(may)
                      ? t('overview.free.count', { count: free! })
                      : mayUse(may)}
                  </strong>
                }
                endSub={
                  may.count !== free &&
                  !!mayUse(may) && (
                    <>
                      {whereMay(may)}
                      {/* On a phone the two stand on lines of their own, without the dot. */}
                      {whereMay(may) && <span className="line-dot"> · </span>}
                      {t('overview.free.count', { count: free! })}
                    </>
                  )
                }
              />
            ))}
          </List>
          {open.length > shown.length && (
            <a className="link" href={routeHash('resources')}>
              {t('overview.free.more', { count: open.length - shown.length })}
            </a>
          )}
        </div>
      )}
      {(known.length > 0 || freeOnMachines(ctx.data, allMachines(ctx.data)).offered) && (
        <FindPlace />
      )}
      <div className="data-line">
        <PartialNote
          ctx={ctx}
          hint={known.length ? undefined : ''}
          items={unanswered(
            ctx,
            places.flatMap(({ free, unmeasured }) => (free == null ? unmeasured : [])),
          )}
          uncounted={uncounted.map((place) => place.label)}
        />
        {shown.length > 0 && <CellsKey off={has('off')} demand={has('demand')} />}
      </div>
    </section>
  );
}

const FindPlace = () => (
  <a className="button primary" href={routeHash('plan')}>
    {t('overview.find')}
  </a>
);

/** Rows the machines card lists: it has the card's whole width to itself. */
const MACHINES = 8;

/**
 * Without a cluster, the machines and pods are what there is: what is free on them, and how many
 * stand how. One that does not answer is named with its cause under "Needs you", just below.
 */
function Machines({ ctx }: { ctx: Ctx }) {
  const { data } = ctx;
  const [selected] = useRouteParam('instance');
  const machines = allMachines(data);
  // An account that did not answer may have machines of its own.
  const silent = data.summary.spend?.unpriced.some((item) => item.subject.kind === 'source');
  const { spare, free, offered } = freeOnMachines(data, machines);
  const listed = machines
    .filter(({ state }) => !['failing', 'refused', 'paused', 'not_held'].includes(state))
    .sort((a, b) => (spare(b) ?? -1) - (spare(a) ?? -1));
  const shown = listed.length > MACHINES + 1 ? listed.slice(0, MACHINES) : listed;
  const items = machines.flatMap(({ item }) => item ?? []);
  const off = !ctx.readOnly && items.some(readingOff);
  return (
    <section className="panel job-rows">
      <h2 className="sr-only">{t('overview.machines')}</h2>
      <div className="data-line cloud-lead">
        {silent && !machines.length ? (
          <p className="figure">{t('overview.machines.unknown')}</p>
        ) : (
          <MachinesAnswer data={data} machines={machines} />
        )}
        <div className="toolbar">
          <TurnOn ctx={ctx} items={items} primary={!offered} />
          {offered ? (
            <FindPlace />
          ) : (
            machines.length > 0 && (
              <a className={off ? 'button' : 'button primary'} href={routeHash('cloud')}>
                {t('overview.machines.open')}
              </a>
            )
          )}
        </div>
      </div>
      {shown.length > 0 && (
        <List label={t('overview.machines')}>
          {shown.map((machine) => {
            const { key, name, item, source, state } = machine;
            const count = spare(machine);
            // Cells only where every GPU is known to be taken or not.
            const used = item && instanceAllocation(item);
            const price =
              state === 'held' &&
              item?.hourly_cost != null &&
              t('usage.hourlyRate', { price: money(item.hourly_cost, item.currency) });
            const gpus = [item?.gpu_count && `${item.gpu_count} ×`, gpuModel(item?.gpu_type)]
              .filter(Boolean)
              .join(' ');
            const does =
              state === 'held' && item
                ? joined([gpuUseText(item), readingOff(item) && stateName('off')])
                : machineStateName(state);
            return (
              <Item
                key={key}
                onOpen={() => (item ? ctx.openInstance(item) : ctx.diagnose(source))}
                selected={!!item && selected === key}
                detail={{
                  'data-detail-key': item ? 'instance' : 'source',
                  'data-detail-id': key,
                }}
                name={<span title={name}>{name}</span>}
                // Beside a free count the price stands with what the machine is.
                sub={joined([gpus, !!count && price])}
                what={
                  count && used != null ? (
                    <GpuCells
                      small
                      nodes={[{ key, used, free: count, off: 0 }]}
                      label={t('overview.cells.used', { count: used })}
                    />
                  ) : (
                    <span className="meta">{does}</span>
                  )
                }
                end={
                  count ? (
                    <strong className="free-count free-text">
                      {t('overview.free.count', { count })}
                    </strong>
                  ) : (
                    price
                  )
                }
              />
            );
          })}
        </List>
      )}
      {listed.length > shown.length && (
        <a className="link" href={routeHash('cloud')}>
          {t('overview.machines.more', { count: listed.length - shown.length })}
        </a>
      )}
      {/* A total that is no figure has nothing to be higher than. */}
      <PartialNote ctx={ctx} items={unanswered(ctx, [])} hint={free ? undefined : ''} />
    </section>
  );
}
