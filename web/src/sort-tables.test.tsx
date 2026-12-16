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
/** Rows as [title, number shown], ordered by that number; equal rows keep their first order. */
function byNumber(rows: [string, number][], direction: 1 | -1) {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => direction * (a.row[1] - b.row[1]) || a.index - b.index)
    .map(({ row }) => row[0]);
}

const jobs = '.main .jobs-table';

it('sorts jobs from a header: first direction, the other one, then the default order', async () => {
  await render('/#/jobs');
  const names = () => column(jobs, t('jobs.col.job'));
  const initial = names();
  const gpus = column(jobs, 'GPU').map((text) => parseInt(text, 10));
  // The example lists single jobs and one array row, each with a known GPU count.
  expect(table(jobs).querySelectorAll('.array-row')).toHaveLength(1);
  expect(gpus.every(Number.isFinite)).toBe(true);
  const rows = initial.map((name, index): [string, number] => [name, gpus[index]]);
  expect(marked(jobs)).toEqual([]);
  expect(header(jobs, 'GPU').querySelector('button')!.title).toBe(t('sort.descending'));

  // A number column starts with the largest.
  await press(jobs, 'GPU');
  expect(routeParams().get('sort')).toBe('-gpu');
  expect(marked(jobs)).toEqual(['GPU: descending']);
  expect(names()).toEqual(byNumber(rows, -1));
  expect(names()).not.toEqual(initial);
  expect(header(jobs, 'GPU').querySelector('button')!.title).toBe(t('sort.ascending'));

  await press(jobs, 'GPU');
  expect(routeParams().get('sort')).toBe('gpu');
  expect(marked(jobs)).toEqual(['GPU: ascending']);
  expect(names()).toEqual(byNumber(rows, 1));
  expect(header(jobs, 'GPU').querySelector('button')!.title).toBe(t('sort.clear'));

  await press(jobs, 'GPU');
  expect(routeParams().has('sort')).toBe(false);
  expect(marked(jobs)).toEqual([]);
  expect(names()).toEqual(initial);

  // A text column starts ascending; only the sorted column is marked.
  await press(jobs, t('jobs.col.job'));
  expect(routeParams().get('sort')).toBe('name');
  expect(marked(jobs)).toEqual([`${t('jobs.col.job')}: ascending`]);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  expect(names()).toEqual([...initial].sort(collator.compare));
  await press(jobs, 'GPU');
  expect(routeParams().get('sort')).toBe('-gpu');
  expect(marked(jobs)).toEqual(['GPU: descending']);
});

it('keeps the other view state, the header text and the column hint', async () => {
  await render('/?demo=true#/jobs?state=running&q=e');
  const labels = [...table(jobs).tHead!.rows[0].cells].map((cell) => cell.textContent);
  expect(labels).toEqual([
    t('jobs.col.job'),
    t('job.user'),
    t('job.cluster'),
    t('job.queue'),
    'GPU',
    t('jobs.col.state'),
    t('jobs.col.nodeReason'),
    t('jobs.col.timing'),
  ]);
  // A free-text column has no order to offer.
  expect(header(jobs, t('jobs.col.nodeReason')).querySelector('button')).toBeNull();
  expect(header(jobs, t('job.queue')).querySelector('button')!.title).toBe(
    `${t('jobs.col.clusterQosHint')} · ${t('sort.ascending')}`,
  );
  const length = window.history.length;
  await press(jobs, t('jobs.col.timing'));
  expect(routeParams().get('sort')).toBe('-time');
  expect(routeParams().get('state')).toBe('running');
  expect(routeParams().get('q')).toBe('e');
  expect(window.location.search).toBe('?demo=true');
  // Sorting is a view of the same page, not a step to go back through.
  expect(window.history.length).toBe(length);
});

it('restores a sort from a link and follows the link as it changes', async () => {
  const names = () => column(jobs, t('jobs.col.job'));
  await render('/#/jobs?sort=-gpu');
  expect(marked(jobs)).toEqual(['GPU: descending']);
  const descending = names();
  await follow('/#/jobs?sort=gpu');
  expect(marked(jobs)).toEqual(['GPU: ascending']);
  const ascending = names();
  await follow('/#/jobs');
  expect(marked(jobs)).toEqual([]);
  const gpus = column(jobs, 'GPU').map((text) => parseInt(text, 10));
  const rows = names().map((name, index): [string, number] => [name, gpus[index]]);
  expect(descending).toEqual(byNumber(rows, -1));
  expect(ascending).toEqual(byNumber(rows, 1));
  expect(descending).not.toEqual(names());
});

it.each(['nonsense', '-nonsense', '-', 'GPU', 'toString', '-constructor'])(
  'ignores the unknown sort value %j',
  async (value) => {
    await render('/#/jobs');
    const initial = column(jobs, t('jobs.col.job'));
    await follow(`/#/jobs?sort=${value}`);
    expect(column(jobs, t('jobs.col.job'))).toEqual(initial);
    expect(marked(jobs)).toEqual([]);
    // The next click starts that column's own cycle.
    await press(jobs, 'GPU');
    expect(routeParams().get('sort')).toBe('-gpu');
  },
);

it('sorts only the main job list: not the overview, an array pane or the failures', async () => {
  const array = data.jobs.find((job) => job.array_id)!;
  const pane = `array=${encodeURIComponent(`${array.cluster_id}:${array.array_id}`)}`;
  const elements = '.drawer .array-elements-table';
  await render(`/#/jobs?${pane}`);
  const states = column(elements, t('jobs.col.state'));
  expect(new Set(states).size).toBeGreaterThan(1);
  // Elements stay in their own order whatever the list behind them is sorted by.
  await follow(`/#/jobs?sort=state&${pane}`);
  expect(marked(jobs)).toEqual([`${t('jobs.col.state')}: ascending`]);
  expect(column(elements, t('jobs.col.state'))).toEqual(states);
  expect(table(elements).querySelector('th button, th[aria-sort]')).toBeNull();
  await follow('/#/jobs?state=failed&sort=-gpu');
  expect(table('.main table').rows.length).toBeGreaterThan(1);
  expect(container.querySelector('.main table th button, .main table th[aria-sort]')).toBeNull();
  await follow('/#/overview?sort=-gpu');
  expect(table(jobs).rows.length).toBeGreaterThan(1);
  expect(table(jobs).querySelector('th button, th[aria-sort]')).toBeNull();
});

it('keeps unknown prices last in both directions on Cloud and machines', async () => {
  const instances = '.main table';
  await render('/#/cloud');
  const names = () => column(instances, t('cloud.col.instance'));
  const price = (text: string) => (text === '—' ? null : parseFloat(/[\d.]+/.exec(text)![0]));
  const initial = names();
  const prices = column(instances, t('cost.price')).map(price);
  const known = initial
    .map((name, index): [string, number | null] => [name, prices[index]])
    .filter((row): row is [string, number] => row[1] != null);
  const unknown = initial.filter((_, index) => prices[index] == null);
  expect(known.length).toBeGreaterThan(1);
  expect(unknown.length).toBeGreaterThan(1);

  await press(instances, t('cost.price'));
  expect(routeParams().get('sort')).toBe('-price');
  expect(marked(instances)).toEqual([`${t('cost.price')}: descending`]);
  expect(names()).toEqual([...byNumber(known, -1), ...unknown]);
  await press(instances, t('cost.price'));
  expect(routeParams().get('sort')).toBe('price');
  expect(names()).toEqual([...byNumber(known, 1), ...unknown]);
  await press(instances, t('cost.price'));
  expect(routeParams().has('sort')).toBe(false);
  expect(names()).toEqual(initial);
});

it('sorts cluster nodes under their own parameter and leaves the logins table alone', async () => {
  const nodes = '.main table:not(.cluster-accounts-table)';
  await render('/#/resources');
  const names = () => column(nodes, t('clusters.col.node'));
  const initial = names();
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  expect(table('.cluster-accounts-table').querySelector('th button')).toBeNull();
  // A list of partitions has no single place in an order.
  expect(header(nodes, t('clusters.col.partition')).querySelector('button')).toBeNull();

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

  // State sorts by severity, not by the label's spelling: trouble first, idle after in use.
  await press(nodes, t('clusters.col.state'));
  expect(routeParams().get('nsort')).toBe('state');
  const states = column(nodes, t('clusters.col.state'));
  expect(states[0]).toBe(t('clusters.state.down'));
  expect(states.lastIndexOf(t('clusters.state.drain'))).toBeLessThan(
    states.indexOf(t('clusters.state.mixed')),
  );
  expect(states.lastIndexOf(t('clusters.state.mixed'))).toBeLessThan(
    states.indexOf(t('clusters.idle')),
  );
  expect(states.lastIndexOf(t('clusters.idle'))).toBeLessThan(
    states.indexOf(t('clusters.onDemand')),
  );
  await press(nodes, t('clusters.col.state'));
  expect(routeParams().get('nsort')).toBe('-state');
  expect(column(nodes, t('clusters.col.state')).at(-1)).toBe(t('clusters.state.down'));
});

it('sorts sources across their groups and restores the groups with the default order', async () => {
  const sources = '.main table';
  await render('/#/sources');
  const names = () => column(sources, t('sources.col.name'));
  const initial = names();
  const groups = table(sources).tBodies.length;
  expect(groups).toBeGreaterThan(1);
  expect(table(sources).querySelectorAll('tbody[id^="source-group:"]')).toHaveLength(groups);

  await press(sources, t('clusters.col.lastSuccess'));
  expect(routeParams().get('sort')).toBe('-success');
  expect(marked(sources)).toEqual([`${t('clusters.col.lastSuccess')}: descending`]);
  expect(table(sources).tBodies).toHaveLength(1);
  expect([...names()].sort()).toEqual([...initial].sort());
  // The most recent success leads, the oldest ends the list.
  const latest = (source: Dashboard['sources'][number]) => Date.parse(source.last_success ?? '');
  const times = data.sources.map(latest).filter(Number.isFinite);
  const named = (time: number) =>
    data.sources.filter((source) => latest(source) === time).map((source) => source.name);
  expect(named(Math.max(...times))).toContain(names()[0]);
  expect(named(Math.min(...times))).toContain(names().at(-1));

  await press(sources, t('clusters.col.lastSuccess'));
  await press(sources, t('clusters.col.lastSuccess'));
  expect(routeParams().has('sort')).toBe(false);
  expect(table(sources).tBodies).toHaveLength(groups);
  expect(names()).toEqual(initial);

  // By state, trouble leads whatever its word is: every failure before every source that is fine.
  await press(sources, t('clusters.col.state'));
  const states = column(sources, t('clusters.col.state'));
  expect(states.lastIndexOf(t('status.error'))).toBeLessThan(states.indexOf(t('status.ready')));
  expect(states[0]).toBe(t('status.error'));
});
