import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from './i18n';
import { planOptions } from './plan';
import type { PlanOption } from './plan';
import { queueAnswer } from './planExplanation';
import { serverDemo } from './test-server';
import type { Job } from './types';

let demo: ReturnType<typeof serverDemo>;
beforeAll(() => {
  demo = serverDemo();
});
afterEach(() => {
  vi.useRealTimers();
  setLocale('en');
});

function answer(job: Partial<Job> = {}, input: Partial<Parameters<typeof queueAnswer>[0]> = {}) {
  const options = planOptions(demo, { gpus: 1, gpuType: '', hours: null });
  const best = options.find((option) => option.source.username === 'bob' && option.qos === 'long')!;
  const queued = demo.jobs.find((item) => item.name === 'llm-sft / ablation')!;
  return queueAnswer({
    job: {
      ...queued,
      reason: 'QOSMaxGRESPerUser',
      expected_start_at: null,
      submitted_at: '2026-01-01T00:00:00Z',
      observed_at: '2026-01-01T02:00:00Z',
      ...job,
    },
    cluster: 'Cluster A',
    driver: 'slurm',
    current: true,
    offline: false,
    best,
    others: [best],
    machine: undefined,
    ...input,
  });
}
const unknown = { access: 'unknown', verdict: 'unknown' } as PlanOption;
const busy = { access: 'verified', verdict: 'busy' } as PlanOption;

describe('a queued job beside the best other place', () => {
  it('states the wait, its reason and the other place without promising a start', () => {
    expect(answer()).toEqual({
      lead: 'Submit as bob with QoS long: likely to start.',
      now: 'Waiting 2 h on Cluster A as alice: User limit.',
    });
    setLocale('zh-CN');
    expect(answer()).toEqual({
      lead: '改以 bob 登录并选 QoS long 提交：很可能开始。',
      now: '已在 Cluster A 以 alice 排队 2 小时：用户上限。',
    });
  });

  it('leaves unknown parts out and says when the job list is old', () => {
    expect(answer({ submitted_at: null, reason: null }, { best: null, others: [] })).toEqual({
      lead: t('plan.answer.only'),
      now: 'Waiting on Cluster A as alice.',
    });
    const old = answer({}, { current: false, best: null, others: [busy], offline: true });
    expect(old).toEqual({ lead: null, now: 'Last seen waiting on Cluster A as alice.' });
  });

  it('says why waiting looks best only when every other place could be estimated', () => {
    expect(answer({}, { best: null, others: [busy] }).lead).toBe(t('plan.answer.stay'));
    const doubtful = answer({}, { best: null, others: [busy, unknown] });
    expect(doubtful.lead).toBe(t('plan.answer.unknown', { count: 1 }));
    const machine = { name: 'lab-server', free: 2, unknown: 1 };
    expect(answer({}, { best: null, machine }).lead).toContain('lab-server has ≥ 2 matching GPUs');
  });

  it('offers no other queue for a wait the job itself asks for', () => {
    const held = answer({ reason: 'Dependency' });
    expect(held.lead).toBe(t('plan.answer.blocked'));
  });

  it('adds a start estimate only while it is ahead', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
    expect(answer({ expected_start_at: '2026-01-01T05:00:00Z' }).now).toContain('in ~3 h');
    expect(answer({ expected_start_at: '2026-01-01T01:00:00Z' }).now).not.toContain('expects');
  });
});
