import { setRouteParams, useRouteParam } from '../useRouteParam';
import { ContextPanel, FocusView } from '../layers/Surface';
import { openLayer, closeLayer } from '../layers/routes';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Search, X } from 'lucide-react';
import { api } from '../api';
import type { Marketplaces, Tool } from '../types';
import { ApiError, errorText, formatMessage, localized, t } from '../i18n';
import type { MessageKey } from '../i18n';
import { pagesOf, useWebPlugins } from '../plugins';
import { routeHash } from '../routes';
import { readSettings } from '../settingValues';
import type { Values } from '../settingValues';
import { SettingInput } from '../SettingInput';
import { useSecrets } from '../secrets';
import { useFieldErrors, useKeepEdits } from '../formParts';
import { TIER_LABELS, TIER_TONES } from '../tiers';
import { Chips, Empty, Panel, Switch } from '../ui';
import { Item, List } from '../ui/board';
import { AddMarketplace, MarketplaceTab } from './Marketplace';
import type { Ctx } from './shared';
import { ToolsPending } from './ToolsPending';
import './editor.css';
import './settings.css';
import './toolbox.css';

/** Settings a tool needs before it can be switched on. */
function missing(tool: Tool) {
  return tool.settings.filter(
    (field) => field.required && [null, undefined, ''].includes(tool.values[field.key] as never),
  );
}

function summary(tool: Tool): string {
  const text = tool.health?.summary;
  return text && typeof text === 'object' ? localized(text as Record<string, string>) : '';
}

export function OriginTag({ tool }: { tool: Tool }) {
  const { origin } = tool;
  if (origin?.kind === 'unknown') return null;
  if (origin?.kind === 'marketplace')
    return (
      <span className={`tag tier ${TIER_TONES[origin.tier ?? ''] ?? 'gray'}`}>
        {TIER_LABELS[origin.tier ?? ''] ? t(TIER_LABELS[origin.tier ?? '']) : origin.tier}
      </span>
    );
  return (
    <span className="tag tier">
      {origin?.kind === 'builtin' ? t('toolbox.builtIn') : t('toolbox.direct')}
    </span>
  );
}

/** A server message about a setting names the setting by its label, not its key. */
function settingError(tool: Tool, reason: unknown) {
  if (reason instanceof ApiError && reason.detail && typeof reason.detail !== 'string') {
    const detail = reason.detail;
    const field = tool.settings.find((item) => item.key === detail.setting);
    if (field) return formatMessage({ ...detail, setting: localized(field.label) });
  }
  return errorText(reason, 'error.save');
}

/** One sentence about an add-on: ours are written for the list, others open theirs. */
const SENTENCES: Record<string, MessageKey> = {
  notify: 'toolbox.about.notify',
  chat: 'toolbox.about.chat',
};
function sentence(tool: Tool) {
  if (SENTENCES[tool.id]) return t(SENTENCES[tool.id]);
  return localized(tool.description).split(/(?<=[.。!！?？])(?=\s|\P{ASCII})/u)[0];
}

/** What keeps an add-on from working, or where one we did not ship came from. */
function status(tool: Tool) {
  if (tool.rejected) return <span className="red-text">{t('toolbox.cannotLoad')}</span>;
  if (Object.keys(tool.errors ?? {}).length)
    return <span className="red-text">{t('toolbox.stopped')}</span>;
  if (!tool.enabled && missing(tool).length) return t('toolbox.needsSetup');
  if (tool.origin?.kind === 'builtin' || tool.origin?.kind === 'unknown') return undefined;
  return <OriginTag tool={tool} />;
}

function ToolDrawer({
  tool,
  page,
  ctx,
  onClose,
  onToggle,
}: {
  tool: Tool;
  page?: string;
  ctx: Ctx;
  onClose: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const [editId] = useRouteParam('edit');
  const closeEdit = () => closeLayer(['edit', 'step']);
  const { errors, rest, refuse, clear, form } = useFieldErrors();
  const fields = useRef<HTMLFormElement>(null);
  const kept = useKeepEdits(fields, closeEdit);
  const [saving, setSaving] = useState(false);
  const keepSecrets = useSecrets();
  const failures = Object.values(tool.errors);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    setSaving(true);
    clear();
    try {
      const data = new FormData(target);
      const refused = (reason: unknown, field: string) => refuse(reason, target, field);
      if (!(await keepSecrets(data, tool.id, refused))) return;
      const values: Values = readSettings(tool.settings, data);
      await ctx.updateTool(tool.id, { settings: values });
      closeEdit();
      ctx.notify(t('toolbox.saved', { name: localized(tool.name) }));
    } catch (reason) {
      refuse(reason, target);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <ContextPanel
        labelledBy="tool-title"
        close={onClose}
        className="tool-drawer"
        returnFocusId={`tool-details-${tool.id}`}
      >
        <header className="drawer-header">
          <div className="tool-drawer-title">
            <div>
              <h2 id="tool-title">{localized(tool.name)}</h2>
              <span className="meta">
                <OriginTag tool={tool} />{' '}
                {[tool.version && `v${tool.version}`, tool.package, tool.author]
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
          <div className="tool-drawer-actions">
            {tool.rejected ? (
              <span className="red-text">{formatMessage(tool.rejected)}</span>
            ) : (
              !ctx.readOnly && (
                <button
                  className={`button ${tool.enabled ? '' : 'primary'}`}
                  onClick={() => onToggle(!tool.enabled)}
                >
                  {tool.enabled ? t('toolbox.turnOff') : t('toolbox.turnOn')}
                </button>
              )
            )}
            {tool.enabled && page && (
              <a className="button" href={routeHash(page)}>
                {t('toolbox.open', { name: localized(tool.name) })}
              </a>
            )}
            {tool.homepage && /^https:\/\//.test(tool.homepage) && (
              <a className="link" href={tool.homepage} target="_blank" rel="noreferrer">
                {t('toolbox.homepage')}
              </a>
            )}
          </div>
          {tool.enabled && summary(tool) && <p className="muted">{summary(tool)}</p>}
          {Object.keys(tool.description).length > 0 && <p>{localized(tool.description)}</p>}
          {tool.permissions.length > 0 && (
            <section className="tool-permissions">
              <h3 className="meta">{t('toolbox.permissions')}</h3>
              <ul>
                {tool.permissions.map((item) => (
                  <li key={localized(item)}>{localized(item)}</li>
                ))}
              </ul>
            </section>
          )}
          {failures.map((failure) => (
            <p key={failure.at} className="red-text">
              {t('toolbox.loopError', { error: failure.error })}
            </p>
          ))}
          {tool.notes?.map((note) => (
            <p key={note.code} className="amber-text">
              {formatMessage(note)}
            </p>
          ))}
          {tool.settings.length > 0 && (
            <button
              id={`tool-settings-${tool.id}`}
              className="button"
              onClick={() => openLayer({ edit: tool.id, step: '1' })}
            >
              {t('toolbox.settings')}
            </button>
          )}
        </div>
      </ContextPanel>
      {editId === tool.id && (
        <FocusView
          labelledBy="tool-edit-title"
          close={closeEdit}
          initial="[data-safe]"
          returnFocusId={`tool-settings-${tool.id}`}
        >
          <header className="modal-header">
            <h2 id="tool-edit-title">
              {t('toolbox.settings')} · {localized(tool.name)}
            </h2>
          </header>
          {kept}
          <form ref={fields} {...form} onSubmit={(event) => void save(event)}>
            <div className="form-grid one">
              {tool.settings.map((field) => (
                <SettingInput
                  key={field.key}
                  field={field}
                  value={tool.values[field.key]}
                  error={errors[field.key]}
                />
              ))}
            </div>
            {rest && (
              <p className="form-error" role="alert">
                {rest}
              </p>
            )}
            <footer className="modal-footer">
              {(ctx.demo || ctx.readOnly) && (
                <span className="meta grow">
                  {t(ctx.demo ? 'settings.exampleOff' : 'viewer.noChanges')}
                </span>
              )}
              <button type="button" className="button" data-safe onClick={closeEdit}>
                {t('common.cancel')}
              </button>
              <button
                className="button primary"
                type="submit"
                disabled={saving || ctx.demo || ctx.readOnly}
              >
                {t('common.save')}
              </button>
            </footer>
          </form>
        </FocusView>
      )}
    </>
  );
}

function ConfirmEnable({
  tool,
  onCancel,
  onConfirm,
  onSetup,
}: {
  tool: Tool;
  onCancel: () => void;
  onConfirm: () => void;
  onSetup: () => void;
}) {
  useEffect(() => {
    window.addEventListener('popstate', onCancel);
    window.addEventListener('hashchange', onCancel);
    return () => {
      window.removeEventListener('popstate', onCancel);
      window.removeEventListener('hashchange', onCancel);
    };
  }, [onCancel]);
  const needed = missing(tool);
  return (
    <FocusView
      labelledBy="confirm-title"
      close={onCancel}
      initial="[data-safe]"
      returnFocusId={`tool-details-${tool.id}`}
    >
      <header className="modal-header tool-confirm-header">
        <h2 id="confirm-title">{t('toolbox.confirmTitle', { name: localized(tool.name) })}</h2>
      </header>
      <div className="tool-confirm-body">
        {tool.permissions.length > 0 && (
          <>
            <p>{t('toolbox.confirmIntro')}</p>
            <ul>
              {tool.permissions.map((item) => (
                <li key={localized(item)}>{localized(item)}</li>
              ))}
            </ul>
          </>
        )}
        {needed.length > 0 && (
          <p className="amber-text">
            {t('toolbox.confirmMissing', {
              fields: needed.map((field) => localized(field.label)).join(t('common.listSeparator')),
            })}
          </p>
        )}
      </div>
      <footer className="modal-footer">
        <span className="grow" />
        <button className="button" data-safe onClick={onCancel}>
          {t('common.cancel')}
        </button>
        {needed.length ? (
          <button className="button primary" onClick={onSetup}>
            {t('toolbox.fillSettings')}
          </button>
        ) : (
          <button className="button primary" onClick={onConfirm}>
            {t('toolbox.turnOn')}
          </button>
        )}
      </footer>
    </FocusView>
  );
}

/** One row an add-on: switch it on with consent, open it, change its settings. */
export function ToolboxPage({ ctx }: { ctx: Ctx }) {
  const [requestedTab] = useRouteParam('tab', 'installed');
  const setTab = (tab: string) =>
    setRouteParams({ tab: tab === 'installed' ? null : tab, plugin: null, edit: null, step: null });
  const tab = requestedTab === 'market' ? 'market' : 'installed';
  // A marketplace is a place to look only once one was added.
  const [markets, setMarkets] = useState<Marketplaces | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  useEffect(() => {
    api<Marketplaces>('/marketplace')
      .then(setMarkets)
      .catch((reason) => setMarketError(errorText(reason, 'error.service')));
  }, []);
  const hasMarket = tab === 'market' || !!markets?.marketplaces?.length;
  const [query, setQuery] = useRouteParam('q');
  const [openId] = useRouteParam('plugin');
  const [editId] = useRouteParam('edit');
  const setOpenId = (id: string | null) =>
    id ? openLayer({ plugin: id }) : closeLayer(['plugin', 'edit', 'step']);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const webPlugins = useWebPlugins();
  // A plugin's own page: declared by the server plugin, or registered by its web bundle.
  const pageOf = (tool: Tool) =>
    tool.page ?? pagesOf(webPlugins.filter((plugin) => plugin.requires === tool.id))[0]?.id;
  const opened = ctx.tools.find((tool) => tool.id === (openId || editId)) ?? null;
  const confirming = ctx.tools.find((tool) => tool.id === confirmId) ?? null;

  const visible = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return ctx.tools.filter((tool) =>
      words.every((word) =>
        [localized(tool.name), localized(tool.description), tool.id, tool.package ?? '']
          .join(' ')
          .toLowerCase()
          .includes(word),
      ),
    );
  }, [ctx.tools, query]);

  async function setEnabled(tool: Tool, enabled: boolean) {
    try {
      await ctx.updateTool(tool.id, { enabled });
      ctx.notify(
        enabled
          ? t('toolbox.turnedOn', { name: localized(tool.name) })
          : t('toolbox.turnedOff', { name: localized(tool.name) }),
      );
    } catch (reason) {
      ctx.notify(settingError(tool, reason), 'error');
    }
  }
  function toggle(tool: Tool, enabled: boolean) {
    // The controls look as usual on example data; using one says why nothing happens.
    if (ctx.demo) {
      ctx.notify(t('toast.demoReadOnly'), 'info', {
        label: t('banner.demoOff'),
        run: ctx.toggleDemo,
      });
      return;
    }
    // Switching on is a decision: show what the tool will do first.
    if (enabled && (tool.permissions.length || missing(tool).length)) setConfirmId(tool.id);
    else void setEnabled(tool, enabled);
  }

  const bar = (
    <>
      {hasMarket && (
        <div className="page-tabs">
          <Chips
            label={t('nav.toolbox')}
            value={tab}
            onChange={setTab}
            options={[
              {
                value: 'installed',
                label: t('toolbox.installed'),
                count: ctx.toolsPending ? undefined : ctx.tools.length,
              },
              { value: 'market', label: t('toolbox.market') },
            ]}
          />
        </div>
      )}
      {tab === 'installed' && ctx.tools.length > 3 && (
        <div className="toolbar bare">
          <label className="search">
            <Search size={14} aria-hidden="true" />
            <input
              value={query}
              placeholder={t('toolbox.search')}
              aria-label={t('toolbox.search')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>
      )}
    </>
  );

  if (tab === 'market')
    return (
      <>
        {bar}
        <MarketplaceTab ctx={ctx} data={markets} error={marketError} />
      </>
    );
  const row = (tool: Tool) => {
    const state = status(tool);
    return (
      <Item
        key={tool.id}
        id={`tool-details-${tool.id}`}
        name={localized(tool.name)}
        sub={
          <>
            {state && <>{state} · </>}
            {sentence(tool)}
          </>
        }
        onOpen={() => setOpenId(tool.id)}
        detail={{ 'data-detail-key': 'plugin', 'data-detail-id': tool.id }}
        action={
          tool.rejected ? undefined : ctx.readOnly ? (
            <span className="meta">{t(tool.enabled ? 'common.on' : 'common.off')}</span>
          ) : (
            <Switch
              checked={tool.enabled}
              name={localized(tool.name)}
              label=""
              onChange={(enabled) => toggle(tool, enabled)}
            />
          )
        }
      />
    );
  };
  return (
    <>
      {bar}
      {/* The cards of the other two tabs: a name, and beside it what belongs to it. */}
      <div className="settings">
        {ctx.toolsPending ? (
          <ToolsPending ctx={ctx} />
        ) : !ctx.tools.length ? (
          <Panel>
            <Empty title={t('toolbox.empty')} text={t('toolbox.emptyHint')} />
          </Panel>
        ) : (
          !!visible.length && (
            <Panel title={t('toolbox.installed')} className="addons installed">
              <p className="setting-row meta">{t('toolbox.lead')}</p>
              <List label={t('nav.toolbox')}>{visible.map(row)}</List>
            </Panel>
          )
        )}
        {query && !visible.length && <p className="page-note">{t('market.noMatch')}</p>}
        {markets && !hasMarket && <AddMarketplace ctx={ctx} />}
      </div>
      {openId && !opened && (
        <ContextPanel labelledBy="tool-title" close={() => setOpenId(null)}>
          <h2 id="tool-title">{t('drawer.unavailable')}</h2>
          <button className="button" onClick={() => setOpenId(null)}>
            {t('common.close')}
          </button>
        </ContextPanel>
      )}
      {opened && (
        <ToolDrawer
          key={opened.id}
          tool={opened}
          page={pageOf(opened)}
          ctx={ctx}
          onClose={() => setOpenId(null)}
          onToggle={(enabled) => toggle(opened, enabled)}
        />
      )}
      {confirming && (
        <ConfirmEnable
          tool={confirming}
          onCancel={() => setConfirmId(null)}
          onSetup={() => {
            setConfirmId(null);
            setOpenId(confirming.id);
            openLayer({ edit: confirming.id, step: '1' });
          }}
          onConfirm={() => {
            setConfirmId(null);
            void setEnabled(confirming, true);
          }}
        />
      )}
    </>
  );
}
