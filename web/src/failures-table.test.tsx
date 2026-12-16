// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from './i18n';
import { jobTime } from './jobFacts';
import { statusLabel } from './labels';
import { FailuresTable } from './pages/shared';
import type { FailedJob, Job } from './types';
import { setRouteParams } from './useRouteParam';

/** A failed run of `train` on cluster-a that exited 1, `minute` minutes past ten. */
const failed = (id: number, minute: number, extra: Partial<FailedJob> = {}): FailedJob => ({
  id: `cluster-a:${id}`,
  source_id: 'cluster-a-alice',
  cluster_id: 'cluster-a',
  name: 'train',
  user: 'alice',
  account: '',
  partition: 'gpu',
  qos: 'normal',
  state: 'FAILED',
  gpu_count: 1,
  gpu_type: null,
  cpu_count: 1,
  node: null,
  elapsed: '00:10:00',
  reason: null,
  gpu_utilization: null,
  cpu_utilization: null,
  memory_utilization: null,
  observed_at: null,
  end: `2026-01-05T10:${String(minute).padStart(2, '0')}:00Z`,
  exit_code: '1:0',
  exit_status: 1,
  exit_signal: 0,
  ...extra,
});
const other = failed(9, 50, { name: 'eval', state: 'TIMEOUT', exit_code: '0:0', exit_status: 0 });
// The service lists the newest first; the group stands where its first failure stood.
const jobs = [other, failed(1, 40), failed(2, 30), failed(3, 20)];

let container: HTMLDivElement;
let root: Root;
const opened: Job[] = [];
const rows = () => [...container.querySelectorAll<HTMLTableRowElement>('tbody tr')];
const cells = (row: HTMLTableRowElement) => [...row.cells].map((cell) => cell.textContent);
const render = (list = jobs) =>
  act(async () =>
    root.render(<FailuresTable jobs={list} groups={[]} onOpen={(job) => opened.push(job)} />),
  );
const enter = (row: HTMLElement) =>
  act(async () => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-05T11:00:00Z'));
  window.history.replaceState(null, '', '/#/jobs?state=failed');
  opened.length = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  setLocale('en');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(['en', 'zh-CN'] as const)('repeated failures in the table in %s', (locale) => {
  beforeEach(() => setLocale(locale));

  it('reads one cause as one row and leaves a cause seen once as it was', async () => {
    await render();
    const [single, group] = rows();
    expect(rows()).toHaveLength(2);
    // The ordinary row opens its job and is a step of the pane's J and K.
    expect(single.dataset.detailKey).toBe('failure');
    expect(single.dataset.detailId).toBe(other.id);
    expect(single.hasAttribute('aria-expanded')).toBe(false);
    expect(cells(single)).toEqual([
      'eval',
      'alice',
      'cluster-a',
      'normal',
      statusLabel('TIMEOUT'),
      '0:0',
      t('time.minutesAgo', { count: 10 }),
    ]);
    // The group: the name and how many, then the result, exit code and latest end they share.
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(group.dataset.detailKey).toBeUndefined();
    expect(group.tabIndex).toBe(0);
    expect(cells(group)).toEqual([
      `train${t('jobs.failures.times', { count: 3 })}`,
      'alice',
      'cluster-a',
      'normal',
      statusLabel('FAILED'),
      t('failure.exit', { status: 1 }),
      t('time.minutesAgo', { count: 20 }),
    ]);
    expect(group.querySelector('.count')!.getAttribute('title')).toBe(
      t('jobs.failures.same', { count: 3 }),
    );
    expect(group.cells[5].title).toBe('1:0');
    // The tooltip of the end is the whole period.
    expect(group.cells[6].title).toBe(
      t('event.between', {
        start: jobTime('2026-01-05T10:20:00Z'),
        end: jobTime('2026-01-05T10:40:00Z'),
      }),
    );
  });

  it('opens a group with a click or Enter and each member in the job pane', async () => {
    await render();
    await act(async () => rows()[1].click());
    expect(rows()[1].getAttribute('aria-expanded')).toBe('true');
    const members = rows().slice(2);
    expect(members.map((row) => row.dataset.detailId)).toEqual(jobs.slice(1).map((job) => job.id));
    // A member is its scheduler id and its end; what the group's row says is not said again.
    expect(cells(members[0])).toEqual([
      '1',
      '',
      '',
      '',
      '',
      '',
      t('time.minutesAgo', { count: 20 }),
    ]);
    expect(members.every((row) => row.dataset.detailKey === 'failure' && row.tabIndex === 0)).toBe(
      true,
    );
    expect(members[0].querySelectorAll('td.no-value')).toHaveLength(5);
    await enter(members[1]);
    await act(async () => members[2].click());
    expect(opened).toEqual([jobs[2], jobs[3]]);
    // Enter on the group's own row folds it again; it never opens a pane.
    await enter(rows()[1]);
    expect(rows()).toHaveLength(2);
    expect(opened).toHaveLength(2);
  });

  it('names the user and queue of a member only where the group mixes them', async () => {
    await render([failed(1, 40), failed(2, 30, { user: 'bob' }), failed(3, 20, { qos: null })]);
    expect(cells(rows()[0]).slice(1, 4)).toEqual([
      t('jobs.array.mixed'),
      'cluster-a',
      t('jobs.array.mixed'),
    ]);
    await act(async () => rows()[0].click());
    expect(
      rows()
        .slice(1)
        .map((row) => cells(row).slice(1, 4)),
    ).toEqual([
      ['alice', '', 'normal'],
      ['bob', '', 'normal'],
      ['alice', '', '—'],
    ]);
  });

  it('opens the folded group that holds the linked failure and marks its row', async () => {
    setRouteParams({ failure: jobs[2].id });
    await render();
    expect(rows()).toHaveLength(5);
    expect(rows()[1].getAttribute('aria-expanded')).toBe('true');
    const selected = () =>
      [...container.querySelectorAll<HTMLElement>('tr.selected')].map(
        (row) => row.dataset.detailId,
      );
    expect(selected()).toEqual([jobs[2].id]);
    // Closing the pane leaves the group open, so focus can return to the row.
    await act(async () => setRouteParams({ failure: null }));
    expect(rows()).toHaveLength(5);
    expect(selected()).toEqual([]);
    // Folded by hand it stays folded, until a link points into it again.
    await act(async () => rows()[1].click());
    expect(rows()).toHaveLength(2);
    await act(async () => setRouteParams({ failure: other.id }));
    expect(rows()).toHaveLength(2);
    expect(selected()).toEqual([other.id]);
    await act(async () => setRouteParams({ failure: jobs[3].id }));
    expect(rows()).toHaveLength(5);
    expect(selected()).toEqual([jobs[3].id]);
  });
});
