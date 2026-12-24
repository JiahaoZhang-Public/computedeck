import { captureOpener } from './stack';
import { routeParams } from '../useRouteParam';

export type DetailAt = { key: string; id: string };
type Step = DetailAt & { row?: HTMLElement };

/** The list last stepped through: the same job may be listed twice on one page. */
let origin: Element | null = null;

/** A folded row stands for its members (failed jobs); any other row for itself. */
function stepsOf(list: Element): Step[] {
  return [
    ...list.querySelectorAll<HTMLElement>('[data-detail-key], [data-detail-members]'),
  ].flatMap((row) => {
    const { detailKey: key, detailId: id, detailMembers: members } = row.dataset;
    if (!members) return [{ key: key!, id: id!, row }];
    return (JSON.parse(members) as string[]).map((id) => ({ key: 'failure', id, row }));
  });
}

/** A job is the same job whether a list calls it current or failed. */
const kind = (key: string) => (key === 'failure' ? 'job' : key);
const indexIn = (steps: Step[], at: DetailAt) =>
  steps.findIndex((step) => step.id === at.id && kind(step.key) === kind(at.key));

/**
 * The rows a list shows: those folded away count for nothing, except the one that is open. A
 * page that marks itself is stepped through whole, each of its jobs once, not card by card.
 */
function stepsAround(list: Element, at: DetailAt): Step[] {
  const page = list.closest('[data-step-all]');
  const steps = stepsOf(page ?? list).filter(
    (step) =>
      (step.id === at.id && kind(step.key) === kind(at.key)) ||
      !step.row?.closest('details:not([open]) > :not(summary)'),
  );
  return page ? steps.filter((step, index) => indexIn(steps, step) === index) : steps;
}

/** The row of the array whose pane led here: it stands for an element that no list shows. */
function arrayRow() {
  const id = routeParams(window.history.state?.layerBase ?? '').get('array');
  return [...document.querySelectorAll<HTMLElement>('main [data-detail-key="array"]')].find(
    (row) => row.dataset.detailId === id,
  );
}

/**
 * The page's list that the pane's subject was opened from, and where it stands there.
 * `siblings` stand in where no list shows it: the elements of an array, opened from its pane.
 */
export function findSteps(at: DetailAt, siblings: DetailAt[] = []) {
  const lists = [
    captureOpener()?.closest('main [data-detail-list]'),
    origin,
    ...document.querySelectorAll('main [data-detail-list]'),
  ];
  for (const list of lists) {
    if (!list?.isConnected) continue;
    const steps = stepsAround(list, at);
    const index = indexIn(steps, at);
    if (index >= 0) {
      origin = list;
      return { steps, index };
    }
  }
  const row = siblings.length ? arrayRow() : undefined;
  const steps: Step[] = siblings.map((step) => ({ ...step, row }));
  return { steps, index: indexIn(steps, at) };
}
