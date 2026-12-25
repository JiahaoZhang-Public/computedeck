// @vitest-environment jsdom
import { serverDashboard, serverDemo } from './test-server';
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { groupsOf } from './groups';
import { dateTime, relativeTime } from './domain';
import { listText, setLocale, t } from './i18n';
import { jobReason } from './jobFacts';
import { planOptions } from './plan';
import { contradictionText, duration, joined } from './planExplanation';
import { PlanPage } from './pages/Plan';
import type { Ctx } from './pages/shared';
import type { Dashboard, Job, QosLimit, Source } from './types';

const source: Source = {
  id: 'cluster-a-alice',
  name: 'Cluster A',
  driver: 'slurm',
  kind: 'cluster',
  cluster_id: 'cluster-a',
  username: 'alice',
  ssh_alias: 'cluster-a',
  credential: '',
  enabled: true,
  status: 'ready',
  last_success: new Date().toISOString(),
  last_attempt: null,
  error: null,
  interval_minutes: 10,
  capabilities: ['jobs', 'nodes', 'qos_limits', 'qos_access'],
  qos: [
    { name: 'normal', access: 'verified', limits: { MaxTRESPU: 'gres/gpu=8' }, origin: 'test' },
  ],
};

function planContext(login: Source, jobs: Job[] = []) {
  const data: Dashboard = serverDashboard({
    mode: 'live',
    sources: [login],
    jobs,
    instances: [],
    nodes: [
      {
        id: 'cluster-a:gpu-1',
        source_id: login.id,
        cluster_id: login.cluster_id,
        name: 'gpu-1',
        state: 'idle',
        gpu_count: 4,
        gpu_allocated: 0,
        gpu_type: 'A100',
        cpu_count: 32,
        cpu_allocated: 0,
        partitions: ['gpu'],
        observed_at: login.last_success,
      },
    ],
    history: [],
    updated_at: null,
    refreshing: false,
  });
  return { data, groups: groupsOf(data), demo: false } as unknown as Ctx;
}

function renderPlan(login: Source, jobs: Job[] = []) {
  return renderToStaticMarkup(<PlanPage ctx={planContext(login, jobs)} />);
}

afterEach(() => setLocale('en'));

/**
 * The queue rows, without the headings and notes between them: in the fold for the answer's
 * cluster, in the list of places for the others.
 */
const queueRows = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLTableRowElement>('.plan-queues tbody tr')].filter((row) =>
    row.querySelector('.plan-verdict'),
  );
/** What is said of a queue under its table: by name, where the table has several. */
const noteOf = (row: Element) => {
  const notes: Element[] = [];
  let next = row.closest('.table-wrap')!.nextElementSibling;
  for (; next && !next.matches('.table-wrap'); next = next.nextElementSibling)
    if (next.matches('.plan-about')) notes.push(next);
  const name = row.querySelector('td')!.textContent;
  return (
    notes.find((note) => {
      const said = note.querySelector(':scope > strong');
      return !said || said.textContent === name;
    }) ?? null
  );
};
/** An option's row and what is said of it, where its reasons are kept. */
function optionText(row: Element) {
  return `${row.textContent}${noteOf(row)?.textContent ?? ''}`;
}

describe.each(['en', 'zh-CN'] as const)('planner explanations in %s', (locale) => {
  it('says once under the table how many GPUs are on demand, only for the selected model', async () => {
    setLocale(locale);
    const context = planContext(source);
    context.data.nodes[0].state = 'IDLE+CLOUD+POWERED_DOWN';
    context.data = serverDashboard(context.data);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const previous = window.location.href;
    try {
      window.history.replaceState(null, '', '#/plan?model=A100');
      await act(async () => root.render(<PlanPage ctx={context} />));
      const sentence = t('plan.why.onDemand', { count: 4 });
      const row = queueRows(container)[0];
      expect(optionText(row)).toContain(t('plan.why.busy', { free: 0 }));
      expect(optionText(row)).not.toContain(sentence);
      expect(container.textContent!.split(sentence)).toHaveLength(2);
      expect(sentence).toMatch(/[.。]$/);
      await act(async () => {
        window.history.replaceState(null, '', '#/plan?model=H100');
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(container.textContent).not.toContain(sentence);
      expect(container.textContent).not.toContain(t('clusters.moreOnDemand', { count: 4 }));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      window.history.replaceState(null, '', previous);
    }
  });

  it('explains degradation without saying a known QoS limit is unknown', () => {
    setLocale(locale);
    const root = page(renderPlan({ ...source, cluster_state: 'degraded' }));
    const best = root.querySelector('.plan-best')!;
    expect(best.querySelector('h2')!.textContent).toBe(
      t('plan.head.maybe', { place: 'Cluster A' }),
    );
    expect(best.textContent).toContain(t('plan.why.degraded'));
    expect(best.textContent).not.toContain(t('plan.room.unknown'));
    expect(root.textContent).not.toContain(t('plan.why.possibleLimit', { free: 4 }));
  });

  it('explains unknown access separately from a known QoS limit', () => {
    setLocale(locale);
    const html = renderPlan({
      ...source,
      qos: [{ ...source.qos[0], access: 'unknown' }],
    });
    expect(html).toContain(t('plan.accessNote'));
    expect(html).not.toContain(t('plan.why.possibleLimit', { free: 4 }));
  });

  it('still explains when the QoS limit really is unknown', () => {
    setLocale(locale);
    const root = page(renderPlan({ ...source, qos: [{ ...source.qos[0], limits: {} }] }));
    expect(root.querySelector('.plan-best')!.textContent).toContain(t('plan.room.unknown'));
    expect(optionText(queueRows(root)[0])).toContain(t('plan.why.possibleLimit', { free: 4 }));
  });
});

const pending = (extra: Partial<Job> = {}): Job => ({
  id: 'cluster-a:1',
  source_id: source.id,
  cluster_id: source.cluster_id,
  name: 'train',
  user: 'alice',
  account: '',
  partition: 'gpu',
  qos: 'normal',
  state: 'PENDING',
  gpu_count: 8,
  gpu_type: 'A100',
  cpu_count: 8,
  node: null,
  elapsed: '',
  reason: 'Priority',
  gpu_utilization: null,
  cpu_utilization: null,
  memory_utilization: null,
  observed_at: source.last_success,
  ...extra,
});
function page(html: string) {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

describe.each(['en', 'zh-CN'] as const)('honest planner presentation in %s', (locale) => {
  it.each(['QOSMaxJobsPerUserLimit', 'AssocMaxJobsLimit'])(
    'calls a login full while %s holds one of its jobs, and names the job',
    (reason) => {
      setLocale(locale);
      const root = page(renderPlan(source, [pending({ gpu_count: 1, reason })]));
      expect(queueRows(root)[0].querySelector('.plan-verdict')!.textContent).toBe(
        t('overview.may.jobs'),
      );
      expect(root.querySelector('.plan-answer')!.textContent).toContain(
        t('plan.stop.jobLimit', { place: 'Cluster A', job: 'train' }),
      );
      expect(root.querySelector('.plan-answer')!.textContent).not.toContain(reason);
    },
  );

  it.each(['QOSMaxGRESPerUser'])('explains %s in words, with the raw code on hover', (reason) => {
    setLocale(locale);
    const jobs = [pending({ gpu_count: 1, reason })];
    const request = { gpus: 1, gpuType: '', hours: null };
    const why = contradictionText(planOptions(planContext(source, jobs).data, request)[0]);
    const words = jobReason({ state: 'PENDING', reason }, 'slurm')!.label;
    expect(why.toLowerCase()).toContain(words.toLowerCase());
    expect(why).not.toContain(reason);
    const root = page(renderPlan(source, jobs));
    const row = queueRows(root)[0];
    expect(row.querySelector('.plan-verdict')!.textContent).toBe(t('plan.verdict.possible'));
    // The row holds the verdict; why is said once, with the answer above the queues.
    expect(row.textContent).not.toContain(why);
    expect(noteOf(row)?.textContent ?? '').not.toContain(why);
    const label = [...root.querySelectorAll('.plan-best > .meta [title]')].find(
      (item) => item.textContent === why,
    )!;
    expect(label.getAttribute('title')).toBe(reason);
    // Whatever the figures say, this stands under the answer.
    expect(root.querySelector('.plan-best')!.textContent).toContain(t('plan.unread'));
    expect(root.querySelector('.plan-best h2')!.textContent).toBe(
      t('plan.head.maybe', { place: 'Cluster A' }),
    );
  });

  it.each([
    ['MaxJobsPU', 'QOSMaxJobsPerUserLimit', 'jobs'],
    ['MaxSubmitJobsPU', 'QOSMaxSubmitJobPerUserLimit', 'submit'],
  ] as const)('does not claim room when %s is reached', (key, reason, kind) => {
    setLocale(locale);
    const login = {
      ...source,
      qos: [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu=8', [key]: '1' } }],
    };
    const root = page(
      renderPlan(login, [
        pending({ id: 'running', state: 'RUNNING', gpu_count: 1 }),
        pending({ gpu_count: 1, reason }),
      ]),
    );
    const row = queueRows(root)[0];
    expect(row.querySelector('.plan-verdict')!.textContent).toBe(t('plan.verdict.limit'));
    expect(optionText(row)).toContain(
      t(`plan.why.${kind}`, { limit: 1, used: kind === 'jobs' ? 1 : 2 }),
    );
    expect(optionText(row)).not.toContain(t('plan.why.contradiction', { job: 'train', reason }));
  });

  it.each([
    ['slurm', 'SiteSpecificCode'],
    ['pbs', 'Not Running: Insufficient amount of resource: ngpus'],
    ['slurm', 'Priority'],
  ] as const)(
    'keeps the %s scheduler’s own reason on hover of what the queued jobs ask for: %s',
    (driver, reason) => {
      setLocale(locale);
      const root = page(renderPlan({ ...source, driver }, [pending({ gpu_count: 1, reason })]));
      const row = queueRows(root)[0];
      const label = noteOf(row)!.querySelector('[title]')!;
      expect(label.getAttribute('title')).toBe(reason);
      expect(label.textContent).toBe(
        t('plan.queuedThere', { amount: t('plan.amount.any', { count: 1 }) }),
      );
      // The page puts no words of its own to a reason.
      expect(root.textContent).not.toContain(reason);
    },
  );

  it('shows unknown access on each queue, says why once and recommends none', () => {
    setLocale(locale);
    const root = page(
      renderPlan({
        ...source,
        qos: ['normal', 'long'].map((name) => ({
          ...source.qos[0],
          name,
          access: 'unknown',
        })),
      }),
    );
    const rows = queueRows(root);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const verdict = row.querySelector('.plan-verdict')!;
      expect(verdict.textContent).toBe(t('plan.verdict.unknown'));
      expect(verdict.classList.contains('ok')).toBe(false);
      expect(verdict.classList.contains('wait')).toBe(false);
    }
    const note = t('plan.accessNote');
    expect(root.querySelector('.plan-options .plan-detail')!.textContent!.split(note)).toHaveLength(
      2,
    );
    // An unchecked option is not offered as the best estimate.
    expect(root.querySelector('.plan-best')).toBeNull();
  });

  it('uses a wait tone and no best card when the queue consumes the room', () => {
    setLocale(locale);
    const root = page(renderPlan(source, [pending()]));
    expect(root.querySelector('.plan-best')).toBeNull();
    const verdict = queueRows(root)[0].querySelector('.plan-verdict')!;
    expect(verdict.classList.contains('wait')).toBe(true);
    expect(verdict.textContent).toBe(t('plan.verdict.behind'));
    expect(root.textContent).toContain(t('plan.why.behindFull', { queued: 8 }));
  });

  it('uses singular GPU units for one GPU of queue room', () => {
    setLocale(locale);
    const login = {
      ...source,
      qos: [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu=1' } }],
    };
    const root = page(renderPlan(login, [pending({ gpu_count: 1 })]));
    expect(root.textContent).toContain(t('plan.why.behindFull', { queued: 1 }));
    expect(root.textContent).not.toContain('1 GPUs');
  });

  it('shows unknown demand without inventing zero or a likely verdict', () => {
    setLocale(locale);
    const root = page(renderPlan(source, [pending({ gpu_count: null })]));
    expect(root.textContent).toContain(t('plan.why.queueUnknown'));
    expect(root.textContent).not.toContain('— GPUs');
    for (const row of queueRows(root))
      expect(row.querySelector('.plan-verdict')!.textContent).not.toBe(t('plan.verdict.likely'));
    expect(root.querySelector('h2')!.textContent).toBe(
      t('plan.head.maybe', { place: 'Cluster A' }),
    );
    // The answer says so too rather than inventing a number.
    expect(root.querySelector('.plan-best')!.textContent).toContain(t('plan.why.queueUnknown'));
    const stale = page(renderPlan({ ...source, stale: true }, [pending()]));
    expect(stale.querySelector('.plan-best')).toBeNull();
    expect(stale.textContent).not.toContain('Priority');
    expect(stale.textContent).not.toContain(t('plan.why.queueUnknown'));
  });

  it('shows matching queue arithmetic for a model-specific limit', async () => {
    setLocale(locale);
    const ctx = planContext(
      {
        ...source,
        qos: [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu:a100=8' } }],
      },
      [
        pending({ id: 'running', state: 'RUNNING', gpu_count: 4 }),
        pending({ id: 'other-model', gpu_type: 'H100', gpu_count: 8 }),
        pending({ id: 'matching', gpu_count: 2 }),
      ],
    );
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<PlanPage ctx={ctx} />));
      await act(async () => {
        const model = container.querySelector('select')!;
        model.value = 'A100';
        model.dispatchEvent(new Event('change', { bubbles: true }));
        const gpus = container.querySelector<HTMLInputElement>('.plan-form input')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(gpus, '4');
        gpus.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const row = queueRows(container)[0];
      expect(row.textContent).toContain(t('plan.verdict.behind'));
      // Two matching GPUs wait in the queue, not the ten of every model.
      expect(optionText(row)).toContain(t('plan.why.behind', { queued: 2, left: 2 }));
      expect(optionText(row)).not.toContain(t('plan.why.behind', { queued: 10, left: 0 }));
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each<Partial<QosLimit>>([
    { access: 'not_associated' as const },
    { limits: { MaxTRESPU: 'gres/gpu=0' } },
    { limits: { GrpTRES: 'gres/gpu=0' } },
  ])('omits irrelevant queue uncertainty for an ineligible option: %j', (extra) => {
    setLocale(locale);
    const root = page(
      renderPlan({ ...source, qos: [{ ...source.qos[0], ...extra }] }, [
        pending({ gpu_count: null }),
      ]),
    );
    expect(root.textContent).not.toContain(t('plan.why.queueUnknown'));
  });

  it.each([
    { qos: [{ ...source.qos[0], access: 'not_associated' as const }] },
    { qos: [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu=0' } }] },
    { qos: [{ ...source.qos[0], limits: { GrpTRES: 'gres/gpu=0' } }] },
    { stale: true },
    { cluster_state: 'unavailable' as const },
  ])('does not recommend an ineligible option: %j', (extra) => {
    setLocale(locale);
    expect(page(renderPlan({ ...source, ...extra })).querySelector('.plan-best')).toBeNull();
  });

  it('keeps denied options collapsed and out of the best estimate', () => {
    setLocale(locale);
    const root = page(
      renderPlan({
        ...source,
        qos: [{ ...source.qos[0], name: 'denied', access: 'not_associated' }, source.qos[0]],
      }),
    );
    // Its queues wait behind the fold, which starts closed.
    expect(root.querySelector('details.plan-queues-all')!.hasAttribute('open')).toBe(false);
    const row = queueRows(root).at(-1)!;
    expect(row.cells[0].textContent).toBe('denied');
    expect(row.querySelector('.plan-verdict')!.textContent).toBe(t('plan.verdict.denied'));
    expect(noteOf(row)!.textContent).toContain(t('plan.why.denied'));
    expect(root.querySelector('.plan-best .plan-command-text')!.textContent).toContain(
      '-q normal ',
    );
    // Outside the fold the answer does not mention it.
    const best = root.querySelector('.plan-best')!;
    best.querySelector('details')!.remove();
    expect(best.textContent).not.toContain('denied');
  });

  it('leads the example with the reader’s own login and shows its queue waits', () => {
    setLocale(locale);
    const data = serverDemo();
    const options = planOptions(data, { gpus: 1, gpuType: '', hours: null });
    expect(options.some((option) => option.verdict === 'behind')).toBe(true);
    const held = data.jobs.find(
      (job) => job.reason === 'QOSMaxGRESPerUser' && job.gpu_count === 16,
    )!;
    // One of her jobs waits because her job limit is full, so nothing more of hers starts there.
    expect(options.find((option) => option.source.id === 'example:cluster-a-alice')).toMatchObject({
      verdict: 'busy',
      jobLimit: { reason: 'AssocMaxJobsLimit' },
    });
    expect(
      options.find((option) => option.source.id === held.source_id && option.qos === held.qos),
    ).toMatchObject({ queuedForRoom: 0, verdict: 'likely' });
    const root = page(
      renderToStaticMarkup(<PlanPage ctx={{ data, groups: groupsOf(data), demo: true } as Ctx} />),
    );
    // The queue that lasts longest, of the reader's own login.
    const mine = options.find(
      (option) =>
        option.source.username === 'alice' && option.qos === 'long' && option.verdict === 'likely',
    )!;
    const best = root.querySelector('.plan-best')!;
    expect(best.querySelector('h2')!.textContent).toBe(
      t('plan.head.now', { place: mine.source.name }),
    );
    expect(best.querySelector('.plan-command-text')!.textContent).toContain('-q long ');
  });
});

it.each(['en', 'zh-CN'] as const)(
  'renders partial free GPUs in the row and best estimate in %s',
  async (locale) => {
    setLocale(locale);
    const context = planContext(source);
    context.data = serverDashboard({
      ...context.data,
      nodes: [
        context.data.nodes[0],
        {
          ...context.data.nodes[0],
          id: 'cluster-a:unknown',
          name: 'unknown',
          state: 'new_scheduler_state',
        },
      ],
    });
    const root = page(renderToStaticMarkup(<PlanPage ctx={context} />));
    // One of the two nodes is in a state nobody knows: what is free is a lower bound, in words.
    const free = t('plan.amount', { count: 4, model: 'A100' });
    const best = root.querySelector('.plan-best')!;
    expect(best.querySelector('h2')!.textContent).toBe(t('plan.head.now', { place: 'Cluster A' }));
    expect(best.textContent).toContain(t('plan.free.part', { amount: free }));
    // A request it cannot start keeps the cluster in the list, its count still a lower bound.
    const previous = window.location.href;
    const container = document.createElement('div');
    const live = createRoot(container);
    try {
      // Over the login's limit of 2, so the free GPUs stay a row's words.
      context.data.sources[0].qos = [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu=2' } }];
      window.history.replaceState(null, '', '#/plan?gpus=4');
      await act(async () => live.render(<PlanPage ctx={context} />));
      expect(container.querySelector('.plan-place .item-what')!.textContent).toBe(
        `${t('plan.row.free.part', { amount: free })} · ${t('plan.queue.unknown', { qos: 'normal' })}`,
      );
    } finally {
      await act(async () => live.unmount());
      window.history.replaceState(null, '', previous);
    }
  },
);

describe.each(['en', 'zh-CN'] as const)('how the answer is worked out in %s', (locale) => {
  /** A second cluster whose queue lets the login hold nothing, so it stays in the list. */
  const listed = (first: Source) => {
    const second: Source = {
      ...first,
      id: 'cluster-b-alice',
      name: 'Cluster B',
      cluster_id: 'cluster-b',
      qos: [{ ...first.qos[0], limits: { ...first.qos[0].limits, MaxTRESPU: 'gres/gpu=0' } }],
    };
    const ctx = planContext(first);
    ctx.data.sources = [ctx.data.sources[0], second];
    ctx.data.nodes = [
      ctx.data.nodes[0],
      {
        ...ctx.data.nodes[0],
        id: 'cluster-b:gpu-1',
        source_id: second.id,
        cluster_id: 'cluster-b',
      },
    ];
    ctx.data = serverDashboard(ctx.data);
    ctx.groups = groupsOf(ctx.data);
    return page(renderToStaticMarkup(<PlanPage ctx={ctx} />));
  };

  it('says in two sentences and no table how the answer was chosen', () => {
    setLocale(locale);
    const root = page(renderPlan(source));
    const how = root.querySelector('details.plan-how')!;
    expect(how.hasAttribute('open')).toBe(false);
    expect(how.querySelector('table')).toBeNull();
    expect(how.querySelector(':scope > p')!.textContent).toBe(
      joined([t('plan.how.rule'), t('plan.how.queue')]),
    );
  });

  it('names the run time asked for, and what a machine leaves out', async () => {
    setLocale(locale);
    const data = serverDemo();
    const container = document.createElement('div');
    const root = createRoot(container);
    const previous = window.location.href;
    try {
      window.history.replaceState(null, '', '#/plan?hours=2');
      await act(async () =>
        root.render(<PlanPage ctx={{ data, groups: groupsOf(data), demo: true } as Ctx} />),
      );
      expect(container.querySelector('.plan-how > p')!.textContent).toBe(
        joined([
          t('plan.how.rule.timed', { time: duration(2) }),
          t('plan.how.queue'),
          t('plan.machineHow'),
        ]),
      );
    } finally {
      await act(async () => root.unmount());
      window.history.replaceState(null, '', previous);
    }
  });

  it('dates the answer by when its GPUs were read', () => {
    setLocale(locale);
    const observed = '2026-01-01T00:00:00Z';
    const ctx = planContext(source);
    ctx.data.nodes = ctx.data.nodes.map((node) => ({ ...node, observed_at: observed }));
    const root = page(renderToStaticMarkup(<PlanPage ctx={ctx} />));
    const checked = root.querySelector(`.plan-best [title="${dateTime(observed)}"]`)!;
    expect(checked.textContent).toBe(t('plan.sampleTime', { time: relativeTime(observed) }));
  });

  it.each([
    [null, null],
    ['1440', 24],
    ['UNLIMITED', Infinity],
  ] as const)('never names a queue without its run time limit (%s)', (wall, max) => {
    setLocale(locale);
    const limits = { ...source.qos[0].limits, ...(wall ? { MaxWallPJ: wall } : {}) };
    const root = listed({ ...source, qos: [{ ...source.qos[0], limits }] });
    const [queue, cell] =
      max == null
        ? [t('plan.queue.unknown', { qos: 'normal' }), t('status.unknown')]
        : max === Infinity
          ? [t('plan.queue.noLimit', { qos: 'normal' }), t('plan.noLimit')]
          : [t('plan.queue', { qos: 'normal', time: duration(max) }), duration(max)];
    for (const part of ['.plan-best', '.plan-place .item-what'])
      expect(root.querySelector(part)!.textContent).toContain(queue);
    expect(queueRows(root)[0].cells[1].textContent).toBe(cell);
  });

  it.each([
    ['100', 1.7],
    ['00:20:00', 0.3],
  ])('rounds a %s wall limit the same way everywhere', (max, rounded) => {
    setLocale(locale);
    const root = listed({
      ...source,
      qos: [{ ...source.qos[0], limits: { ...source.qos[0].limits, MaxWallPJ: max } }],
    });
    expect(queueRows(root)[0].cells[1].textContent).toBe(duration(rounded));
    for (const part of ['.plan-best', '.plan-place .item-what'])
      expect(root.querySelector(part)!.textContent).toContain(
        t('plan.queue', { qos: 'normal', time: duration(rounded) }),
      );
  });

  it.each([
    ['gres/gpu=N', 'unlimited'],
    [null, 'unknown'],
  ] as const)('puts no GPU unit on a limit of %s', (limit, kind) => {
    setLocale(locale);
    const limits: Record<string, string> = limit ? { MaxTRESPU: limit } : {};
    const root = page(renderPlan({ ...source, qos: [{ ...source.qos[0], limits }] }));
    expect(queueRows(root)[0].cells[2].textContent).toBe(
      kind === 'unlimited'
        ? t('plan.use.noLimit', { used: 0 })
        : t('plan.use', { used: 0, limit: t('status.unknown') }),
    );
  });

  it.each([false, true])(
    'calls a cluster down only while that reading is current (stale: %s)',
    (stale) => {
      setLocale(locale);
      const ctx = planContext({ ...source, cluster_state: 'unavailable', stale });
      ctx.data.nodes = [];
      const root = page(renderToStaticMarkup(<PlanPage ctx={ctx} />));
      expect(root.querySelector('.plan-best')).toBeNull();
      expect(
        root
          .querySelector('.plan-place .item-what')!
          .textContent!.includes(t('plan.verdict.unavailable')),
      ).toBe(!stale);
    },
  );

  it.each([
    ['#/plan?hours=25', { MaxTRESPU: 'gres/gpu=8', MaxWallPJ: '1440' }, false],
    ['#/plan', { MaxTRESPU: 'gres/gpu=8', MaxJobsPU: '0' }, false],
    ['#/plan', { MaxTRESPU: 'gres/gpu=8' }, true],
  ])('writes no command where a limit rules it out (%s, %j)', async (hash, limits, stale) => {
    setLocale(locale);
    const ctx = planContext({ ...source, stale, qos: [{ ...source.qos[0], limits }] });
    const previous = window.location.href;
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      window.history.replaceState(null, '', hash);
      await act(async () => root.render(<PlanPage ctx={ctx} />));
      expect(container.querySelector('.plan-answer h2')).not.toBeNull();
      expect(container.querySelector('.plan-best')).toBeNull();
      expect(container.querySelector('.plan-answer pre')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      window.history.replaceState(null, '', previous);
    }
  });

  it('gives each place its own figures, the one to go to first', () => {
    setLocale(locale);
    const ctx = planContext(source);
    const [first] = ctx.data.sources;
    const second: Source = {
      ...first,
      id: 'cluster-b-bob',
      name: 'Cluster B',
      cluster_id: 'cluster-b',
      username: 'bob',
      qos: [{ ...first.qos[0], access: 'unknown', limits: { MaxTRESPU: 'gres/gpu=16' } }],
    };
    ctx.data.sources = [first, second];
    ctx.data.nodes = [
      ctx.data.nodes[0],
      {
        ...ctx.data.nodes[0],
        id: 'cluster-b:gpu-1',
        source_id: second.id,
        cluster_id: second.cluster_id,
        gpu_count: 8,
      },
    ];
    ctx.data = serverDashboard(ctx.data);
    ctx.groups = groupsOf(ctx.data);
    const root = page(renderToStaticMarkup(<PlanPage ctx={ctx} />));
    const best = root.querySelector('.plan-best')!;
    expect(best.querySelector('h2')!.textContent).toBe(t('plan.head.now', { place: 'Cluster A' }));
    const amount = (count: number) => t('plan.amount', { count, model: 'A100' });
    expect(best.querySelector('.free-text')!.textContent).toBe(
      t('plan.free', { amount: amount(4) }),
    );
    // The answer's own cluster is not repeated in the list below it.
    const rows = [...root.querySelectorAll('.plan-place')];
    expect(rows.map((row) => row.querySelector('.item-name')!.textContent)).toEqual(['Cluster B']);
    expect(rows[0].querySelector('.item-what')!.textContent).toBe(
      `${t('plan.row.free', { amount: amount(8) })} · ${t('plan.queue.unknown', { qos: 'normal' })}`,
    );
    expect(rows[0].querySelector('.plan-state')!.textContent).toBe(t('plan.verdict.unknown'));
  });

  it('folds other logins away, and says which of their queues have no known limits', () => {
    setLocale(locale);
    const data = serverDemo();
    const options = planOptions(data, { gpus: 1, gpuType: '', hours: null });
    const bob = options.find(
      (option) => option.source.id === 'example:cluster-a-bob' && option.qos === 'debug',
    )!;
    expect(bob.maxWallHours).toBeNull();
    expect(bob.evidence.nodes[0].at).not.toBe(bob.evidence.limits[0].at);
    const root = page(
      renderToStaticMarkup(<PlanPage ctx={{ data, groups: groupsOf(data), demo: true } as Ctx} />),
    );
    const logins = [...root.querySelectorAll('details')].find(
      (fold) =>
        fold.querySelector(':scope > summary')!.textContent ===
        t('plan.logins', { names: listText(['bob', 'carol']) }),
    )!;
    expect(logins.hasAttribute('open')).toBe(false);
    expect(logins.querySelector(':scope > p')!.textContent).toBe(t('plan.logins.rule'));
    const theirs = [...logins.querySelectorAll('h4')].find((item) => item.textContent === 'bob')!;
    const debug = [...theirs.nextElementSibling!.querySelectorAll('tr')].find(
      (row) => row.cells[0].textContent === 'debug',
    )!;
    // The run time the queue does not state reads as unknown.
    expect(debug.cells[1].textContent).toBe(t('status.unknown'));
    // Nothing at all is known of carol's limits: a line, not an empty table.
    expect(logins.textContent).toContain(
      t('plan.logins.unknown', { queues: listText(['debug', 'long', 'normal']) }),
    );
  });
});

describe.each(['en', 'zh-CN'] as const)('what the answer says and offers in %s', (locale) => {
  /** The page as it stands at an address, ready for clicks. */
  async function live(ctx: Ctx, hash: string, check: (page: HTMLElement) => Promise<void> | void) {
    setLocale(locale);
    const previous = window.location.href;
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      window.history.replaceState(null, '', hash);
      await act(async () => root.render(<PlanPage ctx={ctx} />));
      await check(container);
    } finally {
      await act(async () => root.unmount());
      window.history.replaceState(null, '', previous);
    }
  }
  const heading = (root: ParentNode) => root.querySelector('.plan-answer h2')!.textContent;
  const choice = (root: ParentNode, label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('.plan-choices button')].find(
      (button) => button.textContent === label,
    )!;

  it('counts no queue whose time limit is unknown, and offers to leave the time open', () =>
    live(planContext(source), '#/plan?hours=1', async (root) => {
      expect(heading(root)).toBe(t('plan.head.unsure'));
      expect(queueRows(root)[0].querySelector('.plan-verdict')!.textContent).toBe(
        t('plan.verdict.wallUnknown'),
      );
      expect(root.querySelector('.plan-show, .plan-command-text')).toBeNull();
      // The places that could not be judged are named, not counted.
      expect(root.querySelector('.plan-answer')!.textContent).toContain(
        t('plan.unsure', { places: listText(['Cluster A']) }),
      );
      const untimed = choice(root, t('plan.alt.untimed.button'));
      expect(untimed.nextElementSibling!.textContent).toBe(
        t('plan.alt.untimed', { place: 'Cluster A' }),
      );
      await act(async () => untimed.click());
      expect(window.location.hash).not.toContain('hours');
      expect(heading(root)).toBe(t('plan.head.now', { place: 'Cluster A' }));
      expect(root.querySelector('.plan-answer .plan-command-text')).not.toBeNull();
    }));

  it('asks for 8 hours at first only where a queue says how long a job may run', async () => {
    sessionStorage.clear();
    await live(planContext(source), '#/plan', () => {
      expect(window.location.hash).not.toContain('hours');
    });
    // The page remembers its last question.
    sessionStorage.clear();
    const limits = { ...source.qos[0].limits, MaxWallPJ: '24:00:00' };
    const timed = planContext({ ...source, qos: [{ ...source.qos[0], limits }] });
    await live(timed, '#/plan', (root) => {
      expect(window.location.hash).toContain('hours=8');
      expect(heading(root)).toBe(t('plan.head.now', { place: 'Cluster A' }));
    });
  });

  it('says free GPUs spread over nodes may wait to be together', () => {
    const ctx = planContext(source);
    const [node] = ctx.data.nodes;
    ctx.data.nodes = ['gpu-1', 'gpu-2'].map((name) => ({
      ...node,
      id: `cluster-a:${name}`,
      name,
      gpu_allocated: 2,
    }));
    ctx.data = serverDashboard(ctx.data);
    return live(ctx, '#/plan?gpus=4', (root) => {
      expect(heading(root)).toBe(t('plan.head.maybe', { place: 'Cluster A' }));
      expect(root.querySelector('.plan-best')!.textContent).toContain(t('plan.why.scattered'));
    });
  });

  it.each([
    [undefined, 'plan.alt.room'],
    ['degraded', 'plan.alt.room.maybe'],
  ] as const)('offers fewer GPUs no surer than the queue is (%s)', (cluster_state, key) =>
    live(planContext({ ...source, cluster_state }), '#/plan?gpus=8', (root) => {
      const fewer = choice(root, t('plan.alt.gpus.button', { count: 4 }));
      expect(fewer.nextElementSibling!.textContent).toBe(t(key, { place: 'Cluster A' }));
    }),
  );

  it('counts queued array tasks as tasks, and gives no end to what the array refills', () => {
    const task = (index: number, state: string) =>
      pending({
        id: `task-${index}`,
        name: 'sweep',
        state,
        gpu_count: 4,
        array_id: '7',
        array_index: String(index),
        time_limit: '01:00:00',
        observed_at: new Date().toISOString(),
        elapsed: '00:10:00',
      });
    const ctx = planContext(source, [task(0, 'RUNNING'), task(1, 'PENDING'), task(2, 'PENDING')]);
    ctx.data.nodes[0].gpu_count = 16;
    ctx.data = serverDashboard(ctx.data);
    return live(ctx, '#/plan?gpus=6', (root) => {
      const why = root.querySelector('.plan-answer')!.textContent;
      expect(why).toContain(
        t('plan.stop.held', { place: 'Cluster A', qos: 'normal', count: 4, held: 4, limit: 8 }),
      );
      expect(why).toContain(t('plan.stop.ahead.tasks', { count: 2 }));
      expect(why).not.toContain(t('plan.stop.ahead.jobs', { count: 2 }));
    });
  });

  it.each([1, 2])('names the reader’s own %i queued job(s) beside what they hold', (count) => {
    const running = pending({ id: 'running', name: 'sweep', state: 'RUNNING', gpu_count: 4 });
    const queued = Array.from({ length: count }, (_, index) =>
      pending({ id: `queued-${index}`, name: `train-${index}`, gpu_count: 2 }),
    );
    const ctx = planContext(source, [running, ...queued]);
    ctx.data.nodes[0].gpu_count = 16;
    ctx.data = serverDashboard(ctx.data);
    return live(ctx, '#/plan?gpus=6', (root) => {
      const why = root.querySelector('.plan-answer')!.textContent;
      expect(why).toContain(
        t('plan.stop.held', { place: 'Cluster A', qos: 'normal', count: 4, held: 4, limit: 8 }),
      );
      expect(why).toContain(
        count === 1
          ? t('plan.stop.ahead.job', {
              job: 'train-0',
              amount: t('plan.amount.any', { count: 2 }),
            })
          : t('plan.stop.ahead.jobs', { count: 2 }),
      );
    });
  });
});

describe.each(['en', 'zh-CN'] as const)('plan disclosure interaction in %s', (locale) => {
  it('opens and closes a place, retaining it open while polled evidence changes', async () => {
    setLocale(locale);
    const ctx = planContext(source);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const previous = window.location.href;
    try {
      // More GPUs than are free, so the cluster stays in the list and is not the answer.
      window.history.replaceState(null, '', '#/plan?gpus=8');
      await act(async () => root.render(<PlanPage ctx={ctx} />));
      const toggle = container.querySelector<HTMLButtonElement>('.plan-place [aria-expanded]')!;
      const details = document.getElementById(toggle.getAttribute('aria-controls')!)!;
      const what = () => toggle.querySelector('.item-what')!.textContent;
      const free = (count: number) =>
        `${t('plan.row.free', { amount: t('plan.amount', { count, model: 'A100' }) })} · ${t('plan.queue.unknown', { qos: 'normal' })}`;
      expect(details.hidden).toBe(true);
      await act(async () => toggle.click());
      expect(details.hidden).toBe(false);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(what()).toBe(free(4));
      const updated = {
        ...ctx,
        data: { ...ctx.data, nodes: ctx.data.nodes.map((node) => ({ ...node, gpu_allocated: 1 })) },
      };
      await act(async () => root.render(<PlanPage ctx={updated} />));
      expect(details.hidden).toBe(false);
      expect(what()).toBe(free(3));
      // The whole of the row's words is one button.
      await act(async () => toggle.click());
      expect(details.hidden).toBe(true);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      window.history.replaceState(null, '', previous);
    }
  });
});

describe('what a queue says about itself', () => {
  async function live(ctx: Ctx, hash: string, check: (root: HTMLElement) => Promise<void> | void) {
    const previous = window.location.href;
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      window.history.replaceState(null, '', hash);
      await act(async () => root.render(<PlanPage ctx={ctx} />));
      await check(container);
    } finally {
      await act(async () => root.unmount());
      window.history.replaceState(null, '', previous);
    }
  }
  const twoNodes = (ctx: Ctx, allocated: number) => {
    const [node] = ctx.data.nodes;
    ctx.data.nodes = ['gpu-1', 'gpu-2'].map((name) => ({
      ...node,
      id: `cluster-a:${name}`,
      name,
      gpu_allocated: allocated,
    }));
    ctx.data = serverDashboard(ctx.data);
    return ctx;
  };

  it('says once what the queued jobs ask for', () => {
    const root = page(renderPlan(source, [pending()]));
    expect(noteOf(queueRows(root)[0])?.textContent ?? '').not.toContain(
      t('plan.queuedThere', { amount: t('plan.amount.any', { count: 8 }) }),
    );
  });

  it('a waiting job is offered less time no surer than the queue is', () => {
    // The job already waits in queue normal, so another queue with the same limit is offered.
    const limits = { MaxTRESPU: 'gres/gpu=8', MaxWallPJ: '1440' };
    const login = {
      ...source,
      cluster_state: 'degraded' as const,
      qos: ['normal', 'other'].map((name) => ({ ...source.qos[0], name, limits })),
    };
    const ctx = planContext(login, [pending({ gpu_count: 1 })]);
    return live(ctx, '#/plan?from=cluster-a%3A1&gpus=1&hours=48', (root) => {
      const text = root.querySelector('.plan-choices')?.textContent;
      expect(text).toBeTruthy();
      // The queue can only be "may wait" here, so the choice must not claim room.
      expect(text).not.toContain(
        t('plan.alt.hours.again', { place: 'Cluster A', time: duration(24) }),
      );
    });
  });

  it('speaks of "this command" only where there is one', () => {
    const ctx = twoNodes(
      planContext({ ...source, qos: [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu=2' } }] }),
      2,
    );
    return live(ctx, '#/plan?gpus=4', (root) => {
      const row = queueRows(root)[0];
      expect(row.querySelector('.plan-show')).toBeNull();
      expect(noteOf(row)?.textContent ?? '').not.toContain(t('plan.why.scattered'));
    });
  });

  it('shows no usual wait for another login, whose waits are not the reader’s', () => {
    const theirs = { ...source, id: 'cluster-a-bob', username: 'bob' };
    const ctx = planContext(source);
    ctx.data.sources = [ctx.data.sources[0], theirs];
    ctx.data = serverDashboard(ctx.data);
    ctx.data.wait_history = {
      [theirs.id]: {
        status: 'available',
        observed_at: '2026-01-01T00:00:00Z',
        unknown_gpu_samples: 0,
        buckets: [
          {
            qos: 'normal',
            partition: 'gpu',
            gpu_min: 1,
            gpu_max: 1,
            samples: 12,
            p25_seconds: 60,
            p75_seconds: 120,
          },
        ],
      },
    } as Dashboard['wait_history'];
    const root = page(renderToStaticMarkup(<PlanPage ctx={ctx} />));
    expect(root.querySelector('.plan-queues-all')).not.toBeNull();
    expect(root.querySelector('.wait-history')).toBeNull();
  });

  it('names the reader’s longest queue though a down cluster has a longer one', () => {
    const login = {
      ...source,
      qos: [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu=8', MaxWallPJ: '120' } }],
    };
    const down = {
      ...source,
      id: 'cluster-b-alice',
      name: 'Cluster B',
      cluster_id: 'cluster-b',
      cluster_state: 'unavailable' as const,
      qos: [{ ...source.qos[0], limits: { MaxTRESPU: 'gres/gpu=8', MaxWallPJ: '7-00:00:00' } }],
    };
    const ctx = planContext(login);
    ctx.data.sources = [ctx.data.sources[0], down];
    ctx.data.nodes = [
      ctx.data.nodes[0],
      { ...ctx.data.nodes[0], id: 'cluster-b:gpu-1', source_id: down.id, cluster_id: 'cluster-b' },
    ];
    ctx.data = serverDashboard(ctx.data);
    return live(ctx, '#/plan?hours=24', (root) => {
      expect(root.querySelector('.plan-answer')!.textContent).toContain(
        t('plan.stop.wall', { place: 'Cluster A', qos: 'normal', time: duration(2) }),
      );
    });
  });
});
