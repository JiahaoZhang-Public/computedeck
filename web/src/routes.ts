import { useSyncExternalStore } from 'react';

/** The host must enforce access independently of the viewer's presentation mode. */
export function readOnlyView() {
  return (
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('readonly') === '1'
  );
}

export const corePages = [
  'overview',
  'plan',
  'jobs',
  'activity',
  'resources',
  'cloud',
  'usage',
  'sources',
  'toolbox',
  'notify',
  'chat',
  'settings',
  'help',
] as const;
export type CorePage = (typeof corePages)[number];
/** Core pages plus any page id contributed by a plugin. */
export type Page = string;
/** 'all' or a group key (cluster id or cloud platform key). */
export type Filter = string;

/** Shared by core links, plugin links and incoming bookmarks. */
export const routeAliases: Readonly<Record<string, string>> = Object.freeze({
  clusters: 'resources',
  nodes: 'resources?tab=nodes',
  marketplace: 'toolbox?tab=market',
});

/** Keep unknown pages and parameters intact while resolving the built-in aliases. */
export function canonicalHash(hash: string): string {
  const [path, search = ''] = hash.replace(/^#\/?/, '').split('?');
  const alias = Object.hasOwn(routeAliases, path) ? routeAliases[path] : undefined;
  const [page, defaults = ''] = (alias ?? path).split('?');
  const params = new URLSearchParams(search);
  for (const [key, value] of new URLSearchParams(defaults)) params.set(key, value);
  const legacyNodes = page === 'resources' && params.has('nodes') && !params.has('tab');
  if (legacyNodes) params.set('tab', 'nodes');
  if (!alias && !legacyNodes) return hash;
  const query = params.toString();
  return `#/${page}${query ? `?${query}` : ''}`;
}

type MoveGuard = (event: PopStateEvent | HashChangeEvent) => void;
const guards = new Set<MoveGuard>();
/**
 * Hears of Back, and of an address typed or followed, before the app does. The listeners of a
 * window run in the order they were added, whatever their phase, so these are added on loading.
 */
export function guardMoves(guard: MoveGuard) {
  guards.add(guard);
  return () => void guards.delete(guard);
}
if (typeof window !== 'undefined')
  for (const name of ['popstate', 'hashchange'] as const)
    window.addEventListener(name, (event) => guards.forEach((guard) => guard(event)));

function subscribe(update: () => void) {
  const onChange = () => {
    const hash = canonicalHash(window.location.hash);
    if (hash !== window.location.hash) {
      // An alias must not add a Back stop or discard a detail entry's state.
      window.history.replaceState(window.history.state, '', hash);
    }
    update();
  };
  window.addEventListener('hashchange', onChange);
  window.addEventListener('popstate', onChange);
  onChange();
  return () => {
    window.removeEventListener('hashchange', onChange);
    window.removeEventListener('popstate', onChange);
  };
}

/** One snapshot for the page and its parameters, including changes during mount. */
export function useHash() {
  return useSyncExternalStore(
    subscribe,
    () => canonicalHash(window.location.hash),
    () => '',
  );
}

export function readRoute(
  knownPages: readonly string[],
  hash = window.location.hash,
): { page: Page; group: Filter } {
  const [path, search = ''] = canonicalHash(hash).replace(/^#\/?/, '').split('?');
  const page = knownPages.includes(path) ? path : 'overview';
  const params = new URLSearchParams(search);
  // `provider` is the parameter name used before groups were introduced.
  const group = params.get('group') ?? params.get('provider');
  return { page, group: group || 'all' };
}

/** A `#/…` address of a page that is not there: mistyped, or removed with what added it. */
export function missingPage(knownPages: readonly string[], hash: string) {
  const path = canonicalHash(hash)
    .split('?')[0]
    .replace(/^#\/|\/+$/g, '');
  return hash.startsWith('#/') && !!path && !knownPages.includes(path);
}

export function routeHash(page: Page, group: Filter = 'all') {
  const hash = canonicalHash(`#/${page}`);
  if (group === 'all') return hash;
  return `${hash}${hash.includes('?') ? '&' : '?'}group=${encodeURIComponent(group)}`;
}
