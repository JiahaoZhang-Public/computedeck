// @vitest-environment jsdom
import { createHmac } from 'node:crypto';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, requireToken } from './api';
import { eventText } from './events';
import { setLocale, t } from './i18n';
import { SettingsPage } from './pages/Settings';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import { setToken } from './token';
import type { DeckEvent, Health } from './types';

const SESSION = 'a-session-token-of-this-service';

/** The service, as far as the token goes: what it asks of requests, and what it is asked. */
function service(required = false) {
  const state = { required };
  const sent: { method: string; path: string; token: string | null; body?: string }[] = [];
  /** Holds an answer back, after the service has decided it. */
  const held: Record<string, Promise<void>> = {};
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url, 'http://127.0.0.1');
    const challenge = searchParams.get('session_challenge');
    if (challenge) {
      const proof = createHmac('sha256', SESSION).update(`computedeck-browser:${challenge}`);
      return reply(state.required ? { session_proof: proof.digest('hex') } : {});
    }
    const path = pathname.slice(4);
    const token = (init.headers as Record<string, string>)['X-ComputeDeck-Token'] ?? null;
    sent.push({ method: init.method!, path, token, body: init.body as string | undefined });
    let answer: Response;
    if (state.required && token !== SESSION) {
      answer = reply({ detail: { code: 'token_required' } }, 401);
    } else if (path === '/access-token') {
      state.required = JSON.parse(init.body as string).required;
      answer = reply(state.required ? { required: true, token: SESSION } : { required: false });
    } else {
      answer = reply({ access_token: state.required });
    }
    await held[path];
    return answer;
  });
  /** Keeps the answers for a path until called. */
  const hold = (path: string) => {
    let release = () => {};
    held[path] = new Promise((done) => (release = done));
    return () => {
      delete held[path];
      release();
    };
  };
  return { state, sent, hold };
}

const context = (health: Partial<Health> | null, more: Partial<Ctx> = {}) =>
  ({
    data: serverDemo(),
    demo: false,
    remote: false,
    busy: false,
    health,
    locale: 'en',
    webPlugins: [],
    serverName: 'lab-server',
    ...more,
  }) as unknown as Ctx;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setLocale('en');
  setToken('');
  window.localStorage.clear();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function read(element: Element) {
  const box = element.querySelector<HTMLInputElement>('#settings-token')!;
  const row = box.closest('.setting-row')!;
  return {
    name: box.getAttribute('aria-label'),
    on: box.checked,
    usable: !box.disabled,
    line: row.querySelector('small')!.textContent,
    command: row.querySelector('.command code')?.textContent ?? null,
  };
}

/** A sentence as the page shows it, without the marks around commands. */
const shown = (key: Parameters<typeof t>[0], where = t('where.local')) =>
  t(key, { where }).replaceAll('`', '');

describe.each(['en', 'zh-CN'] as const)('the Require a token row in %s', (locale) => {
  const page = (health: Partial<Health> | null, more?: Partial<Ctx>) => {
    setLocale(locale);
    const element = document.createElement('div');
    element.innerHTML = renderToStaticMarkup(<SettingsPage ctx={context(health, more)} />);
    return read(element);
  };

  it('says who sees everything while it is off', () => {
    expect(page({ access_token: false })).toEqual({
      name: t('settings.token'),
      on: false,
      usable: true,
      line: shown('settings.who.open'),
      command: null,
    });
  });

  it('says how to get in once it is on, with the command to copy', () => {
    expect(page({ access_token: true })).toMatchObject({
      on: true,
      usable: true,
      line: shown('settings.token.on'),
      command: 'computedeck open',
    });
    // Over a tunnel the browser is elsewhere.
    expect(page({ access_token: true }, { remote: true })).toMatchObject({
      line: shown('settings.token.onRemote', 'lab-server'),
      command: 'computedeck token',
    });
  });

  it.each([true, false])('cannot change what COMPUTEDECK_AUTH decides (%s)', (on) => {
    expect(page({ access_token: on, access_token_fixed: true })).toMatchObject({
      on,
      usable: false,
      line: shown('settings.token.fixed'),
      command: null,
    });
  });

  it('cannot be changed with example data, read-only, or before the service answers', () => {
    expect(page({ access_token: true }, { demo: true })).toMatchObject({
      on: true,
      usable: false,
      line: shown('settings.exampleOff'),
      command: null,
    });
    expect(page({ access_token: false }, { readOnly: true })).toMatchObject({
      usable: false,
      line: t('viewer.noChanges'),
    });
    expect(page(null)).toMatchObject({ on: false, usable: false, line: '' });
  });
});

const notify = vi.fn();
function Live({ start }: { start: boolean }) {
  const [health, setHealth] = useState({ access_token: start } as Health);
  const reload = async () => setHealth(await api<Health>('/health'));
  return <SettingsPage ctx={context(health, { reload, notify })} />;
}
const press = async (element: Element) => {
  await act(async () => (element as HTMLElement).click());
  // The proof of the session is computed outside React's queue.
  await act(() => new Promise((done) => setTimeout(done, 20)));
};
const flip = () => press(container.querySelector('#settings-token')!);
const answer = (label: string) =>
  press(
    [...document.querySelectorAll('.confirm-dialog button')].find(
      (button) => button.textContent === label,
    )!,
  );

it('turns it on at once and keeps this page signed in', async () => {
  const { sent } = service();
  await act(async () => root.render(<Live start={false} />));
  await flip();
  expect(sent.map(({ method, path, token }) => [method, path, token])).toEqual([
    ['PUT', '/access-token', null],
    ['GET', '/health', SESSION],
  ]);
  expect(read(container)).toMatchObject({ on: true, command: 'computedeck open' });
  expect(window.localStorage.getItem('computedeck.session')).toBe(SESSION);
  expect(notify).not.toHaveBeenCalled();
});

it('asks before turning it off, and says what that exposes', async () => {
  const { sent, state } = service(true);
  setToken(SESSION);
  await act(async () => root.render(<Live start />));
  await flip();
  const dialog = document.querySelector('.confirm-dialog')!;
  expect(dialog.querySelector('h2')!.textContent).toBe(t('settings.token.ask'));
  expect(dialog.querySelector('p')!.textContent).toBe(shown('settings.token.exposes'));
  await answer(t('layer.keep'));
  expect(sent).toEqual([]);
  expect(read(container).on).toBe(true);

  await flip();
  await answer(t('settings.token.off'));
  expect(sent[0]).toMatchObject({
    path: '/access-token',
    token: SESSION,
    body: '{"required":false}',
  });
  expect(state.required).toBe(false);
  expect(read(container)).toMatchObject({ on: false, command: null });
});

const tick = () => new Promise((done) => setTimeout(done, 20));

it('sends again a request refused before the new session arrived', async () => {
  const { sent, hold } = service();
  const arrive = hold('/access-token');
  const turning = requireToken(true);
  await tick();
  const poll = api('/dashboard');
  await tick();
  arrive();
  await expect(poll).resolves.toEqual({ access_token: true });
  await turning;
  expect(sent.filter((item) => item.path === '/dashboard').map((item) => item.token)).toEqual([
    null,
    SESSION,
  ]);
});

it('sends again a request whose refusal arrives after the new session', async () => {
  const { sent, state, hold } = service();
  const arrive = hold('/dashboard');
  state.required = true;
  const poll = api('/dashboard');
  await tick();
  state.required = false;
  await requireToken(true);
  arrive();
  await expect(poll).resolves.toEqual({ access_token: true });
  expect(sent.at(-1)).toMatchObject({ path: '/dashboard', token: SESSION });
});

it('tries a refused request only once when no newer session is there', async () => {
  const { sent } = service(true);
  await expect(api('/dashboard')).rejects.toMatchObject({ status: 401 });
  expect(sent).toHaveLength(1);
});

it('takes up the session another tab stored, instead of dropping it', async () => {
  const { sent } = service(true);
  setToken('the-session-before');
  window.localStorage.setItem('computedeck.session', SESSION);
  await expect(api('/dashboard')).resolves.toEqual({ access_token: true });
  expect(sent.at(-1)!.token).toBe(SESSION);
  expect(window.localStorage.getItem('computedeck.session')).toBe(SESSION);
});

it('words the change for History', () => {
  const change = (action: string) =>
    eventText({ type: 'change.token', data: { action } } as unknown as DeckEvent);
  expect(change('on')).toBe(t('event.change.token.on'));
  expect(change('off')).toBe(t('event.change.token.off'));
});
