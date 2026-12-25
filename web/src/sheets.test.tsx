// @vitest-environment jsdom
import { act, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { phoneMedia } from './breakpoints';
import App from './App';
import { api } from './api';
import { setLocale, t } from './i18n';
import { Popover } from './layers/Popover';
import { FocusView, Sheet } from './layers/Surface';
import { WatchButton } from './pages/Watch';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
const data = serverDemo();
let container: HTMLDivElement;
let root: Root;
/** Paths that the service answers with an error. */
let down: string[];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  window.localStorage.clear();
  setLocale('en');
  down = [];
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (down.some((prefix) => path.startsWith(prefix))) throw new Error('unavailable');
      if (path.startsWith('/dashboard')) return data;
      if (path === '/toolbox')
        return [{ id: 'notify', name: 'Notifications', enabled: true, permissions: [] }];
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function phone(touch = false) {
  const media = window.matchMedia('unused');
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...media,
    media: query,
    matches: query === phoneMedia || (touch && query === '(pointer: coarse)'),
  }));
}
const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
async function open(page: string) {
  window.history.replaceState(null, '', `/?demo=true#/${page}`);
  await act(async () => root.render(<App />));
  await settle();
  await settle();
}
const click = async (element: Element) => {
  await act(async () => (element as HTMLElement).click());
  await settle();
};
const button = (name: string) =>
  [...container.querySelectorAll('button')].find(
    (item) => item.textContent === name || item.getAttribute('aria-label') === name,
  )!;
/** A finger that goes down at 0, and moves or lifts at `y` after `ms`. */
function pointer(target: Element, type: string, y: number, ms = 0) {
  const event = new MouseEvent(type, { bubbles: true, clientY: y, button: 0 });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    isPrimary: { value: true },
    timeStamp: { value: ms },
  });
  act(() => void target.dispatchEvent(event));
}
function pull(target: Element, distance: number, ms = 1000) {
  pointer(target, 'pointerdown', 0);
  pointer(target, 'pointermove', distance, ms);
  pointer(target, 'pointerup', distance, ms);
}

it('follows a pull on the grabber or header, and closes only when pulled far or flicked', async () => {
  phone();
  const close = vi.fn();
  await act(async () =>
    root.render(
      <Sheet labelledBy="title" close={close} className="drawer">
        <header className="drawer-header">
          <h2 id="title">Job</h2>
          <button>Close</button>
        </header>
        <p>Body</p>
      </Sheet>,
    ),
  );
  const sheet = container.querySelector('dialog')!;
  const header = container.querySelector('h2')!;
  pointer(header, 'pointerdown', 0);
  pointer(header, 'pointermove', 60, 1000);
  expect(sheet.style.translate).toBe('0 60px');
  pointer(header, 'pointerup', 60, 2000);
  expect(sheet.style.translate).toBe('');
  // A button is for pressing, and content is for scrolling.
  pull(button('Close'), 200);
  pull(container.querySelector('p')!, 200);
  expect(close).not.toHaveBeenCalled();
  // Both stay in view while the content scrolls, and work there too.
  sheet.scrollTop = 10;
  pull(container.querySelector('.sheet-grabber')!, 100);
  expect(close).toHaveBeenCalledTimes(1);
  pull(header, 40, 20);
  expect(close).toHaveBeenCalledTimes(2);
});

it('gives a full-screen form no grabber', async () => {
  phone();
  await act(async () =>
    root.render(
      <FocusView labelledBy="title" close={() => {}}>
        <h2 id="title">Form</h2>
      </FocusView>,
    ),
  );
  expect(container.querySelector('.sheet-grabber')).toBeNull();
});

it('opens More on a phone as a sheet with a close button', async () => {
  phone();
  await open('jobs');
  const more = container.querySelector('.tabbar button')!;
  await click(more);
  const sheet = () => container.querySelector('dialog.more-sheet');
  expect(sheet()?.querySelector('a[href="#/settings"]')).not.toBeNull();
  expect(container.querySelector('.sidebar.open')).toBeNull();
  await click(button(t('common.close')));
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(more);
  await click(more);
  pull(sheet()!.querySelector('.sheet-grabber')!, 120);
  await settle();
  expect(sheet()).toBeNull();
});

it('closes the status panel by a pull on its title, and by going back', async () => {
  phone(true);
  await open('jobs');
  const pill = container.querySelector('.health-pill')!;
  const panel = () => container.querySelector('dialog.touch-popover');
  await click(pill);
  pull(panel()!.querySelector('h2')!, 120);
  await settle();
  expect(panel()).toBeNull();
  await click(pill);
  expect(panel()).not.toBeNull();
  window.history.replaceState(null, '', '/?demo=true#/activity');
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
  await settle();
  expect(panel()).toBeNull();
});

it('closes a popover by going back, though the page behind it renders first', async () => {
  const close = vi.fn();
  let render = () => {};
  function Page() {
    const [, setCount] = useState(0);
    render = () => flushSync(() => setCount((count) => count + 1));
    return (
      <Popover anchor={document.body} labelledBy="title" close={() => close()}>
        <h2 id="title">Status</h2>
      </Popover>
    );
  }
  // The router listens before the popover does, and renders the page at once.
  const router = () => render();
  window.addEventListener('popstate', router);
  await act(async () => root.render(<Page />));
  act(() => void window.dispatchEvent(new PopStateEvent('popstate')));
  window.removeEventListener('popstate', router);
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ['below a button at the top, however long it is', 10, 2000, '46px', innerHeight - 54],
  [
    'above a button at the bottom',
    innerHeight - 50,
    300,
    `${innerHeight - 354}px`,
    innerHeight - 62,
  ],
  ['below when it fits there', 300, 200, '336px', innerHeight - 344],
])('opens a popover %s', async (_, top, height, expected, room) => {
  const anchor = document.createElement('button');
  anchor.getBoundingClientRect = () => new DOMRect(100, top, 80, 32);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(height - 2);
  await act(async () =>
    root.render(
      <Popover anchor={anchor} labelledBy="title" close={() => {}}>
        <h2 id="title">Status</h2>
      </Popover>,
    ),
  );
  const { style } = container.querySelector<HTMLElement>('.layer-popover')!;
  // The button itself stays in view, and a longer panel scrolls.
  expect([style.top, style.maxHeight]).toEqual([expected, `${room}px`]);
});

/** "Save view" stands in the job list's menu. */
async function saveView() {
  await click(button(t('jobs.more')));
  const items = [...document.querySelectorAll('[role^="menuitem"]')];
  await click(items.find((item) => item.textContent === t('views.save'))!);
}

it('says which jobs a saved view opens on, as its count covers all of them', async () => {
  await open('jobs?state=failed');
  await saveView();
  const dialog = () => container.querySelector('dialog')!.textContent;
  expect(dialog()).toContain(t('views.opensOn', { state: t('jobs.failed24h') }));
  await click(button(t('common.cancel')));
  await open('jobs');
  await saveView();
  expect(dialog()).not.toContain('Opens on');
});

it('says what a saved view still needs instead of leaving Save dead', async () => {
  await open('jobs');
  await saveView();
  const dialog = container.querySelector('dialog')!;
  const name = dialog.querySelector<HTMLInputElement>('#view-name')!;
  const save = dialog.querySelector<HTMLButtonElement>('.button.primary')!;
  expect(save.disabled).toBe(false);
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, value);
    name.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await act(async () => type(' '));
  expect(name.validity.valid).toBe(false);
  await act(async () => type('Picked'));
  await act(async () => {
    const include = dialog.querySelector('select')!;
    include.value = 'selection';
    include.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click(save);
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(t('views.chooseJob'));
});

it('keeps a list of tools that failed to load apart from an empty one, and retries', async () => {
  down = ['/toolbox'];
  await open('toolbox');
  expect(container.textContent).toContain(t('page.failed'));
  expect(container.textContent).not.toContain(t('toolbox.empty'));
  // The tools' pages stay reachable while their switches are unknown.
  expect(container.querySelector('.page-nav a[href="#/notify"]')).not.toBeNull();
  down = [];
  await click(button(t('common.retry')));
  expect(container.textContent).not.toContain(t('page.failed'));
  expect(container.querySelector('.installed .item')).not.toBeNull();
});

it('does not call Notifications off while the tools are unknown', async () => {
  down = ['/toolbox'];
  await open('notify');
  expect(container.textContent).toContain(t('page.failed'));
  expect(container.textContent).not.toContain(t('notify.off'));
});

it('offers to read the tools again from a watch button', async () => {
  const notify = vi.fn();
  const reload = vi.fn(async () => {});
  const ctx = { tools: [], toolsPending: 'failed', notify, reload } as unknown as Ctx;
  await act(async () => root.render(<WatchButton sourceId="s" job="1" name="train" ctx={ctx} />));
  await click(button(t('watch.job')));
  notify.mock.calls[0][2].run();
  expect(reload).toHaveBeenCalledOnce();
});

it.each([
  ['activity', '/events'],
  ['usage', '/history'],
])('Refresh reads %s again and then says how it went', async (page, path) => {
  down = [path];
  await open(page);
  const reads = () => vi.mocked(api).mock.calls.filter(([url]) => url.startsWith(path)).length;
  const toasts = () => [...container.querySelectorAll('.toast')].map((toast) => toast.textContent);
  let before = reads();
  await click(button(t('topbar.refresh')));
  expect(reads()).toBeGreaterThan(before);
  expect(toasts().join()).toContain(t('error.refresh'));
  expect(toasts().join()).not.toContain(t('toast.demoReloaded'));
  down = [];
  before = reads();
  await click(button(t('topbar.refresh')));
  expect(reads()).toBeGreaterThan(before);
  // The success takes the place of the failure.
  expect(toasts().join()).toContain(t('toast.demoReloaded'));
  expect(toasts().join()).not.toContain(t('error.refresh'));
});

it('does not say example data was reloaded when the dashboard cannot be reached', async () => {
  await open('overview');
  down = ['/dashboard'];
  await click(button(t('topbar.refresh')));
  expect(container.textContent).toContain(t('error.refresh'));
  expect(container.textContent).not.toContain(t('toast.demoReloaded'));
});
