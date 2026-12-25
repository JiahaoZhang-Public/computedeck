import { locale, t } from '../i18n';
import { Panel } from '../ui';
import { Named } from '../ui/board';
import type { Ctx } from './shared';
import './settings.css';

const REPOSITORY = 'https://github.com/JiahaoZhang-Public/computedeck';

/** The words a cluster's own guide takes for granted, in the order a job meets them. */
export const TERMS = [
  'cluster',
  'login',
  'host',
  'key',
  'scheduler',
  'node',
  'partition',
  'queue',
  'account',
  'array',
  'outOfService',
  'onDemand',
  'hours',
  'idle',
  'jump',
  'route',
] as const;

/** What the words mean, where to read more and where to say that something is wrong. */
export function HelpPage({ ctx }: { ctx: Pick<Ctx, 'remote'> }) {
  const guide = locale() === 'en' ? 'README.md' : 'README.zh-CN.md';
  const links = [
    [t('help.guide'), `${REPOSITORY}/blob/main/${guide}`],
    [t('help.report'), `${REPOSITORY}/issues/new`],
    [t('help.licence'), `${REPOSITORY}/blob/main/LICENSE`],
  ];
  return (
    <div className="settings">
      <Panel title={t('help.does')}>
        <ul className="list">
          <li>{t('setup.reads')}</li>
          <li>{t('setup.free')}</li>
          <li>{t('setup.logins')}</li>
          <li>{t(ctx.remote ? 'setup.staysThere' : 'setup.stays')}</li>
        </ul>
      </Panel>
      <Panel title={t('help.words')}>
        {TERMS.map((term) => (
          <div key={term} className="setting-row">
            <span>{t(`help.word.${term}`)}</span>
            <small>
              <Named>{t(`help.word.${term}.means`)}</Named>
            </small>
          </div>
        ))}
      </Panel>
      <Panel title={t('help.more')}>
        <p className="toolbar help-links">
          {links.map(([label, href]) => (
            <a key={href} className="link" href={href} target="_blank" rel="noreferrer">
              {label}
            </a>
          ))}
        </p>
      </Panel>
    </div>
  );
}
