// @vitest-environment jsdom
import { serverDashboard } from './test-server';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DiagnosticRows } from './ConnectionChecks';
import { shown } from './sourceCheck';
import { sourceState } from './labels';
import { PlanPage } from './pages/Plan';
import { setLocale, t } from './i18n';
import { groupsOf } from './groups';
import type { Source, Dashboard } from './types';
import type { Ctx } from './pages/shared';

const source: Source = {
  id: 'a-alice',
  name: 'Example cluster',
  driver: 'slurm',
  kind: 'cluster',
  cluster_id: 'a',
  username: 'alice',
  ssh_alias: 'cluster-a',
  credential: '',
  enabled: true,
  status: 'ready',
  last_success: new Date().toISOString(),
  last_attempt: null,
  error: null,
  interval_minutes: 10,
  capabilities: ['jobs', 'nodes', 'qos_access', 'qos_limits'],
  qos: [],
};

describe('optional capabilities', () => {
  it('keeps missing history and inventory out of the anomaly count', () => {
    const partial = {
      ...source,
      capabilities: ['jobs'],
      warnings: [{ code: 'history_unavailable' }, { code: 'nodes_unavailable' }],
    };
    expect(
      serverDashboard({
        sources: [partial],
        jobs: [],
        instances: [],
        nodes: [],
        history: [],
        mode: 'live',
        updated_at: null,
        refreshing: false,
      }).attention,
    ).toEqual([]);
    expect(sourceState(partial)).toBe('ready');
    const stale = serverDashboard({
      sources: [{ ...partial, stale: true }],
      jobs: [],
      instances: [],
      nodes: [],
      history: [],
      mode: 'live',
      updated_at: null,
      refreshing: false,
    }).attention!;
    expect(stale.map((item) => [item.kind, item.severity])).toEqual([['source_stale', 'warn']]);
    const failed = serverDashboard({
      sources: [{ ...partial, failures: 2, error: { code: 'ssh_failed' } }],
      jobs: [],
      instances: [],
      nodes: [],
      history: [],
      mode: 'live',
      updated_at: null,
      refreshing: false,
    }).attention!;
    expect(failed.map((item) => [item.kind, item.severity])).toEqual([['source_failed', 'error']]);
  });
  it('renders the same failure and repair messages returned by doctor', () => {
    setLocale('en');
    const html = renderToStaticMarkup(
      <DiagnosticRows
        rows={[
          shown({
            id: 'ssh_alias',
            state: 'failed',
            label: { en: 'SSH alias resolves' },
            detail: { en: 'Check HostName.' },
          }),
        ]}
      />,
    );
    expect(html).toContain('SSH alias resolves');
    expect(html).toContain('Check HostName.');
    expect(html).toContain('class="failed"');
  });
});

it('shows unknown access and queues with no access in words, behind nothing but the row', () => {
  setLocale('en');
  const data: Dashboard = serverDashboard({
    mode: 'live',
    sources: [
      {
        ...source,
        qos: [
          { name: 'allowed', access: 'verified', limits: {}, origin: 'test' },
          { name: 'unverified', access: 'unknown', limits: {}, origin: 'test' },
          { name: 'denied', access: 'not_associated', limits: {}, origin: 'test' },
          { name: 'restricted', access: 'not_associated', limits: {}, origin: 'test' },
        ],
      },
    ],
    jobs: [],
    instances: [],
    nodes: [],
    history: [],
    updated_at: null,
    refreshing: false,
  });
  const ctx = { data, groups: groupsOf(data), demo: false } as unknown as Ctx;
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<PlanPage ctx={ctx} />);
  const table = root.querySelector('.plan-options .plan-queues')!;
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')].filter((row) =>
    row.querySelector('.plan-verdict'),
  );
  const verdict = (name: string) =>
    rows.find((row) => row.cells[0].textContent === name)!.cells[3].textContent;
  expect(rows.map((row) => row.cells[0].textContent).slice(-2)).toEqual(['denied', 'restricted']);
  expect(verdict('denied')).toBe(t('plan.verdict.denied'));
  expect(verdict('restricted')).toBe(t('plan.verdict.denied'));
  // Unchecked access stays in place: its estimate is not known and a note says why.
  expect(verdict('unverified')).toBe(t('plan.verdict.unknown'));
  expect(table.parentElement!.parentElement!.textContent).toContain(t('plan.accessNote'));
  expect(root.textContent).toContain('allowed');
});
