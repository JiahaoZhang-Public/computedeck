// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { formatMessage, listText, setLocale, t } from './i18n';
import { EMPTY_RULE, type Watches } from './notify';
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
    attention: [],
    groups: [],
    data: { instances: [], summary: {} },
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
/** What the button gives way to: who will tell. */
const told = () =>
  container.querySelector('.watch-on')?.firstElementChild?.nextSibling?.textContent;
const writes = () => request.mock.calls.filter(([, body]) => body !== undefined);

it('follows a job with one click, and stops with another', async () => {
  const ctx = context();
  await show(ctx);
  await press(t('watch.job'));
  expect(writes()).toEqual([[PATH, { source_id: 'cluster-a-alice', job: JOB, channels: [] }]]);
  expect(ctx.notify).toHaveBeenCalledWith(
    t('watch.added', { name: 'train', channel: t('watch.thisComputer') }),
  );
  expect(told()).toBe(t('watch.will', { channel: t('watch.thisComputer') }));
  await press(t('notify.turnOff'));
  expect(writes()[1]).toEqual([`${PATH}/w`, {}, 'DELETE']);
  control(t('watch.job'));
});

it('tells the start as well while a job waits', async () => {
  const ctx = context();
  await act(async () =>
    root.render(<WatchButton sourceId="cluster-a-alice" job={JOB} name="train" waits ctx={ctx} />),
  );
  await press(t('watch.queued'));
  expect(ctx.notify).toHaveBeenCalledWith(
    t('watch.addedQueued', { name: 'train', channel: t('watch.thisComputer') }),
  );
});

it.each([true, false])('keeps the focus where the button was (enabled: %s)', async (on) => {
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
  expect(document.activeElement).toBe(control(t('notify.turnOff')));
  await press(t('notify.turnOff'));
  expect(document.activeElement).toBe(control(t('watch.job')));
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
  // The menu gave way to the sentence, whose way back takes over its focus.
  expect(told()).toBe(t('watch.will', { channel: 'My mail' }));
  expect(document.activeElement).toBe(control(t('notify.turnOff')));
});

it('names the sheet of places and says which one did not get its last message', async () => {
  state.channels = [{ id: 'mail', name: 'My mail', kind: 'email' }];
  state.failing = ['mail'];
  await act(async () => import('./layers/Popover'));
  await show(context());
  await act(async () => new Promise((done) => setTimeout(done)));
  await press(t('watch.job'));
  const sheet = document.querySelector('.watch-where')!;
  expect(sheet.querySelector('strong')!.textContent).toBe(t('watch.where'));
  expect(sheet.querySelector('button')!.textContent).toBe(`My mail${t('watch.failing')}`);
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
  expect(container.textContent).toContain(t('watch.only'));
});

it('shows in example data what the Notifications page lists, and changes nothing', async () => {
  state.watches = [{ id: 'example', name: 'train', job: JOB, channels: ['desktop'] }];
  state.channels = [{ id: 'desktop', name: 'This computer', kind: 'desktop' }];
  const ctx = context({ demo: true, toggleDemo: vi.fn() });
  await show(ctx);
  expect(request).toHaveBeenCalledWith('/plugins/notify?demo=true');
  expect(told()).toBe(t('watch.will', { channel: t('watch.thisComputer') }));
  await press(t('notify.turnOff'));
  expect(ctx.notify).toHaveBeenCalledWith(t('toast.demoReadOnly'), 'info', expect.anything());
  expect(writes()).toEqual([]);
  expect(told()).toBeTruthy();
  await show(context({ readOnly: true }));
  expect(container.textContent).toBe('');
});

it('says where a message would show to a reader who is not at that computer', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 37.49em)',
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await show(context());
  expect(container.textContent).toContain(t('watch.only'));
  expect(control(t('watch.addPhone')).getAttribute('href')).toBe('#/notify');
  // Once asked for, the sentence says it in place of "will tell you".
  await press(t('watch.job'));
  expect(told()).toBe(t('watch.only'));
  // With a channel the phone can read, there is nothing to warn of.
  await act(async () => root.unmount());
  root = createRoot(container);
  state = { ...state, watches: [], channels: [{ id: 'mail', name: 'My mail', kind: 'email' }] };
  await act(async () => import('./layers/Popover'));
  await show(context());
  expect(container.textContent).not.toContain(t('watch.only'));
  vi.unstubAllGlobals();
});

it('says why a job cannot be followed', async () => {
  const ctx = context();
  await show(ctx);
  request.mockRejectedValueOnce(new Error('This job is no longer in the queue'));
  await press(t('watch.job'));
  expect(ctx.notify).toHaveBeenCalledWith('This job is no longer in the queue', 'error');
  control(t('watch.job'));
});

const PAGE = {
  channels: [] as object[],
  rules: [] as object[],
  watches: [] as object[],
  kinds: [
    { kind: 'desktop', label: { en: 'This computer' }, fields: [] },
    {
      kind: 'webhook',
      label: { en: 'Webhook' },
      fields: [
        { key: 'url', label: { en: 'Address' }, kind: 'credential', required: true, hint: {} },
        {
          key: 'format',
          label: { en: 'Format' },
          kind: 'select',
          choices: ['json', 'slack', 'feishu'],
          default: 'json',
          hint: {},
        },
      ],
    },
  ],
  event_types: [],
  placeholders: [],
  log: [] as object[],
  ai_ready: false,
};
const COMPUTER = { id: 'desktop', name: 'This computer', kind: 'desktop', config: {} };
const HOOK = { id: 'hook', name: 'Team', kind: 'webhook', config: { format: 'slack' } };
const FAILED = { ...EMPTY_RULE, id: 'r', name: 'Failed jobs', channels: ['desktop'] };
const PLUGIN = '/plugins/notify';

async function page(data: object, ctx: Ctx = context({ reload: vi.fn() })) {
  request.mockImplementation(async (path, body, method) => {
    if (path === `${PLUGIN}/channels` && body) return { ...(body as object), id: 'made' };
    if (path === '/credentials') return { reference: 'keychain:computedeck/slack-1a2b3c' };
    return method || body ? {} : data;
  });
  await act(async () => root.render(<NotifyPage ctx={ctx} />));
  return ctx;
}
const switchNamed = (label: string) =>
  document.querySelector<HTMLInputElement>(`[role="switch"][aria-label="${label}"]`)!;
const choice = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.choice')].find(
    (item) => item.querySelector('strong')!.textContent === name,
  )!;

it('asks its seven questions and keeps jobs being followed apart', async () => {
  const watch = { id: 'w', name: 'train', job: JOB, channels: ['desktop'] };
  await page({ ...PAGE, channels: [COMPUTER], rules: [FAILED], watches: [watch] });
  const headings = [...container.querySelectorAll('h2')].map((item) => item.textContent);
  expect(headings).toEqual([t('notify.rules'), t('notify.channels')]);
  const names = [...container.querySelectorAll('[role="switch"]')].map((item) =>
    item.getAttribute('aria-label'),
  );
  // Each switch is named by the words beside it.
  expect(names).toEqual(
    (['failed', 'finished', 'started', 'source', 'idle', 'cost', 'down'] as const).map((id) =>
      t(`notify.tell.${id}`),
    ),
  );
  expect(switchNamed(t('notify.tell.failed')).checked).toBe(true);
  const off = container.querySelector<HTMLElement>(
    `[aria-label="${t('notify.turnOffNamed', { name: 'train' })}"]`,
  )!;
  expect(off.textContent).toBe(t('notify.turnOff'));
  await act(async () => off.click());
  expect(request).toHaveBeenCalledWith(`${PLUGIN}/watches/w`, {}, 'DELETE');
});

it('switches on messages about idle machines and clusters that are down', async () => {
  const down = { ...FAILED, id: 'd', name: 'Clusters down', events: ['cluster.down'] };
  await page({ ...PAGE, channels: [COMPUTER], rules: [{ ...down, outcomes: [] }] });
  expect(switchNamed(t('notify.tell.down')).checked).toBe(true);
  await act(async () => switchNamed(t('notify.tell.idle')).click());
  expect(writes()).toEqual([
    [
      `${PLUGIN}/rules`,
      expect.objectContaining({
        name: t('notify.idleMachines'),
        events: ['machine.idle'],
        channels: ['desktop'],
      }),
      undefined,
    ],
  ]);
});

it.each([
  ['alice@gmail.com', 'smtp.gmail.com', '465', 'ssl', 'alice@gmail.com'],
  ['alice@icloud.com', 'smtp.mail.me.com', '587', 'starttls', 'alice@icloud.com'],
  // Nothing is made up about a server nobody told it of.
  ['alice@lab.example.org', '', '587', 'starttls', ''],
])('fills in what %s says about its mail server', async (address, host, port, security, login) => {
  const field = (key: string, kind = 'text', extra = {}) => ({
    key,
    label: { en: key },
    kind,
    hint: {},
    ...extra,
  });
  const email = {
    kind: 'email',
    label: { en: 'Email' },
    fields: [
      field('host'),
      field('port', 'number', { default: 587 }),
      field('security', 'select', { choices: ['starttls', 'ssl', 'none'], default: 'starttls' }),
      field('username'),
      field('sender'),
      field('recipients'),
    ],
  };
  await page({ ...PAGE, kinds: [email] });
  await act(async () => switchNamed(t('notify.tell.failed')).click());
  await act(async () => choice(t('notify.service.email')).click());
  const input = (name: string) =>
    document.querySelector<HTMLInputElement>(`form [name="${name}"]`)!;
  input('sender').focus();
  input('sender').value = address;
  await act(async () => input('sender').blur());
  const values = ['host', 'port', 'security', 'username', 'recipients'].map(
    (name) => input(name).value,
  );
  // Who gets the messages is never guessed: a guess would run together with what is typed.
  expect(values).toEqual([host, port, security, login, '']);
});

it('asks where to send before a switch creates anything', async () => {
  await page(PAGE);
  await act(async () => switchNamed(t('notify.tell.finished')).click());
  expect(writes()).toEqual([]);
  expect(document.querySelector('dialog h2')!.textContent).toBe(t('notify.where'));
  // Services by the names people know; an address of one's own comes last.
  expect([...document.querySelectorAll('.choice strong')].map((item) => item.textContent)).toEqual([
    'Slack',
    t('notify.service.feishu'),
    t('watch.thisComputer'),
    'Webhook',
  ]);
  await act(async () => choice('Slack').click());
  const form = document.querySelector('form')!;
  expect(form.querySelector<HTMLInputElement>('[name="format"]')!.value).toBe('slack');
  expect(form.querySelector<HTMLInputElement>('[value="finished"]')!.checked).toBe(true);
  expect(form.querySelector<HTMLInputElement>('[value="failed"]')!.checked).toBe(false);
  // A webhook address is a secret: the channel is given only where it is kept.
  const value = 'https://hooks.example.org/s3cret';
  form.querySelector<HTMLInputElement>('[name="url"]')!.value = value;
  await act(async () => form.requestSubmit());
  expect(writes()).toEqual([
    ['/credentials', { name: 'Slack', value, kind: 'address' }],
    [
      `${PLUGIN}/channels`,
      {
        kind: 'webhook',
        name: 'Slack',
        config: { format: 'slack', url: 'keychain:computedeck/slack-1a2b3c' },
      },
      'POST',
    ],
    [
      `${PLUGIN}/rules`,
      expect.objectContaining({ outcomes: ['completed'], channels: ['made'] }),
      'POST',
    ],
  ]);
  // Nothing has been sent: the test is one more press.
  expect(document.querySelector('dialog')!.textContent).toContain(
    t('notify.saved.uses', { events: t('notify.tell.finished') }),
  );
});

it('says that a switch is still off when the question where to send is closed', async () => {
  const ctx = await page(PAGE, context({ reload: vi.fn(), notify: vi.fn() }));
  await act(async () => switchNamed(t('notify.tell.finished')).click());
  const close = `dialog [aria-label="${t('common.close')}"]`;
  await act(async () => document.querySelector<HTMLButtonElement>(close)!.click());
  expect(document.querySelector('dialog')).toBeNull();
  expect(writes()).toEqual([]);
  expect(ctx.notify).toHaveBeenCalledExactlyOnceWith(t('notify.stillOff'), 'info');
});

it('sends to the channels there are without asking, and turns the add-on on first', async () => {
  const ctx = context({ reload: vi.fn(), updateTool: vi.fn() });
  await page({ ...PAGE, channels: [COMPUTER] }, ctx);
  await act(async () => switchNamed(t('notify.tell.failed')).click());
  expect(writes()).toEqual([
    [`${PLUGIN}/rules`, expect.objectContaining({ channels: ['desktop'] }), undefined],
  ]);
  expect(ctx.updateTool).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  root = createRoot(container);
  enabled = false;
  const off = context({ reload: vi.fn(), updateTool: vi.fn(async () => ({}) as never) });
  const before = request.mock.calls.length;
  await page(PAGE, off);
  // Nothing is read until the add-on is on.
  expect(request.mock.calls.length).toBe(before);
  await act(async () => switchNamed(t('notify.tell.failed')).click());
  expect(off.updateTool).toHaveBeenCalledWith('notify', { enabled: true });
});

it('says a test that did not arrive once, at its channel', async () => {
  const log = [
    {
      id: 1,
      at: new Date().toISOString(),
      status: 'failed',
      channel: 'hook',
      channel_name: 'Team',
      test: true,
      error: { code: 'send_timeout', seconds: 30 },
    },
  ];
  await page({ ...PAGE, channels: [HOOK], log });
  const text = container.textContent!;
  const why = formatMessage({ code: 'send_timeout', seconds: 30 });
  expect(text.split(why)).toHaveLength(2);
  expect(text).toContain(t('notify.status.failed'));
  expect(
    container.querySelector(`[aria-label="${t('connections.fixNamed', { name: 'Team' })}"]`),
  ).not.toBeNull();
});

it('names what sends to a channel before removing it', async () => {
  const rules = [{ ...FAILED, channels: ['hook'] }];
  // The watch keeps its other place; the rule has none left.
  const watches = [{ id: 'w', name: 'train', job: JOB, channels: ['hook', 'desktop'] }];
  await page({ ...PAGE, channels: [HOOK, COMPUTER], rules, watches });
  const more = container.querySelector<HTMLButtonElement>(
    `[aria-label="${t('routes.actions', { name: 'Team' })}"]`,
  )!;
  await act(async () => import('./layers/Popover'));
  await act(async () => new Promise((done) => setTimeout(done)));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `[aria-label="${t('routes.actions', { name: 'Team' })}"]:not(:disabled)`,
      )!
      .click(),
  );
  expect(more).toBeTruthy();
  await press(t('common.remove'));
  const dialog = document.querySelector('.confirm-dialog')!;
  expect(dialog.textContent).toContain(
    t('notify.usedBy.dropped', {
      rules: listText([
        `“${t('notify.tell.failed')}”`,
        `“${t('notify.reminderFor', { name: 'train' })}”`,
      ]),
      dropped: `“${t('notify.tell.failed')}”`,
    }),
  );
  expect(writes()).toEqual([]);
  await press(t('layer.removeNamed', { name: 'Team' }));
  expect(writes()).toEqual([[`${PLUGIN}/channels/hook?detach=true`, {}, 'DELETE']]);
});

it('shows example rules in example data, and says why nothing changes', async () => {
  const ctx = context({ demo: true, toggleDemo: vi.fn() });
  await page(
    {
      ...PAGE,
      channels: [COMPUTER],
      rules: [FAILED],
      watches: [{ id: 'w', name: 'train', job: JOB, channels: ['desktop'] }],
    },
    ctx,
  );
  expect(request).toHaveBeenCalledWith(`${PLUGIN}?demo=true`);
  // No grey buttons: each looks as usual, and using it says why nothing happens.
  const controls = [
    ...container.querySelectorAll<HTMLElement>('button:not([aria-haspopup]), [role="switch"]'),
  ];
  expect(controls.length).toBeGreaterThan(4);
  for (const control of controls) {
    expect((control as HTMLButtonElement).disabled).toBe(false);
    await act(async () => control.click());
  }
  expect(vi.mocked(ctx.notify).mock.calls.map(([text]) => text)).toEqual(
    controls.map(() => t('toast.demoReadOnly')),
  );
  expect(document.querySelector('form')).toBeNull();
  expect(writes()).toEqual([]);
});

it('starts at the channel that failed when "Fix" led here', async () => {
  const failed = {
    id: 1,
    at: '2026-01-01T00:00:00Z',
    channel: HOOK.id,
    status: 'failed',
    title: 'x',
    error: { code: 'x' },
  };
  window.location.hash = '#/notify?channel=hook';
  await page({ ...PAGE, channels: [COMPUTER, HOOK], log: [failed] });
  const fix = document.activeElement;
  expect(fix?.getAttribute('aria-label')).toBe(t('connections.fixNamed', { name: 'Team' }));
  // Only on arrival: a later reading of the page moves nothing.
  (fix as HTMLElement).blur();
  await page({ ...PAGE, channels: [COMPUTER, HOOK], log: [failed] });
  expect(document.activeElement).toBe(document.body);
  window.location.hash = '';
});

/** A page with these limits on a day's cost, and machines in these currencies. */
function priced(limits: Record<string, number>, ...currencies: string[]) {
  const instances = currencies.map((currency) => ({ hourly_cost: 1, currency }));
  return context({
    reload: vi.fn(),
    data: { instances, summary: {}, cost_limits: limits } as unknown as Ctx['data'],
  });
}
const amount = (currency: string) =>
  container.querySelector<HTMLInputElement>(
    `[aria-label="${t('notify.limit.amount', { currency })}"]`,
  )!;
async function write(input: HTMLInputElement, value: string, key = 'Enter') {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}
const alerts = () =>
  [...container.querySelectorAll('[role="alert"]')].map((item) => item.textContent);

it('asks for the amount before the cost switch is on, then switches it on', async () => {
  await page({ ...PAGE, channels: [COMPUTER] }, priced({}, 'USD'));
  await act(async () => switchNamed(t('notify.tell.cost')).click());
  expect(writes()).toEqual([]);
  expect(document.activeElement).toBe(amount('USD'));
  expect(alerts()).toEqual([t('notify.limit.format')]);
  await write(amount('USD'), '50');
  expect(writes()).toEqual([
    ['/settings', { cost_limits: { USD: 50 } }, 'PUT'],
    [
      `${PLUGIN}/rules`,
      expect.objectContaining({ events: ['cost.limit'], channels: ['desktop'] }),
      undefined,
    ],
  ]);
});

it('takes an amount as a price is written, in a currency something is priced in', async () => {
  const ctx = priced({ USD: 30 }, 'USD');
  await page(PAGE, ctx);
  expect(amount('USD').value).toBe('30');
  for (const [typed, said] of [
    ['many', t('notify.limit.format')],
    ['0', t('notify.limit.format')],
    ['3 元', t('notify.limit.currency', { currency: 'USD' })],
  ]) {
    await write(amount('USD'), typed);
    expect(alerts()).toEqual([said]);
  }
  // Left empty, or left with Escape, it keeps what it had.
  await write(amount('USD'), '');
  expect(ctx.notify).toHaveBeenLastCalledWith(t('notify.limit.kept', { limit: '$30.00' }));
  await write(amount('USD'), '7', 'Escape');
  expect(amount('USD').value).toBe('30');
  expect(alerts()).toEqual([]);
  expect(writes()).toEqual([]);
  await write(amount('USD'), '$45,5');
  expect(writes()).toEqual([['/settings', { cost_limits: { USD: 45.5 } }, 'PUT']]);
});

it('watches each currency by an amount of its own, and none left empty', async () => {
  await page(PAGE, priced({ USD: 30 }, 'USD', 'EUR'));
  expect(amount('EUR').value).toBe('');
  expect(amount('EUR').placeholder).toBe(t('notify.limit.none'));
  await write(amount('USD'), '€20');
  expect(alerts()).toEqual([t('notify.limit.currency', { currency: 'USD' })]);
  await write(amount('USD'), '', 'Escape');
  await write(amount('EUR'), '€20');
  expect(writes()).toEqual([['/settings', { cost_limits: { USD: 30, EUR: 20 } }, 'PUT']]);
});

it('drops one of two amounts when its field is emptied', async () => {
  await page(PAGE, priced({ USD: 30, EUR: 20 }, 'USD', 'EUR'));
  await write(amount('USD'), '');
  expect(writes()).toEqual([['/settings', { cost_limits: { EUR: 20 } }, 'PUT']]);
});
