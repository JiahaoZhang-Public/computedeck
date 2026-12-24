import { afterEach, describe, expect, it } from 'vitest';
import { listText, setLocale, t } from './i18n';
import { uniqueNodes } from './domain';
import { planOptions } from './plan';
import type { PlanRequest, Verdict } from './plan';
import {
  canCopySubmit,
  jobPlanLink,
  loginCommand,
  originalJobLink,
  planPresets,
  sameOptions,
  sendCommand,
  submitFlags,
  waitsForRoom,
} from './submit';
import { serverDemo } from './test-server';
import type { CollectionNode, Source } from './types';

const demo = serverDemo();
const request: PlanRequest = { gpus: 4, gpuType: 'a100', hours: 24.5 };
function fixture() {
  const data = structuredClone(demo);
  const option = planOptions(data, request).find(
    (item) => item.source.id === data.jobs[0].source_id && item.qos === 'normal',
  )!;
  option.verdict = 'possible';
  option.rule = null;
  const job = { ...data.jobs[0], gpu_type: 'A100', partition: 'gpu', account: 'research' };
  const node = {
    ...data.nodes[0],
    source_id: option.evidence.nodes[0].source.id,
    gpu_type: 'A100',
    gpu_count: 8,
    health: 'usable' as const,
    partitions: ['gpu'],
  };
  return { data, option, job, node };
}
afterEach(() => setLocale('en'));

/** The note on flags left to fill in: the cluster they are for, each flag named. */
function missing(...flags: ('queue' | 'partition' | 'account')[]) {
  return t('plan.submit.unknown', {
    cluster: fixture().option.source.name,
    flags: listText(flags.map((flag) => t(`plan.flag.${flag}`))),
  });
}

describe('the options a job is submitted again with', () => {
  const qos = (name: string, wall: string | null, access = 'associated') => ({
    ...demo.sources.find((source) => source.qos.length)!.qos[0],
    name,
    access,
    limits: { MaxWallPJ: wall ?? '' },
  });
  const source = (...list: ReturnType<typeof qos>[]) =>
    ({ ...demo.sources.find((item) => item.qos.length)!, qos: list }) as Source;
  const job = {
    ...demo.jobs[0],
    partition: 'gpu',
    qos: 'normal',
    account: 'demo-lab',
    gpu_count: 2,
    gpu_type: 'A100',
    node: 'a-gpu-01',
    cpu_count: 16,
    time_limit: '12:00:00',
  };

  it('keeps the partition, the queue, the account, the GPUs and the time', () => {
    expect(sameOptions(job, source(qos('normal', '1-00:00:00')))).toEqual({
      flags: ['-p gpu', '-q normal', '-A demo-lab', '--gres=gpu:A100:2', '-t 12:00:00'],
      most: 24,
      queue: null,
    });
    // What is not known, or not safe to type, is left out.
    const odd = { ...job, account: 'lab; rm', partition: null, gpu_count: null, time_limit: null };
    expect(sameOptions(odd, undefined)!.flags).toEqual(['-q normal']);
  });

  it('asks for cores only as many as its one task had', () => {
    // The record has the cores of the whole job: four tasks would each get them all.
    const cores = (change: Partial<typeof job>, cpus?: number) =>
      sameOptions({ ...job, ...change }, undefined, 0, cpus)!.flags.filter((flag) =>
        flag.startsWith('-c'),
      );
    expect(cores({})).toEqual([]);
    expect(cores({}, 16)).toEqual(['-c 16']);
    expect(cores({ node: 'a-gpu-[01-02]' }, 16)).toEqual([]);
  });

  it('leaves the GPUs out where the record does not say how many each node gave', () => {
    const gres = (change: Partial<typeof job>) =>
      sameOptions({ ...job, ...change }, undefined)!.flags.filter((flag) =>
        flag.startsWith('--gres'),
      );
    expect(gres({ node: 'a-gpu-[01-02]' })).toEqual([]);
    expect(gres({ gpu_type: 'A100, H100' })).toEqual([]);
    expect(gres({ gpu_type: null! })).toEqual(['--gres=gpu:2']);
    // A model that is no word of Slurm's is not named: without a number it would get no GPU.
    expect(gres({ gpu_type: 'A100 80GB' })).toEqual(['--gres=gpu:2']);
    expect(gres({ gpu_type: '$(touch x)' })).toEqual(['--gres=gpu:2']);
  });

  it('goes to the shortest queue that allows a longer run, or says that there is none', () => {
    const queues = source(
      qos('normal', '1-00:00:00'),
      qos('week', '7-00:00:00'),
      qos('long', '3-00:00:00'),
      qos('closed', '2-00:00:00', 'not_associated'),
    );
    const longer = sameOptions(job, queues, 48)!;
    expect(longer.queue).toBe('long');
    expect(longer.flags).toContain('-q long');
    // The advice names the longer time itself.
    expect(longer.flags.join(' ')).not.toContain('-t ');
    expect(sameOptions(job, source(qos('normal', '1-00:00:00')), 48)).toBeNull();
  });
});

describe('copy-only Slurm flags', () => {
  it('uses this login’s unambiguous jobs and scheduler model spelling', () => {
    const { option, job, node } = fixture();
    const result = submitFlags(option, request, [job], [node], 'line')!;
    expect(result).toEqual({
      text: '-p gpu -q normal -A research --gres=gpu:A100:4 -t 1-00:30:00',
      notes: [],
    });
    expect(result.text).not.toMatch(/sbatch|srun|#|\n/);
  });
  it('does not borrow account or partition from another cluster or user', () => {
    const { option, job, node } = fixture();
    const jobs = [
      { ...job, source_id: 'other', cluster_id: 'other' },
      { ...job, user: 'bob' },
    ];
    const bare = { ...node, partitions: ['gpu', 'debug'] };
    const result = submitFlags(option, request, jobs, [bare], 'line')!;
    expect(result.text).toBe('-q normal --gres=gpu:A100:4 -t 1-00:30:00');
    expect(result.notes).toEqual([missing('partition', 'account')]);
  });
  it('takes the account their jobs there use, and the one partition with these GPUs', () => {
    const { option, job, node } = fixture();
    const elsewhere = { ...job, qos: 'other', partition: 'debug' };
    expect(submitFlags(option, request, [elsewhere], [node], 'line')!.text).toBe(
      '-p gpu -q normal -A research --gres=gpu:A100:4 -t 1-00:30:00',
    );
    const second = submitFlags(
      option,
      request,
      [elsewhere, { ...elsewhere, account: 'other' }],
      [node],
      'line',
    )!;
    expect(second.text).toContain('-A research');
    expect(second.notes).toEqual([
      t('plan.submit.accounts', { account: 'research', accounts: listText(['other']) }),
    ]);
  });
  it('takes the account of the latest job in this queue and names the others', () => {
    const { option, job, node } = fixture();
    const on = (day: number, account: string, qos = 'normal') => ({
      ...job,
      account,
      qos,
      submitted_at: `2026-01-0${day}T00:00:00Z`,
    });
    const jobs = [on(1, 'old'), on(3, 'new'), on(5, 'elsewhere', 'other')];
    const result = submitFlags(option, request, jobs, [node], 'line')!;
    expect(result.text).toContain('-A new ');
    expect(result.notes).toEqual([
      t('plan.submit.accounts', { account: 'new', accounts: listText(['old', 'elsewhere']) }),
    ]);
  });
  it('names no partition when the GPUs stand in more than one', () => {
    const { option, node } = fixture();
    const second = { ...node, id: 'g2', name: 'g2', partitions: ['big'] };
    for (const nodes of [[node, second], [{ ...node, partitions: ['gpu', 'big'] }]])
      expect(submitFlags(option, request, [], nodes, 'line')!.text).not.toContain('-p ');
  });
  it('names the partition of the nodes large enough for the memory asked for', () => {
    const { option, node } = fixture();
    const large = { ...node, memory_mb: 512 * 1024 };
    const small = { ...node, id: 'g2', name: 'g2', partitions: ['small'], memory_mb: 64 * 1024 };
    const flags = (memory?: number) =>
      submitFlags(option, { ...request, memory }, [], [large, small], 'line')!.text;
    expect(flags(192)).toContain('-p gpu ');
    expect(flags()).not.toContain('-p ');
  });
  it.each(['en', 'zh-CN'] as const)(
    'copies the option QoS and node model with no own jobs, with one combined note (%s)',
    (locale) => {
      setLocale(locale);
      const { option, node } = fixture();
      const result = submitFlags(option, request, [], [node], 'line')!;
      expect(result).toEqual({
        text: '-p gpu -q normal --gres=gpu:A100:4 -t 1-00:30:00',
        notes: [missing('account')],
      });
    },
  );
  it.each([null, '', 'unsafe;name', 'unsafe\n#SBATCH --exclusive'])(
    'omits a missing or unsafe QoS %s with a note',
    (qos) => {
      const { option, node } = fixture();
      const result = submitFlags({ ...option, qos }, request, [], [node], 'line')!;
      expect(result.text).toBe('-p gpu --gres=gpu:A100:4 -t 1-00:30:00');
      expect(result.notes).toEqual([missing('queue', 'account')]);
    },
  );
  it.each(['usable', 'on_demand', 'unavailable', 'unknown'] as const)(
    'uses current %s node model spelling independently of jobs and node health',
    (health) => {
      const { option, node } = fixture();
      const result = submitFlags(
        option,
        request,
        [],
        [{ ...node, health, gpu_type: 'H100, A100' }],
        'line',
      )!;
      expect(result.text).toContain('--gres=gpu:A100:4');
      expect(result.notes).not.toContain(t('plan.submit.model'));
    },
  );
  it('omits a model with no current matching node even if an own job reports it', () => {
    const { option, job, node } = fixture();
    for (const nodes of [
      [],
      [{ ...node, gpu_type: 'H100' }],
      [{ ...node, gpu_type: null }],
      [{ ...node, cluster_id: 'other' }],
      [{ ...node, source_id: 'unobserved' }],
    ]) {
      const result = submitFlags(option, request, [job], nodes, 'line')!;
      expect(result.text).toContain('--gres=gpu:4');
      expect(result.notes).toContain(t('plan.submit.model'));
    }
    option.evidence.nodes.forEach((item) => {
      item.current = false;
    });
    const stale = submitFlags(option, request, [job], [node], 'line')!;
    expect(stale.text).toContain('--gres=gpu:4');
    expect(stale.notes).toContain(t('plan.submit.model'));
  });
  it('requires one distinct model spelling across current nodes', () => {
    const { option, node } = fixture();
    const second = { ...node, id: 'another', name: 'another', gpu_type: 'a100' };
    const ambiguous = submitFlags(option, request, [], [node, second], 'line')!;
    expect(ambiguous.text).toContain('--gres=gpu:4');
    // Every node there has that model, so a bare count already gets it: nothing to fill in.
    expect(ambiguous.notes).not.toContain(t('plan.submit.model'));
    const same = submitFlags(option, request, [], [node, { ...second, gpu_type: 'A100' }], 'line')!;
    expect(same.text).toContain('--gres=gpu:A100:4');
    expect(same.notes).not.toContain(t('plan.submit.model'));
  });
  it('uses account and partition from a twin, and names the account a twin differs in', () => {
    const { option, job, node } = fixture();
    const twin = { ...job, source_id: 'twin' };
    expect(submitFlags(option, request, [twin], [node], 'line')!.text).toBe(
      '-p gpu -q normal -A research --gres=gpu:A100:4 -t 1-00:30:00',
    );
    const conflict = submitFlags(
      option,
      request,
      [job, { ...twin, partition: 'other', account: 'other' }],
      [node],
      'line',
    )!;
    expect(conflict.text).not.toContain('-p ');
    expect(conflict.text).toContain('-A research');
    expect(conflict.notes).toEqual([
      missing('partition'),
      t('plan.submit.accounts', { account: 'research', accounts: listText(['other']) }),
    ]);
  });
  it('omits conflicting partitions, and partitions without a healthy matching node', () => {
    const { option, job, node } = fixture();
    expect(
      submitFlags(
        option,
        request,
        [job, { ...job, account: 'other', partition: 'other' }],
        [node],
        'line',
      )!.text,
    ).toBe('-q normal -A research --gres=gpu:A100:4 -t 1-00:30:00');
    for (const changed of [
      { ...node, partitions: ['other'] },
      { ...node, health: 'on_demand' as const },
      { ...node, gpu_type: 'H100' },
    ]) {
      expect(submitFlags(option, request, [job], [changed], 'line')!.text).not.toContain('-p ');
    }
    option.evidence.nodes.forEach((item) => {
      item.current = false;
    });
    expect(submitFlags(option, request, [job], [node], 'line')!.text).not.toContain('-p ');
  });
  it('checks the newest node observation before considering its partition', () => {
    const { option, job, node } = fixture();
    const newer = { ...node, health: 'unavailable' as const, observed_at: '2099-01-01T00:00:00Z' };
    expect(
      submitFlags(option, request, [job], uniqueNodes([node, newer]), 'line')!.text,
    ).not.toContain('-p ');
  });
  it.each(['A100 80GB', 'A100,H100', '$(touch /tmp/no)', 'A100\n#SBATCH --exclusive'])(
    'never copies unsafe or multiple model spelling %s',
    (model) => {
      const { option, job, node } = fixture();
      const result = submitFlags(
        option,
        { ...request, gpuType: model },
        [{ ...job, gpu_type: model }],
        [{ ...node, gpu_type: model }],
        'line',
      )!;
      expect(result.text).toContain('--gres=gpu:4');
      expect(result.text).not.toContain(model);
    },
  );
  it('asks for a model it cannot name only where another could be given instead', () => {
    const { option, node } = fixture();
    const wanted = { ...request, gpuType: 'A100 80GB' };
    const only = { ...node, gpu_type: 'A100 80GB' };
    const other = { ...node, id: 'g2', name: 'g2', gpu_type: 'H100' };
    expect(submitFlags(option, wanted, [], [only], 'line')!.notes).not.toContain(
      t('plan.submit.model'),
    );
    expect(submitFlags(option, wanted, [], [only, other], 'line')!.notes).toContain(
      t('plan.submit.model'),
    );
  });
  it('does not interpolate unsafe scheduler values into either format', () => {
    const { option, job, node } = fixture();
    const value = 'normal\n#SBATCH --exclusive';
    for (const format of ['line', 'header'] as const) {
      const result = submitFlags(
        { ...option, qos: value },
        request,
        [{ ...job, qos: value, partition: 'gpu;id', account: '$(id)' }],
        [node],
        format,
      )!;
      expect(result.text).not.toMatch(/exclusive|;id|\$\(id/);
    }
  });
  it('uses exact uniform node capacity, never free GPU count, for multi-node flags', () => {
    const { option, job, node } = fixture();
    const result = submitFlags(
      option,
      { ...request, gpus: 16 },
      [job],
      [{ ...node, gpu_allocated: 6 }],
      'line',
    )!;
    expect(result.text).toContain('--nodes=2 --ntasks-per-node=1 --gres=gpu:A100:8');
    expect(result.notes).toContain(t('plan.submit.srun', { count: 2 }));
    const ordinary = submitFlags(option, request, [job], [{ ...node, gpu_allocated: 6 }], 'line')!;
    expect(ordinary.text).not.toContain('--nodes');
    expect(ordinary.notes).not.toContain(t('plan.submit.multiNode'));
  });
  it('keeps the CPU cores and memory asked for, shared out over whole nodes', () => {
    const { option, job, node } = fixture();
    const asked = { ...request, cpus: 32, memory: 97 };
    const one = submitFlags(option, asked, [job], [node], 'header')!;
    expect(one.text).toContain(
      '#SBATCH --gres=gpu:A100:4\n#SBATCH -c 32\n#SBATCH -t 1-00:30:00\n#SBATCH --mem=97G\n',
    );
    expect(one.text).toContain(`\n# ${t('plan.script.yours')}\npython train.py\n`);
    expect(one.notes).toEqual([]);
    const two = submitFlags(option, { ...asked, gpus: 16 }, [job], [node], 'header')!;
    expect(two.text).toContain(
      '#SBATCH --nodes=2\n#SBATCH --ntasks-per-node=1\n#SBATCH --gres=gpu:A100:8\n' +
        '#SBATCH -c 16\n#SBATCH -t 1-00:30:00\n#SBATCH --mem=49G\n',
    );
    // Without srun only the first of the nodes would work.
    expect(two.text).toContain(`\n# ${t('plan.script.yours')}\nsrun python train.py\n`);
    expect(two.notes).toEqual([t('plan.submit.srun', { count: 2 })]);
  });
  it('writes no command for a run time a queue may not allow', () => {
    const data = structuredClone(demo);
    const find = (hours: number | null) => {
      const asked = { gpus: 1, gpuType: 'A100 80GB', hours };
      const option = planOptions(data, asked).find(
        (item) => item.source.id === 'example:cluster-a-bob' && item.qos === 'debug',
      )!;
      return { asked, option };
    };
    const timed = find(24);
    expect(timed.option).toMatchObject({ maxWallHours: null, verdict: 'unknown' });
    for (const queued of [false, true])
      expect(submitFlags(timed.option, timed.asked, [], [], 'line', queued)).toBeNull();
    const open = find(null);
    expect(submitFlags(open.option, open.asked, [], [], 'line')).not.toBeNull();
  });
  it('does not invent a layout for heterogeneous, mixed-model, unknown or indivisible nodes', () => {
    const { option, job, node } = fixture();
    for (const nodes of [
      [node, { ...node, id: 'other', name: 'other', gpu_count: 4 }],
      [{ ...node, gpu_count: null }],
      [{ ...node, gpu_type: 'A100,H100' }],
    ]) {
      expect(
        submitFlags(option, { ...request, gpus: 16 }, [job], nodes, 'line')!.text,
      ).not.toContain('--nodes');
    }
    const partial = submitFlags(option, { ...request, gpus: 10 }, [job], [node], 'line')!;
    expect(partial).toEqual({
      text: '',
      notes: [t('plan.submit.uneven', { count: 10, size: 8, less: 8, more: 16 })],
    });
    const mixed = [node, { ...node, id: 'other', name: 'other', gpu_count: 4 }];
    expect(submitFlags(option, { ...request, gpus: 16 }, [job], mixed, 'line')).toEqual({
      text: '',
      notes: [t('plan.submit.multiNode', { count: 16 })],
    });
  });
  it.each(['en', 'zh-CN'] as const)(
    'keeps unknown notes outside copied text in both formats (%s)',
    (locale) => {
      setLocale(locale);
      const { option, job, node } = fixture();
      const jobs = [{ ...job, partition: null, account: '' }];
      const line = submitFlags(option, request, jobs, [node], 'line')!;
      const header = submitFlags(option, request, jobs, [node], 'header')!;
      expect(line.text).toBe('-p gpu -q normal --gres=gpu:A100:4 -t 1-00:30:00');
      // The script comes last: flags after its name would be the script's own.
      expect(submitFlags(option, request, jobs, [node], 'command')!.text).toBe(
        `sbatch ${line.text} your-job.sh`,
      );
      // Pasted as it is it makes the file, which runs once the reader's own command is in it.
      expect(header.text).toBe(
        [
          "cat > your-job.sh <<'END'",
          '#!/bin/bash',
          '#SBATCH -p gpu',
          '#SBATCH -q normal',
          '#SBATCH --gres=gpu:A100:4',
          '#SBATCH -t 1-00:30:00',
          '',
          `# ${t('plan.script.env')}`,
          `# ${t('plan.script.yours')}`,
          'python train.py',
          'END',
        ].join('\n'),
      );
      expect(line.notes).toContain(missing('account'));
    },
  );
  it.each([
    [null, null],
    [0, null],
    [1 / 3, '0-00:20:00'],
    [1.1, '0-01:06:00'],
    [0.001, '0-00:01:00'],
    [25.25, '1-01:15:00'],
  ] as const)('formats requested %s hours as %s', (hours, expected) => {
    const { option, job, node } = fixture();
    const result = submitFlags(option, { ...request, hours }, [job], [node], 'line')!;
    if (expected) expect(result.text).toContain(`-t ${expected}`);
    else expect(result.text).not.toContain('-t ');
  });
  it.each([
    'likely',
    'possible',
    'behind',
    'busy',
    'limit',
    'wall',
    'denied',
    'none',
    'unavailable',
    'unknown',
  ] as Verdict[])('gates %s options', (verdict) => {
    const { option, job, node } = fixture();
    option.verdict = verdict;
    const allowed = ['likely', 'possible', 'behind', 'busy'].includes(verdict);
    expect(canCopySubmit(option)).toBe(allowed);
    expect(submitFlags(option, request, [job], [node], 'line') !== null).toBe(allowed);
  });
  it('writes a command that waits only for a limit the reader’s own jobs fill', () => {
    const { option, job, node } = fixture();
    const full = { ...option, verdict: 'limit' as const, limit: 8, headroom: 2 };
    expect(waitsForRoom(full, request)).toBe(true);
    expect(submitFlags(full, request, [job], [node], 'line')).toBeNull();
    expect(submitFlags(full, request, [job], [node], 'line', true)!.text).toContain('-q normal');
    // A job limit full of running jobs is a wait; one that allows no job is not.
    const jobs = { kind: 'jobs' as const, effect: 'limit' as const, used: 1 };
    expect(waitsForRoom({ ...full, rule: { ...jobs, limit: 1 } }, request)).toBe(true);
    // More than the queue ever allows is never a wait.
    for (const never of [
      { ...full, rule: { ...jobs, limit: 0, used: 0 } },
      { ...full, limit: 2 },
      {
        ...full,
        rule: { kind: 'perJob' as const, effect: 'limit' as const, limit: 2, used: null },
      },
      { ...full, verdict: 'wall' as const },
    ]) {
      expect(waitsForRoom(never, request)).toBe(false);
      expect(submitFlags(never, request, [job], [node], 'line', true)).toBeNull();
    }
  });
  it('says how to log in from this computer, or nothing', () => {
    const { option } = fixture();
    const source = { ...option.source, ssh_alias: 'cluster-b', node: '' };
    const hosts = [
      { id: 'gate', name: 'Gateway', ssh_alias: 'lab-gateway', mode: 'collect' },
      { id: 'jump', name: 'Bastion', ssh_alias: 'bastion', mode: 'jump' },
    ] as CollectionNode[];
    expect(loginCommand(source, hosts)).toBe('ssh alice@cluster-b');
    expect(loginCommand({ ...source, node: 'gate' }, hosts)).toBe(
      'ssh -t lab-gateway ssh alice@cluster-b',
    );
    expect(loginCommand({ ...source, node: 'jump' }, hosts)).toBe('ssh -J bastion alice@cluster-b');
    for (const unsure of [
      { ...source, ssh_alias: '' },
      { ...source, ssh_alias: 'x; rm -rf /' },
      { ...source, node: 'gone' },
    ])
      expect(loginCommand(unsure, hosts)).toBeNull();
  });
  it('sends a file over the way the login itself takes', () => {
    expect(sendCommand('ssh cluster-b', 'train.py')).toBe('scp train.py cluster-b:');
    expect(sendCommand('ssh -J bastion cluster-b', 'train.py')).toBe(
      'scp -J bastion train.py cluster-b:',
    );
    // Only the computer in between knows this cluster's name.
    expect(sendCommand('ssh -t lab-gateway ssh cluster-b', 'train.py')).toBe(
      `ssh lab-gateway "ssh cluster-b 'cat > train.py'" < train.py`,
    );
  });
  it('refuses unsupported drivers and a deciding per-job rule', () => {
    const { option } = fixture();
    for (const driver of ['pbs', 'lsf', 'kubernetes', 'ssh', 'plugin']) {
      expect(canCopySubmit({ ...option, source: { ...option.source, driver } })).toBe(false);
    }
    expect(
      canCopySubmit({ ...option, rule: { kind: 'perJob', effect: 'doubt', limit: 2, used: null } }),
    ).toBe(false);
  });
});

describe('job presets', () => {
  it('encodes job ids and uses only a single model present in the planner', () => {
    const { job, node } = fixture();
    const link = jobPlanLink({ ...job, id: 'cluster:123_1 & more', time_limit: null }, [node]);
    const params = new URLSearchParams(link.split('?')[1]);
    expect(params.get('from')).toBe('cluster:123_1 & more');
    expect(params.get('gpus')).toBe('4');
    expect(params.get('model')).toBe('A100');
    expect(params.has('hours')).toBe(false);
    expect(jobPlanLink({ ...job, time_limit: '1-00:00:00' }, [node])).toContain('hours=24');
    for (const model of ['A100,H100', 'unlisted', null])
      expect(jobPlanLink({ ...job, gpu_type: model }, [node])).not.toContain('model=');
  });
  it('carries the memory to ask for only where it is given', () => {
    const { job, node } = fixture();
    const link = jobPlanLink(job, [node], '', 96);
    expect(new URLSearchParams(link.split('?')[1]).get('memory')).toBe('96');
    for (const none of [jobPlanLink(job, [node]), jobPlanLink(job, [node], '', null)])
      expect(none).not.toContain('memory=');
  });
  it('deduplicates presets by the request they fill, including omitted models', () => {
    const { data, job, node } = fixture();
    data.nodes = [node];
    data.jobs = [
      { ...job, id: 'unlisted', gpu_type: 'unlisted' },
      { ...job, id: 'multi', gpu_type: 'A100,H100' },
      { ...job, id: 'unknown', gpu_type: null },
      { ...job, id: 'known', gpu_type: 'A100' },
      { ...job, id: 'known-again', gpu_type: 'A100' },
    ];
    data.recent_failures = [];
    expect(planPresets(data).map((item) => item.id)).toEqual(['unlisted', 'known']);
  });
  it('orders by submission or failure end time, falling back to observation time', () => {
    const { data, job } = fixture();
    const at = (day: number) => `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`;
    data.jobs = [
      { ...job, id: 'old', submitted_at: at(1), observed_at: at(30) },
      { ...job, id: 'recent', submitted_at: at(8), observed_at: at(30) },
      { ...job, id: 'observed', submitted_at: null, observed_at: at(6), gpu_count: 2 },
    ];
    data.recent_failures = [
      {
        ...job,
        id: 'ended',
        state: 'FAILED',
        submitted_at: at(1),
        ended_at: at(9),
        end: at(2),
        observed_at: at(30),
        gpu_count: 3,
        exit_code: null,
      },
      {
        ...job,
        id: 'end',
        state: 'FAILED',
        ended_at: null,
        end: at(7),
        observed_at: at(30),
        gpu_count: 5,
        exit_code: null,
      },
    ];
    expect(planPresets(data).map((item) => item.id)).toEqual(['ended', 'recent', 'end']);
    data.jobs = [];
    data.recent_failures[0] = {
      ...data.recent_failures[0],
      ended_at: 'invalid',
      end: null,
      submitted_at: at(1),
      observed_at: at(10),
    };
    expect(planPresets(data).map((item) => item.id)).toEqual(['ended', 'end']);
  });
  it('offers at most three distinct positive GPU shapes from own jobs and recent failures', () => {
    const { data, job } = fixture();
    data.jobs = [
      job,
      { ...job, id: 'duplicate' },
      { ...job, gpu_count: null },
      { ...job, gpu_count: 0 },
      { ...job, user: 'someone', gpu_count: 100 },
    ];
    data.recent_failures = [1, 2, 3, 5, 6].map((count) => ({
      ...job,
      id: String(count),
      state: 'FAILED',
      observed_at: job.submitted_at ?? job.observed_at,
      gpu_count: count,
      end: null,
      exit_code: null,
    }));
    expect(planPresets(data).map((item) => item.gpu_count)).toEqual([4, 1, 2]);
  });
});

it.each([8, 16])('sizes a %s-GPU submission only from the proven partition', (gpus) => {
  const { option, job, node } = fixture();
  const nodes = [
    { ...node, id: 'g1', gpu_count: 4 },
    { ...node, id: 'g2', gpu_count: 4 },
    { ...node, id: 'b1', partitions: ['big'], gpu_count: 8 },
    { ...node, id: 'b2', partitions: ['big'], gpu_count: 8 },
  ];
  const result = submitFlags(option, { gpus, gpuType: '', hours: null }, [job], nodes, 'line')!;
  expect(result.text).toBe(
    `-p gpu -q normal -A research --nodes=${gpus / 4} --ntasks-per-node=1 --gres=gpu:4`,
  );
  expect(result.notes).toEqual([t('plan.submit.srun', { count: gpus / 4 })]);
});

describe('job time limits carried into a comparison', () => {
  it('asks for twice the time of a run its time limit stopped', () => {
    const { job, node } = fixture();
    const stopped = { ...job, state: 'TIMEOUT', time_limit: '02:00:00' };
    expect(jobPlanLink(stopped, [node])).toContain('hours=4');
    expect(jobPlanLink({ ...stopped, state: 'DEADLINE' }, [node])).toContain('hours=2');
    expect(jobPlanLink({ ...stopped, time_limit: null }, [node])).not.toContain('hours=');
  });

  it.each([
    ['1-02:30:00', '26.5'],
    ['00:15:00', '0.25'],
    ['45:00', '0.75'],
    ['00:00:01', '0:01'],
    ['01:10:00', '1:10'],
    ['00:00:00', null],
    ['UNLIMITED', null],
    ['00:75:00', null],
    [null, null],
  ] as const)('uses only a positive, parseable ceiling (%s)', (limit, expected) => {
    const { job, node } = fixture();
    const target = jobPlanLink({ ...job, time_limit: limit, elapsed: '96:00:00' }, [node]);
    expect(new URLSearchParams(target.split('?')[1]).get('hours')).toBe(expected);
  });
});

it('restores an experiment and its query without accepting arbitrary navigation parameters', () => {
  const { job, node } = fixture();
  const query = new URLSearchParams({
    view: 'A & B',
    q: 'trial',
    state: 'pending',
    sort: '-gpu',
    job: job.id,
    edit: 'other',
  });
  const plan = jobPlanLink(job, [node], '#/jobs?' + query);
  const filters = new URLSearchParams(plan.split('?')[1]).get('filters')!;
  const link = originalJobLink(job, false, filters + '&edit=other&source=other');
  expect(link).toContain('view=A+%26+B');
  expect(link).toContain('sort=-gpu');
  expect(link).toContain('state=pending');
  expect(link).toContain('q=trial');
  expect(link).not.toContain('other');
  expect(originalJobLink(job, false, 'https://example.test')).toBe(
    '#/jobs?job=' + encodeURIComponent(job.id),
  );
});
