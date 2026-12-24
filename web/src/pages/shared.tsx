import { useClock } from '../ui/clock';
import type { ToastAction } from '../layers/Toasts';
import type { RefObject } from 'react';
import { Search, X } from 'lucide-react';
import type {
  Attention,
  CollectionNode,
  Dashboard,
  DeckEvent,
  DriverInfo,
  Health,
  Instance,
  Job,
  Source,
  Tool,
} from '../types';
import type { SourcePreset } from '../forms';
import type { Group } from '../groups';
import { sourceList } from '../groups';
import type { Filter, Page } from '../routes';
import { routeHash } from '../routes';
import type { Locale } from '../i18n';
import { hasLayer } from '../layers/stack';
import { listRows } from '../shortcuts';
import { t } from '../i18n';
import type { PluginProps, WebPlugin } from '../plugins';
import { costThisRun, dateTime, money, runDuration, runningHours } from '../domain';
import type { JobArray } from '../domain';
import { Empty } from '../ui';

export type Ctx = {
  actions: CtxActions;
  data: Dashboard;
  groups: Group[];
  demo: boolean;
  readOnly?: boolean;
  remote: boolean;
  /** Display name of the service host in remote mode. */
  serverName: string;
  /** Last dashboard request failed. Retained jobs are only a snapshot. */
  disconnected?: boolean;
  busy: boolean;
  group: Filter;
  setGroup: (group: Filter) => void;
  query: string;
  setQuery: (query: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  attention: Attention[];
  openAttention: (item: Attention) => void;
  /** Dismiss until it changes, snooze, or restore; local to the page in example mode. */
  muteAttention: (
    item: Attention,
    action: 'acknowledge' | 'snooze' | 'clear',
    until?: '1h' | 'tomorrow',
  ) => Promise<void>;
  diagnose: (source: Source) => void;
  /** Save these machines, entered by hand, with automatic reading on. */
  readAutomatically: (items: Instance[]) => Promise<void>;
  health: Health | null;
  locale: Locale;
  pendingLocale?: Locale | null;
  changeLocale: (locale: Locale) => void;
  plugin: PluginProps;
  navigate: (page: Page, group?: Filter) => void;
  /** Web plugins whose server plugin is on (built in or loaded at run time). */
  webPlugins: WebPlugin[];
  /** Descriptions of the installed drivers. */
  drivers: DriverInfo[];
  /** Machines that collect sources for this service over SSH. */
  nodes: CollectionNode[];
  /** Fetch the dashboard, tools and machines again. */
  reload: () => Promise<void>;
  /** Plugins in the Toolbox, on or off. */
  tools: Tool[];
  /** Set until `tools` has arrived once: empty then means unknown, not none. */
  toolsPending?: 'loading' | 'failed';
  /** Switch a tool or save its settings; rejects with the server's message. */
  updateTool: (id: string, body: unknown) => Promise<Tool>;
  /** Open the source form: edit `source`, or add one, optionally of a driver, cluster or kind. */
  configure: (source?: Source, preset?: SourcePreset) => void;
  /** Collect one source now. */
  collect: (source: Source) => Promise<void>;
  collectSource: Ctx['collect'];
  testSource: (
    source: Source,
  ) => Promise<import('../ConnectionChecks').Diagnostic[] | undefined | void>;
  pauseSource: (source: Source) => Promise<void>;
  sourceInFlight: Readonly<Record<string, 'test' | 'collect'>>;
  addInstance: () => void;
  showSSH: () => void;
  openJob: (job: Job) => void;
  openEvent: (event: DeckEvent) => void;
  openArray: (array: JobArray) => void;
  openInstance: (item: Instance) => void;
  copy: import('../copy').Copy;
  notify: (text: string, tone?: 'ok' | 'error' | 'info', action?: ToastAction) => void;
  backup: () => Promise<void>;
  toggleDemo: () => void;
};

export type CtxActions = Pick<
  Ctx,
  | 'setGroup'
  | 'setQuery'
  | 'openAttention'
  | 'muteAttention'
  | 'diagnose'
  | 'readAutomatically'
  | 'changeLocale'
  | 'navigate'
  | 'reload'
  | 'updateTool'
  | 'configure'
  | 'collect'
  | 'collectSource'
  | 'testSource'
  | 'pauseSource'
  | 'addInstance'
  | 'showSSH'
  | 'openJob'
  | 'openEvent'
  | 'openArray'
  | 'openInstance'
  | 'copy'
  | 'notify'
  | 'backup'
  | 'toggleDemo'
>;

export function SearchBox({
  ctx,
  placeholder,
  maxLength,
}: {
  ctx: Ctx;
  placeholder: string;
  maxLength?: number;
}) {
  const { searchRef, query, setQuery } = ctx;
  return (
    <label className="search">
      <Search size={14} aria-hidden="true" />
      <input
        ref={searchRef}
        maxLength={maxLength}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // Down goes to the list below; Enter opens its row when only one is left.
          if (['ArrowDown', 'Enter'].includes(event.key) && !event.nativeEvent.isComposing) {
            const field = event.currentTarget;
            const rows = listRows().filter(
              (row) => field.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
            );
            if (!rows.length || (event.key === 'Enter' && rows.length > 1)) return;
            event.preventDefault();
            rows[0].focus();
            if (event.key === 'Enter') rows[0].click();
          }
          // "/" leads here: pressed again in the empty field, it is no search.
          if (event.key === '/' && !query) event.preventDefault();
          // Escape empties the field, then leaves it, so the page's keys work again. An open
          // pane or dialog closes first and the search stays as it is.
          if (event.key === 'Escape' && !hasLayer()) {
            if (!query) return event.currentTarget.blur();
            event.stopPropagation();
            setQuery('');
          }
        }}
        // One word in the field; what it searches is its name and tooltip.
        placeholder={t('search.placeholder')}
        aria-label={placeholder}
        title={placeholder}
      />
      {query ? (
        <button className="icon-button" aria-label={t('search.clear')} onClick={() => setQuery('')}>
          <X size={12} />
        </button>
      ) : (
        <kbd>/</kbd>
      )}
    </label>
  );
}

/** A real filter, not a view: one small chip in the toolbar ("All clusters", then each one). */
export function GroupFilter({
  ctx,
  options,
  allLabel,
}: {
  ctx: Ctx;
  options: Group[];
  allLabel: string;
}) {
  if (options.length < 2) return null;
  return (
    <select
      className="chip"
      aria-label={t('filter.byGroup')}
      value={ctx.group}
      onChange={(event) => ctx.setGroup(event.target.value)}
    >
      <option value="all">{allLabel}</option>
      {options.map((item) => (
        <option key={item.key} value={item.key}>
          {item.label}
        </option>
      ))}
    </select>
  );
}

/**
 * Shown instead of "No jobs" while cluster logins have no current job list. `partial`: other
 * logins in view do have one.
 */
export function JobsNotCollected({
  groups,
  missing,
  partial,
}: {
  groups: Group[];
  missing: Source[];
  partial: boolean;
}) {
  return (
    <Empty
      title={partial ? t('jobs.missing.titleSome') : t('jobs.missing.title')}
      text={t('jobs.missing.text', { sources: sourceList(groups, missing) })}
      action={
        <a className="link" href={routeHash('sources')}>
          {t('overview.manageSources')}
        </a>
      }
    />
  );
}

/** Restore the list's focus before its last expansion removes the controls. */
export function MoreJobs({
  list,
  limit,
  setLimit,
  total,
}: {
  list: RefObject<HTMLDivElement | null>;
  limit: number;
  setLimit: (next: number) => void;
  total: number;
}) {
  function show(next: number) {
    list.current?.focus({ preventScroll: true });
    setLimit(next);
  }
  return (
    <>
      <button type="button" className="button" onClick={() => show(limit + 50)}>
        {t('jobs.array.showMore', { count: Math.min(50, total - limit) })}
      </button>
      {total - limit > 50 && (
        <button type="button" className="button" onClick={() => show(Infinity)}>
          {t('jobs.array.showAll')}
        </button>
      )}
    </>
  );
}

/** The full estimate and its qualifications in the instance drawer. */
export function InstanceRunCost({ item, source }: { item: Instance; source?: Source }) {
  useClock();
  const run = runningHours(item, source);
  const cost = costThisRun(item, source);
  if (!run) return <>—</>;
  return (
    <>
      <span className="sub">
        {t(run.origin === 'provider' ? 'cost.runningFor' : 'cost.observedFor', {
          duration: runDuration(run.hours),
        })}
      </span>
      <span className="sub">
        {cost == null ? '—' : t('cost.estimate', { cost: money(cost, item.currency) })}
      </span>
      {run.asOf && <span className="sub">{t('cost.asOf', { time: dateTime(run.asOf) })}</span>}
      {cost != null && <span className="sub">{t('cost.excludes')}</span>}
    </>
  );
}

/** Scheduler-managed hosts remain inspectable, but are counted with their cluster. */
export function MachineNodeNote({ item }: { item: Instance }) {
  return item.same_node ? (
    <span className="sub">
      {t('instance.sameNode', { node: item.same_node.name, cluster: item.same_node.cluster_name })}
    </span>
  ) : null;
}
