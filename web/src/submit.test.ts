import { afterEach, describe, expect, it } from 'vitest';
import { setLocale, t } from './i18n';
import { uniqueNodes } from './domain';
import { planOptions } from './plan';
import type { PlanRequest, Verdict } from './plan';
import { canCopySubmit, jobPlanLink, originalJobLink, planPresets, submitFlags } from './submit';
import { serverDemo } from './test-server';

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

describe('copy-only Slurm flags', () => {
  it('uses this login’s unambiguous jobs and scheduler model spelling', () => {
    const { option, job, node } = fixture();
    const result = submitFlags(option, request, [job], [node], 'line')!;
    expect(result).toEqual({
      text: '-q normal -p gpu -A research --gres=gpu:A100:4 -t 1-00:30:00',
      notes: [],
    });
    expect(result.text).not.toMatch(/sbatch|srun|#|\n/);
  });
  it('does not borrow account or partition from another cluster, user or QoS', () => {
    const { option, job, node } = fixture();
    const jobs = [
      { ...job, source_id: 'other', cluster_id: 'other' },
      { ...job, user: 'bob' },
      { ...job, qos: 'other' },
    ];
    const result = submitFlags(option, request, jobs, [node], 'line')!;
    expect(result.text).toBe('-q normal --gres=gpu:A100:4 -t 1-00:30:00');
    expect(result.notes).toEqual([t('plan.submit.unknown', { flags: '-p, -A' })]);
  });
  it.each(['en', 'zh-CN'] as const)(
    'copies the option QoS and node model with no own jobs, with one combined note (%s)',
    (locale) => {
      setLocale(locale);
      const { option, node } = fixture();
      const result = submitFlags(option, request, [], [node], 'line')!;
      expect(result).toEqual({
        text: '-q normal --gres=gpu:A100:4 -t 1-00:30:00',
        notes: [t('plan.submit.unknown', { flags: '-p, -A' })],
      });
    },
  );
  it.each([null, '', 'unsafe;name', 'unsafe\n#SBATCH --exclusive'])(
    'omits a missing or unsafe QoS %s with a note',
    (qos) => {
      const { option, node } = fixture();
      const result = submitFlags({ ...option, qos }, request, [], [node], 'line')!;
      expect(result.text).toBe('--gres=gpu:A100:4 -t 1-00:30:00');
      expect(result.notes).toEqual([t('plan.submit.unknown', { flags: '-q, -p, -A' })]);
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
    expect(ambiguous.notes).toContain(t('plan.submit.model'));
    const same = submitFlags(option, request, [], [node, { ...second, gpu_type: 'A100' }], 'line')!;
    expect(same.text).toContain('--gres=gpu:A100:4');
    expect(same.notes).not.toContain(t('plan.submit.model'));
  });
  it('uses account and partition from a same-account twin and rejects conflicting twin values', () => {
    const { option, job, node } = fixture();
    const twin = { ...job, source_id: 'twin' };
    expect(submitFlags(option, request, [twin], [node], 'line')!.text).toBe(
      '-q normal -p gpu -A research --gres=gpu:A100:4 -t 1-00:30:00',
    );
    const conflict = submitFlags(
      option,
      request,
      [job, { ...twin, partition: 'other', account: 'other' }],
      [node],
      'line',
    )!;
    expect(conflict.text).not.toMatch(/-p | -A /);
    expect(conflict.notes).toEqual([t('plan.submit.unknown', { flags: '-p, -A' })]);
  });
  it('omits conflicting accounts and partitions, and partitions without a healthy matching node', () => {
    const { option, job, node } = fixture();
    expect(
      submitFlags(
        option,
        request,
        [job, { ...job, account: 'other', partition: 'other' }],
        [node],
        'line',
      )!.text,
    ).toBe('-q normal --gres=gpu:A100:4 -t 1-00:30:00');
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
      expect(result.notes).toContain(t('plan.submit.model'));
    },
  );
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
      expect(result.text).not.toMatch(/exclusive|;id|\$\(/);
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
    expect(result.text).toContain('--nodes=2 --gres=gpu:A100:8');
    const ordinary = submitFlags(option, request, [job], [{ ...node, gpu_allocated: 6 }], 'line')!;
    expect(ordinary.text).not.toContain('--nodes');
    expect(ordinary.notes).not.toContain(t('plan.submit.multiNode'));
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
    expect(partial.text).not.toContain('--nodes');
    expect(partial.notes).toContain(t('plan.submit.multiNode'));
  });
  it.each(['en', 'zh-CN'] as const)(
    'keeps unknown notes outside copied text in both formats (%s)',
    (locale) => {
      setLocale(locale);
      const { option, job, node } = fixture();
      const jobs = [{ ...job, partition: null, account: '' }];
      const line = submitFlags(option, request, jobs, [node], 'line')!;
      const header = submitFlags(option, request, jobs, [node], 'header')!;
      expect(line.text).toBe('-q normal --gres=gpu:A100:4 -t 1-00:30:00');
      // The script comes last: flags after its name would be the script's own.
      expect(submitFlags(option, request, jobs, [node], 'command')!.text).toBe(
        `sbatch ${line.text} your-job.sh`,
      );
      expect(header.text).toBe(
        ['#SBATCH -q normal', '#SBATCH --gres=gpu:A100:4', '#SBATCH -t 1-00:30:00'].join('\n'),
      );
      expect(line.notes).toContain(t('plan.submit.unknown', { flags: '-p, -A' }));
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
    expect(planPresets(data).map((item) => item.id)).toEqual([
      'ended',
      'recent',
      'end',
      'observed',
    ]);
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
  it('offers at most four distinct positive GPU shapes from own jobs and recent failures', () => {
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
    expect(planPresets(data).map((item) => item.gpu_count)).toEqual([4, 1, 2, 3]);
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
  expect(result.text).toBe(`-q normal -p gpu -A research --nodes=${gpus / 4} --gres=gpu:4`);
  expect(result.notes).toEqual([]);
});

describe('job time limits carried into a comparison', () => {
  it.each([
    ['1-02:30:00', '26.5'],
    ['00:15:00', '0.25'],
    ['45:00', '0.75'],
    ['00:00:01', String(1 / 60)],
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
