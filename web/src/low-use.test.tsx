// @vitest-environment jsdom
import { stateName } from './standing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { lowUseText, money } from './domain';
import { formatMessage, lowUseDuration, setLocale, t } from './i18n';
import { groupsOf } from './groups';
import { CloudPage } from './pages/Cloud';
import { InstanceDetail } from './pages/Details';
import { PlanPage } from './pages/Plan';
import { SettingsPage } from './pages/Settings';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import { setRouteParams } from './useRouteParam';

vi.mock('./api', () => ({ api: vi.fn() }));
let demo: ReturnType<typeof serverDemo>;
beforeAll(() => {
  demo = serverDemo();
});
let root: Root;
let host: HTMLDivElement;
let ctx: Ctx;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/#/cloud');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const data = structuredClone(demo);
  ctx = {
    data,
    groups: groupsOf(data),
    group: 'all',
    query: '',
    searchRef: { current: null },
    setGroup: vi.fn(),
    setQuery: vi.fn(),
    openInstance: vi.fn(),
    demo: false,
    webPlugins: [],
    reload: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn(),
  } as unknown as Ctx;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setLocale('en');
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const workstation = () => ctx.data.instances.find((i) => i.name === 'dev-box')!;
function drawer(item = workstation()) {
  const element = document.createElement('div');
  element.innerHTML = renderToStaticMarkup(
    <InstanceDetail item={item} ctx={ctx} onProbe={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />,
  );
  return element;
}
/** In the Cloud list, a paid machine nothing uses says so in the colour of a warning. */
function lowUseFlags() {
  return [...host.querySelectorAll('.item-what .amber-text')].map((cell) => cell.textContent);
}
const lowUseFlag = (duration: string) => t('cloud.idleFor', { duration });

describe.each(['en', 'zh-CN'] as const)('sustained low use in %s', (language) => {
  beforeEach(() => setLocale(language));
  it('keeps the server readings and optional cost in the drawer, not the title', () => {
    const item = workstation();
    const hint = ctx.data.attention!.find((a) => a.kind === 'instance_low_use')!;
    const sentence = lowUseText(item);
    expect(drawer().textContent).toContain(sentence);
    expect(sentence).not.toContain(item.name);
    // The Overview title names the machine and the state; readings, duration and cost are details.
    const title = formatMessage(hint.message);
    expect(title).toBe(language === 'en' ? `${item.name} is idle` : `${item.name} 闲置`);
    expect(title).toBe(t('msg.attention_instance_low_use', { name: item.name }));
    expect(title).not.toContain(lowUseDuration(60));
    expect(title).not.toContain('≈');
    // The attention item and the drawer describe the same readings.
    expect(hint.message).toMatchObject({
      name: item.name,
      minutes: item.low_use!.covered_minutes,
      samples: item.low_use!.samples,
      origin: item.low_use!.origin,
    });
    expect(drawer().textContent).toContain(lowUseDuration(60));
    expect(drawer().textContent).toContain(
      language === 'en' ? 'estimate, not a bill' : '估算，不是账单',
    );
    item.hourly_cost = null;
    expect(lowUseText(item)).not.toContain('≈');
    item.low_use!.origin = 'provider';
    expect(lowUseText(item)).toContain(t('lowUse.provider'));
  });
  it.each([
    [60, '1 h', '1\u00a0小时'],
    [45, '45 min', '45\u00a0分钟'],
    [150, '2 h 30 min', '2\u00a0小时 30\u00a0分钟'],
  ] as const)(
    'formats %i minutes consistently across all low-use displays',
    async (minutes, en, zh) => {
      const duration = language === 'en' ? en : zh;
      expect(lowUseDuration(minutes)).toBe(duration);
      workstation().low_use!.covered_minutes = minutes;
      await act(async () => root.render(<CloudPage ctx={ctx} />));
      expect(lowUseFlags()).toEqual([lowUseFlag(duration)]);
      expect(lowUseText(workstation())).toContain(duration);
      expect(drawer().textContent).toContain(lowUseText(workstation()));
      // The attention title stays short at any duration; the drawer carries the duration.
      const hint = ctx.data.attention!.find((a) => a.kind === 'instance_low_use')!;
      expect(formatMessage({ ...hint.message, minutes })).toBe(
        t('msg.attention_instance_low_use', { name: workstation().name }),
      );
      if (language === 'zh-CN') {
        expect(lowUseText(workstation())).toContain(`${duration}内`);
        expect(drawer().textContent).toContain(`${duration}内`);
      }
    },
  );
  it('filters Cloud through the URL and updates when a new server result clears the hint', async () => {
    await act(async () => root.render(<CloudPage ctx={ctx} />));
    expect(lowUseFlags()).toEqual([lowUseFlag(lowUseDuration(60))]);
    const chips = () =>
      host.querySelectorAll<HTMLButtonElement>(`[aria-label="${t('lowUse.title')}"] button`);
    // Idle machines lead the list anyway, so the views show once a link has opened one.
    expect(chips()).toHaveLength(0);
    await act(async () => setRouteParams({ use: 'low' }));
    expect(chips()).toHaveLength(3);
    expect(host.querySelectorAll('.item')).toHaveLength(1);
    expect(host.querySelector('.list')!.textContent).toContain('dev-box');
    workstation().low_use!.state = 'unknown';
    workstation().low_use!.reason = 'stale';
    await act(async () => root.render(<CloudPage ctx={{ ...ctx }} />));
    expect(host.querySelectorAll('.item')).toHaveLength(0);
    // The rented ones whose GPU use nobody reports: the same ones Overview counts.
    await act(async () => setRouteParams({ use: 'unknown' }));
    const unwatched = ctx.data.instances.filter((item) =>
      ['sd-inference', 'batch-inference', 'gpu-eval'].includes(item.name),
    );
    expect(host.querySelectorAll('.item')).toHaveLength(unwatched.length);
    for (const { name } of unwatched)
      expect(host.querySelector('.list')!.textContent).toContain(name);
    expect(lowUseFlags()).toEqual([]);
    expect(drawer().textContent).toContain(t('lowUse.stale'));
  });
  it('keeps the filters in the selected group and search scope', async () => {
    ctx.query = 'sd-inference';
    await act(async () => root.render(<CloudPage ctx={ctx} />));
    expect(host.querySelectorAll('.item')).toHaveLength(1);
    await act(async () => setRouteParams({ use: 'low' }));
    expect(host.querySelectorAll('.item')).toHaveLength(0);
    ctx.query = '';
    ctx.group = ctx.data.sources.find((s) => s.driver === 'runpod')!.cluster_id;
    await act(async () => root.render(<CloudPage ctx={{ ...ctx }} />));
    expect(host.querySelectorAll('.item')).toHaveLength(0);
  });
  it('points from Plan to the filtered paid low-use list, without a second idle panel', async () => {
    window.history.replaceState(null, '', '#/plan');
    await act(async () => root.render(<PlanPage ctx={ctx} />));
    const { name, hourly_cost: cost, currency } = workstation();
    expect(host.querySelector('a[href="#/cloud?use=low"]')!.textContent).toBe(
      t('lowUse.pointer', { count: 1, name, price: money(cost!, currency!) }),
    );
    workstation().low_use!.state = 'busy';
    await act(async () => root.render(<PlanPage ctx={{ ...ctx }} />));
    expect(host.querySelector('a[href="#/cloud?use=low"]')).toBeNull();
  });
  it('explains provider coverage and links only to HTTPS consoles', () => {
    const item = ctx.data.instances.find((i) => i.name === 'sd-inference')!;
    const missing = t('lowUse.providerMissing', { platform: 'RunPod' });
    expect(drawer(item).textContent).toContain(missing);
    expect(drawer(item).querySelector('a[target="_blank"]')!.getAttribute('href')).toBe(
      'https://console.runpod.io',
    );
    item.gpu_count = 0;
    expect(drawer(item).textContent).not.toContain(t('lowUse.title'));
    expect(drawer(item).querySelector('a[target="_blank"]')!.getAttribute('href')).toBe(
      'https://console.runpod.io',
    );
    item.console_url = 'javascript:alert(1)';
    expect(drawer(item).querySelector('a[target="_blank"]')).toBeNull();
    item.gpu_count = 2;
    item.low_use = { ...workstation().low_use!, state: 'unknown', reason: 'coverage', samples: 1 };
    expect(drawer(item).textContent).toContain(t('lowUse.coverage', { minutes: 60 }));
    ctx.data.sources.find((source) => source.id === item.source_id)!.driver = 'example-plugin';
    expect(drawer(item).textContent).not.toContain(missing);
  });
  it.each([false, true])('offers to turn automatic reading on only when off (%s)', (monitoring) => {
    const item = workstation();
    item.monitoring = monitoring;
    item.low_use = { ...item.low_use!, state: 'unknown', reason: 'coverage' };
    expect(drawer(item).textContent).toContain(t('lowUse.coverage', { minutes: 60 }));
    expect(drawer(item).textContent!.includes(t('machine.turnOn'))).toBe(!monitoring);
  });
  it.each(['runpod', 'lambda', 'aws-ec2', 'gpuhub'])(
    'offers reading guidance for %s only when the reason supports it',
    (driver) => {
      const item = ctx.data.instances.find((i) => i.name === 'sd-inference')!;
      ctx.data.sources.find((source) => source.id === item.source_id)!.driver = driver;
      for (const reason of ['no_reading', 'coverage', 'stale', 'not_running'] as const) {
        item.low_use = { ...item.low_use!, state: 'unknown', reason };
        expect(
          drawer(item).textContent!.includes(t('lowUse.providerMissing', { platform: 'RunPod' })),
        ).toBe(reason !== 'not_running');
      }
    },
  );
  const inputs = () => [...host.querySelectorAll<HTMLInputElement>('.setting-number input')];
  const type = (input: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const leave = (input: HTMLInputElement) =>
    act(async () => void input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  it('saves a changed number when its field is left or on Enter, and keeps example mode read-only', async () => {
    vi.mocked(api).mockResolvedValue({});
    await act(async () => root.render(<SettingsPage ctx={ctx} />));
    expect(inputs().map((i) => [i.min, i.max, i.value])).toEqual([
      ['1', '50', '10'],
      ['30', '360', '60'],
    ]);
    await leave(inputs()[0]);
    expect(api).not.toHaveBeenCalled();
    await type(inputs()[0], '15');
    await leave(inputs()[0]);
    expect(api).toHaveBeenCalledWith(
      '/settings',
      { low_use_threshold: 15, low_use_window_minutes: 60 },
      'PUT',
    );
    expect(ctx.reload).toHaveBeenCalledOnce();
    await type(inputs()[1], '90');
    await act(
      async () =>
        void inputs()[1].dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        ),
    );
    expect(api).toHaveBeenLastCalledWith(
      '/settings',
      { low_use_threshold: 15, low_use_window_minutes: 90 },
      'PUT',
    );
    // A number out of range is not sent.
    vi.mocked(api).mockClear();
    await type(inputs()[0], '80');
    await leave(inputs()[0]);
    expect(api).not.toHaveBeenCalled();
    ctx.demo = true;
    await act(async () => root.render(<SettingsPage ctx={{ ...ctx }} />));
    expect(inputs().every((i) => i.disabled)).toBe(true);
  });
  it('shows a failed settings save without claiming success', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('Save failed'));
    await act(async () => root.render(<SettingsPage ctx={ctx} />));
    await type(inputs()[0], '15');
    await leave(inputs()[0]);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Save failed');
    expect(ctx.notify).not.toHaveBeenCalled();
  });
});

it('keeps the low-use and SSH warnings on the card a phone shows', async () => {
  ctx.data.instances.find((i) => i.name === 'sd-inference')!.ssh_status = 'error';
  await act(async () => root.render(<CloudPage ctx={ctx} />));
  // The phone lays out these same cells, so what is in them is what it shows.
  const row = (name: string) =>
    [...host.querySelectorAll('.item')].find(
      (entry) => entry.querySelector('strong')!.textContent === name,
    )!;
  const low = workstation().low_use!;
  expect(row('dev-box').querySelector('.item-what')!.textContent).toContain(
    t('cloud.idleFor', { duration: lowUseDuration(low.covered_minutes) }),
  );
  expect(row('sd-inference').querySelector('.item-name')!.textContent).toContain(
    stateName('refused'),
  );
  expect(row('lab-server').textContent).not.toContain(stateName('refused'));
  expect(row('lab-server').querySelector('.amber-text')).toBeNull();
});
