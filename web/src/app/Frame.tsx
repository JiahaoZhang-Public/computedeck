import { StatusShape } from '../ui/Status';
import { Suspense, useEffect } from 'react';
import type { ReactNode } from 'react';
import { Menu, PanelLeft, Plus, RefreshCw, Search, TriangleAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useClock } from '../ui/clock';
import { relativeTime } from '../format';
import { dateTime, noMachines } from '../domain';
import { t } from '../i18n';
import { routeHash } from '../routes';
import type { CorePage, Page } from '../routes';
import {
  dailyItems,
  dataPages,
  menuPage,
  moreItems,
  pageTitles,
  sectionOf,
  setupItems,
  tabItems,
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
import { readAt } from '../health';
import { shutMachines, standing, toFixText } from '../standing';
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
    ...(ctx.toolsPending === 'failed' ? toolPages : enabledToolPages(tools))
      .filter((item) => !sectionOf(item.id))
      .map((item) => ({ ...item, label: t(item.label) })),
    ...pluginPages.map((item) => ({ ...item, label: labelText(item.label, locale) })),
  ];
  const isDataPage = dataPages.includes(page);
  const collecting = !!data?.collecting?.length && !needsToken;
  // Settings show no figures: their age is told there only when something is wrong.
  const faulty = !!error || needsToken || healthState.faults.length > 0;
  // Nothing connected yet: the page itself says so, and there is nothing to refresh or check.
  const unread = !demo && !error && !needsToken && !!data && !data.sources.length;
  const unconfigured = unread && !data.instances.length;
  // Such a page offers its ways in itself; it has no use for the buttons of a full one.
  const empty = unconfigured || (page === 'cloud' && !!data && noMachines(data));
  // Example data is named once, at the head of the menu, with the way out beside it.
  const exampleMode = ctx.readOnly ? (
    <span>{t('viewer.label')}</span>
  ) : (
    <>
      <span>{t('banner.demo')}</span>
      <button className="link" aria-label={t('banner.demoOff')} onClick={toggleDemo}>
        {t('banner.leave')}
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
        aria-label={t('setup.addCluster')}
        onClick={() => configure(undefined, { kind: 'cluster', title: 'setup.addCluster' })}
      >
        <Plus size={14} />
        <span className="label">{t('setup.addCluster')}</span>
      </button>
    ),
    // One name for adding anything; the kinds this page shows come first.
    cloud: (
      <button
        className="button primary"
        aria-label={t('source.add')}
        onClick={() => configure(undefined, { kind: 'cloud' })}
      >
        <Plus size={14} />
        <span className="label">{t('source.add')}</span>
      </button>
    ),
  };
  const section = sectionOf(page);
  const current = menuPage(page);
  // Connections only the reader can bring back; what mends itself is not counted.
  const broken = (data?.sources ?? []).filter(
    (source) => standing(ctx.attention, source) === 'broken',
  ).length;
  const shut = shutMachines(ctx.attention, data?.instances ?? []).length;
  const toFix = broken + shut;
  const fixCount = (
    <span className="nav-count" title={toFixText(broken, shut)}>
      <span aria-hidden="true">{toFix}</span>
      <span className="sr-only"> {toFixText(broken, shut)}</span>
    </span>
  );
  // With machines and no cluster, GPUs opens on them; the Clusters tab is still a link away.
  const machinesOnly =
    !!data && !data.sources.some((source) => source.kind === 'cluster') && !noMachines(data);
  const opensAt = (id: Page) => routeHash(id === 'resources' && machinesOnly ? 'cloud' : id);
  /** The link of the page that is open leads back to its beginning. */
  const toTop = (id: Page) => page === id && window.scrollTo({ top: 0 });
  const navLink = (
    { id, icon: Icon }: { id: Page; icon: LucideIcon },
    label: string,
    count = 0,
  ) => (
    <a
      key={id}
      href={opensAt(id)}
      className={`nav-item ${current === id ? 'active' : ''}`}
      aria-current={current !== id ? undefined : page === id ? 'page' : 'true'}
      title={collapsed ? label : undefined}
      onClick={() => {
        setMoreOpen(false);
        toTop(id);
      }}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
      <span>{label}</span>
      {count > 0 && fixCount}
    </a>
  );
  const wide = useMedia(desktopSidebarMedia);
  const phone = useMedia(phoneMedia);
  const sidebarLabel = t(collapsed ? 'nav.expand' : 'nav.collapse');
  const pageName = activePluginPage
    ? labelText(activePluginPage.label, locale)
    : page === '__gallery'
      ? t('gallery.title')
      : t(page ? (pageTitles[page as CorePage] ?? 'nav.overview') : 'page.notFound');
  const title = section ? t(section.label) : pageName;
  const sibling = section?.pages.filter(
    ({ id }) =>
      id === page ||
      !toolPages.some((tool) => tool.id === id) ||
      ctx.toolsPending === 'failed' ||
      enabledToolPages(tools).some((tool) => tool.id === id),
  );
  const pageNav = !!sibling && sibling.length > 1 && !needsToken && (
    <nav className="page-nav" aria-label={title}>
      {sibling.map(({ id, label }) => (
        <a
          key={id}
          href={routeHash(id)}
          aria-current={page === id ? 'page' : undefined}
          data-label={t(label)}
        >
          {t(label)}
        </a>
      ))}
    </nav>
  );

  const menuOf = (items: typeof dailyItems) => (
    <>
      <nav aria-label={t('nav.main')}>
        <div className="nav-group">
          {items.map((item) => navLink(item, t(item.label)))}
          {toolNav.map((item) => navLink(item, item.label))}
        </div>
      </nav>
      <div className="sidebar-footer">
        {setupItems.map((item) => navLink(item, t(item.label), item.id === 'sources' ? toFix : 0))}
        {/* Which service this page shows: worth a line when it is another machine's or silent. */}
        {(remote || error) && (
          <div className="service-state" title={collapsed || !wide ? serviceTitle : undefined}>
            <span className={`dot ${error ? 'red' : data ? 'green' : ''}`} aria-hidden="true" />
            <span>{serviceText}</span>
            {remote && <span className="service-host">{serverName}</span>}
          </div>
        )}
      </div>
    </>
  );

  // Each page names itself in the tab and in history.
  useEffect(() => {
    document.title = `${pageName} · ComputeDeck`;
  }, [pageName]);
  return (
    <>
      {/* Past the menu with one key. Not an address: the pages themselves live behind the #. */}
      <button
        className="skip-link"
        onClick={() => {
          // At the top, so that the first control is not under the header.
          window.scrollTo(0, 0);
          document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
        }}
      >
        {t('nav.skip')}
      </button>
      <aside className="sidebar">
        <div className="brand">
          <BrandMark size={20} />
          <strong className="brand-name">
            Compute<b>Deck</b>
          </strong>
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
        </div>
        {/* Above the pages: whoever starts here reads it before any figure. */}
        {!phone && (demo || ctx.readOnly) && <div className="example-mode meta">{exampleMode}</div>}
        {menuOf(dailyItems)}
      </aside>
      <div className="main">
        <header className="topbar">
          <h1>{title}</h1>
          {!phone && pageNav}
          <div className="topbar-actions">
            {/* What this page offers comes first; how old the figures are, refresh and search
                follow in the same place on every page. Example mode keeps the one action that says how to connect; it refuses politely. */}
            {!ctx.readOnly && !empty && (!demo || page === 'sources') && pageActions[page]}
            {/* Machines entered by hand alone: no connection whose age could be told. */}
            {!(unread && !readAt(data)) && (isDataPage || faulty) && (
              <HealthPill
                data={data}
                healthState={healthState}
                broken={faulty}
                healthOpen={healthOpen}
                setHealthOpen={setHealthOpen}
                phone={phone}
              />
            )}
            {isDataPage && !unconfigured && (
              <button
                className="icon-button"
                onClick={() => {
                  // Not disabled meanwhile: that would take the focus from the button.
                  if (!refreshing) void refresh();
                }}
                aria-disabled={refreshing || undefined}
                disabled={needsToken}
                title={
                  ctx.readOnly
                    ? t('viewer.reload')
                    : collecting
                      ? t('health.collecting', { count: data!.collecting!.length })
                      : t('topbar.refreshHint')
                }
                aria-label={t('topbar.refresh')}
              >
                {/* Reading in progress is the button's own busy state: a turning icon and its
                    title. Not aria-busy, which marks a region whose content is changing. */}
                <RefreshCw
                  size={16}
                  className={
                    // What the reader did not start turns only for a moment.
                    refreshing ? 'spin' : data?.refreshing || collecting ? 'spin brief' : ''
                  }
                />
              </button>
            )}
            {/* One way to everything: pages, jobs, machines, connections and actions. */}
            {!needsToken && (
              <button
                className="icon-button palette-trigger"
                aria-haspopup="dialog"
                aria-keyshortcuts={modKey() === '⌘' ? 'Meta+K' : 'Control+K'}
                aria-label={t('search.placeholder')}
                title={`${t('palette.placeholder')} (${paletteShortcut()})`}
                onClick={openPalette}
              >
                <Search size={16} aria-hidden="true" />
              </button>
            )}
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
        {/* A phone has no menu to hold the label and the way out: they stand on their own line. */}
        {phone && (demo || ctx.readOnly) && (
          <section
            className="example-mode example-mode-line meta"
            aria-label={t(ctx.readOnly ? 'viewer.label' : 'banner.demo')}
          >
            {exampleMode}
          </section>
        )}
        {error && isDataPage && !needsToken && (
          <div className="banner red" role="alert">
            <TriangleAlert size={15} />
            <span>
              {remote
                ? t('banner.remoteDown', { server: serverName, error })
                : t('banner.localDown', { error })}
            </span>
            <button className="button" onClick={() => void load()}>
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
        {phone && pageNav}
        {children}
      </div>
      {/* A phone's thumb reaches the bottom edge: the four pages asked for most, and the rest. */}
      <nav className="tabbar" aria-label={t('nav.tabs')}>
        {tabItems.map(({ id, label, icon: Icon }) => (
          <a
            key={id}
            href={opensAt(id)}
            className={current === id ? 'active' : undefined}
            aria-current={page === id ? 'page' : current === id ? 'true' : undefined}
            onClick={() => toTop(id)}
          >
            <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
            <span>{t(label)}</span>
          </a>
        ))}
        <button
          className={!page || tabItems.some(({ id }) => id === current) ? undefined : 'active'}
          aria-expanded={moreOpen}
          aria-haspopup="dialog"
          onClick={() => setMoreOpen(true)}
        >
          <Menu size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>{t('nav.more')}</span>
          {/* What waits behind this button is announced on it. */}
          {toFix > 0 && fixCount}
        </button>
      </nav>
      {phone && moreOpen && (
        <Suspense fallback={null}>
          <MoreSheet close={() => setMoreOpen(false)}>{menuOf(moreItems)}</MoreSheet>
        </Suspense>
      )}
    </>
  );
}

/** "3–8 min ago", where the connections were not all read at one time; else the oldest age. */
function agesText(data: Dashboard | null, oldest: string, now: number) {
  const minutes = (at: string) => Math.floor((now - Date.parse(at)) / 60_000);
  const from = Math.min(
    ...(data?.sources ?? []).flatMap((source) =>
      source.enabled && source.last_success ? minutes(source.last_success) : [],
    ),
  );
  const to = minutes(oldest);
  return from >= 0 && to < 60 && to - from > 1
    ? t('health.ages', { from: Math.max(1, from), to })
    : relativeTime(oldest, now);
}

/** How old the figures are; it names a fault only when the service itself has one. */
function HealthPill({
  data,
  healthState,
  broken,
  healthOpen,
  setHealthOpen,
  phone,
}: {
  data: Dashboard | null;
  healthState: ReturnType<typeof computeHealth>;
  broken: boolean;
  healthOpen: boolean;
  setHealthOpen: (open: boolean) => void;
  /** Beside a page's name there is room for the age alone. */
  phone: boolean;
}) {
  const now = useClock();
  const at = readAt(data);
  const age = !broken && at ? agesText(data, at, now) : healthState.age;
  const text = broken ? healthState.label : phone || !at ? age : t('health.updated', { time: age });
  return (
    <button
      className={broken ? `health-pill health-${healthState.level}` : 'health-pill'}
      onClick={(event) => {
        // A pointer click on WebKit can leave the previous field focused. Make
        // the native dialog and the layer stack agree on where Escape returns.
        event.currentTarget.focus({ preventScroll: true });
        setHealthOpen(true);
      }}
      aria-label={t('health.accessible', { title: t('health.title'), status: text })}
      aria-haspopup="dialog"
      aria-expanded={healthOpen}
      title={at ? dateTime(at) : text}
    >
      {broken && <StatusShape kind={healthState.level} />}
      <span>{text}</span>
    </button>
  );
}
