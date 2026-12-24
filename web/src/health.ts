import { relativeTime, uniqueNodes } from './domain';
import { formatMessage, hasKey, localized, t } from './i18n';
import type { Message } from './i18n';
import { nodeAbnormal, sourceState } from './labels';
import { attentionTone } from './standing';
import type { Attention, CollectionNode, Dashboard, Health, Tool } from './types';

/** How old the figures of the connections that work are; a broken one is reported by itself. */
export function readAt(data: Dashboard | null) {
  if (!data?.as_of) return null;
  const working = data.sources.filter(
    (source) => source.enabled && source.last_success && !source.stale && !source.error,
  );
  return working.length
    ? working.map((source) => source.last_success!).reduce((a, b) => (a < b ? a : b))
    : data.as_of;
}

export function computeHealth(
  data: Dashboard | null,
  health: Health | null,
  error: string | null,
  needsToken: boolean,
  demo: boolean,
  nodes: CollectionNode[] = [],
) {
  const sources = data?.sources ?? [];
  const enabled = sources.filter((source) => source.enabled);
  const at = readAt(data);
  const age = at
    ? relativeTime(at)
    : enabled.some((source) => !source.last_success)
      ? t('health.notCollected')
      : data && !enabled.length
        ? t('health.noSourcesConnected')
        : t('health.unknown');
  const faults: {
    id: string;
    title: string;
    detail: string;
    at?: string;
    page?: 'sources' | 'toolbox';
  }[] = [];
  if (!demo && !needsToken) {
    for (const [id, fault] of Object.entries(health?.background_errors ?? {})) {
      const collector = id === 'collector' || id.startsWith('collector:');
      if (!collector && !health?.plugins?.[id.split(':')[0]]?.enabled) continue;
      faults.push({
        id,
        title: t(collector ? 'health.collectorFault' : 'health.pluginFault'),
        detail: `${id}: ${fault.error}`,
        at: fault.at,
        page: collector ? undefined : 'toolbox',
      });
    }
    const unreadable = Object.entries(health?.unreadable_rows ?? {}).filter(
      ([, count]) => count > 0,
    );
    if (unreadable.length)
      faults.push({
        id: 'unreadable',
        title: t('health.unreadable', {
          count: unreadable.reduce((sum, [, count]) => sum + count, 0),
        }),
        detail: t('health.unreadableIn', {
          list: unreadable
            .map(([table, count]) =>
              t('msg.detail', { text: inventoryLabel(table), detail: count }),
            )
            .join(t('common.listSeparator')),
          next: t('health.serviceLog'),
        }),
      });
    // A route nothing uses yet harms nothing: Connections alone says that it does not answer.
    const used = new Set(sources.map((source) => source.node));
    for (const node of nodes.filter((node) => node.status === 'error' && used.has(node.id)))
      faults.push({
        id: `node:${node.id}`,
        title: t(node.mode === 'jump' ? 'health.jumpFault' : 'health.nodeFault', {
          name: node.name,
        }),
        detail: formatMessage(node.error),
        page: 'sources',
      });
  }
  // Beyond service faults, the pill follows the Needs attention list: dismissing the last item
  // calms it. Service faults are never dismissible and always show.
  const active = (data?.attention ?? []).filter((item) => !item.muted);
  const count = data?.attention_count ?? active.length;
  let level: import('./ui/shapes').StatusKind = 'unknown';
  let label = t('health.unknown');
  let quiet = false;
  if (needsToken) {
    // Signed out: the service state is unknown.
  } else if (error) {
    level = 'error';
    label = t('health.unreachable');
  } else if (faults.length) {
    level = 'error';
    label = faults[0].title;
  } else if (count > 0) {
    // Red only where one of them is: what mends itself does not turn the pill.
    level = active.some((item) => attentionTone(item, sources) === 'red') ? 'error' : 'warn';
    label = t('health.attention', { count });
  } else if (data && !enabled.length) {
    label = t('health.noSourcesConnected');
  } else if (!demo && health?.polling === false) {
    level = 'off';
    label = t('health.pollingOff');
  } else {
    // Nothing needs attention: only the freshness, in a neutral colour.
    quiet = true;
    label = age;
  }
  return {
    level,
    label,
    count: faults.length || error || needsToken ? 0 : count,
    quiet,
    age: needsToken ? t('health.unknown') : age,
    faults,
    collectorFault: faults.some(
      (fault) => fault.id === 'collector' || fault.id.startsWith('collector:'),
    ),
    rows: needsToken
      ? []
      : sources.map((source) => ({
          source,
          state: sourceState(source),
          collecting: data?.collecting?.includes(source.id) || source.status === 'syncing',
        })),
  };
}

/** Allow the scheduler's tick and normal collection time before calling an attempt overdue. */
export function collectionOverdue(at: string | null | undefined, collecting = false) {
  return !collecting && !!at && Date.parse(at) < Date.now() - 2 * 60_000;
}

/** Outside render, where reading the clock is allowed. */
export function ahead(at: string | null | undefined) {
  return !!at && Date.parse(at) > Date.now();
}

export function inventoryLabel(table: string) {
  const key = `health.inventory.${table}`;
  return hasKey(key) ? t(key) : t('health.inventory.other');
}

/** One line on why an item is listed, from what the service already reports about it. */
export function attentionCause(item: Attention, data: Dashboard) {
  const detail = item.details[0];
  // The remote's own words stay in the diagnosis.
  if (detail)
    return typeof detail === 'string' ? detail : formatMessage({ ...detail, detail: null });
  const { error, threshold, minutes } = item.message;
  const source = data.sources.find((source) => source.id === item.subject.id);
  switch (item.kind) {
    case 'source_stale':
      return t('attention.cause.stale');
    case 'cluster_unavailable':
    case 'cluster_degraded': {
      const nodes = uniqueNodes(
        data.nodes.filter((node) => node.cluster_id === source?.cluster_id),
      );
      const count = nodes.filter(nodeAbnormal).length;
      return count ? t('attention.cause.nodes', { count, total: nodes.length }) : null;
    }
    case 'instance_low_use':
      return t('attention.cause.lowUse', {
        threshold: Number(threshold),
        minutes: Number(minutes),
      });
    case 'notification_failed':
      return error ? formatMessage(error as Message) : null;
    case 'unreadable_rows':
      return t('health.serviceLog');
    default:
      return null;
  }
}

export function attentionText(item: Attention, tools: Pick<Tool, 'id' | 'name'>[]) {
  let name = item.subject.name;
  if (item.kind === 'unreadable_rows') name = inventoryLabel(item.subject.id);
  else if (item.subject.kind === 'plugin' || item.subject.kind === 'service') {
    const id = item.subject.id;
    if (id === 'collector' || id.startsWith('collector:')) {
      if (!id.startsWith('collector:commit:')) name = t('health.collector');
    } else {
      const tool = tools.find((tool) => tool.id === id.split(':')[0]);
      name = tool ? localized(tool.name) : t('health.plugin');
    }
  }
  // Titles name what and its state; the error code and cause are in the item's detail.
  const message = { ...item.message, name };
  return formatMessage(message);
}
