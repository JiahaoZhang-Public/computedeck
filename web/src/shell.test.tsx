// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopSidebarMedia } from './breakpoints';
import App from './App';
import { api } from './api';
import { goKeys, pageTitles, sectionOf, tabItems } from './app/nav';
import type { CorePage } from './routes';
import { setLocale, t } from './i18n';
import { recordStart } from './record';
import { toFixText } from './standing';
import { registerWebPlugin } from './plugins';
import { serverDemo } from './test-server';
import { routeParams } from './useRouteParam';
import type { Dashboard } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
let data: Dashboard;
const ran = vi.fn();

registerWebPlugin({
  id: 'example-commands',
  commands: [
    { id: 'reindex', label: { en: 'Rebuild example index' }, keywords: ['zebra'], run: ran },
    // A run-time bundle is not type-checked: what cannot run is left out.
    { id: 'broken', label: 'Broken command' } as never,
  ],
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  // jsdom lays nothing out: every element counts as shown.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  window.localStorage.clear();
  delete document.documentElement.dataset.sidebar;
  setLocale('en');
  ran.mockReset();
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

let announced = '';
async function settle() {
  await act(async () => {
    // jsdom announces a new hash later, on a timer of its own: announce it now, once.
    if (window.location.hash !== announced) {
      announced = window.location.hash;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    }
    await vi.dynamicImportSettled();
  });
}
async function render(page = 'overview') {
  window.history.replaceState(null, '', `/?demo=true#/${page}`);
  await act(async () => root.render(<App />));
  await settle();
}
/** A key pressed where focus is, as a keyboard sends it. */
async function key(value: string, init: KeyboardEventInit = {}) {
  await act(async () =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init }),
    ),
  );
  await settle();
}
async function type(value: string) {
  const field = container.querySelector<HTMLInputElement>('.palette input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function wide(matches = true) {
  const media = window.matchMedia('unused');
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...media,
    media: query,
    matches: matches && query === desktopSidebarMedia,
  }));
}
const palette = () => container.querySelector('.palette');
const options = () => [...container.querySelectorAll('.palette [role="option"]')];
const labels = () => options().map((row) => row.querySelector('.palette-label')!.textContent);
const active = () => container.querySelector('.palette [aria-selected="true"] .palette-label');
const title = () => container.querySelector('h1')?.textContent;
/** The page on show: the title names its section, the marked tab its page. */
const place = () =>
  [title(), container.querySelector('.page-nav [aria-current="page"]')?.textContent].filter(
    Boolean,
  );
const placeOf = (page: CorePage) => {
  const section = sectionOf(page);
  const tab = section?.pages.find(({ id }) => id === page);
  return section && tab ? [t(section.label), t(tab.label)] : [t(pageTitles[page])];
};

describe('command palette', () => {
  it.each(['ctrlKey', 'metaKey'])('opens and closes with %s+K, from a field too', async (mod) => {
    await render('jobs');
    container.querySelector<HTMLInputElement>('main .search input')!.focus();
    await key('k', { [mod]: true });
    const field = container.querySelector<HTMLInputElement>('.palette input')!;
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-activedescendant')).toBe('palette-0');
    // Before anything is typed: every page, then the actions.
    expect(labels().slice(0, 3)).toEqual(['Overview', 'Jobs', 'History']);
    expect(
      options()
        .find((row) => row.textContent?.includes(t('palette.here')))
        ?.querySelector('.palette-label')?.textContent,
    ).toBe('Jobs');
    await key('k', { [mod]: true });
    expect(palette()).toBeNull();
  });

  it('walks the list with the arrows and opens the chosen page with Enter', async () => {
    await render();
    await key('k', { ctrlKey: true });
    await key('ArrowUp');
    expect(active()?.textContent).toBe(labels().at(-1));
    await key('ArrowDown');
    await key('ArrowDown');
    expect(active()?.textContent).toBe('Jobs');
    await type('usage');
    // The page's name before 4.0 still finds it.
    expect(active()?.textContent).toBe('Cost');
    await type('cos');
    expect(active()?.querySelector('mark')?.textContent).toBe('Cos');
    expect(container.querySelector('.palette [role="status"]')?.textContent).toBe(
      t('palette.count', { count: options().length }),
    );
    await key('Enter');
    expect(palette()).toBeNull();
    expect(title()).toBe('Cost');
    // The choice leads the list the next time.
    await key('k', { ctrlKey: true });
    expect(container.querySelector('.palette-group')?.textContent).toBe(t('palette.group.recent'));
    expect(labels()[0]).toBe('Cost');
    await key('Escape');
    expect(palette()).toBeNull();
  });

  it('finds a job by its id and opens it on the Jobs page', async () => {
    await render('usage');
    const job = data.jobs.find((item) => !item.array_id)!;
    await key('k', { metaKey: true });
    await type(job.id);
    const row = options().find((item) => item.textContent?.includes(job.name))!;
    expect(row.closest('[role="group"]')?.textContent).toContain(t('palette.group.jobs'));
    await act(async () => (row as HTMLElement).click());
    await settle();
    expect(title()).toBe('Jobs');
    expect(routeParams().get('job')).toBe(job.id);
    expect(palette()).toBeNull();
  });

  it('says so when nothing matches', async () => {
    await render();
    await key('k', { ctrlKey: true });
    await type('qqqqzz');
    expect(options()).toHaveLength(0);
    // History is asked once typing pauses; then both say that there is no such thing.
    const empty = () => container.querySelector('.palette-empty')?.textContent;
    expect(empty()).toBe(t('search.looking'));
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(empty()).toContain(t('palette.empty', { query: 'qqqqzz' }));
    expect(empty()).toContain(t('search.notInHistory', { date: recordStart(data.record_since)! }));
    await key('Enter');
    expect(palette()).not.toBeNull();
    // A phone has no Escape key: Cancel closes it, and so does going back.
    await act(async () => container.querySelector<HTMLElement>('.palette-cancel')!.click());
    expect(palette()).toBeNull();
    await key('k', { ctrlKey: true });
    await act(async () => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(palette()).toBeNull();
  });

  it('finds the other language by its name in either language', async () => {
    await render();
    for (const name of ['chinese', '中文', 'zh']) {
      await key('k', { ctrlKey: true });
      await type(name);
      expect(labels()).toContain(
        t('palette.option', { name: t('settings.language'), value: '中文' }),
      );
      await key('k', { ctrlKey: true });
    }
  });

  it('understands the state words Slurm prints in the Chinese interface', async () => {
    setLocale('zh-CN');
    await render();
    for (const [word, label] of [
      ['failed', t('palette.failed')],
      ['running', t('palette.running')],
      ['pending', t('palette.queued')],
    ]) {
      await key('k', { ctrlKey: true });
      await type(word);
      expect(labels()[0]).toBe(label);
      await key('Escape');
    }
  });

  it('finds jobs by state and by cause, nodes, and where a request would run', async () => {
    await render();
    const search = async (words: string) => {
      await key('k', { ctrlKey: true });
      await type(words);
      return labels();
    };
    expect((await search('failed'))[0]).toBe('Failed jobs');
    await key('Enter');
    expect([title(), routeParams().get('state')]).toEqual(['Jobs', 'failed']);
    // A time limit and lost memory are failures too.
    expect(await search('failed')).toEqual(
      expect.arrayContaining(['vision / baseline', 'llm-sft / long context', 'train-sweep']),
    );
    await key('Escape');
    expect(await search('oom')).toContain('llm-sft / long context');
    await key('Escape');
    // The words of the row itself.
    expect(await search('stopped')).toEqual(expect.arrayContaining(['train-sweep']));
    await key('Escape');
    expect(await search('b-gpu-02')).toContain('b-gpu-02');
    // A node opens its own panel.
    await key('Enter');
    expect(routeParams().get('node')).toBe('example:cluster-b:b-gpu-02');
    // The cluster that has the model, for someone who types only the model.
    expect(await search('h100')).toContain('Cluster B');
    await key('Escape');
    expect((await search('4 h100'))[0]).toBe('Where to run 4 × H100');
    await key('Enter');
    expect(title()).toBe('Where to run');
    expect([routeParams().get('gpus'), routeParams().get('model')]).toEqual(['4', 'H100']);
    // A model nobody has is not a request.
    expect(await search('4 zz9')).toEqual([]);
  });

  it('ends the list under a whole row, never through one or under a lone heading', async () => {
    // jsdom measures nothing: rows of 36px, headings between them, in a box of 100px.
    const sizes: Record<string, (this: HTMLElement) => number> = {
      offsetTop() {
        return (
          [...this.closest('.palette-list')!.querySelectorAll('[role="option"]')].indexOf(this) * 36
        );
      },
      offsetHeight: () => 36,
      clientHeight: () => 100,
      scrollHeight: () => 500,
    };
    for (const [name, get] of Object.entries(sizes))
      Object.defineProperty(HTMLElement.prototype, name, { get, configurable: true });
    try {
      await render();
      await key('k', { ctrlKey: true });
      expect(container.querySelector<HTMLElement>('.palette-list')!.style.maxHeight).toBe('72px');
    } finally {
      for (const name of Object.keys(sizes)) delete (HTMLElement.prototype as never)[name];
    }
  });

  it('lists a plugin command and runs it with the plugin props', async () => {
    await render();
    await act(async () => container.querySelector<HTMLElement>('.palette-trigger')!.click());
    await settle();
    await type('zebra');
    expect(labels()).toEqual(['Rebuild example index']);
    await type('broken');
    expect(labels()).toEqual([]);
    await type('rebuild ex');
    await key('Enter');
    expect(ran).toHaveBeenCalledOnce();
    expect(ran.mock.calls[0][0]).toMatchObject({ demo: true, locale: 'en', page: 'overview' });
    expect(typeof ran.mock.calls[0][0].navigate).toBe('function');
  });

  it('switches theme and language from its actions', async () => {
    await render();
    await key('k', { ctrlKey: true });
    await type('theme dark');
    await key('Enter');
    expect(window.localStorage.getItem('computedeck.theme')).toBe('dark');
    await key('k', { ctrlKey: true });
    await type('语言');
    expect(labels()).toHaveLength(1);
    await key('Enter');
    expect(title()).toBe(t('nav.overview'));
    expect(document.documentElement.lang).toBe('zh-CN');
    // An icon is named in the language now chosen.
    expect(container.querySelector('.palette-trigger')?.getAttribute('aria-label')).toBe('搜索');
  });
});

describe('keyboard shortcuts', () => {
  it('goes to every page with G and its letter', async () => {
    await render();
    for (const [letter, page] of Object.entries(goKeys)) {
      await key('g');
      await key(letter);
      expect(place()).toEqual(placeOf(page));
    }
    // The second key has to follow promptly.
    await key('g');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await key('o', { timeStamp: 1 } as KeyboardEventInit);
    expect(title()).toBe(t(pageTitles[goKeys[',']]));
  });

  it('focuses the page search with "/", or opens the palette where there is none', async () => {
    await render('jobs');
    await key('/');
    expect(document.activeElement).toBe(container.querySelector('main .search input'));
    // Typing is typing: a field takes every plain key.
    await key('g');
    await key('o');
    await key('?');
    expect(title()).toBe('Jobs');
    expect(container.querySelector('.shortcuts')).toBeNull();
    (document.activeElement as HTMLElement).blur();
    await key('g');
    await key('u');
    expect(title()).toBe('Cost');
    await key('/');
    expect(document.activeElement).toBe(container.querySelector('.palette input'));
  });

  it('opens the list of shortcuts with "?" and leaves browser shortcuts alone', async () => {
    await render();
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      const event = new KeyboardEvent('keydown', { key: 'r', cancelable: true, ...init });
      await act(async () => window.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
    }
    await key('G', { shiftKey: true });
    await key('j');
    expect(title()).toBe('Overview');
    await key('?', { shiftKey: true });
    const dialog = container.querySelector('.shortcuts')!;
    expect(dialog.querySelector('h2')?.textContent).toBe(t('shortcuts.title'));
    expect([...dialog.querySelectorAll('dt')].map((item) => item.textContent)).toEqual(
      expect.arrayContaining([t('shortcuts.palette'), t('nav.jobs'), t('shortcuts.next')]),
    );
    // A dialog is open: page keys wait until it closes.
    await key('g');
    await key('j');
    expect(title()).toBe('Overview');
    await key('Escape');
    expect(container.querySelector('.shortcuts')).toBeNull();
  });

  it('can be switched off, leaving the palette shortcut', async () => {
    await render();
    await key('?');
    const toggle = container.querySelector<HTMLInputElement>('.shortcuts [role="switch"]')!;
    expect(toggle.checked).toBe(true);
    await act(async () => toggle.click());
    expect(toggle.checked).toBe(false);
    expect(window.localStorage.getItem('computedeck.shortcuts')).toBe('off');
    await key('Escape');
    for (const press of ['?', '/', 'g', 'j']) await key(press);
    expect(container.querySelector('.shortcuts')).toBeNull();
    expect(palette()).toBeNull();
    expect(title()).toBe('Overview');
    await key('k', { ctrlKey: true });
    expect(palette()).not.toBeNull();
    await key('Escape');
    // Settings shows the same switch.
    await render('settings');
    const setting = container.querySelector<HTMLInputElement>('#appearance-shortcuts')!;
    expect(setting.checked).toBe(false);
    await act(async () => setting.click());
    expect(window.localStorage.getItem('computedeck.shortcuts')).toBe('on');
    (document.activeElement as HTMLElement | null)?.blur();
    await key('g');
    await key('j');
    expect(title()).toBe('Jobs');
  });

  it('steps through a list with J and K and collects with R', async () => {
    await render('jobs');
    const rows = [...container.querySelectorAll<HTMLElement>('main [data-detail-key][tabindex]')];
    expect(rows.length).toBeGreaterThan(1);
    await key('j');
    expect(document.activeElement).toBe(rows[0]);
    await key('j');
    expect(document.activeElement).toBe(rows[1]);
    await key('k');
    expect(document.activeElement).toBe(rows[0]);
    await key('k');
    expect(document.activeElement).toBe(rows[0]);
    (document.activeElement as HTMLElement).blur();
    await key('k');
    expect(document.activeElement).toBe(rows.at(-1));
    const calls = vi.mocked(api).mock.calls.length;
    await key('r');
    expect(vi.mocked(api).mock.calls.length).toBeGreaterThan(calls);
  });

  it('moves along a row of tabs with the arrow keys', async () => {
    await render('jobs');
    const tabs = [...container.querySelectorAll<HTMLElement>('.jobs-bar [role="tab"]')];
    const chosen = () => tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    tabs[0].focus();
    await key('ArrowRight');
    expect([chosen(), tabs.indexOf(document.activeElement as HTMLElement)]).toEqual([1, 1]);
    await key('End');
    expect(chosen()).toBe(tabs.length - 1);
    await key('ArrowRight');
    expect([chosen(), tabs.indexOf(document.activeElement as HTMLElement)]).toEqual([0, 0]);
    // Alt with an arrow is the browser's Back and Forward.
    await key('ArrowRight', { altKey: true });
    expect(chosen()).toBe(0);
  });

  it('steps through rows that open a dialog too, such as sources', async () => {
    await render('sources');
    const rows = [...container.querySelectorAll<HTMLElement>('main [data-detail-key][tabindex]')];
    expect(rows.length).toBeGreaterThan(1);
    await key('j');
    await key('j');
    expect(document.activeElement).toBe(rows[1]);
  });

  it('leaves the page it left: focus moves to the new page heading', async () => {
    await render('jobs');
    container.querySelector<HTMLElement>('.sidebar .nav-item')!.focus();
    await key('g');
    await key('s');
    await act(async () => vi.advanceTimersByTime(1));
    expect(title()).toBe(t('nav.sources'));
    expect(document.activeElement).toBe(container.querySelector('h1'));
  });
});

describe('sidebar and tab bar', () => {
  it('lists the daily pages before setup and collapses to a rail that is remembered', async () => {
    wide();
    await render();
    const groups = [...container.querySelectorAll('.nav-group')].map((group) =>
      [...group.querySelectorAll('a')].map((link) => link.getAttribute('href')),
    );
    expect(groups).toEqual([
      ['overview', 'jobs', 'plan', 'resources', 'usage'].map((id) => `#/${id}`),
    ]);
    expect(
      [...container.querySelectorAll('.sidebar-footer a.nav-item')].map((link) =>
        link.getAttribute('href'),
      ),
    ).toEqual(['#/sources', '#/settings', '#/help']);
    const toggle = container.querySelector<HTMLElement>('.sidebar-toggle')!;
    expect(toggle.getAttribute('aria-label')).toBe(t('nav.collapse'));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await act(async () => toggle.click());
    expect(document.documentElement.dataset.sidebar).toBe('collapsed');
    expect(window.localStorage.getItem('computedeck.sidebar')).toBe('collapsed');
    expect(toggle.getAttribute('aria-label')).toBe(t('nav.expand'));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // A rail shows icons only: each link names its page for the pointer.
    expect(container.querySelector('.sidebar a.nav-item')?.getAttribute('title')).toBe('Overview');
    await key('[');
    expect(document.documentElement.dataset.sidebar).toBe('expanded');
    expect(window.localStorage.getItem('computedeck.sidebar')).toBe('expanded');
    await key('k', { ctrlKey: true });
    await type(t('nav.collapse'));
    await key('Enter');
    expect(document.documentElement.dataset.sidebar).toBe('collapsed');
    // The next visit starts the way this one ended.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(container.querySelector('.sidebar-toggle')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('needs no toggle on a narrow window: every page is in the rail or the tab bar', async () => {
    wide(false);
    await render('jobs');
    expect(container.querySelector('.sidebar-toggle')).toBeNull();
    await key('[');
    expect(window.localStorage.getItem('computedeck.sidebar')).toBeNull();
    await key('k', { ctrlKey: true });
    await type(t('nav.collapse'));
    expect(options()).toHaveLength(0);
    await key('Escape');

    const tabs = container.querySelector('.tabbar')!;
    expect(tabs.getAttribute('aria-label')).toBe(t('nav.tabs'));
    expect([...tabs.querySelectorAll('a')].map((item) => item.getAttribute('href'))).toEqual(
      tabItems.map((item) => `#/${item.id}`),
    );
    expect(tabs.querySelector('[aria-current="page"]')?.textContent).toContain('Jobs');
    const more = tabs.querySelector<HTMLElement>('button')!;
    // What waits behind it is counted on it: a login, and a machine that SSH cannot enter.
    expect(more.querySelector('.nav-count')!.firstChild!.textContent).toBe('2');
    // A screen reader hears the sentence alone, not "2 2 connections".
    const heard = more.cloneNode(true) as HTMLElement;
    heard.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
    expect(heard.textContent).toBe(`${t('nav.more')} ${toFixText(1, 1)}`);
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('as links and as an app', () => {
  it('opens a row in a tab of its own with ⌘ or Ctrl, by click or by Enter', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await render('jobs?state=running');
    const row = container.querySelector<HTMLElement>('main [data-detail-key="job"]')!;
    const press = (target: Element, init: MouseEventInit) =>
      act(async () => {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
      });
    await press(row.querySelector('.item-name')!, { metaKey: true });
    await press(row, { ctrlKey: true });
    row.focus();
    await key('Enter', { ctrlKey: true });
    expect(open).toHaveBeenCalledTimes(3);
    for (const [url, target, features] of open.mock.calls) {
      const { hash, search } = new URL(String(url));
      expect(search).toBe('?demo=true');
      expect(hash).toMatch(/^#\/jobs\?/);
      expect(routeParams(hash).get('state')).toBe('running');
      expect(routeParams(hash).get('job')).toBe(row.dataset.detailId);
      expect([target, features]).toEqual(['_blank', 'noopener']);
    }
    // This page stays as it was; a plain click still opens the row here.
    expect(routeParams().get('job')).toBeNull();
    await press(row, {});
    expect(routeParams().get('job')).toBe(row.dataset.detailId);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('puts the number of items that need attention on the app icon, never the example ones', async () => {
    const setAppBadge = vi.fn(async (count: number) => void count);
    Object.defineProperty(navigator, 'setAppBadge', { value: setAppBadge, configurable: true });
    try {
      await render();
      expect(setAppBadge).toHaveBeenLastCalledWith(0);
      await act(async () => root.unmount());
      root = createRoot(container);
      window.history.replaceState(null, '', '/#/overview');
      await act(async () => root.render(<App />));
      await settle();
      expect(data.attention_count).toBeGreaterThan(0);
      expect(setAppBadge).toHaveBeenLastCalledWith(data.attention_count);
    } finally {
      delete (navigator as { setAppBadge?: unknown }).setAppBadge;
    }
  });
});
