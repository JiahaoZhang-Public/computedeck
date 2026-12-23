import { canonicalHash, useHash } from './routes';

export function routeParams(hash = window.location.hash) {
  return new URLSearchParams(canonicalHash(hash).split('?')[1] ?? '');
}

/** This address with other view state; the connection and example-mode query stays untouched. */
export function routeUrl(values: Record<string, string | null>) {
  const url = new URL(window.location.href);
  const params = routeParams(url.hash);
  for (const [name, value] of Object.entries(values)) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  const path = canonicalHash(url.hash).split('?')[0] || '#/overview';
  const query = params.toString();
  url.hash = canonicalHash(path + (query ? `?${query}` : ''));
  return url;
}
/** Update only view state. */
export function setRouteParams(values: Record<string, string | null>, push = false) {
  const before = window.location.href;
  const url = routeUrl(values);
  if (url.href === before) return;
  if (push) window.history.pushState({ detail: true }, '', url);
  else window.history.replaceState(window.history.state, '', url);
  window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: before, newURL: url.href }));
}

export function useRouteParam(name: string, fallback = '') {
  const hash = useHash();
  const value = routeParams(hash).get(name) ?? fallback;
  return [
    value,
    (next: string) => setRouteParams({ [name]: next === fallback ? null : next }),
  ] as const;
}
