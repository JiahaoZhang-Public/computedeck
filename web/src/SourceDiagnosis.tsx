import { AskSomeone } from './AskSomeone';
import { useSourceInFlight } from './sourceActions';
import { ClockText } from './data/ClockText';
import { ahead, collectionOverdue } from './health';
import { useEffect, useState, type ReactNode } from 'react';
import { Ellipsis, X } from 'lucide-react';
import { ConnectionChecks } from './ConnectionChecks';
import { useCopy } from './copy';
import { useConfirm } from './layers/useConfirm';
import { dateTime, money, relativeTime } from './domain';
import { driverInfo, fieldValue, primaryField } from './drivers';
import { formatMessage, localized, t } from './i18n';
import { causeKey, causeText, login, ownKey, removalMore, sourceFailure } from './sourceHelp';
import { mendsItself, stateName, stateOf, stateTone } from './standing';
import { NextStepLine } from './ui/NextStepLine';
import { LazyMenuButton } from './pages/LazyMenu';
import { api } from './api';
import type { CollectionNode, DriverInfo, Job, Source } from './types';
import './ui/board.css';
import './pages/sources.css';

/** Whether the service reads on its own; unknown until it has said so. */
function usePolling() {
  const [polling, setPolling] = useState<boolean>();
  useEffect(() => {
    async function read() {
      const health = await api<{ polling?: boolean } | null>('/health');
      setPolling(health?.polling);
    }
    // Without an answer the panel says what it would say of a service that polls.
    read().catch(() => {});
  }, []);
  return polling;
}

/**
 * A connection's detail: the answer (why it is not working, or that it is), what to do about it,
 * and the one check that says more. What it reads, its route and its schedule are folded.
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
  sources = [],
  server,
  collecting = false,
  configure,
  addLogin,
  remove,
  collect,
  pause,
  snooze = [],
  hidden,
  close,
}: {
  source: Source;
  offline?: ReactNode;
  observedJobs?: Job[];
  viewOnly?: boolean;
  demo: boolean;
  drivers: DriverInfo[];
  nodes?: CollectionNode[];
  /** Every connection: a key another one uses is not offered for deletion. */
  sources?: Source[];
  /** The service's machine, when this page is open on another one. */
  server?: string;
  collecting?: boolean;
  configure?: () => void;
  /** A cluster takes further logins; the form opens with this cluster filled in. */
  addLogin?: () => void;
  /** Removes the source from ComputeDeck; asked for confirmation here first. */
  remove?: (deleteKey: boolean) => Promise<void>;
  collect?: () => Promise<void>;
  pause?: () => Promise<void>;
  /** Hides the source's problem, or brings a hidden one back. */
  snooze?: { id: string; label: string; action: () => void }[];
  /** Says that the problem is hidden, and until when. */
  hidden?: string;
  close?: () => void;
}) {
  const inFlight = useSourceInFlight();
  const polling = usePolling();
  const [check, setCheck] = useState(0);
  // Nothing is removed from example data; the menu says so when it is asked to.
  const [readOnly, setReadOnly] = useState(false);
  const [confirm, confirmation] = useConfirm();
  const copy = useCopy();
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
  const failing = !!source.error || source.status === 'error';
  const keyTrouble = !!source.error && typeof source.error !== 'string' && ownKey(source.error);
  const unwell = source.enabled && (failing || source.stale);
  const state = stateOf(source);
  // It answers, and says that no node of it works: the outage is the news, not the connection.
  const down = state === 'down';
  const name = [source.name, source.username].filter(Boolean).join(' · ');
  // The one button the text above asks for: a paused connection is resumed, a failure mended
  // or tested, and where nothing reads by itself it is read now. None otherwise.
  const mend = !source.enabled
    ? 'resume'
    : failing
      ? mendsItself(source)
        ? null
        : failure?.step?.link === 'edit'
          ? 'edit'
          : 'test'
      : polling === false
        ? (source.stale || !source.last_success) && 'refresh'
        : source.stale && 'test';
  const style = (button: typeof mend) => (mend === button ? 'button primary' : 'button');
  const reads = info.checks.map((item) => ({
    item,
    state: !source.last_success
      ? ('pending' as const)
      : source.capabilities.includes(item.capability)
        ? ('ok' as const)
        : ('missing' as const),
    notice: source.warnings?.find(
      (warning) => typeof warning !== 'string' && warning.code === item.warning,
    ),
  }));
  const missing = reads.filter((read) => read.state === 'missing').length;
  const routeLine = !source.node
    ? t('connection.route.direct')
    : t(route && route.mode !== 'jump' ? 'connection.route.read' : 'connection.route.jump', {
        name: route?.name ?? source.node,
      });
  // Says how often only where ComputeDeck does read by itself.
  const reading = !source.enabled
    ? stateName('paused')
    : polling === false
      ? t('connections.autoOff')
      : t('connections.every', { count: source.interval_minutes });
  const menu = [
    // A paused connection has its Resume button in the open.
    ...(pause && source.enabled
      ? [
          {
            id: 'pause',
            label: t('sources.pause'),
            disabled: !!inFlight[source.id],
            action: () => void pause(),
          },
        ]
      : []),
    ...snooze,
    ...(addLogin ? [{ id: 'add-login', label: t('source.add'), action: addLogin }] : []),
    ...(remove
      ? [
          {
            id: 'remove',
            label: t('common.remove'),
            action: () => {
              if (demo) return setReadOnly(true);
              let deleteKey = false;
              void confirm(
                t('source.deleteConfirm', { name: source.name }),
                t('layer.removeSource'),
                undefined,
                removalMore(source, sources, nodes, (ticked) => (deleteKey = ticked)),
              ).then((confirmed) => {
                if (confirmed) void remove(deleteKey);
              });
            },
          },
        ]
      : []),
  ];
  return (
    <>
      <header className="drawer-header">
        <div>
          <h2 id="modal-title" tabIndex={-1}>
            {name}
          </h2>
        </div>
        {close && (
          <button className="icon-button" aria-label={t('common.close')} onClick={close}>
            <X size={16} />
          </button>
        )}
      </header>
      <div className="drawer-body pane connection-panel">
        {confirmation}
        {offline}
        <ClockText>
          {() => {
            const overdue = source.enabled && collectionOverdue(source.next_due_at, active);
            const answer = !source.enabled
              ? stateName(state)
              : failing || source.stale
                ? // Others may still read the cluster: a silent login is named itself.
                  causeText(source, source.error ? source.name : name, nodes)
                : down
                  ? t('clusters.row.down', { name: source.name })
                  : active
                    ? t('status.syncing')
                    : source.last_success
                      ? t('status.ready')
                      : t('status.configured');
            const whose = source.ssh_alias ? `${name} (${source.ssh_alias})` : name;
            // A cause without words of its own says what the service said.
            const generic = answer === t('msg.attention_source_failed', { name: source.name });
            // While it runs this also says why the buttons are off.
            const trying = active || (polling !== false && (overdue || !ahead(source.next_due_at)));
            // What happens next, unless the reader acts: it never promises a try that will not come.
            const next =
              !source.enabled || !(unwell || overdue)
                ? ''
                : trying
                  ? t('connection.retry.now')
                  : polling === false
                    ? t('connection.retry.off')
                    : t('connection.retry.at', { time: relativeTime(source.next_due_at!) });
            return (
              <>
                <div className="pane-head connection-answer">
                  <p className="meta">
                    {[
                      localized(info.label),
                      down && t('status.ready'),
                      // Where a key is kept is for the form; an address says which login it is.
                      source.username ? source.ssh_alias : source.kind !== 'cloud' && reference,
                      source.last_success
                        ? t('connections.updated', { age: relativeTime(source.last_success) })
                        : t('time.never'),
                      source.account?.balance != null
                        ? `${t('sources.col.balance')} ${money(source.account.balance, source.account.currency)}`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p
                    className={unwell || down ? `figure pane-answer ${stateTone(state)}` : 'figure'}
                  >
                    {answer}
                  </p>
                  {down && (
                    <>
                      <p>{t('connection.down')}</p>
                      <AskSomeone copy={copy ?? undefined} name={whose} down />
                    </>
                  )}
                  {hidden && <p className="meta">{hidden}</p>}
                </div>
                {(failing || unwell || overdue) && (
                  <div className="connection-next">
                    {generic && failure?.line && <p>{failure.line}</p>}
                    {failure?.detail && <p className="meta raw-error">{failure.detail}</p>}
                    {/* The error is SSH's or the scheduler's own words; this is what to do. */}
                    {failure?.step ? (
                      <NextStepLine step={failure.step} edit={configure} />
                    ) : failing ? (
                      !mendsItself(source) && <p>{t('sources.errorNext')}</p>
                    ) : (
                      source.stale && <p>{t('connection.staleWhy')}</p>
                    )}
                    {next && <p className="meta">{next}</p>}
                    {failing && !mendsItself(source) && !keyTrouble && (
                      <AskSomeone
                        copy={copy ?? undefined}
                        name={whose}
                        error={failure?.detail || failure?.line}
                        read={source.last_success}
                        command={source.ssh_alias ? login({ source, node: route }) : undefined}
                        refused={
                          typeof source.error !== 'string' &&
                          !!source.error &&
                          causeKey(source.error) === 'source.cause.key'
                        }
                      />
                    )}
                  </div>
                )}
              </>
            );
          }}
        </ClockText>
        {readOnly && (
          <p className="meta" role="status">
            {t('toast.demoReadOnly')}
          </p>
        )}
        {/* The result belongs to the Test connection button. */}
        {check > 0 && (
          <ConnectionChecks key={check} sourceId={source.id} told={!!failure?.step?.command} />
        )}
        {source.warnings
          ?.filter(
            (warning) =>
              !info.checks.some(
                (item) => typeof warning !== 'string' && item.warning === warning.code,
              ),
          )
          .map((warning, index) => (
            <p key={index} className="amber-text">
              {formatMessage(warning)}
            </p>
          ))}
        {observedJobs.length > 0 && (
          <section className="observed-jobs">
            <h3>{t('connection.inspector')}</h3>
            <p className="meta">{t('connection.waitFresh')}</p>
            <p>
              {observedJobs.slice(0, 3).map((job) => (
                <a key={job.id} className="link" href={'#/jobs?job=' + encodeURIComponent(job.id)}>
                  {job.name}
                </a>
              ))}
              {observedJobs.length > 3 && (
                <span>{t('connection.otherJobs', { count: observedJobs.length - 3 })}</span>
              )}
            </p>
          </section>
        )}
        <div className="folds">
          {reads.length > 0 && (
            <details>
              <summary>
                {t('connections.reads')}
                {missing > 0 && (
                  <span className="amber-text">
                    {' · '}
                    {t('connections.missing', { count: missing })}
                  </span>
                )}
              </summary>
              <ul>
                {reads.map(({ item, state, notice }) => (
                  <li key={item.capability}>
                    {/* Some labels end with the command, for the terminal; here it has a place of its own. */}
                    <span>{localized(item.label).replace(/\s*[(（][^)）]*[)）]$/, '')}</span>{' '}
                    <code>{item.command}</code>
                    {/* The list is what it reads; only a read that is missing says so. */}
                    {state !== 'ok' && (
                      <small className={state === 'missing' ? 'amber-text' : 'meta'}>
                        {t(`sources.capability.${state}`)}
                      </small>
                    )}
                    {notice && <small className="meta">{formatMessage(notice)}</small>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <details>
            <summary>{routeLine}</summary>
            <p>{path}</p>
            <p className="meta">{t('connection.checkedOn', { name: executor })}</p>
            {route?.status === 'error' && (
              <p className="red-text">{t('connection.nodeFailed', { name: route.name })}</p>
            )}
          </details>
          <details>
            <summary>{reading}</summary>
            <dl className="kv">
              <div>
                <dt>{t('connections.read')}</dt>
                <dd>{source.last_success ? dateTime(source.last_success) : t('time.never')}</dd>
              </div>
              {/* No next time is shown for a try that will not come. */}
              {source.enabled && polling !== false && source.next_due_at && (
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
                  <dd>{dateTime(source.next_due_at)}</dd>
                </div>
              )}
            </dl>
          </details>
        </div>
      </div>
      {!viewOnly && (
        <div className="drawer-actions">
          {!source.enabled && pause && (
            <button
              className={style('resume')}
              disabled={!!inFlight[source.id]}
              onClick={() => void pause()}
            >
              {t('sources.resume')}
            </button>
          )}
          <button
            className={style('test')}
            disabled={demo}
            aria-disabled={busy || undefined}
            onClick={() => !busy && setCheck(check + 1)}
          >
            {t('sources.testConnection')}
          </button>
          {collect && source.enabled && (
            <button
              className={style('refresh')}
              disabled={demo}
              aria-disabled={busy || undefined}
              onClick={() => !busy && void collect()}
            >
              {t('topbar.refresh')}
            </button>
          )}
          {configure && (
            <button className={style('edit')} disabled={demo} onClick={configure}>
              {t('common.edit')}
            </button>
          )}
          {demo && <span className="meta">{t('instance.offInDemo')}</span>}
          {menu.length > 0 && (
            <LazyMenuButton className="icon-button" aria-label={t('drawer.more')} items={menu}>
              <Ellipsis size={16} />
            </LazyMenuButton>
          )}
        </div>
      )}
    </>
  );
}
