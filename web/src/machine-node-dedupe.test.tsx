// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { machineOptions, machineSamples, lowUseInstances } from './plan';
import { CloudPage } from './pages/Cloud';
import { InstanceDetail } from './pages/Details';
import type { Ctx } from './pages/shared';
import { serverDashboard, serverDemo } from './test-server';
import type { Dashboard } from './types';

let demo: ReturnType<typeof serverDemo>;
beforeAll(() => {
  demo = serverDemo();
});
afterEach(() => {
  setLocale('en');
});

function fixture() {
  const data = structuredClone(demo);
  const item = data.instances.find((i) => i.name === 'node-console')!;
  const ctx = {
    data,
    groups: groupsOf(data),
    group: 'all',
    query: '',
    demo: false,
    searchRef: { current: null },
    setQuery: vi.fn(),
    setGroup: vi.fn(),
  } as unknown as Ctx;
  return { data, item, ctx };
}

function element(html: string) {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

/** The machines Where to run offers, by name. */
const offered = (data: Dashboard) =>
  machineOptions(data, { gpus: 1, gpuType: '', hours: null }).map(({ instance }) => instance.name);

describe.each(['en', 'zh-CN'] as const)('machine/node identity in %s', (locale) => {
  it('keeps the scheduler-node note in the drawer, not the machine row, and hardware checks enabled', () => {
    setLocale(locale);
    const { item, ctx } = fixture();
    const note = t('instance.sameNode', { node: 'a-gpu-01', cluster: 'Cluster A' });
    const page = element(renderToStaticMarkup(<CloudPage ctx={ctx} />));
    const row = [...page.querySelectorAll('.item')].find((r) =>
      r.textContent?.includes(item.name),
    )!;
    // The row stays one line and opens the drawer, which gives the full explanation.
    const name = row.querySelector('button')!;
    expect(name.getAttribute('data-detail-key')).toBe('instance');
    expect(name.getAttribute('data-detail-id')).toBe(item.id);
    expect(row.textContent).not.toContain('On cluster node a-gpu-01');
    expect(row.textContent).not.toContain(note);
    const detail = element(
      renderToStaticMarkup(
        <InstanceDetail
          item={item}
          ctx={ctx}
          onProbe={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />,
      ),
    );
    expect(detail.textContent).toContain(note);
    const probe = [...detail.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(t('instance.probe')),
    )!;
    expect(probe).toBeTruthy();
    expect(probe.disabled).toBe(false);
    expect(detail.textContent).toContain(t('instance.gpusBusy'));
  });

  it('removes scheduler-managed SSH machines from free-machine options and stale hints', () => {
    const { data } = fixture();
    const machine = data.instances.find((i) => i.name === 'lab-server')!;
    expect(offered(data)).toContain('lab-server');
    machine.ssh_endpoint = { host: '192.0.2.31', port: 22 };
    machine.host_name = 'a-gpu-01';
    // Addresses only match within one route: through the campus jump host, the same IP may
    // be a different machine, so no link forms while the Lab server keeps its route.
    const routed = serverDashboard(data);
    expect(routed.instances.find((i) => i.id === machine.id)!.same_node).toBeUndefined();
    data.sources.find((s) => s.id === machine.source_id)!.node = '';
    const linked = serverDashboard(data);
    const item = linked.instances.find((i) => i.id === machine.id)!;
    expect(item.same_node?.name).toBe('a-gpu-01');
    expect(offered(linked)).not.toContain('lab-server');
    item.gpus_observed_at = null;
    expect(machineSamples(linked).staleCount).toBe(0);
    item.hourly_cost = 1;
    item.low_use = {
      state: 'low',
      since: null,
      covered_minutes: 60,
      samples: 7,
      origin: 'source',
      reason: null,
    };
    expect(lowUseInstances([item])).toEqual([]);
    expect(linked.summary.unmeasured.some((r) => r.subject.id === item.id)).toBe(false);
  });

  it('keeps a different host on a reused address available as an unscheduled machine', () => {
    setLocale(locale);
    const { data, ctx } = fixture();
    const machine = data.instances.find((i) => i.name === 'lab-server')!;
    machine.ssh_endpoint = { host: '192.0.2.31', port: 22 };
    machine.host_name = 'other-box';
    const separate = serverDashboard(data);
    const item = separate.instances.find((i) => i.id === machine.id)!;
    expect(item.same_node).toBeUndefined();
    expect(offered(separate)).toContain('lab-server');
    const page = element(renderToStaticMarkup(<CloudPage ctx={{ ...ctx, data: separate }} />));
    const row = [...page.querySelectorAll('.item')].find((r) =>
      r.textContent?.includes(item.name),
    )!;
    expect(row.textContent).not.toContain(
      t('instance.sameNode', { node: 'a-gpu-01', cluster: 'Cluster A' }),
    );
  });
});
