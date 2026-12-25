import { ClockText } from '../data/ClockText';
import { useRouteParam } from '../useRouteParam';
import { instanceGroupKey } from '../groups';
import { listText, lowUseDuration, t } from '../i18n';
import {
  alarm,
  sshKeyRefused,
  machineState,
  readingOff,
  stateName,
  stateOf,
  type State,
} from '../standing';
import { allMachines, freeOnMachines, gpuUseText, idleButHeld, type Machine } from '../machines';
import {
  instanceLifecycle,
  money,
  relativeTime,
  runningHours,
  runningPrice,
  sourceHasData,
  noMachines,
  ownMachine,
  unwatched,
} from '../domain';
import { gpuModel } from '../format';
import { lowUseInstances } from '../plan';
import { statusKind } from '../labels';
import { Chips, Empty } from '../ui';
import { Item, List } from '../ui/board';
import type { Instance, Source } from '../types';
import type { Ctx } from './shared';
import { useSteadyRow } from './steadyRow';
import { GroupFilter, SearchBox } from './shared';
import { joined } from './JobRows';
import { MachinesAnswer, TurnOn } from './machineParts';
import { PartialNote } from './PartialNote';
import { NotConnected } from './SetupGuide';
import { ranFor } from './ranFor';
import { matches } from './util';
import '../ui/board.css';
import './cloud.css';

/** What a row needs to know about its machine, beyond the machine's own fields. */
function machine(item: Instance, sources: Source[]) {
  const source = sources.find((entry) => entry.id === item.source_id);
  const lifecycle = instanceLifecycle(item.state);
  const running = lifecycle === 'held';
  // A price of 0 is an answer: it costs nothing. Without one, a provider's machine costs.
  const paid = item.hourly_cost == null ? !ownMachine(item, source) : item.hourly_cost > 0;
  const idle = running && item.low_use?.state === 'low';
  return {
    source,
    running,
    paused: !!source && !source.enabled,
    stopped: lifecycle === 'not_held',
    // Rows of a source that no longer collects keep their last reading.
    stale: !!source && !sourceHasData(source, 'instances'),
    paid,
    idle,
    /** Money being wasted first, then what runs, and what is stopped last. */
    rank: idle ? (paid ? 0 : 1) : running ? (paid ? 2 : 3) : lifecycle === 'not_held' ? 5 : 4,
  };
}
type About = ReturnType<typeof machine>;

export function CloudPage({ ctx }: { ctx: Ctx }) {
  return noMachines(ctx.data) ? (
    <NotConnected
      ctx={ctx}
      need="machine"
      title={t('cloud.empty')}
      text={t('setup.none.machines')}
    />
  ) : (
    <CloudLive ctx={ctx} />
  );
}

function CloudLive({ ctx }: { ctx: Ctx }) {
  const { data, group, query, groups } = ctx;
  const clouds = groups.filter((item) => item.kind === 'cloud');
  const steady = useSteadyRow();
  const [use, setUse] = useRouteParam('use', 'all');
  const [selected] = useRouteParam('instance');
  const own = data.instances.filter(
    (item) => group === 'all' || instanceGroupKey(item, data.sources) === group,
  );
  const scoped = own.filter((item) =>
    matches(query, item.name, item.gpu_type, item.ssh_alias, item.host, item.platform),
  );
  const low = scoped.filter((item) => item.low_use?.state === 'low');
  const unknown = unwatched(data, scoped);
  const filtered = use === 'low' ? low : use === 'unknown' ? unknown : scoped;
  const machines = allMachines(data);
  const { spare } = freeOnMachines(data, machines);
  const free = new Map(machines.map((each) => [each.key, spare(each) ?? 0]));
  // Those of the chosen platform. An SSH connection not read yet is one of them, and shows at once.
  // Those with a free GPU first, which the line above the list counts.
  const instances = [...filtered].sort(
    (a, b) =>
      free.get(b.id)! - free.get(a.id)! ||
      machine(a, data.sources).rank - machine(b, data.sources).rank ||
      (b.hourly_cost ?? 0) - (a.hourly_cost ?? 0),
  );
  const counting = machines.filter(
    ({ item, source }) =>
      group === 'all' ||
      (item ? instanceGroupKey(item, data.sources) : source.cluster_id) === group,
  );
  const unread = counting.flatMap(({ item, source }) => (item ? [] : [source]));
  const pending =
    use === 'all' ? unread.filter((source) => matches(query, source.name, source.ssh_alias)) : [];
  const many = machines.length > 8;
  const connect =
    !data.sources.some((source) => source.kind === 'cloud') && !ctx.demo && !ctx.readOnly;
  return (
    <>
      {/* Views of the list that other pages link to; idle machines lead without one. */}
      {(use === 'low' || use === 'unknown') && (
        <div className="page-tabs">
          <Chips
            value={use}
            onChange={setUse}
            label={t('lowUse.title')}
            options={[
              { value: 'all', label: t('filter.all'), count: scoped.length },
              {
                value: 'low',
                label: t('lowUse.filter', { minutes: data.low_use_settings?.window_minutes ?? 60 }),
                count: low.length,
              },
              { value: 'unknown', label: t('cloud.notMeasured'), count: unknown.length },
            ]}
          />
        </div>
      )}
      {(many || query || group !== 'all') && (
        <div className="toolbar bare">
          <SearchBox ctx={ctx} placeholder={t('cloud.search')} />
          <GroupFilter ctx={ctx} options={clouds} allLabel={t('cloud.allPlatforms')} />
        </div>
      )}
      <Notes ctx={ctx} />
      <section className="panel job-rows" {...steady}>
        {machines.length > 0 && <Lead ctx={ctx} instances={own} counting={counting} />}
        {instances.length + pending.length ? (
          <List label={t('cloud.col.instance')}>
            {instances.map((item) => (
              <Row
                key={item.id}
                ctx={ctx}
                item={item}
                about={machine(item, data.sources)}
                free={free.get(item.id)!}
                open={selected === item.id}
              />
            ))}
            {pending.map((source) => (
              <UnreadRow key={source.id} ctx={ctx} source={source} />
            ))}
          </List>
        ) : (
          <Empty title={query || use !== 'all' ? t('cloud.empty.query') : t('cloud.empty')} />
        )}
      </section>
      {connect && (
        <p>
          <button
            className="link"
            onClick={() => ctx.configure(undefined, { kind: 'cloud', title: 'cloud.connectApi' })}
          >
            {t('cloud.connectApi')}
          </button>
        </p>
      )}
    </>
  );
}

/** The scope the chosen platform counts. */
const spendOf = ({ data, group }: Ctx) =>
  (group === 'all' ? data.summary : data.summary.groups[group])?.spend;

/** What the rate leaves out. A price nobody knows is said in the machine's own row. */
function Notes({ ctx }: { ctx: Ctx }) {
  const spend = spendOf(ctx);
  if (!spend?.applies) return null;
  return (
    <PartialNote
      ctx={ctx}
      items={spend.unpriced.filter(({ reason }) => reason.code !== 'summary_price_missing')}
    />
  );
}

/** What is free, then how many machines run and stand idle, and what it all costs right now. */
function Lead({
  ctx,
  instances,
  counting,
}: {
  ctx: Ctx;
  instances: Instance[];
  counting: Machine[];
}) {
  const spend = spendOf(ctx);
  const rates = Object.entries(spend?.applies ? spend.rates : {}).map(([currency, rate]) =>
    money(rate, currency),
  );
  const unpriced = spend?.applies ? spend.unpriced.length > 0 : false;
  const idle = lowUseInstances(instances).length;
  const cost = rates.length
    ? t('cloud.rateNow', { amount: listText(rates) })
    : // A price is missing, or whether it runs: either way there is no rate to show.
      unpriced && t('cloud.rateUnknown');
  return (
    <div className="data-line cloud-lead">
      <MachinesAnswer
        data={ctx.data}
        machines={counting}
        more={[
          idle > 0 && <span className="amber-text">{t('usage.idleCount', { count: idle })}</span>,
          cost,
        ]}
      />
      <TurnOn several ctx={ctx} items={counting.flatMap(({ item }) => item ?? [])} />
    </div>
  );
}

/** A state in its colour, where it asks for attention. */
function Said({ state }: { state: State }) {
  const tone = alarm(state);
  return <span className={tone && `${tone}-text`}>{stateName(state)}</span>;
}

/** Added and not read yet: the connection says how that is going. */
function UnreadRow({ ctx, source }: { ctx: Ctx; source: Source }) {
  return (
    <Item
      name={<span title={source.name}>{source.name}</span>}
      sub={source.ssh_alias !== source.name && source.ssh_alias}
      what={<Said state={source.error || !source.enabled ? stateOf(source) : 'unread'} />}
      end={
        <span className="muted">
          {/* As it was typed: no reading has turned it into an amount yet. */}
          {source.options?.price
            ? t('usage.hourlyRate', { price: source.options.price })
            : t('usage.noPrice')}
        </span>
      }
      onOpen={() => ctx.diagnose(source)}
    />
  );
}

function Row({
  ctx,
  item,
  about,
  free,
  open,
}: {
  ctx: Ctx;
  item: Instance;
  about: About;
  /** How many of its GPUs a job could use now, where each was read. */
  free: number;
  open: boolean;
}) {
  const sshFailed = !!item.ssh_alias && statusKind(item.ssh_status) === 'error';
  const hours = runningHours(item, about.source);
  const price = runningPrice(item);
  // What the machine does now, or that nothing measures it.
  const use = about.idle ? (
    <span className={about.paid ? 'amber-text' : undefined}>
      {t('cloud.idleFor', { duration: lowUseDuration(item.low_use!.covered_minutes) })}
    </span>
  ) : (
    about.running && gpuUseText(item)
  );
  const trouble = machineState(item);
  // Where the machine is not known to run, what SSH says of it is its state.
  const told = !about.paused && !about.stopped && !about.running && !!trouble;
  const refused = sshKeyRefused(item.ssh_error);
  const state = about.paused ? (
    <Said state="paused" />
  ) : about.stopped ? (
    t('status.stopped')
  ) : !about.running ? (
    trouble ? (
      <Said state={trouble} />
    ) : (
      t('machine.stateUnknown')
    )
  ) : hours ? (
    <ClockText>{() => ranFor(hours)}</ClockText>
  ) : (
    t('status.running')
  );
  const gpus =
    item.gpu_count === 0
      ? t('cloud.noGpu')
      : item.gpu_count == null
        ? null
        : `${item.gpu_count} × ${gpuModel(item.gpu_type) || 'GPU'}`;
  const known = price ?? item.hourly_cost;
  const rate = known != null && money(known, item.currency);
  return (
    <Item
      name={
        <span className={about.stopped ? 'muted' : undefined} title={item.name}>
          {item.name}
        </span>
      }
      sub={joined([
        item.platform,
        gpus,
        // Why, where the key was refused; else, for one that runs, that SSH does not get in.
        sshFailed && !told && (refused || about.running) && (
          <span className="red-text">{stateName(refused ? 'refused' : 'failing')}</span>
        ),
        about.stale && (
          <span className="amber-text">
            <ClockText>{() => relativeTime(item.observed_at)}</ClockText>
          </span>
        ),
      ])}
      what={
        <span className="muted">
          {joined([
            free > 0 && (
              <span className="free-text">{t('clusters.freeFigure', { count: free })}</span>
            ),
            state,
            use,
            about.idle && idleButHeld(item) && t('cloud.held'),
            about.running && readingOff(item) && stateName('off'),
          ])}
        </span>
      }
      end={
        price != null && rate ? (
          t('usage.hourlyRate', { price: rate })
        ) : rate ? (
          // Muted: the price applies only while running, as its name and tooltip say.
          <span className="muted" title={t('cloud.priceWhenRunning', { price: rate })}>
            <span aria-hidden="true">{t('usage.hourlyRate', { price: rate })}</span>
            <span className="sr-only">{t('cloud.priceWhenRunning', { price: rate })}</span>
          </span>
        ) : (
          <span className="muted">{t('usage.noPrice')}</span>
        )
      }
      selected={open}
      onOpen={() => ctx.openInstance(item)}
      detail={{ 'data-detail-key': 'instance', 'data-detail-id': item.id }}
    />
  );
}
