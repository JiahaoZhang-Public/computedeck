import { ClockText } from '../data/ClockText';
import { ContextPanel } from '../layers/Surface';
import { openLayer, closeLayer } from '../layers/routes';
import { useRouteParam } from '../useRouteParam';
import { X } from 'lucide-react';
import type { MarketPlugin, Marketplaces } from '../types';
import { localized, t } from '../i18n';
import { relativeTime } from '../domain';
import { TIER_LABELS, TIER_TONES } from '../tiers';
import { Empty, Panel } from '../ui';
import { Item, List } from '../ui/board';
import { Command } from '../ui/Command';
import type { Ctx } from './shared';
import './toolbox.css';

const ADD = 'computedeck plugin marketplace add';
const OFFICIAL = `${ADD} JiahaoZhang-Public/computedeck-plugins`;

/** Where the command is typed: a host name helps only when it is another computer. */
const whereIsIt = (ctx: Ctx) => (ctx.remote ? ctx.serverName : t('where.local'));

function TierTag({ tier }: { tier: string }) {
  return (
    <span className={`tag tier ${TIER_TONES[tier] ?? 'gray'}`}>
      {TIER_LABELS[tier] ? t(TIER_LABELS[tier]) : tier}
    </span>
  );
}

const CopyCommand = ({ text, ctx }: { text: string; ctx: Ctx }) => (
  <Command
    text={text}
    label={t('common.copy')}
    copy={() => void ctx.copy(text, { kind: 'command' })}
  />
);

function state(plugin: MarketPlugin): { text: string; tone: string } {
  if (plugin.blocked) return { text: t('market.blocked'), tone: 'red-text' };
  if (!plugin.compatible)
    return {
      text: t('market.incompatible', { requires: plugin.requires ?? '' }),
      tone: 'amber-text',
    };
  if (plugin.update)
    return {
      text: t('market.update', { have: plugin.installed_version ?? '', version: plugin.version }),
      tone: 'amber-text',
    };
  if (plugin.installed_version)
    return {
      text: t('market.installed', { version: plugin.installed_version }),
      tone: 'green-text',
    };
  return { text: t('market.available'), tone: 'muted' };
}

function PluginDrawer({
  plugin,
  ctx,
  onClose,
}: {
  plugin: MarketPlugin;
  ctx: Ctx;
  onClose: () => void;
}) {
  const status = state(plugin);
  const installable =
    !plugin.blocked && plugin.compatible && (!plugin.installed_version || plugin.update);
  return (
    <ContextPanel labelledBy="plugin-title" close={onClose} className="tool-drawer">
      <header className="drawer-header">
        <div className="tool-drawer-title">
          <div>
            <h2 id="plugin-title">{localized(plugin.display_name ?? {}) || plugin.name}</h2>
            <span className="meta">
              <TierTag tier={plugin.tier} />{' '}
              {[
                `${plugin.name}@${plugin.marketplace}`,
                `v${plugin.version}`,
                plugin.author,
                plugin.license,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        </div>
        <button className="icon-button" aria-label={t('common.close')} onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <div className="drawer-body">
        <p className={status.tone}>{status.text}</p>
        {plugin.description && <p>{localized(plugin.description)}</p>}
        {plugin.permissions.length > 0 && (
          <section className="tool-permissions">
            <h3 className="meta">{t('toolbox.permissions')}</h3>
            <ul>
              {plugin.permissions.map((item) => (
                <li key={localized(item)}>{localized(item)}</li>
              ))}
            </ul>
          </section>
        )}
        {installable && (
          <section className="tool-permissions">
            <h3 className="meta">{t('market.howToInstall')}</h3>
            <p className="muted">{t('market.installNote', { where: whereIsIt(ctx) })}</p>
            <CopyCommand text={plugin.command} ctx={ctx} />
          </section>
        )}
        <p className="meta">
          {t('market.source', { kind: plugin.source_type })}
          {plugin.requires && ` · ComputeDeck ${plugin.requires}`}
        </p>
        {plugin.homepage && /^https:\/\//.test(plugin.homepage) && (
          <a className="link" href={plugin.homepage} target="_blank" rel="noreferrer">
            {t('toolbox.homepage')}
          </a>
        )}
      </div>
    </ContextPanel>
  );
}

/** Where more add-ons come from; the command is for who asks how. */
export function AddMarketplace({ ctx }: { ctx: Ctx }) {
  return (
    <Panel title={t('market.more')} className="addons">
      <p className="setting-row meta">{t('market.about')}</p>
      <details>
        <summary>{t('market.how')}</summary>
        <p className="meta">{t('market.run', { where: whereIsIt(ctx) })}</p>
        <CopyCommand text={OFFICIAL} ctx={ctx} />
      </details>
    </Panel>
  );
}

/** What the added marketplaces offer; installing is done on the service machine. */
export function MarketplaceTab({
  ctx,
  data,
  error,
}: {
  ctx: Ctx;
  data: Marketplaces | null;
  error: string | null;
}) {
  const [query, setQuery] = useRouteParam('market-q');
  const [openId] = useRouteParam('plugin');
  const open = data?.plugins.find((plugin) => `${plugin.name}@${plugin.marketplace}` === openId);
  const setOpen = (plugin: MarketPlugin | null) =>
    plugin ? openLayer({ plugin: `${plugin.name}@${plugin.marketplace}` }) : closeLayer(['plugin']);
  if (error) return <p className="page-note red-text">{error}</p>;
  if (!data) return <p className="page-note">{t('chart.loading')}</p>;
  if (!data.marketplaces.length)
    return (
      <Panel className="addons">
        <Empty
          title={t('market.none')}
          text={
            <>
              {t('market.about')}
              <br />
              {t('market.run', { where: whereIsIt(ctx) })}
            </>
          }
          action={<CopyCommand text={OFFICIAL} ctx={ctx} />}
        />
      </Panel>
    );
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const plugins = data.plugins.filter((plugin) =>
    words.every((word) =>
      [
        plugin.name,
        localized(plugin.display_name ?? {}),
        localized(plugin.description ?? {}),
        ...plugin.tags,
      ]
        .join(' ')
        .toLowerCase()
        .includes(word),
    ),
  );
  return (
    <>
      {data.policy_error && <p className="page-note red-text">{data.policy_error}</p>}
      {data.marketplaces.map(
        (market) =>
          market.error && (
            <p key={market.name} className="page-note red-text">
              {market.error}
            </p>
          ),
      )}
      <Panel className="addons market">
        {data.plugins.length > 3 && (
          <label className="search">
            <input
              value={query}
              placeholder={t('market.search')}
              aria-label={t('market.search')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        <List label={t('toolbox.market')}>
          {plugins.map((plugin) => {
            const status = state(plugin);
            return (
              <Item
                key={`${plugin.name}@${plugin.marketplace}`}
                name={localized(plugin.display_name ?? {}) || plugin.name}
                sub={<TierTag tier={plugin.tier} />}
                what={localized(plugin.description ?? {})}
                end={<span className={`meta ${status.tone}`}>{status.text}</span>}
                endSub={`v${plugin.version}`}
                onOpen={() => setOpen(plugin)}
                detail={{ 'data-detail-key': 'plugin', 'data-detail-id': plugin.name }}
              />
            );
          })}
        </List>
        {!plugins.length && <p className="meta">{t('market.noMatch')}</p>}
        <p className="meta">{t('market.installNote', { where: whereIsIt(ctx) })}</p>
      </Panel>
      <Panel className="addons">
        <ul className="market-sources">
          {data.marketplaces.map((market) => (
            <li key={market.name} className="meta" title={market.source}>
              <strong>{market.name}</strong> <TierTag tier={market.tier} />{' '}
              {t('market.count', { count: market.plugins })} ·{' '}
              <ClockText>{() => relativeTime(market.updated_at)}</ClockText>
            </li>
          ))}
        </ul>
        <details>
          <summary>{t('market.addAnother')}</summary>
          <CopyCommand text={OFFICIAL} ctx={ctx} />
          <CopyCommand text={`${ADD} <owner/repo | URL | folder>`} ctx={ctx} />
        </details>
      </Panel>
      {openId && !open && (
        <ContextPanel labelledBy="plugin-title" close={() => setOpen(null)}>
          <h2 id="plugin-title">{t('drawer.unavailable')}</h2>
          <button className="button" onClick={() => setOpen(null)}>
            {t('common.close')}
          </button>
        </ContextPanel>
      )}
      {open && <PluginDrawer plugin={open} ctx={ctx} onClose={() => setOpen(null)} />}
    </>
  );
}
