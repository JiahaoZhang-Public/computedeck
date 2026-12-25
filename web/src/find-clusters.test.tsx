// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { FindClusters } from './FindClusters';
import { setLocale, t } from './i18n';
import { FocusView } from './layers/Surface';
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
    host('web-server'),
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
    detail: 'Permission denied (publickey,password).',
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

const show = (onClose = vi.fn(), sources: object[] = []) =>
  act(async () =>
    root.render(
      <FindClusters
        demo={false}
        where="this computer"
        sources={[{ ssh_alias: 'old' }, ...sources] as never}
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

it('connects nowhere until asked, and leaves what is plainly no cluster unticked', async () => {
  await show();
  expect(posts()).toEqual([]);
  const aliases = ['cluster-a', 'down', 'gpu-box', 'old', 'github.com', 'web-server'];
  expect(aliases.map((alias) => box(alias).checked)).toEqual([
    true,
    true,
    true,
    false,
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
  // A host that failed says what happened and exactly what to do.
  expect(text).toContain(t('find.cause.authentication', { alias: 'down' }));
  expect(text).toContain(t('find.fix.authentication'));
  expect([...container.querySelectorAll('code')].map((code) => code.textContent)).toContain(
    'ssh-copy-id down',
  );
  expect(text).toContain('Check the key.');
  expect(text).toContain('Permission denied (publickey,password).');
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
  // The host that failed keeps the dialog open; what was added says so on its own row.
  expect(close).not.toHaveBeenCalled();
  expect(container.textContent!.split(t('find.added.reading'))).toHaveLength(3);
  // It is done; another try at the host that failed is there, not in blue.
  expect(primary().textContent).toBe(t('common.done'));
  await submit();
  expect(posts().at(-1)![1]).toEqual({ aliases: ['down'] });
  off();
});

it('says on the row what the first reading of an added connection found', async () => {
  await show();
  await submit();
  await submit();
  await show(vi.fn(), [
    { id: 'orion-alice', name: 'orion', status: 'ok', last_attempt: 'x', last_success: 'x' },
    {
      id: 'gpu-box-ssh',
      name: 'gpu-box',
      status: 'error',
      last_attempt: 'x',
      error: { code: 'ssh_timeout' },
    },
  ]);
  expect(container.textContent).toContain(t('find.added.read'));
  expect(container.textContent).toContain(
    t('find.added.failed', { reason: t('source.cause.timeout', { name: 'gpu-box' }) }),
  );
});

it('says at the name what to do about a name already in use', async () => {
  bulk = {
    created: [{ id: 'gpu-box-ssh' }],
    failed: [{ index: 0, error: { code: 'source_exists' } }],
  };
  await show();
  await submit();
  await submit();
  const name = container.querySelector<HTMLInputElement>(
    `[aria-label="${t('find.nameFor', { alias: 'cluster-a' })}"]`,
  )!;
  expect(name.getAttribute('aria-invalid')).toBe('true');
  expect(container.querySelector('[role=alert]')!.textContent).toBe(t('find.nameTaken'));
});

it('closes once every host that was looked at is connected', async () => {
  const close = vi.fn();
  await show(close);
  await act(async () => box('down').click());
  await submit();
  await submit();
  expect(close).toHaveBeenCalled();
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
  expect(container.textContent).toContain(t('find.nameTaken'));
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

it('shows the key to send where the server takes only keys', async () => {
  const down = found[1] as { detail?: string };
  const before = down.detail;
  down.detail = 'Permission denied (publickey).';
  await show();
  await submit();
  down.detail = before;
  // What to do and what ssh said, a line each: run together they read as one word.
  expect([...container.querySelectorAll('details p')].map((line) => line.textContent)).toEqual([
    'Check the key.',
    'Permission denied (publickey).',
  ]);
  expect(container.textContent).toContain(t('help.sendKey'));
  expect(container.querySelector('.command code')!.textContent).toBe('cat ~/.ssh/*.pub');
  expect(container.textContent).not.toContain('ssh-copy-id');
});

it('says at the field that a command cannot be read, and looks at nothing until it can', async () => {
  await show();
  const field = container.querySelector<HTMLInputElement>('.find-other input')!;
  const type = (value: string, inputType = 'insertText') =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }));
    });
  const said = () => container.querySelector('.find-other')!.textContent;
  // Pasted, it is whole and judged at once; typed, on leaving the field.
  await type('ssh -o Port=2222 alice@login.example.org', 'insertFromPaste');
  expect(said()).toContain(t('sshAddress.options'));
  await type('alice@');
  expect(said()).not.toContain(t('find.other.unread'));
  await act(async () => field.focus());
  await act(async () => field.blur());
  expect(said()).toContain(t('find.other.unread'));
  await type('alice @');
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(container.querySelector('.find-other')!.textContent).toContain(t('find.other.unread'));
  expect(container.querySelector<HTMLDetailsElement>('.find-other')!.open).toBe(true);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(field);
  // The ticked hosts wait for it too: what was typed is not left behind in silence.
  await submit();
  expect(posts()).toEqual([]);
  // A login that reads well but is in no list yet waits as well.
  await type('ssh erin@login.example.org');
  const seen = vi.fn();
  field.scrollIntoView = seen;
  await submit();
  // The field may stand far above the button, out of sight.
  expect(seen).toHaveBeenCalled();
  expect(container.querySelector('.find-other')!.textContent).toContain(t('find.other.waiting'));
  expect(posts()).toEqual([]);
  await type('ssh cluster-a');
  expect(container.textContent).not.toContain(t('find.other.unread'));
  expect(container.textContent).not.toContain(t('find.other.waiting'));
  await submit();
  expect(posts()).not.toEqual([]);
});

it('still asks about a name after Back and another look', async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      <FocusView labelledBy="modal-title" close={close}>
        <FindClusters demo={false} where="this computer" sources={[]} onClose={close} />
      </FocusView>,
    ),
  );
  const escape = (target: Element) =>
    act(async () => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
  const press = (text: string) =>
    act(async () =>
      [...container.querySelectorAll('button')].find((item) => item.textContent === text)!.click(),
    );
  await submit();
  const name = container.querySelector<HTMLInputElement>(
    `[aria-label="${t('find.nameFor', { alias: 'cluster-a' })}"]`,
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Ours');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press(t('common.back'));
  // The button that was pressed is gone, and the focus with it.
  await escape(document.body);
  expect(container.textContent).toContain(t('form.discard'));
  await press(t('form.keep'));
  await submit();
  await escape(primary());
  expect(container.textContent).toContain(t('form.discard'));
  expect(close).not.toHaveBeenCalled();
});
