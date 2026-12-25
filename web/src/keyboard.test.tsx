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
import { allJobsRow, paletteItems, requestRow } from './palette/items';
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
  await click(find('main [data-detail-key="job"]'));
  Object.defineProperty(window, 'scrollY', { value: 500, configurable: true });
  vi.mocked(window.scrollTo).mockClear();
  await press('Escape');
  await settle();
  expect(window.scrollTo).toHaveBeenCalledWith(0, 500);
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
});

it('returns to the array row from an element reached by stepping', async () => {
  await render('jobs');
  await click(find('main [data-detail-key="job"]'));
  for (let i = 0; i < 40 && !routeParams().get('array'); i++) await press('j');
  const id = routeParams().get('array')!;
  await click(find('.drawer [data-detail-key="job"]'));
  await press('Escape');
  await settle();
  expect(focused().dataset.detailId).toBe(id);
});

it('keeps J and K inside a list held by the pane', async () => {
  await render('jobs');
  await click(find('main [data-detail-key="array"]'));
  const elements = all('.drawer [data-detail-key="job"]');
  const opened = window.location.hash;
  elements[1].focus();
  await press('j');
  expect(focused()).toBe(elements[2]);
  await press('k');
  expect(focused()).toBe(elements[1]);
  expect(window.location.hash).toBe(opened);
  // An element opened from that list steps through its array.
  await click(elements[1]);
  // All sixty tasks, those past the fifty the panel lists too.
  expect(position()).toBe(t('step.position', { at: 2, total: 60 }));
  expect(focused().id).toBe('detail-title');
  await press('j');
  expect(position()).toBe(t('step.position', { at: 3, total: 60 }));
});

it('steps from the Overview through its job rows, failed runs included', async () => {
  await render('overview');
  const rows = all('.home-jobs [data-detail-key]');
  expect(rows[0].dataset.detailKey).toBe('array');
  const length = window.history.length;
  await click(rows[0]);
  expect(routeParams().get('array')).toBe(rows[0].dataset.detailId);
  const opened = window.history.length;
  await press('j');
  expect(routeParams().get(rows[1].dataset.detailKey!)).toBe(rows[1].dataset.detailId);
  // Stepping replaces the address: Back closes the panel instead of walking the list again.
  expect(window.history.length).toBe(opened);
  expect(opened).toBeGreaterThan(length);
  await press('Escape');
  expect(focused()).toBe(rows[1]);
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

it('steps through the failed rows, runs included, and returns to the one now shown', async () => {
  await render('jobs?state=failed');
  const rows = all('main [data-detail-key]');
  await click(rows.at(-2)!);
  await press('j');
  const last = rows.at(-1)!;
  expect(routeParams().get(last.dataset.detailKey!)).toBe(last.dataset.detailId);
  expect(rows.map((row) => row.dataset.detailKey)).toContain('array');
  await press('Escape');
  expect(focused()).toBe(last);
});

it('moves from a search field to the first row, and opens the only one with Enter', async () => {
  await render('jobs');
  const field = find<HTMLInputElement>('.search input');
  field.focus();
  await press('ArrowDown');
  expect(focused()).toBe(find('main [data-detail-key]'));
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
    'main :is([data-detail-key][tabindex], .attention-open, button.event-row, summary.event-row, tr.clickable)',
  ).filter((row) => !row.closest('details:not([open]) > :not(summary)'));
  // The Overview lists jobs and what needs the reader; Activity lists events.
  const kind = route === 'overview' ? '.attention-open' : 'summary.event-row';
  expect(rows.some((row) => row.matches(kind))).toBe(true);
  for (const row of rows) {
    await press('j');
    expect(focused()).toBe(row);
  }
});

it('focuses the heading after a link and after Back, not after a filter', async () => {
  await render('overview');
  const link = find<HTMLAnchorElement>('a[href="#/jobs"].link');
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

it('takes a number of GPUs for a question, in either language', () => {
  const host = { ctx: { data } } as unknown as PaletteHost;
  const asked = (query: string) => {
    requestRow(host, query)?.run();
    const to = requestRow(host, query) && window.location.hash;
    window.history.replaceState(null, '', '#/');
    return to;
  };
  for (const query of ['4 h100', '4xH100', '4 张 H100', '4张h100', '4 卡 H100'])
    expect(asked(query)).toBe('#/plan?gpus=4&model=H100');
  for (const query of ['4 gpus', '4 张', '4卡']) expect(asked(query)).toBe('#/plan?gpus=4');
  for (const query of ['4', '48300', '4 nothing', '0 gpus']) expect(asked(query)).toBeNull();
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
      openArray: vi.fn(),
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
  // The tasks of one run have a panel of their own.
  expect(host.ctx.openArray).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: 'example:cluster-b:48200' }),
  );
  const element = data.jobs.find((job) => job.array_id === '48300' && job.array_index === '17')!;
  expect(jobs('48300_17').map((item) => item.label)).toEqual([`${element.name} [17]`]);
  // An id typed in full is that job alone, though others begin the same way.
  expect(jobs('48300_1').map((item) => item.label)).toEqual([`${element.name} [1]`]);
  expect(jobs('#48300_1').map((item) => item.label)).toEqual([`${element.name} [1]`]);
  // A section that does not hold every match ends with the way to all of them.
  const many = jobs('a');
  expect(many.at(-1)!.id).toBe('jobs:all');
  expect(many).toHaveLength(9);
});
