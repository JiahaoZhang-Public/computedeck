import { useStableActions } from './useStableActions';
import {
  collectSource,
  finishCollections,
  testSource,
  setSourcePaused,
  useSourceInFlight,
  onSourcesAdded,
} from './sourceActions';
import { focusReadingTarget } from './layers/focus';
import { holdScroll } from './focusPlace';
import { CopyContext, createCopy } from './copy';
import { routeParams, setRouteParams } from './useRouteParam';
import { computeHealth } from './health';
import { reloadPage } from './refresh';
import { useHeartbeat } from './away';
import { useVisibleInterval } from './useVisibleInterval';
import { usePollCadence } from './data/cadence';
import { createLiveStore } from './data/store';
import type { LiveSnapshot } from './data/store';
import { changed, sincePath, tokenOf } from './data/poll';
import type { Unchanged } from './data/poll';
import { transitions } from './data/transitions';
import { LocaleGate } from './app/LocaleGate';
import { Frame } from './app/Frame';
import { lazyView } from './app/lazyView';
import { Toasts } from './layers/Toasts';
import type { Toast, ToastAction } from './layers/Toasts';
import { hasLayer } from './layers/stack';
import {
  openLayer,
  closeLayer,
  detailKeys,
  detailValues,
  formKeys as getFormKeys,
  openRowInTab,
} from './layers/routes';
import type { Modal, Detail } from './app/Layers';
import { MissingPage, Routes } from './app/Routes';
import { Loading } from './app/LoadState';
import {
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { RefObject } from 'react';
import type {
  Attention,
  CollectionNode,
  Dashboard,
  DeckEvent,
  DriverInfo,
  Health,
  Instance,
  Settings,
  Source,
  SSHConfig,
  Tool,
} from './types';
import { clusterNodes, inRun, listedJobs, runKey, uniqueJobs } from './domain';
import { clientSSHConfig } from './connections';
import { eventJob } from './eventJob';
import { api } from './api';
import { groupsOf } from './groups';
import {
  ApiError,
  errorText,
  isLocale,
  loadLocale,
  browserLocale,
  rememberServerLocale,
  setLocale,
  storeLocale,
  storedLocale,
  t,
} from './i18n';
import type { Locale } from './i18n';
import {
  canonicalHash,
  corePages,
  missingPage,
  readOnlyView,
  readRoute,
  routeHash,
  useHash,
} from './routes';
import type { Filter, Page } from './routes';
import {
  activePlugins,
  buildTimePlugins,
  loadBundles,
  pagesOf,
  useBundlesSettled,
  useWebPlugins,
} from './plugins';
import type { PluginProps } from './plugins';
import type { SourcePreset } from './forms';
import { TokenGate } from './TokenGate';
import { sessionRejected, setToken } from './token';
import type { Ctx } from './pages/shared';
import { where } from './pages/util';
import { PageBoundary } from './PageBoundary';
import { dataPages } from './app/nav';
import { useShortcuts } from './shortcuts';
import { readSidebarCollapsed, saveSidebarCollapsed } from './theme/preferences';
import { desktopSidebarMedia } from './breakpoints';

const Layers = lazyView(async () => ({ default: (await import('./app/Layers')).Layers }));
const Palette = lazyView(async () => ({ default: (await import('./palette/Palette')).Palette }));
const Shortcuts = lazyView(async () => ({
  default: (await import('./palette/Shortcuts')).Shortcuts,
}));

const startPages = [...corePages, '__gallery', ...pagesOf(buildTimePlugins).map((page) => page.id)];

/** Stands in for the palette's field while its code is on the way, so nothing typed is lost. */
function EarlyField({
  typedRef,
  close,
}: {
  typedRef: RefObject<{ text: string; from: HTMLElement | null }>;
  close: () => void;
}) {
  const hold = useCallback(
    (field: HTMLInputElement | null) => {
      if (!field) return;
      typedRef.current = { text: '', from: document.activeElement as HTMLElement | null };
      field.focus({ preventScroll: true });
    },
    [typedRef],
  );
  return (
    <input
      ref={hold}
      className="sr-only"
      // Typing scrolls its field into view: this one is always there.
      style={{ position: 'fixed', top: 0 }}
      aria-label={t('palette.title')}
      onChange={(event) => (typedRef.current.text = event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        typedRef.current.from?.focus();
        close();
      }}
    />
  );
}

export default function App() {
  return <LocaleGate>{(language) => <Application initialLocale={language} />}</LocaleGate>;
}

function Application({ initialLocale }: { initialLocale: Locale }) {
  const readOnly = readOnlyView();
  const remote = new URLSearchParams(window.location.search).get('remote') === '1';
  const [locale, setLocaleState] = useState(() => {
    setLocale(initialLocale);
    return initialLocale;
  });
  const hash = useHash();
  const group = readRoute(startPages, hash).group;
  const query = routeParams(hash).get('q') ?? '';
  const setQuery = (value: string) => setRouteParams({ q: value });
  const [demo, setDemo] = useState(
    () => !readOnly && new URLSearchParams(window.location.search).get('demo') === 'true',
  );
  const [live] = useState(createLiveStore);
  const {
    data: served,
    health,
    tools,
    toolsPending,
    nodes,
    error,
    needsToken,
    loading,
    announcement,
  } = useSyncExternalStore(live.subscribe, live.getSnapshot);
  // Example mode keeps dismissals on the page: nothing is sent, and a reload or leaving example
  // mode resets them (they are kept only for the mode they were made in).
  const [local, setLocal] = useState<{
    demo: boolean;
    muted: Record<string, Attention['muted']>;
  }>({ demo, muted: {} });
  const localMuted = useMemo(() => (local.demo === demo ? local.muted : {}), [local, demo]);
  const data = useMemo(() => {
    if (!served || !demo || !Object.keys(localMuted).length) return served;
    const attention = (served.attention ?? []).map((item) =>
      item.key in localMuted ? { ...item, muted: localMuted[item.key] } : item,
    );
    return {
      ...served,
      attention,
      attention_count: attention.filter((item) => !item.muted).length,
    };
  }, [served, demo, localMuted]);
  const cadence = usePollCadence();
  const publish = useCallback(
    (patch: Partial<LiveSnapshot>) => {
      const before = live.getSnapshot();
      const text = transitions(before, { ...before, ...patch }, demo);
      live.update({
        ...patch,
        ...(text ? { announcement: { id: before.announcement.id + 1, text } } : {}),
      });
    },
    [live, demo],
  );
  const [refreshing, setRefreshing] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [sshData, setSSHData] = useState<SSHConfig | null>(null);
  const [sourcePreset, setSourcePreset] = useState<SourcePreset | undefined>();
  /** The connection's panel an edit was opened from: closing the edit returns there. */
  const [editedFrom, setEditedFrom] = useState<Modal>(null);
  const params = routeParams(hash);
  const formKeys = getFormKeys(params);
  const sourceId = params.get('repair') || params.get('source');
  const editId = hash.split('?')[0] === '#/toolbox' ? null : params.get('edit');
  const add = params.get('add');
  const editedSource = data?.sources.find((item) => item.id === editId);
  const editedInstance = data?.instances.find((item) => item.id === editId);
  // A source's pane opens once sources are known. Opened on a cold link before they load, it
  // said "not found" and dropped focus when the source's own heading replaced that line.
  const modal: Modal = sourceId
    ? data
      ? { kind: 'diagnosis', sourceId, reading: !params.has('repair') }
      : null
    : params.get('section') === 'ssh' && sshData
      ? { kind: 'ssh', data: sshData }
      : editId && editedSource
        ? { kind: 'source', source: editedSource, preset: sourcePreset }
        : editId && editedInstance
          ? { kind: 'instance', item: editedInstance }
          : editId && data
            ? { kind: 'missing' }
            : add === 'instance' || add === 'manual'
              ? { kind: 'instance' }
              : add
                ? {
                    kind: 'source',
                    preset: { ...sourcePreset, ...(add !== 'source' ? { driver: add } : {}) },
                  }
                : null;
  const setModal = (next: Modal) => {
    if (!next) {
      closeLayer([...formKeys, ...(params.has('source') ? ['source'] : [])]);
      return;
    }
    if (next.kind === 'ssh') setSSHData(next.data);
    if (next.kind === 'source') setSourcePreset(next.preset);
    setEditedFrom(next.kind === 'source' && modal?.kind === 'diagnosis' ? modal : null);
    openLayer(
      {
        add:
          next.kind === 'instance' && !next.item
            ? 'instance'
            : next.kind === 'source' && !next.source
              ? (next.preset?.driver ?? 'source')
              : null,
        edit:
          next.kind === 'instance'
            ? (next.item?.id ?? null)
            : next.kind === 'source'
              ? (next.source?.id ?? null)
              : null,
        ...detailValues(),
        repair: next.kind === 'diagnosis' && !next.reading ? next.sourceId : null,
        source: next.kind === 'diagnosis' && next.reading ? next.sourceId : null,
        section:
          next.kind === 'ssh'
            ? 'ssh'
            : params.get('section') === 'ssh'
              ? null
              : params.get('section'),
        step:
          next.kind === 'source'
            ? next.source || next.preset?.driver
              ? '2'
              : '1'
            : next.kind === 'instance'
              ? '1'
              : null,
      },
      !!modal,
    );
  };
  const eventId = params.get('event');
  const [selectedEvent, setSelectedEvent] = useState<{ demo: boolean; event: DeckEvent } | null>(
    null,
  );
  const selected =
    selectedEvent?.demo === demo && String(selectedEvent.event.id) === eventId
      ? selectedEvent.event
      : null;
  const [eventResult, setEventResult] = useState<{
    id: string;
    demo: boolean;
    status: 'error' | 'done';
  } | null>(null);
  const eventLoad =
    eventResult?.id === eventId && eventResult.demo === demo ? eventResult.status : 'loading';
  useEffect(() => {
    if (!eventId || selected) return;
    let cancelled = false;
    void api<DeckEvent[]>(
      `/events?id=${encodeURIComponent(eventId)}&demo=${demo}&delivery=true`,
    ).then(
      (rows) => {
        if (cancelled) return;
        if (rows[0]) setSelectedEvent({ demo, event: rows[0] });
        setEventResult({ id: eventId, demo, status: 'done' });
      },
      () => {
        if (!cancelled) setEventResult({ id: eventId, demo, status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [eventId, demo, selected]);
  const historicalJob = selected ? eventJob(selected) : null;
  const detailId =
    hash.split('?')[0] === '#/__gallery'
      ? null
      : (detailKeys
          .filter((key) => key !== 'source')
          .map((key) => params.get(key))
          .find(Boolean) ?? null);
  const job = params.get('failure')
    ? data?.recent_failures?.find((item) => item.id === params.get('failure'))
    : params.get('job')
      ? data && uniqueJobs(data.jobs).find((item) => item.id === params.get('job'))
      : null;
  const instance = params.get('instance')
    ? data?.instances.find((item) => item.id === params.get('instance'))
    : null;
  // A node is one its cluster's logins still list.
  const nodeId = params.get('node');
  const cluster = nodeId ? data?.nodes.find((item) => item.id === nodeId)?.cluster_id : undefined;
  const node = cluster
    ? clusterNodes(data!, cluster).nodes.find((item) => item.id === nodeId)
    : undefined;
  // A run is its listed tasks and those that failed: one that only failed opens too.
  const address = params.get('array');
  const tasks =
    address && data
      ? uniqueJobs([...listedJobs(data).jobs, ...(data.recent_failures ?? [])]).filter(
          (item) => runKey(item) === address.split('~')[0],
        )
      : [];
  const arrayJobs = tasks.filter((item) => inRun(item, address!));
  const detail: Detail =
    historicalJob && selected
      ? { kind: 'job', item: historicalJob, event: selected }
      : job
        ? { kind: 'job', item: job }
        : instance
          ? { kind: 'instance', item: instance }
          : arrayJobs.length
            ? {
                kind: 'array',
                item: {
                  id: params.get('array')!,
                  // Titled as its row in the list is; the array id is in the panel's details.
                  name: arrayJobs[0].name,
                  jobs: arrayJobs,
                  of: arrayJobs.length < tasks.length ? tasks.length : undefined,
                },
              }
            : node
              ? { kind: 'node', item: node }
              : null;
  const setDetail = useCallback(
    (next: Detail) => {
      const failure =
        next?.kind === 'job' &&
        (!!next.item.end || data?.recent_failures?.some((item) => item === next.item));
      openLayer(
        {
          ...detailValues(),
          job: next?.kind === 'job' && !failure ? next.item.id : null,
          failure: next?.kind === 'job' && failure ? next.item.id : null,
          instance: next?.kind === 'instance' ? next.item.id : null,
          array: next?.kind === 'array' ? next.item.id : null,
        },
        !next,
      );
    },
    [data?.recent_failures],
  );
  const closeDetail = useCallback(() => {
    closeLayer([...detailKeys]);
  }, []);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const dismissToast = useCallback(
    (id?: number) =>
      setToasts((items) => (id === undefined ? [] : items.filter((item) => item.id !== id))),
    [],
  );
  const [busy, setBusy] = useState(false);
  const [drivers, setDrivers] = useState<DriverInfo[]>([]);
  const allPlugins = useWebPlugins();
  const plugins = useMemo(() => activePlugins(allPlugins, tools), [allPlugins, tools]);
  const pluginPages = pagesOf(plugins);
  const knownPages = useMemo(
    () => [...corePages, '__gallery', ...pagesOf(plugins).map((item) => item.id)],
    [plugins],
  );
  // Re-evaluate the requested route as plugin pages become available or disappear.
  const page = readRoute(knownPages, hash).page;
  // An error waits for its reader, but not on the next page, which it is not about.
  const [toastPage, setToastPage] = useState(page);
  if (page !== toastPage) {
    setToastPage(page);
    setToasts(toasts.filter((item) => item.tone !== 'error'));
  }
  const bundles = useMemo(
    () => tools.filter((tool) => tool.enabled && tool.web).map((tool) => tool.web as string),
    [tools],
  );
  useEffect(() => loadBundles(bundles), [bundles]);
  // Said only once every page there could be is known.
  const bundlesSettled = useBundlesSettled(bundles);
  const missing = !toolsPending && bundlesSettled && missingPage(knownPages, hash);
  const [moreOpen, setMoreOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
  const toggleCollapsed = useCallback(() => {
    setCollapsed((value) => {
      saveSidebarCollapsed(!value);
      return !value;
    });
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const typedRef = useRef({ text: '', from: null as HTMLElement | null });
  // The palette is one keystroke away: have its code ready before the first Cmd/Ctrl+K.
  useEffect(() => {
    const timer = window.setTimeout(
      () => void import('./palette/Palette').catch(() => undefined),
      2000,
    );
    return () => window.clearTimeout(timer);
  }, []);
  // A later opening that needs no stand-in must not find an earlier one's.
  useEffect(() => {
    if (!paletteOpen) typedRef.current = { text: '', from: null };
  }, [paletteOpen]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const loadId = useRef(0);
  const driversLoaded = useRef(false);
  const dashboardToken = useRef<string | undefined>(undefined);
  const auxTokens = useRef<Record<string, string | undefined>>({});
  const lastAuxLoad = useRef(-Infinity);
  const activePoll = useRef<{ startedAt: number; promise: Promise<unknown> } | null>(null);
  const [followUntil, setFollowUntil] = useState(0);
  const followSources = useRef<string[] | null>(null);
  const latestCollecting = useRef<string[]>([]);
  const followLoaded = useRef(false);
  const notify = useCallback(
    (text: string, tone: 'ok' | 'error' | 'info' = 'ok', action?: ToastAction) => {
      const item = { id: ++toastId.current, text, tone, action };
      // One message once: said again, it moves to the end. An earlier Undo stays, unless it was
      // for the same thing: paused, then resumed.
      setToasts((items) =>
        [
          ...items.filter((row) =>
            action?.about && row.action?.about === action.about
              ? false
              : row.action?.undo || row.text !== text,
          ),
          item,
        ].slice(-3),
      );
    },
    [],
  );
  const sshOpen = params.get('section') === 'ssh';
  useEffect(() => {
    if (!sshOpen || sshData || !data) return;
    let active = true;
    const request =
      remote || demo
        ? Promise.resolve({
            config: clientSSHConfig(data.instances),
            path: t('ssh.downloadPath'),
            installed: false,
          })
        : api<SSHConfig>('/ssh/config');
    void request.then(
      (data) => {
        if (active) setSSHData(data);
      },
      (reason) => {
        if (active) notify(errorText(reason, 'error.sshConfig'), 'error');
      },
    );
    return () => {
      active = false;
    };
  }, [sshOpen, sshData, demo, remote, data, notify]);
  const serverName = demo
    ? t('where.local')
    : health?.server_name || health?.server_host || t('where.server');

  const localeChange = useRef(0);
  const [pendingLocale, setPendingLocale] = useState<Locale | null>(null);
  const changeLocale = useCallback(
    (next: Locale) => {
      const request = ++localeChange.current;
      setPendingLocale(next);
      void loadLocale(next)
        .then(() => {
          if (request !== localeChange.current) return;
          setLocale(next);
          storeLocale(next);
          setLocaleState(next);
        })
        .catch(() => {
          // After an update the old language file is gone: only a reload can fetch the new one.
          if (request === localeChange.current)
            notify(t('error.locale'), 'error', {
              label: t('common.retry'),
              run: () => window.location.reload(),
            });
        })
        .finally(() => {
          if (request === localeChange.current) setPendingLocale(null);
        });
    },
    [notify],
  );
  useEffect(() => {
    // The server's language applies until the viewer picks one on this device.
    if (storedLocale()) return;
    let cancelled = false;
    const request = localeChange.current;
    void api<Settings>('/settings')
      .then(async (settings) => {
        const language = settings.language_set === false ? browserLocale() : settings.language;
        if (cancelled || storedLocale() || request !== localeChange.current || !isLocale(language))
          return;
        rememberServerLocale(language);
        await loadLocale(language);
        if (cancelled || storedLocale() || request !== localeChange.current) return;
        setLocale(language);
        setLocaleState(language);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(
    () => () => {
      localeChange.current += 1;
    },
    [],
  );

  const showData = (next: boolean) => {
    loadId.current += 1;
    dashboardToken.current = undefined;
    auxTokens.current = {};
    lastAuxLoad.current = -Infinity;
    setFollowUntil(0);
    live.update({
      data: null,
      nodes: [],
      loading: true,
      announcement: { id: 0, text: '' },
    });
    // Leaving or entering example mode forgets dismissals made on the page.
    setLocal({ demo: next, muted: {} });
    setDemo(next);
    setSSHData(null);
    setToasts([]);
    setHealthOpen(false);
  };
  // Back may lead to an address from before the example data was switched on or off.
  const followAddress = useEffectEvent(() => {
    const named = new URLSearchParams(window.location.search).get('demo') === 'true';
    if (!readOnly && named !== demo) showData(named);
  });
  useEffect(() => {
    const onMove = () => followAddress();
    window.addEventListener('popstate', onMove);
    return () => window.removeEventListener('popstate', onMove);
  }, []);

  useEffect(() => {
    let previous = canonicalHash(window.location.hash);
    const onHashChange = (event: Event) => {
      const next = canonicalHash(window.location.hash);
      if (previous.split('?')[0] !== next.split('?')[0]) {
        setMoreOpen(false);
        window.scrollTo(0, 0);
        // The link or row that led here is gone or stays behind: the new page's heading takes
        // the focus, unless a pane or dialog has it. Back keeps its own scroll position.
        window.setTimeout(() => {
          if (!hasLayer()) focusReadingTarget(null, null, true);
        });
      } else if (
        event.type === 'popstate' &&
        detailKeys.some((key) => routeParams(previous).has(key))
      )
        holdScroll();
      previous = next;
    };
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('popstate', onHashChange);
    };
  }, []);
  const navigate = useCallback(
    (next: Page, filter: Filter = 'all') => {
      const hash = routeHash(next, filter);
      if (window.location.hash === hash) setMoreOpen(false);
      else window.location.hash = hash;
    },
    [setMoreOpen],
  );
  const setGroup = (filter: Filter) => {
    setRouteParams({ group: filter === 'all' ? null : filter, provider: null });
  };

  const load = useCallback(
    (dashboardOnly = false) => {
      if (document.hidden && !readOnly) return Promise.resolve();
      loadId.current += 1;
      const requestId = loadId.current;
      const requestedAt = Date.now();
      return Promise.all([
        api<Dashboard | Unchanged>(
          `/dashboard?demo=${demo}${dashboardToken.current ? `&since=${dashboardToken.current}` : ''}`,
        ),
        // Health also carries plugin state; a failure here must not hide the dashboard.
        dashboardOnly
          ? null
          : api<Health | Unchanged>(sincePath('/health', auxTokens.current.health)).catch(
              () => null,
            ),
        dashboardOnly
          ? null
          : api<Tool[] | Unchanged>(sincePath('/toolbox', auxTokens.current.toolbox)).catch(
              () => null,
            ),
        dashboardOnly
          ? null
          : api<CollectionNode[] | Unchanged>(
              sincePath(`/nodes?demo=${demo}`, auxTokens.current.nodes),
            ).catch(() => null),
      ])
        .then(([next, status, toolbox, machines]) => {
          if (requestId !== loadId.current) return;
          followLoaded.current = true;
          const patch: Partial<LiveSnapshot> = { error: null, needsToken: false, loading: false };
          if (changed(next)) {
            dashboardToken.current = next.token;
            latestCollecting.current = next.collecting ?? [];
            finishCollections(latestCollecting.current);
            patch.data = next;
          }
          if (!dashboardOnly) {
            lastAuxLoad.current = requestedAt;
            if (!status || changed(status)) {
              patch.health = status;
              auxTokens.current.health = status ? tokenOf(status) : undefined;
            }
          }
          if (changed(toolbox)) {
            auxTokens.current.toolbox = tokenOf(toolbox);
            patch.tools = toolbox;
            patch.toolsPending = undefined;
          } else if (!dashboardOnly && !toolbox && live.getSnapshot().toolsPending) {
            patch.toolsPending = 'failed';
          }
          if (changed(machines)) {
            auxTokens.current.nodes = tokenOf(machines);
            patch.nodes = machines;
          }
          publish(patch);
          // Driver descriptions do not change while the service runs; fetch them once.
          if ((!document.hidden || readOnly) && !driversLoaded.current) {
            driversLoaded.current = true;
            api<DriverInfo[]>('/drivers')
              .then(setDrivers)
              .catch(() => {
                driversLoaded.current = false;
              });
          }
          return true;
        })
        .catch((reason) => {
          if (requestId !== loadId.current) return;
          publish({
            needsToken: reason instanceof ApiError && reason.status === 401,
            error: errorText(reason, 'error.service'),
            loading: false,
          });
          return false;
        });
    },
    [demo, live, publish, readOnly],
  );
  useEffect(
    () => () => {
      loadId.current += 1;
      activePoll.current = null;
    },
    [load],
  );
  const poll = useCallback(() => {
    if (
      followUntil &&
      (Date.now() >= followUntil ||
        (followLoaded.current &&
          !latestCollecting.current.some(
            (id) => followSources.current === null || followSources.current.includes(id),
          )))
    ) {
      setFollowUntil(0);
      return;
    }
    // Give slow replies time to finish, but let polling recover from a stalled tunnel.
    const startedAt = Date.now();
    if (activePoll.current && startedAt - activePoll.current.startedAt < 10000) return;
    const pending = load(!!followUntil && startedAt - lastAuxLoad.current < cadence);
    activePoll.current = { startedAt, promise: pending };
    return pending.finally(() => {
      if (activePoll.current?.promise === pending) activePoll.current = null;
    });
  }, [load, followUntil, cadence]);
  useVisibleInterval(poll, followUntil ? 1000 : cadence);
  useHeartbeat();
  const followCollection = useCallback((sourceIds: string[] | null = null) => {
    followSources.current = sourceIds;
    followLoaded.current = false;
    // A poll started before this action cannot tell us whether its collection finished.
    loadId.current += 1;
    activePoll.current = null;
    setFollowUntil(Date.now() + 60000);
  }, []);
  useEffect(
    () =>
      onSourcesAdded((ids) => {
        followCollection(ids);
        void load();
        // How each reading went is on its own row.
        notify(t('find.added', { count: ids.length }), 'info');
      }),
    [followCollection, load, notify],
  );
  const refreshError = useRef('');
  async function refresh(sourceId?: string) {
    setRefreshing(true);
    // What the last try said no longer holds.
    const last = refreshError.current;
    refreshError.current = '';
    setToasts((items) => items.filter((item) => item.text !== last));
    const failed = (text: string) => {
      refreshError.current = text;
      notify(text, 'error');
    };
    try {
      if (readOnly) {
        await Promise.all([load(), reloadPage()]);
      } else if (demo) {
        const [loaded, page] = await Promise.all([load(), reloadPage()]);
        if (loaded !== false && page) notify(t('toast.demoReloaded'));
        else failed(t('error.refresh'));
      } else {
        const result = await api<{ status: string }>(
          '/refresh',
          sourceId ? { source_id: sourceId } : {},
        );
        followCollection(sourceId ? [sourceId] : null);
        notify(
          t(
            result.status === 'running'
              ? 'toast.collecting'
              : result.status === 'idle'
                ? 'toast.nothingToCollect'
                : 'toast.collectStarted',
          ),
        );
      }
    } catch (reason) {
      failed(errorText(reason, 'error.refresh'));
    } finally {
      // The open page's own reads are of the service's records: none of them asks a cluster.
      if (!readOnly && !demo) await reloadPage();
      setRefreshing(false);
    }
  }
  async function mutate<T>(path: string, body: unknown, method = 'POST'): Promise<T> {
    setBusy(true);
    try {
      const result = await api<T>(path, body, method);
      await load();
      return result;
    } finally {
      setBusy(false);
    }
  }
  async function updateTool(id: string, body: unknown): Promise<Tool> {
    const saved = await api<Tool>(`/toolbox/${encodeURIComponent(id)}`, body, 'PUT');
    live.update({ tools: live.getSnapshot().tools.map((tool) => (tool.id === id ? saved : tool)) });
    return saved;
  }
  const blockedAction = () => {
    if (readOnly) {
      notify(t('viewer.noChanges'));
      return true;
    }
    // The refusal carries its own way out.
    if (demo)
      notify(t('toast.demoReadOnly'), 'info', { label: t('banner.demoOff'), run: toggleDemo });
    return demo;
  };
  async function readAutomatically(items: Instance[]) {
    if (blockedAction()) return;
    try {
      for (const item of items)
        // The service takes a whole machine: what it listed, with the one thing changed.
        await mutate(
          `/instances/${encodeURIComponent(item.id)}`,
          {
            platform: item.platform,
            name: item.name,
            external_id: item.external_id,
            host: item.host,
            port: item.port,
            username: item.username,
            identity_file: item.identity_file,
            existing_alias: item.existing_alias,
            gpu_count: item.gpu_count,
            gpu_type: item.gpu_type,
            hourly_cost: item.hourly_cost,
            currency: item.currency,
            monitoring: true,
          },
          'PUT',
        );
      notify(t('toast.readingOn'));
    } catch (reason) {
      notify(errorText(reason, 'error.save'), 'error');
    }
  }
  async function showSSH() {
    if (blockedAction()) return;
    try {
      setModal({
        kind: 'ssh',
        data: remote
          ? {
              config: clientSSHConfig(data?.instances ?? []),
              path: t('ssh.downloadPath'),
              installed: false,
            }
          : await api<SSHConfig>('/ssh/config'),
      });
    } catch (reason) {
      notify(errorText(reason, 'error.sshConfig'), 'error');
    }
  }
  const configure = (source?: Source, preset?: SourcePreset) => {
    if (!blockedAction()) setModal({ kind: 'source', source, preset });
  };
  const sourceInFlight = useSourceInFlight();
  async function pauseSource(source: Source) {
    if (blockedAction()) return;
    try {
      await setSourcePaused(source, source.enabled);
      await load();
      notify(t(source.enabled ? 'sources.paused' : 'sources.resumed'), 'ok', {
        label: t('layer.undo'),
        undo: true,
        about: source.id,
        run: () => {
          void setSourcePaused(source, !source.enabled)
            .then(async () => void (await load()))
            .catch((reason) => notify(errorText(reason, 'error.service'), 'error'));
        },
      });
    } catch (reason) {
      notify(errorText(reason, 'error.service'), 'error');
    }
  }
  async function collect(source: Source) {
    try {
      if (
        blockedAction() ||
        data?.collecting?.includes(source.id) ||
        !(await collectSource(source))
      )
        return;
      followCollection([source.id]);
      notify(
        t('toast.collectSource', { name: `${source.name} · ${source.username || source.driver}` }),
      );
    } catch (reason) {
      notify(errorText(reason, 'error.refresh'), 'error');
    }
  }
  const addInstance = () => {
    if (!blockedAction()) setModal({ kind: 'instance' });
  };
  const copy = useCallback<import('./copy').Copy>(
    (text, options) => createCopy(demo, notify)(text, options),
    [demo, notify],
  );
  async function backup() {
    try {
      const result = await mutate<{ path: string }>('/backup', {});
      notify(t(remote ? 'toast.backupRemote' : 'toast.backup', { path: result.path }));
    } catch (reason) {
      notify(errorText(reason, 'error.backup'), 'error');
    }
  }
  const toggleDemo = () => {
    if (readOnly) return;
    const url = new URL(window.location.href);
    if (demo) url.searchParams.delete('demo');
    else url.searchParams.set('demo', 'true');
    window.history.replaceState(null, '', url);
    showData(!demo);
    setRouteParams(
      Object.fromEntries(
        [...formKeys, ...detailKeys, 'group', 'provider', 'q'].map((key) => [key, null]),
      ),
    );
  };

  const groups = useMemo(
    () => (data ? groupsOf(data) : []),
    // Labels are recomputed with the data; the locale does not affect them.
    [data],
  );
  const attention = data?.attention ?? [];
  // A source opens as the pane beside the list (a sheet on phones), like a job.
  const diagnose = (source: Source) =>
    setModal({ kind: 'diagnosis', sourceId: source.id, reading: true });
  const openAttention = (item: Attention) => {
    if (item.action === 'diagnose') {
      const source = data?.sources.find((source) => source.id === item.subject.id);
      if (source) diagnose(source);
    } else if (item.action === 'instance') {
      const instance = data?.instances.find((instance) => instance.id === item.subject.id);
      if (instance) setDetail({ kind: 'instance', item: instance });
    } else if (item.action === 'notify')
      window.location.assign(
        `${routeHash('notify')}?channel=${encodeURIComponent(item.key.split(':').at(-1)!)}`,
      );
    else if (item.action === 'toolbox') navigate('toolbox');
    else setHealthOpen(true);
  };
  /** Dismiss (until it changes), snooze or restore an attention item. */
  const muteAttention = async (
    item: Attention,
    action: 'acknowledge' | 'snooze' | 'clear',
    until?: '1h' | 'tomorrow',
  ) => {
    if (demo) {
      const at = new Date();
      const end = new Date(at);
      if (until === '1h') end.setHours(end.getHours() + 1);
      else end.setHours(24, 0, 0, 0);
      setLocal((current) => ({
        demo: true,
        muted: {
          ...(current.demo ? current.muted : {}),
          [item.key]:
            action === 'clear'
              ? null
              : {
                  state: action === 'snooze' ? 'snoozed' : 'acknowledged',
                  at: at.toISOString(),
                  until: action === 'snooze' ? end.toISOString() : null,
                },
        },
      }));
      return;
    }
    try {
      await api(
        `/attention/${encodeURIComponent(item.key)}`,
        { action, until, ...(action === 'clear' ? {} : { fingerprint: item.fingerprint }) },
        'PUT',
      );
    } finally {
      await load();
    }
  };
  const healthState = computeHealth(data, health, error, needsToken, demo, nodes);
  // An installed app shows on its icon how many items need attention, while it is open to know.
  const badge = demo ? 0 : healthState.count;
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return;
    const show = (count: number) => void navigator.setAppBadge(count).catch(() => undefined);
    const clear = () => show(0);
    show(badge);
    window.addEventListener('pagehide', clear);
    return () => window.removeEventListener('pagehide', clear);
  }, [badge]);
  // Nothing connected yet: there is nothing to collect.
  const canRefresh =
    dataPages.includes(page) &&
    !needsToken &&
    (demo || !!error || !data || data.sources.length + data.instances.length > 0);
  useShortcuts({
    togglePalette: () => {
      // Signing in comes first; the palette would have nothing to offer.
      if (needsToken) return;
      setShortcutsOpen(false);
      setPaletteOpen((open) => !open);
    },
    focusSearch: () => {
      const field = searchRef.current;
      if (!field?.isConnected || !field.getClientRects().length) return false;
      field.focus();
      field.select();
      return true;
    },
    openHelp: () => setShortcutsOpen(true),
    refresh: () => {
      if (canRefresh && !refreshing) void refresh();
    },
    toggleSidebar: () => {
      if (window.matchMedia(desktopSidebarMedia).matches) toggleCollapsed();
    },
    navigate: (next) => {
      navigate(next);
      // Also when only filters change (G J on a filtered Jobs page): to the heading.
      window.setTimeout(() => focusReadingTarget());
    },
  });
  const plugin: PluginProps = {
    request: api,
    demo,
    readOnly,
    remote,
    locale,
    page,
    health,
    navigate,
  };
  const activePluginPage = pluginPages.find((item) => item.id === page);

  const actions = useStableActions<import('./pages/shared').CtxActions>({
    setGroup,
    setQuery,
    openAttention,
    muteAttention,
    diagnose,
    readAutomatically,
    changeLocale,
    navigate,
    reload: async () => void (await load()),
    updateTool,
    configure,
    collect,
    collectSource: collect,
    testSource: (source) => {
      if (blockedAction() || data?.collecting?.includes(source.id)) return Promise.resolve();
      return testSource(source.id);
    },
    pauseSource,
    addInstance,
    showSSH,
    openJob: (item) => setDetail({ kind: 'job', item }),
    openEvent: (event) => {
      setSelectedEvent({ demo, event });
      // Stepping from one event to the next adds no Back stop.
      openLayer(detailValues({ event: String(event.id) }), !!eventId);
    },
    openArray: (item) => setDetail({ kind: 'array', item }),
    openInstance: (item) => setDetail({ kind: 'instance', item }),
    copy,
    notify,
    backup,
    toggleDemo,
  });
  const context: Omit<Ctx, 'data'> = {
    ...actions,
    actions,
    groups,
    demo,
    remote,
    readOnly,
    serverName,
    disconnected: !!error && !needsToken,
    busy,
    group,
    query,
    searchRef,
    attention,
    health,
    locale,
    pendingLocale,
    plugin,
    webPlugins: plugins,
    drivers,
    nodes,
    tools,
    toolsPending,
    sourceInFlight,
  };
  const ctx: Ctx | null = data ? { ...context, data } : null;

  return (
    <CopyContext value={copy}>
      <div className="app-shell" onClickCapture={openRowInTab} onKeyDownCapture={openRowInTab}>
        <Frame
          ctx={context}
          data={data}
          page={missing ? '' : page}
          moreOpen={moreOpen}
          setMoreOpen={setMoreOpen}
          healthOpen={healthOpen}
          setHealthOpen={setHealthOpen}
          healthState={healthState}
          error={error}
          needsToken={needsToken}
          refreshing={refreshing}
          refresh={refresh}
          collapsed={collapsed}
          toggleCollapsed={toggleCollapsed}
          openPalette={() => setPaletteOpen(true)}
        >
          <main
            className={`content page-${missing ? 'missing' : page}`}
            tabIndex={-1}
            aria-busy={loading || refreshing}
          >
            <PageBoundary page={page}>
              {needsToken ? (
                <TokenGate
                  where={where({ remote, serverName })}
                  rejected={sessionRejected()}
                  onSave={async (value) => {
                    const session = await api<{ token: string }>('/session', { token: value });
                    setToken(session.token);
                    live.update({ loading: true });
                    await load();
                  }}
                />
              ) : missing ? (
                <MissingPage />
              ) : activePluginPage ? (
                activePluginPage.render(plugin)
              ) : !ctx ? (
                loading && <Loading />
              ) : (
                <Routes page={page} ctx={ctx} compat={params.has('compat')} />
              )}
            </PageBoundary>
          </main>
        </Frame>
        <Toasts items={toasts} dismiss={dismissToast} announcement={announcement} />
        {paletteOpen && (
          <Suspense
            fallback={<EarlyField typedRef={typedRef} close={() => setPaletteOpen(false)} />}
          >
            <Palette
              typedRef={typedRef}
              ctx={{ ...context, data }}
              page={page}
              refresh={canRefresh ? () => void refresh() : undefined}
              openShortcuts={() => setShortcutsOpen(true)}
              sidebar={
                window.matchMedia(desktopSidebarMedia).matches
                  ? { collapsed, toggle: toggleCollapsed }
                  : undefined
              }
              close={() => setPaletteOpen(false)}
            />
          </Suspense>
        )}
        {shortcutsOpen && (
          <Suspense fallback={null}>
            <Shortcuts close={() => setShortcutsOpen(false)} />
          </Suspense>
        )}
        {(modal || detailId || healthOpen) && (
          <Suspense fallback={null}>
            <Layers
              ctx={{ ...context, data }}
              modal={modal}
              setModal={setModal}
              editedFrom={editedFrom}
              detail={detail}
              detailId={detailId}
              closeDetail={closeDetail}
              eventId={eventId}
              eventLoad={eventLoad}
              healthOpen={healthOpen}
              setHealthOpen={setHealthOpen}
              healthState={healthState}
              needsToken={needsToken}
              refreshing={refreshing}
              refresh={refresh}
              mutate={mutate}
              followCollection={followCollection}
            />
          </Suspense>
        )}
      </div>
    </CopyContext>
  );
}
