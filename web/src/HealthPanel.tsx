import { ClockText } from './data/ClockText';
import { useState } from 'react';
import { X } from 'lucide-react';
import { dateTime, relativeTime } from './domain';
import { t } from './i18n';
import { groupsOf, sourceLabel } from './groups';
import { attentionCause, attentionText, computeHealth, readAt } from './health';
import { routeHash } from './routes';
import { causeText, connectionName } from './sourceHelp';
import { Popover } from './layers/Popover';
import { captureOpener } from './layers/stack';
import type { CollectionNode, Dashboard } from './types';
import { stateOf, stateTone } from './standing';
import './pages/sources.css';

/**
 * What is behind the header's age: how old the figures are, what is out of date and what is wrong
 * with the service. What to do about a connection is said on Connections, not again here.
 */
export function HealthPanel({
  state,
  data,
  busy,
  refresh,
  close,
  nodes,
  tools = [],
}: {
  state: ReturnType<typeof computeHealth>;
  data: Dashboard | null;
  busy: boolean;
  refresh: () => Promise<void>;
  close: () => void;
  nodes?: CollectionNode[];
  /** The tools' names, for an item about one of them. */
  tools?: Parameters<typeof attentionText>[1];
}) {
  const [anchor] = useState(() => captureOpener() ?? document.body);
  const groups = groupsOf(data ?? { sources: [], instances: [] });
  // The service's own trouble that no fault below already tells.
  const service = (data?.attention ?? []).filter(
    (item) =>
      !item.muted &&
      item.action === 'health' &&
      !(state.faults.length && ['service_loop_failed', 'unreadable_rows'].includes(item.kind)),
  );
  const rows = state.rows.filter(({ source }) => source.enabled);
  // A failure leads; what has only gone quiet or was never read follows.
  const behind = rows
    .filter(
      ({ source }) =>
        source.error || source.status === 'error' || source.stale || !source.last_success,
    )
    .sort((a, b) => Number(!a.source.error) - Number(!b.source.error));
  // A read that failed keeps the previous answer; that answer is old too.
  const kept = rows.flatMap(({ source }) =>
    (['jobs', 'nodes', 'instances'] as const).flatMap((inventory) => {
      const retained = source.capabilities.includes(inventory)
        ? []
        : (data?.[inventory].filter((row) => row.source_id === source.id) ?? []);
      if (!retained.length) return [];
      const times = retained.map((row) => row.observed_at);
      const oldest = times.every(Boolean)
        ? (times as string[]).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
        : null;
      return [{ source, inventory, oldest }];
    }),
  );
  const collecting = state.rows.filter((row) => row.collecting).length;
  const at = readAt(data);
  return (
    <Popover anchor={anchor} labelledBy="health-title" close={close}>
      <section className="health-panel">
        <button className="icon-button modal-close" aria-label={t('common.close')} onClick={close}>
          <X size={16} />
        </button>
        <h2 id="health-title">{t('health.title')}</h2>
        <p>
          {data?.sources.length === 0 ? (
            t('health.noSourcesConnected')
          ) : (
            <ClockText>
              {/* Signed out, the service is unknown: the rows are gone and so is the time. */}
              {() =>
                at && state.rows.length
                  ? t('health.figures', { time: relativeTime(at) })
                  : state.age
              }
            </ClockText>
          )}
        </p>
        {state.faults.map((fault) => (
          <div className="health-fault" key={fault.id}>
            <p className="red-text">{fault.title}</p>
            {fault.at && <p className="meta">{dateTime(fault.at)}</p>}
            <details>
              <summary>{t('health.details')}</summary>
              <p>{fault.detail}</p>
            </details>
            {fault.page && (
              <a className="link" href={routeHash(fault.page)} onClick={close}>
                {t(fault.page === 'sources' ? 'nav.sources' : 'nav.toolbox')}
              </a>
            )}
          </div>
        ))}
        {service.map((item) => (
          <div className="health-fault" key={item.key}>
            <p className="red-text">{attentionText(item, tools)}</p>
            <p className="meta">{data && attentionCause(item, data)}</p>
          </div>
        ))}
        {(behind.length > 0 || kept.length > 0) && (
          <ul>
            {behind.map(({ source }) => (
              <li key={source.id}>
                <a
                  href={`${routeHash('sources')}?source=${encodeURIComponent(source.id)}`}
                  onClick={close}
                >
                  <i
                    className={`dot ${stateTone(stateOf(source))}`}
                    style={{ marginInlineEnd: 8 }}
                    aria-hidden="true"
                  />
                  <ClockText>
                    {() => {
                      const name = connectionName(source, groups);
                      return source.last_success || source.error
                        ? causeText(source, name, nodes)
                        : `${name}: ${t('health.notCollected')}`;
                    }}
                  </ClockText>
                </a>
                {source.last_success && (
                  <span className="meta">
                    <ClockText>
                      {() => t('connections.updated', { age: relativeTime(source.last_success) })}
                    </ClockText>
                  </span>
                )}
              </li>
            ))}
            {kept.map(({ source, inventory, oldest }) => (
              <li key={`${source.id}:${inventory}`}>
                <ClockText>
                  {() =>
                    `${sourceLabel(groups, source)} · ${t('health.retained', {
                      inventory: t(`health.inventory.${inventory}`),
                      time: oldest ? relativeTime(oldest) : t('health.unknown'),
                    })}`
                  }
                </ClockText>
              </li>
            ))}
          </ul>
        )}
        {collecting > 0 && <p className="meta">{t('health.collecting', { count: collecting })}</p>}
        {state.rows.length > 0 && (
          <footer>
            <a className="link" href={routeHash('sources')} onClick={close}>
              {t('nav.sources')}
            </a>
            <button
              className="button"
              aria-disabled={busy || undefined}
              onClick={() => {
                // Not disabled meanwhile: that would take the focus from the button.
                if (!busy) void refresh();
              }}
            >
              {t('health.collectAll')}
            </button>
          </footer>
        )}
      </section>
    </Popover>
  );
}
