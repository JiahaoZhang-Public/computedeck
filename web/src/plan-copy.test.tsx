// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { api } from './api';
import { money } from './domain';
import { groupsOf } from './groups';
import { listText, setLocale, t } from './i18n';
import { duration, joined } from './planExplanation';
import { PlanPage } from './pages/Plan';
import { ArrayDetail, JobDetail } from './pages/Details';
import type { Ctx } from './pages/shared';
import { planOptions } from './plan';
import { serverDemo } from './test-server';
import { routeParams, setRouteParams } from './useRouteParam';

// The real client, so that one test can answer the job panel's read of a failed job's log.
vi.mock('./api', async (original) => {
  const actual = await original<typeof import('./api')>();
  return { ...actual, api: vi.fn(actual.api) };
});

let root: Root;
let host: HTMLDivElement;
let ctx: Ctx;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/?demo=true#/plan?gpus=1');
  const data = serverDemo();
  ctx = {
    data,
    groups: groupsOf(data),
    tools: [],
    copy: vi.fn(),
    demo: false,
  } as unknown as Ctx;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setLocale('en');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const render = () => act(async () => root.render(<PlanPage ctx={ctx} />));
/** The answer's Copy; its flag-format menu sits beside it. */
const answerCopy = () =>
  host.querySelector<HTMLButtonElement>('.plan-answer .plan-submit > button')!;
const click = (button: HTMLElement) => act(async () => button.click());
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
/** One place of the list, its queues included. */
const place = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('.plan-place')].find(
    (row) => row.querySelector('.item-name')!.textContent === name,
  )!;
/** A queue's own row in the reader's table there: other logins' tables stand folded after it. */
const queue = (name: string, qos: string) =>
  [...place(name).querySelector('.plan-queues tbody')!.querySelectorAll('tr')].find(
    (row) => row.cells[0].textContent === qos,
  )!;
/** Opens the command under a queue's row and returns what stands under it. */
async function command(row: HTMLTableRowElement) {
  const show = row.querySelector<HTMLButtonElement>('.plan-show')!;
  if (show.getAttribute('aria-expanded') !== 'true') await click(show);
  return row.nextElementSibling!;
}
/** The Copy beside a command that is open. */
const copyIn = (part: Element) => click(part.querySelector<HTMLElement>('.plan-submit > button')!);
const unfilled = (cluster: string, ...flags: ('partition' | 'account')[]) =>
  t('plan.submit.unknown', {
    cluster,
    flags: listText(flags.map((flag) => t(`plan.flag.${flag}`))),
  });
/** Opens the first copy control's flag-format menu and returns its choices. */
async function formatChoices() {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const trigger = host.querySelector<HTMLButtonElement>(
    `.plan-submit [aria-label^="${t('plan.submit.format')}"]`,
  )!;
  expect(trigger.disabled).toBe(false);
  await act(async () => trigger.click());
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
}
/** Picks a flag format from the copy control's menu, as a pointer user would. */
async function chooseFormat(format: 'line' | 'header') {
  const item = (await formatChoices()).find(
    (choice) => choice.textContent === t(`plan.submit.${format}`),
  );
  expect(item).toBeDefined();
  await act(async () => item!.click());
}
/** Every message ends with the queue and how long a job may run in it. */
const queueSaid = (qos: string, hours: number) =>
  t('plan.queue.sentence', { queue: t('plan.queue', { qos, time: duration(hours) }) });
/** Several logins of the cluster are connected, so the message says which one to use. */
const copied = (name = 'alice', qos = 'normal', hours = 24) =>
  joined([t('plan.submit.copiedAs', { name }), queueSaid(qos, hours)]);
/** One login of the cluster is connected, so there is no one to name: Cluster B's long queue. */
const plain = () => joined([t('plan.submit.copied'), queueSaid('long', 168)]);

it.each(['en', 'zh-CN'] as const)(
  'copies flags with the explicit copy-only toast and visible notes (%s)',
  async (locale) => {
    setLocale(locale);
    await render();
    await click(answerCopy());
    expect(ctx.copy).toHaveBeenCalledWith(expect.stringContaining('--gres=gpu:1'), {
      kind: 'command',
      message: plain(),
    });
    expect(vi.mocked(ctx.copy).mock.calls[0][0]).not.toContain('#');
    expect(vi.mocked(ctx.copy).mock.calls[0][0]).toContain('-q long');
    // Unconfirmed flags are named beside the command, never only behind the fold.
    // Two accounts were used there: that of the latest job in this queue.
    expect(vi.mocked(ctx.copy).mock.calls[0][0]).toContain('-A demo-lab ');
    const note = t('plan.submit.accounts', {
      account: 'demo-lab',
      accounts: listText(['vision-lab']),
    });
    expect(host.querySelector('.plan-answer')!.textContent).toContain(note);
    expect(host.querySelector('.plan-answer .plan-submit')!.textContent).not.toContain(note);
    // The format is one menu away on the same control, named for the option it copies.
    expect(
      host.querySelector(`.plan-answer .plan-submit [aria-label^="${t('plan.submit.format')}"]`),
    ).not.toBeNull();
    await chooseFormat('header');
    await click(answerCopy());
    expect(vi.mocked(ctx.copy).mock.calls[1][0]).toContain('#SBATCH');
    expect(localStorage.getItem('computedeck.submitFormat')).toBe('header');
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    expect(
      (await formatChoices()).map((choice) => [
        choice.textContent,
        choice.getAttribute('aria-checked'),
      ]),
    ).toEqual([
      [t('plan.submit.command'), 'false'],
      [t('plan.submit.line'), 'false'],
      [t('plan.submit.header'), 'true'],
    ]);
    ctx.demo = true;
    await render();
    expect(answerCopy().disabled).toBe(false);
    await click(answerCopy());
    expect(ctx.copy).toHaveBeenLastCalledWith(expect.stringContaining('#SBATCH'), {
      kind: 'command',
      message: plain(),
    });
  },
);

it('works when format storage cannot be read or written', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('disabled');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('disabled');
  });
  await render();
  await chooseFormat('header');
  await click(answerCopy());
  expect(ctx.copy).toHaveBeenCalledWith(expect.stringContaining('#SBATCH'), {
    kind: 'command',
    message: plain(),
  });
});

it.each(['en', 'zh-CN'] as const)(
  'restores from-only links, tags the waiting queue, and leaves queue counts unchanged (%s)',
  async (locale) => {
    setLocale(locale);
    const job = ctx.data.jobs.find((job) => job.name === 'llm-sft / ablation')!;
    const request = { gpus: job.gpu_count!, gpuType: job.gpu_type!, hours: null };
    const before = planOptions(ctx.data, request);
    window.history.replaceState(null, '', `/?demo=true#/plan?from=${encodeURIComponent(job.id)}`);
    await render();
    const field = (selector: 'input' | 'select') =>
      host.querySelector<HTMLInputElement | HTMLSelectElement>(`.plan-form ${selector}`)!;
    expect(field('input').value).toBe(String(job.gpu_count));
    expect(field('select').value).toBe(job.gpu_type);
    // The job is one of the buttons above: it is named there, pressed, and not a second time.
    const pressed = () => host.querySelector('.plan-presets [aria-pressed="true"]')?.textContent;
    expect(pressed()).toContain(job.name);
    expect(host.querySelector('.plan-from')).toBeNull();
    const tagged = [...host.querySelectorAll('.plan-options .plan-about')].filter((row) =>
      row.textContent!.includes(t('plan.waitsHere')),
    );
    expect(tagged).toHaveLength(1);
    // It waits in a queue of the reader's own: the first table of its place.
    expect(tagged[0].closest('.plan-detail')!.querySelector('.plan-about')).toBe(tagged[0]);
    expect(tagged[0].firstElementChild!.textContent).toBe(t('plan.queue.about', { qos: 'normal' }));
    expect(planOptions(ctx.data, request)).toEqual(before);
    await act(async () => setRouteParams({ gpus: '8', model: null, hours: '12' }));
    expect(field('select').value).toBe('');
    // It no longer asks for what that job did: the button lets go, and the line says where it began.
    expect(pressed()).toBeUndefined();
    expect(host.querySelector('.plan-from')!.textContent).toContain(job.name);
    ctx.data.jobs = ctx.data.jobs.filter((item) => item.id !== job.id);
    await render();
    expect(host.querySelector('.plan-from > span')!.textContent).toBe(
      t('plan.fromMissing', { id: job.id.split(':').at(-1)! }),
    );
    expect(field('input').value).toBe('8');
    await click(host.querySelector<HTMLButtonElement>('.plan-from .icon-button')!);
    expect(routeParams().get('from')).toBeNull();
    expect(routeParams().get('gpus')).toBe('8');
    expect(window.location.search).toBe('?demo=true');
  },
);

it.each(['en', 'zh-CN'] as const)(
  'keeps Any model while the GPU count of a resolved job link is retyped (%s)',
  async (locale) => {
    setLocale(locale);
    const job = ctx.data.jobs.find((item) => item.name === 'llm-sft / lr sweep')!;
    window.history.replaceState(null, '', `#/plan?from=${encodeURIComponent(job.id)}`);
    await render();
    const model = host.querySelector<HTMLSelectElement>('.plan-form select')!;
    const count = host.querySelector<HTMLInputElement>('.plan-form input')!;
    expect(model.value).toBe(job.gpu_type);
    expect(count.value).toBe(String(job.gpu_count));
    await act(async () => {
      model.value = '';
      model.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // An emptied field stays empty; the address keeps the last count until another is typed.
    for (const [value, expected] of [
      ['', String(job.gpu_count)],
      ['8', '8'],
      ['', '8'],
    ]) {
      await type(count, value);
      expect(model.value).toBe('');
      expect(routeParams().has('model')).toBe(false);
      expect(routeParams().get('gpus')).toBe(expected);
      expect(count.value).toBe(value);
    }
    await act(async () => {
      count.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(count.value).toBe('8');
    await render();
    expect(model.value).toBe('');
    expect(count.value).toBe('8');
  },
);

it('uses the newest node observation for submit flags on the answer and queue rows', async () => {
  const job = ctx.data.jobs[0];
  const source = ctx.data.sources.find((item) => item.id === job.source_id)!;
  const node = ctx.data.nodes.find((item) => item.source_id === source.id)!;
  ctx.data.nodes.push({ ...node, partitions: [], observed_at: '2099-01-01T00:00:00Z' });
  ctx.data.nodes = ctx.data.nodes.filter((item) => item.id === node.id);
  ctx.data.sources = [source];
  ctx.data.jobs = [{ ...job, partition: 'gpu', account: 'research' }];
  ctx.data.recent_failures = [];
  source.qos = source.qos.filter((item) => item.name === job.qos);
  await render();
  const row = host.querySelector<HTMLButtonElement>('.plan-queues .plan-show')!.closest('tr')!;
  for (const press of [() => click(answerCopy()), async () => copyIn(await command(row))]) {
    await press();
    const text = vi.mocked(ctx.copy).mock.calls.at(-1)![0];
    expect(text).not.toContain('-p ');
    expect(text).toContain('-A research');
  }
});

it('comes back to the last question from the menu, but not to that of the other data', async () => {
  window.history.replaceState(null, '', '/?demo=true#/plan?gpus=4&model=H100&hours=12');
  await render();
  await act(async () => root.unmount());
  root = createRoot(host);
  window.history.replaceState(null, '', '/?demo=true#/plan');
  await render();
  expect(Object.fromEntries(routeParams())).toMatchObject({
    gpus: '4',
    model: 'H100',
    hours: '12',
  });
  // With the job it was for, and the memory that this job needs.
  await act(async () => root.unmount());
  root = createRoot(host);
  const forJob = { gpus: '4', from: 'a:7', record: 'failure', memory: '192', tasks: '2-3' };
  window.history.replaceState(null, '', `/?demo=true#/plan?${new URLSearchParams(forJob)}`);
  await render();
  await act(async () => root.unmount());
  root = createRoot(host);
  window.history.replaceState(null, '', '/?demo=true#/plan');
  await render();
  expect(Object.fromEntries(routeParams())).toMatchObject(forJob);
  // A link that asks something is that question.
  await act(async () => root.unmount());
  root = createRoot(host);
  window.history.replaceState(null, '', '/?demo=true#/plan?gpus=2');
  await render();
  expect(routeParams().get('hours')).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  window.history.replaceState(null, '', '/#/plan');
  await act(async () => root.render(<PlanPage ctx={{ ...ctx, demo: !ctx.demo }} />));
  expect(routeParams().get('gpus')).toBeNull();
});

const field = (label: 'plan.gpus' | 'plan.runtime') =>
  host.querySelector<HTMLInputElement>(`[aria-label="${t(label)}"]`)!;
/** The run time the answer's command asks for; null where no command is offered. */
const asksFor = () =>
  host.querySelector('.plan-answer .plan-command-text')?.textContent?.match(/-t (\S+)/)?.[1] ??
  null;
/** Key by key into an emptied field, or all at once; then the field is left. */
async function write(input: HTMLInputElement, text: string, way: 'typed' | 'pasted') {
  await act(async () => input.focus());
  await type(input, '');
  if (way === 'pasted') await type(input, text);
  else for (const key of text) await type(input, input.value + key);
  await act(async () => input.blur());
}

it.each([
  ['12', '0-12:00:00', ''],
  ['12h', '0-12:00:00', '12 h'],
  ['12 hours', '0-12:00:00', '12 h'],
  ['12小时', '0-12:00:00', '12 h'],
  ['1,5', '0-01:30:00', '1 h 30 min'],
  ['1.5', '0-01:30:00', ''],
  ['2d', '2-00:00:00', '2 d'],
  ['2 days', '2-00:00:00', '2 d'],
  ['1.5 days', '1-12:00:00', '1 d 12 h'],
  ['2天', '2-00:00:00', '2 d'],
  ['12:00', '0-12:00:00', '12 h'],
  ['12：30', '0-12:30:00', '12 h 30 min'],
  ['1-12', '1-12:00:00', '1 d 12 h'],
  ['1-12:00:00', '1-12:00:00', '1 d 12 h'],
  ['0-00:30', '0-00:30:00', '30 min'],
])('keeps "%s" as written, and asks the scheduler for %s', async (text, time, read) => {
  await render();
  for (const way of ['typed', 'pasted'] as const) {
    await write(field('plan.runtime'), text, way);
    expect(field('plan.runtime').value).toBe(text);
    expect(routeParams().get('hours')).toBe(text);
    expect(host.querySelector('.plan-invalid')).toBeNull();
    expect(asksFor()).toBe(time);
    // What is not a plain number is read back.
    expect(host.querySelector('#plan-read')?.textContent ?? '').toBe(
      read && t('plan.hours.read', { time: read }),
    );
  }
});

it.each(['abc', '12x', '12:', '1-', '1:75', '1,500', '-2', '0', '1e3', '2 weeks'])(
  'keeps "%s" as written, says why and offers no command, the field left too',
  async (text) => {
    await render();
    for (const way of ['typed', 'pasted'] as const) {
      await write(field('plan.runtime'), text, way);
      expect(field('plan.runtime').value).toBe(text);
      expect(field('plan.runtime').getAttribute('aria-invalid')).toBe('true');
      expect(host.querySelector('.plan-invalid')!.textContent).toBe(t('plan.invalid.hours'));
      expect(host.querySelector('.plan-answer, .plan-options, .plan-how, pre')).toBeNull();
    }
  },
);

it.each(['abc', '1.5', '-5', '8 GPUs'])(
  'keeps "%s" in the GPU field as written and offers no command',
  async (text) => {
    await render();
    for (const way of ['typed', 'pasted'] as const) {
      await write(field('plan.gpus'), text, way);
      expect(field('plan.gpus').value).toBe(text);
      expect(host.querySelector('.plan-invalid')!.textContent).toBe(t('plan.invalid.gpus'));
      expect(host.querySelector('.plan-answer, .plan-options, pre')).toBeNull();
    }
  },
);

it('reads a link as it reads the field', async () => {
  window.history.replaceState(null, '', '/?demo=true#/plan?gpus=1&hours=1-12');
  await render();
  expect(field('plan.runtime').value).toBe('1-12');
  expect(asksFor()).toBe('1-12:00:00');
  await act(async () => setRouteParams({ hours: '1-12:00:00:00', gpus: 'two' }));
  expect(field('plan.runtime').value).toBe('1-12:00:00:00');
  expect(field('plan.gpus').value).toBe('two');
  expect([...host.querySelectorAll('.plan-invalid')].map((line) => line.textContent)).toEqual([
    t('plan.invalid.gpus'),
    t('plan.invalid.hours'),
  ]);
  expect(host.querySelector('pre')).toBeNull();
});

it('steps the GPU count with the arrows', async () => {
  await render();
  const press = (key: string) =>
    act(async () => {
      field('plan.gpus').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  await press('ArrowUp');
  expect(field('plan.gpus').value).toBe('2');
  await press('ArrowDown');
  await press('ArrowDown');
  expect(field('plan.gpus').value).toBe('1');
});

it('replaces inherited limits on preset changes and keeps a custom duration', async () => {
  const job = ctx.data.jobs[0];
  ctx.data.recent_failures = [];
  ctx.data.jobs = [
    { ...job, id: 'short', time_limit: '02:00:00' },
    { ...job, id: 'long', time_limit: '08:00:00' },
    { ...job, id: 'unknown', time_limit: null, gpu_count: 1 },
  ];
  // The run time that the page starts with is not the reader's own.
  window.history.replaceState(null, '', '/?demo=true#/plan');
  await render();
  expect(routeParams().get('hours')).toBe('8');
  const presets = host.querySelectorAll<HTMLButtonElement>('.plan-presets button');
  expect(presets).toHaveLength(3);
  await act(async () => presets[0].click());
  expect(routeParams().get('hours')).toBe('2');
  await act(async () => presets[1].click());
  expect(routeParams().get('hours')).toBe('8');
  await act(async () => presets[2].click());
  expect(routeParams().has('hours')).toBe(false);
  await act(async () => setRouteParams({ hours: '6' }));
  await act(async () => presets[0].click());
  expect(routeParams().get('hours')).toBe('6');
});

it('returns to a failure even when the scheduler has requeued the same ID', async () => {
  const failure = ctx.data.recent_failures![0];
  ctx.data.jobs.push({ ...ctx.data.jobs[0], id: failure.id, name: 'running again' });
  window.history.replaceState(
    null,
    '',
    '#/jobs?state=failed&failure=' + encodeURIComponent(failure.id),
  );
  await act(async () => root.render(<JobDetail job={failure} ctx={ctx} />));
  const plan = host.querySelector<HTMLAnchorElement>('a[href^="#/plan"]')!.hash;
  window.history.replaceState(null, '', plan);
  await render();
  // The reader's own failure is one of the buttons above, and that one is pressed, not one for
  // the running job with its ID.
  expect(host.querySelector('.plan-presets [aria-pressed="true"]')!.textContent).toContain(
    failure.name,
  );
  // Somebody else's is no button, so it has its own line, with the way back.
  failure.user = 'bob';
  await render();
  expect(host.querySelector('.plan-from')!.textContent).toContain(failure.name);
  const back = host.querySelector<HTMLAnchorElement>('.plan-from a')!.hash;
  expect(new URLSearchParams(back.split('?')[1]).get('failure')).toBe(failure.id);
  ctx.data.recent_failures = [];
  await render();
  // Its name came with the link, so the request still says what it is for.
  expect(host.querySelector('.plan-from')!.textContent).toBe(
    t('plan.forJob', { name: failure.name }),
  );
  expect(host.querySelector('.plan-from a')).toBeNull();
});

it('preset chips fill only the request and job context, leaving a typed run time', async () => {
  ctx.data.jobs[0].submitted_at = '2099-01-01T00:00:00Z';
  await act(async () => setRouteParams({ hours: '24' }));
  await render();
  const presets = host.querySelectorAll<HTMLButtonElement>('.plan-presets button');
  expect(presets.length).toBe(3);
  await act(async () => presets[0].click());
  expect(routeParams().get('gpus')).toBe('4');
  expect(routeParams().get('hours')).toBe('24');
  expect(routeParams().get('from')).toBe(ctx.data.jobs[0].id);
  expect(ctx.copy).not.toHaveBeenCalled();
});

it.each(['en', 'zh-CN'] as const)(
  'links pending and failed drawers, but not a running job (%s)',
  async (locale) => {
    setLocale(locale);
    const pending = ctx.data.jobs.find((job) => job.state === 'PENDING')!;
    for (const job of [pending, ctx.data.recent_failures![0], ctx.data.jobs[0]]) {
      await act(async () => root.render(<JobDetail job={job} ctx={ctx} />));
      const link = host.querySelector<HTMLAnchorElement>('a');
      if (job.state === 'RUNNING') expect(link).toBeNull();
      else {
        expect(link!.textContent).toBe(t('plan.findAnother'));
        const params = new URLSearchParams(link!.hash.split('?')[1]);
        expect(params.get('from')).toBe(job.id);
        expect(params.get('gpus')).toBe(String(job.gpu_count));
      }
    }
  },
);

it('never offers Kubernetes copy actions', async () => {
  ctx.data.sources.forEach((source) => {
    source.driver = 'kubernetes';
  });
  await render();
  expect(
    host.querySelector(`[aria-label^="${t('plan.submit.copyFor', { name: '' })}"]`),
  ).toBeNull();
  expect(host.querySelector(`[aria-label^="${t('plan.submit.format')}"]`)).toBeNull();
  expect(host.querySelector('.plan-show')).toBeNull();
});

it('counts the queued GPUs that the room does not subtract', async () => {
  window.history.replaceState(null, '', '/?demo=true#/plan?gpus=4&model=H100&hours=24');
  await render();
  // rl-agent / rollout asks for 16 GPUs, more than the room left for this login.
  const said = t('plan.queuedThere', { amount: t('plan.amount.any', { count: 16 }) });
  const line = [...host.querySelectorAll('.plan-about span')].find(
    (part) => part.textContent === said,
  )!;
  // The scheduler's own word for why it waits is kept on hover.
  expect(line.getAttribute('title')).toBe('QOSMaxGRESPerUser');
});

it('answers a smaller request from a waiting job with the queue that job waits in', async () => {
  const job = ctx.data.jobs.find(({ name }) => name === 'rl-agent / rollout')!;
  window.history.replaceState(null, '', `/?demo=true#/plan?from=${encodeURIComponent(job.id)}`);
  await render();
  const card = () => host.querySelector('.plan-answer')!;
  // Its own queue would take 8 and not the 16 it asks for.
  expect(card().querySelector('.plan-command')).toBeNull();
  const fewer = [...card().querySelectorAll('button')].find(
    (button) => button.textContent === t('plan.alt.gpus.button', { count: 8 }),
  )!;
  await click(fewer);
  expect(card().querySelector('h2')!.textContent).toBe(t('plan.head.now', { place: 'Cluster B' }));
  expect(card().textContent).toContain(t('plan.second'));
  await click(answerCopy());
  expect(ctx.copy).toHaveBeenLastCalledWith(expect.stringContaining('gpu:H100:8'), {
    kind: 'command',
    message: expect.any(String),
  });
});

it.each(['en', 'zh-CN'] as const)(
  'says whose login runs the command only where several are connected (%s)',
  async (locale) => {
    setLocale(locale);
    window.history.replaceState(null, '', '/?demo=true#/plan?gpus=1&model=A100%2080GB');
    // Her job limit there is full while this one waits for it.
    ctx.data.jobs = ctx.data.jobs.filter((job) => job.reason !== 'AssocMaxJobsLimit');
    await render();
    const card = () => host.querySelector('.plan-answer')!;
    const note = t('plan.step.loginAs', { name: 'alice', cluster: 'Cluster A' });
    expect(card().textContent).toContain(note);
    await click(answerCopy());
    expect(ctx.copy).toHaveBeenLastCalledWith(expect.stringContaining('-q long'), {
      kind: 'command',
      message: copied('alice', 'long', 168),
    });
    // Another login's queue never leads the page: it is folded away, and its copy says whose.
    const logins = card().querySelector<HTMLDetailsElement>('.plan-queues-all .plan-queues-all')!;
    expect(logins.querySelector('summary')!.textContent).toBe(
      t('plan.logins', { names: listText(['bob', 'carol']) }),
    );
    expect(logins.open).toBe(false);
    const bob = [...logins.querySelectorAll('h4')].find((item) => item.textContent === 'bob')!;
    const theirs = bob.nextElementSibling!.querySelector<HTMLButtonElement>('.plan-show')!;
    await copyIn(await command(theirs.closest('tr')!));
    expect(vi.mocked(ctx.copy).mock.calls.at(-1)![1]!.message).toContain(
      t('plan.submit.copiedAs', { name: 'bob' }),
    );
    ctx.data.sources = ctx.data.sources.filter(
      (source) => !['bob', 'carol'].includes(source.username),
    );
    await render();
    expect(host.textContent).not.toContain(note);
  },
);

it('uses recent failures but not stale live jobs as evidence for copied flags', async () => {
  const source = ctx.data.sources.find((item) => item.id === ctx.data.jobs[0].source_id)!;
  source.capabilities = source.capabilities!.filter((item) => item !== 'jobs');
  ctx.data.recent_failures = [];
  await render();
  const note = unfilled(source.name, 'account');
  const normal = () => command(queue(source.name, 'normal'));
  expect((await normal()).textContent).toContain(note);
  ctx.data.recent_failures = [{ ...ctx.data.jobs[0], state: 'FAILED', end: null, exit_code: null }];
  await render();
  expect((await normal()).textContent).not.toContain(note);
  await copyIn(await normal());
  expect(ctx.copy).toHaveBeenCalledWith(expect.stringContaining('-A demo-lab'), {
    kind: 'command',
    message: expect.stringContaining(t('plan.submit.copiedAs', { name: 'alice' })),
  });
});

it.each(['en', 'zh-CN'] as const)(
  'fills the sentence from the job, and says so when its GPU count is unknown or zero (%s)',
  async (locale) => {
    setLocale(locale);
    const job = ctx.data.jobs.find((item) => item.name === 'llm-sft / ablation')!;
    window.history.replaceState(
      null,
      '',
      `#/plan?gpus=${job.gpu_count}&model=${job.gpu_type}&from=${encodeURIComponent(job.id)}`,
    );
    await render();
    const line = () => host.querySelector('.plan-from > span')!.textContent;
    const count = () => host.querySelector<HTMLInputElement>('.plan-form input')!.value;
    // While its count is known the job is one of the buttons above, pressed.
    expect(host.querySelector('.plan-presets [aria-pressed="true"]')!.textContent).toContain(
      job.name,
    );
    expect(count()).toBe(String(job.gpu_count));
    for (const unknown of [null, 0]) {
      job.gpu_count = unknown;
      window.history.replaceState(null, '', `#/plan?from=${encodeURIComponent(job.id)}`);
      await render();
      expect(line()).toBe(t('plan.forJob', { name: job.name }));
      expect(host.querySelector('.plan-origin')!.textContent).toContain(t('plan.fromUnknown'));
      expect(count()).toBe('1');
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'labels and deduplicates presets by their filled request (%s)',
  async (locale) => {
    setLocale(locale);
    const job = ctx.data.jobs[0];
    ctx.data.jobs = [
      { ...job, id: 'unlisted', gpu_count: 4, gpu_type: 'unlisted' },
      { ...job, id: 'multi', gpu_count: 4, gpu_type: 'A100,H100' },
      { ...job, id: 'unknown', gpu_count: 4, gpu_type: null },
      { ...job, id: 'one', gpu_count: 1, gpu_type: null },
      { ...job, id: 'known', gpu_count: 4 },
    ];
    ctx.data.recent_failures = [];
    await render();
    const presets = host.querySelectorAll<HTMLButtonElement>('.plan-presets button');
    expect(presets).toHaveLength(3);
    expect(presets[0].textContent).toBe(t('plan.preset.noModel', { count: 4, name: job.name }));
    expect(presets[1].textContent).toBe(t('plan.preset.noModel', { count: 1, name: job.name }));
    expect(presets[2].textContent).toBe(
      t('plan.preset', { count: 4, model: job.gpu_type, name: job.name }),
    );
    for (const [index, count, model] of [
      [0, '4', ''],
      [1, '1', ''],
      [2, '4', job.gpu_type!],
    ] as const) {
      await act(async () => presets[index].click());
      expect(host.querySelector<HTMLInputElement>('.plan-form input')!.value).toBe(count);
      expect(host.querySelector<HTMLSelectElement>('.plan-form select')!.value).toBe(model);
    }
  },
);

it('copies current jobs from a twin when the kept login has stale jobs, but excludes stale twins', async () => {
  const job = ctx.data.jobs[0];
  const source = ctx.data.sources.find((item) => item.id === job.source_id)!;
  const twin = { ...source, id: 'twin', capabilities: ['jobs'], qos: [] };
  source.capabilities = source.capabilities!.filter((item) => item !== 'jobs');
  ctx.data.sources.push(twin);
  ctx.data.jobs = [{ ...job, source_id: twin.id, account: 'twin-account' }];
  ctx.data.recent_failures = [];
  const normal = () => command(queue(source.name, 'normal'));
  const copy = async () => copyIn(await normal());
  await render();
  expect(
    planOptions(ctx.data, { gpus: 1, gpuType: '', hours: null }).find(
      (option) =>
        option.source.cluster_id === source.cluster_id &&
        option.source.username === source.username &&
        option.qos === 'normal',
    )!.source.id,
  ).toBe(source.id);
  await copy();
  expect(ctx.copy).toHaveBeenLastCalledWith(expect.stringMatching(/-p gpu .*-A twin-account/), {
    kind: 'command',
    message: expect.stringContaining(t('plan.submit.copiedAs', { name: 'alice' })),
  });
  twin.stale = true;
  await render();
  expect((await normal()).textContent).toContain(unfilled(source.name, 'account'));
  await copy();
  expect(vi.mocked(ctx.copy).mock.calls.at(-1)![0]).not.toContain('-A twin-account');
});

it.each(['en', 'zh-CN'] as const)(
  'opens each place on its steps and queues, and names repeated controls (%s)',
  async (locale) => {
    setLocale(locale);
    ctx.demo = true;
    await render();
    const rows = host.querySelectorAll<HTMLButtonElement>('.plan-place [aria-expanded].item-open');
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows) {
      // A row has one button, which opens it: nothing is copied without being seen.
      expect(row.parentElement!.querySelectorAll('button')).toHaveLength(1);
      const detail = document.getElementById(row.getAttribute('aria-controls')!)!;
      expect(detail.hidden).toBe(true);
      await click(row);
      expect(detail.hidden).toBe(false);
      expect(row.getAttribute('aria-expanded')).toBe('true');
    }
    const steps = [...host.querySelectorAll('.plan-place .plan-detail > .plan-command')];
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      const table = step.parentElement!.querySelector('.plan-queues')!;
      expect(step.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    for (const table of host.querySelectorAll('.plan-queues')) {
      const heads = [...table.querySelectorAll('thead th')].map((cell) => cell.textContent);
      // Another login's figures are named as its own.
      const other = table.closest('.plan-queues-all') !== null && heads[2] !== t('plan.col.use');
      expect(heads).toEqual([
        t(heads[0] === t('plan.col.qos') ? 'plan.col.qos' : 'plan.col.queue'),
        t('plan.col.wall'),
        other ? t('plan.col.use.of', { name: 'bob' }) : t('plan.col.use'),
        t('plan.col.verdict'),
        t('plan.command'),
      ]);
      for (const cell of table.querySelectorAll<HTMLTableCellElement>('.note-row td'))
        expect(cell.colSpan).toBe(heads.length);
      const names = [...table.querySelectorAll('.plan-show')].map((button) =>
        button.getAttribute('aria-label'),
      );
      expect(new Set(names).size).toBe(names.length);
      for (const name of names) expect(name).toContain(' · ');
    }
    // Shortest time limit first: Cluster A's queues allow 2 h, 24 h and 168 h.
    const listed = [...place('Cluster A').querySelector('.plan-queues tbody')!.children]
      .filter((row) => !row.classList.contains('note-row'))
      .map((row) => (row as HTMLTableRowElement).cells[0].textContent);
    expect(listed).toEqual(['debug', 'normal', 'long']);
    const machine = host.querySelector<HTMLPreElement>('.plan-machine pre')!;
    expect(machine.tabIndex).toBe(0);
    expect(machine.getAttribute('aria-label')).toBeTruthy();
    await click(host.querySelector<HTMLElement>('.plan-machine .plan-submit button')!);
    expect(ctx.copy).toHaveBeenLastCalledWith(machine.textContent, {
      kind: 'command',
      message: t('plan.machineCopied'),
    });
  },
);

it.each(['en', 'zh-CN'] as const)(
  'shows the command under a queue’s row from its button, and copies what it shows (%s)',
  async (locale) => {
    setLocale(locale);
    await render();
    const row = queue('Cluster A', 'normal');
    const show = row.querySelector<HTMLButtonElement>('.plan-show')!;
    expect(show.textContent).toBe(t('plan.command'));
    expect(show.getAttribute('aria-expanded')).toBe('false');
    const under = () =>
      row.nextElementSibling?.querySelector('.plan-command-text')?.textContent ?? '';
    expect(under()).toBe('');
    const open = await command(row);
    expect(show.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(show.getAttribute('aria-controls')!)).toBe(
      open.querySelector('td'),
    );
    expect(under()).toContain('-q normal ');
    expect(ctx.copy).not.toHaveBeenCalled();
    await copyIn(open);
    expect(ctx.copy).toHaveBeenLastCalledWith(under(), {
      kind: 'command',
      message: copied(),
    });
    await click(show);
    expect(show.getAttribute('aria-expanded')).toBe('false');
    expect(under()).toBe('');
  },
);

/** llm-sft / long context ran out of memory with 4 GPUs and 32 CPU cores. */
const outOfMemory = () => ctx.data.recent_failures!.find((job) => job.state === 'OUT_OF_MEMORY')!;
/** The first command on the page: the answer's, or that of the first place that would take it. */
const shown = () => host.querySelector('.plan-command-text')!.textContent!;

it.each(['en', 'zh-CN'] as const)(
  'asks for the CPU cores and memory of the job it repeats (%s)',
  async (locale) => {
    setLocale(locale);
    const job = outOfMemory();
    const from = `#/plan?from=${encodeURIComponent(job.id)}&record=failure`;
    window.history.replaceState(null, '', `${from}&memory=96`);
    // As one task had them: Slurm gives `-c` to each.
    vi.mocked(api).mockResolvedValueOnce({ log: null, memory: null, cpus: 32 } as never);
    await render();
    expect(shown()).toMatch(/ -c 32 .*--mem=96G /);
    expect(host.querySelector('.plan-origin')!.textContent).toContain(
      t('plan.rerun.memory', { name: job.name, memory: 96 }),
    );
    // As many cores for each GPU as the job had.
    await act(async () => setRouteParams({ gpus: '1' }));
    expect(shown()).toMatch(/ -c 8 .*--mem=96G /);
    // Forgetting the job forgets what was taken from it.
    await click(host.querySelector<HTMLButtonElement>('.plan-from .icon-button')!);
    expect(routeParams().has('memory')).toBe(false);
    expect(shown()).not.toMatch(/ -c |--mem/);
    // Where the memory it had was not read, the reader is told to set it.
    window.history.replaceState(null, '', from);
    await render();
    expect(shown()).not.toContain('--mem');
    expect(host.querySelector('.plan-origin')!.textContent).toContain(
      t('plan.rerun.memoryUnknown', { name: job.name }),
    );
  },
);

it('links a job that ran out of memory to a request for half as much again', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    log: null,
    log_reason: 'unreachable',
    memory: { requested_mb: 65536, peak_mb: 65126, basis: 'job' },
    memory_reason: null,
    observed_at: '2026-01-05T10:00:00+00:00',
  });
  await act(async () => root.render(<JobDetail job={outOfMemory()} ctx={ctx} />));
  const link = () => host.querySelector<HTMLAnchorElement>('a[href^="#/plan"]')!.hash;
  expect(new URLSearchParams(link().split('?')[1]).get('memory')).toBe('96');
  window.history.replaceState(null, '', link());
  await render();
  expect(shown()).toContain('--mem=96G');
});

it('estimates one whole machine and keeps missing prices explicit', async () => {
  const instance = ctx.data.instances.find((item) => item.name === 'lab-server')!;
  instance.gpus_observed_at = new Date().toISOString();
  instance.hourly_cost = 1.5;
  instance.currency = 'EUR';
  window.history.replaceState(null, '', '#/plan?gpus=2&hours=4');
  await render();
  const machines = () => host.querySelector('.plan-machine')!.textContent;
  expect(machines()).toContain(t('plan.machineCost', { hours: 4, amount: money(6, 'EUR') }));
  instance.hourly_cost = null;
  await render();
  expect(machines()).toContain(t('plan.machineNoPrice'));
  expect(machines()).not.toContain(money(6, 'EUR'));
});

it('withholds the best estimate while showing a cached dashboard', async () => {
  await render();
  expect(host.querySelector('.plan-best')).not.toBeNull();
  ctx.disconnected = true;
  await render();
  expect(host.querySelector('.plan-best')).toBeNull();
  expect(host.textContent).toContain(t('plan.offline'));
  ctx.disconnected = false;
  await render();
  expect(host.querySelector('.plan-best')).not.toBeNull();
});

it('changes the request from the one button and keeps the keyboard on the answer', async () => {
  window.history.replaceState(null, '', '/?demo=true#/plan?gpus=16&model=H100');
  await render();
  const heading = () => host.querySelector('.plan-answer h2')!;
  expect(heading().textContent).toBe(t('plan.head.nothing', { what: '16 H100' }));
  expect(host.querySelectorAll('.button.primary')).toHaveLength(1);
  await click(host.querySelector<HTMLElement>('.plan-answer .button.primary')!);
  expect(routeParams().get('gpus')).toBe('8');
  expect(heading().textContent).toBe(t('plan.head.now', { place: 'Cluster B' }));
  expect(document.activeElement).toBe(heading());
});

it('keeps what was typed, says the limit, and offers no command until it is valid', async () => {
  await render();
  const [gpus, hours] = host.querySelectorAll<HTMLInputElement>('.plan-form input');
  // Retyping 4 as 2: the field is empty in between, so the digits do not add up to 42.
  for (const value of ['4', '', '2']) await type(gpus, value);
  expect(gpus.value).toBe('2');
  expect(routeParams().get('gpus')).toBe('2');
  for (const value of ['5000', '0', '1.5', '-5']) {
    await type(gpus, value);
    expect(gpus.value).toBe(value);
    expect(routeParams().get('gpus')).toBe(value);
    expect(gpus.getAttribute('aria-invalid')).toBe('true');
    expect(host.querySelector('.plan-invalid')!.textContent).toBe(t('plan.invalid.gpus'));
    expect(host.querySelector('.plan-answer, .plan-options, .plan-how, pre')).toBeNull();
  }
  await type(gpus, '2');
  await type(hours, '0');
  expect(host.querySelector('.plan-invalid')!.textContent).toBe(t('plan.invalid.hours'));
  expect(host.querySelector('.plan-answer')).toBeNull();
  await type(hours, '');
  expect(host.querySelector('.plan-invalid')).toBeNull();
  expect(host.querySelector('.plan-answer')).not.toBeNull();
});

it('selects a number that is clicked, so that typing replaces it', async () => {
  await render();
  const gpus = host.querySelector<HTMLInputElement>('.plan-form input')!;
  const select = vi.spyOn(gpus, 'select');
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  await act(async () => void gpus.dispatchEvent(down));
  // Kept from the browser, which would put the cursor inside the number.
  expect(down.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(gpus);
  expect(select).toHaveBeenCalled();
});

it('brings the request back on Back after a choice changed it', async () => {
  window.history.replaceState(null, '', '/?demo=true#/plan?gpus=64&model=H100');
  await render();
  // What would start now is the button; the most there is, later, is a sentence beside it.
  await click(host.querySelector<HTMLElement>('.plan-choices .button')!);
  expect(routeParams().get('gpus')).toBe('8');
  await act(async () => {
    const back = new Promise((done) => window.addEventListener('popstate', done, { once: true }));
    window.history.back();
    await back;
  });
  expect(routeParams().get('gpus')).toBe('64');
  expect(host.querySelector<HTMLInputElement>('.plan-form input')!.value).toBe('64');
});

it.each(['en', 'zh-CN'] as const)(
  'says how to log in, and writes the command to wait with when asked (%s)',
  async (locale) => {
    setLocale(locale);
    window.history.replaceState(null, '', '/?demo=true#/plan?gpus=16&model=H100');
    ctx.nodes = [
      { id: 'example:lab-gateway', name: 'Lab gateway', ssh_alias: 'lab-gateway', mode: 'collect' },
    ] as Ctx['nodes'];
    await render();
    // Folded, as a change that starts now is offered first.
    const wait = host.querySelector<HTMLDetailsElement>('.plan-wait')!;
    expect(wait.open).toBe(false);
    expect(host.querySelectorAll('.plan-answer .button.primary')).toHaveLength(1);
    await click(host.querySelector<HTMLElement>('.plan-wait .command .icon-button')!);
    expect(ctx.copy).toHaveBeenLastCalledWith('ssh -t lab-gateway ssh alice@cluster-b', {
      kind: 'command',
      message: t('plan.loginCopied'),
    });
    await click(answerCopy());
    expect(ctx.copy).toHaveBeenLastCalledWith(
      expect.stringMatching(/^sbatch .*-q long .*--gres=gpu:H100:\d+ your-job\.sh$/),
      { kind: 'command', message: expect.stringContaining(queueSaid('long', 168)) },
    );
  },
);

it('offers no other queue to a job that waits on its own setting', async () => {
  const job = ctx.data.jobs.find((item) => item.name === 'llm-sft / ablation')!;
  job.reason = 'Dependency';
  window.history.replaceState(null, '', `/?demo=true#/plan?from=${encodeURIComponent(job.id)}`);
  await render();
  const card = host.querySelector('.plan-answer')!;
  expect(card.querySelector('h2')!.textContent).toBe(t('plan.head.blocked'));
  expect(card.querySelector('button, pre')).toBeNull();
});

it('offers to add a cluster only where that can be done', async () => {
  ctx.data.sources = [];
  ctx.data.instances = [];
  ctx.data.nodes = [];
  await render();
  expect(host.textContent).toContain(t('setup.none.plan'));
  expect(host.querySelector('button')!.textContent).toBe(t('setup.addCluster'));
  ctx.readOnly = true;
  await render();
  expect(host.querySelector('button')).toBeNull();
});

it.each(['en', 'zh-CN'] as const)(
  'asks twice the time for a run its limit stopped, and says so (%s)',
  async (locale) => {
    setLocale(locale);
    const job = ctx.data.jobs[0];
    job.state = 'TIMEOUT';
    job.time_limit = '02:00:00';
    window.history.replaceState(null, '', `#/plan?from=${encodeURIComponent(job.id)}&record=job`);
    await render();
    const hours = () => host.querySelectorAll<HTMLInputElement>('.plan-form input')[1];
    expect(hours().value).toBe('4');
    const why = t('plan.timeout', {
      name: job.name,
      limit: t('plan.hours', { count: 2 }),
      double: t('plan.hours', { count: 4 }),
    });
    expect(host.querySelector('.plan-origin')!.textContent).toContain(why);
    // A time the reader sets replaces it, and the explanation goes with it.
    await act(async () => setRouteParams({ hours: '3' }));
    expect(hours().value).toBe('3');
    expect(host.textContent).not.toContain(why);
  },
);

it('gives one sentence for two limits the reader’s own jobs fill', async () => {
  window.history.replaceState(null, '', '#/plan?gpus=16&hours=8');
  await render();
  expect(host.querySelector('.plan-answer')!.textContent).toContain(
    t('plan.stop.both', { qos: 'long', held: 4, limit: 16, gpus: 16 }),
  );
});

it('ties the reader’s room to its queue where another of theirs there leaves more', async () => {
  // Cluster B: 4 more in `normal`, where the request goes; 8 more in `long`.
  window.history.replaceState(null, '', '#/plan?gpus=4&hours=8');
  await render();
  expect(host.querySelector('.plan-answer')!.textContent).toContain(
    t('plan.room.here', { count: 4 }),
  );
});

it('says why of each cluster in its own line, those not looked at too', async () => {
  window.history.replaceState(null, '', '#/plan?gpus=64');
  await render();
  const lines = [...host.querySelectorAll('.plan-answer > p')].map((line) => line.textContent!);
  const clusters = ctx.groups.filter((group) => group.kind === 'cluster');
  expect(clusters.length).toBeGreaterThan(2);
  for (const { label } of clusters)
    expect(lines.filter((line) => line.startsWith(label))).toHaveLength(1);
});

/** What the cluster says of a task of train-sweep, to its panel and to the planner alike. */
function swept() {
  vi.mocked(api).mockResolvedValue({
    log: null,
    log_reason: 'not_found',
    memory: { requested_mb: 32768, peak_mb: null, basis: 'job' },
    memory_reason: 'not_sampled',
    observed_at: '2026-01-05T10:00:00+00:00',
    folder: '/home/alice/sweep',
    script: '/home/alice/sweep/sweep.sh',
  } as never);
  onTestFinished(() => void vi.mocked(api).mockReset());
  const tasks = ctx.data.recent_failures!.filter((job) => job.name === 'train-sweep');
  return {
    lost: tasks.find((job) => job.array_index === '0')!,
    errors: tasks.filter((job) => job.array_index !== '0'),
  };
}
/** The command a panel gives to run the job again, under its answer. */
const rerun = () =>
  [...host.querySelectorAll('.pane-head .command code')]
    .map((code) => code.textContent!)
    .find((text) => text.startsWith('cd '))!;
/** Follows the panel's "Where to run it" to the planner. */
async function followPanel() {
  const link = host.querySelector<HTMLAnchorElement>('a.button[href^="#/plan"]')!;
  window.history.replaceState(null, '', link.hash);
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
}

it('gives one task of an array the command its panel gives', async () => {
  const { lost } = swept();
  await act(async () => root.render(<JobDetail job={lost} ctx={ctx} />));
  const command = rerun();
  expect(command).toContain('--mem=32G --array=0 --exclude=b-gpu-07 sweep.sh');
  await followPanel();
  expect(shown()).toBe(command);
  expect(host.querySelector('.plan-notes')!.textContent).toContain(
    t('plan.submit.tasks', { count: 1, tasks: '0' }),
  );
});

it('names every task the array’s panel runs again', async () => {
  swept();
  // Their time limit is what stopped them, so the panel offers another place.
  ctx.data.recent_failures = ctx.data.recent_failures!.map((job) =>
    job.name === 'train-sweep' && job.array_index !== '0' ? { ...job, state: 'TIMEOUT' } : job,
  );
  const late = ctx.data.recent_failures.filter((job) => job.state === 'TIMEOUT' && job.array_id);
  await act(async () => root.render(<ArrayDetail jobs={late} ctx={ctx} />));
  const flags = (command: string) => command.split(/ (?=-)/).sort();
  const command = rerun();
  expect(command).toContain('--array=1-59');
  await followPanel();
  expect(flags(shown().replace(' sweep.sh', ''))).toEqual(flags(command.replace(' sweep.sh', '')));
  expect(shown()).toMatch(/ sweep\.sh$/);
  // The button for one task of the array asks for that task: it is not the one pressed.
  expect(host.querySelector('.plan-presets [aria-pressed="true"]')).toBeNull();
  await act(async () => setRouteParams({ tasks: '1,4-7' }));
  expect(shown()).toContain('--array=1,4-7 sweep.sh');
  expect(host.querySelector('.plan-notes')!.textContent).toContain(
    t('plan.submit.tasks', { count: 5, tasks: '1,4-7' }),
  );
  // Nothing but numbers and ranges goes into the command.
  await act(async () => setRouteParams({ tasks: '1;rm' }));
  expect(shown()).toMatch(/--array=\d+ sweep\.sh$/);
});

it('reads what a shortcut’s job asked for before it gives the command', async () => {
  const { lost } = swept();
  await render();
  const button = [...host.querySelectorAll<HTMLButtonElement>('.plan-presets button')].find(
    (item) => item.textContent!.includes(t('plan.taskOf', { name: 'train-sweep', task: '0' })),
  )!;
  let answer!: (value: unknown) => void;
  vi.mocked(api).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never);
  await click(button);
  // Until it is read the box keeps its place: no command that another would take over from.
  const command = () => host.querySelector<HTMLElement>('.plan-command-text')!;
  expect(command().style.visibility).toBe('hidden');
  expect(answerCopy().disabled).toBe(true);
  expect(host.textContent).not.toContain(t('plan.submit.noMemory'));
  await act(async () =>
    answer({ memory: { requested_mb: 16000 }, folder: '/home/alice/sweep', log: null }),
  );
  expect(command().style.visibility).toBe('');
  expect(command().textContent).toContain('--mem=16000M --array=0 ');
  expect(command().textContent).toMatch(/^cd \/home\/alice\/sweep && sbatch .* YOUR-SCRIPT\.sh$/);
  expect(routeParams().get('from')).toBe(lost.id);
});

it('says under the command that the job is stopped at the time it asks for', async () => {
  window.history.replaceState(null, '', '#/plan?gpus=1&hours=5');
  await render();
  const said = t('plan.step.limit', { time: duration(5) });
  expect(shown()).toContain(' -t 0-05:00:00');
  expect(host.textContent).toContain(said);
  // Without a time in the command there is none to name.
  window.history.replaceState(null, '', '#/plan?gpus=1');
  await render();
  await act(async () => window.dispatchEvent(new HashChangeEvent('hashchange')));
  expect(shown()).not.toContain(' -t ');
  expect(host.textContent).not.toContain(t('plan.step.limit', { time: '' }).split('  ')[0]);
});

it('says the memory is not known only when it cannot be read', async () => {
  const { lost } = swept();
  vi.mocked(api).mockRejectedValue(new Error('offline'));
  window.history.replaceState(
    null,
    '',
    `#/plan?from=${encodeURIComponent(lost.id)}&record=failure`,
  );
  await render();
  expect(shown()).not.toContain('--mem');
  expect(shown()).toContain(' --array=0 ');
  expect(host.querySelector('.plan-notes')!.textContent).toContain(t('plan.submit.noMemory'));
  // It repeats a job, which has a script: none is asked for, only its name.
  expect(shown()).toMatch(/ YOUR-SCRIPT\.sh$/);
  expect(host.textContent).toContain(t('plan.step.submitNamed'));
  expect(host.textContent).not.toContain(t('plan.step.noScript'));
});

it('says why a machine that is idle has no free GPU', async () => {
  await render();
  const row = () =>
    [...host.querySelectorAll('.plan-place')].find((item) => item.textContent?.includes('dev-box'))!
      .textContent;
  expect(row()).toContain(t('plan.row.held'));
  // At work, it is simply full.
  const instance = ctx.data.instances.find((item) => item.name === 'dev-box')!;
  instance.low_use = { ...instance.low_use!, state: 'busy' };
  ctx = { ...ctx, data: { ...ctx.data, instances: [...ctx.data.instances] } };
  await render();
  expect(row()).not.toContain(t('plan.row.held'));
  expect(row()).toContain(t('plan.verdict.busy'));
});
