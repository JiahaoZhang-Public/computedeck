import { useEffect } from 'react';
import {
  connectionItems,
  machineState,
  shutMachines,
  standing,
  toFixText,
  alarm,
  stateName,
  stateOf,
  type Standing,
  type State,
} from '../standing';
import { ClockText } from '../data/ClockText';
import { relativeTime } from '../domain';
import { instanceGroupKey, type Group } from '../groups';
import { errorText, t } from '../i18n';
import { marksYou } from '../jobFacts';
import { causeText, connectionName, shutText, stillCosts } from '../sourceHelp';
import type { Source } from '../types';
import { Panel } from '../ui';
import { joined } from './JobRows';
import { TurnOn } from './machineParts';
import { useRouteParam } from '../useRouteParam';
import type { Ctx } from './shared';
import { NotConnected } from './SetupGuide';
import { RoutesPanel } from './RoutesPanel';
import '../ui/board.css';
import './sources.css';

/** How a connection signs in; its own name stands in the column before. */
function loginOf(source: Source, sources: Source[]) {
  const { username, options = {} } = source;
  if (username)
    return marksYou(username, source.cluster_id, sources)
      ? t('connections.you', { name: username })
      : username;
  if (source.credential) return t('connections.apiKey');
  // The AWS CLI signs in with its own profile.
  if (source.driver === 'aws-ec2')
    return t('connections.awsProfile', { name: options.profile || 'default' });
  return source.ssh_alias || '—';
}

/** Errors lead, then what has only gone quiet. */
const rank = (source: Source) => (source.error ? 0 : source.stale ? 1 : 2);

type Entry = { source: Source; group: Group; standing: Standing };

/** A connection that needs its reader: whose it is, why, and the one way to deal with it. */
function Problem({ entry: { source }, ctx }: { entry: Entry; ctx: Ctx }) {
  const name = connectionName(source, ctx.groups);
  const login = name.includes(source.username) ? '' : source.username;
  return (
    <li>
      <i className={alarm(stateOf(source))} aria-hidden="true" />
      <ClockText>
        {() => (
          <p>
            <strong>{causeText(source, name, ctx.nodes)}</strong>
            <span className="meta">
              {joined([
                login,
                // A silent one already says how long in its sentence.
                !source.error && source.stale
                  ? ''
                  : source.last_success
                    ? t('connections.lastUpdate', { age: relativeTime(source.last_success) })
                    : t('time.never'),
              ])}
            </span>
          </p>
        )}
      </ClockText>
      <button
        type="button"
        className="button"
        aria-label={t('connections.fixNamed', { name })}
        tabIndex={0}
        data-detail-key="source"
        data-detail-id={source.id}
        onClick={() => ctx.diagnose(source)}
      >
        {t('connections.fix')}
      </button>
    </li>
  );
}

/** What a row says of its last reading: the state where it is not as it should be, and the age. */
function Read({ state, at }: { state: State; at: string | null | undefined }) {
  const tone = alarm(state);
  return (
    <small>
      {/* The column names are for the eye; a row says its own to a screen reader. */}
      <span className="sr-only">{t('connections.read')} </span>
      {/* A narrow row has each on a line of its own, without the dots. */}
      {state !== 'ok' && (
        <span className={`read-state ${tone ? `${tone}-text` : ''}`}>{stateName(state)}</span>
      )}
      {state !== 'ok' && at && <span className="read-dot"> · </span>}
      {at && (
        <span className="nowrap">
          <ClockText>{() => relativeTime(at)}</ClockText>
        </span>
      )}
    </small>
  );
}

/** The one place where sources are added, checked and changed. */
export function SourcesPage({ ctx }: { ctx: Ctx }) {
  const { groups, data } = ctx;
  const [route] = useRouteParam('route');
  const [reading] = useRouteParam('source');
  const [repairing] = useRouteParam('repair');
  const [instance] = useRouteParam('instance');
  // The row whose panel stands beside the list.
  const opened = reading || repairing || instance;
  const rowClass = (id: string, first: boolean) =>
    [first && 'first', id === opened && 'selected'].filter(Boolean).join(' ') || undefined;
  const entries: Entry[] = groups.flatMap((group) =>
    group.sources.map((source) => ({ source, group, standing: standing(ctx.attention, source) })),
  );
  const broken = entries
    .filter((entry) => entry.standing === 'broken')
    .sort((a, b) => rank(a.source) - rank(b.source));
  const hidden = [
    ...entries
      .filter((entry) => entry.standing === 'hidden')
      .flatMap(({ source }) => [connectionItems(ctx.attention, source)]),
    ...ctx.attention
      .filter((item) => item.kind === 'instance_ssh_failed' && item.muted)
      .map((item) => [item]),
  ];
  const showHidden = async () => {
    const items = hidden.flat();
    try {
      for (const item of items) await ctx.muteAttention(item, 'clear');
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.save'), 'error');
    }
  };
  const manual = groups.filter((group) => !group.sources.length);
  const byHand = data.instances.filter((item) => item.manual);
  // A machine that SSH cannot enter is put right like a login, so it is counted with them.
  const machines = shutMachines(ctx.attention, data.instances);
  const toFix = broken.length + machines.length;
  const selected = ctx.group === 'all' ? '' : ctx.group;
  useEffect(() => {
    if (selected)
      document.getElementById(`source-group:${selected}`)?.scrollIntoView({ block: 'start' });
  }, [selected]);
  const routes = (ctx.nodes.length > 0 || !!route) && (
    <RoutesPanel ctx={ctx} onChange={ctx.reload} />
  );
  if (!entries.length && !manual.length)
    return (
      <div className="connections">
        <NotConnected
          ctx={ctx}
          need="any"
          title={t('health.noSourcesConnected')}
          text={t('setup.none.sources')}
        />
        {routes}
      </div>
    );
  const lead = toFix
    ? toFixText(broken.length, machines.length)
    : hidden.length
      ? t('connections.hiddenProblems', { count: hidden.length })
      : entries.some((entry) => entry.standing === 'retrying') ||
          // Not "everything is connected" of a machine that was never tried.
          (entries.length > 0 && byHand.some(machineState))
        ? t('connections.nothingNeeded')
        : !entries.length
          ? t('connections.machinesOnly')
          : entries.every((entry) => entry.standing === 'paused')
            ? t('connections.allPaused')
            : entries.some((entry) => entry.standing === 'new')
              ? t('status.configured')
              : t('connections.allConnected');
  const head = (
    <div className="connections-lead">
      <h2 className="figure">{lead}</h2>
      <TurnOn several ctx={ctx} items={byHand} />
      {!toFix && hidden.length > 0 && (
        <button type="button" className="button" onClick={() => void showHidden()}>
          {t('attention.unmute')}
        </button>
      )}
    </div>
  );
  return (
    <div className="connections">
      {toFix > 0 && (
        <Panel>
          {head}
          <ul className="problems" data-detail-list>
            {broken.map((entry) => (
              <Problem key={entry.source.id} entry={entry} ctx={ctx} />
            ))}
            {machines.map((machine) => (
              <li key={machine.id}>
                <i className="red" aria-hidden="true" />
                <p>
                  <strong>{shutText(machine.name, machine.ssh_error)}</strong>
                  <span className="meta">{joined([stillCosts(machine), machine.platform])}</span>
                </p>
                <button
                  type="button"
                  className="button"
                  aria-label={t('connections.fixNamed', { name: machine.name })}
                  data-detail-key="instance"
                  data-detail-id={machine.id}
                  onClick={() => ctx.openInstance(machine)}
                >
                  {t('connections.fix')}
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {/* Every connection, also those above: a list without them reads as if they were gone. */}
      {(entries.length > 0 || manual.length > 0) && (
        <Panel>
          {!toFix && head}
          <div className="logins-head meta" aria-hidden="true">
            <span>{t('connection.path')}</span>
            <span>{t('connections.login')}</span>
            <span>{t('connections.read')}</span>
          </div>
          <ul className="logins" data-detail-list>
            {entries.map((entry, index) => {
              const { source, group } = entry;
              // A cluster is named once; its further logins stand under the name, and an
              // account of a platform's by its own.
              const first = entries[index - 1]?.group !== group;
              const name = source.username ? group.label : source.name;
              const named = first || name !== group.label;
              return (
                <li
                  key={source.id}
                  className={rowClass(source.id, named)}
                  id={first ? `source-group:${group.key}` : undefined}
                >
                  <button
                    type="button"
                    tabIndex={0}
                    data-detail-key="source"
                    data-detail-id={source.id}
                    onClick={() => ctx.diagnose(source)}
                  >
                    <strong className={named ? undefined : 'sr-only'}>{name}</strong>
                    <span>
                      <span className="sr-only">{t('connections.login')} </span>
                      <span>
                        {joined([
                          loginOf(source, data.sources),
                          entry.standing === 'hidden' && (
                            <span className="meta">{t('connections.hidden')}</span>
                          ),
                        ])}
                      </span>
                    </span>
                    <Read state={stateOf(source)} at={source.last_success} />
                  </button>
                </li>
              );
            })}
            {manual.map((group) =>
              data.instances
                .filter((item) => instanceGroupKey(item, data.sources) === group.key)
                .map((item, index) => (
                  <li
                    key={item.id}
                    className={rowClass(item.id, true)}
                    id={index ? undefined : `source-group:${group.key}`}
                  >
                    <button
                      type="button"
                      tabIndex={0}
                      data-detail-key="instance"
                      data-detail-id={item.id}
                      onClick={() => ctx.openInstance(item)}
                    >
                      <strong>{item.name}</strong>
                      <span>
                        <span className="sr-only">{t('connections.login')} </span>
                        <span>{joined([t('connections.byHand'), group.label])}</span>
                      </span>
                      <Read state={machineState(item) ?? 'ok'} at={item.observed_at} />
                    </button>
                  </li>
                )),
            )}
          </ul>
        </Panel>
      )}
      {routes}
    </div>
  );
}
