// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { besideMedia } from './breakpoints';
import App from './App';
import { Puzzle } from 'lucide-react';
import { registerWebPlugin } from './plugins';
import { api } from './api';
import { setLocale, t } from './i18n';
import { jobElapsed, jobReason, jobWaiting } from './jobFacts';
import { exitCode, failureExplanation } from './failures';
import { relativeTime } from './domain';
import { serverDashboard, serverDemo } from './test-server';
import { routeParams, setRouteParams } from './useRouteParam';
import type { Dashboard, DeckEvent } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
let data: Dashboard;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  setLocale('en');
  data = serverDemo();
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/settings') return { language: 'en' };
      if (path === '/health') return null;
      return [];
    });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(url: string) {
  window.history.replaceState(null, '', url);
  await act(async () => root.render(<App />));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}
async function input(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps connection and example-mode parameters while replacing view filters', () => {
  window.history.replaceState(
    null,
    '',
    '/?remote=1&device=example&demo=true#/jobs?group=a&state=pending',
  );
  const length = window.history.length;
  setRouteParams({ q: 'two words & more' });
  expect(window.location.search).toBe('?remote=1&device=example&demo=true');
  expect(routeParams().get('q')).toBe('two words & more');
  expect(routeParams().get('group')).toBe('a');
  expect(routeParams().get('state')).toBe('pending');
  expect(window.history.length).toBe(length);
});

it('restores job filters from a link and reacts to browser history changes', async () => {
  await render('/#/jobs?state=pending&q=training');
  expect(container.querySelector<HTMLInputElement>('.search input')?.value).toBe('training');
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
    t('status.PENDING'),
  );
  await act(async () => {
    window.history.replaceState(null, '', '/#/jobs?state=running&q=another');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(container.querySelector<HTMLInputElement>('.search input')?.value).toBe('another');
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
    t('status.RUNNING'),
  );
  await input(container.querySelector<HTMLInputElement>('.search input')!, 'new query');
  expect(routeParams().get('q')).toBe('new query');
  expect(routeParams().get('state')).toBe('running');
});

it('restores and updates planner inputs without losing its requested GPU model', async () => {
  await render('/?demo=true#/plan?gpus=4&model=unlisted-model&hours=12');
  const numbers = container.querySelectorAll<HTMLInputElement>('.plan-form input');
  expect(numbers[0].value).toBe('4');
  expect(numbers[1].value).toBe('12');
  expect(container.querySelector<HTMLSelectElement>('.plan-form select')?.value).toBe(
    'unlisted-model',
  );
  await input(numbers[0], '8');
  await input(numbers[1], '24');
  expect(routeParams().get('gpus')).toBe('8');
  expect(routeParams().get('hours')).toBe('24');
  expect(routeParams().get('model')).toBe('unlisted-model');
  expect(window.location.search).toBe('?demo=true');
});

it('uses safe planner defaults for invalid values in a link', async () => {
  await render('/#/plan?gpus=Infinity&hours=-2');
  const numbers = container.querySelectorAll<HTMLInputElement>('.plan-form input');
  expect(numbers[0].value).toBe('1');
  expect(numbers[1].value).toBe('');
});

it('opens a job by URL, keeps it current, and explains when it leaves the data', async () => {
  const job = data.jobs[0];
  await render(`/?demo=true#/jobs?job=${encodeURIComponent(job.id)}`);
  expect(container.querySelector('#detail-title')?.textContent).toBe(job.name);
  data = {
    ...data,
    jobs: data.jobs.map((row) => (row.id === job.id ? { ...row, name: 'Updated job' } : row)),
  };
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(container.querySelector('#detail-title')?.textContent).toBe('Updated job');
  data = { ...data, jobs: data.jobs.filter((row) => row.id !== job.id) };
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(container.querySelector('#detail-title')?.textContent).toBe(t('drawer.unavailable'));
  expect(vi.mocked(api).mock.calls.some(([, body]) => body !== undefined)).toBe(false);
});

it('opens instance details in history and closes them when navigating back', async () => {
  await render('/?demo=true#/cloud');
  const length = window.history.length;
  await act(async () => container.querySelector<HTMLElement>('.clickable')!.click());
  expect(routeParams().get('instance')).toBe(data.instances[0].id);
  expect(window.history.length).toBe(length + 1);
  await act(async () => {
    window.history.replaceState(null, '', '/?demo=true#/cloud');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

it('links to a failed attempt separately from the current job list', async () => {
  const failed = data.recent_failures![0];
  await render(`/?demo=true#/jobs?state=failed&failure=${encodeURIComponent(failed.id)}`);
  expect(container.querySelector('#detail-title')?.textContent).toBe(failed.name);
  // What happened leads the failure callout and the next step follows as a plain sentence,
  // without headings of their own.
  const dialog = container.querySelector('[role="dialog"]')!;
  const driver = data.sources.find((source) => source.id === failed.source_id)!.driver;
  const callout = dialog.querySelector('.failure-explanation')!;
  expect(callout.querySelector('p.lead')?.textContent).toBe(
    failureExplanation(failed, driver)!.summary,
  );
  expect(callout.querySelector('p:last-child')?.textContent).toBe(jobReason(failed, driver)!.next);
  expect(dialog.textContent).not.toContain('What happened');
  expect(dialog.textContent).not.toContain('Next step');
  // The exit as the list shows it: in words, or the scheduler's own code for a job it ended.
  expect(dialog.querySelector('.drawer-panel .kv')!.textContent).toContain(exitCode(failed).text);
  // The header is the name and its state; the id is in Details.
  expect(dialog.querySelector('.drawer-header code')).toBeNull();
  expect(dialog.querySelector('.drawer-panel .kv')!.textContent).toContain(failed.id);
});

it('folds the example sweep into one failed row and opens it for a linked element', async () => {
  const sweep = data.recent_failures!.filter((job) => job.name === 'train-sweep');
  const others = data.recent_failures!.filter((job) => job.name !== 'train-sweep');
  // One element was killed by a signal; the other 59 exited 1 and are one cause.
  const same = sweep.filter((job) => job.exit_code === '1:0');
  expect([sweep.length, same.length, others.length]).toEqual([60, 59, 2]);
  await render('/?demo=true#/jobs?state=failed');
  const rows = () => [
    ...container.querySelectorAll<HTMLTableRowElement>('main [data-detail-list] tbody tr'),
  ];
  expect(rows()).toHaveLength(4);
  expect(rows().map((row) => row.dataset.detailId)).toEqual([
    ...others.map((job) => job.id),
    sweep.find((job) => job.exit_code !== '1:0')!.id,
    undefined,
  ]);
  const group = rows()[3];
  expect(group.getAttribute('aria-expanded')).toBe('false');
  expect(group.cells[0].textContent).toBe(
    `train-sweep${t('jobs.failures.times', { count: same.length })}`,
  );
  // The tab still counts jobs, not rows.
  // Two logins provide no failure records, so 62 is what is known.
  expect(container.querySelector('.result-count')?.textContent).toBe(
    t('jobs.resultCount', { count: '≥ 62' }),
  );
  // A link to an element inside the folded group opens the pane and shows the element's row.
  const linked = same[30];
  await act(async () => setRouteParams({ failure: linked.id }));
  expect(container.querySelector('[role="dialog"] #detail-title')?.textContent).toContain(
    linked.name,
  );
  expect(rows()).toHaveLength(4 + same.length);
  expect(rows()[3].getAttribute('aria-expanded')).toBe('true');
  const row = container.querySelector<HTMLElement>('main tr.selected')!;
  expect(row.dataset.detailKey).toBe('failure');
  expect(row.dataset.detailId).toBe(linked.id);
});

it('shows a queued job reason as lead text with its code in Details', async () => {
  const job = data.jobs.find((item) => item.state === 'PENDING' && item.reason)!;
  await render(`/?demo=true#/jobs?job=${encodeURIComponent(job.id)}`);
  const dialog = container.querySelector('[role="dialog"]')!;
  const driver = data.sources.find((source) => source.id === job.source_id)!.driver;
  expect(dialog.querySelector('.callout p.lead')?.textContent).toBe(
    jobReason(job, driver)!.summary,
  );
  expect(dialog.querySelector('.drawer-header code')).toBeNull();
  const facts = [...dialog.querySelectorAll('.drawer-panel .kv > div')];
  const reason = facts.find(
    (fact) => fact.querySelector('dt')?.textContent === t('job.reasonCode'),
  )!;
  expect(reason.querySelector('dd')!.textContent).toContain(job.reason);
  expect(dialog.textContent).not.toContain('Pending reason');
});

it('uses the same deduplicated job record in the list and detail', async () => {
  const job = data.jobs[0];
  data = { ...data, jobs: [...data.jobs, { ...job, name: 'Current observation' }] };
  await render(`/?demo=true#/jobs?job=${encodeURIComponent(job.id)}`);
  expect(container.querySelector('#detail-title')?.textContent).toBe('Current observation');
});

it.each(['en', 'zh-CN'] as const)(
  'opens arrays by keyboard and lists 50 elements at a time in %s',
  async (language) => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path.startsWith('/dashboard')) return data;
      if (path === '/settings') return { language };
      return [];
    });
    const example = data.jobs.find((item) => item.array_id)!;
    data = serverDashboard({
      ...data,
      jobs: Array.from({ length: 110 }, (_, index) => ({
        ...example,
        id: `${example.cluster_id}:48300_${index}`,
        array_index: String(index),
      })),
    });
    await render('/?demo=true#/jobs');
    expect(container.querySelectorAll('.jobs-table tbody tr')).toHaveLength(1);
    const push = vi.spyOn(window.history, 'pushState');
    await act(async () =>
      container
        .querySelector('.array-row')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(routeParams().get('array')).toBe(`${example.cluster_id}:48300`);
    expect(routeParams().get('job')).toBeNull();
    expect(push).toHaveBeenCalledTimes(1);
    // The id chip names an array.
    expect(container.querySelector('.drawer-id')?.textContent).toContain(t('drawer.array'));
    expect(container.querySelectorAll('.drawer .array-elements-table tbody tr')).toHaveLength(50);
    const table = container.querySelector<HTMLTableElement>('.drawer .array-elements-table')!;
    expect(table.classList.contains('stack-on-phone')).toBe(true);
    expect([...table.querySelectorAll('th')].map((cell) => cell.textContent)).toEqual([
      t('jobs.array.element'),
      'GPU',
      t('jobs.col.state'),
      t('jobs.col.nodeReason'),
      t('jobs.col.timing'),
    ]);
    for (const row of table.tBodies[0].rows) {
      expect(row.cells).toHaveLength(5);
      expect(row.cells[0].hasAttribute('data-label')).toBe(false);
      expect([...row.cells].slice(1).every((cell) => cell.hasAttribute('data-label'))).toBe(true);
      expect(row.tabIndex).toBe(0);
      expect(row.textContent).not.toContain(example.name);
      expect(row.textContent).not.toContain(example.gpu_type);
    }
    // One value per cell: the element index alone; the row still identifies its job.
    expect(table.tBodies[0].rows[0].cells[0].textContent).toBe('0');
    expect(table.tBodies[0].rows[0].cells[0].querySelector('strong')?.textContent).toBe('0');
    expect(table.tBodies[0].rows[0].dataset.detailId).toBe(data.jobs[0].id);
    const facts = [...container.querySelectorAll('.drawer .kv dd')].map((cell) => cell.textContent);
    expect(facts).toEqual(['Cluster A', example.user, example.qos, example.partition]);

    const button = (key: 'jobs.array.showMore' | 'jobs.array.showAll') =>
      [...container.querySelectorAll<HTMLButtonElement>('.drawer button')].find(
        (item) => item.textContent === t(key),
      )!;
    await act(async () => button('jobs.array.showMore').click());
    expect(container.querySelectorAll('.drawer .array-elements-table tbody tr')).toHaveLength(100);
    await act(async () => {
      button('jobs.array.showAll').focus();
      button('jobs.array.showAll').click();
    });
    expect(document.activeElement).toBe(container.querySelector('.array-detail'));
    expect(container.querySelectorAll('.drawer .array-elements-table tbody tr')).toHaveLength(110);
    await act(async () => container.querySelector<HTMLElement>('.drawer .clickable')!.click());
    expect(routeParams().get('job')).toBe(data.jobs[0].id);
    expect(routeParams().get('array')).toBeNull();
    expect(container.querySelector('.drawer-kind')?.textContent).toBe(t('nav.jobs'));
    expect(container.querySelector('.drawer-id')).toBeNull();
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(routeParams().get('array')).toBe(`${example.cluster_id}:48300`);
    // The id chip names an array.
    expect(container.querySelector('.drawer-id')?.textContent).toContain(t('drawer.array'));
    await act(async () =>
      container
        .querySelector('.drawer .clickable')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(routeParams().get('job')).toBe(data.jobs[0].id);
    // From an element, one button leads back to its array.
    const back = [
      ...container.querySelectorAll<HTMLButtonElement>('.drawer .drawer-actions button'),
    ].filter((item) => item.textContent === t('drawer.array'));
    expect(back).toHaveLength(1);
    await act(async () => back[0].click());
    expect(routeParams().get('array')).toBe(`${example.cluster_id}:48300`);
    expect(routeParams().get('job')).toBeNull();
  },
);

it.each([
  ['slurm', '1010', '[1010]'],
  ['pbs', '1010[]', '1010[]'],
  ['lsf', '1010', '[1010]'],
])('formats %s array IDs consistently in rows and drawer titles', async (driver, id, label) => {
  const example = data.jobs.find((item) => item.array_id)!;
  data = serverDashboard({
    ...data,
    sources: data.sources.map((source) =>
      source.id === example.source_id ? { ...source, driver } : source,
    ),
    jobs: [0, 1].map((index) => ({
      ...example,
      id: `${example.cluster_id}:${id}:${index}`,
      array_id: id,
      array_index: String(index),
    })),
  });
  await render('/?demo=true#/jobs');
  // The row names the array only; its scheduler label is the name's tooltip, and the element
  // count is the State cell's value.
  const name = container.querySelector('.array-row td:first-child strong')!;
  expect(name.textContent).toBe(example.name);
  expect(name.getAttribute('title')).toBe(`${example.name} ${label}`);
  expect(container.querySelector('.array-row .sub')).toBeNull();
  expect(example.state).toBe('RUNNING');
  expect(container.querySelector('.array-row .array-states')?.textContent).toBe(
    t('jobs.array.summary', { count: 2, running: 2 }),
  );
  await act(async () => container.querySelector<HTMLElement>('.array-row')!.click());
  expect(routeParams().get('array')).toBe(`${example.cluster_id}:${id}`);
  expect(container.querySelector('#detail-title')?.textContent).toBe(`${example.name} ${label}`);
});

it('restores the array drawer, follows live membership, and explains a missing array', async () => {
  const example = data.jobs.find((item) => item.array_id)!;
  const arrayId = `${example.cluster_id}:${example.array_id}`;
  await render(`/?demo=true#/jobs?state=pending&q=unmatched&array=${encodeURIComponent(arrayId)}`);
  expect(container.querySelectorAll('.drawer .array-elements-table tbody tr')).toHaveLength(30);
  data = serverDashboard({ ...data, jobs: [{ ...example, name: 'Updated sweep' }] });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(container.querySelectorAll('.drawer .array-elements-table tbody tr')).toHaveLength(1);
  // The pane is named by how many elements it lists; its text leads with their states.
  expect(container.querySelector('.array-detail')?.getAttribute('aria-label')).toBe(
    t('jobs.array.elements', { count: 1 }),
  );
  expect(container.querySelector('.array-detail > .figures')?.textContent).toBe(
    `${t('status.RUNNING')}1`,
  );
  expect(container.querySelector('#detail-title')?.textContent).toContain('Updated sweep');
  data = serverDashboard({ ...data, jobs: [] });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(container.querySelector('#detail-title')?.textContent).toBe(t('drawer.unavailable'));
  expect(vi.mocked(api).mock.calls.every(([, body]) => body === undefined)).toBe(true);
});

it('keeps tab and navigation counts in elements when the Jobs table groups arrays', async () => {
  const example = data.jobs.find((item) => item.array_id)!;
  data = serverDashboard({
    ...data,
    sources: data.sources.filter((item) => item.id === example.source_id),
    jobs: Array.from({ length: 3 }, (_, index) => ({
      ...example,
      id: `${example.cluster_id}:48300_${index}`,
      state: index === 2 ? 'PENDING' : 'RUNNING',
    })),
  });
  await render('/?demo=true#/jobs?state=pending');
  expect(container.querySelector('.jobs-table .array-row')).toBeNull();
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
    `${t('status.PENDING')}1`,
  );
  // The navigation carries no job count; the result count names the current view's elements,
  // and for queued jobs the GPUs they ask for.
  expect(container.querySelector('.result-count')?.textContent).toBe(
    `${t('jobs.resultCount.one', { count: 1 })} · ${t('plan.request.noModel', { count: 1 })}`,
  );
  await act(async () => setRouteParams({ state: 'running' }));
  expect(container.querySelectorAll('.jobs-table .array-row')).toHaveLength(1);
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
    `${t('status.RUNNING')}2`,
  );
});

it('keeps ordinary and array card titles unlabelled while labelling their facts', async () => {
  await render('/?demo=true#/jobs');
  const rows = [...container.querySelectorAll<HTMLTableRowElement>('.jobs-table tbody tr')];
  expect(rows.some((row) => row.classList.contains('array-row'))).toBe(true);
  expect(rows.some((row) => !row.classList.contains('array-row'))).toBe(true);
  for (const row of rows) {
    expect(row.cells[0].hasAttribute('data-label')).toBe(false);
    expect(row.cells[0].querySelector('strong')?.textContent).toBeTruthy();
    expect([...row.cells].slice(1).every((cell) => cell.hasAttribute('data-label'))).toBe(true);
  }
});

it('keeps compact element resources, waiting reasons and stale tags', async () => {
  const example = data.jobs.find((item) => item.array_id)!;
  const pending = {
    ...example,
    id: `${example.cluster_id}:48300_31`,
    array_index: '31',
    state: 'PENDING',
    gpu_count: null,
    reason: 'Resources',
  };
  data = serverDashboard({
    ...data,
    sources: data.sources.map((item) =>
      item.id === example.source_id ? { ...item, stale: true } : item,
    ),
    jobs: [example, pending],
  });
  await render(
    `/?demo=true#/jobs?array=${encodeURIComponent(`${example.cluster_id}:${example.array_id}`)}`,
  );
  const rows = [
    ...container.querySelectorAll<HTMLTableRowElement>('.drawer .array-elements-table tbody tr'),
  ];
  expect(rows).toHaveLength(2);
  // Compact columns: Element, GPU, State, Node or reason, Time; one value per cell.
  expect(rows[0].cells[1].textContent).toBe(String(example.gpu_count));
  expect(rows[0].cells[3].textContent).toBe(example.node);
  const stale = t('cloud.staleSince', { time: relativeTime(example.observed_at) });
  expect(rows[0].cells[4].textContent).toBe(jobElapsed(example.elapsed));
  // A queued element's request is muted, without a "requests" word; unknown stays a dash.
  expect(rows[1].cells[1].querySelector('.requested')?.textContent).toBe(
    `— ${t('jobs.gpu.requested')}`,
  );
  expect(rows[1].cells[1].textContent).not.toContain('requests');
  // A queued element shows the short reason label only: no raw code, no sentence, no tooltip.
  const reason = jobReason(pending, 'slurm')!;
  expect(reason.label).toBe(t('job.short.resources'));
  expect(rows[1].cells[3].textContent).toBe(reason.label);
  expect(rows[1].cells[3].textContent).not.toContain(reason.summary);
  expect(rows[1].cells[3].querySelector('.clamp')).not.toBeNull();
  expect(rows[1].cells[3].querySelector('.clamp')!.hasAttribute('title')).toBe(false);
  expect(rows[1].cells[4].textContent).toBe(jobWaiting(pending));
  for (const row of rows) {
    expect(row.classList.contains('stale-row')).toBe(true);
    // The one exception a row flags sits with its state, not under its name.
    const mark = row.cells[2].querySelector('.stale-mark')!;
    expect(mark.getAttribute('title')).toBe(stale);
    expect(mark.querySelector('.sr-only')!.textContent).toBe(stale);
    expect(row.cells[0].textContent).not.toContain(stale);
    expect(row.cells[4].textContent).not.toContain(stale);
  }
});

it.each(['job.failed', 'job.started', 'job.finished', 'job.ended'])(
  'opens an Activity %s snapshot and restores its event URL after failure history expires',
  async (type) => {
    const failed = {
      ...data.recent_failures![0],
      state: 'FAILED',
      exit_status: 127,
      exit_signal: 0,
      reason: null,
      gpu_utilization: 80,
    };
    const event = {
      id: 77,
      type,
      at: new Date().toISOString(),
      source_id: failed.source_id,
      data: { driver: 'slurm', outcome: 'failed', job: failed },
    };
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path, ...args) =>
      path.startsWith('/events') ? [event] : original(path, ...args),
    );
    await render('/?demo=true#/overview');
    const row = container.querySelector<HTMLButtonElement>('.activity-job')!;
    expect(row).not.toBeNull();
    await act(async () => row.click());
    expect(routeParams().get('event')).toBe('77');
    const drawer = container.querySelector('[role="dialog"]')!;
    expect(drawer.textContent).toContain(failed.name);
    expect(drawer.textContent).toContain(t('event.recordedJob'));
    expect(drawer.querySelector('.drawer-metrics')).toBeNull();
    if (type === 'job.ended')
      expect(drawer.textContent).toContain(
        t('event.lastSeenEnded', { time: relativeTime(failed.observed_at) }),
      );
    data = { ...data, recent_failures: [] };
    // Fresh app instance proves this isn't an in-memory-only drawer.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render('/?demo=true#/jobs?event=77');
    expect(container.querySelector('#detail-title')?.textContent).toBe(failed.name);
    expect(
      vi.mocked(api).mock.calls.some(([path]) => path === '/events?id=77&demo=true&delivery=true'),
    ).toBe(true);
    expect(vi.mocked(api).mock.calls.every(([, body]) => body === undefined)).toBe(true);
  },
);

it('opens failure rows with no end time and only copies the inspection command', async () => {
  const failure = { ...data.recent_failures![0], end: null };
  data = { ...data, recent_failures: [failure] };
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await render('/?demo=true#/jobs?state=failed');
  const row = [...container.querySelectorAll<HTMLElement>('tr.clickable')].find((item) =>
    item.textContent?.includes(failure.name),
  )!;
  expect(row).toBeDefined();
  await act(async () =>
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(routeParams().get('failure')).toBe(failure.id);
  // The command is shown as a row; its copy action sits at the row's end.
  const button = container.querySelector<HTMLButtonElement>(
    `.drawer .command-row button[aria-label="${t('failure.copyInspection')}"]`,
  )!;
  await act(async () => button.click());
  expect(writeText).toHaveBeenCalledOnce();
  expect(writeText.mock.calls[0][0]).toContain('sacct -j');
  expect(vi.mocked(api).mock.calls.every(([, body]) => body === undefined)).toBe(true);
});

it.each(['en', 'zh-CN'] as const)(
  'translates unknown event status and separates last seen from event observation in %s',
  async (locale) => {
    const lastSeen = new Date(Date.now() - 6 * 3600_000).toISOString();
    const observed = new Date().toISOString();
    const event: DeckEvent = {
      id: 78,
      type: 'job.finished',
      at: observed,
      source_id: data.jobs[0].source_id,
      data: {
        outcome: 'unknown',
        outcome_reason: 'outcomes_unavailable',
        observed_at: observed,
        job: { ...data.jobs[0], observed_at: lastSeen },
      },
    };
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path, ...args) => {
      if (path === '/settings') return { language: locale };
      return path.startsWith('/events') ? [event] : original(path, ...args);
    });
    for (const type of ['job.finished', 'job.ended']) {
      event.type = type;
      if (type === 'job.ended') {
        // 0.5 stored the previous job snapshot and stamped at with collection time.
        delete event.data.observed_at;
        delete event.data.outcome;
        delete event.data.outcome_reason;
      }
      await render('/?demo=true#/jobs?event=78');
      const drawer = container.querySelector('[role="dialog"]')!;
      expect(drawer.querySelector('.drawer-header .status')?.textContent).toBe(
        locale === 'zh-CN' ? '未知' : 'Unknown',
      );
      expect(drawer.querySelector('.drawer-header .status')?.classList.contains('gray')).toBe(true);
      expect(drawer.textContent).toContain(
        t('event.lastSeenEnded', { time: relativeTime(lastSeen) }),
      );
      const observedRow = [...drawer.querySelectorAll('.kv > div')].find(
        (row) => row.querySelector('dt')?.textContent === t('event.observedAt'),
      )!;
      expect(observedRow.querySelector('dd')?.textContent).toBe(relativeTime(observed));
      expect(drawer.querySelector('.drawer-metrics')).toBeNull();
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  },
);

it('shows an unavailable event without accidentally opening a different attempt', async () => {
  await render('/?demo=true#/jobs?event=999');
  expect(container.querySelector('#detail-title')?.textContent).toBe(t('drawer.unavailable'));
});

it('keeps a live job with an optional null end on the live job route', async () => {
  const live = { ...data.jobs[0], end: null };
  data = { ...data, jobs: [live] };
  await render('/?demo=true#/jobs?state=running');
  const row = container.querySelector<HTMLElement>('tr.clickable')!;
  await act(async () => row.click());
  expect(routeParams().get('job')).toBe(live.id);
  expect(routeParams().get('failure')).toBeNull();
  expect(container.querySelector('#detail-title')?.textContent).toBe(live.name);
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(t('common.sampledAt'));
});

it('announces that copying submit flags submitted nothing', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await render('/#/plan');
  await act(async () => container.querySelector<HTMLButtonElement>('.plan-submit button')!.click());
  expect(writeText).toHaveBeenCalledOnce();
  expect(container.textContent).toContain(t('plan.submit.copiedAs', { name: 'bob' }));
  expect(vi.mocked(api).mock.calls.every(([, body]) => body === undefined)).toBe(true);
});

// The 0.7 URL inventory, including the combined links documented in configuration.md.
// Assertions exercise rendered views, rather than just accepting query strings.
function selected(label: string) {
  expect(
    [...container.querySelectorAll('[role="tab"][aria-selected="true"]')].some((tab) =>
      tab.textContent?.startsWith(label),
    ),
  ).toBe(true);
}
function searchValue(value: string) {
  expect(container.querySelector<HTMLInputElement>('.search input')?.value).toBe(value);
}
function planValue(index: number, value: string) {
  expect(container.querySelectorAll<HTMLInputElement>('.plan-form input')[index].value).toBe(value);
}
function detailTitle(value: string) {
  expect(container.querySelector('#detail-title')?.textContent).toContain(value);
}
const urlFixtures: [string, () => string, string, () => void][] = [
  ['app q', () => 'jobs?q=train', 'jobs', () => searchValue('train')],
  [
    'app group',
    () => `jobs?group=${data.jobs[0].cluster_id}`,
    'jobs',
    () =>
      expect(container.querySelector<HTMLSelectElement>('main select.chip')?.value).toBe(
        data.jobs[0].cluster_id,
      ),
  ],
  [
    'app provider',
    () => `jobs?provider=${data.jobs[0].cluster_id}`,
    'jobs',
    () =>
      expect(container.querySelector<HTMLSelectElement>('main select.chip')?.value).toBe(
        data.jobs[0].cluster_id,
      ),
  ],
  [
    'app job',
    () => `jobs?job=${encodeURIComponent(data.jobs[0].id)}`,
    'jobs',
    () => detailTitle(data.jobs[0].name),
  ],
  [
    'app failure',
    () => `jobs?failure=${encodeURIComponent(data.recent_failures![0].id)}`,
    'jobs',
    () => detailTitle(data.recent_failures![0].name),
  ],
  [
    'app instance',
    () => `cloud?instance=${encodeURIComponent(data.instances[0].id)}`,
    'cloud',
    () => detailTitle(data.instances[0].name),
  ],
  [
    'app array',
    () => {
      const job = data.jobs.find((job) => job.array_id)!;
      return `jobs?array=${encodeURIComponent(`${job.cluster_id}:${job.array_id}`)}`;
    },
    'jobs',
    () => expect(container.querySelector('.array-elements-table')).not.toBeNull(),
  ],
  ['app event', () => 'activity?event=77', 'activity', () => detailTitle(data.jobs[0].name)],
  [
    'Jobs state / documented Jobs link',
    () => 'jobs?state=pending&q=train',
    'jobs',
    () => {
      selected(t('status.PENDING'));
      searchValue('train');
    },
  ],
  [
    'Activity type / range / documented Activity link',
    () => 'activity?type=failed&range=7d&q=train',
    'activity',
    () => {
      selected(t('activity.filter.failed'));
      selected(t('activity.range.7d'));
      searchValue('train');
    },
  ],
  [
    'Activity job_filter',
    () => 'activity?job_filter=cluster-a%3A123',
    'activity',
    () => {
      expect(container.textContent).toContain(t('activity.forJob', { job: '123' }));
      expect(vi.mocked(api).mock.calls.some(([path]) => path.includes('job=cluster-a%3A123'))).toBe(
        true,
      );
    },
  ],
  ...(['24h', '7d', '30d', '24', '72', '3d', '168'] as const).map(
    (range): [string, () => string, string, () => void] => [
      `Usage range ${range}`,
      () => `usage?range=${range}`,
      'usage',
      () =>
        selected(
          t(
            range === '24h' || range === '24'
              ? 'chart.range.day'
              : range === '30d'
                ? 'usage.month'
                : 'chart.range.week',
          ),
        ),
    ],
  ),
  [
    'Cloud use low',
    () => 'cloud?use=low',
    'cloud',
    () => selected(t('lowUse.filter', { minutes: data.low_use_settings?.window_minutes ?? 60 })),
  ],
  [
    'Cloud use unknown',
    () => 'cloud?use=unknown',
    'cloud',
    () => selected(t('lowUse.unknownFilter')),
  ],
  [
    'Clusters nodes / documented Nodes link',
    () => 'resources?nodes=abnormal',
    'resources',
    () => {
      selected(t('clusters.abnormalTab'));
      expect(routeParams().get('tab')).toBe('nodes');
    },
  ],
  [
    'Toolbox tab / documented Marketplace link',
    () => 'toolbox?tab=market',
    'toolbox',
    () => selected(t('toolbox.market')),
  ],
  [
    'Toolbox q',
    () => 'toolbox?q=example-1',
    'toolbox',
    () => {
      searchValue('example-1');
      expect(container.querySelectorAll('.tool-tile')).toHaveLength(1);
    },
  ],
  [
    'Marketplace market-q',
    () => 'toolbox?tab=market&market-q=example-1',
    'toolbox',
    () => {
      selected(t('toolbox.market'));
      searchValue('example-1');
      expect(container.querySelectorAll('.tool-tile')).toHaveLength(1);
    },
  ],
  [
    'Plan from',
    () => `plan?from=${encodeURIComponent(data.jobs[0].id)}`,
    'plan',
    () => expect(container.querySelector('.plan-from')?.textContent).toContain(data.jobs[0].name),
  ],
  [
    'Plan gpus / model / hours / documented Plan link',
    () => 'plan?gpus=4&model=A100&hours=12',
    'plan',
    () => {
      planValue(0, '4');
      planValue(1, '12');
      expect(container.querySelector<HTMLSelectElement>('.plan-form select')?.value).toBe('A100');
    },
  ],
  [
    'clusters alias',
    () => 'clusters',
    'resources',
    () => expect(container.querySelector('.cluster-cards')).not.toBeNull(),
  ],
  [
    'nodes alias with group',
    () => `nodes?group=${data.jobs[0].cluster_id}&nodes=abnormal`,
    'resources',
    () => {
      expect(routeParams().get('tab')).toBe('nodes');
      // The cluster is a filter chip; node states are tabs.
      expect(container.querySelector<HTMLSelectElement>('main select.chip')?.value).toBe(
        data.jobs[0].cluster_id,
      );
      selected(t('clusters.abnormalTab'));
      expect(container.querySelectorAll('.cluster-card')).toHaveLength(1);
    },
  ],
  ['marketplace alias', () => 'marketplace', 'toolbox', () => selected(t('toolbox.market'))],
];

for (const language of ['en', 'zh-CN'] as const) {
  it.each(urlFixtures)(`restores %s in ${language}`, async (_name, url, page, check) => {
    const original = vi.mocked(api).getMockImplementation()!;
    const names = ['example-1', 'example-2', 'example-3', 'example-4'];
    vi.mocked(api).mockImplementation(async (path, ...args) => {
      if (path === '/settings') return { language };
      if (path.startsWith('/history?'))
        return {
          points: [],
          rollups: { start: '2026-01-01T00:00:00Z', end: '2026-01-15T14:00:00Z', buckets: [] },
        };
      if (path === '/toolbox')
        return names.map((id) => ({
          id,
          name: { en: id },
          description: { en: 'Example tool' },
          enabled: false,
          origin: { kind: 'builtin' },
          permissions: [],
          settings: [],
          values: {},
          health: {},
          notes: [],
          errors: {},
        }));
      if (path === '/marketplace')
        return {
          marketplaces: [{ name: 'example', source: 'example.test', tier: 'local', plugins: 4 }],
          plugins: names.map((name) => ({
            name,
            description: { en: 'Example plugin' },
            marketplace: 'example',
            tier: 'local',
            tags: [],
            compatible: true,
          })),
        };
      if (path.startsWith('/events?id=77'))
        return [
          {
            id: 77,
            type: 'job.started',
            at: data.as_of,
            source_id: data.jobs[0].source_id,
            data: { driver: 'slurm', job: data.jobs[0] },
          },
        ];
      return original(path, ...args);
    });
    await render(`/?demo=true#/${url()}`);
    expect(container.querySelector('main')?.classList.contains(`page-${page}`)).toBe(true);
    check();
    expect(vi.mocked(api).mock.calls.every(([, body]) => body === undefined)).toBe(true);
  });
}

it('switches from resources to overview through the hash store', async () => {
  await render('/?demo=true#/resources');
  expect(container.querySelector('main.page-resources')).not.toBeNull();
  await act(async () => {
    window.location.hash = '#/overview';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(container.querySelector('main.page-overview')).not.toBeNull();
  expect(container.querySelector('h1')?.textContent).toBe(t('nav.overview'));
});

it.each([
  ['clusters', '#/resources'],
  ['nodes', '#/resources?tab=nodes'],
  ['marketplace', '#/toolbox?tab=market'],
])('uses the shared alias map for plugin navigate(%s)', async (alias, hash) => {
  const id = `example-routing-${alias}`;
  registerWebPlugin({
    id,
    pages: [
      {
        id,
        label: 'Example routing',
        icon: Puzzle,
        render: (props) => (
          <button id="plugin-navigate" onClick={() => props.navigate(alias)}>
            Go
          </button>
        ),
      },
    ],
  });
  await render(`/?demo=true#/${id}`);
  await act(async () => {
    container.querySelector<HTMLButtonElement>('#plugin-navigate')!.click();
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(window.location.hash).toBe(hash);
  expect(
    container.querySelector(`main.page-${hash.includes('toolbox') ? 'toolbox' : 'resources'}`),
  ).not.toBeNull();
});

it.each(['jobs?state=pending', 'cloud?q=box'])(
  'beside navigation stays in the displayed list and preserves history: %s',
  async (route) => {
    const media = window.matchMedia('unused');
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      ...media,
      media: query,
      matches: query === besideMedia,
    }));
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    await render(`/?demo=true#/${route}`);
    const rows = [...container.querySelectorAll<HTMLElement>('main [data-detail-key]')];
    expect(rows).toHaveLength(route.startsWith('jobs') ? 3 : 2);
    // jsdom has no layout/scroll implementation; assert the requested reveal.
    rows.forEach((row) => {
      row.scrollIntoView = vi.fn();
    });
    const shown = rows.map((row) => ({ key: row.dataset.detailKey!, id: row.dataset.detailId! }));
    if (route.startsWith('jobs')) expect(shown[2].key).toBe('array');
    await act(async () => rows[0].click());
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const length = history.length;
    const check = (index: number) => {
      expect(routeParams().get(shown[index].key)).toBe(shown[index].id);
      expect(history.length).toBe(length);
    };
    const key = async (value: string) => {
      await act(async () =>
        container
          .querySelector('.context-panel')!
          .dispatchEvent(
            new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }),
          ),
      );
    };
    check(0);
    await key('k');
    check(0);
    for (let i = 1; i < shown.length; i++) {
      await key('j');
      check(i);
      expect(rows[i].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    }
    await key('j');
    check(shown.length - 1);
    for (let i = shown.length - 2; i >= 0; i--) {
      await key('k');
      check(i);
      expect(rows[i].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    }
    container.querySelector<HTMLElement>('#detail-title')!.focus();
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', cancelable: true })),
    );
    expect(document.activeElement).toBe(container.querySelector('main .search input'));
  },
);
