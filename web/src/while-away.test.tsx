// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { closeAway, countEvents, useHeartbeat } from './away';
import { setLocale, t } from './i18n';
import { WhileAway } from './pages/WhileAway';
import type { Ctx } from './pages/shared';
import type { DeckEvent } from './types';

vi.mock('./api', () => ({ api: vi.fn() }));
const request = vi.mocked(api);
const HOUR = 3_600_000;
const now = new Date('2026-05-04T09:00:00Z');
let container: HTMLDivElement;
let root: Root;

const event = (type: string, data: object, group?: object) =>
  ({ id: 1, type, at: now.toISOString(), source_id: 's', data, group }) as unknown as DeckEvent;

beforeEach(() => {
  vi.useFakeTimers({ now });
  setLocale('en');
  localStorage.clear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  request.mockResolvedValue([
    event('job.finished', {}, { count: 5, outcomes: { completed: 3, timeout: 1, cancelled: 1 } }),
    event('job.started', {}),
  ]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  closeAway();
  container.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function Page({ demo = false }) {
  useHeartbeat();
  return <WhileAway ctx={{ demo, data: { as_of: now.toISOString(), token: 't' } } as Ctx} />;
}
const show = (demo = false) => act(async () => root.render(<Page demo={demo} />));
const links = () => [...container.querySelectorAll('a')];

it('counts jobs by how they ended; cancelled and unknown are neither', () => {
  expect(
    countEvents([
      event('job.finished', { outcome: 'out_of_memory' }),
      event('job.finished', { outcome: 'unknown' }),
      event('job.failed', {}, { count: 2 }),
      event('source.failed', {}),
    ]),
  ).toEqual({ failed: 3, completed: 0, started: 0 });
});

it('counts a failure once when the ending repeats it', () => {
  expect(
    countEvents([
      event('job.failed', {}),
      event('job.finished', { outcome: 'failed', failure_announced: true }),
      event('job.finished', {}, { count: 4, announced: 1, outcomes: { failed: 3, completed: 1 } }),
    ]),
  ).toEqual({ failed: 3, completed: 1, started: 0 });
});

it('says after an absence how the jobs went, with a link to each kind', async () => {
  const last = new Date(now.getTime() - 9 * HOUR).toISOString();
  localStorage.setItem('computedeck.lastHere', last);
  await show();
  expect(request.mock.calls[0][0]).toContain(`since=${encodeURIComponent(last)}`);
  expect(container.textContent).toContain(t('away.since', { time: '9 h ago' }));
  expect(links().map((link) => link.textContent)).toEqual(['1 failed', '3 completed', '1 started']);
  expect(links().map((link) => link.getAttribute('href')!.split('&from=')[0])).toEqual(
    ['failed', 'completed', 'started'].map((kind) => `#/activity?type=jobs&outcome=${kind}`),
  );
  await act(async () => container.querySelector('button')!.click());
  expect(container.textContent).toBe('');
});

it('is silent on a first visit, within one visit and when nothing happened', async () => {
  await show();
  expect(request).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(3 * HOUR));
  expect(request).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  root = createRoot(container);
  vi.setSystemTime(Date.now() + 2 * HOUR);
  request.mockResolvedValue([]);
  await show();
  expect(request).toHaveBeenCalledOnce();
  expect(container.textContent).toBe('');
});

it('notices a page left open in the background', async () => {
  await show();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await act(async () => vi.advanceTimersByTimeAsync(5 * HOUR));
  expect(request).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  expect(links()).toHaveLength(3);
  hidden.mockRestore();
});

it('marks counts as lower bounds when the service returned all it may', async () => {
  request.mockResolvedValue(Array(200).fill(event('job.started', {})));
  await show(true);
  expect(links().map((link) => link.textContent)).toEqual(['≥ 200 started']);
});

it('survives a reload until it is closed', async () => {
  localStorage.setItem('computedeck.lastHere', new Date(now.getTime() - 9 * HOUR).toISOString());
  await show();
  const line = container.querySelector('.while-away')!.textContent;
  vi.resetModules();
  const words = await import('./i18n');
  await words.loadLocale('en');
  const page = await import('./pages/WhileAway');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(<page.WhileAway ctx={{ demo: false, data: { token: 't' } } as Ctx} />),
  );
  expect(container.querySelector('.while-away')!.textContent).toBe(line);
  await act(async () => container.querySelector('button')!.click());
  expect(sessionStorage.length).toBe(0);
});
