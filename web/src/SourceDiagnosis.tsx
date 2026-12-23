import { useSourceInFlight } from './sourceActions';
import { ClockText } from './data/ClockText';
import { collectionOverdue } from './health';
import { useState, type ReactNode } from 'react';
import { Ellipsis, X } from 'lucide-react';
import { ConnectionChecks } from './ConnectionChecks';
import { useConfirm } from './layers/useConfirm';
import { dateTime, money } from './domain';
import { driverInfo, fieldValue, primaryField } from './drivers';
import { formatMessage, localized, t } from './i18n';
import { sourceState } from './labels';
import { sourceFailure } from './sourceHelp';
import { NextStepLine } from './ui/NextStepLine';
import { LazyMenuButton } from './pages/LazyMenu';
import { Status } from './ui';
import type { CollectionNode, DriverInfo, Job, Source } from './types';

/**
 * A source's detail, with the same anatomy as a job's: the name and its state, one action row,
 * the error as lead text (the "why" the list does not show), key figures, then what it reads.
 * Reading it never runs a check; only the Test connection button does.
 */
export function SourceDiagnosis({
  source,
  offline,
  observedJobs = [],
  viewOnly = false,
  demo,
  drivers,
  nodes = [],
  server,
  collecting = false,
  configure,
  addLogin,
  remove,
  collect,
  pause,
  snooze = [],
  close,
}: {
  source: Source;
  offline?: ReactNode;
  observedJobs?: Job[];
  viewOnly?: boolean;
  demo: boolean;
  drivers: DriverInfo[];
  nodes?: CollectionNode[];
  /** The service's machine, when this page is open on another one. */
  server?: string;
  collecting?: boolean;
  configure?: () => void;
  /** A cluster takes further logins; the form opens with this cluster filled in. */
  addLogin?: () => void;
  /** Removes the source from ComputeDeck; asked for confirmation here first. */
  remove?: () => Promise<void>;
  collect?: () => Promise<void>;
  pause?: () => Promise<void>;
  /** Snooze entries for the source's attention item, when it has one. */
  snooze?: { id: string; label: string; action: () => void }[];
  close?: () => void;
}) {
  const inFlight = useSourceInFlight();
  const [check, setCheck] = useState(0);
  // Example data runs no check; the button says so when it is used.
  const [readOnly, setReadOnly] = useState(false);
  const [confirm, confirmation] = useConfirm();
  const active = collecting || source.status === 'syncing';
  const info = driverInfo(drivers, source.driver);
  const primary = primaryField(info);
  const reference = primary ? fieldValue(source, primary.key) : '';
  const route = nodes.find((node) => node.id === source.node);
  const busy = active || !!inFlight[source.id] || !!offline;
  const origin = server || t('connection.client');
  const executor = route && route.mode !== 'jump' ? route.name : origin;
  const path = [
    server && t('connection.client'),
    origin,
    source.node && (route?.name ?? source.node),
    source.name,
  ]
    .filter(Boolean)
    .join(' → ');
  const failure = sourceFailure(source, nodes, server);
  const step = failure?.step;
  const menu = [
    ...(collect
      ? [
          {
            id: 'collect',
            label: t('sources.collectNow'),
            // Example mode answers a click with why nothing changes, not with a dead control.
            disabled: busy || !source.enabled,
            action: () => void collect(),
          },
        ]
      : []),
    ...(configure ? [{ id: 'configure', label: t('common.configure'), action: configure }] : []),
    ...(addLogin ? [{ id: 'add-login', label: t('sources.addLogin'), action: addLogin }] : []),
    ...(pause
      ? [
          {
            id: 'pause',
            label: t(source.enabled ? 'sources.pause' : 'sources.resume'),
            disabled: !!inFlight[source.id],
            action: () => void pause(),
          },
        ]
      : []),
    ...snooze,
    ...(remove
      ? [
          {
            id: 'remove',
            label: t('common.remove'),
            action: () => {
              if (demo) setReadOnly(true);
              else
                void confirm(
                  t('source.deleteConfirm', { name: source.name }),
                  t('layer.removeSource'),
                ).then((confirmed) => {
                  if (confirmed) void remove();
                });
            },
          },
        ]
      : []),
  ];
  return (
    <div className="source-diagnosis">
      <header className="drawer-header">
        <div>
          <span className="drawer-kind">{t('nav.sources')}</span>
          <div className="drawer-title">
            <h2 id="modal-title" tabIndex={-1}>
              {source.name}
            </h2>
            <Status state={sourceState(source)} />
          </div>
          <div className="drawer-chips">
            <code className="drawer-id">{localized(info.label)}</code>
            {reference && <code className="drawer-id">{reference}</code>}
          </div>
        </div>
        {close && (
          <button className="icon-button" aria-label={t('common.close')} onClick={close}>
            <X size={16} />
          </button>
        )}
      </header>
      <div className="drawer-body">
        {confirmation}
        {offline}
        <ClockText>
          {() => {
            // The cause in plain words leads; what the other side said follows, smaller.
            const why =
              failure?.line ||
              formatMessage(source.error) ||
              (collectionOverdue(source.next_due_at, active) ? t('health.overdueReason') : '');
            if (!why && source.stale)
              return <p className="callout amber">{t('connection.stale')}</p>;
            return (
              why && (
                <div className="callout red">
                  <p className="lead">{why}</p>
                  {failure?.line && failure.detail && (
                    <p className="muted raw-error">{failure.detail}</p>
                  )}
                  {/* The error is the scheduler's or SSH's own words; this is what to do with it. */}
                  {step ? (
                    <NextStepLine step={step} edit={configure} />
                  ) : (
                    <p>{t('sources.errorNext')}</p>
                  )}
                </div>
              )
            );
          }}
        </ClockText>
        {!viewOnly && (
          <div className="drawer-actions">
            <button
              className="button primary"
              disabled={busy}
              onClick={() => (demo ? setReadOnly(true) : setCheck(check + 1))}
            >
              {t('sources.testConnection')}
            </button>
            {menu.length > 0 && (
              <LazyMenuButton className="icon-button" aria-label={t('drawer.more')} items={menu}>
                <Ellipsis size={16} />
              </LazyMenuButton>
            )}
          </div>
        )}
        {readOnly && (
          <p className="panel-note" role="status">
            {t('toast.demoReadOnly')}
          </p>
        )}
        {/* The result belongs to the button above it. */}
        {check > 0 && <ConnectionChecks key={check} sourceId={source.id} />}
        <div className="collection-path">
          <strong>{t('connection.path')}</strong>
          <p>{path}</p>
          <span className="muted">{t('connection.checkedOn', { name: executor })}</span>
          {route?.status === 'error' && (
            <p className="red-text">{t('connection.nodeFailed', { name: route.name })}</p>
          )}
        </div>
        {source.enabled && !source.last_success && !source.error && (
          <p className="panel-note">{t('connection.neverCollected')}</p>
        )}
        {observedJobs.length > 0 && (
          <section className="source-reads">
            <h3>{t('connection.inspector')}</h3>
            <p className="muted">{t('connection.waitFresh')}</p>
            <div className="toolbar bare">
              {observedJobs.slice(0, 3).map((job) => (
                <a key={job.id} className="link" href={'#/jobs?job=' + encodeURIComponent(job.id)}>
                  {job.name}
                </a>
              ))}
              {observedJobs.length > 3 && (
                <span>{t('connection.otherJobs', { count: observedJobs.length - 3 })}</span>
              )}
            </div>
          </section>
        )}
        {source.warnings
          ?.filter(
            (warning) =>
              !info.checks.some(
                (item) => typeof warning !== 'string' && item.warning === warning.code,
              ),
          )
          .map((warning, index) => (
            <div key={index} className="callout amber">
              <p>{formatMessage(warning)}</p>
            </div>
          ))}
        <dl className="figures">
          <div>
            <dt>{t('clusters.col.lastSuccess')}</dt>
            <dd>{source.last_success ? dateTime(source.last_success) : '—'}</dd>
          </div>
          <div>
            <dt>
              <ClockText>
                {() =>
                  t(
                    collectionOverdue(source.next_due_at, active)
                      ? 'sources.wasDue'
                      : 'sources.nextTry',
                  )
                }
              </ClockText>
            </dt>
            <dd>{source.enabled && source.next_due_at ? dateTime(source.next_due_at) : '—'}</dd>
          </div>
          <div>
            <dt>{t('clusters.col.interval')}</dt>
            <dd>{t('common.minutes', { count: source.interval_minutes })}</dd>
          </div>
          <div>
            <dt>{t('sources.col.route')}</dt>
            <dd>{source.node ? (route?.name ?? source.node) : t('routes.kind.direct')}</dd>
          </div>
          {source.account?.balance != null && (
            <div>
              <dt>{t('sources.col.balance')}</dt>
              <dd>{money(source.account.balance, source.account.currency)}</dd>
            </div>
          )}
        </dl>
        {info.checks.length > 0 && (
          <section className="source-reads" aria-label={t('sources.col.reads')}>
            <h3>{t('sources.col.reads')}</h3>
            <ul>
              {info.checks.map((item) => {
                const state = !source.last_success
                  ? 'pending'
                  : source.capabilities.includes(item.capability)
                    ? 'ok'
                    : 'missing';
                const notice = source.warnings?.find(
                  (warning) => typeof warning !== 'string' && warning.code === item.warning,
                );
                return (
                  <li key={item.capability} className={`capability ${state}`}>
                    <code>{item.command}</code>
                    <span>{localized(item.label)}</span>
                    {/* The list is what it reads; only a read that is missing says so. */}
                    {state !== 'ok' && <span>{t(`sources.capability.${state}`)}</span>}
                    {notice && <span className="muted">{formatMessage(notice)}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
