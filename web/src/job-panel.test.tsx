// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyContext } from './copy';
import { relativeTime } from './domain';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { jobCommands, logCommand, onCluster } from './jobCommands';
import { endBy, freesAt, givesRoom, momentOf } from './jobFacts';
import { JobDetail } from './pages/Details';
import { nodeRoom } from './pages/JobPanel';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { ComputeNode, Job } from './types';

vi.mock('./api', () => ({ api: vi.fn(() => new Promise(() => {})) }));

const data = serverDemo();
const job = (id: string) => data.jobs.find((item) => item.id === `example:${id}`)!;
const copy = vi.fn(async () => true);
const ctx = {
  data,
  groups: groupsOf(data),
  nodes: [],
  tools: [],
  attention: [],
  demo: true,
  readOnly: false,
  copy,
} as unknown as Ctx;
const html = (item: Job) => renderToStaticMarkup(<JobDetail job={item} ctx={ctx} />);
const page = (item: Job) => {
  const node = document.createElement('div');
  node.innerHTML = html(item);
  return node;
};

afterEach(() => setLocale('en'));

describe('commands for a terminal', () => {
  const live = { login: 'ssh -J gate lab', ended: false, running: true, logPath: '/work/a.out' };

  it('offers what a running job can be asked, with cancelling last', () => {
    expect(jobCommands('48211', live)).toEqual([
      { kind: 'details', text: 'ssh -J gate lab scontrol show job 48211' },
      // A shell needs a terminal on the way there.
      { kind: 'shell', text: 'ssh -t -J gate lab srun --jobid=48211 --overlap --pty bash' },
      { kind: 'log', text: 'ssh -t -J gate lab less +F /work/a.out' },
      { kind: 'cancel', text: 'ssh -J gate lab scancel 48211' },
    ]);
  });

  it('sends two commands through SSH as one, so that neither runs here', () => {
    expect(onCluster('ssh lab', 'scontrol update x && scancel 1')).toBe(
      "ssh lab 'scontrol update x && scancel 1'",
    );
  });

  it('asks the records and pages the log of a job that has ended', () => {
    const ended = jobCommands('48216', { ...live, ended: true, running: false });
    expect(ended.map(({ kind }) => kind)).toEqual(['accounting', 'logEnded']);
    expect(ended[0].text).toContain('sacct -j 48216 --format=');
    expect(ended[1].text).toBe('ssh -t -J gate lab less +G /work/a.out');
  });

  it('gives a terminal to every hop, and the bare command where no login is known', () => {
    expect(onCluster('ssh -t gate ssh lab', 'bash', true)).toBe('ssh -t gate ssh -t lab bash');
    expect(onCluster(null, 'scancel 1', true)).toBe('scancel 1');
  });

  it('writes nothing that a shell would read as something else', () => {
    expect(jobCommands('1; rm -rf x', live)).toEqual([]);
    for (const path of ['/work/a b.out', '/work/$(id).out', '-n', '', null])
      expect(logCommand('ssh lab', path, true)).toBeNull();
  });
});

describe('why the nodes of a waiting job have no room', () => {
  const wants = { cluster_id: 'c', gpu_count: 8, cpu_count: 8, state: 'PENDING' } as Job;
  const nodes = (...free: number[]) =>
    free.map((count, index) => ({
      id: `n${index}`,
      name: `n${index}`,
      cluster_id: 'c',
      state: 'mixed',
      health: 'usable',
      gpu_count: 8,
      gpu_allocated: 8 - count,
      cpu_count: 64,
      cpu_allocated: 0,
      partitions: [],
    })) as unknown as ComputeNode[];

  it('says whether too few are free, or enough but on no node together', () => {
    expect(nodeRoom(wants, nodes(2, 3))).toMatchObject({ why: 'few', count: 5 });
    expect(nodeRoom(wants, nodes(6, 4))).toMatchObject({ why: 'spread', count: 10, share: 8 });
    expect(nodeRoom({ ...wants, gpu_count: 4 }, nodes(4))).toMatchObject({ why: 'unseen' });
    expect(nodeRoom({ ...wants, gpu_count: 4, cpu_count: 500 }, nodes(4))!.why).toBe('cores');
    expect(nodeRoom(wants, [])).toBeNull();
  });
});

describe('when a full limit frees up', () => {
  const now = Date.parse('2026-12-23T08:00:00Z');
  const holder = (hours: number, gpus: number) =>
    ({
      elapsed: '00:00:00',
      time_limit: `${String(hours).padStart(2, '0')}:00:00`,
      observed_at: new Date(now).toISOString(),
      gpu_count: gpus,
    }) as Job;
  const holders = [holder(5, 4), holder(2, 2), holder(9, 8)];

  it('waits for as many time limits as give back enough', () => {
    expect(freesAt(holders, 2, now)).toBe(now + 2 * 3600_000);
    expect(freesAt(holders, 6, now)).toBe(now + 5 * 3600_000);
    expect(freesAt(holders, 14, now)).toBe(now + 9 * 3600_000);
    // A slot for one more job: the first that ends.
    expect(freesAt(holders, null, now)).toBe(now + 2 * 3600_000);
  });

  it('counts no task of a run that has more to start in its place', () => {
    const task = { ...holder(1, 4), state: 'RUNNING', array_id: '7' };
    const next = { ...task, id: 'next', state: 'PENDING' };
    expect(givesRoom([task, holder(2, 2)], [task, next])).toEqual([holder(2, 2)]);
    expect(givesRoom([task], [task])).toEqual([task]);
  });

  it('says nothing where the limits do not add up or are not known', () => {
    expect(freesAt(holders, 15, now)).toBeNull();
    expect(freesAt([{ gpu_count: 8, time_limit: 'UNLIMITED' } as Job], 8, now)).toBeNull();
  });
});

describe('a queued job held by the reader’s own GPU limit', () => {
  const held = job('cluster-b:48215');
  const holder = job('cluster-b:48211');

  it('says what it needs, what is left, and by when the limit frees up', () => {
    const panel = page(held);
    const head = panel.querySelector('.pane-head')!.textContent;
    expect(head).toContain(
      t('job.quota.full', { count: 16, limit: 16, queue: 'long', free: 8, used: 8 }),
    );
    const at = freesAt([holder], 8)!;
    expect(at).toBe(endBy(holder));
    const { form, ...when } = momentOf(at);
    expect(head).toContain(t(`job.limit.frees${form}`, when));
  });

  it('gives the commands to end a holder, folded, and blue for neither', () => {
    const panel = page(held);
    const fold = panel.querySelector('.job-holders .job-commands')!;
    expect(fold.hasAttribute('open')).toBe(false);
    expect(fold.textContent).toContain(t('job.holders.cost'));
    // No login is known here, so the command is bare and says where it runs.
    expect(fold.querySelector('code')!.textContent).toBe('scancel 48211');
    expect(fold.textContent).toContain(t('job.commands.where', { cluster: 'Cluster B' }));
    expect(fold.querySelector('.primary')).toBeNull();
  });
});

describe('a job that holds its node', () => {
  it('shows what it uses as bars, and how old they are once nothing is current', () => {
    const labels = (item: Job) =>
      [...page(item).querySelectorAll('.drawer-metrics > div > span:first-child')].map(
        (node) => node.textContent,
      );
    // Only an add-on can know this: no scheduler reports it.
    const use = { gpu_utilization: 86, cpu_utilization: 62, memory_utilization: 58 };
    expect(labels(job('cluster-b:48211'))).toEqual([]);
    expect(labels({ ...job('cluster-b:48211'), ...use })).toEqual(
      (['job.use.gpu', 'job.use.cpu', 'job.use.memory'] as const).map((key) => t(key)),
    );
    const stale = { ...job('cluster-a:48218'), ...use };
    expect(labels(stale)[0]).toBe(
      t('job.use.at', { use: t('job.use.gpu'), time: relativeTime(stale.observed_at) }),
    );
  });

  it('says of a paused job who paused it and that nothing is to be done', () => {
    for (const language of ['en', 'zh-CN'] as const) {
      setLocale(language);
      const panel = page(job('cluster-a:48300_30'));
      expect(panel.querySelector('.pane-answer')!.textContent).toBe(t('jobs.tab.paused'));
      expect(panel.querySelector('.pane-head')!.textContent).toContain(t('job.paused'));
      expect(panel.querySelector('.drawer-actions .job-advice')).toBeNull();
    }
  });
});

describe('what is pressed in the panel', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const render = async (item: Job) =>
    act(async () =>
      root.render(
        <CopyContext value={copy}>
          <JobDetail job={item} ctx={ctx} />
        </CopyContext>,
      ),
    );

  it('cancels one task of a run for one place, and keeps the run from filling it again', async () => {
    await render(job('cluster-a:48214'));
    const commands = [...container.querySelectorAll('.job-holders .job-commands code')].map(
      (item) => item.textContent,
    );
    expect(commands).toEqual([
      'ssh alice@cluster-a scancel 48210',
      "ssh alice@cluster-a 'scontrol update JobId=48300 ArrayTaskThrottle=3 && scancel 48300_4'",
      // The way back, for later: as many at once as before.
      'ssh alice@cluster-a scontrol update JobId=48300 ArrayTaskThrottle=4',
    ]);
    // The panel of another waiting job, opened in its place, keeps none of these.
    await render(job('cluster-b:48215'));
    expect(container.textContent).not.toContain('ArrayTaskThrottle');
    await render(job('cluster-a:48214'));
    // Each says what it does to the run, the lower limit and how to undo it included.
    const { name } = job('cluster-a:48300_4');
    const said = container.querySelector('.job-holders .job-commands')!.textContent;
    expect(said).toContain(t('job.holders.tasksHeld', { name, count: 1, total: 4, left: 3 }));
    expect(said).toContain(t('job.holders.restore', { name, count: 4 }));
  });

  it('holds the queue of a run that would give up all it runs', async () => {
    const run = data.jobs.filter((item) => item.array_id === '48300');
    const running = run.filter((item) => item.state === 'RUNNING');
    const one = {
      ...ctx,
      data: {
        ...data,
        jobs: data.jobs.filter((item) => !running.includes(item) || item === running[0]),
      },
    };
    await act(async () =>
      root.render(
        <CopyContext value={copy}>
          <JobDetail job={job('cluster-a:48214')} ctx={one} />
        </CopyContext>,
      ),
    );
    const said = container.querySelector('.job-holders .job-commands')!.textContent;
    // A throttle of zero would lift the run's own limit, and Slurm would start the next task.
    expect(said).toContain(`'scontrol hold 48300 && scancel 48300_${running[0].array_index}'`);
    expect(said).toContain('ssh alice@cluster-a scontrol release 48300');
    expect(said).toContain(t('job.holders.stop', { name: running[0].name }));
    expect(said).not.toContain('ArrayTaskThrottle');
  });

  it('never offers to cancel tasks of the run that waits', async () => {
    const own = data.jobs.find((item) => item.array_id === '48300' && item.state === 'RUNNING')!;
    const waiting = {
      ...job('cluster-a:48214'),
      id: 'cluster-a:48300_99',
      array_id: '48300',
      array_index: '99',
    };
    await render(waiting as Job);
    const said = container.querySelector('.job-holders .job-commands')!.textContent;
    expect(said).toContain('scancel 48210');
    expect(said).not.toContain(`48300_${own.array_index}`);
  });

  const failed = data.recent_failures!.find((item) => item.state === 'OUT_OF_MEMORY')!;
  const button = () => container.querySelector<HTMLButtonElement>('.drawer-actions button')!;
  const press = async () => {
    await act(async () => button().click());
  };

  it('keeps “Copy error” plain, saying “Copied” where it was pressed for two seconds', async () => {
    await render(failed);
    expect(button().className).toBe('button');
    await press();
    expect(button().textContent).toBe(t('display.copied'));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(button().textContent).toBe(t('job.copyError'));
    // Where the clipboard refused, the button does not claim otherwise.
    copy.mockResolvedValueOnce(false);
    await press();
    expect(button().textContent).toBe(t('job.copyError'));
  });
});
