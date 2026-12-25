// @vitest-environment jsdom
import { act, createRef, StrictMode } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { clockTime, formatDate } from './format';
import { clockTime as timeOf } from './events';
import { listText, setLocale, t } from './i18n';
import { groupsOf } from './groups';
import { serverDemo } from './test-server';
import { ActivityPage as ActivityPageView } from './pages/Activity';
import type { Ctx } from './pages/shared';
import type { DeckEvent } from './types';
import { setRouteParams, useRouteParam } from './useRouteParam';
import { JobDetail } from './pages/Details';
import { eventJob } from './eventJob';

vi.mock('./api', () => ({ api: vi.fn() }));
const request = vi.mocked(api);
let container: HTMLDivElement;
let root: Root;
const clock = new Date('2026-10-21T12:00:00Z');

// Supply the URL-backed search context that App owns in production.
function ActivityPage({ ctx }: { ctx: Ctx }) {
  const [query, setQuery] = useRouteParam('q');
  return <ActivityPageView ctx={{ ...ctx, query, setQuery }} />;
}

function event(id: number): DeckEvent {
  return {
    id,
    type: 'job.finished',
    at: clock.toISOString(),
    source_id: 'example:cluster-b-alice',
    data: {
      outcome: 'failed',
      state: 'FAILED',
      exit_code: '1:0',
      ended_at: clock.toISOString(),
      job: {
        id: `example:cluster-b:${id}`,
        name: `train-${id}`,
        state: 'FAILED',
        elapsed: '1:00',
        node: 'gpu-1',
      },
    },
  };
}
function context(): Ctx {
  const data = serverDemo();
  return {
    data,
    demo: false,
    group: 'all',
    groups: groupsOf(data),
    tools: [],
    nodes: [],
    searchRef: createRef<HTMLInputElement>(),
    setGroup: (group: string) => setRouteParams({ group }),
    openJob: vi.fn(),
    openEvent: vi.fn(),
    openInstance: vi.fn(),
    diagnose: vi.fn(),
  } as unknown as Ctx;
}
async function render(node: ReactNode) {
  await act(async () => root.render(<StrictMode>{node}</StrictMode>));
}
const rangeSelect = () =>
  container.querySelector<HTMLSelectElement>(`select[aria-label="${t('activity.range')}"]`)!;
async function choose(range: string) {
  await act(async () => {
    rangeSelect().value = range;
    rangeSelect().dispatchEvent(new Event('change', { bubbles: true }));
  });
}
/** The headings of the days, newest first. */
const days = () => [...container.querySelectorAll('[data-detail-list] h2')];
async function click(text: string) {
  const button = [...container.querySelectorAll('button')].find(
    (item) => item.textContent?.replace(/ ↑$/, '') === text,
  );
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(clock);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/#/activity');
  localStorage.clear();
  setLocale('en');
  request.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(['en', 'zh-CN'] as const)(
  'keeps errors distinct from empty and retains the last good rows in %s',
  async (language) => {
    setLocale(language);
    request.mockRejectedValue(new Error('offline'));
    await render(<ActivityPage ctx={context()} />);
    expect(container.textContent).toContain(t('activity.error'));
    expect(container.textContent).not.toContain(t('activity.empty24h'));
    expect(container.querySelector('.panel-note:not([role="alert"])')).toBeNull();
    request.mockResolvedValue([event(1)]);
    await click(t('common.retry'));
    expect(container.textContent).toContain('train-1');
    request.mockRejectedValue(new Error('offline'));
    await act(async () => vi.advanceTimersByTime(15000));
    expect(container.textContent).toContain(t('activity.error'));
    expect(container.textContent).toContain('train-1');
  },
);

it('says who did not answer, while the list goes up to now', async () => {
  request.mockResolvedValue([event(1)]);
  const note = () => container.querySelector('.partial-note')?.textContent;
  const at = async (hash: string, group = 'all') => {
    window.history.replaceState(null, '', `/#/activity${hash}`);
    await render(null);
    await render(<ActivityPage ctx={{ ...context(), group }} />);
  };
  await at('');
  expect(note()?.replaceAll('\u00a0', ' ')).toContain('Cluster A · carol');
  expect(note()).toContain(t('partial.jobs'));
  await at('', 'example:cluster-b');
  expect(note()).toBeUndefined();
  // Connections and settings have no jobs to miss, and a day that is over changes no more.
  await at('?type=sources');
  expect(note()).toBeUndefined();
  const day = (back: number) => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - back);
    return start.toISOString();
  };
  await at(`?${new URLSearchParams({ from: day(3), to: day(2) })}`);
  expect(note()).toBeUndefined();
});

it('returns to the same place after Back, and not on a new visit', async () => {
  request.mockResolvedValue([event(2), event(1)]);
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  await render(<ActivityPage ctx={context()} />);
  const row = () => container.querySelector<HTMLElement>('[data-place="1"]')!;
  Object.defineProperty(window, 'scrollY', { value: 300, configurable: true });
  await act(async () => row().focus());
  const entry = window.history.state;
  // Leaving: the next entry is current, and the page scrolls to its top before this list goes.
  window.history.pushState(null, '', '/#/jobs');
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  window.dispatchEvent(new Event('scroll'));
  await render(null);
  window.history.replaceState(entry, '', '/#/activity');
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  await render(<ActivityPage ctx={context()} />);
  expect(scrollTo).toHaveBeenCalledWith(0, 300);
  expect(document.activeElement).toBe(row());
  await render(null);
  scrollTo.mockClear();
  window.history.replaceState(null, '', '/#/activity');
  await render(<ActivityPage ctx={context()} />);
  expect(scrollTo).not.toHaveBeenCalled();
  expect(entry.place).toBeTruthy();
});

it('pages older rows and holds new rows behind a pill until clicked', async () => {
  const initial = Array.from({ length: 30 }, (_, i) => event(100 - i));
  request.mockImplementation(async (path) => {
    const params = new URLSearchParams(path.split('?')[1]);
    if (params.has('after_id')) return [event(101)];
    if (params.has('before_id')) return [event(70)];
    return initial;
  });
  await render(<ActivityPage ctx={context()} />);
  await click(t('activity.older'));
  expect(request.mock.calls.some(([path]) => path.includes('before_id=71'))).toBe(true);
  expect(container.textContent).toContain('train-70');
  await act(async () => vi.advanceTimersByTime(15000));
  expect(container.textContent).toContain(t('activity.new', { count: '1' }));
  expect(container.textContent).not.toContain('train-101');
  request.mockResolvedValue([event(101), ...initial]);
  await click(t('activity.new', { count: '1' }));
  expect(container.textContent).toContain('train-101');
  expect(document.activeElement?.getAttribute('aria-label')).toBe(t('activity.title'));
});

it('keeps to jobs that went one way until another kind is chosen', async () => {
  window.history.replaceState(null, '', '/#/activity?type=jobs&outcome=completed');
  request.mockResolvedValue([event(1)]);
  await render(<ActivityPage ctx={context()} />);
  expect(request.mock.calls[0][0]).toContain('category=jobs&outcome=completed');
  // The page still says so when the range, and with it the request, changes.
  await choose('7d');
  expect(request.mock.calls.at(-1)![0]).toContain('range=7d&category=jobs&outcome=completed');
  expect(container.querySelector('.meta.toolbar')!.textContent).toContain(
    t('event.outcome.completed'),
  );
  await choose('24h');
  await click(t('activity.filter.sources'));
  expect(window.location.hash).toBe('#/activity?type=sources');
  expect(request.mock.calls.at(-1)![0]).not.toContain('outcome');
});

it('restores URL filters, debounces search, and ignores obsolete requests', async () => {
  window.history.replaceState(null, '', '/#/activity?type=failed&range=7d&q=old&job_filter=a%3A1');
  let resolve!: (rows: DeckEvent[]) => void;
  request.mockImplementation(
    () =>
      new Promise<DeckEvent[]>((done) => {
        resolve = done;
      }),
  );
  await render(<ActivityPage ctx={context()} />);
  const old = resolve;
  expect(request.mock.calls[0][0]).toContain('category=failed');
  expect(request.mock.calls[0][0]).toContain('range=7d');
  expect(request.mock.calls[0][0]).toContain('job=a%3A1');
  await act(async () => setRouteParams({ q: 'new' }));
  expect(request.mock.calls.some(([path]) => path.includes('q=new'))).toBe(false);
  request.mockResolvedValue([event(2)]);
  await act(async () => vi.advanceTimersByTime(250));
  expect(request.mock.calls.at(-1)![0]).toContain('q=new');
  await act(async () => old([event(1)]));
  expect(container.textContent).toContain('train-2');
  expect(container.textContent).not.toContain('train-1');
  // A job number is asked for without the "#" the rows write before it.
  await act(async () => setRouteParams({ q: '#48216' }));
  await act(async () => vi.advanceTimersByTime(250));
  expect(request.mock.calls.at(-1)![0]).toContain('q=48216');
});

it.each(['older', 'reload'] as const)(
  'keeps controls usable during a poll and honors a concurrent %s action',
  async (mode) => {
    const initial = Array.from({ length: 30 }, (_, i) => event(100 - i));
    request.mockResolvedValue(initial);
    await render(<ActivityPage ctx={context()} />);
    request.mockResolvedValue([event(101)]);
    await act(async () => vi.advanceTimersByTime(15000));
    let resolvePoll!: (rows: DeckEvent[]) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<DeckEvent[]>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    await act(async () => vi.advanceTimersByTime(15000));
    const label = mode === 'older' ? t('activity.older') : t('activity.new', { count: '1' });
    for (const text of [t('activity.older'), t('activity.new', { count: '1' })]) {
      const button = [...container.querySelectorAll('button')].find(
        (item) => item.textContent?.replace(/ ↑$/, '') === text,
      );
      expect(button?.disabled).toBe(false);
    }
    let resolveAction!: (rows: DeckEvent[]) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<DeckEvent[]>((resolve) => {
          resolveAction = resolve;
        }),
    );
    await click(label);
    expect(request.mock.calls.at(-1)![0]).not.toContain('after_id=');
    if (mode === 'older') expect(request.mock.calls.at(-1)![0]).toContain('before_id=71');
    await act(async () => resolvePoll([event(102)]));
    expect(
      [...container.querySelectorAll('button')].find(
        (item) => item.textContent === t('common.loading'),
      )?.disabled,
    ).toBe(true);
    await act(async () => resolveAction([event(mode === 'older' ? 70 : 101)]));
    expect(container.textContent).toContain(mode === 'older' ? 'train-70' : 'train-101');
    expect(container.textContent).not.toContain('train-102');
    expect(container.textContent).not.toContain(t('activity.new', { count: '1' }));
  },
);

it.each(['en', 'zh-CN'] as const)('orders day headings by event date in %s', async (language) => {
  setLocale(language);
  const older = { ...event(11), at: new Date(2026, 9, 20, 23, 58).toISOString() };
  const newer = { ...event(10), at: new Date(2026, 9, 21, 0, 2).toISOString() };
  request.mockResolvedValue([older, newer]);
  await render(<ActivityPage ctx={context()} />);
  const sections = days().map((day) => day.closest('.panel')!);
  expect(sections).toHaveLength(2);
  expect(sections[0].textContent).toContain('train-10');
  expect(sections[1].textContent).toContain('train-11');
});

it.each(['en', 'zh-CN'] as const)(
  'shares search focus, clear and the length cap in %s',
  async (language) => {
    setLocale(language);
    await act(async () => setRouteParams({ q: 'train' }));
    request.mockResolvedValue([]);
    const ctx = context();
    await render(<ActivityPage ctx={ctx} />);
    const input = container.querySelector('input')!;
    expect(ctx.searchRef.current).toBe(input);
    expect(input.maxLength).toBe(64);
    expect(input.value).toBe('train');
    ctx.searchRef.current!.focus();
    expect(document.activeElement).toBe(input);
    const clear = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('search.clear')}"]`,
    )!;
    await act(async () => clear.click());
    expect(input.value).toBe('');
    expect(window.location.hash).toBe('#/activity');
    await act(async () => vi.advanceTimersByTime(250));
    expect(request.mock.calls.at(-1)![0]).not.toContain('q=');
  },
);

it.each(['en', 'zh-CN'] as const)(
  'opens a job row in one step, also inside a batch, in %s',
  async (language) => {
    setLocale(language);
    const ctx = context();
    const row = event(1);
    request.mockResolvedValue([row]);
    await render(<ActivityPage ctx={ctx} />);
    expect(container.querySelector('summary')).toBeNull();
    const button = container.querySelector<HTMLButtonElement>('button.event-row')!;
    await act(async () => button.click());
    expect(ctx.openEvent).toHaveBeenCalledWith(row);
  },
);

it('shows explicit initial loading, filtered and empty states', async () => {
  request.mockImplementation(() => new Promise(() => {}));
  await render(<ActivityPage ctx={context()} />);
  expect(container.textContent).toContain(t('common.loading'));
  request.mockResolvedValue([]);
  await act(async () => setRouteParams({ type: 'plugins' }));
  expect(container.textContent).toContain(t('activity.filtered'));
  const buttons = [...container.querySelectorAll('button')].filter(
    (item) => item.textContent === t('activity.clear'),
  );
  await act(async () => buttons.at(-1)!.click());
  expect(container.textContent).toContain(t('activity.empty24h'));
  await click(t('activity.show30d'));
  expect(container.textContent).toContain(t('activity.empty'));
});

it('keeps kinds, search, range and cluster on one toolbar', async () => {
  request.mockResolvedValue([]);
  await render(<ActivityPage ctx={context()} />);
  const bar = container.querySelector('.history-bar')!;
  expect(bar.querySelector('[role="tablist"]')).not.toBeNull();
  expect(bar.querySelector('input')).not.toBeNull();
  expect(bar.querySelectorAll('select')).toHaveLength(2);
});

it.each(['en', 'zh-CN'] as const)(
  'preserves legacy endings across days after an upgrade in %s',
  async (language) => {
    setLocale(language);
    const rows: DeckEvent[] = [
      event(4),
      { ...event(3), type: 'job.failed', at: new Date(2026, 9, 20, 12).toISOString() },
      { ...event(2), type: 'job.ended', at: new Date(2026, 9, 19, 12).toISOString() },
      { ...event(1), type: 'job.failed', source_id: 'other-source' },
    ];
    request.mockResolvedValue(rows);
    await render(<ActivityPage ctx={context()} />);
    expect(days()).toHaveLength(3);
    expect(container.querySelectorAll('.activity > li')).toHaveLength(4);
    for (const name of ['train-1', 'train-2', 'train-3', 'train-4'])
      expect(container.textContent).toContain(name);
  },
);

it.each(['en', 'zh-CN'] as const)(
  'labels job history with the local id while keeping its full address in %s',
  async (language) => {
    setLocale(language);
    request.mockResolvedValue([]);
    const job = 'example:cluster-b:48217';
    await act(async () => setRouteParams({ job_filter: job }));
    await render(<ActivityPage ctx={context()} />);
    expect(container.textContent).toContain(t('activity.forJob', { job: '48217' }));
    expect(container.textContent).not.toContain(job);
    expect(new URLSearchParams(window.location.hash.split('?')[1]).get('job_filter')).toBe(job);
    expect(new URLSearchParams(request.mock.calls.at(-1)![0].split('?')[1]).get('job')).toBe(job);
  },
);

it.each(['en', 'zh-CN'] as const)(
  'distinguishes empty time ranges without user filters in %s',
  async (language) => {
    setLocale(language);
    request.mockResolvedValue([]);
    const ctx = context();
    await render(<ActivityPage ctx={ctx} />);
    for (const range of ['24h', '7d', '30d']) {
      await act(async () => setRouteParams({ range: range === '24h' ? null : range, event: '42' }));
      expect(container.textContent).toContain(
        t(
          range === '30d'
            ? 'activity.empty'
            : range === '7d'
              ? 'activity.empty7d'
              : 'activity.empty24h',
        ),
      );
      expect(container.textContent).not.toContain(t('activity.filtered'));
      const clear = [...container.querySelectorAll('button')].filter(
        (button) => button.textContent === t('activity.clear'),
      );
      // A range alone is no filter: the select shows it and takes it back.
      expect(clear).toHaveLength(0);
      expect(rangeSelect().value).toBe(range);
      if (range !== '30d') {
        await click(t('activity.show30d'));
        expect(window.location.hash).toBe('#/activity?event=42&range=30d');
        expect(container.textContent).toContain(t('activity.empty'));
      } else {
        expect(container.textContent).not.toContain(t('activity.show30d'));
      }
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'uses the same Clear filters action in both locations in %s',
  async (language) => {
    setLocale(language);
    request.mockResolvedValue([]);
    const ctx = { ...context(), group: 'example:cluster-b' };
    const filters = {
      type: 'failed',
      q: 'train',
      job_filter: 'example:cluster-b:1',
      group: ctx.group,
      range: '7d',
    };
    await act(async () => setRouteParams(filters));
    await render(<ActivityPage ctx={ctx} />);
    for (const index of [0, 1]) {
      await act(async () => setRouteParams(filters));
      await act(async () => vi.advanceTimersByTime(250));
      expect(container.textContent).toContain(t('activity.filtered'));
      expect(container.textContent).not.toContain(t('activity.show30d'));
      const controls = [...container.querySelectorAll('button')].filter(
        (button) => button.textContent === t('activity.clear'),
      );
      expect(controls).toHaveLength(2);
      await act(async () => controls[index].click());
      await act(async () => vi.advanceTimersByTime(250));
      expect(window.location.hash).toBe('#/activity');
      expect(new URLSearchParams(request.mock.calls.at(-1)![0].split('?')[1]).get('range')).toBe(
        '24h',
      );
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'formats the recorded end time in the job panel and hides internal event types in %s',
  async (language) => {
    setLocale(language);
    const ctx = context();
    for (const [index, end] of ['2026-10-21T16:52:00+00:00', '2026-10-21T16:52:00'].entries()) {
      const row = event(1);
      row.data.ended_at = index === 0 ? end : null;
      row.data.job!.end = end;
      await render(<JobDetail key={end} job={eventJob(row)!} event={row} ctx={ctx} />);
      expect(container.textContent).not.toContain('job.finished');
      const ended = [...container.querySelectorAll('dl.kv > div')].find(
        (item) => item.querySelector('dt')?.textContent === t('jobs.col.ended'),
      )!;
      expect(ended.textContent).not.toContain('2026-10-21T16:52:00+00:00');
      if (index === 1) expect(ended.textContent).toContain(t('job.schedulerTime', { time: end }));
      expect(container.querySelector('a[href*="job_filter"]')?.getAttribute('href')).toContain(
        'job_filter=example%3Acluster-b%3A1',
      );
    }
  },
);

it.each(['en', 'zh-CN'] as const)(
  'uses and clears exact Activity intervals in %s',
  async (language) => {
    setLocale(language);
    request.mockResolvedValue([]);
    const from = '2026-10-21T10:00:00Z',
      to = '2026-10-21T10:05:00Z';
    await act(async () => setRouteParams({ from, to, range: '30d' }));
    await render(<ActivityPage ctx={context()} />);
    const params = () => new URLSearchParams(request.mock.calls.at(-1)![0].split('?')[1]);
    expect(params().get('since')).toBe(from);
    expect(params().get('until')).toBe(to);
    expect(params().has('range')).toBe(false);
    expect(container.textContent).toContain(t('activity.filtered'));
    // None of the fixed ranges is what is shown.
    expect(rangeSelect().value).toBe('');
    expect(rangeSelect().selectedOptions[0].textContent).toBe(t('history.between'));
    await choose('7d');
    expect(window.location.hash).not.toMatch(/from=|to=/);
    expect(params().get('range')).toBe('7d');
    expect(params().has('since')).toBe(false);
    expect(params().has('until')).toBe(false);
    await act(async () => setRouteParams({ from, to, range: '30d' }));
    await choose('24h');
    expect(window.location.hash).toBe('#/activity');
    expect(params().get('range')).toBe('24h');
    expect(params().has('since')).toBe(false);
    expect(params().has('until')).toBe(false);
    for (const index of [0, 1]) {
      await act(async () => setRouteParams({ from, to, range: null }));
      const clear = [...container.querySelectorAll('button')].filter(
        (b) => b.textContent === t('activity.clear'),
      );
      expect(clear).toHaveLength(2);
      expect(container.textContent).toContain(t('activity.filtered'));
      await act(async () => clear[index].click());
      expect(window.location.hash).toBe('#/activity');
      expect(params().get('range')).toBe('24h');
      expect(params().has('since')).toBe(false);
      expect(params().has('until')).toBe(false);
    }
  },
);

it.each([
  ['invalid', '2026-10-21T10:05:00Z'],
  ['2026-10-21T10:00:00Z', 'invalid'],
  ['2026-10-21T10:05:00Z', '2026-10-21T10:00:00Z'],
  ['2026-10-21T10:00:00Z', '2026-10-21T10:00:00Z'],
  ['', '2026-10-21T10:05:00Z'],
  ['2026-10-21T10:00:00Z', ''],
])('ignores invalid or non-increasing Activity interval %s – %s', async (from, to) => {
  request.mockResolvedValue([]);
  await act(async () => setRouteParams({ from, to, range: '7d' }));
  await render(<ActivityPage ctx={context()} />);
  const params = new URLSearchParams(request.mock.calls.at(-1)![0].split('?')[1]);
  expect(params.get('range')).toBe('7d');
  expect(params.has('since')).toBe(false);
  expect(params.has('until')).toBe(false);
  expect(container.textContent).not.toContain(t('activity.filtered'));
});

it('marks the row of the job the panel shows, and only it', async () => {
  request.mockResolvedValue([event(2), event(1)]);
  await render(<ActivityPage ctx={context()} />);
  const marked = () =>
    [...container.querySelectorAll('.item.selected [aria-current]')].map((row) =>
      row.getAttribute('data-detail-id'),
    );
  expect(marked()).toEqual([]);
  await act(async () => setRouteParams({ event: '1' }));
  expect(marked()).toEqual(['1']);
  await act(async () => setRouteParams({ event: null }));
  expect(marked()).toEqual([]);
});

it.each(['en', 'zh-CN'] as const)('jumps to one day in %s', async (language) => {
  setLocale(language);
  request.mockResolvedValue([]);
  await render(<ActivityPage ctx={context()} />);
  await choose('day:2');
  const asked = new URLSearchParams(request.mock.calls.at(-1)![0].split('?')[1]);
  const from = new Date(clock);
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - 2);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  expect(asked.get('since')).toBe(from.toISOString());
  expect(asked.get('until')).toBe(to.toISOString());
  // A day is the runs that were going in it, not only what was recorded in it.
  expect(asked.get('overlap')).toBe('1');
  // The list names the day itself, so no second line repeats it as a filter.
  expect(rangeSelect().value).toBe('day:2');
  expect(container.textContent).not.toContain(t('history.between'));
  await choose('24h');
  expect(window.location.hash).toBe('#/activity');
});

it.each(['en', 'zh-CN'] as const)(
  'keeps connections under the jobs, as one line a day, in %s',
  async (language) => {
    setLocale(language);
    const link = (id: number, type: 'source.failed' | 'source.recovered'): DeckEvent => ({
      id,
      type,
      at: new Date(clock.getTime() - (10 - id) * 60_000).toISOString(),
      source_id: 'cluster-a',
      data: { source_name: 'Cluster A · alice' },
    });
    const other = {
      ...link(6, 'source.recovered'),
      source_id: 'gone',
      data: { source_name: 'Cluster Z' },
    };
    request.mockResolvedValue([
      link(9, 'source.failed'),
      event(8),
      link(7, 'source.recovered'),
      other,
    ]);
    window.history.replaceState(null, '', '#/activity?type=all');
    await render(<ActivityPage ctx={context()} />);
    const rows = () => [...container.querySelector('[data-detail-list] .activity')!.children];
    expect(rows()).toHaveLength(2);
    // The newest thing is a connection; the job still comes first.
    expect(rows()[0].textContent).toContain('train-8');
    const line = rows()[1].querySelector('summary')!;
    expect(line.textContent).toContain(t('history.changes', { count: 3 }));
    // Each connection is named once, by how it stood at the end.
    expect(line.querySelector('.item-what')!.textContent).toBe(
      `${t('history.lost', { names: 'Cluster A · alice' })} · ${t('history.restored', { names: 'Cluster Z' })}`,
    );
    expect(rows()[1].querySelectorAll('li')).toHaveLength(3);
    expect(rows()[1].querySelector('.job-old, .job-cause')).toBeNull();
    // Asked for on their own, each is a row, and trouble is coloured.
    await act(async () => setRouteParams({ type: 'sources' }));
    expect(
      rows().some((row) => row.textContent!.includes(t('history.changes', { count: 3 }))),
    ).toBe(false);
    const causes = [...container.querySelectorAll('.job-cause')].map((cause) => cause.textContent);
    expect(causes).toContain(t('status.error'));
  },
);

it('heads one day’s list by that day, and dates what ended after it', async () => {
  const later = { ...event(2), at: '2026-10-20T12:00:00Z' };
  request.mockResolvedValue([later, { ...event(1), at: '2026-10-19T12:00:00Z' }]);
  await render(<ActivityPage ctx={context()} />);
  await choose('day:2');
  expect(container.querySelectorAll('[data-detail-list] .panel')).toHaveLength(1);
  expect(container.textContent).toContain(t('history.dayRuns'));
  const times = [...container.querySelectorAll('.activity time')].map((time) => time.textContent);
  expect(times[0]).toContain('20');
  expect(times[1]).toBe(clockTime(Date.parse('2026-10-19T12:00:00Z')));
});

it('names each connection that was lost once, not each time', async () => {
  const lost = (id: number, source: string): DeckEvent => ({
    id,
    type: 'source.failed',
    at: clock.toISOString(),
    source_id: source,
    data: { source_name: source },
  });
  request.mockResolvedValue([lost(3, 'a'), lost(2, 'a'), lost(1, 'b')]);
  window.history.replaceState(null, '', '#/activity?type=all');
  await render(<ActivityPage ctx={context()} />);
  const line = container.querySelector('[data-detail-list] summary')!;
  expect(line.textContent).toContain(t('history.changes', { count: 3 }));
  expect(line.querySelector('.item-what')!.textContent).toBe(
    t('history.lost', { names: listText(['b', 'a']) }),
  );
});

it.each([
  [4, 'history.tasks'],
  [30, 'jobs.run.tasks'],
] as const)('says “of its tasks” only of a part of an array: %i of 30', async (count, words) => {
  const data = serverDemo();
  const job = data.jobs.find((job) => job.array_id === '48300')!;
  const at = clock.toISOString();
  request.mockResolvedValue([
    {
      ...event(1),
      data: { outcome: 'completed', cluster_id: job.cluster_id, job },
      group: {
        count,
        ids: [1],
        first_at: at,
        last_at: at,
        names: [{ name: job.name!, count }],
        events: [],
      },
    },
  ]);
  await render(<ActivityPage ctx={{ ...context(), data }} />);
  expect(container.querySelector('summary')!.textContent).toContain(t(words, { count }));
});

it('says whose job it is when it is not the reader’s own', async () => {
  const data = serverDemo();
  const other = data.jobs.find((job) => job.user === 'bob')!;
  const mine = data.jobs.find((job) => job.user === 'alice')!;
  request.mockResolvedValue(
    [mine, other].map((job, index) => ({
      id: index + 1,
      type: 'job.finished',
      at: clock.toISOString(),
      source_id: job.source_id,
      data: { outcome: 'completed', job },
    })),
  );
  await render(<ActivityPage ctx={{ ...context(), data }} />);
  const where = (name: string) =>
    [...container.querySelectorAll('.activity > li')]
      .find((row) => row.querySelector('.item-name')!.textContent!.startsWith(name))!
      .querySelector('.item-name small')!.textContent;
  expect(where(other.name!)).toContain(' · bob');
  // Where several people's jobs are listed, every row names its owner.
  expect(where(mine.name!)).toContain(' · alice');
});

const listed = () =>
  request.mock.calls.map(([path]) => path).filter((p) => p.startsWith('/events?'));
const status = () => container.querySelector('.history-page > [role="status"]')!.textContent;

it('asks for everything under All, edits of settings and missing data too', async () => {
  request.mockResolvedValue([
    {
      id: 2,
      type: 'service.gap',
      at: clock.toISOString(),
      source_id: null,
      data: {
        from: '2026-10-21T09:30:00Z',
        to: '2026-10-21T10:00:00Z',
      },
    },
    {
      id: 1,
      type: 'source.gap',
      at: clock.toISOString(),
      source_id: 'x',
      data: {
        source_name: 'Cluster D',
        unobserved_from: '2026-10-19T12:00:00Z',
        unobserved_to: clock.toISOString(),
      },
    },
  ]);
  window.history.replaceState(null, '', '#/activity?type=all');
  await render(<ActivityPage ctx={context()} />);
  expect(listed()[0]).toContain('include=changes');
  const rows = [...container.querySelectorAll('.activity .item-what')].map((n) => n.textContent);
  expect(rows).toEqual([
    t('history.off', { duration: '30 min' }),
    t('history.noData', { duration: '2 d', time: clockTime(clock.getTime()) }),
  ]);
  // Jobs are what the page opens on, and they come without edits.
  await act(async () => setRouteParams({ type: null }));
  expect(listed().at(-1)).toContain('category=jobs');
  expect(listed().at(-1)).not.toContain('include=changes');
});

it('says how long an ended job ran, its exit code in words and its number', async () => {
  request.mockResolvedValue([
    {
      ...event(7),
      data: {
        ...event(7).data,
        cluster_id: 'example:cluster-b',
        exit_status: 1,
        job: { ...event(7).data.job!, elapsed: '02:11:00', exit_status: 1, exit_signal: 0 },
      },
    },
  ]);
  await render(<ActivityPage ctx={context()} />);
  const what = container.querySelector('.activity .item-what')!.textContent!;
  expect(what).toContain(t('job.ranFor', { time: '2 h 11 min' }));
  expect(what).toContain(t('failure.exit', { status: 1 }));
  // Whose it is and its number stand under its name, as under Current.
  const under = container.querySelector('.activity .item-name small')!.textContent!;
  expect(under.endsWith(' · #7')).toBe(true);
});

it('reports what a filter lists in one line that stays, and that nothing matches', async () => {
  request.mockResolvedValue([event(1), event(2)]);
  await render(<ActivityPage ctx={context()} />);
  // Nothing was narrowed yet, so nothing is announced.
  expect(status()).toBe('');
  const line = container.querySelector('.history-page > [role="status"]');
  await act(async () => setRouteParams({ type: 'all' }));
  expect(status()).toBe(t('history.listed', { count: 2 }));
  request.mockResolvedValue([]);
  await act(async () => setRouteParams({ type: 'failed' }));
  expect(status()).toBe(t('activity.filtered'));
  expect(container.querySelector('.history-page > [role="status"]')).toBe(line);
});

it.each(['en', 'zh-CN'] as const)(
  'says where the match is when the range hides it, and goes there, in %s',
  async (language) => {
    setLocale(language);
    const old = { ...event(1), at: '2026-10-19T09:00:00Z' };
    request.mockImplementation(async (path) => (path.includes('range=30d') ? [old] : []));
    // jsdom lays nothing out, so a row has no box to be found by.
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    window.history.replaceState(null, '', '/#/activity?q=%231');
    await render(
      <main>
        <ActivityPage ctx={context()} />
      </main>,
    );
    await act(() => vi.advanceTimersByTimeAsync(300));
    const date = formatDate(new Date(old.at), { month: 'short', day: 'numeric' });
    expect(container.querySelector('.panel-note')!.textContent).toContain(
      t('history.outsideRange', { date }),
    );
    // The number is asked for as the rows hold it, without its "#".
    expect(request.mock.calls.at(-1)![0]).toContain('q=1&');
    await click(t('activity.show30d'));
    expect(window.location.hash).toContain('range=30d');
    expect(document.activeElement).toBe(container.querySelector('button.event-row'));
  },
);

it('says that what nothing holds is not in the record, and from when it runs', async () => {
  request.mockResolvedValue([]);
  const ctx = context();
  ctx.data.record_since = '2026-10-01T09:00:00Z';
  window.history.replaceState(null, '', '/#/activity?q=99999');
  await render(<ActivityPage ctx={ctx} />);
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(container.querySelector('.panel-note')!.textContent).toContain(
    t('history.notRecorded', { date: 'Oct 1' }),
  );
  // One kind of ending is not the whole record, so nothing is said of it.
  await act(async () => setRouteParams({ type: 'failed' }));
  expect(container.querySelector('.panel-note')!.textContent).toContain(t('activity.filtered'));
});

it('says when a job began beside when it ended, with the day where that was another', async () => {
  const began = (id: number, hours: number) => ({
    ...event(id),
    data: {
      ...event(id).data,
      started_at: new Date(clock.getTime() - hours * 3600_000).toISOString(),
    },
  });
  request.mockResolvedValue([began(1, 0.5), began(2, 30), event(3)]);
  await render(<ActivityPage ctx={context()} />);
  const ends = [...container.querySelectorAll('.event-row .item-end')].map(
    (cell) => cell.textContent,
  );
  const ago = (hours: number) => new Date(clock.getTime() - hours * 3600_000);
  expect(ends).toEqual([
    `${timeOf(ago(0.5).toISOString())}–${timeOf(clock.toISOString())}`,
    [ago(30), clock]
      .map((at) => `${formatDate(at, { weekday: 'short' })} ${timeOf(at.toISOString())}`)
      .join(' – '),
    timeOf(clock.toISOString()),
  ]);
});
