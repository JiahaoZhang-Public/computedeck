import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { phoneMedia } from '../breakpoints';

const handle = '.sheet-grabber, .drawer-header, .modal-header, .touch-popover h2, .more-sheet h2';
const controls = 'button, a, input, select, textarea, label, summary';

/**
 * A phone's bottom sheet follows a finger that pulls its grabber or header down, and closes
 * when pulled far enough or flicked. Everywhere else a drag scrolls, as usual.
 */
export function useSheetDrag(
  ref: RefObject<HTMLElement | null>,
  close: () => void,
  enabled: boolean,
) {
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    const sheet = ref.current;
    if (!sheet || !enabled) return;
    let drag: { id: number; from: number; y: number; at: number; speed: number } | null = null;
    let timer = 0;
    const rest = () => {
      drag = null;
      sheet.style.transition = 'translate var(--dur-base) ease-out';
      sheet.style.translate = '';
    };
    const down = (event: PointerEvent) => {
      const target = event.target as Element;
      if (
        !event.isPrimary ||
        event.button !== 0 ||
        sheet.scrollTop > 0 ||
        !window.matchMedia(phoneMedia).matches ||
        !target.closest(handle) ||
        target.closest(controls)
      )
        return;
      const y = event.clientY;
      drag = { id: event.pointerId, from: y, y, at: event.timeStamp, speed: 0 };
      sheet.setPointerCapture?.(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      drag.speed = (event.clientY - drag.y) / Math.max(1, event.timeStamp - drag.at);
      drag.y = event.clientY;
      drag.at = event.timeStamp;
      sheet.style.transition = 'none';
      sheet.style.translate = `0 ${Math.max(0, drag.y - drag.from)}px`;
    };
    const up = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      const pulled = event.clientY - drag.from;
      // A flick is fast when it lifts, not merely at some moment before resting.
      const flicked = pulled > 20 && drag.speed > 0.5 && event.timeStamp - drag.at < 100;
      if (pulled <= 80 && !flicked) return rest();
      drag = null;
      latest.current();
      // A sheet that stays open after all comes back.
      timer = window.setTimeout(rest, 300);
    };
    const cancel = (event: PointerEvent) => {
      if (drag?.id === event.pointerId) rest();
    };
    sheet.addEventListener('pointerdown', down);
    sheet.addEventListener('pointermove', move);
    sheet.addEventListener('pointerup', up);
    sheet.addEventListener('pointercancel', cancel);
    return () => {
      window.clearTimeout(timer);
      sheet.removeEventListener('pointerdown', down);
      sheet.removeEventListener('pointermove', move);
      sheet.removeEventListener('pointerup', up);
      sheet.removeEventListener('pointercancel', cancel);
    };
  }, [ref, enabled]);
}
