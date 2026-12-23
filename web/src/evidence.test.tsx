// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { CopyContext } from './copy';
import { memoryFigure } from './evidence';
import { setLocale, t } from './i18n';
import { JobDetail } from './pages/Details';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { Job, JobEvidence } from './types';

vi.mock('./api', () => ({ api: vi.fn() }));
const request = vi.mocked(api);
const copy = vi.fn(async () => {});
let container: HTMLDivElement;
let root: Root;

const data = serverDemo();
const failed = data.recent_failures!.find((job) => job.state === 'OUT_OF_MEMORY')!;
const running = data.jobs.find((job) => job.state === 'RUNNING')!;
const found: JobEvidence = {
  log: {
    text: '<img src=x onerror=alert(1)>\nCUDA out of memory',
    path: '/work/o.log',
    truncated: true,
  },
  log_reason: null,
  memory: { requested_mb: 65536, peak_mb: 65126, basis: 'job' },
  memory_reason: null,
  observed_at: '2026-01-05T10:00:00+00:00',
};

function context(changes: Partial<Ctx> = {}): Ctx {
  return {
    data,
    demo: false,
    readOnly: false,
    groups: [],
    nodes: [],
    tools: [],
    copy,
    ...changes,
  } as unknown as Ctx;
}
async function render(job: Job, ctx = context()) {
  await act(async () =>
    root.render(
      <CopyContext value={copy}>
        <JobDetail job={job} ctx={ctx} />
      </CopyContext>,
    ),
  );
}
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((item) => item.textContent === text);
const status = () => container.querySelector('[role="status"]')!.textContent;
const figures = () => container.querySelector('.figures')!.textContent;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setLocale('en');
  request.mockReset();
  copy.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each(['en', 'zh-CN'] as const)(
  'reads a failed job only on click, shows its output as text and keeps focus in %s',
  async (language) => {
    setLocale(language);
    let reply!: (value: JobEvidence) => void;
    request.mockImplementation(() => new Promise((done) => (reply = done as typeof reply)));
    await render(failed);
    expect(request).not.toHaveBeenCalled();
    expect(figures()).toContain(`${t('evidence.peak')}—`);
    const show = button(t('evidence.show'))!;
    show.focus();
    await act(async () => show.click());
    await act(async () => show.click());
    expect(request).toHaveBeenCalledExactlyOnceWith('/jobs/inspect', {
      source_id: failed.source_id,
      job_id: failed.id,
    });
    expect(status()).toBe(t('evidence.loading'));
    expect(show.getAttribute('aria-disabled')).toBe('true');
    await act(async () => reply(found));
    expect(document.activeElement).toBe(show);
    expect(status()).toBe(t('evidence.shown'));
    const output = container.querySelector('pre')!;
    expect(output.textContent).toBe(found.log!.text);
    expect(output.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(t('evidence.truncated'));
    expect(figures()).toContain(t('evidence.ofRequested', { peak: '63.6 GB', requested: '64 GB' }));
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`[aria-label="${t('evidence.copy')}"]`)!.click(),
    );
    expect(copy).toHaveBeenCalledWith(found.log!.text);
  },
);

it('says why output and memory are missing, one sentence for one cause', async () => {
  request.mockResolvedValue({
    ...found,
    log: null,
    log_reason: 'unreachable',
    memory: null,
    memory_reason: 'unreachable',
  });
  await render(failed);
  await act(async () => button(t('evidence.show'))!.click());
  expect(status()).toBe(t('evidence.reason.unreachable'));
  expect(figures()).toContain(`${t('evidence.peak')}—`);
  request.mockRejectedValue(new Error('offline'));
  await act(async () => button(t('evidence.again'))!.click());
  expect(status()).toBe('offline');
});

it('drops the reply for a job that is no longer shown', async () => {
  let reply!: (value: JobEvidence) => void;
  request.mockImplementation(() => new Promise((done) => (reply = done as typeof reply)));
  await render(failed);
  await act(async () => button(t('evidence.show'))!.click());
  await render(running);
  await act(async () => reply(found));
  expect(container.querySelector('pre')).toBeNull();
  expect(button(t('evidence.show'))).toBeDefined();
});

it('reads example data by GET and leaves memory alone for a running job', async () => {
  request.mockResolvedValue({ ...found, memory: null, memory_reason: 'still_running' });
  await render(running, context({ demo: true }));
  await act(async () => button(t('evidence.show'))!.click());
  expect(request.mock.calls[0][0]).toContain('/jobs/inspect?demo=true&source_id=');
  expect(request.mock.calls[0]).toHaveLength(1);
  expect(status()).toBe(t('evidence.shown'));
  expect(figures()).not.toContain(t('evidence.peak'));
});

it('offers no output for a queued job or in a read-only view', async () => {
  await render(data.jobs.find((job) => job.state === 'PENDING')!);
  expect(button(t('evidence.show'))).toBeUndefined();
  await render(failed, context({ readOnly: true }));
  expect(button(t('evidence.show'))).toBeUndefined();
});

it('does not compare one task’s peak with the whole job’s request', () => {
  const figure = (memory: JobEvidence['memory']) => memoryFigure({ ...found, memory });
  expect(figure({ requested_mb: 65536, peak_mb: 512, basis: 'task' })).toMatchObject({
    value: '512 MB',
    tag: t('evidence.perTask', { requested: '64 GB' }),
  });
  expect(figure({ requested_mb: null, peak_mb: 512, basis: 'job' })).toMatchObject({
    tag: t('evidence.oneTask'),
  });
  expect(figure({ requested_mb: 1024, peak_mb: null, basis: 'job' })).toMatchObject({
    value: '—',
    tag: t('evidence.requested', { requested: '1 GB' }),
  });
  expect(figure(null)).toMatchObject({ value: '—', tag: false });
});
