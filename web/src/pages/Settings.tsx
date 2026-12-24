import { useEffect, useRef, useState } from 'react';
import { version } from '../../package.json';
import { api, requireToken } from '../api';
import { useCopy } from '../copy';
import { errorText, isLocale, locales, t } from '../i18n';
import { readClock, saveClock, type Clock } from '../format';
import { useMedia } from '../layers/stack';
import { useConfirm } from '../layers/useConfirm';
import { routeHash } from '../routes';
import { Panel, Switch } from '../ui';
import { Command } from '../ui/Command';
import {
  readTheme,
  readDensity,
  saveKeyShortcuts,
  saveTheme,
  saveDensity,
  THEME_EVENT,
} from '../theme/preferences';
import { useKeyShortcuts } from '../shortcuts';
import type { Theme, Density } from '../theme/preferences';
import type { Ctx } from './shared';
import './settings.css';

export function SettingsPage({ ctx }: { ctx: Ctx }) {
  const { data, demo } = ctx;
  const panels =
    demo && !__TEST_PLUGIN_SLOTS__ ? [] : ctx.webPlugins.filter((plugin) => plugin.settings);
  return (
    // A card a topic: a row is a label with its control.
    <div className="settings">
      {/* What a newcomer changes first leads; the service's own facts come last. */}
      <AppearanceSettings ctx={ctx} />
      <DataSettings ctx={ctx} />
      <IdleSettings
        key={`${data.low_use_settings?.threshold}:${data.low_use_settings?.window_minutes}`}
        ctx={ctx}
      />
      {panels.map((plugin) => {
        const Settings = plugin.settings!;
        return (
          <div className="plugin-slot" data-plugin={plugin.id} key={plugin.id}>
            <Settings {...ctx.plugin} />
          </div>
        );
      })}
      <About ctx={ctx} />
    </div>
  );
}

function IdleSettings({ ctx }: { ctx: Ctx }) {
  const saved = {
    threshold: ctx.data.low_use_settings?.threshold ?? 10,
    window: ctx.data.low_use_settings?.window_minutes ?? 60,
  };
  const [threshold, setThreshold] = useState(saved.threshold);
  const [minutes, setMinutes] = useState(saved.window);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const fixed = ctx.demo || ctx.readOnly;
  // A number is saved when its field is left, so there is no button to forget.
  async function save(input: HTMLInputElement) {
    if (fixed || saving || !input.reportValidity()) return;
    if (threshold === saved.threshold && minutes === saved.window) return;
    setSaving(true);
    setMessage('');
    try {
      await api(
        '/settings',
        { low_use_threshold: threshold, low_use_window_minutes: minutes },
        'PUT',
      );
      ctx.notify(t('lowUse.saved'));
      await ctx.reload();
    } catch (error) {
      setMessage(errorText(error, 'lowUse.saveError'));
    } finally {
      setSaving(false);
    }
  }
  const row = (
    id: string,
    label: string,
    unit: string,
    value: number,
    set: (value: number) => void,
    min: number,
    max: number,
  ) => (
    <div className="setting-row">
      <label htmlFor={id}>{label}</label>
      <span className="setting-number">
        <input
          id={id}
          type="number"
          min={min}
          max={max}
          step={1}
          required
          disabled={fixed}
          readOnly={saving}
          value={value}
          onChange={(event) => set(Number(event.target.value))}
          onBlur={(event) => void save(event.target)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void save(event.currentTarget);
          }}
        />
        <span>{unit}</span>
      </span>
    </div>
  );
  return (
    <Panel title={t('settings.idle')}>
      {row('low-use-threshold', t('lowUse.threshold'), '%', threshold, setThreshold, 1, 50)}
      {row(
        'low-use-window',
        t('lowUse.window'),
        t('lowUse.minutesUnit'),
        minutes,
        setMinutes,
        30,
        360,
      )}
      {fixed && <p className="meta">{t(ctx.demo ? 'settings.exampleOff' : 'viewer.noChanges')}</p>}
      {message && (
        <p className="red-text" role="alert">
          {message}
        </p>
      )}
    </Panel>
  );
}

function AppearanceSettings({ ctx }: { ctx: Ctx }) {
  const [theme, setTheme] = useState(readTheme);
  // The search's actions change the same preference.
  useEffect(() => {
    const sync = () => setTheme(readTheme());
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);
  const [density, setDensity] = useState(readDensity);
  const [clock, setClock] = useState(readClock);
  const shortcuts = useKeyShortcuts();
  // A screen held in the hand has no keys to switch off.
  const touch = useMedia('(pointer: coarse)');
  return (
    <Panel title={t('settings.appearance')}>
      <div className="setting-row">
        <label htmlFor="appearance-theme">{t('settings.theme')}</label>
        <select
          id="appearance-theme"
          value={theme}
          onChange={(event) => {
            const value = event.target.value as Theme;
            saveTheme(value);
            setTheme(value);
          }}
        >
          {(['system', 'light', 'dark'] as const).map((value) => (
            <option key={value} value={value}>
              {t(`settings.theme.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="setting-row">
        <label htmlFor="settings-language">{t('settings.language')}</label>
        <select
          id="settings-language"
          aria-label={t('settings.language')}
          value={ctx.pendingLocale ?? ctx.locale}
          aria-busy={!!ctx.pendingLocale}
          onChange={(event) => {
            if (isLocale(event.target.value)) ctx.changeLocale(event.target.value);
          }}
        >
          {locales.map((item) => (
            <option key={item.value} value={item.value} lang={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </div>
      <div className="setting-row">
        <label htmlFor="appearance-density">{t('settings.density')}</label>
        <select
          id="appearance-density"
          value={density}
          onChange={(event) => {
            const value = event.target.value as Density;
            saveDensity(value);
            setDensity(value);
          }}
        >
          {(['comfortable', 'compact'] as const).map((value) => (
            <option key={value} value={value}>
              {t(`settings.density.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="setting-row">
        <label htmlFor="appearance-clock">{t('settings.clock')}</label>
        <select
          id="appearance-clock"
          value={clock}
          onChange={(event) => {
            const value = event.target.value as Clock;
            saveClock(value);
            setClock(value);
          }}
        >
          {(['24', '12'] as const).map((value) => (
            <option key={value} value={value}>
              {t(`settings.clock.${value}`)}
            </option>
          ))}
        </select>
      </div>
      {!touch && (
        <div className="setting-row">
          <label htmlFor="appearance-shortcuts">{t('shortcuts.single')}</label>
          <Switch
            id="appearance-shortcuts"
            label=""
            name={t('shortcuts.single')}
            describedBy="appearance-shortcuts-hint"
            checked={shortcuts}
            onChange={saveKeyShortcuts}
          />
          <small id="appearance-shortcuts-hint">{t('shortcuts.singleHint')}</small>
        </div>
      )}
    </Panel>
  );
}

/** The page reloads when example data is switched; the switch keeps the focus. */
let switched = false;

function DataSettings({ ctx }: { ctx: Ctx }) {
  useEffect(() => {
    if (switched) document.getElementById('settings-demo')?.focus();
    switched = false;
  }, []);
  return (
    <Panel title={t('settings.data')}>
      {/* First: switching it must not move the switch from under the pointer. */}
      {!ctx.readOnly && (
        <div className="setting-row">
          <label htmlFor="settings-demo">{t('nav.demo')}</label>
          <Switch
            id="settings-demo"
            label=""
            name={t('nav.demo')}
            checked={ctx.demo}
            onChange={() => {
              switched = true;
              ctx.toggleDemo();
            }}
          />
        </div>
      )}
      <WhoSees ctx={ctx} />
      <div className="setting-row">
        <span>{t('settings.sshAliases')}</span>
        <button className="button" disabled={ctx.readOnly} onClick={() => void ctx.showSSH()}>
          {ctx.remote ? t('settings.ssh.previewDownload') : t('settings.ssh.preview')}
        </button>
      </div>
      <div className="setting-row">
        <span>{t('settings.backup')}</span>
        <button
          className="button"
          disabled={ctx.busy || ctx.demo || ctx.readOnly}
          aria-describedby={ctx.demo || ctx.readOnly ? 'backup-off' : undefined}
          onClick={() => void ctx.backup()}
        >
          {t('settings.backup.now')}
        </button>
        {(ctx.demo || ctx.readOnly) && (
          <small id="backup-off">{t(ctx.demo ? 'settings.exampleOff' : 'viewer.noChanges')}</small>
        )}
      </div>
    </Panel>
  );
}

/** There are no accounts: whoever can open the page sees all of it, unless it asks for a token. */
function WhoSees({ ctx }: { ctx: Ctx }) {
  const { health, demo, readOnly, remote } = ctx;
  const on = !!health?.access_token;
  const fixed = !!health?.access_token_fixed;
  const where = remote ? ctx.serverName : t('where.local');
  const copy = useCopy();
  const [confirm, confirmation] = useConfirm();
  // Not disabled while it saves, which would drop the focus.
  const saving = useRef(false);
  async function change(required: boolean) {
    if (saving.current) return;
    saving.current = true;
    try {
      const sure =
        required ||
        (await confirm(t('settings.token.ask'), t('settings.token.off'), undefined, {
          detail: t('settings.token.exposes', { where }),
        }));
      if (!sure) return;
      await requireToken(required);
      await ctx.reload();
    } catch (error) {
      ctx.notify(errorText(error, 'error.save'), 'error');
    } finally {
      saving.current = false;
    }
  }
  const usable = !!health && !demo && !readOnly && !fixed;
  // Over a tunnel, this browser is not on the computer that runs the service.
  const command = remote ? 'computedeck token' : 'computedeck open';
  const hint = demo
    ? t('settings.exampleOff')
    : readOnly
      ? t('viewer.noChanges')
      : fixed
        ? t('settings.token.fixed')
        : on
          ? t(remote ? 'settings.token.onRemote' : 'settings.token.on', { where })
          : health && t('settings.who.open', { where });
  return (
    <>
      <div className="setting-row">
        <label htmlFor="settings-token">{t('settings.token')}</label>
        <Switch
          id="settings-token"
          label=""
          name={t('settings.token')}
          describedBy="settings-token-hint"
          checked={on}
          disabled={!usable}
          onChange={(value) => void change(value)}
        />
        <small id="settings-token-hint">
          {hint
            ?.split('`')
            .map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part))}
        </small>
        {on && usable && (
          <Command
            text={command}
            label={t('common.copyValue', { value: command })}
            copy={() => void copy?.(command, { kind: 'command' })}
          />
        )}
      </div>
      {confirmation}
    </>
  );
}

/** "4.0.0rc1" as a plain line: "4.0.0, preview 1". */
function versionText(value: string) {
  const [, release, preview] = /^(.+?)rc(\d+)$/.exec(value) ?? [];
  return preview ? t('settings.version.preview', { release, preview }) : value;
}

function About({ ctx }: { ctx: Ctx }) {
  const { remote, health } = ctx;
  return (
    <Panel
      title={
        remote ? t('settings.service.remote', { server: ctx.serverName }) : t('settings.about')
      }
    >
      {!health && <p className="red-text">{t('settings.service.down')}</p>}
      <dl className="kv">
        <div className="setting-row">
          <dt>{t('settings.version')}</dt>
          <dd>{versionText(version)}</dd>
        </div>
        <div className="setting-row">
          <dt>{t('settings.service.address')}</dt>
          <dd className="mono">
            {remote
              ? t('settings.service.tunnel', { server: ctx.serverName })
              : window.location.host}
          </dd>
        </div>
        <div className="setting-row">
          <dt>{t('settings.service.polling')}</dt>
          <dd>
            {health
              ? health.polling
                ? t('settings.service.pollingOn')
                : t('settings.service.pollingOff')
              : '—'}
          </dd>
        </div>
        <div className="setting-row">
          <dt>{t('settings.service.include')}</dt>
          <dd>
            {health
              ? health.ssh_installed
                ? t('settings.service.includeOn')
                : t('settings.service.includeOff')
              : '—'}
          </dd>
        </div>
        {health?.database_path && (
          <div className="setting-row">
            <dt>{t('settings.service.database')}</dt>
            <dd>
              <code>{health.database_path}</code>
            </dd>
          </div>
        )}
      </dl>
      <a className="link" href={`${routeHash('activity')}?type=changes&range=30d`}>
        {t('settings.changes')}
      </a>
    </Panel>
  );
}
