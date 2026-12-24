// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SourceForm } from './forms';
import { api } from './api';
import { driverInfo } from './drivers';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { closeLayer, openLayer } from './layers/routes';
import { RoutesPanel } from './pages/RoutesPanel';
import { SourcesPage } from './pages/Sources';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { CollectionNode, DriverField } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(api).mockReset().mockResolvedValue([]);
  setLocale('en');
  history.replaceState(null, '', '#/sources');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function node(patch: Partial<CollectionNode>): CollectionNode {
  return {
    id: 'bastion',
    name: 'Campus bastion',
    ssh_alias: 'campus-bastion',
    command: 'computedeck',
    status: 'ok',
    version: null,
    drivers: [],
    checked_at: null,
    error: null,
    ...patch,
  };
}
function context(nodes: CollectionNode[], patch: Partial<Ctx> = {}) {
  const data = serverDemo();
  // Two logins of one cluster through the jump host; everything else stays direct.
  for (const source of data.sources)
    source.node = source.cluster_id === data.sources[0].cluster_id ? 'bastion' : '';
  return {
    data,
    groups: groupsOf(data),
    nodes,
    demo: false,
    remote: false,
    serverName: 'Example server',
    notify: vi.fn(),
    ...patch,
  } as unknown as Ctx;
}
const field = (key: string, required = true): DriverField => ({
  key,
  label: { en: key },
  hint: {},
  placeholder: '',
  default: '',
  required,
  pattern: null,
  choices: null,
  identity: false,
});
const rows = () => [...container.querySelectorAll('.routes > li')];

it('says what each route is used for, naming a cluster once however many logins use it', async () => {
  const ctx = context([node({ mode: 'jump' }), node({ id: 'legacy', name: 'Lab gateway' })]);
  await act(async () => root.render(<RoutesPanel ctx={ctx} onChange={vi.fn()} />));
  const [jump, legacy] = rows();
  const cluster = ctx.groups.find((group) => group.key === ctx.data.sources[0].cluster_id)!;
  expect(cluster.sources.length).toBeGreaterThan(1);
  expect(jump.querySelector('small')!.textContent).toBe(
    t('routes.use.jump', { names: cluster.label }),
  );
  // A service older than 0.8 sends no mode: that is a collection machine.
  expect(legacy.querySelector('small')!.textContent).toBe(t('routes.unused'));
  // Every row's menu names its route.
  expect(
    [...container.querySelectorAll('.routes button')].map((button) =>
      button.getAttribute('aria-label'),
    ),
  ).toEqual([
    t('routes.actions', { name: 'Campus bastion' }),
    t('routes.actions', { name: 'Lab gateway' }),
  ]);
});

it('says when a route does not answer', async () => {
  const ctx = context([node({ mode: 'jump', status: 'error' })]);
  await act(async () => root.render(<RoutesPanel ctx={ctx} onChange={vi.fn()} />));
  expect(rows()[0].querySelector('.red-text')!.textContent).toBe(t('status.error'));
});

it('names the server instead of this computer when viewed remotely', async () => {
  history.replaceState(null, '', '#/sources?route=new');
  const ctx = context([], { remote: true });
  await act(async () => root.render(<RoutesPanel ctx={ctx} onChange={vi.fn()} />));
  expect(container.querySelector('form')!.textContent).toContain(
    'How Example server reaches each connection.',
  );
});

it.each([
  ['en', 'How this computer reaches each connection.', 'e.g. Lab gateway', 'e.g. lab-gateway'],
  ['zh-CN', '这台电脑怎么连到各个集群和机器。', '例如：实验室网关', '例如：lab-gateway'],
] as const)('says in one line what a route is in %s', async (locale, hint, name, alias) => {
  setLocale(locale);
  history.replaceState(null, '', '#/sources?route=new');
  await act(async () => root.render(<RoutesPanel ctx={context([])} onChange={vi.fn()} />));
  expect(container.querySelector('form')!.textContent).toContain(hint);
  // Placeholders read as examples, never as values already filled in.
  const placeholder = (field: string) =>
    container.querySelector<HTMLInputElement>(`[name="${field}"]`)!.placeholder;
  expect([placeholder('name'), placeholder('ssh_alias')]).toEqual([name, alias]);
});

it('saves a new route with its kind, then checks it', async () => {
  history.replaceState(null, '', '#/sources?route=new');
  const saved = node({ mode: 'jump', status: 'unchecked' });
  vi.mocked(api).mockImplementation(async (path, _body, method) => {
    if (path === '/nodes' && method === 'POST') return saved;
    if (path === '/nodes/bastion/check') return { ...saved, status: 'ok' };
    return [];
  });
  const ctx = context([]);
  const reload = vi.fn(async () => {});
  await act(async () => root.render(<RoutesPanel ctx={ctx} onChange={reload} />));
  const form = container.querySelector('form')!;
  // A jump host needs nothing installed, so there is no command to ask for.
  expect(form.querySelector('[name="command"]')).toBeNull();
  form.querySelector<HTMLInputElement>('[name="name"]')!.value = 'Campus bastion';
  form.querySelector<HTMLInputElement>('[name="ssh_alias"]')!.value = 'campus-bastion';
  await act(async () =>
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(api).toHaveBeenCalledWith(
    '/nodes',
    { name: 'Campus bastion', ssh_alias: 'campus-bastion', command: 'computedeck', mode: 'jump' },
    'POST',
  );
  expect(api).toHaveBeenCalledWith('/nodes/bastion/check', {});
  expect(ctx.notify).toHaveBeenCalledWith(t('routes.checkedJump', { name: 'Campus bastion' }));
  expect(window.location.hash).toBe('#/sources');
});

it('asks for the command only for a collection machine and locks the kind while in use', async () => {
  history.replaceState(null, '', '#/sources?route=bastion');
  const ctx = context([node({ mode: 'collect' })]);
  await act(async () => root.render(<RoutesPanel ctx={ctx} onChange={vi.fn()} />));
  expect(container.querySelector('[name="command"]')).not.toBeNull();
  expect(container.querySelector<HTMLFieldSetElement>('.route-kinds')!.disabled).toBe(true);
  expect(container.textContent).toContain(t('routes.form.kindLocked'));
});

it('offers no editing in example mode', async () => {
  history.replaceState(null, '', '#/sources?route=new');
  const ctx = context([node({ mode: 'jump' })], { demo: true });
  await act(async () => root.render(<RoutesPanel ctx={ctx} onChange={vi.fn()} />));
  expect(container.querySelector('form')).toBeNull();
  expect(container.querySelector('button')).toBeNull();
});

it('lets a source pick a route, without a jump host for sources that do not use SSH', async () => {
  const data = serverDemo();
  const nodes = [node({ mode: 'jump' }), node({ id: 'gateway', name: 'Lab gateway' })];
  const form = (driver: string, fields: DriverField[]) => {
    const info = driverInfo([], driver);
    info.fields = fields;
    return (
      <SourceForm
        preset={{ driver }}
        sources={[]}
        groups={groupsOf(data)}
        drivers={[info]}
        nodes={nodes}
        where="this computer"
        busy={false}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        onManual={vi.fn()}
        onDelete={vi.fn()}
      />
    );
  };
  await act(async () => root.render(form('slurm', [field('username'), field('ssh_alias')])));
  const options = () => [...container.querySelectorAll<HTMLOptionElement>('[name="node"] option')];
  expect(options().map((option) => [option.textContent, option.disabled])).toEqual([
    [t('source.form.routeDirect', { where: 'this computer' }), false],
    [t('source.form.routeVia.jump', { name: 'Campus bastion' }), false],
    [t('source.form.routeVia.collect', { name: 'Lab gateway' }), false],
  ]);
  // Host suggestions come from this computer's SSH configuration.
  expect(container.querySelector('[name="field:ssh_alias"]')!.getAttribute('list')).toBe(
    'ssh-hosts',
  );
  await act(async () => root.render(form('runpod', [field('credential')])));
  expect(options().map((option) => option.disabled)).toEqual([false, true, false]);
});

const pause = () => new Promise<void>((done) => setTimeout(done, 5));
/** Lets the reloads and the check that follow a save run their course. */
const settle = async () => {
  for (let turn = 0; turn < 4; turn++) await act(pause);
};
/** The panel with routes that change under it, as they do in the app. */
function Live({ after }: { after: () => CollectionNode }) {
  const [nodes, setNodes] = useState<CollectionNode[]>([]);
  // Through the page itself, which shows no panel while there is no route and none being made.
  // The reload answers later, as it does over the network.
  const reload = async () => {
    await pause();
    setNodes([after()]);
  };
  return <SourcesPage ctx={context(nodes, { reload, group: 'all', attention: [] })} />;
}
const input = (name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const type = (name: string, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input(name),
      value,
    );
    input(name).dispatchEvent(new Event('input', { bubbles: true }));
  });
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
const asked = () => container.querySelector('.confirm-dialog');
/** The browser's Back: the address has moved by the time anyone hears of it. */
const back = (url: string) =>
  act(async () => {
    history.replaceState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
const add = async (nodes: CollectionNode[] = []) => {
  history.replaceState(null, '', '#/sources?route=new');
  await act(async () => root.render(<RoutesPanel ctx={context(nodes)} onChange={vi.fn()} />));
};

it('closes a new route by Escape at once when nothing was typed, and asks when it was', async () => {
  await add();
  await escape(input('name'));
  expect(asked()).toBeNull();
  expect(container.querySelector('form')).toBeNull();

  await add();
  await type('name', 'Lab gateway');
  await escape(input('name'));
  expect(asked()!.textContent).toContain(t('form.discard'));
  // Escape on the question is the question's, though it stands beside the form.
  await press(t('form.keep'));
  expect(input('name').value).toBe('Lab gateway');
  await escape(input('name'));
  await press(t('form.discardYes'));
  expect(container.querySelector('form')).toBeNull();
});

it('asks before Back drops what was typed, but not for a pane over the page', async () => {
  await add();
  await type('name', 'Lab gateway');
  // A connection's pane opens over the page and closes again: the form stays as it was.
  await act(async () => openLayer({ source: 'some-login' }));
  await act(async () => closeLayer(['source']));
  await back('#/sources?route=new');
  expect(asked()).toBeNull();
  expect(input('name').value).toBe('Lab gateway');
  // Leaving the page is another matter, and the address is put back while it is asked.
  await back('#/overview');
  expect(asked()!.textContent).toContain(t('form.discard'));
  expect(window.location.hash).toBe('#/sources?route=new');
});

it('asks before another route’s editor takes the place of one typed in', async () => {
  await add([node({ mode: 'jump', status: 'error' })]);
  await type('name', 'Second gateway');
  const fix = () =>
    act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          `[aria-label="${t('connections.fixNamed', { name: 'Campus bastion' })}"]`,
        )!
        .click(),
    );
  await fix();
  await press(t('form.keep'));
  expect(input('name').value).toBe('Second gateway');
  await fix();
  await press(t('form.discardYes'));
  expect(input('name').value).toBe('Campus bastion');
});

it('says a saved route was not reached, and offers no Cancel', async () => {
  history.replaceState(null, '', '#/sources?route=new');
  const saved = node({ mode: 'jump', status: 'unchecked' });
  const failed: CollectionNode = { ...saved, status: 'error', error: { code: 'ssh_timeout' } };
  vi.mocked(api).mockImplementation(async (path) =>
    path === '/nodes/bastion/check' ? failed : path.startsWith('/nodes') ? saved : [],
  );
  await act(async () => root.render(<Live after={() => failed} />));
  const save = async () => {
    await act(async () => container.querySelector('form')!.requestSubmit());
    await settle();
  };
  await type('name', 'Campus bastion');
  await type('ssh_alias', 'campus-bastion');
  await save();
  const actions = () =>
    [...container.querySelectorAll('.inline-editor footer button')].map((item) => item.textContent);
  const offered = [t('common.edit'), t('common.close'), t('find.again')];
  expect(container.querySelector('[role=status]')!.textContent).toBe(t('routes.notReached'));
  expect(actions()).toEqual(offered);
  expect(container.querySelector('form')).toBeNull();

  // Changing it brings the form, with what was saved.
  await press(t('common.edit'));
  expect(input('ssh_alias').value).toBe('campus-bastion');
  await save();
  expect(actions()).toEqual(offered);

  // Escape closes the summary as it closes the dialog; the route stays in the list.
  await escape(container.querySelector('[role=status]')!);
  expect(container.querySelector('.inline-editor')).toBeNull();
  expect(rows()).toHaveLength(1);
});

it('checks a route that was not reached again, and goes once it answers', async () => {
  history.replaceState(null, '', '#/sources?route=new');
  let now = node({ mode: 'jump', status: 'error', error: { code: 'ssh_timeout' } });
  vi.mocked(api).mockImplementation(async (path, _body, method) =>
    path === '/nodes' && method === 'POST' ? now : path.endsWith('/check') ? now : [],
  );
  await act(async () => root.render(<Live after={() => now} />));
  await type('name', 'Campus bastion');
  await type('ssh_alias', 'campus-bastion');
  await act(async () => container.querySelector('form')!.requestSubmit());
  await settle();
  await press(t('find.again'));
  await settle();
  expect(container.querySelector('.inline-editor')).not.toBeNull();
  now = { ...now, status: 'ok', error: null };
  await press(t('find.again'));
  await settle();
  expect(container.querySelector('.inline-editor')).toBeNull();
  expect(window.location.hash).toBe('#/sources');
});
