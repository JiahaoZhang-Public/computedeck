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
import { recordStart } from './record';
import { jobReason } from './jobFacts';
import { exitCode, schedulerId } from './failures';
import { relativeTime } from './domain';
import { diagnosis } from './pages/JobPanel';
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
  window.sessionStorage.clear();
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
const rows = () => [...container.querySelectorAll<HTMLButtonElement>('main .job-rows .item-open')];
const runRows = () => rows().filter((row) => row.dataset.detailKey === 'array');
const tasks = () => [...container.querySelectorAll<HTMLElement>('.drawer .job-tasks .item')];
const tab = () => container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
/** A fact of the open panel, by its label. */
const fact = (label: string) =>
  [...container.querySelectorAll('.drawer .kv > div')]
    .find((row) => row.querySelector('dt')?.textContent === label)
    ?.querySelector('dd');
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

it('keeps the request when the menu link of the open page is pressed again', async () => {
  vi.useRealTimers();
  const fields = () =>
    [...container.querySelectorAll<HTMLInputElement>('.plan-form input')].map(({ value }) => value);
  const again = () =>
    act(async () => {
      const arrived = new Promise((done) => {
        window.addEventListener('hashchange', done, { once: true });
      });
      container.querySelector<HTMLAnchorElement>('.sidebar a[href="#/plan"]')!.click();
      await arrived;
    });
  await render('/?demo=true#/plan');
  expect(fields()).toEqual(['1', '8']);
  await again();
  expect(fields()).toEqual(['1', '8']);
  const [gpus, hours] = container.querySelectorAll<HTMLInputElement>('.plan-form input');
  await input(gpus, '4');
  await input(hours, '2');
  await again();
  expect(fields()).toEqual(['4', '2']);
  expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0 });
});

it('keeps invalid values of a link in the fields, with no answer', async () => {
  await render('/#/plan?gpus=Infinity&hours=-2');
  const numbers = container.querySelectorAll<HTMLInputElement>('.plan-form input');
  // What the link says stays in the field, with what may stand there.
  expect(numbers[0].value).toBe('Infinity');
  expect(numbers[1].value).toBe('-2');
  expect([...container.querySelectorAll('.plan-invalid')].map((line) => line.textContent)).toEqual([
    t('plan.invalid.gpus'),
    t('plan.invalid.hours'),
  ]);
  expect(container.querySelector('.plan-answer')).toBeNull();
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
  const row = `.item [data-detail-id="${data.instances[0].id}"]`;
  await act(async () => container.querySelector<HTMLElement>(row)!.click());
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
  const dialog = container.querySelector('[role="dialog"]')!;
  const driver = data.sources.find((source) => source.id === failed.source_id)!.driver;
  // What happened leads and one line of advice follows, without headings of their own.
  const told = diagnosis(failed, driver);
  expect(dialog.querySelector('.pane-answer')?.textContent).toBe(told.answer);
  expect(dialog.querySelector('.job-advice')?.textContent!.replaceAll('\u00a0', ' ')).toBe(
    told.advice,
  );
  expect(dialog.textContent).not.toContain('What happened');
  expect(dialog.textContent).not.toContain('Next step');
  // The scheduler's codes are in Details; its id heads the pane, not the title.
  expect(fact(t('jobs.col.exitCode'))?.textContent ?? null).toBe(exitCode(failed).text);
  expect(dialog.querySelector('.drawer-header code')).toBeNull();
  expect(dialog.querySelector('.job-id')!.textContent).toBe(
    t('job.idShort', { id: schedulerId(failed)! }),
  );
});

it('folds the example sweep into one failed row and marks it for a linked task', async () => {
  const sweep = data.recent_failures!.filter((job) => job.name === 'train-sweep');
  const others = data.recent_failures!.filter((job) => job.name !== 'train-sweep');
  // One task was killed by a signal; the other 59 exited 1 and are one cause.
  const same = sweep.filter((job) => job.exit_code === '1:0');
  expect([sweep.length, same.length, others.length]).toEqual([60, 59, 2]);
  await render('/?demo=true#/jobs?state=failed');
  expect(rows()).toHaveLength(others.length + 1);
  const [run] = runRows();
  const name = run.querySelector('.item-name strong')!;
  expect(name.textContent).toBe(
    `train-sweep\u00a0· ${t('jobs.run.tasks', { count: sweep.length })}`,
  );
  expect(run.querySelector('.item-name small')!.textContent).toContain('alice');
  // The tab counts rows; that two logins provide no failure records is said above the list.
  expect(tab()).toBe(`${t('jobs.tab.failed')}${others.length + 1}`);
  // A link to a task inside the run opens that task, and the run's row is the one marked.
  const linked = same[30];
  await act(async () => setRouteParams({ failure: linked.id }));
  expect(container.querySelector('[role="dialog"] #detail-title')?.textContent).toContain(
    linked.name,
  );
  expect(run.getAttribute('aria-current')).toBe('true');
  await act(async () => run.click());
  expect(routeParams().get('array')).toBe(`${sweep[0].cluster_id}:${sweep[0].array_id}`);
  expect(
    [...container.querySelectorAll('.drawer .job-tasks summary strong')].map((n) => n.textContent),
  ).toEqual([t('cause.count.error', { count: 59 }), t('cause.count.node', { count: 1 })]);
});

it('says why a queued job waits, with the scheduler code in Details', async () => {
  const job = data.jobs.find((item) => item.state === 'PENDING' && item.reason)!;
  await render(`/?demo=true#/jobs?job=${encodeURIComponent(job.id)}`);
  const dialog = container.querySelector('[role="dialog"]')!;
  const driver = data.sources.find((source) => source.id === job.source_id)!.driver;
  const head = dialog.querySelector('.pane-head')!;
  expect(head.textContent).toContain(jobReason(job, driver)!.label);
  expect(head.textContent).not.toContain(job.reason);
  expect(dialog.querySelector('.drawer-header code')).toBeNull();
  expect(fact(t('job.reasonCode'))!.textContent).toContain(job.reason);
  expect(dialog.textContent).not.toContain('Pending reason');
});

it('uses the same deduplicated job record in the list and detail', async () => {
  const job = data.jobs[0];
  data = { ...data, jobs: [...data.jobs, { ...job, name: 'Current observation' }] };
  await render(`/?demo=true#/jobs?job=${encodeURIComponent(job.id)}`);
  expect(container.querySelector('#detail-title')?.textContent).toBe('Current observation');
});

it.each(['en', 'zh-CN'] as const)(
  'opens a run from its one row and lists a few tasks at first in %s',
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
      recent_failures: [],
    });
    await render('/?demo=true#/jobs');
    expect(rows()).toHaveLength(1);
    const push = vi.spyOn(window.history, 'pushState');
    // A button: the browser presses it on Enter and Space.
    expect(rows()[0].tagName).toBe('BUTTON');
    await act(async () => rows()[0].click());
    expect(routeParams().get('array')).toBe(`${example.cluster_id}:48300`);
    expect(routeParams().get('job')).toBeNull();
    expect(push).toHaveBeenCalledTimes(1);
    expect(tasks()).toHaveLength(8);
    // A task is its index and its node; what the run's row says is not said again.
    for (const task of tasks()) {
      expect(task.querySelector('button')!.tabIndex).toBe(0);
      expect(task.textContent).not.toContain(example.name);
      expect(task.textContent).not.toContain(example.gpu_type);
    }
    expect(tasks()[0].querySelector('strong')!.textContent).toBe(t('job.taskName', { task: '0' }));
    expect(tasks()[0].querySelector('button')!.dataset.detailId).toBe(data.jobs[0].id);

    // The button says how many it shows.
    const button = (key: 'jobs.array.showMore' | 'jobs.array.showAll') =>
      [...container.querySelectorAll<HTMLButtonElement>('.drawer button')].find(
        (item) => item.textContent === t(key, { count: 50 }),
      )!;
    await act(async () => button('jobs.array.showMore').click());
    expect(tasks()).toHaveLength(58);
    await act(async () => {
      button('jobs.array.showAll').focus();
      button('jobs.array.showAll').click();
    });
    expect(document.activeElement).toBe(container.querySelector('.array-detail'));
    expect(tasks()).toHaveLength(110);
    await act(async () => tasks()[0].querySelector('button')!.click());
    expect(routeParams().get('job')).toBe(data.jobs[0].id);
    expect(routeParams().get('array')).toBeNull();
    await act(async () => {
      window.history.back();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(routeParams().get('array')).toBe(`${example.cluster_id}:48300`);
    await act(async () => tasks()[0].querySelector('button')!.click());
    // From a task, one button leads back to its run.
    const back = [
      ...container.querySelectorAll<HTMLButtonElement>('.drawer .drawer-actions button'),
    ].filter((item) => item.textContent === t('job.allTasks', { count: 110 }));
    expect(back).toHaveLength(1);
    await act(async () => back[0].click());
    expect(routeParams().get('array')).toBe(`${example.cluster_id}:48300`);
    expect(routeParams().get('job')).toBeNull();
  },
);

it.each([
  ['slurm', '1010'],
  ['pbs', '1010[]'],
  ['lsf', '1010'],
])(
  'names a %s run alike in its row and panel, and heads the pane with its id',
  async (driver, id) => {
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
      recent_failures: [],
    });
    await render('/?demo=true#/jobs');
    const named = `${example.name} · ${t('jobs.run.tasks', { count: 2 })}`;
    expect(example.state).toBe('RUNNING');
    expect(runRows()[0].querySelector('.item-name strong')!.textContent).toBe(
      named.replace(' ·', '\u00a0·'),
    );
    expect(runRows()[0].querySelector('.item-what')!.textContent).toBe(
      t('jobs.run.on', { count: 2 }),
    );
    await act(async () => runRows()[0].click());
    expect(routeParams().get('array')).toBe(`${example.cluster_id}:${id}`);
    // The panel says how many tasks there are below its name.
    expect(container.querySelector('#detail-title')?.textContent).toBe(example.name);
    expect(container.querySelector('.job-id')!.textContent).toBe(t('job.arrayShort', { id }));
  },
);

it('restores the run panel, follows live membership, and explains a missing run', async () => {
  const example = data.jobs.find((item) => item.array_id)!;
  const arrayId = `${example.cluster_id}:${example.array_id}`;
  await render(`/?demo=true#/jobs?state=pending&q=unmatched&array=${encodeURIComponent(arrayId)}`);
  // Four run, one is paused, and the first eight of those that wait.
  expect(tasks()).toHaveLength(13);
  data = serverDashboard({ ...data, jobs: [{ ...example, name: 'Updated sweep' }] });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(tasks()).toHaveLength(1);
  // The pane is named by how many tasks it lists.
  expect(container.querySelector('.array-detail')?.getAttribute('aria-label')).toBe(
    t('jobs.array.elements', { count: 1 }),
  );
  expect(container.querySelector('.job-tasks summary')?.textContent).toBe(
    t('jobs.run.running', { count: 1 }),
  );
  expect(container.querySelector('#detail-title')?.textContent).toContain('Updated sweep');
  data = serverDashboard({ ...data, jobs: [] });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(container.querySelector('#detail-title')?.textContent).toBe(t('drawer.unavailable'));
  expect(vi.mocked(api).mock.calls.every(([, body]) => body === undefined)).toBe(true);
});

it('tells whoever asked the search where the button for a job’s end is', async () => {
  await render('/?demo=true#/jobs?state=running&remind=1');
  expect(container.textContent).toContain(t('jobs.remind', { button: t('watch.job') }));
});

it('leads to the switch instead when no job runs or waits', async () => {
  data = serverDashboard({ ...data, jobs: [], recent_failures: [] });
  await render('/?demo=true#/jobs?remind=1');
  expect(container.textContent).toContain(
    t('jobs.remindRule', { rule: t('notify.tell.finished') }),
  );
  expect(container.querySelector('a[href="#/notify?rule=finished"]')).not.toBeNull();
});

it('counts a run once in the tabs, as the list shows it in one row', async () => {
  const example = data.jobs.find((item) => item.array_id)!;
  const tasks = (state: (index: number) => string) =>
    serverDashboard({
      ...data,
      sources: data.sources.filter((item) => item.id === example.source_id),
      jobs: Array.from({ length: 3 }, (_, index) => ({
        ...example,
        id: `${example.cluster_id}:48300_${index}`,
        state: state(index),
      })),
      recent_failures: [],
    });
  data = tasks(() => 'PENDING');
  await render('/?demo=true#/jobs?state=pending');
  expect(rows()).toHaveLength(1);
  expect(tab()).toBe(`${t('status.PENDING')}1`);
  // For queued jobs the heading says how many GPUs they ask for.
  expect(container.querySelector('.job-rows h2')?.textContent).toBe(
    t('jobs.gpusAsked', { count: 3 * example.gpu_count! }),
  );
  // With some of its tasks running the run stands there, one row that says both.
  data = tasks((index) => (index === 2 ? 'PENDING' : 'RUNNING'));
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  // The task that still waits is listed under the queued ones, whose tab counts that row.
  expect(rows()).toHaveLength(1);
  expect(tab()).toBe(`${t('status.PENDING')}1`);
  expect(container.querySelector('.job-rows h3')?.textContent).toBe(t('jobs.group.alsoQueued'));
  // A search that finds only that one does not say as well that nothing matches.
  await act(async () => setRouteParams({ q: '48300' }));
  expect(rows()).toHaveLength(1);
  expect(container.querySelector('.empty')).toBeNull();
  await act(async () => setRouteParams({ q: null }));
  await act(async () => setRouteParams({ state: 'running' }));
  expect(runRows()).toHaveLength(1);
  expect(runRows()[0].querySelector('.item-what')!.textContent).toBe(
    `${t('jobs.run.on', { count: 2 })} · ${t('jobs.run.queued', { count: 1 })}`,
  );
  expect(tab()).toBe(`${t('status.RUNNING')}1`);
});

it('steps through every job of the page once, not only the card it was opened from', async () => {
  await render('/?demo=true#/jobs');
  const ids = new Set(rows().map((row) => row.dataset.detailId));
  await act(async () => rows()[0].click());
  await act(async () => vi.dynamicImportSettled());
  const count = () => container.querySelector('.stepper .result-count')!.textContent;
  // Failed rows that fold repeats stand for each of them.
  const folded = rows().flatMap((row) => JSON.parse(row.dataset.detailMembers ?? '[]').slice(1));
  expect(count()).toBe(t('step.position', { at: 1, total: ids.size + folded.length }));
});

it('closes the view dialog on Back and stays on the page', async () => {
  await render('/?demo=true#/jobs?state=running');
  await act(async () =>
    container.querySelector<HTMLButtonElement>('.jobs-find .icon-button')!.click(),
  );
  await act(async () => vi.dynamicImportSettled());
  const save = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === t('views.save'),
  )!;
  await act(async () => save.click());
  expect(document.querySelector('#view-name')).not.toBeNull();
  await act(async () => {
    window.history.back();
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(document.querySelector('#view-name')).toBeNull();
  expect(routeParams().get('state')).toBe('running');
});

it('keeps the Paused tab under a filter that leaves no paused job, and says the count', async () => {
  // A paused job of its own: the example's paused task stands in its run, with what runs.
  const paused = data.jobs.find((item) => item.state === 'SUSPENDED')!;
  data = serverDashboard({
    ...data,
    jobs: data.jobs.map((item) =>
      item === paused ? { ...item, array_id: null, array_index: null } : item,
    ),
  });
  await render('/?demo=true#/jobs?q=vit-pretrain');
  const tabs = [...container.querySelectorAll('[role="tab"]')].map((item) => item.textContent);
  // Zero is what matches: the tabs keep their width, and the search box beside them its place.
  expect(tabs).toContain(`${t('jobs.tab.paused')}0`);
  expect(container.querySelector('main [role="status"].sr-only')?.textContent).toBe(
    t('jobs.count', { count: 1 }),
  );
  await input(container.querySelector<HTMLInputElement>('.search input')!, 'zzzz');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  // Once typing pauses the line says what History has of it.
  expect(container.querySelector('main [role="status"].sr-only')?.textContent).toBe(
    t('search.notInHistory', { date: recordStart(data.record_since)! }),
  );
});

it('names every row and never shows a time without saying what it is', async () => {
  await render('/?demo=true#/jobs');
  expect(runRows().length).toBeGreaterThan(0);
  expect(rows().length).toBeGreaterThan(runRows().length);
  for (const row of rows()) {
    expect(row.querySelector('.item-name strong')?.textContent).toBeTruthy();
    const time = row.querySelector('.item-end')?.textContent;
    if (time) expect(time).toMatch(/ago|ends by|time limit|so far|starts|queued/i);
  }
});

it('says why a queued task waits, and marks what a silent login last reported as old', async () => {
  const example = data.jobs.find((item) => item.array_id)!;
  const pending = {
    ...example,
    id: `${example.cluster_id}:48300_31`,
    array_index: '31',
    state: 'PENDING',
    gpu_count: null,
    node: null,
    reason: 'Resources',
  };
  const link = `/?demo=true#/jobs?array=${encodeURIComponent(`${example.cluster_id}:${example.array_id}`)}`;
  data = serverDashboard({ ...data, jobs: [example, pending], recent_failures: [] });
  await render(link);
  expect(tasks()).toHaveLength(2);
  const part = (task: HTMLElement, name: string) =>
    task.querySelector(`.item-${name}`)?.textContent ?? '';
  expect(tasks()[0].querySelector('small')!.textContent).toBe(example.node);
  // The reason all queued tasks share is above them: no row says it again.
  const reason = jobReason(pending, 'slurm')!;
  expect(reason.label).toBe(t('job.short.resources'));
  expect(tasks()[1].querySelector('.item-what')).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(container);
  const held = { ...pending, id: `${pending.id}2`, array_index: '312', reason: 'JobHeldUser' };
  data = serverDashboard({ ...data, jobs: [example, pending, held] });
  await render(link);
  // Where they differ each has its own, short: no raw code, no sentence.
  expect(part(tasks()[1], 'what')).toBe(reason.label);
  expect(part(tasks()[2], 'what')).toBe(jobReason(held, 'slurm')!.label);
  expect(tasks()[1].textContent).not.toContain(reason.next);
  data = serverDashboard({ ...data, jobs: [example, pending] });
  await act(async () => root.unmount());
  root = createRoot(container);
  data = serverDashboard({
    ...data,
    sources: data.sources.map((item) =>
      item.id === example.source_id ? { ...item, stale: true } : item,
    ),
  });
  await render(link);
  const time = relativeTime(example.observed_at);
  expect(part(tasks()[0], 'end')).toBe(t('jobs.runningAgo', { time }));
  expect(part(tasks()[1], 'end')).toBe(t('jobs.queuedAgo', { time }));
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
    await render('/?demo=true#/activity');
    const row = container.querySelector<HTMLButtonElement>('.activity-job')!;
    expect(row).not.toBeNull();
    await act(async () => row.click());
    expect(routeParams().get('event')).toBe('77');
    const drawer = container.querySelector('[role="dialog"]')!;
    expect(drawer.textContent).toContain(failed.name);
    // A record of the past draws no use as of now.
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
  const row = rows().find((item) => item.textContent?.includes(failure.name))!;
  expect(row).toBeDefined();
  await act(async () => row.click());
  expect(routeParams().get('failure')).toBe(failure.id);
  // The command is shown as a row; its copy action sits at the row's end.
  const button = container.querySelector<HTMLButtonElement>(
    `.drawer .command button[aria-label="${t('job.command.copy', { what: t('job.command.accounting') })}"]`,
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
      const answer = drawer.querySelector('.pane-answer')!;
      expect(answer.textContent).toBe(t('job.outcomeUnknown'));
      // Not knowing how it ended is not a failure: nothing marks it as one.
      expect(answer.classList.contains('failed')).toBe(false);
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
  await act(async () => rows()[0].click());
  expect(routeParams().get('job')).toBe(live.id);
  expect(routeParams().get('failure')).toBeNull();
  expect(container.querySelector('#detail-title')?.textContent).toBe(live.name);
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(t('job.updated'));
});

it('announces that copying submit flags submitted nothing', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await render('/#/plan');
  await act(async () => container.querySelector<HTMLButtonElement>('.plan-submit button')!.click());
  expect(writeText).toHaveBeenCalledOnce();
  // One login of the answer's cluster is connected, so there is no one to name.
  expect(container.textContent).toContain(t('plan.submit.copied', { name: '' }));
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
      expect(container.querySelector<HTMLSelectElement>('main .jobs-find select')?.value).toBe(
        data.jobs[0].cluster_id,
      ),
  ],
  [
    'app provider',
    () => `jobs?provider=${data.jobs[0].cluster_id}`,
    'jobs',
    () =>
      expect(container.querySelector<HTMLSelectElement>('main .jobs-find select')?.value).toBe(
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
    () => expect(container.querySelector('.job-tasks .item')).not.toBeNull(),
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
      expect(
        container.querySelector<HTMLSelectElement>(
          `main select[aria-label="${t('activity.range')}"]`,
        )?.value,
      ).toBe('7d');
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
  ['Cloud use unknown', () => 'cloud?use=unknown', 'cloud', () => selected(t('cloud.notMeasured'))],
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
      expect(container.querySelectorAll('.installed .item')).toHaveLength(1);
    },
  ],
  [
    'Marketplace market-q',
    () => 'toolbox?tab=market&market-q=example-1',
    'toolbox',
    () => {
      selected(t('toolbox.market'));
      searchValue('example-1');
      expect(container.querySelectorAll('.market .item')).toHaveLength(1);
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

it.each(['jobs?state=running', 'cloud?q=box'])(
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
    expect(rows).toHaveLength(route.startsWith('jobs') ? 5 : 2);
    // jsdom has no layout/scroll implementation; assert the requested reveal.
    rows.forEach((row) => {
      row.scrollIntoView = vi.fn();
    });
    const shown = rows.map((row) => ({ key: row.dataset.detailKey!, id: row.dataset.detailId! }));
    // A run is one step, like any other row.
    if (route.startsWith('jobs'))
      expect(shown.map((row) => row.key).sort()).toEqual(['array', 'job', 'job', 'job', 'job']);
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

it('steps through the rows History lists, not those folded away in a batch', async () => {
  const [first, second] = data.recent_failures!;
  const told = (job: typeof first, id: number): DeckEvent => ({
    id,
    type: 'job.failed',
    at: new Date().toISOString(),
    source_id: job.source_id,
    data: { driver: 'slurm', outcome: 'failed', job },
  });
  // A batch, closed, and one job of its own.
  const batch: DeckEvent = {
    ...told(second, 3),
    group: {
      count: 2,
      ids: [3, 2],
      events: [told(second, 3), told(second, 2)],
      names: [{ name: 'sweep', count: 2 }],
      outcomes: { failed: 2 },
      first_at: new Date().toISOString(),
      last_at: new Date().toISOString(),
    },
  };
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, ...args) =>
    path.startsWith('/events') ? [batch, told(first, 1)] : original(path, ...args),
  );
  await render('/?demo=true#/activity');
  await act(async () => vi.dynamicImportSettled());
  const open = () =>
    [...container.querySelectorAll<HTMLElement>('main button.activity-job')].filter(
      (row) => !row.closest('details:not([open])'),
    );
  expect(container.querySelectorAll('main button.activity-job')).toHaveLength(3);
  expect(open()).toHaveLength(1);
  await act(async () => open()[0].click());
  await act(async () => vi.dynamicImportSettled());
  // One row can be seen, so there is nothing to page through.
  expect(container.querySelector('.stepper')).toBeNull();
});

it('finds a job by its number as a row writes it', async () => {
  await render('/?demo=true#/jobs?q=%2348211');
  expect(rows().map((row) => row.dataset.detailId)).toEqual(['example:cluster-b:48211']);
  expect(container.querySelector('.item-name small')!.textContent).toMatch(/ · #48211$/);
});

it('asks History for what no current job answers, and leads there with the search', async () => {
  const ended = {
    id: 1,
    type: 'job.finished',
    at: '2026-10-19T09:00:00Z',
    data: { outcome: 'failed', job: { id: 'example:cluster-a:47984', name: 'vision / baseline' } },
  };
  let late = () => {};
  const base = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, ...rest) => {
    if (!path.startsWith('/events')) return base(path, ...rest);
    if (path.includes('q=47984&')) return [ended];
    // The answer for what was typed first comes after the next word.
    if (path.includes('q=first&')) return new Promise((done) => (late = () => done([ended])));
    return [];
  });
  await render('/?demo=true#/jobs?q=first');
  await act(() => vi.advanceTimersByTimeAsync(300));
  const search = container.querySelector<HTMLInputElement>('main .search input')!;
  const empty = () => container.querySelector('main .empty')!;
  await input(search, 'second');
  await act(async () => late());
  expect(empty().textContent).not.toContain(t('jobs.search.showHistory'));
  await input(search, '#47984');
  await act(() => vi.advanceTimersByTimeAsync(300));
  const link = empty().querySelector('a')!;
  expect(link.textContent).toBe(t('jobs.search.showHistory'));
  expect(link.getAttribute('href')).toBe('#/activity?range=30d&q=47984');
});
