import { ClockText } from './data/ClockText';
import { useState } from 'react';
import { X } from 'lucide-react';
import { dateTime, relativeTime } from './domain';
import { t } from './i18n';
import { groupsOf, sourceLabel } from './groups';
import {
  attentionCause,
  attentionText,
  collectionOverdue,
  computeHealth,
  nextAttemptText,
} from './health';
import { routeHash } from './routes';
import { Status } from './ui';
import { NextStepLine } from './ui/NextStepLine';
import { sourceFailure } from './sourceHelp';
import { Popover } from './layers/Popover';
import { captureOpener } from './layers/stack';
import type { Attention, CollectionNode, Dashboard, Source } from './types';

/** Where an item that no source row stands for is looked into. */
function attentionLink({ action, subject }: Attention) {
  if (action === 'diagnose')
    return `${routeHash('sources')}?source=${encodeURIComponent(subject.id)}`;
  if (action === 'instance')
    return `${routeHash('cloud')}?instance=${encodeURIComponent(subject.id)}`;
  return routeHash(action === 'health' ? 'overview' : action);
}

/** What failed, then what to do; the remote's own words stay one click away. */
function Failure({
  failure,
  edit,
  leave,
}: {
  failure: ReturnType<typeof sourceFailure>;
  edit?: () => void;
  leave: () => void;
}) {
  if (!failure) return null;
  return (
    <>
      {failure.detail ? (
        <details>
          <summary>{failure.line || t('health.details')}</summary>
          <p>{failure.detail}</p>
        </details>
      ) : (
        <p className="lead">{failure.line}</p>
      )}
      {failure.step && (
        <NextStepLine step={failure.step} className="lead" edit={edit} leave={leave} />
      )}
    </>
  );
}

export function HealthPanel({
  state,
  data,
  busy,
  refresh,
  close,
  addSource,
  nodes,
  server,
  tools = [],
  configure,
}: {
  state: ReturnType<typeof computeHealth>;
  data: Dashboard | null;
  busy: boolean;
  refresh: (sourceId?: string) => Promise<void>;
  close: () => void;
  addSource?: () => void;
  /** Routes, for the command that repeats a routed source's login. */
  nodes?: CollectionNode[];
  /** The service's machine, when this page is open on another one. */
  server?: string;
  /** The tools' names, for an item about one of them. */
  tools?: Parameters<typeof attentionText>[1];
  configure?: (source: Source) => void;
}) {
  const [anchor] = useState(() => captureOpener() ?? document.body);
  const groups = groupsOf(data ?? { sources: [], instances: [] });
  // What needs a look comes first, worst first; sources that are fine fold into one line.
  const rank = (status: string) =>
    ['error', 'unavailable', 'degraded', 'stale'].indexOf(status) + 1 || 9;
  // A source that is being collected right now is doing what it should.
  const calm = (status: string) => status === 'ready' || status === 'syncing';
  const troubled = state.rows
    .filter((row) => !calm(row.state))
    .sort((a, b) => rank(a.state) - rank(b.state));
  const fine = state.rows.filter((row) => calm(row.state));
  // Everything counted is listed: a troubled source by its own row, the rest here.
  const others = state.count
    ? (data?.attention ?? []).filter(
        (item) =>
          !item.muted &&
          !(
            item.subject.kind === 'source' && troubled.some((r) => r.source.id === item.subject.id)
          ),
      )
    : [];
  const sourceRow = ({ source, state: sourceStatus, collecting }: (typeof state.rows)[number]) => (
    <div className="health-row" key={source.id}>
      <div className="health-row-heading">
        <strong>{sourceLabel(groups, source)}</strong>
        <Status state={sourceStatus} />
      </div>
      <Failure
        failure={sourceFailure(source, nodes, server)}
        edit={configure && (() => configure(source))}
        leave={close}
      />
      <p title={source.last_success ?? ''}>
        <ClockText>
          {() =>
            t('health.lastSuccess', {
              time: source.last_success
                ? relativeTime(source.last_success)
                : t('health.notCollected'),
            })
          }
        </ClockText>
      </p>
      {/* The next attempt is worth a line only when it is not the ordinary schedule. */}
      {source.enabled &&
        (collecting ||
          (source.failures ?? 0) > 0 ||
          collectionOverdue(source.next_due_at, collecting)) && (
          <p>
            <ClockText>
              {() =>
                source.status === 'syncing'
                  ? t('health.collectingSince', { time: dateTime(source.last_attempt) })
                  : collecting
                    ? t('health.queued')
                    : nextAttemptText(source.next_due_at, collecting)
              }
            </ClockText>
            {!collecting &&
              (source.failures ?? 0) > 0 &&
              ` · ${t('health.backoff', { count: source.failures })}`}
          </p>
        )}
      {(['jobs', 'nodes', 'instances'] as const)
        .filter((inventory) => !source.capabilities.includes(inventory))
        .map((inventory) => {
          const retained = data?.[inventory].filter((row) => row.source_id === source.id) ?? [];
          if (!retained.length) return null;
          const times = retained.map((row) => row.observed_at);
          const oldest = times.every(Boolean)
            ? (times as string[]).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
            : null;
          return (
            <p key={inventory}>
              <ClockText>
                {() =>
                  t('health.retained', {
                    inventory: t(`health.inventory.${inventory}`),
                    time: oldest ? relativeTime(oldest) : t('health.unknown'),
                  })
                }
              </ClockText>
            </p>
          );
        })}
      {source.enabled && !collecting && (
        <button
          className="link"
          aria-label={t('health.retrySource', { name: sourceLabel(groups, source) })}
          disabled={busy}
          onClick={() => void refresh(source.id)}
        >
          {t('common.retry')}
        </button>
      )}
    </div>
  );
  return (
    <Popover anchor={anchor} labelledBy="health-title" close={close}>
      <section className="health-panel">
        <button className="icon-button modal-close" aria-label={t('common.close')} onClick={close}>
          <X size={16} />
        </button>
        <h2 id="health-title">{t('health.title')}</h2>
        {/* The count is on the button that opened this; here are the things it counts. */}
        <p>
          <ClockText>
            {() => {
              if (!data?.as_of) return state.age;
              const age = relativeTime(data.as_of);
              const oldest = t('health.oldest', { time: age });
              return state.count > 0 || state.label === age
                ? oldest
                : t('health.withAge', { label: state.label, age: oldest });
            }}
          </ClockText>
        </p>
        {others.map((item) => (
          <div className="health-row counted" key={item.key}>
            <a href={attentionLink(item)} onClick={close}>
              {attentionText(item, tools)}
            </a>
            <p>{data && attentionCause(item, data)}</p>
          </div>
        ))}
        {state.faults.map((fault) => (
          <div className="health-row" key={fault.id}>
            <strong>{fault.title}</strong>
            {fault.at && <p>{dateTime(fault.at)}</p>}
            <details>
              <summary>{t('health.details')}</summary>
              <p>{fault.detail}</p>
            </details>
            {fault.page && (
              <a href={`#/${fault.page}`} onClick={close}>
                {t(fault.page === 'sources' ? 'nav.sources' : 'nav.toolbox')}
              </a>
            )}
          </div>
        ))}
        {state.count > 0 && state.rows.length > 0 && <h3>{t('nav.sources')}</h3>}
        {troubled.map(sourceRow)}
        {fine.length > 0 && troubled.length > 0 ? (
          <details className="health-fine">
            <summary>
              {t(fine.length === 1 ? 'health.fine.one' : 'health.fine', { count: fine.length })}
            </summary>
            {fine.map(sourceRow)}
          </details>
        ) : (
          fine.map(sourceRow)
        )}
        {data?.sources.length === 0 && <p>{t('health.noSources')}</p>}
        {state.rows.length ? (
          <button className="button" disabled={busy} onClick={() => void refresh()}>
            {t('health.collectAll')}
          </button>
        ) : addSource ? (
          <button className="button" disabled={busy} onClick={addSource}>
            {t('source.add')}
          </button>
        ) : null}
      </section>
    </Popover>
  );
}
