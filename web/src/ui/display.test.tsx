// @vitest-environment jsdom
import { act, Profiler, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCopy } from '../copy';
import { setLocale, t } from '../i18n';
import { Status as LegacyStatus } from '../ui';
import { StatusLabel, StatusShape } from './Status';
import { shapes } from './shapes';
import type { StatusKind } from './shapes';
import { Time } from './Time';
import { saveClock, clockTime, dateTime } from '../format';
import { useClock } from './clock';

const container = document.createElement('div');
const root = createRoot(container);
const at = '2026-01-15T13:58:00+00:00';
beforeEach(() => {
  document.body.append(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await act(async () => root.render(null));
  container.remove();
  setLocale('en');
  saveClock('24');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(['en', 'zh-CN'] as const)('display primitives %s', (language) => {
  beforeEach(() => setLocale(language));
  it('renders six SVG shapes, clamps their size and prefixes severity without changing legacy DOM', async () => {
    await act(async () =>
      root.render(
        <>
          {(Object.keys(shapes) as StatusKind[]).map((kind) => (
            <StatusLabel kind={kind} key={kind} />
          ))}
          <StatusShape kind="unknown" size={8} />
          <LegacyStatus state="FAILED" />
        </>,
      ),
    );
    expect(container.querySelectorAll('.display-status svg')).toHaveLength(6);
    expect(container.querySelector('.severity-error .sr-only')?.textContent).toContain(
      t('display.errorPrefix'),
    );
    expect(container.querySelector('.severity-warn .sr-only')?.textContent).toContain(
      t('display.warnPrefix'),
    );
    expect(container.querySelector<SVGElement>(':scope > svg')!.style.width).toBe('12px');
    expect(container.querySelector('.status')?.innerHTML).toBe(`<i></i>${t('status.FAILED')}`);
  });
  it('names standalone shapes and leaves unlabelled shapes decorative', async () => {
    await act(async () =>
      root.render(
        <>
          {(Object.keys(shapes) as StatusKind[]).map((kind) => (
            <StatusShape key={kind} kind={kind} label={t(`display.status.${kind}`)} />
          ))}
          <StatusShape kind="warn" />
        </>,
      ),
    );
    const named = container.querySelectorAll('[role=img]');
    expect(named).toHaveLength(6);
    for (const [index, kind] of (Object.keys(shapes) as StatusKind[]).entries()) {
      const prefix = kind === 'error' || kind === 'warn' ? `${t(`display.${kind}Prefix`)} ` : '';
      expect(named[index].getAttribute('aria-label')).toBe(prefix + t(`display.status.${kind}`));
      expect(named[index].hasAttribute('aria-hidden')).toBe(false);
    }
    const decorative = container.querySelector('svg:last-child')!;
    expect(decorative.getAttribute('aria-hidden')).toBe('true');
    expect(decorative.hasAttribute('aria-label')).toBe(false);
    expect(decorative.hasAttribute('role')).toBe(false);
  });
  it('gives the full date and the age of a time on request, inside a sentence too', async () => {
    await act(async () =>
      root.render(
        <p>
          <Time value={at} />
        </p>,
      ),
    );
    const button = container.querySelector('button')!;
    const disclosure = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.hidden).toBe(true);
    // Native button Enter/Space activation dispatches click; Playwright checks the keys.
    button.focus();
    await act(async () => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(disclosure.hidden).toBe(false);
    expect(disclosure.textContent).toContain('2026');
    await act(async () =>
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
    await act(async () => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // Parsed again as markup, nothing has to leave the paragraph.
    const parsed = document.createElement('div');
    parsed.innerHTML = container.innerHTML;
    expect(parsed.querySelector('p .display-time .time-disclosure')).not.toBeNull();
  });
  it('shows a date for readings outside today in the local timezone', async () => {
    vi.useFakeTimers();
    const now = new Date(2026, 0, 15, 14, 0);
    vi.setSystemTime(now);
    const today = new Date(2026, 0, 15, 13, 46).toISOString();
    const yesterday = new Date(2026, 0, 14, 13, 46).toISOString();
    const lastYear = new Date(2025, 0, 15, 13, 46).toISOString();
    await act(async () =>
      root.render(
        <>
          <Time value={today} />
          <Time value={yesterday} />
          <Time value={lastYear} />
        </>,
      ),
    );
    expect([...container.querySelectorAll('time')].map((node) => node.textContent)).toEqual([
      clockTime(Date.parse(today)),
      dateTime(yesterday),
      dateTime(lastYear),
    ]);
    expect([...container.querySelectorAll('.time-disclosure')].at(-1)?.textContent).toContain(
      '2025',
    );
  });
});

it('publishes only minute boundaries and format changes, with one timer under StrictMode', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-15T14:00:30Z'));
  let renders = 0;
  const commits = vi.fn();
  function Snapshot() {
    return <output>{useClock()}</output>;
  }
  function Row() {
    renders++;
    return (
      <>
        <Profiler id="labels" onRender={commits}>
          <Time value="2026-01-15T13:59:00Z" />
          <Time value="invalid" />
          <Snapshot />
        </Profiler>
      </>
    );
  }
  await act(async () =>
    root.render(
      <StrictMode>
        <Row />
      </StrictMode>,
    ),
  );
  expect(vi.getTimerCount()).toBe(1);
  expect(container.querySelector('output')?.textContent).toBe(
    String(Date.parse('2026-01-15T14:00:00Z')),
  );
  expect(container.textContent).toContain(t('time.minutesAgo', { count: 1 }));
  const before = renders;
  commits.mockClear();
  await act(async () => vi.advanceTimersByTime(29999));
  expect(commits).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(commits).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain(t('time.minutesAgo', { count: 2 }));
  expect(container.querySelector('output')?.textContent).toBe(
    String(Date.parse('2026-01-15T14:01:00Z')),
  );
  await act(async () => vi.advanceTimersByTime(59999));
  expect(commits).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(1));
  expect(commits).toHaveBeenCalledTimes(2);
  const absolute = container.querySelector('button time')!;
  const previousTime = absolute.textContent;
  await act(async () => saveClock('12'));
  expect(commits).toHaveBeenCalledTimes(3);
  expect(absolute.textContent).toBe(clockTime(Date.parse('2026-01-15T13:59:00Z')));
  expect(absolute.textContent).not.toBe(previousTime);
  await act(async () => saveClock('12'));
  expect(commits).toHaveBeenCalledTimes(3);
  // Flush jsdom's zero-delay storage event, not a clock tick.
  await act(async () => vi.advanceTimersByTime(0));
  expect(commits).toHaveBeenCalledTimes(3);
  expect(renders).toBe(before);
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => root.render(null));
  expect(vi.getTimerCount()).toBe(0);
  await act(async () =>
    root.render(
      <StrictMode>
        <Row />
      </StrictMode>,
    ),
  );
  expect(vi.getTimerCount()).toBe(1);
});

it.each([false, true])(
  'marks a copied command as an example in example mode %s',
  async (example) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const notify = vi.fn();
    await createCopy(example, notify)('squeue --me', { kind: 'command' });
    expect(writeText).toHaveBeenCalledWith(example ? 'squeue --me\n# example data' : 'squeue --me');
    expect(notify).toHaveBeenCalledExactlyOnceWith(t('display.copied'));
  },
);
it('shares link/text semantics and announces clipboard failures once', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const notify = vi.fn();
  const copy = createCopy(true, notify);
  await copy('https://example.test', { kind: 'link' });
  await copy('plain text', { kind: 'text' });
  expect(writeText.mock.calls).toEqual([['https://example.test'], ['plain text']]);
  notify.mockClear();
  writeText.mockRejectedValue(new Error('denied'));
  await copy('squeue', { kind: 'command' });
  expect(notify).toHaveBeenCalledExactlyOnceWith(t('toast.clipboard'), 'error');
});

it('copies through a selection where the page has no Clipboard API', async () => {
  // Plain http from another machine: navigator.clipboard does not exist.
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  const exec = vi.fn(() => true);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const notify = vi.fn();
  try {
    await createCopy(false, notify)('sbatch -q long');
    expect(exec).toHaveBeenCalledExactlyOnceWith('copy');
    // The helper field is gone and focus is back where it was.
    expect(document.querySelector('textarea')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(notify).toHaveBeenCalledExactlyOnceWith(t('display.copied'));
    notify.mockClear();
    exec.mockReturnValue(false);
    await createCopy(false, notify)('sbatch');
    expect(notify).toHaveBeenCalledExactlyOnceWith(t('toast.clipboard'), 'error');
  } finally {
    Reflect.deleteProperty(document, 'execCommand');
    opener.remove();
  }
});
