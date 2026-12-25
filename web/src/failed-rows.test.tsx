// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failuresByName } from './failures';
import { setLocale, t } from './i18n';
import { FailedRow } from './pages/JobRows';
import { List } from './ui/board';
import type { FailedJob, Job } from './types';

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
  gpu_type: 'A100 80GB',
  cpu_count: 1,
  node: 'a-gpu-01',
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

let container: HTMLDivElement;
let root: Root;
const opened: (Job | string)[] = [];
const render = (jobs: FailedJob[], selected = false) =>
  act(async () =>
    root.render(
      <List>
        {failuresByName(jobs).map((same) => (
          <FailedRow
            key={same[0].id}
            jobs={same}
            lens={{ groups: [], owner: (job) => (job.user === 'alice' ? null : job.user) }}
            selected={selected}
            onOpen={(job) => opened.push(job)}
            onOpenArray={(id) => opened.push(id)}
          />
        ))}
      </List>,
    ),
  );
const rows = () => [...container.querySelectorAll<HTMLButtonElement>('button.item-open')];
const part = (row: Element, name: string) => row.querySelector(`.item-${name}`)!.textContent;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-05T11:00:00Z'));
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

describe.each(['en', 'zh-CN'] as const)('failed rows in %s', (locale) => {
  beforeEach(() => setLocale(locale));

  it('folds a name that failed again into one row of words, which opens the latest', async () => {
    await render([failed(1, 20), failed(2, 40), failed(3, 30)]);
    const [row] = rows();
    expect(rows()).toHaveLength(1);
    expect(part(row, 'name')).toContain(`train\u00a0· ${t('jobs.run.times', { count: 3 })}`);
    // Words for the cause, no codes, and a time that says it is a time ago.
    expect(part(row, 'what')).toBe(t('cause.error'));
    expect(part(row, 'end')).toBe(t('time.minutesAgo', { count: 20 }));
    // The panel steps through the failures the row stands for.
    expect(row.dataset.detailKey).toBe('failure');
    expect(row.dataset.detailId).toBe('cluster-a:2');
    expect(JSON.parse(row.dataset.detailMembers!)).toEqual([
      'cluster-a:2',
      'cluster-a:3',
      'cluster-a:1',
    ]);
    expect(row.tabIndex).toBe(0);
    await act(async () => row.click());
    expect((opened[0] as Job).id).toBe('cluster-a:2');
  });

  it('makes a run of tasks one row that counts its causes and opens the run', async () => {
    const task = (index: number, extra: Partial<FailedJob> = {}) =>
      failed(index, index, { id: `cluster-a:900_${index}`, array_id: '900', ...extra });
    await render([task(1), task(2), task(3, { state: 'NODE_FAIL' })]);
    const [row] = rows();
    expect(part(row, 'name')).toContain(`train\u00a0· ${t('jobs.run.tasks', { count: 3 })}`);
    expect(part(row, 'name')).toContain(t('jobs.gpuEach', { gpus: 1, model: 'A100' }));
    expect(part(row, 'what')).toBe(
      `${t('cause.count.error', { count: 2 })} · ${t('cause.count.node', { count: 1 })}`,
    );
    expect(row.dataset.detailKey).toBe('array');
    expect(row.dataset.detailId).toBe('cluster-a:900');
    await act(async () => row.click());
    expect(opened).toEqual(['cluster-a:900']);
  });

  it('keeps another name, cluster or array apart and names only other users', async () => {
    await render([
      failed(1, 10),
      failed(2, 11, { name: 'eval', user: 'bob' }),
      failed(3, 12, { cluster_id: 'cluster-b', id: 'cluster-b:3' }),
      failed(4, 13, { array_id: '901', id: 'cluster-a:901_4' }),
    ]);
    expect(rows()).toHaveLength(4);
    const users = rows().map((row) => part(row, 'name')!.includes('bob'));
    expect(users.filter(Boolean)).toHaveLength(1);
    expect(container.textContent).not.toContain('alice');
  });

  it('marks the row of the open panel and shows a time without a zone as written', async () => {
    await render([failed(1, 10, { end: '2026-01-05T09:30:00' })], true);
    const [row] = rows();
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.querySelector('.item-end span')!.textContent).toBe('01-05 09:30');
  });
});
