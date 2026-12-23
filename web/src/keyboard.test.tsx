// @vitest-environment jsdom
/** Getting around by keyboard: lists, the pane's previous and next, search, and page changes. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { besideMedia } from './breakpoints';
import App from './App';
import { showRow } from './focusPlace';
import { api } from './api';
import { setLocale, t } from './i18n';
import { allJobsRow, paletteItems } from './palette/items';
import type { PaletteHost } from './palette/items';
import { searchItems } from './palette/search';
import { groupsOf } from './groups';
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
  const media = window.matchMedia('unused');
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...media,
    media: query,
    matches: query === besideMedia,
  }));
  // jsdom has no layout: every element counts as shown.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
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

async function settle() {
  await act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(10);
  });
}
async function render(route: string) {
  window.history.replaceState(null, '', `/?demo=true#/${route}`);
  await act(async () => root.render(<App />));
  await settle();
}
const focused = () => document.activeElement as HTMLElement;
const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
  container.querySelector<T>(selector)!;
const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
async function press(key: string) {
  await act(async () =>
    focused().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
  );
  await settle();
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
  await settle();
}
const position = () => find('.drawer .result-count')?.textContent;

it('keeps what is typed while the palette is still loading', async () => {
  await render('overview');
  const trigger = find<HTMLButtonElement>('.palette-trigger');
  trigger.focus();
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
  });
  // The stand-in field: keys typed now are text, not the page's shortcuts.
  const early = focused() as HTMLInputElement;
  expect(early.getAttribute('aria-label')).toBe(t('palette.title'));
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(early, 'gj');
    early.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  expect(find<HTMLInputElement>('.palette input').value).toBe('gj');
  expect(window.location.hash).toBe('#/overview');
  await press('Escape');
  expect(focused()).toBe(trigger);
});

it('brings a row out from under the bar at the top', () => {
  const row = document.body.appendChild(document.createElement('div'));
  const bar = document.body.appendChild(document.createElement('div'));
  bar.className = 'topbar';
  vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ bottom: 56 } as DOMRect);
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect);
  const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  showRow(row);
  expect(scrollBy).toHaveBeenCalledWith(0, -56);
  row.remove();
  bar.remove();
});

it('keeps the scroll position when closing a pane goes back in history', async () => {
  await render('jobs');
  await click(find('main tr[data-detail-key="job"]'));
  Object.defineProperty(window, 'scrollY', { value: 500, configurable: true });
  vi.mocked(window.scrollTo).mockClear();
  await press('Escape');
  await settle();
  expect(window.scrollTo).toHaveBeenCalledWith(0, 500);
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
});

it('returns to the array row from an element reached by stepping', async () => {
  await render('jobs');
  await click(find('main tr[data-detail-key="job"]'));
  for (let i = 0; i < 40 && !routeParams().get('array'); i++) await press('j');
  const id = routeParams().get('array')!;
  await click(find('.drawer tr[data-detail-key="job"]'));
  await press('Escape');
  await settle();
  expect(focused().dataset.detailId).toBe(id);
});

it('keeps J and K inside a list held by the pane', async () => {
  await render('jobs');
  await click(find('main tr.array-row'));
  const elements = all('.drawer tr[data-detail-key="job"]');
  const opened = window.location.hash;
  elements[1].focus();
  await press('j');
  expect(focused()).toBe(elements[2]);
  await press('k');
  expect(focused()).toBe(elements[1]);
  expect(window.location.hash).toBe(opened);
  // An element opened from that list steps through its array.
  await click(elements[1]);
  expect(position()).toBe(t('step.position', { at: 2, total: elements.length }));
  expect(focused().id).toBe('detail-title');
  await press('j');
  expect(position()).toBe(t('step.position', { at: 3, total: elements.length }));
});

it('steps from the Overview through failed jobs, folded ones included', async () => {
  await render('overview');
  const card = find('.failed-jobs .attention-open');
  const total = all('.failed-jobs .attention-open').flatMap(
    (row) => JSON.parse(row.dataset.detailMembers!) as string[],
  );
  card.focus();
  await click(card);
  const at = () => total.indexOf(routeParams().get('failure')!);
  const start = at();
  const length = window.history.length;
  const next = find<HTMLButtonElement>(`[aria-label="${t('step.next')}"]`);
  const previous = find<HTMLButtonElement>(`[aria-label="${t('step.previous')}"]`);
  expect(position()).toBe(t('step.position', { at: start + 1, total: total.length }));
  await click(next);
  expect(at()).toBe(start + 1);
  await press('j');
  expect(at()).toBe(start + 2);
  expect(window.history.length).toBe(length);
  while (!previous.disabled) await click(previous);
  expect(at()).toBe(0);
  await press('Escape');
  expect(focused()).toBe(card);
});

it('keeps the focus on a button at both ends of a list of two', async () => {
  data.recent_failures = data.recent_failures!.slice(0, 2).map((job, index) => ({
    ...job,
    name: `failed-${index}`,
  }));
  await render('jobs?state=failed');
  await click(find('main [data-detail-key="failure"]'));
  const next = () => find<HTMLButtonElement>(`[aria-label="${t('step.next')}"]`);
  const previous = () => find<HTMLButtonElement>(`[aria-label="${t('step.previous')}"]`);
  next().focus();
  await click(next());
  expect(position()).toBe(t('step.position', { at: 2, total: 2 }));
  expect(focused()).toBe(previous());
  await click(previous());
  expect(focused()).toBe(next());
});

it('unfolds a failed group on the way and returns to the row now shown', async () => {
  await render('jobs?state=failed');
  const rows = all('main [data-detail-key="failure"]');
  await click(rows.at(-1)!);
  await press('j');
  const id = routeParams().get('failure')!;
  expect(find('.fold-row').getAttribute('aria-expanded')).toBe('true');
  await press('Escape');
  expect(focused().dataset.detailId).toBe(id);
});

it('moves from a search field to the first row, and opens the only one with Enter', async () => {
  await render('jobs');
  const field = find<HTMLInputElement>('.search input');
  field.focus();
  await press('ArrowDown');
  expect(focused()).toBe(find('main tr[data-detail-key]'));
  await render('jobs?q=vit-pretrain');
  find<HTMLInputElement>('.search input').focus();
  await press('Enter');
  expect(routeParams().get('job')).toBeTruthy();
});

it.each(['overview', 'activity'])('walks every list of the %s page with J', async (route) => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path.startsWith('/dashboard')) return data;
    if (path === '/settings') return { language: 'en' };
    if (path.startsWith('/events'))
      return [
        { id: 1, at: data.as_of, type: 'source.failed', source_id: 'x', data: {} },
        {
          id: 2,
          at: data.as_of,
          type: 'change.node',
          source_id: null,
          data: { action: 'edited' },
        },
      ];
    return path === '/health' ? null : [];
  });
  await render(route);
  const rows = all(
    'main :is(.attention-open, button.event-row, summary.event-row, tr.clickable)',
  ).filter((row) => !row.closest('details:not([open]) > :not(summary)'));
  // The Overview's recent events open nothing in place; Activity's do.
  const kind = route === 'overview' ? '.attention-open' : 'summary.event-row';
  expect(rows.some((row) => row.matches(kind))).toBe(true);
  for (const row of rows) {
    await press('j');
    expect(focused()).toBe(row);
  }
});

it('focuses the heading after a link and after Back, not after a filter', async () => {
  await render('overview');
  const link = find<HTMLAnchorElement>('a[href="#/jobs?state=failed"].link');
  link.focus();
  await click(link);
  expect(focused().tagName).toBe('H1');
  const field = find<HTMLInputElement>('.search input');
  const tab = all('[role="tab"]')[0];
  tab.focus();
  await click(tab);
  expect(focused()).toBe(tab);
  field.focus();
  await act(async () => {
    window.history.replaceState(null, '', '/?demo=true#/overview');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await settle();
  expect(focused().tagName).toBe('H1');
});

it('folds equal names in search, and finds an array element by its id', async () => {
  const host: PaletteHost = {
    ctx: {
      data,
      groups: groupsOf(data),
      tools: [],
      webPlugins: [],
      locale: 'en',
      demo: true,
      navigate: vi.fn(),
      openJob: vi.fn(),
    } as unknown as PaletteHost['ctx'],
    page: 'overview',
    openShortcuts: () => {},
  };
  const items = paletteItems(host);
  const jobs = (query: string) =>
    searchItems(items, query, [], (text) => allJobsRow(host, text))
      .find((group) => group.group === 'jobs')!
      .results.map((result) => result.item);
  const sweeps = jobs('sweep').filter((item) => item.label === 'train-sweep');
  expect(sweeps).toHaveLength(1);
  expect(sweeps[0].meta).toContain(t('jobs.array.total', { count: 60 }));
  sweeps[0].run();
  expect(window.location.hash).toBe('#/jobs?q=train-sweep&state=failed');
  const element = data.jobs.find((job) => job.array_id === '48300' && job.array_index === '17')!;
  expect(jobs('48300_17').map((item) => item.label)).toEqual([`${element.name} [17]`]);
  // An id typed in full leads to that job, though others begin the same way.
  expect(jobs('48300_1').map((item) => item.label)).toEqual([
    `${element.name} [1]`,
    `${element.name} [48300]`,
  ]);
  // A section that does not hold every match ends with the way to all of them.
  const many = jobs('a');
  expect(many.at(-1)!.id).toBe('jobs:all');
  expect(many).toHaveLength(9);
});
