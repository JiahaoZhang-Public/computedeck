import type { SyntheticEvent } from 'react';
import { canonicalHash } from '../routes';
import { routeParams, routeUrl, setRouteParams } from '../useRouteParam';

export const detailKeys = [
  'job',
  'failure',
  'instance',
  'array',
  'event',
  'attention',
  'node',
  'source',
] as const;
export function detailValues(values: Record<string, string | null> = {}) {
  return { ...Object.fromEntries(detailKeys.map((key) => [key, null])), ...values };
}
/** ⌘ or Ctrl with a click or Enter opens a row in a tab of its own, as it does for a link. */
export function openRowInTab(event: SyntheticEvent) {
  const native = event.nativeEvent as MouseEvent | KeyboardEvent;
  if (!(native.metaKey || native.ctrlKey) || ('key' in native && native.key !== 'Enter')) return;
  let row = (event.target as Element).closest<HTMLElement>('[data-detail-id], a, button');
  // A table row whose name is the button names its subject on that button.
  if (row?.matches('tr')) row = row.querySelector<HTMLElement>('[data-detail-key]');
  const { detailKey, detailId } = row?.dataset ?? {};
  if (!detailKey || !detailId) return;
  event.preventDefault();
  event.stopPropagation();
  window.open(routeUrl(detailValues({ [detailKey]: detailId })), '_blank', 'noopener');
}
export function formKeys(params = routeParams()) {
  return ['add', 'edit', 'repair', 'step', ...(params.get('section') === 'ssh' ? ['section'] : [])];
}
// Only entries opened in this document are backed out of. Cold links close to their list.
const opened = new Set<string>();
export function openLayer(values: Record<string, string | null>, replace = false) {
  const before = window.location.hash;
  setRouteParams(values, !replace);
  if (!replace && before !== window.location.hash) {
    const state = { ...window.history.state, layerBase: before };
    window.history.replaceState(state, '', window.location.href);
    opened.add(state.layerBase);
  }
}
function normalizedHash(hash: string, without: string[] = []) {
  const params = routeParams(hash);
  for (const key of without) params.delete(key);
  const path = canonicalHash(hash).split('?')[0] || '#/overview';
  const query = params.toString();
  return path + (query ? `?${query}` : '');
}
export function closeLayer(keys: string[]) {
  // Closed on purpose: going back must not ask about what was typed. A form on the page under it
  // is not being closed, and keeps what it knows.
  for (const form of document.querySelectorAll<HTMLElement>('dialog form[data-edited]'))
    delete form.dataset.edited;
  const state = window.history.state;
  if (
    typeof state?.layerBase === 'string' &&
    opened.has(state.layerBase) &&
    normalizedHash(state.layerBase) === normalizedHash(window.location.hash, keys)
  )
    window.history.back();
  else setRouteParams(Object.fromEntries(keys.map((key) => [key, null])));
}
/** A node's panel: over a job it can be backed out of; from node to node it adds no Back stop. */
export function openNode(id: string) {
  openLayer(detailValues({ node: id }), routeParams().has('node'));
}
export function replaceLayer(values: Record<string, string | null>) {
  const state = window.history.state;
  setRouteParams(values);
  window.history.replaceState(state, '', window.location.href);
}
