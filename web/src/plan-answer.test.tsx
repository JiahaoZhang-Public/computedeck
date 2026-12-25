import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from './i18n';
import { allowances, answerFor, buildPlaces, readerName, startsNow, stillAsked } from './places';
import type { PlanContext } from './places';
import { queuedLine } from './planExplanation';
import { serverDashboard, serverDemo } from './test-server';
import type { PlanRequest } from './plan';
import type { Dashboard, Job } from './types';

let demo: ReturnType<typeof serverDemo>;
beforeAll(() => {
  demo = serverDemo();
});
afterEach(() => {
  vi.useRealTimers();
  setLocale('en');
});

const named = (data: Dashboard, name: string) => data.jobs.find((job) => job.name === name)!;

/** The example without the job that says Alice's job limit on Cluster A is full. */
function roomForJobs() {
  const data = structuredClone(demo);
  data.jobs = data.jobs.filter((job) => job.reason !== 'AssocMaxJobsLimit');
  return data;
}

function answer(request: Partial<PlanRequest> = {}, data: Dashboard = demo, job?: Job) {
  const context: PlanContext = {
    data,
    request: { gpus: 1, gpuType: '', hours: null, ...request },
    name: (cluster) => cluster.replace('example:cluster-', 'Cluster ').toUpperCase(),
    reader: readerName(data, job),
    job,
  };
  const places = buildPlaces(context);
  return { places, answer: answerFor(context, places), reader: context.reader };
}

/** One cluster with a free 8-GPU node, and the reader's queues there with their time limits. */
function queues(walls: Record<string, string | null>) {
  const now = new Date().toISOString();
  return serverDashboard({
    mode: 'live',
    sources: [
      {
        id: 'a-alice',
        name: 'Cluster A',
        driver: 'slurm',
        kind: 'cluster',
        cluster_id: 'a',
        username: 'alice',
        ssh_alias: 'cluster-a',
        credential: '',
        enabled: true,
        status: 'ready',
        last_success: now,
        last_attempt: null,
        error: null,
        interval_minutes: 10,
        capabilities: ['jobs', 'nodes', 'qos_limits', 'qos_access'],
        qos: Object.entries(walls).map(([name, wall]) => ({
          name,
          access: 'verified' as const,
          origin: 'test',
          limits: { MaxTRESPU: 'gres/gpu=8', ...(wall ? { MaxWallPJ: wall } : {}) },
        })),
      },
    ],
    jobs: [],
    instances: [],
    nodes: [
      {
        id: 'a:g1',
        source_id: 'a-alice',
        cluster_id: 'a',
        name: 'g1',
        state: 'idle',
        gpu_count: 8,
        gpu_allocated: 0,
        gpu_type: 'A100',
        cpu_count: 32,
        cpu_allocated: 0,
        partitions: ['gpu'],
        observed_at: now,
      },
    ],
    history: [],
    updated_at: null,
    refreshing: false,
  });
}

describe('the queue a count of GPUs is named for', () => {
  it.each([
    ['another gives fewer', { long: 8, normal: 4 }, 'long'],
    ['neither is the stock one', { long: 8, debug: 4 }, 'long'],
    ['every queue gives as many', { long: 8, debug: 8 }, null],
    ['it is the only one', { long: 8 }, null],
    ['the stock one gives as many', { long: 4, normal: 8 }, null],
  ] as const)('where %s', (_, limits, queue) => {
    const data = queues(Object.fromEntries(Object.keys(limits).map((name) => [name, null])));
    data.sources[0].qos = Object.entries(limits).map(([name, gpus]) => ({
      name,
      access: 'verified',
      origin: 'test',
      limits: { MaxTRESPU: `gres/gpu=${gpus}` },
    }));
    expect([...allowances(data, new Map([['a', 8]])).values()]).toMatchObject([
      { count: 8, queue },
    ]);
  });
});

describe('which queue leads', () => {
  const walls = { week: '7-00:00:00', open: null, short: '02:00:00', day: '1-00:00:00' };

  it.each([
    [1, 'short'],
    [10, 'day'],
    [100, 'week'],
    [null, 'week'],
  ] as const)('names for a run time of %s hours the queue %s', (hours, qos) => {
    expect(answer({ hours }, queues(walls)).answer).toMatchObject({
      kind: 'start',
      option: { qos },
    });
  });

  it('counts a queue with no time limit as the longest there is', () => {
    const data = queues({ ...walls, forever: 'UNLIMITED' });
    expect(answer({}, data).answer).toMatchObject({ option: { qos: 'forever' } });
    expect(answer({ hours: 1000 }, data).answer).toMatchObject({ option: { qos: 'forever' } });
    expect(answer({ hours: 1 }, data).answer).toMatchObject({ option: { qos: 'short' } });
  });

  it('does not count a queue whose time limit is unknown once a run time is asked', () => {
    const data = queues({ open: null });
    expect(answer({}, data).answer).toMatchObject({ kind: 'start' });
    const { places, answer: top } = answer({ hours: 5 }, data);
    expect(places[0].state).toBe('unknown');
    // No command to wait with either: only leaving the time open is offered.
    expect(top).toMatchObject({
      kind: 'none',
      why: 'unsure',
      blockers: [],
      alternatives: [{ kind: 'untimed', place: { key: 'a' } }],
    });
  });
});

describe('one row a place, best first', () => {
  it("leads every cluster with the reader's own login and lists the others apart", () => {
    const { places, reader, answer: top } = answer();
    expect(reader).toBe('alice');
    // Four clusters and the machines with a current reading, not a row per login and queue.
    expect(places.map((place) => place.key)).toEqual([
      'example:cluster-b',
      expect.stringContaining('lab'),
      // Its queue that lasts longest and has room may wait; its two-hour one is not chosen.
      'example:cluster-a',
      // All of its GPUs are taken.
      'example:manual:lab-workstation-devbox',
      'example:cluster-c',
      'example:cluster-d',
    ]);
    for (const place of places) {
      if (place.kind !== 'cluster') continue;
      expect(place.own.every((option) => option.source.username === 'alice')).toBe(true);
      expect(place.others.every((option) => option.source.username !== 'alice')).toBe(true);
    }
    expect(top.kind).toBe('start');
    if (top.kind === 'start') expect(top.option.source.username).toBe('alice');
    expect(places.map((place) => place.state).slice(-2)).toEqual(['offline', 'down']);
  });

  it('follows the login of the job the request came from', () => {
    const job = demo.jobs.find((item) => item.user === 'bob')!;
    expect(readerName(demo, job)).toBe('bob');
  });

  it('takes the longest queue with room when no run time is given', () => {
    const chosen = (request: Partial<PlanRequest>, cluster: string) => {
      const { places } = answer(request, roomForJobs());
      const place = places.find((place) => place.key === `example:${cluster}`)!;
      return place.kind === 'cluster' ? place.best : undefined;
    };
    expect(chosen({}, 'cluster-b')).toMatchObject({ qos: 'long', maxWallHours: 168 });
    expect(chosen({ gpus: 2, gpuType: 'A100 80GB' }, 'cluster-a')).toMatchObject({
      qos: 'long',
      maxWallHours: 168,
    });
    // With a run time the estimate decides again.
    expect(chosen({ gpus: 2, gpuType: 'A100 80GB', hours: 2 }, 'cluster-a')!.qos).toBe('debug');
  });

  it('calls a machine too small for the request limited, not full', () => {
    const { places } = answer({ gpus: 64 });
    expect(places.find((place) => place.kind === 'machine')!.state).toBe('limit');
  });
});

describe('when nothing takes the request', () => {
  it('offers the most GPUs that could start now', () => {
    const { answer: top } = answer({ gpus: 16, gpuType: 'H100' });
    expect(top).toMatchObject({
      kind: 'none',
      why: 'nothing',
      // Fewer now, or all of them when there is room.
      alternatives: [
        { kind: 'gpus', count: 8 },
        { kind: 'wait', option: { qos: 'long' } },
      ],
      // And what fills the room: the reader's own running job.
      blockers: [
        {
          kind: 'held',
          count: 8,
          jobs: [{ name: 'vit-pretrain / stage 2' }],
          // The reader's own job that waits for the same room already.
          ahead: [{ name: 'rl-agent / rollout' }],
        },
      ],
    });
  });

  it('does not count the job asked about as one waiting ahead of itself', () => {
    const job = named(demo, 'rl-agent / rollout');
    const { answer: top } = answer({ gpus: 16, gpuType: 'H100' }, demo, job);
    expect(top).toMatchObject({ blockers: [{ kind: 'held', ahead: [] }] });
  });

  it('says which limit and how large a cluster stand in the way of far too many', () => {
    const { answer: top } = answer({ gpus: 64, gpuType: 'H100' });
    expect(top).toMatchObject({
      blockers: [
        { kind: 'maximum', count: 16 },
        { kind: 'capacity', count: 48 },
      ],
      // What could start now, then the most there is, and when.
      alternatives: [
        { kind: 'gpus', count: 8 },
        { kind: 'most', count: 16, at: expect.any(Number) },
      ],
    });
  });

  it('says the same time for the most there is, whatever number is asked for', () => {
    const at = (gpus: number) => {
      const say = answer({ gpus, gpuType: 'H100' }).answer;
      const most = say.kind === 'none' && say.alternatives.find((item) => item.kind === 'most');
      return most && 'at' in most ? most.at : null;
    };
    expect(at(64)).toEqual(expect.any(Number));
    expect(at(20)).toBe(at(64));
  });

  it('names the GPUs and the time where both are too much, and offers the most for as long', () => {
    const { answer: top } = answer({ gpus: 64, gpuType: 'H100', hours: 200 });
    expect(top).toMatchObject({
      why: 'wall',
      blockers: [
        { kind: 'wall', hours: 168 },
        { kind: 'maximum', count: 16 },
      ],
      alternatives: [
        { kind: 'both', count: 8, hours: 168 },
        { kind: 'most', count: 16, hours: 168 },
      ],
    });
  });

  it('says that the job limit is full where Slurm holds a job of the same login for it', () => {
    const { places } = answer({ gpuType: 'A100 80GB' });
    const cluster = places.find((place) => place.key === 'example:cluster-a')!;
    const held = named(demo, 'llm-sft / ablation');
    expect(held.reason).toBe('AssocMaxJobsLimit');
    // Free GPUs and room under the GPU limit start nothing while no further job may run.
    expect(cluster.kind === 'cluster' && cluster.best).toMatchObject({
      verdict: 'busy',
      jobLimit: { id: held.id },
    });
    const { answer: top } = answer({ gpuType: 'A100 80GB' });
    expect(top).toMatchObject({
      kind: 'none',
      blockers: [{ kind: 'jobLimit', waiting: { id: held.id } }],
    });
  });

  it('names a run time as the obstacle when only that is too long', () => {
    const { answer: top } = answer({ gpus: 4, hours: 1000 });
    // Less time is offered, not fewer GPUs on a machine with no time limit.
    expect(top).toMatchObject({
      kind: 'none',
      why: 'wall',
      blockers: [{ kind: 'wall', hours: 168 }],
      alternatives: [{ kind: 'hours', hours: 168 }],
    });
  });

  it('offers less time with most of the GPUs before a small machine without a time limit', () => {
    const { answer: top } = answer({ gpus: 16, hours: 1000 });
    const offered = top.kind === 'none' ? top.alternatives : [];
    expect(offered[0]).toMatchObject({ kind: 'both', count: 8, hours: 168 });
    for (const other of offered.slice(1))
      if (other.kind === 'gpus') expect(other.count).toBeLessThan(8);
  });

  it('names the queue that allows most where the time is too long for every queue', () => {
    const { places } = answer({ gpus: 4, hours: 1000 });
    const cluster = places.find((place) => place.key === 'example:cluster-a')!;
    expect(cluster.state).toBe('wall');
    expect(cluster.kind === 'cluster' && cluster.best).toMatchObject({ maxWallHours: 168 });
  });

  it('tells of a full job limit whatever the number of GPUs', () => {
    // The example's ablation waits under that limit on Cluster A: 12 GPUs or 16, none starts.
    for (const gpus of [12, 13, 16]) {
      const { places } = answer({ gpus });
      const cluster = places.find((place) => place.key === 'example:cluster-a')!;
      expect(cluster.state).toBe('full');
      expect(cluster.kind === 'cluster' && cluster.best?.jobLimit?.name).toBe('llm-sft / ablation');
    }
  });

  it('offers to wait in the queue with most room where the reader’s own jobs fill it', () => {
    const data = roomForJobs();
    const { places, answer: say } = answer({ gpus: 16 }, data);
    const cluster = places.find((place) => place.key === 'example:cluster-a')!;
    expect(cluster.state).toBe('limit');
    expect(cluster.kind === 'cluster' && cluster.best).toMatchObject({
      qos: 'long',
      headroom: 12,
    });
    // The wait offered is in the queue the reason names, the one with most room.
    expect(
      say.kind === 'none' && say.alternatives.find((item) => item.kind === 'wait'),
    ).toMatchObject({ place: { key: 'example:cluster-a' }, option: { qos: 'long' } });
  });

  it('offers another model only when no place has the one asked for', () => {
    const { answer: top } = answer({ gpuType: 'V100' });
    expect(top).toMatchObject({ kind: 'none', alternatives: [{ kind: 'model' }] });
    const full = answer({ gpus: 16, gpuType: 'H100' }).answer;
    expect(full.kind === 'none' && full.alternatives.map((item) => item.kind)).not.toContain(
      'model',
    );
  });

  it("counts only the reader's own login, though another one could start it", () => {
    const data = roomForJobs();
    const alice = data.sources.find((source) => source.id === 'example:cluster-a-alice')!;
    alice.qos = alice.qos.filter((qos) => qos.name === 'debug');
    const { places, answer: top } = answer({ gpuType: 'A100 80GB', hours: 24 }, data);
    const cluster = places.find((place) => place.key === 'example:cluster-a')!;
    expect(cluster.state).toBe('wall');
    expect(cluster.kind === 'cluster' && cluster.others.some(startsNow)).toBe(true);
    // Only a change to the reader's own request is offered: in the queue that is theirs, or on
    // another model.
    expect(top).toMatchObject({
      kind: 'none',
      why: 'wall',
      alternatives: [
        { kind: 'hours', hours: 2 },
        { kind: 'model', model: 'H100' },
      ],
    });
  });

  it('does not offer a queued job the queue it already waits in', () => {
    const job = named(demo, 'llm-sft / ablation');
    const request = { gpuType: 'A100 80GB', hours: 24 };
    const { places, answer: top } = answer(request, demo, job);
    // Its own long queue would take it in turn.
    const cluster = places.find((place) => place.key === 'example:cluster-a')!;
    expect(cluster.kind === 'cluster' && cluster.best?.qos).toBe('long');
    expect(top).toMatchObject({ kind: 'none', why: 'nothing' });
    expect(top).toMatchObject({
      // Nor less time: the login's job limit holds it, whatever it asks for. Another model is
      // free elsewhere; a second job would only wait behind this one, so no wait is offered.
      alternatives: [{ kind: 'model', model: 'H100' }],
    });
  });

  it('changes both figures only where one alone starts nothing', () => {
    const job = named(demo, 'rl-agent / rollout');
    const change = (hours: number) =>
      answer({ gpus: 16, gpuType: 'H100', hours }, demo, job).answer;
    // For fewer GPUs the queue the job waits in has room: that is another request.
    expect(change(168)).toMatchObject({ alternatives: [{ kind: 'gpus', count: 8 }] });
    // Where the time is too long as well, both change.
    expect(change(200)).toMatchObject({ alternatives: [{ kind: 'both', count: 8, hours: 168 }] });
  });

  it('asks for the job itself only while the request is still that job', () => {
    const job = { ...named(demo, 'rl-agent / rollout'), gpu_count: 16, gpu_type: 'H100' };
    const asks = (gpus: number, gpuType: string) =>
      stillAsked(job, { gpus, gpuType, hours: null }) === job;
    expect([asks(16, 'h100'), asks(16, ''), asks(24, 'H100')]).toEqual([true, true, true]);
    expect([asks(8, 'H100'), asks(16, 'A100 80GB')]).toEqual([false, false]);
    expect(stillAsked({ ...job, gpu_count: null }, { gpus: 1, gpuType: '', hours: null })).toEqual(
      expect.objectContaining({ id: job.id }),
    );
  });

  it('tells a silent cluster from one not yet read', () => {
    const data = structuredClone(demo);
    data.instances = [];
    for (const source of data.sources) Object.assign(source, { error: 'SSH failed', stale: true });
    expect(answer({}, data).answer).toMatchObject({ kind: 'none', why: 'silent' });
    for (const source of data.sources)
      Object.assign(source, { error: null, stale: false, last_success: null, status: 'syncing' });
    expect(answer({}, data).answer).toMatchObject({ kind: 'none', why: 'waiting' });
  });
});

describe('the queued job the request came from', () => {
  function line(job: Partial<Job> = {}, current = true) {
    return queuedLine({
      job: {
        ...named(demo, 'llm-sft / ablation'),
        reason: 'QOSMaxGRESPerUser',
        expected_start_at: null,
        submitted_at: '2026-01-01T00:00:00Z',
        observed_at: '2026-01-01T02:00:00Z',
        ...job,
      },
      cluster: 'Cluster A',
      driver: 'slurm',
      current,
    });
  }

  it('states the wait and its reason without promising a start', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
    expect(line()).toBe(
      `llm-sft / ablation has waited 2 h on Cluster A as alice: ${t('job.short.gpuLimit')}.`,
    );
    setLocale('zh-CN');
    expect(line()).toBe(
      `llm-sft / ablation 已在 Cluster A（alice）排队 2\u00a0小时：${t('job.short.gpuLimit')}。`,
    );
  });

  it('leaves unknown parts out and says when the job list is old', () => {
    expect(line({ submitted_at: null, reason: null })).toBe(
      'llm-sft / ablation waits on Cluster A as alice.',
    );
    expect(line({}, false)).toBe('llm-sft / ablation was last seen waiting on Cluster A as alice.');
  });

  it('adds a start estimate only while it is ahead', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
    const waits = { reason: 'Priority' };
    expect(line({ ...waits, expected_start_at: '2026-01-01T05:00:00Z' })).toContain('in about 3 h');
    expect(line({ ...waits, expected_start_at: '2026-01-01T01:00:00Z' })).not.toContain('expects');
    // Held by the reader's own limit, a job gets no estimate even when one is sent.
    expect(line({ expected_start_at: '2026-01-01T05:00:00Z' })).not.toContain('expects');
  });
});

describe('the example’s out-of-memory job', () => {
  it('has room on Cluster B for the memory it now asks for, and that was checked', () => {
    const { answer: top } = answer({ gpus: 4, gpuType: 'H100', hours: 8, memory: 192 });
    expect(top).toMatchObject({
      kind: 'start',
      place: { key: 'example:cluster-b', memoryUnread: false },
      option: { roomGpus: 28 },
    });
  });
});
