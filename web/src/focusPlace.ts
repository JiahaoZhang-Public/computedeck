/** Keeping the reader's place where the browser cannot: a list that loads late, a closed pane. */
import { useEffect, useRef, useState } from 'react';

type Place = { y: number; row?: string };
/** By history entry, so only Back and Forward find a place: a new visit starts at the top. */
const places = new Map<string, Place>();

/** Remembers the scroll position and the focused `data-place` row; restores them when `ready`. */
export function usePlace(ready: boolean) {
  const [{ entry, saved }] = useState(() => {
    let entry: string = window.history.state?.place;
    if (!entry) {
      entry = `${Date.now()}-${places.size}`;
      window.history.replaceState({ ...window.history.state, place: entry }, '');
    }
    return { entry, saved: places.get(entry) };
  });
  useEffect(() => {
    const note = () => {
      // Leaving scrolls to the top while this list is still shown: that is not the place.
      if (window.history.state?.place !== entry) return;
      places.set(entry, {
        y: window.scrollY,
        row: document.activeElement?.closest<HTMLElement>('[data-place]')?.dataset.place,
      });
    };
    window.addEventListener('scroll', note);
    window.addEventListener('focusin', note);
    return () => {
      window.removeEventListener('scroll', note);
      window.removeEventListener('focusin', note);
    };
  }, [entry]);
  const restored = useRef(false);
  useEffect(() => {
    if (!ready || restored.current) return;
    restored.current = true;
    // Not once the reader has moved on: only the page itself or its heading may hold the focus.
    if (!saved || !document.activeElement?.matches('body, h1')) return;
    window.scrollTo(0, saved.y);
    if (saved.row)
      document
        .querySelector<HTMLElement>(`[data-place="${saved.row}"]`)
        ?.focus({ preventScroll: true });
  }, [ready, saved]);
}

/** Scrolls as little as shows the row, clear of the bar that stays at the top. */
export function showRow(row: Element) {
  row.scrollIntoView?.({ block: 'nearest' });
  const bar = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
  const under = bar - row.getBoundingClientRect().top;
  if (under > 0) window.scrollBy(0, -under);
}

/**
 * Closing a pane goes back in history, and the browser then scrolls to where the list was when
 * the pane opened. Stay where the list is now instead, with the focused row in view.
 */
export function holdScroll() {
  const y = window.scrollY;
  window.setTimeout(() => {
    window.scrollTo(0, y);
    const row = document.activeElement;
    if (row?.closest('main')) showRow(row);
  });
}
