import { useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { showRow } from '../focusPlace';

/**
 * A panel opening or closing beside a list changes its width, and what stands above may wrap.
 * The row that was pressed stays where the eye is: give `ref` and `onClickCapture` to the
 * element around the list.
 */
export function useSteadyRow() {
  const [node, ref] = useState<HTMLElement | null>(null);
  const held = useRef<{ row: Element; top: number; until: number } | null>(null);
  useEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const at = held.current;
      if (!at?.row.isConnected || Date.now() > at.until) return;
      const moved = at.row.getBoundingClientRect().top - at.top;
      // From the top of the page, the filters above stay: the row is marked where it goes to.
      if (!window.scrollY && Math.abs(moved) < 160) showRow(at.row);
      else if (moved) window.scrollBy(0, moved);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  const onClickCapture = (event: MouseEvent) => {
    const row = (event.target as Element).closest('[data-detail-key], [data-attention], tr');
    // The panel's code may still be loading when its row is first pressed.
    held.current = row && {
      row,
      top: row.getBoundingClientRect().top,
      until: Date.now() + 2000,
    };
  };
  return { ref, onClickCapture };
}
