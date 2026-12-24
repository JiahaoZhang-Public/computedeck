// @vitest-environment jsdom
// Where to run, when a place was only partly read: what is known to be free, said as "at least".
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { PlanPage } from './pages/Plan';
import type { Ctx } from './pages/shared';
import { serverDashboard, serverDemo } from './test-server';
import type { ComputeNode, Source } from './types';

const now = new Date().toISOString();
const login = (id: string, name: string): Source => ({
  id: `${id}-alice`,
  name,
  driver: 'slurm',
  kind: 'cluster',
  cluster_id: id,
  username: 'alice',
  ssh_alias: `cluster-${id}`,
  credential: '',
  enabled: true,
  status: 'ready',
  last_success: now,
  last_attempt: null,
  error: null,
  interval_minutes: 10,
  capabilities: ['jobs', 'nodes', 'qos_limits', 'qos_access'],
  qos: [{ name: 'normal', access: 'verified', origin: 'test', limits: {} }],
});
/** A node of 8 GPUs; null is one that did not say how many are taken. */
const node = (cluster: string, name: string, taken: number | null): ComputeNode => ({
  id: `${cluster}:${name}`,
  source_id: `${cluster}-alice`,
  cluster_id: cluster,
  name,
  state: 'mixed',
  gpu_count: 8,
  gpu_allocated: taken,
  gpu_type: 'A100',
  cpu_count: 32,
  cpu_allocated: 0,
  partitions: ['gpu'],
  observed_at: now,
});

/** Two clusters with one node each not read; then with the example machine, one GPU not read. */
let clusters: ReturnType<typeof serverDashboard>;
let withMachine: ReturnType<typeof serverDashboard>;
beforeAll(() => {
  const demo = serverDemo();
  const machine = demo.sources.find((source) => source.driver === 'ssh')!;
  const data = {
    mode: 'live' as const,
    sources: [login('a', 'Cluster A'), login('b', 'Cluster B')],
    jobs: [],
    instances: [],
    nodes: [node('a', 'g1', 0), node('a', 'g2', null), node('b', 'g1', 4), node('b', 'g2', null)],
    history: [],
    updated_at: now,
    refreshing: false,
  };
  clusters = serverDashboard(data);
  withMachine = serverDashboard({
    ...data,
    sources: [...data.sources, machine],
    instances: demo.instances.filter((item) => item.source_id === machine.id),
  });
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  setLocale('en');
  history.replaceState(null, '', '#/plan');
  vi.unstubAllGlobals();
});

async function open(data: typeof clusters, gpus: number, memory?: number) {
  history.replaceState(null, '', `#/plan?gpus=${gpus}${memory ? `&memory=${memory}` : ''}`);
  const ctx = { data, groups: groupsOf(data), demo: false, copy: vi.fn() } as unknown as Ctx;
  await act(async () => root.render(<PlanPage ctx={ctx} />));
}
const answer = () => container.querySelector('.plan-answer')!.textContent;
const row = (name: string) =>
  [...container.querySelectorAll('.plan-place')].find(
    (place) => place.querySelector('.item-name')!.textContent === name,
  )!;
const some = (count: number, model: string) => ({
  amount: t('plan.amount', { count, model }),
});

describe.each(['en', 'zh-CN'] as const)('a place only partly read, in %s', (locale) => {
  beforeEach(() => setLocale(locale));

  it('says at least what is known to be free of a cluster, in the answer and its row', async () => {
    await open(clusters, 1);
    expect(answer()).toContain(t('plan.free.part', some(8, 'A100')));
    expect(row('Cluster B').textContent).toContain(t('plan.row.free.part', some(4, 'A100')));
    // The queue's own explanation says it in the same words.
    expect(container.textContent).toContain(t('plan.why.possibleLimit.part', { free: 8 }));
    // No "8+": the words say it.
    expect(container.textContent).not.toMatch(/\d\+/);
  });

  it('says the same of a machine, in its row and in what the row opens to', async () => {
    // A machine with room starts at once, so it answers one GPU; for two it is a row.
    await open(withMachine, 2);
    const machine = row('lab-server');
    expect(machine.textContent).toContain(t('plan.row.free.part', some(1, 'L4')));
    await act(async () => machine.querySelector<HTMLButtonElement>('.item-open')!.click());
    expect(machine.textContent).toContain(t('plan.machineFree.part', { free: 1, total: 4 }));
  });

  it('says unknown, not at least, where what was read falls short of the request', async () => {
    await open(clusters, 12);
    for (const name of ['Cluster A', 'Cluster B']) {
      expect(row(name).textContent).toContain(t('plan.row.freeUnknown'));
      expect(row(name).textContent).not.toContain(t('plan.row.free.part', some(8, 'A100')));
    }
  });
});

describe.each(['en', 'zh-CN'] as const)('a request that asks for memory, in %s', (locale) => {
  beforeEach(() => setLocale(locale));

  /** The two clusters, their nodes read whole; `free` GB of 512 on each node that says memory. */
  const sized = (free: Record<string, number>) => ({
    ...clusters,
    nodes: clusters.nodes.map((item) => ({
      ...item,
      gpu_allocated: 0,
      ...(item.cluster_id in free && {
        memory_mb: 512 * 1024,
        memory_allocated_mb: (512 - free[item.cluster_id]) * 1024,
      }),
    })),
  });
  const unread = (places: string) => t('plan.memory.unread', { places });

  it('says once, of the place offered, that its memory was not checked', async () => {
    await open(sized({}), 1, 192);
    expect(answer()!.split(unread('Cluster A'))).toHaveLength(2);
    // Without a memory request there is nothing to have checked.
    await open(sized({}), 1);
    expect(answer()).not.toContain(unread('Cluster A'));
  });

  it('says nothing of the kind where the nodes say their memory', async () => {
    await open(sized({ a: 512, b: 512 }), 1, 192);
    expect(answer()).not.toContain(unread('Cluster A'));
  });

  it('gives free GPUs without the memory free as what stops it', async () => {
    await open(sized({ a: 100, b: 100 }), 8, 192);
    expect(answer()).toContain(t('plan.stop.memory', { place: 'Cluster A', memory: 192 }));
    expect(row('Cluster A').textContent).toContain(t('plan.verdict.memoryShort'));
    await open(sized({ a: 100, b: 100 }), 8, 600);
    expect(answer()).toContain(t('plan.stop.tooLarge', { place: 'Cluster A', memory: 600 }));
    expect(row('Cluster A').textContent).toContain(t('plan.verdict.memory'));
  });

  it('offers as many GPUs as have the memory beside them, where fewer than asked do', async () => {
    // One node has the memory, and 4 free GPUs; the others have 8 each and 100 GB.
    const data = sized({ a: 100, b: 100 });
    const nodes = data.nodes.map((item, index) =>
      index ? item : { ...item, gpu_allocated: 4, memory_allocated_mb: 0 },
    );
    await open({ ...data, nodes }, 8, 192);
    expect(answer()).toContain(t('plan.alt.gpus.button', { count: 4 }));
  });
});
