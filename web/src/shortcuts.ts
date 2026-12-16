import { useEffect, useRef, useSyncExternalStore } from 'react';
import { goKeys } from './app/nav';
import { stepVisibleDetail } from './layers/routes';
import { fieldKey, hasLayer, hasModalLayer } from './layers/stack';
import type { CorePage } from './routes';
import { readKeyShortcuts, SHORTCUTS_EVENT } from './theme/preferences';

/** The modifier this device's keyboard uses for shortcuts: ⌘ on Apple devices, Ctrl elsewhere. */
export function modKey() {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
}
/** The palette's shortcut as one label: "⌘K" or "Ctrl K". */
export function paletteShortcut() {
  const key = modKey();
  return key === '⌘' ? `${key}K` : `${key} K`;
}

/** Whether one-key shortcuts are on for this device; follows the Settings switch. */
export function useKeyShortcuts() {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener(SHORTCUTS_EVENT, notify);
      return () => window.removeEventListener(SHORTCUTS_EVENT, notify);
    },
    readKeyShortcuts,
    () => true,
  );
}

export interface ShortcutActions {
  /** The palette is opening: keys typed now are meant for its field, not for the page. */
  suspended?: boolean;
  /** Cmd/Ctrl+K: open the palette, or close it when it is open. */
  togglePalette: () => void;
  /** "/": the page's own search field, when it has one. */
  focusSearch: () => boolean;
  openHelp: () => void;
  refresh: () => void;
  toggleSidebar: () => void;
  navigate: (page: CorePage) => void;
}

/** How long after G its second key still counts. */
const SEQUENCE_MS = 1500;

/** Rows a list opens with Enter, in reading order, leaving out the open pane's own lists. */
function listRows() {
  return [
    ...document.querySelectorAll<HTMLElement>(
      'main :is([data-detail-key], tr.clickable)[tabindex]',
    ),
  ].filter((row) => !row.closest('.drawer') && row.getClientRects().length > 0);
}
function stepRow(direction: number) {
  const rows = listRows();
  if (!rows.length) return false;
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = rows[at < 0 ? (direction > 0 ? 0 : rows.length - 1) : at + direction];
  if (next) {
    next.focus();
    next.scrollIntoView?.({ block: 'nearest' });
  }
  return true;
}

/**
 * The app's global keys. Cmd/Ctrl+K always works. Keys without a modifier are ignored while
 * typing, while a dialog is open, and when the viewer has switched them off.
 */
export function useShortcuts(actions: ShortcutActions) {
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  useEffect(() => {
    let awaiting = 0;
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const act = latest.current;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        act.togglePalette();
        return;
      }
      if (act.suspended || fieldKey(event) || hasModalLayer() || !readKeyShortcuts()) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      // Shift with a letter is another key; "?" itself needs Shift on most keyboards.
      if (event.shiftKey && /^[a-z]$/.test(key)) return;
      const sequence = awaiting && event.timeStamp - awaiting < SEQUENCE_MS;
      awaiting = 0;
      if (sequence && Object.hasOwn(goKeys, key)) act.navigate(goKeys[key]);
      else if (key === 'g') {
        awaiting = event.timeStamp || 1;
        return;
      } else if (key === '/') {
        if (!act.focusSearch()) act.togglePalette();
      } else if (key === '?') act.openHelp();
      else if (key === 'r') act.refresh();
      else if (key === '[') act.toggleSidebar();
      else if (key === 'j' || key === 'k') {
        const direction = key === 'j' ? 1 : -1;
        // With a pane open the keys step what it shows, as they do inside the pane.
        if (document.querySelector('.context-panel')) stepVisibleDetail(direction);
        else if (hasLayer() || !stepRow(direction)) return;
      } else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
}
