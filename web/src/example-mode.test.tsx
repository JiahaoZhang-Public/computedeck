// @vitest-environment jsdom
import { act } from 'react';
import { createHmac, webcrypto } from 'node:crypto';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Puzzle } from 'lucide-react';
import App from './App';
import { api } from './api';
import { setToken } from './token';
import { registerWebPlugin } from './plugins';
import { corePages } from './routes';
import { serverDemo } from './test-server';
import { EMPTY_RULE } from './notify';
import { setLocale, t } from './i18n';

const data = serverDemo();
let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
const channel = { id: 'channel-1', name: 'Updates', kind: 'email', config: {} };

registerWebPlugin({
  id: 'example-test',
  pages: [
    {
      id: 'example-plugin',
      label: 'Plugin',
      icon: Puzzle,
      render: ({ request }) => (
        <button
          onClick={() => {
            void request('/plugins/example/save', {}, 'PUT').catch(() => undefined);
          }}
        >
          Save plugin
        </button>
      ),
    },
  ],
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  HTMLElement.prototype.scrollTo = vi.fn();
  window.localStorage.clear();
  window.localStorage.setItem('computedeck.chatName', 'alice');
  window.history.replaceState(null, '', '/?remote=1&demo=true');
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (path: string) => {
    let result: unknown = [];
    if (path.startsWith('/api/dashboard')) result = data;
    else if (path.startsWith('/api/history'))
      result = {
        points: data.history,
        rollups: {
          start: new Date(Date.now() - 86400000).toISOString(),
          end: new Date().toISOString(),
          buckets: [],
        },
      };
    else if (path === '/api/marketplace') result = { marketplaces: [], plugins: [] };
    else if (path === '/api/settings') result = {};
    else if (path === '/api/health') result = { polling: true, plugins: {} };
    else if (path === '/api/toolbox')
      result = ['notify', 'chat'].map((id) => ({
        id,
        enabled: true,
        settings: [],
        values: {},
        secrets: [],
      }));
    else if (path.startsWith('/api/plugins/notify?'))
      result = {
        channels: [channel],
        rules: [{ ...EMPTY_RULE, id: 'rule-1', name: 'Failures', channels: [channel.id] }],
        kinds: [{ kind: 'email', label: { en: 'Email' }, fields: [] }],
        event_types: ['job.failed'],
        placeholders: [],
        log: [],
        ai_ready: false,
      };
    else if (path === '/api/plugins/chat')
      result = {
        channels: [{ id: 'general', label: 'General', kind: 'general' }],
        max_file_mb: 25,
      };
    else if (path.startsWith('/api/plugins/chat/messages'))
      result = [
        {
          id: 1,
          channel: 'general',
          at: new Date().toISOString(),
          author: 'bob',
          body: 'Ready',
          attachment: null,
        },
      ];
    return new Response(JSON.stringify(result));
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  setToken('');
  setLocale('en');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(page: string, locale: 'en' | 'zh-CN' = 'en') {
  setLocale(locale);
  window.localStorage.setItem('computedeck.locale', locale);
  window.history.replaceState(null, '', `/?remote=1&demo=true#/${page}`);
  await act(async () => root.render(<App />));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

async function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  await act(async () => (element as HTMLElement).click());
}

function button(text: string) {
  return [...container.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text,
  );
}

/** Example mode's own cross, beside its label. */
function leaveExample() {
  return container.querySelector(`.example-mode button[aria-label="${t('banner.demoOff')}"]`);
}

function expectOnlyReads() {
  expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
  expect(
    fetchMock.mock.calls
      .map(([, init]) => init?.method ?? 'GET')
      .every((method) => method === 'GET'),
  ).toBe(true);
}

it.each([...corePages, 'example-plugin'])('keeps page actions read-only on %s', async (page) => {
  await open(page);
  expect(container.querySelector('.example-mode')).not.toBeNull();
  // Exercise every initially rendered page/drawer action, including disabled controls.
  // The mode switch itself is exercised separately below.
  const buttons = [...container.querySelectorAll('main button, .topbar button')].filter(
    (item) => !item.closest('.example-mode'),
  );
  expect(buttons.length).toBeGreaterThan(0);
  for (const item of buttons) {
    if (item.isConnected) await click(item);
  }
  expect(window.location.search).toContain('demo=true');
  expectOnlyReads();
});

it.each(['en', 'zh-CN'] as const)(
  'refuses Notify test, delete and editor saves in %s',
  async (locale) => {
    await open('notify', locale);
    // The row menus are their own chunk; until it arrives an inert copy holds their place.
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    // Nothing is grey: each control looks as usual and says why nothing happens.
    const controls = [
      ...container.querySelectorAll<HTMLElement>(
        '.notify button:not([aria-haspopup]), .notify [role="switch"]',
      ),
    ];
    expect(controls.length).toBeGreaterThan(2);
    for (const control of controls) {
      expect((control as HTMLButtonElement).disabled).toBe(false);
      await click(control);
    }
    expect(container.textContent).toContain(t('toast.demoReadOnly'));
    // Edit and Remove sit behind each row's menu.
    for (const change of [t('common.remove'), t('common.edit')]) {
      await click(container.querySelector('.notify-actions button[aria-haspopup]'));
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      await click(
        [...document.querySelectorAll('[role="menuitem"]')].find(
          (item) => item.textContent === change,
        ),
      );
    }
    expect(container.querySelector('form.inline-editor, .confirm-dialog')).toBeNull();
    expectOnlyReads();
  },
);

it.each(['en', 'zh-CN'] as const)(
  'refuses Chat send, delete and attachment upload in %s',
  async (locale) => {
    await open('chat', locale);
    // The service's channels name its real connections: example data never asks for them.
    expect(fetchMock.mock.calls.filter(([path]) => String(path).includes('/plugins/chat'))).toEqual(
      [],
    );
    expect(container.querySelector('.chat-channels')!.textContent).toContain('Cluster A');
    // Named after whoever wrote the message, so the start of the name is what finds it.
    const remove = t('chat.removeFrom', { author: '|' }).split('|')[0];
    await click(container.querySelector(`button[aria-label^="${remove}"]`));
    expect(container.textContent).toContain(t('toast.demoReadOnly'));
    const textarea = container.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        'Hello',
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(t('chat.send')));
    expect(container.querySelector('.chat-compose')?.textContent).toContain(
      t('toast.demoReadOnly'),
    );
    const input = container.querySelector('input[type=file]')!;
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [new File(['notes'], 'notes.txt')] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(button(t('chat.send')));
    expect(container.querySelector('.chat-compose')?.textContent).toContain(
      t('toast.demoReadOnly'),
    );
    expectOnlyReads();
  },
);

it('preserves other query parameters and the route when toggling and reloading', async () => {
  await open('jobs');
  await click(leaveExample());
  expect(window.location.search).toBe('?remote=1');
  expect(window.location.hash).toBe('#/jobs');
  expect(container.querySelector('.example-mode')).toBeNull();
  await act(async () => {
    window.location.hash = '#/settings';
    await vi.dynamicImportSettled();
  });
  await click(container.querySelector('#settings-demo')!);
  expect(window.location.search).toBe('?remote=1&demo=true');
  expect(window.location.hash).toBe('#/settings');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App />));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(container.querySelector('.example-mode')?.textContent).toContain(t('banner.demo'));
  expectOnlyReads();
});

it('shows the data its address names after Back over the switch', async () => {
  await open('jobs');
  await act(async () => {
    window.location.hash = '#/settings';
    await vi.dynamicImportSettled();
  });
  await click(container.querySelector('#settings-demo'));
  expect(window.location.search).toBe('?remote=1');
  const reads = () =>
    fetchMock.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith('/api/dashboard'));
  expect(reads().at(-1)).not.toContain('demo=true');
  // The entry before was left with example data on.
  await act(async () => {
    const back = new Promise((done) => window.addEventListener('popstate', done, { once: true }));
    window.history.back();
    await back;
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(window.location.search).toBe('?remote=1&demo=true');
  expect(container.querySelector('.example-mode')).not.toBeNull();
  expect(reads().at(-1)).toContain('demo=true');
});

it.each([
  ['diagnosis', '#attention button'],
  ['drawer', '.job-rows .item-open'],
  ['health panel', '.health-pill'],
])('closes the %s when leaving example mode', async (kind, selector) => {
  await open(kind === 'drawer' ? 'jobs' : 'overview');
  await click(container.querySelector(selector));
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  await click(leaveExample());
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(container.querySelector('.example-mode')).toBeNull();
  expectOnlyReads();
});

it.each(['en', 'zh-CN'] as const)(
  'unlocks the token gate without leaving example mode in %s',
  async (locale) => {
    vi.stubGlobal('crypto', webcrypto);
    const read = fetchMock.getMockImplementation()!;
    let unlocked = false;
    let dashboardLoaded!: () => void;
    const authenticatedDashboard = new Promise<void>((resolve) => {
      dashboardLoaded = resolve;
    });
    fetchMock.mockImplementation(async (path: string, init: RequestInit) => {
      if (path === '/api/session') {
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({ token: 'example-access-token' });
        unlocked = true;
        return new Response(JSON.stringify({ token: 'example-session' }));
      }
      if (path.startsWith('/api/ping?')) {
        const challenge = new URL(path, window.location.origin).searchParams.get(
          'session_challenge',
        );
        const proof = createHmac('sha256', 'example-session')
          .update(`computedeck-browser:${challenge}`)
          .digest('hex');
        return new Response(JSON.stringify({ session_proof: proof }));
      }
      if (path.startsWith('/api/dashboard')) {
        if (!unlocked) return new Response('{}', { status: 401 });
        expect(new Headers(init.headers).get('X-ComputeDeck-Token')).toBe('example-session');
        dashboardLoaded();
      }
      return read(path, init);
    });
    await open('overview', locale);
    const input = container.querySelector('.token-gate input')!;
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'example-access-token',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(t('token.save')));
    await act(async () => authenticatedDashboard);
    expect(unlocked).toBe(true);
    expect(container.querySelector('.token-gate')).toBeNull();
    expect(container.querySelector('.example-mode')).not.toBeNull();
    expect(window.location.search).toContain('demo=true');
    // The pill is back to the age of the example's own figures, a minute or more later where
    // the tests before this one took their time.
    const pill = container.querySelector('.health-pill')!;
    const ages = [0, 1, 2, 3, 4].map((late) =>
      t('health.updated', { time: t('health.ages', { from: 3 + late, to: 8 + late }) }),
    );
    expect(ages).toContain(pill.textContent);
    expect(pill.getAttribute('aria-label')).toContain(pill.textContent!);
    await expect(api('/refresh', {})).rejects.toThrow(t('toast.demoReadOnly'));
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe('/api/session');
  },
);

it.each(['en', 'zh-CN'] as const)(
  'opens the unlisted gallery and compatibility state in %s without writes',
  async (locale) => {
    await open('__gallery', locale);
    expect(container.querySelector('h1')?.textContent).toBe(t('gallery.title'));
    expect(container.querySelector('main')?.getAttribute('aria-busy')).toBe('false');
    expect(container.querySelector('.gallery')).not.toBeNull();
    expect(container.querySelector('nav a[href="#/__gallery"]')).toBeNull();
    await act(async () => {
      window.history.replaceState(null, '', '/?demo=true#/__gallery?compat');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(container.querySelectorAll('[data-token]')).toHaveLength(21);
    await click(container.querySelector('.gallery .primary-button'));
    expectOnlyReads();
  },
);
