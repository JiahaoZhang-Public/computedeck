// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { CopyContext } from './copy';
import { findError, lastCheckpoint, memoryUse } from './evidence';
import { setLocale, t } from './i18n';
import { ArrayDetail, JobDetail } from './pages/Details';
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
    text: '<img src=x onerror=alert(1)>\nCUDA out of memory\nshutting down',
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
      // Strict mode runs effects twice: the log must still be read once.
      <StrictMode>
        <CopyContext value={copy}>
          <JobDetail job={job} ctx={ctx} />
        </CopyContext>
      </StrictMode>,
    ),
  );
}
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((item) => item.textContent === text);
const status = () => container.querySelector('[role="status"]')!.textContent;
const facts = () => container.querySelector('.job-facts')!.textContent;
const loading = () => t('evidence.loading', { cluster: failed.cluster_id });
/** A request that answers when told to. */
function held() {
  let reply!: (value: JobEvidence) => void;
  request.mockImplementation(() => new Promise((done) => (reply = done as typeof reply)));
  return (value: JobEvidence) => act(async () => reply(value));
}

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
  'reads a failed job once on opening, shows its output as text and marks the line in %s',
  async (language) => {
    setLocale(language);
    const reply = held();
    await render(failed);
    expect(request).toHaveBeenCalledExactlyOnceWith('/jobs/inspect', {
      source_id: failed.source_id,
      job_id: failed.id,
    });
    expect(status()).toBe(loading());
    const reload = button(t('evidence.again'))!;
    expect(reload.getAttribute('aria-disabled')).toBe('true');
    reload.focus();
    await act(async () => reload.click());
    expect(request).toHaveBeenCalledOnce();
    await reply(found);
    expect(document.activeElement).toBe(reload);
    expect(status()).toBe(t('evidence.shown'));
    const output = container.querySelector('pre')!;
    expect(output.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(output.querySelector('img')).toBeNull();
    expect(output.querySelector('mark')!.textContent).toBe('CUDA out of memory\n');
    expect(container.textContent).toContain(t('evidence.truncatedRest', { keys: 'q' }));
    // The unit both figures share is said once.
    expect(facts()).toContain(t('job.memory.of', { peak: '63.6', requested: '64 GB' }));
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`[aria-label="${t('evidence.copy')}"]`)!.click(),
    );
    expect(copy).toHaveBeenCalledWith(found.log!.text);
    // A later collection renders the panel again: the cluster is not asked again.
    await render({ ...failed }, context({ data: { ...data } }));
    expect(request).toHaveBeenCalledOnce();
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
  expect(status()).toBe(t('evidence.reason.unreachable'));
  expect(facts()).toContain(`${t('job.memory')}${t('status.unknown')}`);
  request.mockRejectedValue(new Error('offline'));
  await act(async () => button(t('evidence.again'))!.click());
  expect(status()).toBe(t('evidence.failed', { reason: 'offline' }));
});

it('drops the reply for a job that is no longer shown, and reads a running one by itself', async () => {
  const late = held();
  await render(failed);
  held();
  await render(running);
  await late(found);
  expect(container.querySelector('pre')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1]).toEqual({ source_id: running.source_id, job_id: running.id });
});

it('reads example data by GET and leaves memory alone for a running job', async () => {
  request.mockResolvedValue({ ...found, memory: null, memory_reason: 'still_running' });
  await render(running, context({ demo: true }));
  // Beside who is told of its end, the panel reads the job's own log without being asked.
  const read = () => request.mock.calls.filter(([path]) => !path.startsWith('/plugins/notify'));
  expect(read()[0][0]).toContain('/jobs/inspect?demo=true&source_id=');
  expect(read()[0]).toHaveLength(1);
  expect(status()).toBe(t('evidence.shown'));
  const labels = [...container.querySelectorAll('.job-facts dt')].map((dt) => dt.textContent);
  expect(labels).not.toContain(t('job.memory'));
  // Nothing went wrong, so nothing is marked.
  expect(container.querySelector('mark')).toBeNull();
});

it('reads nothing for a queued job or in a read-only view, and says which it is', async () => {
  await render(data.jobs.find((job) => job.state === 'PENDING')!);
  expect(button(t('evidence.show'))).toBeUndefined();
  for (const job of [failed, running]) {
    await render(job, context({ readOnly: true }));
    expect(button(t('evidence.show'))).toBeUndefined();
    expect(container.textContent).toContain(t('evidence.readOnly'));
  }
  expect(request.mock.calls.filter(([path]) => path.startsWith('/jobs/'))).toEqual([]);
});

/** The command to submit a job again, with what stands above it. */
const again = () => container.querySelector<HTMLElement>('.pane-head .pane-head')!;
/** The last command there is the one to submit; the one before it logs in. */
const line = () => [...again().querySelectorAll('code')].at(-1)!.textContent;
/** Whether the command and its sentence are shown, or only their places are kept. */
const shown = () => {
  const hidden = [...again().querySelectorAll('code')].at(-1)!.style.visibility === 'hidden';
  expect([...again().querySelectorAll('button')].at(-1)!.disabled).toBe(hidden);
  return !hidden;
};
const said = () => [...again().querySelectorAll('p')].map((item) => item.textContent);

it.each([
  {
    read: 'its folder and script',
    told: { folder: '/home/alice/my vision', script: '/home/alice/my vision/jobs/train.sh' },
    command: /^cd '\/home\/alice\/my vision' && sbatch .* jobs\/train\.sh$/,
    sentence: 'job.resubmit.whole',
  },
  {
    read: 'its folder alone',
    told: { folder: '/home/alice/vision' },
    command: /^cd \/home\/alice\/vision && sbatch .* YOUR-SCRIPT\.sh$/,
    sentence: 'job.resubmit.folder',
  },
  { read: 'neither', told: {}, command: /^sbatch .* YOUR-SCRIPT\.sh$/, sentence: 'job.resubmit' },
] as const)(
  'writes the command to submit again once $read is read',
  async ({ told, command, sentence }) => {
    const reply = held();
    await render(failed);
    // Its place is kept and nothing is seen: no command that another would take the place of.
    expect(shown()).toBe(false);
    await reply({ ...found, ...told });
    expect(shown()).toBe(true);
    expect(line()).toMatch(command);
    // Logging in is its own command, ahead of the one to run there.
    expect(again().querySelector('code')!.textContent).toBe('ssh alice@cluster-a');
    expect(said().at(-2)).toContain(t('job.resubmit.login', { cluster: failed.cluster_id }));
    expect(said().at(-1)).toBe(t(sentence));
    const details = container.querySelector('.job-details')!.textContent;
    if ('folder' in told) expect(details).toContain(`${t('job.folder')}${told.folder}`);
    else expect(details).not.toContain(t('job.folder'));
  },
);

it('asks for more memory by a figure on one node only, and for the cores of one task', async () => {
  request.mockResolvedValue({ ...found, cpus: 32 });
  await render(failed);
  expect(line()).toMatch(/ -c 32 .*--mem=/);
  // Slurm reads both for each node: the whole job's would be asked for on every one.
  await render({ ...failed, node: 'a-gpu-[03-04]' });
  expect(line()).not.toMatch(/ -c |--mem=/);
  expect(container.textContent).toContain('--mem');
  // Without a count of its tasks, the job's cores are not taken for those of one.
  request.mockResolvedValue(found);
  await render({ ...failed, id: `${failed.id}1` });
  expect(line()).toMatch(/^sbatch .*--mem=/);
  expect(line()).not.toContain(' -c ');
});

it('gives the placeholder when the reading fails, and keeps it in view while read again', async () => {
  request.mockRejectedValue(new Error('offline'));
  await render(failed);
  expect(shown()).toBe(true);
  expect(line()).toMatch(/^sbatch .* YOUR-SCRIPT\.sh$/);
  held();
  await act(async () => button(t('evidence.again'))!.click());
  expect(shown()).toBe(true);
});

it('says first that it would wait, only where a limit of the reader’s is full', async () => {
  request.mockResolvedValue(found);
  await render(failed);
  expect(said()[0]).toBe(t('plan.why.jobLimit', { job: 'llm-sft / ablation' }));

  // No job waits for the number of jobs; the queue says what is allowed and what is held.
  const jobs = data.jobs.filter((job) => job.reason !== 'AssocMaxJobsLimit');
  const queue = async (
    limits: Record<string, string>,
    usage: Record<string, string> | undefined,
  ) => {
    const sources = data.sources.map((source) => ({
      ...source,
      qos: source.qos.map((qos) => ({ ...qos, limits: { ...qos.limits, ...limits }, usage })),
    }));
    await render(failed, context({ data: { ...data, jobs, sources } }));
    // Where it would wait stands first, above how to log in.
    return said()[0]!.startsWith(t('job.resubmit.login', { cluster: failed.cluster_id }))
      ? null
      : said()[0];
  };
  const gpus = { MaxTRESPU: 'gres/gpu=8' };
  const held = t('plan.stop.held', {
    qos: 'normal',
    place: failed.cluster_id,
    count: 2,
    held: 6,
    limit: 8,
  });
  expect(await queue(gpus, { MaxTRESPU: 'gres/gpu=6' })).toBe(t('job.again.waits', { why: held }));
  // It asks for four: with room for them, or nothing known of the limit, nothing is said.
  expect(await queue(gpus, { MaxTRESPU: 'gres/gpu=4' })).toBeNull();
  expect(await queue({ MaxTRESPU: '' }, undefined)).toBeNull();
  const two = await queue({ MaxJobsPU: '2' }, { MaxJobsPU: '2' });
  expect(two).toContain(t('plan.why.jobs', { limit: 2, used: 2 }));
  // Slurm refuses a job over this one, so it is not said to wait.
  expect(await queue({ MaxSubmitJobsPU: '9' }, { MaxSubmitJobsPU: '9' })).toBe(
    t('plan.why.submit', { limit: 9, used: 9 }),
  );
});

it('runs an array’s failed tasks from their folder, and says once that they would wait', async () => {
  const tasks = data.recent_failures!.filter((job) => job.array_id === '48200') as Job[];
  const sources = data.sources.map((source) => ({
    ...source,
    node: undefined,
    qos: source.qos.map((qos) => ({
      ...qos,
      limits: { ...qos.limits, MaxJobsPU: '1' },
      usage: { MaxJobsPU: '1' },
    })),
  }));
  const reply = held();
  await act(async () =>
    root.render(
      <CopyContext value={copy}>
        <ArrayDetail jobs={tasks} ctx={context({ data: { ...data, sources } })} />
      </CopyContext>,
    ),
  );
  expect(shown()).toBe(false);
  await reply({ ...found, folder: '/home/alice/sweep', script: '/home/alice/sweep/sweep.sh' });
  const commands = (within: string) =>
    [...container.querySelectorAll(`${within} .command code`)]
      .map((code) => code.textContent)
      .filter((text) => !text!.startsWith('ssh '));
  expect(commands('.pane-head')[0]).toMatch(
    /^cd \/home\/alice\/sweep && sbatch .* --array=1-59 sweep\.sh$/,
  );
  // The task whose node failed has its own, under its cause.
  expect(commands('.job-tasks')[0]).toContain('--array=0 --exclude=b-gpu-07 sweep.sh');
  const why = t('plan.why.jobs', { limit: 1, used: 1 });
  expect(container.textContent!.split(why)).toHaveLength(2);
});

it.each(['en', 'zh-CN'] as const)(
  'says beside a checkpoint that a new job starts over unless it is loaded in %s',
  async (language) => {
    setLocale(language);
    const timeout = data.recent_failures!.find((job) => job.state === 'TIMEOUT')!;
    const log = { path: '/work/o.log', truncated: false };
    request.mockResolvedValue({ ...found, log: { ...log, text: 'saved ckpt/epoch-18.pt\n' } });
    await render(timeout);
    const advice = () => container.querySelector('.job-advice')!.textContent!;
    // Spaces that keep a figure on its line are plain ones here.
    const told = t('job.advice.checkpoint', { file: 'epoch-18.pt' });
    expect(advice().replaceAll('\u00a0', ' ')).toContain(told);
    request.mockResolvedValue({ ...found, log: { ...log, text: 'epoch 19/30\n' } });
    await act(async () => button(t('evidence.again'))!.click());
    expect(advice()).not.toContain('epoch-18.pt');
    expect(advice()).not.toContain(told.split(/[.。]/).at(-2)!.trim());
  },
);

it('does not compare one task’s peak with the whole job’s request', () => {
  const use = (memory: JobEvidence['memory']) => memoryUse({ ...found, memory });
  expect(use({ requested_mb: 65536, peak_mb: 512, basis: 'task' })).toEqual({
    peak: '512 MB',
    requested: '64 GB',
    oneTask: true,
  });
  expect(use({ requested_mb: null, peak_mb: 512, basis: 'job' })).toMatchObject({
    requested: null,
  });
  expect(use({ requested_mb: 1024, peak_mb: null, basis: 'job' })).toMatchObject({
    peak: null,
    requested: '1 GB',
  });
  expect(use(null)).toMatchObject({ peak: null, requested: null });
});

it('finds the line that says why a program stopped, and where', () => {
  const log = [
    'Traceback (most recent call last):',
    '  File "/work/sweep/train.py", line 41, in <module>',
    '  File "/env/lib/python3.12/site-packages/yaml/loader.py", line 9, in load',
    '  File "/work/sweep/config.py", line 12, in load_config',
    '  File "/env/lib/python3.12/site-packages/toml/decoder.py", line 3, in loads',
    "yaml.errors.KeyError: 'missing key: optimizer.lr'",
    'srun: error: a-gpu-01: task 0: Exited with exit code 1',
  ].join('\n');
  expect(findError(log)).toEqual({
    at: 5,
    text: 'KeyError: missing key: optimizer.lr',
    // The user's own file, not a library's.
    where: { file: 'sweep/config.py', line: '12' },
  });
  expect(findError('step 1\nSegmentation fault (core dumped)')).toEqual({
    at: 1,
    text: 'Segmentation fault (core dumped)',
    where: null,
  });
  // The scheduler's own lines are not the program's error, and a clean log has none.
  expect(findError('slurmstepd: error: *** JOB CANCELLED ***')).toBeNull();
  expect(findError('epoch 1/30 | loss 0.4')).toBeNull();
});

it('names the last checkpoint a log mentions', () => {
  expect(
    lastCheckpoint('saved to /work/ckpt/epoch-1.pt\nsaved to /work/ckpt/epoch-18.pt\nepoch 19'),
  ).toBe('epoch-18.pt');
  expect(lastCheckpoint('epoch 19')).toBeNull();
});
