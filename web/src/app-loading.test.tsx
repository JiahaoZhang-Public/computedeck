// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { LocaleGate } from './app/LocaleGate';
import * as i18n from './i18n';
import { api } from './api';
import { stateName } from './standing';
import { serverDemo } from './test-server';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.history.replaceState(null, '', '/?demo=true#/settings');
  window.localStorage.clear();
  i18n.setLocale('en');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  i18n.setLocale('en');
});
async function render(element: ReactNode) {
  await act(async () => root.render(<StrictMode>{element}</StrictMode>));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}
async function choose(language: i18n.Locale) {
  const select = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${i18n.t('settings.language')}"]`,
  );
  expect(select).not.toBeNull();
  await act(async () => {
    select!.value = language;
    select!.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
function mockDashboard(settings: Promise<unknown> = Promise.resolve({ language: 'en' })) {
  const data = serverDemo();
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/settings') return settings;
      if (path === '/health') return null;
      return [];
    });
}

it.each(['en', 'zh-CN'] as const)(
  'keeps startup in %s while loading, and allows retry after failure',
  async (language) => {
    window.localStorage.setItem('computedeck.locale', language);
    vi.spyOn(i18n, 'localeLoaded').mockReturnValue(false);
    const first = deferred<void>();
    const next = deferred<void>();
    const load = vi.spyOn(i18n, 'loadLocale').mockReturnValue(first.promise);
    await render(<LocaleGate>{() => <main>Ready</main>}</LocaleGate>);
    expect(container.querySelector('main')).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')?.getAttribute('lang')).toBe(language);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      language === 'en' ? 'Loading…' : '正在加载…',
    );
    expect(load).toHaveBeenCalledWith(language);
    await act(async () => first.reject(new Error('offline')));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      language === 'en' ? 'Could not load the language. Try again.' : '无法加载语言，请重试。',
    );
    load.mockReturnValue(next.promise);
    await act(async () => container.querySelector('button')!.click());
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => next.resolve());
    expect(container.querySelector('main')?.textContent).toBe('Ready');
  },
);

it.each([
  ['computedeck.locale', 'en'],
  ['computedeck.locale', 'zh-CN'],
  ['computedeck.serverLocale', 'en'],
  ['computedeck.serverLocale', 'zh-CN'],
] as const)('uses the loaded language when %s changes while %s loads', async (key, language) => {
  mockDashboard(deferred<unknown>().promise);
  window.localStorage.setItem(key, language);
  vi.spyOn(i18n, 'localeLoaded').mockReturnValue(false);
  const pending = deferred<void>();
  const load = vi.spyOn(i18n, 'loadLocale').mockReturnValue(pending.promise);
  const select = vi.spyOn(i18n, 'setLocale');
  await render(<App />);
  expect(container.querySelector('main')).toBeNull();
  expect(load).toHaveBeenCalledWith(language);
  const next = language === 'en' ? 'zh-CN' : 'en';
  window.localStorage.setItem(key, next);
  await act(async () => pending.resolve());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(document.documentElement.lang).toBe(language);
  expect(container.querySelector('h1')?.textContent).toBe(language === 'en' ? 'Settings' : '设置');
  expect(select).toHaveBeenCalledWith(language);
  expect(select).not.toHaveBeenCalledWith(next);
  expect(window.localStorage.getItem(key)).toBe(next);
});

it('keeps the active language and device preference when another dictionary fails', async () => {
  mockDashboard();
  window.localStorage.setItem('computedeck.locale', 'en');
  await render(<App />);
  const pending = deferred<void>();
  vi.spyOn(i18n, 'loadLocale').mockReturnValue(pending.promise);
  await choose('zh-CN');
  expect(document.documentElement.lang).toBe('en');
  expect(container.querySelector('h1')?.textContent).toBe('Settings');
  const language = container.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!;
  expect(language.value).toBe('zh-CN');
  expect(language.getAttribute('aria-busy')).toBe('true');
  await act(async () => pending.reject(new Error('offline')));
  expect(language.value).toBe('en');
  expect(language.getAttribute('aria-busy')).toBe('false');
  expect(document.documentElement.lang).toBe('en');
  expect(window.localStorage.getItem('computedeck.locale')).toBe('en');
  expect(container.querySelector('.toasts[role="status"] .toast.error')?.textContent).toContain(
    i18n.t('error.locale'),
  );
});

it('lets the newest device selection win over a slower dictionary load', async () => {
  mockDashboard();
  window.localStorage.setItem('computedeck.locale', 'en');
  await render(<App />);
  const pending = deferred<void>();
  vi.spyOn(i18n, 'loadLocale').mockImplementation((language) =>
    language === 'zh-CN' ? pending.promise : Promise.resolve(),
  );
  await choose('zh-CN');
  await choose('en');
  await act(async () => pending.resolve());
  expect(document.documentElement.lang).toBe('en');
  expect(container.querySelector('h1')?.textContent).toBe('Settings');
  expect(window.localStorage.getItem('computedeck.locale')).toBe('en');
});

it('does not let a late server preference replace a device selection', async () => {
  const settings = deferred<unknown>();
  mockDashboard(settings.promise);
  await render(<App />);
  await choose('zh-CN');
  await act(async () => settings.resolve({ language: 'en' }));
  expect(document.documentElement.lang).toBe('zh-CN');
  expect(container.querySelector('h1')?.textContent).toBe('设置');
  expect(window.localStorage.getItem('computedeck.locale')).toBe('zh-CN');
});

it('keeps the language of the browser while nobody chose one for the server', async () => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
  // Left by an earlier version, which took the server's default for a choice.
  window.localStorage.setItem('computedeck.serverLocale', 'en');
  mockDashboard(Promise.resolve({ language: 'en', language_set: false }));
  await render(<App />);
  expect(document.documentElement.lang).toBe('zh-CN');
  expect(window.localStorage.getItem('computedeck.serverLocale')).toBe('zh-CN');
  expect(window.localStorage.getItem('computedeck.locale')).toBeNull();
});

it('remembers the server language for startup, then follows a changed server default', async () => {
  mockDashboard(Promise.resolve({ language: 'zh-CN' }));
  await render(<App />);
  expect(document.documentElement.lang).toBe('zh-CN');
  expect(i18n.rememberedServerLocale()).toBe('zh-CN');
  expect(i18n.storedLocale()).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(container);
  const settings = deferred<unknown>();
  mockDashboard(settings.promise);
  const load = vi.spyOn(i18n, 'loadLocale');
  await render(<App />);
  expect(container.querySelector('h1')?.textContent).toBe('设置');
  expect(load.mock.calls.every(([language]) => language === 'zh-CN')).toBe(true);
  expect(load).toHaveBeenCalledWith('zh-CN');
  await act(async () => settings.resolve({ language: 'en' }));
  expect(container.querySelector('h1')?.textContent).toBe('Settings');
  expect(i18n.rememberedServerLocale()).toBe('en');
  expect(i18n.storedLocale()).toBeNull();
});

it.each(['en', 'zh-CN'] as const)(
  'shows a named, recoverable error for a failed lazy form in %s',
  async (language) => {
    i18n.setLocale(language);
    const { lazyView } = await import('./app/lazyView');
    const { Suspense } = await import('react');
    const Form = lazyView(async () => {
      throw new Error('offline');
    }, 'modal-title');
    await render(
      <div role="dialog" aria-labelledby="modal-title">
        <Suspense fallback="loading">
          <Form />
        </Suspense>
      </div>,
    );
    expect(container.querySelector('strong#modal-title')?.textContent).toBe(i18n.t('form.failed'));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(i18n.t('error.chunk'));
    expect(container.querySelector('button')?.textContent).toBe(i18n.t('common.retry'));
  },
);

it('loads a read-only snapshot on an inactive desktop and refreshes without collecting', async () => {
  window.history.replaceState(null, '', '/?remote=1&readonly=1#/overview');
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  mockDashboard();
  await render(<App />);
  expect(container.querySelector('main')?.getAttribute('aria-busy')).toBe('false');
  expect(container.querySelector('.example-mode')?.textContent).toBe(i18n.t('viewer.label'));
  expect(container.querySelector('.attention-dismiss')).toBeNull();
  hidden.mockReturnValue(false);
  vi.mocked(api).mockClear();
  const refresh = container.querySelector<HTMLButtonElement>(
    '.topbar button[title="' + i18n.t('viewer.reload') + '"]',
  )!;
  await act(async () => refresh.click());
  const paths = vi.mocked(api).mock.calls.map(([path]) => path);
  expect(paths).toContain('/dashboard?demo=false');
  expect(paths).not.toContain('/refresh');
});

it('says a failed check in the list behind the panel at once', async () => {
  const data = serverDemo();
  const item = {
    ...data.instances.find((entry) => entry.name === 'dev-box')!,
    state: 'unknown',
    ssh_status: 'unverified' as const,
    last_probe_attempt: null,
  };
  data.mode = 'live';
  data.instances = [item];
  data.sources = [];
  data.attention = [];
  let read = data;
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path.includes('/probe')) {
        // The service keeps what failed, and answers with the error.
        read = { ...data, instances: [{ ...item, ssh_status: 'error' }] };
        throw new Error('SSH timed out');
      }
      if (path.startsWith('/dashboard')) return read;
      return path === '/settings' ? { language: 'en' } : path === '/health' ? null : [];
    });
  window.history.replaceState(null, '', `/?demo=false#/cloud?instance=${item.id}`);
  await render(<App />);
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const row = () => container.querySelector('.job-rows .item')!.textContent;
  expect(row()).toContain(stateName('unread'));
  const check = [...container.querySelectorAll<HTMLButtonElement>('.drawer-actions button')].find(
    (button) => button.textContent === i18n.t('instance.probe'),
  )!;
  await act(async () => check.click());
  expect(row()).toContain(stateName('failing'));
});

it('opens GPUs on the machines where there are machines and no cluster', async () => {
  const data = serverDemo();
  data.sources = data.sources.filter((source) => source.kind !== 'cluster');
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      return path === '/settings' ? { language: 'en' } : path === '/health' ? null : [];
    });
  window.history.replaceState(null, '', '/?demo=false#/overview');
  await render(<App />);
  const link = [...container.querySelectorAll('nav a')].find(
    (entry) => entry.textContent === i18n.t('nav.gpus'),
  )!;
  expect(link.getAttribute('href')).toBe('#/cloud');
});
