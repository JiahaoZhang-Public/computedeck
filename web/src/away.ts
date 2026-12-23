import { useCallback, useSyncExternalStore } from 'react';
import type { DeckEvent } from './types';
import { useVisibleInterval } from './useVisibleInterval';

const KEY = 'computedeck.lastHere';
/** Kept for the tab, so that a reload does not lose a summary nobody has closed. */
const SINCE = 'computedeck.awaySince';
/** Shorter breaks are the same visit. */
const AWAY = 60 * 60_000;

let since: string | null | undefined;
const listeners = new Set<() => void>();
function read() {
  if (since === undefined)
    try {
      since = sessionStorage.getItem(SINCE);
    } catch {
      since = null;
    }
  return since;
}
function set(value: string | null) {
  since = value;
  try {
    if (value) sessionStorage.setItem(SINCE, value);
    else sessionStorage.removeItem(SINCE);
  } catch {
    // Without storage the summary lasts until the next reload.
  }
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Note that somebody is looking, on any page; a long pause before this is an absence. */
export function useHeartbeat() {
  const beat = useCallback(() => {
    try {
      const last = Date.parse(localStorage.getItem(KEY) ?? '');
      if (Date.now() - last >= AWAY) set(new Date(last).toISOString());
      localStorage.setItem(KEY, new Date().toISOString());
    } catch {
      // Without storage there is no last visit to compare with.
    }
  }, []);
  useVisibleInterval(beat, 60_000);
}

/** When the last visit ended, until this is closed; null within one visit. */
export const useAwaySince = () => useSyncExternalStore(subscribe, read, () => null);
export const closeAway = () => set(null);

export interface AwayCounts {
  failed: number;
  completed: number;
  started: number;
}

/** Job events by how they went. Cancelled and unknown endings are neither. */
export function countEvents(events: DeckEvent[]): AwayCounts {
  const counts = { failed: 0, completed: 0, started: 0 };
  for (const { type, data, group } of events) {
    if (type === 'job.started') counts.started += group?.count ?? 1;
    if (type === 'job.failed') counts.failed += group?.count ?? 1;
    if (type !== 'job.finished') continue;
    // An ending whose failure was already reported as its own event is not another failure.
    counts.failed -= group ? (group.announced ?? 0) : data.failure_announced ? 1 : 0;
    const outcomes = group?.outcomes ?? { [data.outcome ?? 'unknown']: group?.count ?? 1 };
    for (const [outcome, count] of Object.entries(outcomes)) {
      if (outcome === 'completed') counts.completed += count;
      else if (outcome !== 'cancelled' && outcome !== 'unknown') counts.failed += count;
    }
  }
  return counts;
}
