import { useMemo, useSyncExternalStore } from 'react';
import type { Dashboard, Job, Source } from './types';
import type { Group } from './groups';
import { groupLabel } from './groups';
import { listedJobs } from './domain';
import { matches } from './pages/util';

export type JobScope =
  | { kind: 'filter'; group: string; query: string }
  | { kind: 'prefix'; source: string; prefix: string }
  | { kind: 'selection'; members: [string, string][] };

export type JobView = {
  name: string;
  pinned: boolean;
  state: string;
  sort: string;
  scope: JobScope;
};

export function matchesJobQuery(job: Job, query: string, groups: Group[]) {
  if (!query.trim()) return true;
  return matches(
    query,
    job.name,
    job.id,
    job.array_id,
    job.user,
    job.qos,
    job.partition,
    job.node,
    groupLabel(groups, job.cluster_id),
  );
}

/** A name prefix is local to a login. Only an explicit selection crosses login boundaries by ID. */
export function jobScope(scope: JobScope, groups: Group[]) {
  if (scope.kind === 'filter') {
    const groupMatches = (id: string) => scope.group === 'all' || id === scope.group;
    return {
      source: (source: Source) => groupMatches(source.cluster_id),
      job: (job: Job) => groupMatches(job.cluster_id) && matchesJobQuery(job, scope.query, groups),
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
  const scope = jobScope(view.scope, groups);
  const { jobs, stale } = listing;
  const current = jobs.filter(scope.job);
  const observed = current.filter((job) => !stale.has(job.source_id));
  const recent = (data.recent_failures ?? []).filter(scope.job);
  const active = new Set(observed.map((job) => job.id));
  const covered = new Set(data.failure_history_sources ?? []);
  const sources = data.sources.filter(
    (source) => source.kind === 'cluster' && source.enabled && scope.source(source),
  );
  const missingLogin = hasMissingLogin(view.scope, sources);
  return {
    running: data.summary.jobs.running_ids.filter((id) => active.has(id)).length,
    pending: data.summary.jobs.pending_ids.filter((id) => active.has(id)).length,
    failed: recent.length,
    lastKnown: current.length - observed.length,
    unseen: missingMembers(view.scope, [...current, ...recent]).length,
    incomplete: missingLogin || sources.some((source) => stale.has(source.id)),
    failuresPartial: missingLogin || sources.some((source) => !covered.has(source.id)),
  };
}

export function viewLink(view: JobView, state = view.state) {
  const params = new URLSearchParams({ view: view.name });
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
