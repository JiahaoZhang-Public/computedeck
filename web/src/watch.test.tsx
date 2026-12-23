// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { setLocale, t } from './i18n';
import type { Watches } from './notify';
import { NotifyPage } from './pages/Notify';
import { WatchButton } from './pages/Watch';
import type { Ctx } from './pages/shared';

vi.mock('./api', () => ({ api: vi.fn() }));
const request = vi.mocked(api);
const PATH = '/plugins/notify/watches';
const JOB = 'cluster-a:41';
let container: HTMLDivElement;
let root: Root;
let state: Watches;
let enabled: boolean;

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  setLocale('en');
  state = { watches: [], channels: [], desktop: true };
  enabled = true;
  request.mockImplementation(async (path, body, method) => {
    if (path === PATH && body) {
      const { job, channels } = body as { job: string; channels: string[] };
      state = { ...state, watches: [{ id: 'w', name: 'train', job, channels }] };
    } else if (method === 'DELETE') state = { ...state, watches: [] };
    return state;
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

function context(changes: Partial<Ctx> = {}) {
  return {
    demo: false,
    readOnly: false,
    remote: false,
    tools: [{ id: 'notify', enabled }],
    notify: vi.fn(),
    updateTool: vi.fn(async () => {
      enabled = true;
    }),
    ...changes,
  } as unknown as Ctx;
}
async function show(ctx: Ctx) {
  await act(async () =>
    root.render(<WatchButton sourceId="cluster-a-alice" job={JOB} name="train" ctx={ctx} />),
  );
}
function control(text: string) {
  const found = [...document.querySelectorAll<HTMLElement>('button, a')].find(
    (item) => item.textContent === text,
  );
  expect(found, text).toBeDefined();
  return found!;
}
const press = (text: string) => act(async () => control(text).click());
const writes = () => request.mock.calls.filter(([, body]) => body !== undefined);

it('follows a job with one click, and stops with another', async () => {
  const ctx = context();
  await show(ctx);
  await press(t('watch.job'));
  expect(writes()).toEqual([[PATH, { source_id: 'cluster-a-alice', job: JOB, channels: [] }]]);
  expect(ctx.notify).toHaveBeenCalledWith(
    t('watch.tested', { name: 'train', channel: t('watch.thisComputer') }),
  );
  expect(control(t('watch.on')).getAttribute('aria-pressed')).toBe('true');
  await press(t('watch.on'));
  expect(writes()[1]).toEqual([`${PATH}/w`, {}, 'DELETE']);
  control(t('watch.job'));
});

it.each([true, false])('keeps the focus on its button (enabled: %s)', async (on) => {
  enabled = on;
  const ctx = context();
  await show(ctx);
  const button = control(t('watch.job'));
  button.focus();
  await press(t('watch.job'));
  if (!on) {
    await press(t('toolbox.turnOn'));
    await show(context());
  }
  expect(control(t('watch.on'))).toBe(button);
  expect(document.activeElement).toBe(button);
  await press(t('watch.on'));
  expect(control(t('watch.job'))).toBe(button);
  expect(document.activeElement).toBe(button);
});

it('asks before it turns Notifications on, and does nothing on "Not now"', async () => {
  enabled = false;
  const ctx = context();
  await show(ctx);
  expect(request).not.toHaveBeenCalled();
  await press(t('watch.job'));
  await press(t('watch.notNow'));
  expect(ctx.updateTool).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  await press(t('watch.job'));
  await press(t('toolbox.turnOn'));
  expect(ctx.updateTool).toHaveBeenCalledWith('notify', { enabled: true });
  expect(writes()).toHaveLength(1);
});

it('offers a choice when there is more than one place to send to', async () => {
  state.channels = [{ id: 'mail', name: 'My mail', kind: 'email' }];
  await act(async () => import('./layers/Popover'));
  await show(context());
  await act(async () => new Promise((done) => setTimeout(done)));
  await press(t('watch.job'));
  await press('My mail');
  expect(writes()[0][1]).toMatchObject({ channels: ['mail'] });
  // The menu gave way to the button, which takes over its focus.
  expect(document.activeElement).toBe(control(t('watch.on')));
});

it('asks where to send when turning Notifications on finds channels', async () => {
  enabled = false;
  state.channels = [{ id: 'mail', name: 'My mail', kind: 'email' }];
  const ctx = context();
  await show(ctx);
  await press(t('watch.job'));
  await press(t('toolbox.turnOn'));
  expect(writes()).toEqual([]);
  expect(ctx.notify).toHaveBeenCalledWith(t('watch.choose'));
});

it('never offers a notification on a computer the reader is not at', async () => {
  state.channels = [{ id: 'desktop', name: 'This computer', kind: 'desktop' }];
  await show(context({ remote: true }));
  expect(control(t('watch.job')).getAttribute('href')).toBe('#/notify');
});

it('can be tried in example data without a message, and is absent from a read-only view', async () => {
  const ctx = context({ demo: true });
  await show(ctx);
  await press(t('watch.job'));
  expect(ctx.notify).toHaveBeenCalledWith(t('watch.example'));
  await press(t('watch.on'));
  expect(control(t('watch.job'))).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  await show(context({ readOnly: true }));
  expect(container.textContent).toBe('');
});

it('says why a job cannot be followed', async () => {
  const ctx = context();
  await show(ctx);
  request.mockRejectedValueOnce(new Error('This job is no longer in the queue'));
  await press(t('watch.job'));
  expect(ctx.notify).toHaveBeenCalledWith('This job is no longer in the queue', 'error');
  control(t('watch.job'));
});

it('leads the Notifications page with the jobs being followed', async () => {
  const watch = { id: 'w', name: 'train', job: JOB, channels: ['desktop'] };
  request.mockImplementation(async (_path, _body, method) => ({
    channels: [{ id: 'desktop', name: 'This computer', kind: 'desktop', config: {} }],
    rules: [],
    watches: method === 'DELETE' ? [] : [watch],
    kinds: [{ kind: 'desktop', label: { en: 'This computer' }, fields: [] }],
    event_types: [],
    placeholders: [],
    log: [],
    ai_ready: false,
  }));
  await act(async () => root.render(<NotifyPage ctx={context()} />));
  const headings = [...container.querySelectorAll('h2')].map((item) => item.textContent);
  expect(headings.slice(0, 3)).toEqual([t('watch.title'), t('notify.rules'), t('notify.channels')]);
  const stop = container.querySelector<HTMLElement>(
    `[aria-label="${t('watch.stopNamed', { name: 'train' })}"]`,
  )!;
  await act(async () => stop.click());
  expect(request).toHaveBeenCalledWith(`${PATH}/w`, {}, 'DELETE');
});

const EMPTY = {
  channels: [],
  rules: [],
  watches: [],
  kinds: [{ kind: 'desktop', label: { en: 'This computer' }, fields: [] }],
  event_types: [],
  placeholders: [],
  log: [],
  ai_ready: false,
};

it('turns on messages about failed jobs with one click and no channel yet', async () => {
  request.mockResolvedValue(EMPTY);
  const ctx = context();
  await act(async () => root.render(<NotifyPage ctx={ctx} />));
  await press(t('notify.tellFailures'));
  const [path, rule] = writes()[0];
  expect(path).toBe('/plugins/notify/rules');
  expect(rule).toMatchObject({
    name: t('notify.failedJobs'),
    channels: ['desktop'],
    events: ['job.finished'],
  });
  expect(ctx.notify).toHaveBeenCalledWith(t('watch.tested'));
});

it('asks for a channel first where this computer cannot show a message', async () => {
  request.mockResolvedValue(EMPTY);
  await act(async () => root.render(<NotifyPage ctx={context({ remote: true })} />));
  expect(container.textContent).toContain(t('notify.channelFirst'));
  expect(container.textContent).not.toContain(t('notify.tellFailures'));
});

it('shows example rules in example data, with nothing to change', async () => {
  request.mockResolvedValue({
    ...EMPTY,
    channels: [{ id: 'desktop', name: 'This computer', kind: 'desktop', config: {} }],
    rules: [{ id: 'r', name: 'Failed jobs', enabled: true, events: [], channels: ['desktop'] }],
    watches: [{ id: 'w', name: 'train', job: JOB, channels: ['desktop'] }],
  });
  await act(async () => root.render(<NotifyPage ctx={context({ demo: true })} />));
  expect(request).toHaveBeenCalledWith('/plugins/notify?demo=true');
  const buttons = [...container.querySelectorAll('button')];
  expect(buttons.length).toBeGreaterThan(5);
  expect(buttons.every((button) => button.disabled)).toBe(true);
});
