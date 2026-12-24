import type { ReactNode } from 'react';
import { listText, t } from '../i18n';
import { routeHash } from '../routes';
import { causeText, connectionName } from '../sourceHelp';
import { useSshHosts } from '../sshHosts';
import type { Ctx } from './shared';
import './setup.css';

/** What a page needs before it can show anything: a cluster, a machine, or either. */
type Need = 'cluster' | 'machine' | 'any';

/**
 * One way in, and quieter ones beside it. With hosts in ~/.ssh/config, finding the clusters among
 * them is that way; without, adding one by hand. A reader without write access gets none.
 */
function Start({
  ctx,
  hosts,
  need,
  title,
  className = '',
  children,
}: {
  ctx: Ctx;
  hosts: boolean;
  need: Need;
  title: string;
  className?: string;
  children?: ReactNode;
}) {
  // Without the SSH driver a machine can still be entered by hand.
  const addMachine = () =>
    ctx.drivers.some((driver) => driver.name === 'ssh')
      ? ctx.configure(undefined, { driver: 'ssh' })
      : ctx.addInstance();
  const machine: [string, () => void] = [t('setup.machine'), addMachine];
  const cloud: [string, () => void] = [
    t('setup.cloud'),
    () => ctx.configure(undefined, { kind: 'cloud', title: 'setup.cloud' }),
  ];
  const cluster: [string, () => void] = hosts
    ? [t('find.title'), () => ctx.configure(undefined, { driver: 'find' })]
    : [
        t('setup.addCluster'),
        () => ctx.configure(undefined, { kind: 'cluster', title: 'setup.addCluster' }),
      ];
  const byHand: [string, () => void] = hosts ? [t('source.add'), () => ctx.configure()] : machine;
  const ways = { cluster: [cluster], machine: [machine, cloud], any: [cluster, byHand, cloud] };
  const [first, ...others] = ways[need];
  others.push([
    t('help.words'),
    () => {
      window.location.hash = routeHash('help');
    },
  ]);
  return (
    <section className={`empty first-start ${className}`}>
      <h2 className="figure">{title}</h2>
      {children}
      {!ctx.readOnly && (
        <>
          <div className="toolbar">
            <button className="button primary" onClick={first[1]}>
              {first[0]}
            </button>
            {!ctx.demo && (
              <button className="button" onClick={ctx.toggleDemo}>
                {t('setup.demo')}
              </button>
            )}
          </div>
          <div className="toolbar">
            {others.map(([label, run]) => (
              <button key={label} className="link" onClick={run}>
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** The first start: what ComputeDeck will and will not do, then the ways in. */
export function SetupGuide({ ctx }: { ctx: Ctx }) {
  const hosts = useSshHosts(false).length > 0;
  if (ctx.readOnly)
    return <Start ctx={ctx} hosts={hosts} need="any" title={t('health.noSourcesConnected')} />;
  return (
    <Start ctx={ctx} hosts={hosts} need="any" title={t('find.home')} className="setup-guide">
      <ul>
        <li>{t('setup.reads')}</li>
        <li>{t(ctx.remote ? 'setup.staysThere' : 'setup.stays')}</li>
        <li>{t('setup.free')}</li>
        <li>{t(hosts ? 'setup.logins' : 'setup.noHosts')}</li>
      </ul>
    </Start>
  );
}

/** Any other page with nothing to read from: what it will show, and the same ways in. */
export function NotConnected({
  ctx,
  title,
  text,
  need = 'cluster',
}: {
  ctx: Ctx;
  title: string;
  text: string;
  need?: Need;
}) {
  const hosts = useSshHosts(false).length > 0;
  return (
    <Start ctx={ctx} hosts={hosts} need={need} title={title}>
      <p>{text}</p>
    </Start>
  );
}

/** Clusters are connected, but none is being read. */
export function ClustersPaused() {
  return (
    <section className="empty first-start">
      <h2 className="figure">{t('setup.paused')}</h2>
      <p>{t('setup.paused.text')}</p>
      <a className="button primary" href={routeHash('sources')}>
        {t('nav.sources')}
      </a>
    </section>
  );
}

/** Connected, but nothing was read yet: what stands in the way, or what is being read. */
export function Unread({ ctx }: { ctx: Ctx }) {
  const enabled = ctx.data.sources.filter((source) => source.enabled);
  if (!enabled.length)
    return (
      <section className="empty first-start">
        <h2 className="figure">{t('overview.paused')}</h2>
        <a className="button primary" href={routeHash('sources')}>
          {t('nav.sources')}
        </a>
      </section>
    );
  // A hidden alert is still why this page is empty.
  const hidden = ctx.attention.filter((item) => item.muted).map((item) => item.subject.id);
  const failed = enabled.filter((source) => source.status === 'error');
  const reading = enabled.filter((source) => source.status !== 'error');
  const names = [...new Set(reading.map((source) => connectionName(source, ctx.groups)))];
  return (
    <section className="empty first-start unread">
      <h2 className="figure">{t(reading.length ? 'overview.waiting' : 'setup.unread')}</h2>
      <p>
        {reading.length ? (
          <>
            <a className="link" href={routeHash('sources')}>
              {listText(
                names.length > 3
                  ? [...names.slice(0, 2), t('partial.others', { count: names.length - 2 })]
                  : names,
              )}
            </a>{' '}
            {t('overview.waitingHint')}
          </>
        ) : (
          t('setup.unread.text')
        )}
      </p>
      {failed.length > 0 && (
        <ul className="panel">
          {failed.map((source) => {
            const name = connectionName(source, ctx.groups);
            return (
              <li key={source.id}>
                <span>
                  {causeText(source, name, ctx.nodes)}
                  {hidden.includes(source.id) && (
                    <small className="muted"> · {t('connections.hidden')}</small>
                  )}
                </span>
                <button
                  type="button"
                  className="button"
                  aria-label={t(ctx.readOnly ? 'clusters.detailsOf' : 'clusters.fixName', { name })}
                  onClick={() => ctx.diagnose(source)}
                >
                  {t(ctx.readOnly ? 'clusters.details' : 'clusters.fix')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!ctx.readOnly && !ctx.demo && (
        <div className="toolbar">
          <button type="button" className="link" onClick={() => ctx.configure()}>
            {t('source.add')}
          </button>
          <button type="button" className="link" onClick={ctx.toggleDemo}>
            {t('setup.demo')}
          </button>
        </div>
      )}
    </section>
  );
}
