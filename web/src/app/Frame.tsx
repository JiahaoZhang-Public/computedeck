import { StatusShape } from '../ui/Status';
import { Suspense, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Menu,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Terminal,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useClock } from '../ui/clock';
import { relativeTime } from '../format';
import { dateTime } from '../domain';
import { t } from '../i18n';
import { routeHash } from '../routes';
import type { CorePage, Page } from '../routes';
import {
  dailyItems,
  dataPages,
  pageTitles,
  settingsItem,
  sourcesItem,
  tabItems,
  toolboxItem,
} from './nav';
import { modKey, paletteShortcut } from '../shortcuts';
import { desktopSidebarMedia, phoneMedia } from '../breakpoints';
import { useMedia } from '../layers/stack';
import { labelText, pagesOf } from '../plugins';
import { BrandMark } from '../ui';
import { lazyView } from './lazyView';
import { enabledToolPages, toolPages } from '../tools';
import type { Ctx } from '../pages/shared';
import type { Dashboard } from '../types';
import type { computeHealth } from '../health';

const MoreSheet = lazyView(
  async () => ({ default: (await import('./MoreSheet')).MoreSheet }),
  'more-title',
);

export function Frame({
  ctx,
  data,
  page,
  moreOpen,
  setMoreOpen,
  healthOpen,
  setHealthOpen,
  healthState,
  error,
  needsToken,
  refreshing,
  refresh,
  collapsed,
  toggleCollapsed,
  openPalette,
  children,
}: {
  ctx: Omit<Ctx, 'data'>;
  data: Dashboard | null;
  page: Page;
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
  healthOpen: boolean;
  setHealthOpen: (open: boolean) => void;
  healthState: ReturnType<typeof computeHealth>;
  error: string | null;
  needsToken: boolean;
  refreshing: boolean;
  refresh: () => Promise<void>;
  /** The desktop sidebar is a rail of icons. */
  collapsed: boolean;
  toggleCollapsed: () => void;
  openPalette: () => void;
  children: ReactNode;
}) {
  const {
    remote,
    demo,
    serverName,
    locale,
    configure,
    showSSH,
    addInstance,
    toggleDemo,
    reload: load,
    webPlugins: plugins,
    plugin,
    tools,
  } = ctx;
  const pluginPages = pagesOf(plugins);
  const activePluginPage = pluginPages.find((item) => item.id === page);
  const toolNav = [
    // With the list unread, a tool's page stays listed: the page itself says what failed.
    ...(ctx.toolsPending === 'failed' ? toolPages : enabledToolPages(tools)).map((item) => ({
      ...item,
      label: t(item.label),
    })),
    ...pluginPages.map((item) => ({ ...item, label: labelText(item.label, locale) })),
  ];
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('computedeck.pins') ?? '[]');
      return Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : [];
    } catch {
      return [];
    }
  });
  const pinned = toolNav.filter(({ id }) => pins.includes(id));
  const activeTool = toolNav.find(({ id }) => id === page);
  const pinLabel = t(pins.includes(page) ? 'nav.unpinTool' : 'nav.pinTool');
  function togglePin() {
    const next = pins.includes(page) ? pins.filter((id) => id !== page) : [...pins, page];
    setPins(next);
    try {
      localStorage.setItem('computedeck.pins', JSON.stringify(next));
    } catch {
      // Storage can be disabled. The choice still applies to this session.
    }
  }
  const isDataPage = dataPages.includes(page);
  const collecting = !!data?.collecting?.length && !needsToken;
  // Nothing connected yet: the page itself says so, and there is nothing to refresh or check.
  const unconfigured =
    !demo && !error && !needsToken && !!data && !data.sources.length && !data.instances.length;
  // Example mode is named once, beside the title; the control that leaves it is its own cross.
  const exampleMode = ctx.readOnly ? (
    <span>{t('viewer.label')}</span>
  ) : (
    <>
      <span>{t('banner.demo')}</span>
      <button
        className="icon-button"
        aria-label={t('banner.demoOff')}
        title={t('banner.demoOff')}
        onClick={toggleDemo}
      >
        <X size={14} />
      </button>
    </>
  );
  const serviceText = needsToken
    ? t('token.title')
    : error
      ? t(remote ? 'service.remoteDown' : 'service.localDown')
      : data
        ? t(remote ? 'service.remoteUp' : 'service.localUp')
        : t('service.connecting');
  const serviceTitle = remote ? `${serviceText} · ${serverName}` : serviceText;
  const pageActions: Partial<Record<Page, ReactNode>> = {
    sources: (
      <button className="button primary" aria-label={t('source.add')} onClick={() => configure()}>
        <Plus size={14} />
        <span className="label">{t('source.add')}</span>
      </button>
    ),
    resources: (
      <button
        className="button"
        aria-label={t('clusters.addAccount')}
        onClick={() => configure(undefined, { kind: 'cluster' })}
      >
        <Plus size={14} />
        <span className="label">{t('clusters.addAccount')}</span>
      </button>
    ),
    cloud: (
      <>
        <button className="button" aria-label={t('settings.ssh')} onClick={() => void showSSH()}>
          <Terminal size={14} />
          <span className="label">{t('settings.ssh')}</span>
        </button>
        <button className="button primary" aria-label={t('cloud.add')} onClick={addInstance}>
          <Plus size={14} />
          <span className="label">{t('cloud.add')}</span>
        </button>
      </>
    ),
  };
  const navLink = ({ id, icon: Icon }: { id: Page; icon: LucideIcon }, label: string) => (
    <a
      key={id}
      href={routeHash(id)}
      className={`nav-item ${page === id ? 'active' : ''}`}
      aria-current={page === id ? 'page' : undefined}
      title={collapsed ? label : undefined}
      onClick={() => setMoreOpen(false)}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
      <span>{label}</span>
    </a>
  );
  const wide = useMedia(desktopSidebarMedia);
  const phone = useMedia(phoneMedia);
  const sidebarLabel = t(collapsed ? 'nav.expand' : 'nav.collapse');
  const title = activePluginPage
    ? labelText(activePluginPage.label, locale)
    : page === '__gallery'
      ? t('gallery.title')
      : t(pageTitles[page as CorePage] ?? 'nav.overview');

  const menu = (
    <>
      <nav aria-label={t('nav.main')}>
        <div className="nav-group">{dailyItems.map((item) => navLink(item, t(item.label)))}</div>
        <div className="nav-group">
          {navLink(sourcesItem, t(sourcesItem.label))}
          {/* Pinned tools, or the first few: the rest are one step away in the Toolbox. */}
          {(pinned.length ? pinned : toolNav.slice(0, 3)).map((item) => navLink(item, item.label))}
          {navLink(toolboxItem, t(toolboxItem.label))}
        </div>
      </nav>
      <div className="sidebar-footer">
        {navLink(settingsItem, t(settingsItem.label))}
        {/* Which service this page shows, and whether it answers. */}
        <div className="service-state" title={collapsed || !wide ? serviceTitle : undefined}>
          <span className={`dot ${error ? 'red' : data ? 'green' : ''}`} aria-hidden="true" />
          <span>{serviceText}</span>
          {remote && <span className="service-host">{serverName}</span>}
        </div>
      </div>
    </>
  );

  // Each page names itself in the tab and in history.
  useEffect(() => {
    document.title = `${title} · ComputeDeck`;
  }, [title]);
  return (
    <>
      <aside className="sidebar">
        <div className="brand">
          <BrandMark size={20} />
          <strong className="brand-name">
            Compute<b>Deck</b>
          </strong>
        </div>
        {menu}
      </aside>
      <div className="main">
        <header className="topbar">
          {/* Narrower windows always show every page: a rail with names, or a phone's tabs. */}
          {wide && (
            <button
              className="icon-button sidebar-toggle"
              aria-label={sidebarLabel}
              title={sidebarLabel}
              aria-expanded={!collapsed}
              onClick={toggleCollapsed}
            >
              <PanelLeft size={18} aria-hidden="true" />
            </button>
          )}
          <h1>{title}</h1>
          {(demo || ctx.readOnly) && <div className="example-mode demo-banner">{exampleMode}</div>}
          <div className="topbar-actions">
            {/* What this page offers comes first, so the search and the health mark that
                follow never move from page to page. */}
            {/* Example mode keeps the one action that says how to connect; it refuses politely. */}
            {activeTool && (
              <button
                className="icon-button"
                onClick={togglePin}
                title={pinLabel}
                aria-label={pinLabel}
              >
                {pins.includes(page) ? <PinOff size={16} /> : <Pin size={16} />}
              </button>
            )}
            {!ctx.readOnly && (!demo || page === 'sources') && pageActions[page]}
            {isDataPage && !unconfigured && (
              <>
                <button
                  className="button"
                  onClick={() => void refresh()}
                  disabled={refreshing || needsToken}
                  title={
                    ctx.readOnly
                      ? t('viewer.reload')
                      : collecting
                        ? t('health.collecting', { count: data!.collecting!.length })
                        : t('topbar.refreshHint')
                  }
                  aria-label={t('topbar.refresh')}
                >
                  {/* Collection in progress is the button's own busy state: a turning icon and
                      its title. Not aria-busy, which marks a region whose content is changing. */}
                  <RefreshCw
                    size={14}
                    className={refreshing || data?.refreshing || collecting ? 'spin' : ''}
                  />
                  <span className="label">{t('topbar.refresh')}</span>
                </button>
              </>
            )}
            {/* One field for everything: pages, jobs, machines, sources and actions. */}
            {!needsToken && (
              <button
                className="palette-trigger"
                aria-haspopup="dialog"
                aria-keyshortcuts={modKey() === '⌘' ? 'Meta+K' : 'Control+K'}
                title={t('palette.placeholder')}
                onClick={openPalette}
              >
                <Search size={14} aria-hidden="true" />
                {/* Its name is what it shows, so speech input can press it by its words. */}
                <span className="label">{t('search.placeholder')}</span>
                <kbd>{paletteShortcut()}</kbd>
              </button>
            )}
            <div className="health-status">
              <HealthPill
                data={data}
                healthState={healthState}
                needsToken={needsToken}
                healthOpen={healthOpen}
                setHealthOpen={setHealthOpen}
              />
            </div>
          </div>
        </header>
        {healthState.collectorFault && isDataPage && (
          <div className="banner red" role="alert">
            <TriangleAlert size={15} />
            <span>{t('health.collectorFault')}</span>
            <button className="link" onClick={() => setHealthOpen(true)}>
              {t('health.details')}
            </button>
          </div>
        )}
        {/* A phone's top bar has no room for it: the same label and cross on their own line. */}
        {(demo || ctx.readOnly) && (
          <div className="example-mode example-mode-line">{exampleMode}</div>
        )}
        {error && isDataPage && !needsToken && (
          <div className="banner red" role="alert">
            <TriangleAlert size={15} />
            <span>
              {remote
                ? t('banner.remoteDown', { server: serverName, error })
                : t('banner.localDown', { error })}
            </span>
            <button className="link" onClick={() => void load()}>
              {t('common.retry')}
            </button>
          </div>
        )}
        {(!demo || __TEST_PLUGIN_SLOTS__) &&
          plugins
            .filter((item) => item.banner)
            .map((item) => {
              const Banner = item.banner!;
              return (
                <div className="plugin-slot" data-plugin={item.id} key={item.id}>
                  <Banner {...plugin} />
                </div>
              );
            })}
        {children}
      </div>
      {/* A phone's thumb reaches the bottom edge: the four pages asked for most, and the rest. */}
      <nav className="tabbar" aria-label={t('nav.tabs')}>
        {tabItems.map(({ id, label, icon: Icon }) => (
          <a
            key={id}
            href={routeHash(id)}
            className={page === id ? 'active' : undefined}
            aria-current={page === id ? 'page' : undefined}
          >
            <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
            <span>{t(label)}</span>
          </a>
        ))}
        <button aria-expanded={moreOpen} aria-haspopup="dialog" onClick={() => setMoreOpen(true)}>
          <Menu size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>{t('nav.more')}</span>
        </button>
      </nav>
      {phone && moreOpen && (
        <Suspense fallback={null}>
          <MoreSheet close={() => setMoreOpen(false)}>{menu}</MoreSheet>
        </Suspense>
      )}
    </>
  );
}

function HealthPill({
  data,
  healthState,
  needsToken,
  healthOpen,
  setHealthOpen,
}: {
  data: Dashboard | null;
  healthState: ReturnType<typeof computeHealth>;
  needsToken: boolean;
  healthOpen: boolean;
  setHealthOpen: (open: boolean) => void;
}) {
  const now = useClock();
  const age = !needsToken && data?.as_of ? relativeTime(data.as_of, now) : healthState.age;
  const healthDescription =
    healthState.label === age
      ? healthState.label
      : t('health.withAge', { label: healthState.label, age });
  return (
    <button
      className={`health-pill health-${healthState.quiet ? 'quiet' : healthState.level}`}
      onClick={(event) => {
        // A pointer click on WebKit can leave the previous field focused. Make
        // the native dialog and the layer stack agree on where Escape returns.
        event.currentTarget.focus({ preventScroll: true });
        setHealthOpen(true);
      }}
      aria-label={t('health.accessible', {
        title: t('health.title'),
        status: healthDescription,
      })}
      aria-haspopup="dialog"
      aria-expanded={healthOpen}
      title={
        !needsToken && data?.as_of
          ? t('health.withAge', { label: healthState.label, age: dateTime(data.as_of) })
          : healthDescription
      }
    >
      {/* Items needing attention: a status mark and their number, in words where there is
          room. None: only the freshness. */}
      {healthState.quiet ? (
        <span className="health-fresh">{age}</span>
      ) : healthState.count > 0 ? (
        <>
          <StatusShape kind={healthState.level} />
          <span className="health-count">{healthState.count}</span>
          <span className="health-words" aria-hidden="true">
            {healthState.label}
          </span>
        </>
      ) : (
        <>
          <StatusShape kind={healthState.level} />
          <span className="health-label">{healthDescription}</span>
          <span className="health-age" aria-hidden="true">
            {age}
          </span>
        </>
      )}
    </button>
  );
}
