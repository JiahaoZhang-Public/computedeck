// @vitest-environment jsdom
import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobsMissing } from './domain';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { CloudPage } from './pages/Cloud';
import { ClustersPage } from './pages/Clusters';
import { OverviewPage } from './pages/Overview';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { Dashboard } from './types';

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(async () => []),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setLocale('en');
});

function context(data: Dashboard) {
  return {
    data,
    groups: groupsOf(data),
    demo: false,
    group: 'all',
    query: '',
    attention: [],
    webPlugins: [],
    tools: [],
    drivers: [],
    nodes: [],
    plugin: {},
    searchRef: { current: null },
    setGroup: vi.fn(),
    setQuery: vi.fn(),
    navigate: vi.fn(),
    openJob: vi.fn(),
    openArray: vi.fn(),
    openEvent: vi.fn(),
    openInstance: vi.fn(),
    openAttention: vi.fn(),
    diagnose: vi.fn(),
    configure: vi.fn(),
    reload: vi.fn(),
    notify: vi.fn(),
  } as unknown as Ctx;
}

async function show(node: ReactNode) {
  await act(async () => root.render(node));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

/** What a note says; the spaces that keep a name on one line read as spaces. */
const said = (note: Element) => note.textContent!.replaceAll('\u00a0', ' ');

describe.each(['en', 'zh-CN'] as const)('quiet markers in %s', (locale) => {
  it('says once what a partial count on a cluster card leaves out', async () => {
    setLocale(locale);
    const data = serverDemo();
    const group = data.summary.groups['example:cluster-a'];
    group.allocated = 0;
    group.known_allocated = 0;
    await show(<ClustersPage ctx={context(data)} />);
    const line = host.querySelector('.cluster-card[aria-label="Cluster A"] .cluster-foot p')!;
    // What is known is a plain figure; the note says who is missing from it.
    expect(line.textContent).toContain(t('clusters.use.queued', { count: group.known_requested! }));
    expect(line.textContent).not.toContain('+');
    const notes = host.querySelectorAll('.partial-note');
    expect(notes).toHaveLength(1);
    expect(said(notes[0])).toContain('Cluster A · carol');
    expect(said(notes[0])).toContain(t('partial.hint'));
  });

  it('says once on the Overview who did not answer, and that the total may be higher', async () => {
    setLocale(locale);
    const data = serverDemo();
    await show(<OverviewPage ctx={context(data)} />);
    const note = host.querySelector('.partial-note')!;
    expect(host.querySelectorAll('.partial-note')).toHaveLength(1);
    // A paused login is not asked, so it did not fail to answer.
    const missing = jobsMissing(data).filter((source) => source.enabled);
    expect(missing.length).toBeGreaterThan(0);
    // A cluster none of whose logins answered is named itself, otherwise the login.
    for (const group of groupsOf(data)) {
      const silent = group.sources.filter((source) =>
        missing.some((item) => item.id === source.id),
      );
      if (!silent.length) continue;
      if (silent.length === group.sources.filter((source) => source.enabled).length)
        expect(said(note)).toContain(group.label);
      else for (const source of silent) expect(said(note)).toContain(source.username);
    }
    expect(said(note)).toContain(t('partial.hint'));
    expect(note.querySelector('a')!.getAttribute('href')).toBe('#/sources');
    expect(host.querySelector('.answer strong')!.textContent).toMatch(/^\d+$/);
    // Words say it once; nothing beside each figure explains it again.
    expect(host.querySelector('button.partial')).toBeNull();
  });

  it('gives a cluster that is down no columns for free GPUs and cores', async () => {
    setLocale(locale);
    const data = serverDemo();
    await show(<ClustersPage ctx={context(data)} />);
    /** The node table of the card under this heading, opened by its button. */
    const columns = async (heading: string) => {
      const card = [...host.querySelectorAll('.cluster-card')].find(
        (item) => item.querySelector('h2')!.textContent === heading,
      )!;
      await act(async () => card.querySelector<HTMLButtonElement>('[aria-expanded]')!.click());
      return [...card.querySelectorAll('.node-table th')].map((th) => th.textContent);
    };
    const down = await columns(t('clusters.row.down', { name: 'Cluster D' }));
    expect(down).toContain(t('clusters.col.node'));
    expect(down).not.toContain(t('clusters.freeUnit'));
    expect(down).not.toContain(t('clusters.col.freeCores'));
    // A cluster that works has both.
    const up = await columns('Cluster A');
    expect(up).toContain(t('clusters.freeUnit'));
    expect(up).toContain(t('clusters.col.freeCores'));
  });

  it('leaves complete totals without any caption', async () => {
    setLocale(locale);
    const data = serverDemo();
    for (const group of Object.values(data.summary.groups)) {
      group.nodes.nodes ||= 1;
      group.nodes.unallocated ??= 0;
    }
    for (const source of data.sources)
      Object.assign(source, { status: 'ready', error: null, stale: false, cluster_state: null });
    data.failure_history_sources = data.sources.map((source) => source.id);
    data.summary.jobs.missing_source_ids = [];
    data.summary.spend!.unpriced = [];
    await show(<OverviewPage ctx={context(data)} />);
    expect(host.querySelector('.partial-note')?.textContent).toBeUndefined();
    expect(host.querySelector('.answer strong')!.textContent).toMatch(/^\d+$/);
  });

  it('says on its row what the Cloud rate leaves out', async () => {
    setLocale(locale);
    const data = serverDemo();
    const { unpriced } = data.summary.spend!;
    const prices = unpriced.filter((item) => item.reason.code === 'summary_price_missing').length;
    expect(prices).toBeGreaterThan(0);
    await show(<CloudPage ctx={context(data)} />);
    const lead = host.querySelector('.cloud-lead')!;
    expect(lead.querySelector('.answer')!.textContent).not.toContain('+');
    const note = host.querySelector('.partial-note')!.textContent!;
    const price = (name: string) =>
      [...host.querySelectorAll('.item')]
        .find((row) => row.querySelector('strong')!.textContent === name)!
        .querySelector('.item-end')!.textContent;
    // A missing price is said on the machine's row, not counted as a machine without GPU readings.
    for (const { subject, reason } of unpriced)
      if (reason.code === 'summary_price_missing')
        expect(price(data.instances.find((item) => item.id === subject.id)!.name)).toBe(
          t('usage.noPrice'),
        );
    expect(note).not.toContain(t('partial.machines', { count: prices }));
    // Nothing says whose a machine without a price is: its row says only that none is set.
    expect(price('lab-server')).toBe(t('usage.noPrice'));
    expect(note).toContain(t('partial.hint'));
  });
});
