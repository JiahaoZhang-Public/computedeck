import { useState } from 'react';
import type { ReactNode } from 'react';
import { ClockText } from '../data/ClockText';
import { useRouteParam } from '../useRouteParam';
import { openNode } from '../layers/routes';
import type { ComputeNode, Dashboard, Job, NodeSummary, Source } from '../types';
import type { Group } from '../groups';
import { listText, t } from '../i18n';
import type { MessageKey } from '../i18n';
import {
  clusterNodes,
  clustersUnread,
  holdsAllocation,
  partialCount,
  qosGpuLimit,
  qosGpuUsed,
  relativeTime,
  sourceHasData,
  freeMemory,
} from '../domain';
import { endsByText, freesAt, givesRoom, limitHolders, marksYou, readerName } from '../jobFacts';
import { allowances, mayUse, whereMay } from '../places';
import type { Allowance } from '../places';
import { causeText } from '../sourceHelp';
import { inTerms, jobTerms, sourceState } from '../labels';
import {
  cellsOf,
  freeCores,
  freeGpus,
  memoryText,
  nodeStateKey,
  nodeStateText,
  unexplained,
} from '../nodeFacts';
import { Chips, Empty } from '../ui';
import { CellsKey, GpuCells } from '../ui/board';
import { cellScale } from '../ui/cells';
import { SortHeader, useSort } from '../ui/SortHeader';
import { joined } from './JobRows';
import type { Ctx } from './shared';
import { useSteadyRow } from './steadyRow';
import { GroupFilter, SearchBox } from './shared';
import { matches } from './util';
import { NotConnected, Unread } from './SetupGuide';
import { PartialNote } from './PartialNote';
import { NodeReason } from './NodeReason';
import './clusters.css';

/** One cluster as the page shows it. */
interface ClusterView {
  group: Group;
  /** Enabled logins. */
  logins: Source[];
  figures: NodeSummary;
  /** Every node known; `old` ones were only seen by a login without a current list. */
  nodes: ComputeNode[];
  old: Set<string>;
  /** Nodes with GPUs in a current list. */
  gpus: ComputeNode[];
  /** It has GPUs to draw; otherwise it is one row that says why. */
  card: boolean;
}

function clusterView(data: Dashboard, group: Group): ClusterView {
  const logins = group.sources.filter((source) => source.enabled);
  const { nodes, old } = clusterNodes(data, group.key);
  const figures = data.summary.groups[group.key].nodes;
  const gpus = nodes.filter((node) => !old.has(node.id) && (node.gpu_count ?? 0) > 0);
  return {
    group,
    logins,
    figures,
    nodes,
    old,
    gpus,
    card: gpus.length > 0 && ((figures.known_usable ?? 0) > 0 || (figures.on_demand ?? 0) > 0),
  };
}

/** Clusters with cells first, the most free GPUs on top. */
function mostFree(a: ClusterView, b: ClusterView) {
  return (
    Number(b.card) - Number(a.card) ||
    (b.figures.unallocated ?? -1) - (a.figures.unallocated ?? -1) ||
    (b.figures.on_demand ?? 0) - (a.figures.on_demand ?? 0) ||
    a.group.label.localeCompare(b.group.label)
  );
}

/** Beyond this many, a cluster is picked from a menu and a node found by searching. */
const MANY_CLUSTERS = 8;
const MANY_NODES = 12;

export function ClustersPage({ ctx }: { ctx: Ctx }) {
  const { data, group, query, groups } = ctx;
  // `?tab=` says which part of every card to open; a press on a card overrides it.
  const [tab] = useRouteParam('tab');
  const steady = useSteadyRow();
  const [picked, setPicked] = useState({ tab, open: {} as Record<string, boolean> });
  const chosen = picked.tab === tab ? picked.open : {};
  const clusters = groups.filter((item) => item.kind === 'cluster');
  const views = clusters.map((item) => clusterView(data, item));
  const one = views.filter((view) => view.group.key === group);
  const visible = (one.length ? one : views).sort(mostFree);
  if (!clusters.length)
    return <NotConnected ctx={ctx} title={t('setup.none')} text={t('setup.none.gpus')} />;
  if (clustersUnread(data)) return <Unread ctx={ctx} />;

  const shown = visible.map((view) => {
    const found = view.nodes.filter((node) =>
      matches(
        query,
        view.group.label,
        node.name,
        node.partitions.join(' '),
        node.state,
        nodeStateText(node),
      ),
    );
    // A search address opens the cluster that has the node, and no other.
    const asked = (tab === 'nodes' || !!query) && (!query || found.length > 0);
    return {
      view,
      found,
      nodesOpen: !!view.nodes.length && (chosen[`${view.group.key}:nodes`] ?? asked),
      loginsOpen: chosen[`${view.group.key}:logins`] ?? tab === 'accounts',
    };
  });
  const matched = shown.reduce((sum, { found }) => sum + found.length, 0);
  // Known from the start, so opening a table moves nothing above it.
  const search = !!query || visible.reduce((sum, view) => sum + view.nodes.length, 0) > MANY_NODES;
  // A search shows the clusters that have what it asks for, and speaks only of their figures.
  const listed = shown.filter(({ found }) => !query || found.length > 0);
  const cards = listed.filter(({ view }) => view.card).map(({ view }) => view);
  // Only figures on the cards can be partial here; a row says for itself what is missing.
  const logins = new Set(cards.flatMap((view) => view.logins.map((source) => source.id)));
  const missing = [...data.summary.unmeasured, ...data.summary.queued_unmeasured].filter((item) =>
    logins.has(item.subject.id),
  );
  const filtered = group !== 'all' && one.length > 0;
  return (
    <>
      {(filtered || clusters.length > MANY_CLUSTERS || search) && (
        <div className="toolbar bare">
          {(filtered || clusters.length > MANY_CLUSTERS) && (
            <GroupFilter ctx={ctx} options={clusters} allLabel={t('jobs.allClusters')} />
          )}
          {search && <SearchBox ctx={ctx} placeholder={t('clusters.searchNodes')} />}
          {/* Always there while searching can be, so that a screen reader hears it change. */}
          <p className="meta" role="status">
            {query &&
              (matched ? t('clusters.found', { count: matched }) : t('clusters.nodes.noMatch'))}
          </p>
          {query && (
            <button type="button" className="link" onClick={() => ctx.setQuery('')}>
              {t('clusters.showAllNodes')}
            </button>
          )}
        </div>
      )}
      {(cards.length > 0 || missing.length > 0) && (
        <div className="data-line">
          <PartialNote ctx={ctx} items={missing} />
          {cards.length > 0 && (
            <CellsKey
              off={cards.some((view) => view.figures.unavailable)}
              demand={cards.some((view) => view.figures.on_demand)}
            />
          )}
        </div>
      )}
      <div
        className="cluster-cards"
        style={cellScale(cards.flatMap((view) => cellsByModel(view).map(({ cells }) => cells)))}
        {...steady}
      >
        {listed.map(({ view, found, nodesOpen, loginsOpen }) => (
          <ClusterCard
            key={view.group.key}
            ctx={ctx}
            view={view}
            found={found}
            nodesOpen={nodesOpen}
            loginsOpen={loginsOpen}
            onToggle={(part, value) =>
              setPicked({ tab, open: { ...chosen, [`${view.group.key}:${part}`]: value } })
            }
          />
        ))}
      </div>
    </>
  );
}

function ClusterCard({
  ctx,
  view,
  found,
  nodesOpen,
  loginsOpen,
  onToggle,
}: {
  ctx: Ctx;
  view: ClusterView;
  found: ComputeNode[];
  nodesOpen: boolean;
  loginsOpen: boolean;
  onToggle: (part: 'nodes' | 'logins', open: boolean) => void;
}) {
  const { group, card } = view;
  const trouble = card ? null : whyNoCells(view, ctx.nodes);
  // Each cluster has the same buttons: their names say whose they are.
  const name = group.label;
  const toggles = (
    <span className="cluster-views">
      {trouble?.fix && (
        <button
          type="button"
          className="button"
          aria-label={t(ctx.readOnly ? 'clusters.detailsOf' : 'clusters.fixName', { name })}
          onClick={() => ctx.diagnose(trouble.fix!)}
        >
          {t(ctx.readOnly ? 'clusters.details' : 'clusters.fix')}
        </button>
      )}
      {view.nodes.length > 0 && (
        <button
          type="button"
          className="button"
          aria-label={t(nodesOpen ? 'clusters.hideNodesOf' : 'clusters.showNodesOf', { name })}
          aria-expanded={nodesOpen}
          onClick={() => onToggle('nodes', !nodesOpen)}
        >
          {t(nodesOpen ? 'clusters.hideNodes' : 'clusters.showNodes')}
        </button>
      )}
      {/* A row has nothing to limit, unless an address asked for its logins. */}
      {(card || loginsOpen) && (
        <button
          type="button"
          className="button"
          aria-label={t(loginsOpen ? 'clusters.hideLoginsOf' : 'clusters.loginsOf', { name })}
          aria-expanded={loginsOpen}
          onClick={() => onToggle('logins', !loginsOpen)}
        >
          {t(loginsOpen ? 'clusters.hideLogins' : 'clusters.logins')}
        </button>
      )}
    </span>
  );
  return (
    <section
      className={card ? 'panel cluster-card' : 'panel cluster-card cluster-row'}
      aria-label={group.label}
    >
      {trouble ? (
        <header className="cluster-head">
          <div>
            <h2>
              <ClockText>{trouble.title}</ClockText>
            </h2>
            {trouble.detail && (
              <p className="meta">
                <ClockText>{trouble.detail}</ClockText>
              </p>
            )}
          </div>
          {toggles}
        </header>
      ) : (
        <>
          <header className="cluster-top">
            <h2>{group.label}</h2>
            <p className="meta">{joined(hardware(view.gpus))}</p>
            <FreeFigure ctx={ctx} view={view} />
          </header>
          <Cells view={view} />
          <footer className="cluster-foot">
            <div>
              <p>{joined(ownUse(ctx, view))}</p>
              <LimitFilled ctx={ctx} waiting={allowance(ctx, view)?.waiting} />
            </div>
            {toggles}
          </footer>
        </>
      )}
      {/* The short table first: under many nodes it would open out of sight. */}
      {loginsOpen && <LoginTable ctx={ctx} view={view} />}
      {nodesOpen && <NodeTable key={ctx.query} ctx={ctx} view={view} nodes={found} />}
    </section>
  );
}

/** "H100 · 8 per node": the models, and how many a node has when all have the same. */
function hardware(nodes: ComputeNode[]) {
  const models = [...new Set(nodes.map((node) => node.gpu_type || 'GPU'))];
  const each = new Set(nodes.map((node) => node.gpu_count));
  return [
    models.join(t('common.listSeparator')),
    each.size === 1 && t('clusters.perNode', { count: nodes[0].gpu_count! }),
  ];
}

/** What the reader's own limits leave of the free GPUs. */
function allowance({ data }: Ctx, { group, figures }: ClusterView): Allowance | undefined {
  const free = figures.unallocated;
  return free ? allowances(data, new Map([[group.key, free]])).get(group.key) : undefined;
}

/** Why no more of the reader's jobs start there, and until when at the latest. */
function LimitFilled({ ctx, waiting }: { ctx: Ctx; waiting?: Job | null }) {
  if (!waiting) return null;
  const holders = limitHolders(waiting, ctx.data.jobs);
  const at = freesAt(givesRoom(holders, ctx.data.jobs), null);
  const count = holders.length;
  if (!count) return null;
  return (
    <p>
      {t('clusters.use.jobsFull', { count })}
      {at != null && (
        <>
          {t('common.comma')}
          <span className="nowrap">
            <ClockText>{() => t('clusters.use.firstEnds', { ends: endsByText(at) })}</ClockText>
          </span>
        </>
      )}
    </p>
  );
}

/** "28 free of 48", and what is not counted in that. */
function FreeFigure({ ctx, view }: { ctx: Ctx; view: ClusterView }) {
  const { figures, gpus } = view;
  const { unallocated: free, usable, known_usable: known, on_demand: onDemand } = figures;
  const figure = (value: ReactNode, rest: ReactNode, tone = '') => (
    <p>
      <strong className={`figure ${tone}`}>{value}</strong>
      {/* The space stands outside: inside a box of its own it would be dropped. */}
      {rest && ' '}
      {rest && <span className="muted nowrap">{rest}</span>}
    </p>
  );
  const notes: string[] = [];
  // What the reader's own limits leave of it leads, as it does on Overview.
  const may = allowance(ctx, view);
  const limited = may && may.count !== free ? mayUse(may) : '';
  const all = t('clusters.ofTotal', { count: usable ?? 0 });
  if (limited) notes.push(`${t('clusters.freeFigure', { count: free! })} ${all}`);
  if (figures.unavailable) {
    const reserved = gpus
      .filter((node) => node.health === 'unavailable')
      .every((node) => nodeStateKey(node) === 'clusters.state.reserved');
    notes.push(
      t(reserved ? 'clusters.moreReserved' : 'clusters.moreOut', { count: figures.unavailable }),
    );
  }
  if (onDemand && known) notes.push(t('clusters.moreOnDemand', { count: onDemand }));
  if (figures.unknown) notes.push(t('summary.unknownNodes', { count: figures.unknown }));
  return (
    <div className="cluster-free">
      {!known && onDemand
        ? figure(onDemand, t('clusters.startOnDemand'))
        : free == null
          ? figure(
              t('status.unknown'),
              t('clusters.usableCount', { count: partialCount(usable, known) }),
            )
          : free === 0
            ? figure(t('clusters.state.full'), t('clusters.gpuCount', { count: usable ?? 0 }))
            : limited
              ? figure(limited, whereMay(may!), may?.full ? '' : 'free-text')
              : figure(t('clusters.freeFigure', { count: free }), all, 'free-text')}
      {notes.length > 0 && <p className="meta">{joined(notes)}</p>}
    </div>
  );
}

/** A cluster's cells, in one line for each GPU model. */
function cellsByModel(view: ClusterView) {
  const nodes = [...view.gpus].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  return [...new Set(nodes.map((node) => node.gpu_type || 'GPU'))].map((model) => ({
    model,
    cells: nodes
      .filter((node) => (node.gpu_type || 'GPU') === model)
      .flatMap((node) => cellsOf(node) ?? []),
  }));
}

function Cells({ view }: { view: ClusterView }) {
  // The open panel's node is marked among the squares it may have been opened from.
  const [at] = useRouteParam('node');
  const models = cellsByModel(view);
  return models.map(({ model, cells }) => {
    const sum = (of: 'used' | 'free' | 'off' | 'demand') =>
      cells.reduce((all, node) => all + (node[of] ?? 0), 0);
    // The words Overview gives the same squares.
    const label = [
      models.length > 1 ? model : view.group.label,
      t('clusters.bar.free', { count: sum('free') }),
      t('overview.cells.used', { count: sum('used') }),
      ...(sum('off') ? [t('overview.cells.off', { count: sum('off') })] : []),
      ...(sum('demand') ? [t('overview.cells.demand', { count: sum('demand') })] : []),
    ].join(' · ');
    const drawn = (
      <GpuCells key={model} nodes={cells} label={label} onOpen={openNode} selected={at} />
    );
    if (models.length === 1) return drawn;
    return (
      <div key={model} className="cluster-model">
        <p className="meta">
          {model} · {t('clusters.freeFigure', { count: sum('free') })}
        </p>
        {drawn}
      </div>
    );
  });
}

/**
 * The GPUs a login holds in each queue: what the scheduler reports, else its listed jobs when
 * they add up to what the login holds in all. Null is not known.
 */
function usedByQueue(data: Dashboard, source: Source): Map<string, number> | null {
  const reported = source.qos.map((qos) => [qos.name, qosGpuUsed(qos)] as const);
  if (reported.length && reported.every(([, used]) => used != null))
    return new Map(reported as [string, number][]);
  const total = data.summary.sources[source.id]?.allocated;
  if (total == null) return null;
  const counted = new Map<string, number>();
  let sum = 0;
  for (const job of data.jobs) {
    if (job.source_id !== source.id || !holdsAllocation(job)) continue;
    if (job.gpu_count == null || (!job.qos && job.gpu_count)) return null;
    counted.set(job.qos!, (counted.get(job.qos!) ?? 0) + job.gpu_count);
    sum += job.gpu_count;
  }
  return sum === total ? counted : null;
}

const loginName = (source: Source) => source.username || source.name;

/** "alice (you)", "bob": who is meant, when the logins say who is reading. */
function loginLabel(source: Source, sources: Source[]) {
  const name = loginName(source);
  return marksYou(name, source.cluster_id, sources) ? t('clusters.login.you', { name }) : name;
}

/** "You, bob and carol": some logins of a cluster in a few words, the reader's first. */
function whose(logins: Source[], reader: string | null) {
  const names = [...new Set(logins.map(loginName))]
    .sort((a, b) => Number(b === reader) - Number(a === reader))
    .map((name) => (name === reader ? t('clusters.use.you') : name));
  return listText(
    names.length > 3
      ? [...names.slice(0, 2), t('partial.others', { count: names.length - 2 })]
      : names,
  );
}

/** Who holds how much of this cluster, in one quiet line. */
function ownUse(ctx: Ctx, { group, logins }: ClusterView) {
  const reader = readerName(ctx.data.sources);
  const all = ctx.data.summary.groups[group.key];
  const count = partialCount(all.allocated, all.known_allocated);
  const queued = partialCount(all.requested, all.known_requested);
  const waiting =
    all.requested !== 0 && queued !== t('status.unknown')
      ? [t('clusters.use.queued', { count: all.requested === 1 ? 1 : queued })]
      : [];
  const source = logins.length === 1 ? logins[0] : null;
  let used: string[];
  if (!source || all.known_allocated == null) {
    const silent = logins.filter((item) => ctx.data.summary.sources[item.id]?.allocated == null);
    const counted = logins.filter((item) => !silent.includes(item));
    const [only] = counted;
    used =
      count === t('status.unknown')
        ? [t('clusters.use.unknown')]
        : [
            counted.length !== 1
              ? t('clusters.use.logins', { logins: whose(counted, reader), count })
              : only.username === reader
                ? t('clusters.use.total', { count })
                : t('clusters.use.other', { login: loginName(only), count }),
          ];
    if (silent.length && silent.length < logins.length)
      waiting.push(t('clusters.use.silent', { logins: whose(silent, reader) }));
  } else if (source.username !== reader)
    used = [t('clusters.use.other', { login: loginName(source), count })];
  else {
    const queues = usedByQueue(ctx.data, source);
    const limits = source.qos.map((qos) => ({ queue: qos.name, limit: qosGpuLimit(qos) }));
    const widest = limits
      .filter((item): item is { queue: string; limit: number } => Number.isFinite(item.limit))
      .sort((a, b) => b.limit - a.limit)[0];
    const held = limits
      .map((item) => ({ ...item, used: queues?.get(item.queue) ?? 0 }))
      .filter((item) => item.used > 0)
      .sort((a, b) => b.used - a.used);
    if (all.allocated === 0)
      used = [widest ? t('clusters.use.none', widest) : t('clusters.use.nothing')];
    else if (held.length && held.length <= 2 && queues?.size === held.length)
      used = held.map((item, index) => {
        const bounded = Number.isFinite(item.limit);
        const key = `clusters.use.${index ? 'next' : 'first'}${bounded ? '' : 'Open'}` as const;
        const { used: count, limit, queue } = item;
        return t(key, { used: count, count, limit: limit ?? '', queue });
      });
    else used = [t('clusters.use.total', { count })];
  }
  return [used.join(t('common.listSeparator')), ...waiting].map((text) =>
    inTerms(text, source?.driver ?? ''),
  );
}

/** A cluster without cells: what is wrong, what was last known, and the login to fix. */
function whyNoCells(view: ClusterView, routes: Ctx['nodes']) {
  const { group, logins, figures, gpus, nodes } = view;
  const name = group.label;
  const say = (key: MessageKey, detail?: () => string, fix?: Source) => ({
    title: () => t(key, { name }),
    detail,
    fix,
  });
  const current = logins.filter((source) => sourceHasData(source, 'nodes'));
  if (!logins.length) return say('clusters.row.paused');
  if (!current.length) {
    // What was true when it last answered, said to be old.
    // Counted as the card counts: GPUs that could take work then.
    const known = nodes.filter((node) => node.health === 'usable' && (node.gpu_count ?? 0) > 0);
    const heard = logins
      .map((source) => source.last_success ?? '')
      .sort()
      .at(-1);
    const answered = heard
      ? () => t('clusters.row.lastAnswered', { age: relativeTime(heard) })
      : undefined;
    // A node that did not say its use leaves the figure out rather than guessing it.
    const last =
      known.length && known.every((node) => node.gpu_allocated != null)
        ? () => {
            const free = known.reduce(
              (sum, node) => sum + node.gpu_count! - (node.gpu_allocated ?? node.gpu_count!),
              0,
            );
            const seen = known.map((node) => node.observed_at ?? '').sort()[0];
            return t('clusters.row.lastKnown', {
              free,
              count: known.reduce((sum, node) => sum + node.gpu_count!, 0),
              age: relativeTime(seen || null),
            });
          }
        : answered;
    const failed =
      logins.find((source) => sourceState(source) === 'error') ??
      (heard ? logins.find((source) => source.stale) : undefined);
    if (failed) return { title: () => causeText(failed, name, routes), detail: last, fix: failed };
    if (!heard)
      return say(
        logins.some((source) => source.status === 'syncing')
          ? 'clusters.row.updating'
          : 'clusters.row.notRead',
      );
    return say(
      logins.some((source) => source.capabilities.includes('nodes'))
        ? 'clusters.row.updating'
        : 'clusters.row.unknown',
    );
  }
  if (!nodes.length) return say('clusters.row.unknown');
  if (!gpus.length) return say('clusters.row.noGpus');
  const states = [...new Set(gpus.map(nodeStateKey))];
  // "1 down and 1 not taking jobs": how many nodes, in the words the node table uses.
  const words = () => {
    const counts = new Map<string, number>();
    for (const node of gpus) {
      const word = nodeStateKey(node) ? nodeStateText(node).toLocaleLowerCase() : node.state;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    return t('clusters.row.nodes', {
      states: [...counts]
        .map(([state, count]) => t('clusters.row.count', { count, state }))
        .join(t('common.listSeparator')),
    });
  };
  if (figures.known_usable !== 0 || gpus.some((node) => node.health !== 'unavailable'))
    return say('clusters.row.unknown', words);
  return say(downTitle(states), words);
}

/** "Down" only for nodes that are down or closed; a planned stop is named as what it is. */
function downTitle(states: (MessageKey | null)[]): MessageKey {
  const all = (...keys: MessageKey[]) => states.every((state) => state && keys.includes(state));
  if (all('clusters.state.reserved')) return 'clusters.row.reserved';
  if (all('clusters.state.maint')) return 'clusters.row.maint';
  if (all('clusters.state.drain')) return 'clusters.row.drain';
  if (all('clusters.state.down', 'clusters.state.silent', 'clusters.state.drain'))
    return 'clusters.row.down';
  return 'clusters.row.noUsable';
}

/** Sorting by state follows this list, trouble first; `null` is a word with no plain label. */
const STATE_ORDER: (MessageKey | null)[] = [
  'clusters.state.down',
  'clusters.state.silent',
  'clusters.noPartition',
  'clusters.state.drain',
  'clusters.state.maint',
  'clusters.state.reserved',
  null,
  'clusters.state.full',
  'clusters.state.mixed',
  'clusters.idle',
  'clusters.onDemand',
  'clusters.future',
];

/** Rows shown before asking; a big cluster has hundreds of nodes. */
const NODE_ROWS = 50;

/** A row holds a few words of the scheduler's reason; the node's panel has all of it. */
const clip = (text: string) => (text.length > 48 ? `${text.slice(0, 47).trimEnd()}…` : text);

/** Free GPUs are a figure only for a node that can be asked; a node that is out has none to give. */
const counted = (node: ComputeNode) => node.health === 'usable' || node.health === 'unknown';

function NodeTable({ ctx, view, nodes }: { ctx: Ctx; view: ClusterView; nodes: ComputeNode[] }) {
  // An address can ask for a filter; a press is this card's own, so no other card opens.
  const [asked] = useRouteParam('nodes', 'all');
  const [requested, setFilter] = useState(asked);
  const [at] = useRouteParam('node');
  const filter = ['idle', 'abnormal'].includes(requested) ? requested : 'all';
  const [all, setAll] = useState(false);
  const sort = useSort<ComputeNode>('nsort', {
    name: (node) => node.name,
    gpu: freeGpus,
    cpu: freeCores,
    memory: freeMemory,
    // By severity, trouble first, not by the label's spelling.
    state: (node) => STATE_ORDER.indexOf(nodeStateKey(node)),
  });
  // The same nodes the card counts: those with a free GPU, and those out of service.
  const idle = nodes.filter((node) =>
    node.gpu_count ? !!freeGpus(node) : nodeStateKey(node) === 'clusters.idle',
  );
  const abnormal = nodes.filter((node) => node.health === 'unavailable');
  const rows = sort.rows(filter === 'idle' ? idle : filter === 'abnormal' ? abnormal : nodes);
  const ofCount = (free: number, count: number) => t('clusters.ofCount', { used: free, count });
  const counts = (free: number | null, count: number | null | undefined, say = ofCount) =>
    count === 0 ? (
      ''
    ) : free == null || count == null ? (
      <span className="muted">{t('status.unknown')}</span>
    ) : (
      say(free, count)
    );
  const source = view.logins.find(
    (item) => item.driver === 'slurm' && sourceHasData(item, 'nodes'),
  );
  // A cluster that is down has no figures: its columns would stand empty.
  const figures = [
    { column: 'gpu', label: t('clusters.freeUnit'), free: freeGpus, of: 'gpu_count' },
    { column: 'cpu', label: t('clusters.col.freeCores'), free: freeCores, of: 'cpu_count' },
    {
      column: 'memory',
      label: t('clusters.col.freeMemory'),
      free: freeMemory,
      of: 'memory_mb',
      say: memoryText,
    },
  ] as const;
  // A scheduler that never says its nodes' memory gets no column of "Not known".
  const told = nodes.some((node) => node.memory_mb != null);
  const shown = nodes.some(counted) ? figures.filter(({ of }) => told || of !== 'memory_mb') : [];
  return (
    <>
      {(nodes.length > 4 || filter !== 'all') && (
        <Chips
          label={t('clusters.nodeState')}
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('filter.all'), count: nodes.length },
            { value: 'idle', label: t('clusters.withFree'), count: idle.length },
            { value: 'abnormal', label: t('clusters.abnormalTab'), count: abnormal.length },
          ]}
        />
      )}
      {rows.length ? (
        <div className="table-wrap">
          <table className="table node-table" data-detail-list>
            <thead>
              <tr>
                <SortHeader sort={sort} column="name">
                  {t('clusters.col.node')}
                </SortHeader>
                {shown.map(({ column, label }) => (
                  <SortHeader key={column} sort={sort} column={column} first="desc" className="num">
                    {label}
                  </SortHeader>
                ))}
                <th className="col-mid">{t(jobTerms(view.logins[0]?.driver ?? '').partition)}</th>
                <SortHeader sort={sort} column="state">
                  {t('clusters.col.state')}
                </SortHeader>
              </tr>
            </thead>
            <tbody>
              {(all ? rows : rows.slice(0, NODE_ROWS)).map((node) => (
                // The row is the target of a pointer; its name is the button a key presses.
                <tr
                  key={node.id}
                  className={at === node.id ? 'clickable selected' : 'clickable'}
                  onClick={() => openNode(node.id)}
                >
                  <td>
                    <button
                      type="button"
                      className="link mono"
                      tabIndex={0}
                      data-detail-key="node"
                      data-detail-id={node.id}
                      aria-current={at === node.id || undefined}
                    >
                      {node.name}
                    </button>
                  </td>
                  {/* Only a node that can take work has anything free to speak of. */}
                  {shown.map(({ column, label, free, of, ...figure }) => (
                    <td key={column} className="num" data-label={counted(node) ? label : undefined}>
                      {counted(node) &&
                        counts(free(node), node[of], 'say' in figure ? figure.say : undefined)}
                    </td>
                  ))}
                  <td className="muted col-mid">{node.partitions.join(', ')}</td>
                  <td>
                    <span title={node.state}>{nodeStateText(node)}</span>
                    {node.reason && (
                      <span className="meta" title={node.reason}>
                        {' · '}
                        {clip(node.reason)}
                      </span>
                    )}
                    {view.old.has(node.id) && (
                      <span className="meta">
                        {' · '}
                        <ClockText>{() => relativeTime(node.observed_at)}</ClockText>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={t('clusters.nodes.noMatch')} />
      )}
      {source && rows.some(unexplained) && <NodeReason ctx={ctx} source={source} ask="sinfo -R" />}
      {!all && rows.length > NODE_ROWS && (
        <button type="button" className="link" onClick={() => setAll(true)}>
          {t('clusters.showAll', { count: rows.length })}
        </button>
      )}
    </>
  );
}

/** Who can sign in here, what each holds, and the GPU limit of each queue. */
function LoginTable({ ctx, view }: { ctx: Ctx; view: ClusterView }) {
  const limits = inTerms(t('clusters.col.qos'), view.group.sources[0]?.driver ?? '');
  return (
    <div className="table-wrap">
      <table className="table cluster-accounts-table">
        <thead>
          <tr>
            <th>{t('sources.col.login')}</th>
            <th className="num">{t('clusters.col.gpuAllocated')}</th>
            <th className="num">{t('clusters.col.gpuQueued')}</th>
            <th>{limits}</th>
          </tr>
        </thead>
        <tbody>
          {view.group.sources.map((source) => {
            const summary = ctx.data.summary.sources[source.id];
            const used = usedByQueue(ctx.data, source);
            return (
              <tr key={source.id}>
                <td>
                  <button type="button" className="link" onClick={() => ctx.diagnose(source)}>
                    {loginLabel(source, ctx.data.sources)}
                  </button>
                  {!source.enabled && <span className="muted"> {t('status.disabled')}</span>}
                </td>
                <td className="num" data-label={t('clusters.col.gpuAllocated')}>
                  {partialCount(summary.allocated, summary.known_allocated)}
                </td>
                <td className="num" data-label={t('clusters.col.gpuQueued')}>
                  {partialCount(summary.requested, summary.known_requested)}
                </td>
                <td data-label={limits}>
                  <Limits entries={source.qos} used={used} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** "normal 4 of 8 · long 4 of 16". The scheduler's raw limits are one hover away. */
function Limits({ entries, used }: { entries: Source['qos']; used: Map<string, number> | null }) {
  if (!entries.length) return <span className="muted">{t('status.unknown')}</span>;
  return (
    <span className="cluster-limits">
      {entries.map((qos) => {
        const limit = qosGpuLimit(qos);
        const value =
          limit == null
            ? used?.get(qos.name)
              ? t('clusters.use.held', { count: used.get(qos.name)! })
              : ''
            : limit === Infinity
              ? t('clusters.qosNoLimit')
              : used
                ? t('clusters.ofCount', { used: used.get(qos.name) ?? 0, count: limit })
                : t('clusters.qosLimit', { count: limit });
        return (
          <span key={qos.name} title={`${JSON.stringify(qos.limits)} · ${qos.origin}`}>
            {qos.name} {value}
          </span>
        );
      })}
    </span>
  );
}
