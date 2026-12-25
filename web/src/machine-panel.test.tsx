// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { CloudPage } from './pages/Cloud';
import { InstanceDetail } from './pages/Details';
import type { Ctx } from './pages/shared';
import { serverDashboard, serverDemo } from './test-server';
import type { Instance } from './types';

vi.mock('./api', () => ({ api: vi.fn() }));

/** The example data with one machine of the given name, read outside example mode. */
function fixture(name: string, change: Partial<Instance> = {}) {
  const data = serverDemo();
  const item = { ...data.instances.find((entry) => entry.name === name)!, ...change };
  data.instances = [item];
  const ctx = {
    data,
    groups: groupsOf(data),
    group: 'all',
    query: '',
    demo: false,
    remote: false,
    busy: false,
    readOnly: false,
    nodes: [],
    serverName: 'deck-server',
    searchRef: { current: null },
    copy: vi.fn(),
    diagnose: vi.fn(),
    refresh: vi.fn(),
    openInstance: vi.fn(),
  } as unknown as Ctx;
  return { data, item, ctx };
}
function panel({ item, ctx }: { item: Instance; ctx: Ctx }, onDelete = vi.fn()) {
  return (
    <InstanceDetail item={item} ctx={ctx} onProbe={vi.fn()} onEdit={vi.fn()} onDelete={onDelete} />
  );
}
function parse(html: string) {
  const element = document.createElement('div');
  element.innerHTML = html;
  return element;
}
const view = (props: { item: Instance; ctx: Ctx }) => parse(renderToStaticMarkup(panel(props)));
const command = (element: Element) => element.querySelector('.command code')?.textContent;

afterEach(() => {
  setLocale('en');
  vi.mocked(api).mockReset();
  document.body.innerHTML = '';
});

describe('the command a machine panel gives', () => {
  it('spells out user, host and port until the alias is in the SSH config', () => {
    expect(command(view(fixture('dev-box')))).toBe('ssh -p 22 alice@192.0.2.20');
    // The reader's own alias is in their config already, behind its jump host.
    const own = fixture('lab-server');
    expect(command(view(own))).toContain(own.item.ssh_alias);
    expect(command(view(own))).not.toContain('-p ');
  });

  it('adds the key this computer holds, and leaves a shell nothing to misread', () => {
    const keyed = fixture('dev-box', { identity_file: '~/.ssh/lab key' });
    expect(command(view(keyed))).toBe("ssh -i ~/'.ssh/lab key' -p 22 alice@192.0.2.20");
    // A key on the server is not on the computer the command is pasted on.
    keyed.ctx.remote = true;
    expect(command(view(keyed))).toBe('ssh -p 22 alice@192.0.2.20');
    const odd = fixture('dev-box', { username: 'a b;id' });
    expect(command(view(odd))).toBe("ssh -p 22 -l 'a b;id' -- 192.0.2.20");
  });

  it('gives no command without somewhere to go, and says why', () => {
    for (const [name, change, reason] of [
      ['dev-box', { host: null }, 'instance.noCommand.own'],
      ['batch-inference', {}, 'instance.noCommand.provider'],
      ['dev-box', { state: 'stopped' }, 'instance.noCommand.stopped'],
    ] as const) {
      const element = view(fixture(name, change));
      expect(command(element)).toBeUndefined();
      expect(element.textContent).toContain(t(reason));
    }
  });

  it("uses ComputeDeck's alias once its config is installed and lists it", async () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const props = fixture('dev-box');
    const config = `Host ${props.item.ssh_alias}\n  HostName 192.0.2.20\n`;
    for (const [installed, expected] of [
      [true, `ssh ${props.item.ssh_alias}`],
      [false, 'ssh -p 22 alice@192.0.2.20'],
    ] as const) {
      vi.mocked(api).mockResolvedValue({ installed, config, path: '' });
      const host = document.body.appendChild(document.createElement('div'));
      const root = createRoot(host);
      await act(async () => root.render(panel(props)));
      expect(command(host)).toBe(expected);
      await act(async () => root.unmount());
      host.remove();
    }
    expect(api).toHaveBeenCalledWith('/ssh/config');
  });
});

describe.each(['en', 'zh-CN'] as const)('the machine panel in %s', (locale) => {
  it('leads with the failed check: what, why, and where to fix it', () => {
    setLocale(locale);
    const props = fixture('sd-inference');
    const element = view(props);
    const head = element.querySelector('.pane-head')!;
    expect(head.querySelector('.figure')!.textContent).toBe(
      t('source.cause.key', { name: 'sd-inference' }),
    );
    expect(head.textContent).toContain(t('machine.sendKey'));
    const fix = head.querySelector('a.button')!;
    expect(fix.getAttribute('href')).toBe(props.item.console_url);
    // Before the money, which is one more line and not a second headline.
    const money = head.querySelector('.machine-answer')!;
    expect(money.classList.contains('figure')).toBe(false);
    expect(fix.compareDocumentPosition(money) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The one link to the console is the fix.
    expect(element.querySelectorAll(`a[href="${props.item.console_url}"]`)).toHaveLength(1);
    expect(element.querySelector('.machine-stop')!.textContent).toContain(t('machine.stopThere'));
  });

  it('leads a hand-added machine whose check failed to the cause and the next step', () => {
    setLocale(locale);
    const change = { ssh_status: 'error' as const, ssh_error: { code: 'ssh_timeout' } };
    const element = view(fixture('dev-box', { ...change, state: 'unknown' }));
    const head = element.querySelector('.pane-head')!;
    expect(head.querySelector('.figure')!.textContent).toBe(
      t('source.cause.timeout', { name: 'dev-box' }),
    );
    expect(head.textContent).toContain(t('help.sshNetwork'));
    expect(command(head)).toMatch(/^ssh /);
    // The command is there once, and the form is where a wrong address is put right.
    expect(element.querySelectorAll('.command')).toHaveLength(1);
    expect(element.querySelector('.drawer-actions .primary')!.textContent).toBe(
      t('instance.probe'),
    );
    expect(element.querySelector('.drawer-actions')!.textContent).toContain(t('common.edit'));
  });

  it('says how a machine that costs money is stopped', () => {
    setLocale(locale);
    const stop = (element: Element) => element.querySelector('.machine-stop')?.textContent;
    const rented = view(fixture('batch-inference'));
    expect(rented.querySelector('.machine-stop a')!.textContent).toBe(t('lowUse.console'));
    // A price typed for one's own machine can be taken back where it was typed.
    expect(stop(view(fixture('dev-box')))).toContain(t('machine.stopByHand'));
    expect(stop(view(fixture('dev-box')))).toContain(t('machine.notRented'));
    expect(stop(view(fixture('dev-box', { hourly_cost: null })))).toBeUndefined();
    expect(stop(view(fixture('gpu-eval')))).toContain(
      t('machine.stopAt', { platform: 'Example EC2' }),
    );
    // Nothing is charged for the reader's own machine, and a stopped one costs nothing.
    expect(stop(view(fixture('lab-server')))).toBeUndefined();
    expect(stop(view(fixture('dev-box', { state: 'stopped' })))).toBeUndefined();
  });

  it('says why the check is off', () => {
    setLocale(locale);
    const reason = (change: Partial<Ctx>, item: Partial<Instance> = {}) => {
      const props = fixture('dev-box', item);
      Object.assign(props.ctx, change);
      const element = view(props);
      expect(
        element.querySelector('.drawer-actions > button.button')!.hasAttribute('disabled'),
      ).toBe(true);
      return element.querySelector('.drawer-actions .meta')!.textContent;
    };
    expect(reason({ demo: true })).toBe(t('instance.offInDemo'));
    expect(reason({ readOnly: true })).toBe(t('instance.probeReadOnly'));
    expect(reason({}, { host: null })).toBe(t('instance.probeNoHost'));
  });

  it('offers to add a price where the connection has a field for it', async () => {
    setLocale(locale);
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    vi.mocked(api).mockRejectedValue(new Error('no config'));
    const props = fixture('gpu-eval');
    const drivers = [{ name: 'aws-ec2', fields: [{ key: 'prices' }] }];
    const configure = vi.fn();
    Object.assign(props.ctx, { drivers, configure });
    const add = (element: Element) =>
      [...element.querySelectorAll<HTMLButtonElement>('.pane-head button')].find(
        (button) => button.textContent === t('usage.addPrice'),
      );
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(panel(props)));
    expect(host.querySelector('.machine-answer')!.textContent).toBe(t('usage.noPrice'));
    await act(async () => add(host)!.click());
    expect(configure).toHaveBeenCalledWith(
      props.data.sources.find((source) => source.id === props.item.source_id),
      { field: 'prices', note: t('usage.priceFor', { name: 'gpu-eval', type: 'g5.xlarge' }) },
    );
    await act(async () => root.unmount());
    // Off in the example data like the check, and not there for whoever can only read.
    const example = view({ ...props, ctx: { ...props.ctx, demo: true } });
    expect(add(example)!.disabled).toBe(true);
    expect(add(example)!.nextElementSibling!.textContent!.trim()).toBe(t('instance.offInDemo'));
    expect(add(view({ ...props, ctx: { ...props.ctx, readOnly: true } }))).toBeUndefined();
    // A price the user gave is said to be theirs, and asks for no other.
    const priced = { ...props.item, hourly_cost: 1.5, price_origin: 'user' as const };
    const mine = view({ ...props, item: priced });
    expect(add(mine)).toBeUndefined();
    expect(mine.querySelector('.pane-head')!.textContent).toContain(t('usage.yourPrice'));
    // RunPod reports its prices; its connection has nowhere to type one.
    const pod = fixture('batch-inference', { hourly_cost: null });
    Object.assign(pod.ctx, { drivers });
    expect(add(view(pod))).toBeUndefined();
  });

  it.each([
    ['held', {}, 'instance.removePaid'],
    // Never reached, so nothing says that it runs.
    ['unknown', { state: 'unknown', ssh_status: 'error' }, 'instance.removeMayRun'],
  ] as const)('says what removing a %s machine leaves charged', async (_, change, words) => {
    setLocale(locale);
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    vi.mocked(api).mockRejectedValue(new Error('no config'));
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const removed = vi.fn();
    await act(async () => root.render(panel(fixture('dev-box', change), removed)));
    const press = async (selector: string, label: string) => {
      const button = [...document.querySelectorAll<HTMLElement>(selector)].find(
        (element) => element.textContent === label,
      )!;
      await act(async () => button.click());
    };
    await act(async () => host.querySelector<HTMLElement>('[aria-haspopup]')!.click());
    await press('[role="menuitem"]', t('instance.remove'));
    const dialog = document.querySelector('.confirm-dialog')!;
    expect(dialog.querySelector('h2')!.textContent).toBe(
      t('instance.deleteConfirm', { name: 'dev-box' }),
    );
    expect(dialog.querySelector('p')!.textContent).toBe(
      t(words, { price: t('machine.anHour', { price: '€0.40' }) }),
    );
    expect(dialog.querySelector('.danger')!.textContent).toBe(t('instance.remove'));
    expect(removed).not.toHaveBeenCalled();
    await press('.confirm-dialog button', t('instance.remove'));
    expect(removed).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
  });
});

describe.each(['en', 'zh-CN'] as const)('the list of machines in %s', (locale) => {
  it('lists a machine added but not read yet, counts it, and names those without a price', () => {
    setLocale(locale);
    const data = serverDemo();
    const ssh = data.sources.find((source) => source.driver === 'ssh')!;
    data.sources.push({ ...ssh, id: 'new', name: 'render-01', ssh_alias: 'render-01' });
    const ctx = fixture('dev-box').ctx;
    ctx.data = serverDashboard(data);
    ctx.groups = groupsOf(ctx.data);
    const page = parse(renderToStaticMarkup(<CloudPage ctx={ctx} />));
    const rows = [...page.querySelectorAll('.item')];
    const unread = rows.find((row) => row.querySelector('strong')!.textContent === 'render-01')!;
    expect(unread.textContent).toContain(t('health.notCollected'));
    // Its name is not repeated under itself.
    expect(unread.querySelector('small')?.textContent ?? '').toBe('');
    // The sentence counts the rows.
    expect(page.querySelector('.cloud-lead')!.textContent).toContain(
      t('cloud.machines', { count: rows.length }),
    );
    const unpriced = rows.find((row) => row.querySelector('strong')!.textContent === 'gpu-eval')!;
    expect(unpriced.querySelector('.item-end')!.textContent).toBe(t('usage.noPrice'));
  });
});
