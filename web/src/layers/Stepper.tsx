import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { t } from '../i18n';
import { detailValues, replaceLayer } from './routes';
import { findSteps } from './step';
import { showRow } from '../focusPlace';
import type { DetailAt } from './step';

let stepped = false;

/** Rows change without the pane: a poll, a group that unfolds, a page that loads late. */
function watchRows(notify: () => void) {
  const observer = new MutationObserver(notify);
  const main = document.querySelector('main');
  if (main)
    observer.observe(main, {
      childList: true,
      subtree: true,
      attributeFilter: ['data-detail-id', 'data-detail-members'],
    });
  return () => observer.disconnect();
}

/** "3 of 62" between previous and next, in a pane opened from a list. */
export function Stepper({ at, siblings }: { at: DetailAt; siblings?: DetailAt[] }) {
  const position = useSyncExternalStore(watchRows, () => {
    const { steps, index } = findSteps(at, siblings);
    return index < 0 || steps.length < 2 ? '' : `${index + 1}/${steps.length}`;
  });
  useEffect(() => {
    if (!stepped) return;
    stepped = false;
    const { steps, index } = findSteps(at, siblings);
    const row = steps[index]?.row;
    for (let box = row?.closest('details'); box; box = box.parentElement?.closest('details'))
      box.open = true;
    if (row) showRow(row);
  });
  useLayoutEffect(() => {
    const held = document.activeElement as HTMLButtonElement;
    // At the end of the list the button just used is disabled: the other one takes the focus.
    if (held.dataset.step && held.disabled)
      held.parentElement!.querySelector<HTMLElement>('[data-step]:enabled')?.focus();
    // What held the focus may have gone with the previous job (an element's row in its array).
    else if (held === document.body) document.getElementById('detail-title')?.focus();
  }, [at.key, at.id]);
  if (!position) return null;
  const [now, total] = position.split('/').map(Number);
  function step(direction: number) {
    const { steps, index } = findSteps(at, siblings);
    const next = steps[index + direction];
    if (!next) return;
    stepped = true;
    // An event is opened by its row, which holds the record the pane shows.
    if (next.key === 'event') next.row!.click();
    else replaceLayer(detailValues({ [next.key]: next.id }));
  }
  const button = (direction: number) => {
    const Icon = direction < 0 ? ChevronLeft : ChevronRight;
    const label = t(direction < 0 ? 'step.previous' : 'step.next');
    return (
      <button
        type="button"
        className="icon-button"
        data-step={direction}
        aria-label={label}
        title={label}
        aria-keyshortcuts={direction < 0 ? 'k' : 'j'}
        disabled={direction < 0 ? now === 1 : now === total}
        onClick={() => step(direction)}
      >
        <Icon size={16} />
      </button>
    );
  };
  return (
    // Not .toolbar-end: on a phone that takes a line of its own.
    <span style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
      {button(-1)}
      <span className="result-count" aria-live="polite" aria-atomic="true">
        {t('step.position', { at: now, total })}
      </span>
      {button(1)}
    </span>
  );
}
