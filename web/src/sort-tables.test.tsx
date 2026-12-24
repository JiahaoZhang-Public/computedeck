// @vitest-environment jsdom
// Sortable column headers: the order is in the link, reversible, and never the default's loss.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { api } from './api';
import { setLocale, t } from './i18n';
import { serverDemo } from './test-server';
import { routeParams } from './useRouteParam';
import type { Dashboard } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
let data: Dashboard;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  setLocale('en');
  data = serverDemo();
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      return [];
    });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(url: string) {
  window.history.replaceState(null, '', url);
  await act(async () => root.render(<App />));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}
async function follow(url: string) {
  await act(async () => {
    window.history.replaceState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}
const table = (selector: string) => container.querySelector<HTMLTableElement>(selector)!;
function header(selector: string, label: string) {
  return [...table(selector).tHead!.rows[0].cells].find((cell) => cell.textContent === label)!;
}
/** The text of every row's cell under the column headed `label`, top to bottom. */
function column(selector: string, label: string) {
  const index = header(selector, label).cellIndex;
  return [...table(selector).tBodies]
    .flatMap((body) => [...body.rows])
    .map((row) => row.cells[index].textContent ?? '');
}
async function press(selector: string, label: string) {
  await act(async () => header(selector, label).querySelector('button')!.click());
}
const marked = (selector: string) =>
  [...table(selector).querySelectorAll('th[aria-sort]')].map(
    (cell) => `${cell.textContent}: ${cell.getAttribute('aria-sort')}`,
  );
const jobRows = () => [...container.querySelectorAll<HTMLElement>('main .job-rows .item-open')];
const jobNames = () => jobRows().map((row) => row.querySelector('.item-name strong')!.textContent!);
/** The GPUs of the single jobs, as their rows say them, top to bottom. */
const jobGpus = () =>
  jobRows()
    .filter((row) => row.dataset.detailKey === 'job')
    .map((row) => Number(/(\d+) × /.exec(row.querySelector('.item-name small')!.textContent!)![1]));
const note = () => container.querySelector('.meta.toolbar')?.textContent;
const ascending = (values: number[]) => [...values].sort((a, b) => a - b);
/** Picks an entry of the list's menu. */
async function choose(label: string) {
  await act(async () => import('./layers/Popover'));
  await act(async () =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${t('jobs.more')}"]`)!.click(),
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const item = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(
    (item) => item.textContent === label,
  )!;
  expect(item, label).toBeDefined();
  await act(async () => item.click());
}

it('orders jobs from the menu, says which order it is and goes back to the usual one', async () => {
  await render('/#/jobs?state=running');
  const usual = jobNames();
  expect(jobGpus().every(Number.isFinite)).toBe(true);
  expect(note()).toBeUndefined();

  await choose(t('jobs.sort.gpu'));
  expect(routeParams().get('sort')).toBe('-gpu');
  expect(jobGpus()).toEqual(ascending(jobGpus()).reverse());
  expect(note()).toContain(t('jobs.sortedBy', { column: t('jobs.col.gpu') }));

  await choose(t('jobs.sort.name'));
  expect(routeParams().get('sort')).toBe('name');
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  expect(jobNames()).toEqual([...usual].sort(collator.compare));

  await act(async () =>
    container.querySelector<HTMLButtonElement>('.meta.toolbar button')!.click(),
  );
  expect(routeParams().has('sort')).toBe(false);
  expect(jobNames()).toEqual(usual);
  expect(note()).toBeUndefined();
});

it('keeps the other view state when the order changes', async () => {
  await render('/?demo=true#/jobs?state=running&q=e');
  const length = window.history.length;
  await choose(t('jobs.sort.gpu'));
  expect(routeParams().get('sort')).toBe('-gpu');
  expect(routeParams().get('state')).toBe('running');
  expect(routeParams().get('q')).toBe('e');
  expect(window.location.search).toBe('?demo=true');
  // Sorting is a view of the same page, not a step to go back through.
  expect(window.history.length).toBe(length);
});

it('restores a sort from a link and follows the link as it changes', async () => {
  await render('/#/jobs?state=running&sort=-gpu');
  expect(jobGpus()).toEqual(ascending(jobGpus()).reverse());
  const descending = jobNames();
  await follow('/#/jobs?state=running&sort=gpu');
  expect(jobGpus()).toEqual(ascending(jobGpus()));
  expect(jobNames()).not.toEqual(descending);
  // A link may name an order the menu does not offer.
  await follow('/#/jobs?state=running&sort=user');
  expect(note()).toContain(t('jobs.sortedBy', { column: t('job.user') }));
  await follow('/#/jobs?state=running');
  expect(note()).toBeUndefined();
});

it.each(['nonsense', '-nonsense', '-', 'GPU', 'toString', '-constructor'])(
  'ignores the unknown sort value %j',
  async (value) => {
    await render('/#/jobs');
    const usual = jobNames();
    await follow(`/#/jobs?sort=${value}`);
    expect(jobNames()).toEqual(usual);
    expect(note()).toBeUndefined();
  },
);

it('sorts the lists of the page, the failures too: not the overview or a run panel', async () => {
  const array = data.jobs.find((job) => job.array_id)!;
  const pane = `array=${encodeURIComponent(`${array.cluster_id}:${array.array_id}`)}`;
  const tasks = () =>
    [...container.querySelectorAll('.drawer .job-tasks .item-name strong')].map(
      (name) => name.textContent,
    );
  await render(`/#/jobs?${pane}`);
  const usual = tasks();
  expect(usual.length).toBeGreaterThan(1);
  await follow(`/#/jobs?sort=-name&${pane}`);
  expect(tasks()).toEqual(usual);
  await follow('/#/jobs?state=failed');
  const failures = jobNames();
  expect(failures.length).toBeGreaterThan(1);
  await follow('/#/jobs?state=failed&sort=name');
  expect(jobNames()).toEqual([...failures].sort());
  await follow('/#/overview?sort=-gpu');
  expect(container.querySelector('.main table')).toBeNull();
});

it('lists the machines that waste money first and the stopped ones last', async () => {
  await render('/#/cloud');
  const rows = [...container.querySelectorAll('main .list .item')].map((row) => ({
    does: row.querySelector('.item-what')!.textContent!,
    price: Number(/[\d.]+/.exec(row.querySelector('.item-end')!.textContent!)?.[0] ?? 0),
  }));
  // A free GPU there costs money too: such a machine leads.
  expect(rows[0].does).toContain(t('clusters.freeFigure', { count: 1 }));
  // Then what is paid for and idle, and of the others that run the dearest first.
  expect(rows[1].does).toContain(t('cloud.idleFor', { duration: '' }).trim());
  const running = rows.slice(2).filter((row) => row.price && row.does !== t('status.stopped'));
  expect(running.length).toBeGreaterThan(1);
  expect(running.map((row) => row.price)).toEqual(
    running.map((row) => row.price).sort((first, second) => second - first),
  );
});

it('sorts cluster nodes under their own parameter and leaves the logins table alone', async () => {
  const nodes = '.main table.node-table';
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  await render('/#/resources?group=example%3Acluster-b&tab=nodes');
  const names = () => column(nodes, t('clusters.col.node'));
  const initial = names();
  // A list of partitions has no single place in an order.
  expect(header(nodes, t('job.partition')).querySelector('button')).toBeNull();

  await press(nodes, t('clusters.col.node'));
  expect(routeParams().get('nsort')).toBe('name');
  expect(routeParams().has('sort')).toBe(false);
  expect(marked(nodes)).toEqual([`${t('clusters.col.node')}: ascending`]);
  expect(names()).toEqual([...initial].sort(collator.compare));
  await press(nodes, t('clusters.col.node'));
  expect(routeParams().get('nsort')).toBe('-name');
  expect(names()).toEqual([...initial].sort(collator.compare).reverse());
  await press(nodes, t('clusters.col.node'));
  expect(routeParams().has('nsort')).toBe(false);
  expect(names()).toEqual(initial);

  // State sorts by severity, not by the label's spelling: trouble first, free after in use.
  await press(nodes, t('clusters.col.state'));
  expect(routeParams().get('nsort')).toBe('state');
  // Without the scheduler's own word, which follows ours.
  const labels = () => column(nodes, t('clusters.col.state')).map((state) => state.split(' · ')[0]);
  const states = labels();
  expect(states[0]).toBe(t('clusters.state.down'));
  expect(states.lastIndexOf(t('clusters.state.drain'))).toBeLessThan(
    states.indexOf(t('clusters.state.mixed')),
  );
  expect(states.lastIndexOf(t('clusters.state.mixed'))).toBeLessThan(
    states.indexOf(t('clusters.idle')),
  );
  await press(nodes, t('clusters.col.state'));
  expect(routeParams().get('nsort')).toBe('-state');
  expect(labels().at(-1)).toBe(t('clusters.state.down'));

  await follow('/#/resources?group=example%3Acluster-a&tab=accounts');
  expect(table('.cluster-accounts-table').querySelector('th button')).toBeNull();
});
