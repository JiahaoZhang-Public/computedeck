import { ChevronRight, Cloud, Search, Server, Terminal } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { sortDrivers } from '../drivers';
import { localized, t } from '../i18n';
import { useSshHosts } from '../sshHosts';
import type { Ctx } from './shared';

/** The first run: with hosts in ~/.ssh/config, finding them is the way in. */
export function SetupGuide({ ctx }: { ctx: Ctx }) {
  const hosts = useSshHosts(false);
  const demo = (
    <button className="button" onClick={ctx.toggleDemo}>
      {t('setup.demo')}
    </button>
  );
  if (hosts.length)
    return (
      <section className="panel setup hero">
        <h2>{t('find.home')}</h2>
        <p className="setup-lead">{t('find.homeLead')}</p>
        <button
          className="button primary"
          onClick={() => ctx.configure(undefined, { driver: 'find' })}
        >
          <Search size={16} aria-hidden="true" />
          {t('find.title')}
        </button>
        <div className="toolbar bare">
          <button className="link" onClick={() => ctx.configure()}>
            {t('find.byHand')}
          </button>
          <button className="link" onClick={() => ctx.configure(undefined, { kind: 'cloud' })}>
            {t('setup.cloud')}
          </button>
          <button className="link" onClick={ctx.toggleDemo}>
            {t('setup.demo')}
          </button>
        </div>
      </section>
    );
  const names = (kind: 'cluster' | 'cloud') =>
    sortDrivers(ctx.drivers)
      .filter((driver) => driver.kind === kind && driver.name !== 'ssh')
      .map((driver) => localized(driver.label))
      .join(' · ');
  const ssh = ctx.drivers.some((driver) => driver.name === 'ssh');
  const choices: {
    key: string;
    icon: LucideIcon;
    title: string;
    text: string;
    open: () => void;
  }[] = [
    {
      key: 'cluster',
      icon: Server,
      title: t('setup.cluster'),
      text: names('cluster'),
      open: () => ctx.configure(undefined, { kind: 'cluster' }),
    },
    {
      key: 'cloud',
      icon: Cloud,
      title: t('setup.cloud'),
      text: names('cloud'),
      open: () => ctx.configure(undefined, { kind: 'cloud' }),
    },
    {
      key: 'machine',
      icon: Terminal,
      title: t('setup.machine'),
      text: t('setup.machineHint'),
      // Without the SSH driver a machine can still be entered by hand.
      open: () => (ssh ? ctx.configure(undefined, { driver: 'ssh' }) : ctx.addInstance()),
    },
  ];
  return (
    <section className="panel setup hero">
      <h2>{t('setup.title')}</h2>
      <p className="setup-lead">{t('setup.lead')}</p>
      <div className="type-cards setup-cards">
        {choices.map((choice) => (
          <button key={choice.key} className="type-card" onClick={choice.open}>
            <choice.icon size={20} strokeWidth={1.75} aria-hidden="true" />
            <strong>{choice.title}</strong>
            <span>{choice.text}</span>
            <ChevronRight className="go" size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
      {demo}
    </section>
  );
}
