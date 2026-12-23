// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { FindClusters } from './FindClusters';
import { setLocale, t } from './i18n';
import { SetupGuide } from './pages/SetupGuide';
import { onSourcesAdded } from './sourceActions';
import { loadSshHosts } from './sshHosts';
import type { Ctx } from './pages/shared';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
vi.mock('./sshHosts', () => ({
  loadSshHosts: vi.fn(),
  useSshHosts: vi.fn(() => vi.mocked(loadSshHosts)(false) as unknown),
}));

const host = (alias: string, changes = {}) => ({
  alias,
  hostname: `${alias}.example.org`,
  user: 'alice',
  proxy_jump: null,
  code_host: false,
  ...changes,
});
const row = (alias: string, changes = {}) => ({
  alias,
  status: 'found',
  driver: 'slurm',
  name: alias,
  username: 'alice',
  options: {},
  cluster_id: null,
  cluster_name: null,
  gpus: [],
  context: null,
  needs_python: false,
  exists: false,
  same_as: null,
  ...changes,
});
const choices = {
  hosts: [
    host('cluster-a'),
    host('down'),
    host('gpu-box'),
    host('old'),
    host('github.com', { code_host: true }),
  ],
  cloud: [],
};
const found = [
  row('cluster-a', { name: 'orion', cluster_name: 'orion' }),
  row('down', {
    status: 'failed',
    driver: null,
    cause: 'authentication',
    advice: { en: 'Check the key.', 'zh-CN': '检查密钥。' },
    detail: 'Permission denied (publickey).',
  }),
  row('gpu-box', { driver: 'ssh', username: '', gpus: [{ name: 'RTX 4090', count: 4 }] }),
];

let container: HTMLDivElement;
let root: Root;
let bulk: { created: unknown[]; failed: unknown[] };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  bulk = { created: [{ id: 'orion-alice' }, { id: 'gpu-box-ssh' }], failed: [] };
  vi.mocked(api)
    .mockReset()
    .mockImplementation(((
      path: string,
      body?: unknown,
      _method?: string,
      progress?: { onRows: (rows: unknown) => void },
    ) => {
      if (path.startsWith('/discover') && !body) return Promise.resolve(choices);
      if (path === '/discover') {
        progress!.onRows(found.slice(0, 1));
        progress!.onRows(found);
        return Promise.resolve(found);
      }
      return Promise.resolve(path === '/sources/bulk' ? bulk : {});
    }) as typeof api);
  setLocale('en');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (onClose = vi.fn()) =>
  act(async () =>
    root.render(
      <FindClusters
        demo={false}
        where="this computer"
        sources={[{ ssh_alias: 'old' } as never]}
        onClose={onClose}
      />,
    ),
  );
const box = (alias: string) =>
  [...container.querySelectorAll('li')]
    .find((item) => item.querySelector('strong')!.textContent === alias)!
    .querySelector<HTMLInputElement>('input[type=checkbox]')!;
const primary = () => container.querySelector<HTMLButtonElement>('button.primary')!;
// What Enter in a field does, and Enter or Space on the focused button.
const submit = () => act(async () => container.querySelector('form')!.requestSubmit());
const posts = () => vi.mocked(api).mock.calls.filter((call) => call[1] !== undefined);

it('connects nowhere until asked, and leaves Git servers and added hosts unticked', async () => {
  await show();
  expect(posts()).toEqual([]);
  expect(['cluster-a', 'down', 'gpu-box', 'old', 'github.com'].map((a) => box(a).checked)).toEqual([
    true,
    true,
    true,
    false,
    false,
  ]);
  expect(container.textContent).toContain(t('find.exists'));
  expect(primary().textContent).toBe(t('find.look', { count: 3 }));
});

it('looks once, says what each host is and adds them with one click', async () => {
  const close = vi.fn();
  const added = vi.fn();
  const off = onSourcesAdded(added);
  await show(close);
  await submit();
  expect(posts()[0][1]).toEqual({ aliases: ['cluster-a', 'down', 'gpu-box'] });
  const text = container.textContent!;
  expect(text).toContain('Slurm · orion · alice');
  expect(text).toContain('GPU machine · 4 × RTX 4090');
  expect(text).toContain(t('find.cause.authentication'));
  expect(text).toContain('Check the key.');
  expect(text).toContain('Permission denied (publickey).');
  expect(box('down').disabled).toBe(true);
  expect(document.activeElement).toBe(primary());
  expect(primary().textContent).toBe(t('find.add', { count: 2 }));
  expect(container.querySelector('[role=status]')!.textContent).toBe(t('find.ready', { count: 2 }));
  const name = container.querySelector<HTMLInputElement>(
    `[aria-label="${t('find.nameFor', { alias: 'gpu-box' })}"]`,
  )!;
  // The box says what it holds, to sighted readers too.
  expect(name.closest('label')!.textContent).toBe(t('find.name'));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Lab');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await submit();
  expect(posts()[1].slice(0, 2)).toEqual([
    '/sources/bulk',
    {
      sources: [
        {
          name: 'orion',
          driver: 'slurm',
          ssh_alias: 'cluster-a',
          username: 'alice',
          options: {},
        },
        { name: 'Lab', driver: 'ssh', ssh_alias: 'gpu-box', options: {} },
      ],
    },
  ]);
  expect(added).toHaveBeenCalledWith(['orion-alice', 'gpu-box-ssh']);
  expect(close).toHaveBeenCalled();
  off();
});

it('stays open and names the source that could not be added', async () => {
  bulk = {
    created: [{ id: 'orion-alice' }],
    failed: [{ index: 1, error: { code: 'source_exists' } }],
  };
  const close = vi.fn();
  await show(close);
  await submit();
  await submit();
  expect(close).not.toHaveBeenCalled();
  expect(container.textContent).toContain(t('msg.source_exists'));
  // Only the one that failed is still offered.
  expect(primary().textContent).toBe(t('find.add', { count: 1 }));
});

it('takes an unticked host out and says why a refused request failed', async () => {
  await show();
  await act(async () => box('gpu-box').click());
  expect(primary().textContent).toBe(t('find.look', { count: 2 }));
  vi.mocked(api).mockRejectedValueOnce(new Error('Example data is read-only'));
  await submit();
  expect(container.querySelector('[role=alert]')!.textContent).toContain('read-only');
  expect(box('cluster-a').disabled).toBe(false);
});

it('takes a tick off a result without losing the row', async () => {
  await show();
  await submit();
  await act(async () => box('gpu-box').click());
  expect(box('gpu-box').checked).toBe(false);
  expect(primary().textContent).toBe(t('find.add', { count: 1 }));
  await act(async () => box('gpu-box').click());
  expect(primary().textContent).toBe(t('find.add', { count: 2 }));
});

it('adds cloud keys without looking at any host', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    hosts: [],
    cloud: [{ driver: 'runpod', name: 'RunPod', credential: 'env:RUNPOD_API_KEY' }],
  });
  await show();
  expect(container.textContent).toContain(t('find.cloudKey', { reference: 'RUNPOD_API_KEY' }));
  expect(primary().textContent).toBe(t('find.add', { count: 1 }));
  await submit();
  expect(posts()[0].slice(0, 2)).toEqual([
    '/sources/bulk',
    { sources: [{ name: 'RunPod', driver: 'runpod', credential: 'env:RUNPOD_API_KEY' }] },
  ]);
});

it.each([
  [[host('cluster-a')], true],
  [[], false],
])('leads the first run with finding only when there are hosts (%#)', async (hosts, leads) => {
  vi.mocked(loadSshHosts).mockReturnValue(hosts as never);
  const configure = vi.fn();
  const ctx = { drivers: [], configure, toggleDemo: vi.fn() } as unknown as Ctx;
  await act(async () => root.render(<SetupGuide ctx={ctx} />));
  const button = [...container.querySelectorAll('button')].find(
    (item) => item.textContent === t('find.title'),
  );
  expect(!!button).toBe(leads);
  if (button) {
    await act(async () => button.click());
    expect(configure).toHaveBeenCalledWith(undefined, { driver: 'find' });
  }
});
