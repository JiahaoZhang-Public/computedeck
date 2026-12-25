import { useMemo, useSyncExternalStore } from 'react';
import type { Dashboard, FailedJob, Job, Source } from './types';
import type { Group } from './groups';
import { groupLabel } from './groups';
import { groupArrays, listedJobs } from './domain';
import { causeKind, causeText, failuresByName, schedulerId } from './failures';
import { isMine, jobReason, readerName } from './jobFacts';
import { findWord } from './pages/util';
import { t } from './i18n';
import { statusLabel } from './labels';

export type JobScope =
  | { kind: 'filter'; group: string; query: string; mine?: boolean }
  | { kind: 'prefix'; source: string; prefix: string }
  | { kind: 'selection'; members: [string, string][] };

export type JobView = {
  /** What its links name it by, which a rename keeps; one saved before there was one, its name. */
  id?: string;
  name: string;
  pinned: boolean;
  state: string;
  sort: string;
  scope: JobScope;
};

/** What was typed, word by word; an id may be typed as a row writes it. */
const searchWords = (query: string) =>
  query
    .toLowerCase()
    .replace(/(^|\s)#(?=\d)/g, '$1')
    .split(/\s+/)
    .filter(Boolean);

/** A job's account where a search asks for it: a row says it only then. */
export const soughtAccount = (query: string) => {
  const words = searchWords(query);
  return ({ account, name }: Pick<Job, 'account' | 'name'>) =>
    !!account &&
    words.some(
      (word) =>
        findWord(account.toLowerCase(), word) >= 0 && findWord(name.toLowerCase(), word) < 0,
    ) &&
    account;
};

/**
 * What a search finds among `known`. A word that is the whole id of one of them means that one
 * alone: 48200_3 is not 48200_30 as well.
 */
export function jobMatcher(query: string, groups: Group[], known: Job[]) {
  const words = searchWords(query);
  const ownId = (job: Job) => schedulerId(job)?.toLowerCase();
  const ids = new Set(words.length ? known.map(ownId) : []);
  const logins = groups.flatMap((group) => group.sources);
  return (job: Job) => {
    if (!words.length) return true;
    const driver = logins.find((source) => source.id === job.source_id)?.driver ?? '';
    const cause = causeKind(job, driver);
    const fields = [
      job.name,
      ownId(job),
      job.array_id,
      job.user,
      job.qos,
      job.partition,
      job.node,
      groupLabel(groups, job.cluster_id),
      job.account,
      job.gpu_type,
      // As the scheduler writes it, and as a row does.
      job.state,
      job.state === 'OUT_OF_MEMORY' && t('jobs.search.memory'),
      job.state === 'TIMEOUT' && t('jobs.search.timeout'),
      statusLabel(job.state),
      cause && causeText(job, driver),
      // Every ending the Failed list holds is found by that word, a time limit too.
      cause && cause !== 'cancelled' && `failed ${statusLabel('FAILED')}`,
      job.reason,
      jobReason(job, driver)?.label,
    ];
    const text = fields.filter(Boolean).join(' ').toLowerCase();
    return words.every((word) => (ids.has(word) ? ownId(job) === word : findWord(text, word) >= 0));
  };
}

/** How many were submitted: a run once, and failures of one name once, as the Jobs page lists them. */
export function countSubmitted(jobs: (Job | FailedJob)[]) {
  const ended = jobs.filter((job) => job.end) as FailedJob[];
  return groupArrays(jobs.filter((job) => !job.end)).length + failuresByName(ended).length;
}

/** A name prefix is local to a login. Only an explicit selection crosses login boundaries by ID. */
export function jobScope(scope: JobScope, groups: Group[], sources: Source[], known: Job[]) {
  if (scope.kind === 'filter') {
    const found = jobMatcher(scope.query, groups, known);
    const groupMatches = (id: string) => scope.group === 'all' || id === scope.group;
    // "Mine" means what it does on the page: where the logins do not say who reads, everything.
    const reader = scope.mine ? readerName(sources) : null;
    const owned = (job: Pick<Job, 'user' | 'cluster_id'>) =>
      !reader || isMine(job, reader, sources);
    return {
      // Somebody else's login going quiet takes nothing from the reader's own jobs.
      source: (source: Source) =>
        groupMatches(source.cluster_id) &&
        owned({ user: source.username ?? '', cluster_id: source.cluster_id }),
      job: (job: Job) => groupMatches(job.cluster_id) && owned(job) && found(job),
    };
  }
  if (scope.kind === 'prefix') {
    return {
      source: (source: Source) => source.id === scope.source,
      job: (job: Job) => job.source_id === scope.source && job.name.startsWith(scope.prefix),
    };
  }
  const bySource = new Map<string, Set<string>>();
  for (const [source, id] of scope.members) {
    const ids = bySource.get(source) ?? new Set<string>();
    ids.add(id);
    bySource.set(source, ids);
  }
  return {
    source: (source: Source) => bySource.has(source.id),
    job: (job: Job) => bySource.get(job.source_id)?.has(job.id) ?? false,
  };
}

/** Disabled and removed logins no longer appear in the service's list of stale sources. */
export function hasMissingLogin(scope: JobScope, enabledInView: Source[]) {
  if (!enabledInView.length) return true;
  if (scope.kind !== 'selection') return false;
  const ids = new Set(enabledInView.map((source) => source.id));
  return scope.members.some(([source]) => !ids.has(source));
}

export function missingMembers(scope: JobScope, jobs: Job[]) {
  if (scope.kind !== 'selection') return [];
  const listed = new Set(jobs.map((job) => JSON.stringify([job.source_id, job.id])));
  return scope.members.filter((pair) => !listed.has(JSON.stringify(pair)));
}

export function summarizeView(
  view: JobView,
  data: Dashboard,
  groups: Group[],
  listing = listedJobs(data),
) {
  const { jobs, stale } = listing;
  const known = [...jobs, ...(data.recent_failures ?? [])];
  const scope = jobScope(view.scope, groups, data.sources, known);
  const current = jobs.filter(scope.job);
  const recent = (data.recent_failures ?? []).filter(scope.job);
  // As the Jobs page lists them: a run is one, and stands with its running tasks if it has any.
  const running = new Set(data.summary.jobs.running_ids);
  const pending = new Set(data.summary.jobs.pending_ids);
  const rows = groupArrays(current.filter((job) => !stale.has(job.source_id)));
  const some = (row: (typeof rows)[number], ids: Set<string>) =>
    ('jobs' in row ? row.jobs : [row]).some((job) => ids.has(job.id));
  const covered = new Set(data.failure_history_sources ?? []);
  const sources = data.sources.filter(
    (source) => source.kind === 'cluster' && source.enabled && scope.source(source),
  );
  const missingLogin = hasMissingLogin(view.scope, sources);
  return {
    running: rows.filter((row) => some(row, running)).length,
    // As the page's "Queued" tab counts: a run with tasks running stands with what runs.
    pending: rows.filter((row) => some(row, pending) && !some(row, running)).length,
    failed: failuresByName(recent).length,
    unseen: missingMembers(view.scope, [...current, ...recent]).length,
    incomplete: missingLogin || sources.some((source) => stale.has(source.id)),
    failuresPartial: missingLogin || sources.some((source) => !covered.has(source.id)),
  };
}

export const viewKey = (view: JobView) => view.id ?? view.name;
export const newViewId = () => Date.now().toString(36);

/** The view a link names: by its key, else by the name an older link was made with. */
export function findView(views: JobView[], key: string) {
  return views.find((view) => viewKey(view) === key) ?? views.find((view) => view.name === key);
}

export function viewLink(view: JobView, state = view.state) {
  const params = new URLSearchParams({ view: viewKey(view) });
  if (state !== 'all') params.set('state', state);
  if (view.sort) params.set('sort', view.sort);
  return '#/jobs?' + params.toString();
}

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('computedeck:views', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('computedeck:views', refresh);
  };
}

function parseViews(raw: string | null): JobView[] {
  if (!raw) return [];
  try {
    const saved: JobView[] = JSON.parse(raw);
    return saved.filter(({ name, scope }) => {
      if (typeof name !== 'string' || !name) return false;
      if (scope.kind === 'selection')
        return (
          Array.isArray(scope.members) &&
          scope.members.every((pair) => Array.isArray(pair) && pair.length === 2)
        );
      if (scope.kind === 'prefix')
        return (
          typeof scope.source === 'string' && typeof scope.prefix === 'string' && !!scope.prefix
        );
      return (
        scope.kind === 'filter' &&
        typeof scope.group === 'string' &&
        typeof scope.query === 'string'
      );
    });
  } catch {
    return [];
  }
}

export function useJobViews({
  demo,
  remote,
  serverName,
}: {
  demo: boolean;
  remote: boolean;
  serverName: string;
}) {
  const key = 'computedeck.views.' + (demo ? 'demo' : remote ? 'remote.' + serverName : 'local');
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    () => null,
  );
  const views = useMemo(() => parseViews(raw), [raw]);
  function save(next: JobView[]) {
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return false;
    }
    window.dispatchEvent(new Event('computedeck:views'));
    return true;
  }
  return { views, save };
}
