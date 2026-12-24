// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupsOf } from './groups';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';

vi.mock('./api', () => ({ api: vi.fn(() => new Promise(() => {})) }));
const HOUR = 3_600_000;
const now = new Date('2026-05-04T09:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
const demo = serverDemo();
let container: HTMLDivElement;
let root: Root;

/** The Overview with one run that failed at each of these hours ago, every login read. */
function ctx(...failed: number[]) {
  const data = structuredClone(demo);
  const [failure] = data.recent_failures!;
  data.recent_failures = failed.map((hours) => ({
    ...failure,
    id: `failed-${hours}`,
    name: `run-${hours}`,
    array_id: null,
    ended_at: ago(hours),
  }));
  data.failure_history_sources = data.sources.map((source) => source.id);
  return {
    data,
    groups: groupsOf(data),
    demo: false,
    attention: [],
    webPlugins: [],
    tools: [],
    drivers: [],
    plugin: {},
  } as unknown as Ctx;
}

/** A fresh copy of the app's modules: what a reload gives a tab. */
async function load() {
  vi.resetModules();
  const [words, away, page] = await Promise.all([
    import('./i18n'),
    import('./away'),
    import('./pages/Overview'),
  ]);
  await words.loadLocale('en');
  words.setLocale('en');
  return function Page({ failed }: { failed: number[] }) {
    away.useHeartbeat();
    return <page.OverviewPage ctx={ctx(...failed)} />;
  };
}

let Page: Awaited<ReturnType<typeof load>>;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Page = await load();
  vi.useFakeTimers({ now });
  localStorage.clear();
  sessionStorage.clear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = (...failed: number[]) => act(async () => root.render(<Page failed={failed} />));
const heading = () =>
  container.querySelector('.home-jobs ul[aria-label]')!.previousElementSibling!.textContent;

it('says that jobs failed since the last visit', async () => {
  localStorage.setItem('computedeck.lastHere', ago(9));
  await show(1, 2);
  expect(heading()).toBe('2 jobs failed since your last visit');
});

it('says how many of them are new when some are older', async () => {
  localStorage.setItem('computedeck.lastHere', ago(3));
  await show(1, 5);
  expect(heading()).toBe('2 jobs failed in the last 24 h · 1 since your last visit');
});

it('says nothing of a visit on a first one, within one, or when nothing failed since', async () => {
  await show(1);
  expect(heading()).toBe('1 job failed in the last 24 h');
  await act(async () => vi.advanceTimersByTimeAsync(3 * HOUR));
  expect(heading()).toBe('1 job failed in the last 24 h');
  await act(async () => root.unmount());
  root = createRoot(container);
  vi.setSystemTime(Date.now() + 2 * HOUR);
  await show(12);
  expect(heading()).toBe('1 job failed in the last 24 h');
});

it('notices a page left open in the background', async () => {
  // The job fails two hours after the page was opened and left.
  await show(-2);
  expect(heading()).toBe('1 job failed in the last 24 h');
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await act(async () => vi.advanceTimersByTimeAsync(5 * HOUR));
  hidden.mockReturnValue(false);
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  expect(heading()).toBe('1 job failed since your last visit');
  hidden.mockRestore();
});

it('keeps the words over a reload', async () => {
  localStorage.setItem('computedeck.lastHere', ago(9));
  await show(1);
  await act(async () => root.unmount());
  Page = await load();
  root = createRoot(container);
  await show(1);
  expect(heading()).toBe('1 job failed since your last visit');
});
