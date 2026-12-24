import { useCallback, useSyncExternalStore } from 'react';
import { useVisibleInterval } from './useVisibleInterval';

const KEY = 'computedeck.lastHere';
/** Kept for the tab, so that a reload does not forget how long the reader was away. */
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
function set(value: string) {
  since = value;
  try {
    sessionStorage.setItem(SINCE, value);
  } catch {
    // Without storage it lasts until the next reload.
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

/** When the last visit ended; null within one visit. */
export const useAwaySince = () => useSyncExternalStore(subscribe, read, () => null);
