import { ClockText } from '../data/ClockText';
import { UnmeasuredLinks } from './UnmeasuredLinks';
import { useRouteParam } from '../useRouteParam';
import type { ComputeNode, NodeSummary, Source, Summary } from '../types';
import { findGroup } from '../groups';
import { t } from '../i18n';
import type { MessageKey } from '../i18n';
import { qosGpuLimit, relativeTime, uniqueNodes, sourceHasData } from '../domain';
import { partialCount } from '../domain';
import { nodeTone, sourceState } from '../labels';
import { Chips, Empty, Meter, Panel, Status } from '../ui';
import { SortHeader, useSort } from '../ui/SortHeader';
import type { Ctx } from './shared';
import { GroupFilter, SearchBox } from './shared';
import { matches } from './util';
import { groupSummary } from './summary';

export function ClustersPage({ ctx }: { ctx: Ctx }) {
  const { data, group, query, groups } = ctx;
  const [requestedFilter, setNodeFilter] = useRouteParam('nodes', 'all');
  const nodeFilter = ['all', 'idle', 'abnormal'].includes(requestedFilter)
    ? requestedFilter
    : 'all';
  const nodeSort = useSort<ComputeNode>('nsort', {
    name: (node) => node.name,
    cluster: (node) => findGroup(groups, node.cluster_id)?.label ?? node.cluster_id,
    gpu: (node) => node.gpu_allocated,
    cpu: (node) => node.cpu_allocated,
    // By severity, trouble first, not by the label's spelling.
    state: (node) => STATE_ORDER.indexOf(nodeStateKey(node)),
  });
  const clusters = groups.filter((item) => item.kind === 'cluster');
  const visible = clusters.filter((item) => group === 'all' || item.key === group);
  const keys = new Set(visible.map((item) => item.key));
  const accounts = data.sources.filter(
    (source) => source.kind === 'cluster' && keys.has(source.cluster_id),
  );
  const nodes = uniqueNodes(
    data.nodes.filter(
      (node) =>
        keys.has(node.cluster_id) &&
        data.sources.some(
          (source) => source.id === node.source_id && sourceHasData(source, 'nodes'),
        ),
    ),
  ).filter((node) =>
    matches(query, node.name, node.partitions.join(' '), node.state, nodeStateText(node)),
  );
  const idle = nodes.filter((node) => nodeTone(node) === 'green');
  const abnormal = nodes.filter((node) => nodeTone(node) === 'red');
  const shownNodes = nodeFilter === 'idle' ? idle : nodeFilter === 'abnormal' ? abnormal : nodes;
  if (!clusters.length)
    return (
      <Panel>
        <Empty
          title={t('clusters.empty')}
          action={
            ctx.demo || ctx.readOnly ? undefined : (
              <button
                className="button primary"
                onClick={() => ctx.configure(undefined, { kind: 'cluster' })}
              >
                {t('clusters.add')}
              </button>
            )
          }
        />
      </Panel>
    );
  return (
    <>
      <div className="toolbar bare">
        <GroupFilter ctx={ctx} options={clusters} allLabel={t('jobs.allClusters')} />
      </div>
      <div className="cluster-cards">
        {visible.map((item) => {
          const { nodes, state, stateLabel, scoped: mine } = groupSummary(data, item);
          // No usable GPU is not "0 free": say what holds them back.
          const unusable = nodes.nodes > 0 && nodes.usable === 0 && !nodes.on_demand;
          const why = unusable
            ? [
                ...new Set(
                  uniqueNodes(data.nodes.filter((node) => node.cluster_id === item.key))
                    .filter((node) => node.gpu_count !== 0 && nodeTone(node) !== 'green')
                    .map(nodeStateText),
                ),
              ].join(' · ')
            : '';
          const tone =
            state === 'unavailable' ? 'red-text' : state === 'degraded' ? 'amber-text' : '';
          const usage = [
            {
              label: t('clusters.inUse'),
              value: partialCount(mine.allocated, mine.known_allocated),
              items: mine.unmeasured,
            },
            {
              label: t('clusters.queued'),
              value: partialCount(mine.requested, mine.known_requested),
              items: mine.queued_unmeasured,
            },
          ];
          return (
            <section className="panel cluster-card" aria-label={item.label} key={item.key}>
              <header>
                <strong>{item.label}</strong>
                <Status state={state} label={stateLabel} />
              </header>
              {unusable ? (
                <dl>
                  <dt>{t('clusters.noUsable')}</dt>
                  <dd>
                    <strong className={`cluster-hero reason ${tone}`}>
                      {why || t('clusters.noGpus')}
                    </strong>
                  </dd>
                </dl>
              ) : (
                <>
                  <dl>
                    <dt>{t('clusters.freeUnit', { count: nodes.unallocated ?? 0 })}</dt>
                    <dd>
                      <strong className={`cluster-hero ${tone}`}>
                        {nodes.nodes ? (nodes.unallocated ?? '—') : '—'}
                      </strong>
                    </dd>
                    {nodes.nodes > 0 && (
                      <>
                        <dt>{t('overview.col.capacity')}</dt>
                        <dd>
                          {nodes.allocated ?? '—'}{' '}
                          <span className="muted">
                            / {partialCount(nodes.usable, nodes.known_usable)}
                          </span>
                        </dd>
                      </>
                    )}
                  </dl>
                  <CapacityBar nodes={nodes} />
                </>
              )}
              <footer>
                <span className="muted">{t('clusters.mine')}</span>
                {usage.map(({ label, value, items }) => (
                  <span key={label}>
                    <span className="muted">{label}</span>{' '}
                    <strong>
                      <UnmeasuredLinks
                        value={value}
                        items={items}
                        label={`${label} · ${t('unmeasured.count', { count: items.length })}`}
                        ctx={ctx}
                      />
                    </strong>
                  </span>
                ))}
              </footer>
            </section>
          );
        })}
      </div>
      <Panel
        title={t('clusters.accounts')}
        actions={
          ctx.demo || ctx.readOnly ? undefined : (
            <button
              className="button small"
              onClick={() => ctx.configure(undefined, { kind: 'cluster' })}
            >
              {t('clusters.addAccount')}
            </button>
          )
        }
      >
        <div className="table-wrap">
          <table className="table stack-on-phone cluster-accounts-table">
            <thead>
              <tr>
                <th>{t('job.cluster')}</th>
                <th>{t('sources.col.login')}</th>
                <th className="col-mid">{t('clusters.col.sshHost')}</th>
                <th className="num">{t('clusters.col.gpus')}</th>
                <th>{t('clusters.col.qos')}</th>
                <th className="num col-low">{t('clusters.col.lastSuccess')}</th>
                <th>{t('clusters.col.state')}</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((source) => (
                <AccountRow key={source.id} source={source} ctx={ctx} />
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title={t('clusters.nodes')}>
        <div className="toolbar">
          <Chips
            label={t('clusters.nodeState')}
            value={nodeFilter}
            onChange={setNodeFilter}
            options={[
              { value: 'all', label: t('filter.all'), count: nodes.length },
              { value: 'idle', label: t('clusters.idle'), count: idle.length },
              { value: 'abnormal', label: t('clusters.abnormalTab'), count: abnormal.length },
            ]}
          />
          <div className="toolbar-end">
            <SearchBox ctx={ctx} placeholder={t('clusters.searchNodes')} />
          </div>
        </div>
        {shownNodes.length ? (
          <div className="table-wrap">
            <table className="table stack-on-phone">
              <thead>
                <tr>
                  <SortHeader sort={nodeSort} column="name">
                    {t('clusters.col.node')}
                  </SortHeader>
                  <SortHeader sort={nodeSort} column="cluster">
                    {t('clusters.col.cluster')}
                  </SortHeader>
                  <SortHeader sort={nodeSort} column="gpu" first="desc" className="num">
                    {t('clusters.col.gpuAllocated')}
                  </SortHeader>
                  <SortHeader sort={nodeSort} column="cpu" first="desc" className="num">
                    {t('clusters.col.cpuAllocated')}
                  </SortHeader>
                  <th>{t('clusters.col.partition')}</th>
                  <SortHeader sort={nodeSort} column="state">
                    {t('clusters.col.state')}
                  </SortHeader>
                </tr>
              </thead>
              <tbody>
                {nodeSort.rows(shownNodes).map((node) => (
                  <tr key={node.id}>
                    <td className="mono">{node.name}</td>
                    <td data-label={t('clusters.col.cluster')}>
                      {findGroup(groups, node.cluster_id)?.label ?? node.cluster_id}
                    </td>
                    <td className="num" data-label={t('clusters.col.gpuAllocated')}>
                      <Meter
                        value={
                          node.gpu_count && node.gpu_allocated != null
                            ? (node.gpu_allocated / node.gpu_count) * 100
                            : null
                        }
                        text={`${node.gpu_allocated ?? '?'} / ${node.gpu_count ?? '?'}`}
                      />
                    </td>
                    <td className="num phone-hide" data-label={t('clusters.col.cpuAllocated')}>
                      {node.cpu_allocated ?? '?'} / {node.cpu_count ?? '?'}
                    </td>
                    <td className="muted" data-label={t('clusters.col.partition')}>
                      {node.partitions.join(', ') || '—'}
                    </td>
                    <td data-label={t('clusters.col.state')}>
                      {/* Shape and plain words as in every table; the scheduler's own word is one hover away. */}
                      <span className={`status ${nodeTone(node)}`} title={node.state}>
                        <i />
                        {nodeStateText(node)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={nodes.length || query ? t('clusters.nodes.noMatch') : t('clusters.nodes.none')}
          />
        )}
      </Panel>
    </>
  );
}

/** Scheduler words for a node that cannot take work, most serious first. */
const TROUBLE: [RegExp, MessageKey][] = [
  [/down/, 'clusters.state.down'],
  [/not_resp|\*/, 'clusters.state.silent'],
  [/drain/, 'clusters.state.drain'],
  [/maint/, 'clusters.state.maint'],
  [/reserved/, 'clusters.state.reserved'],
];
/** Scheduler words for a working node, fullest first. */
const WORKING: [RegExp, MessageKey][] = [
  [/alloc/, 'clusters.state.full'],
  [/mix/, 'clusters.state.mixed'],
  [/idle/, 'clusters.idle'],
];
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

/** The plain label for a node's state; `null` when the scheduler's word is not a common one. */
function nodeStateKey(node: ComputeNode): MessageKey | null {
  if (/^FUTURE$/i.test(node.state)) return 'clusters.future';
  if (node.health_reason === 'no_partition') return 'clusters.noPartition';
  if (node.health === 'on_demand') return 'clusters.onDemand';
  // Power flags say how a node saves energy, not that it is down.
  const words = node.state.toLowerCase().replace(/power(?:ed|ing)?_(?:down|up)/g, '');
  // An unavailable node is never called idle or in use, whatever else its state lists.
  const states = node.health === 'unavailable' ? TROUBLE : [...TROUBLE, ...WORKING];
  return states.find(([pattern]) => pattern.test(words))?.[1] ?? null;
}

/** A node's state as its row reads: plain words, or the scheduler's own for an uncommon state. */
function nodeStateText(node: ComputeNode) {
  const key = nodeStateKey(node);
  return key ? t(key) : node.state;
}

/** Running and queued gaps, each source and reason listed once. */
function mergeUnmeasured(summary: Summary) {
  return [
    ...summary.unmeasured,
    ...summary.queued_unmeasured.filter(
      (item) =>
        !summary.unmeasured.some(
          (other) => other.subject.id === item.subject.id && other.reason.code === item.reason.code,
        ),
    ),
  ];
}

/**
 * Allocated, free, on-demand and unavailable GPUs as one segmented bar. Its name has all the
 * numbers; hovering a segment reads that segment's own.
 */
function CapacityBar({ nodes }: { nodes: NodeSummary }) {
  if (!nodes.nodes) return null;
  const parts = [
    ['allocated', nodes.allocated, t('clusters.bar.allocated', { count: nodes.allocated ?? '—' })],
    ['free', nodes.unallocated, t('clusters.bar.free', { count: nodes.unallocated ?? '—' })],
    ['on-demand', nodes.on_demand, t('summary.onDemand', { count: nodes.on_demand ?? 0 })],
    [
      'unavailable',
      nodes.unavailable,
      t('clusters.bar.unavailable', { count: nodes.unavailable ?? '—' }),
    ],
  ] as const;
  const label = [
    ...parts.filter(([kind, count]) => kind !== 'on-demand' || count).map(([, , text]) => text),
    ...(nodes.unknown ? [t('summary.unknownNodes', { count: nodes.unknown })] : []),
  ].join(' · ');
  // An unknown total is a hatched bar, not an empty space; its name says what is unknown.
  return (
    <span
      className={nodes.capacity ? 'capacity-bar' : 'capacity-bar unknown'}
      role="img"
      aria-label={label}
      title={label}
    >
      {parts.map(
        ([kind, count, text]) =>
          !!count && <i key={kind} className={kind} title={text} style={{ flexGrow: count }} />,
      )}
    </span>
  );
}

function AccountRow({ source, ctx }: { source: Source; ctx: Ctx }) {
  const summary = ctx.data.summary.sources[source.id];
  // What and its state; why a login fails is in its pane, which the row opens.
  return (
    <>
      <tr
        className="clickable"
        tabIndex={0}
        onClick={() => ctx.diagnose(source)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target === event.currentTarget) ctx.diagnose(source);
        }}
      >
        <td>
          <strong>{source.name}</strong>
        </td>
        <td className="mono" data-label={t('sources.col.login')}>
          {source.username || '—'}
        </td>
        <td className="mono col-mid" data-label={t('clusters.col.sshHost')}>
          {source.ssh_alias || <span className="muted">{t('common.notSet')}</span>}
        </td>
        <td className="num" data-label={t('clusters.col.gpus')}>
          <UnmeasuredLinks
            value={`${partialCount(summary.allocated, summary.known_allocated)} / ${partialCount(summary.requested, summary.known_requested)}`}
            items={mergeUnmeasured(summary)}
            ctx={ctx}
          />
        </td>
        <td data-label={t('clusters.col.qos')}>
          <AccountLimits entries={source.qos} />
        </td>
        <td className="num col-low" data-label={t('clusters.col.lastSuccess')}>
          <ClockText>{() => relativeTime(source.last_success)}</ClockText>
        </td>
        <td data-label={t('clusters.col.state')}>
          <Status state={sourceState(source)} />
        </td>
      </tr>
    </>
  );
}

const SHOWN_LIMITS = 3;

/** What the login may use: each QoS or queue with its GPU limit; a long list folds. */
function AccountLimits({ entries }: { entries: Source['qos'] }) {
  if (!entries.length) return <span className="muted">—</span>;
  const tags = (
    <span className="tags">
      {entries.map((qos) => {
        const limit = qosGpuLimit(qos);
        return (
          <span
            key={qos.name}
            className="tag"
            title={`${JSON.stringify(qos.limits)} · ${qos.origin}`}
          >
            {qos.name}
            {limit != null && (
              <span className="tag-detail">
                {limit === Infinity
                  ? t('clusters.qosNoLimit')
                  : t('clusters.qosLimit', { count: limit })}
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
  if (entries.length <= SHOWN_LIMITS) return tags;
  return (
    <details className="account-qos" onClick={(event) => event.stopPropagation()}>
      <summary>
        {t('clusters.qosMore', {
          names: entries
            .slice(0, SHOWN_LIMITS - 1)
            .map((qos) => qos.name)
            .join(t('common.listSeparator')),
          count: entries.length - SHOWN_LIMITS + 1,
        })}
      </summary>
      {tags}
    </details>
  );
}
