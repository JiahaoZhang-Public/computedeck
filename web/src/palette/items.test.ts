// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { JobView } from '../jobViews';
import type { DeckEvent } from '../types';
import { endedItems, paletteItems, requestRow } from './items';
import type { PaletteHost } from './items';
import { searchItems } from './search';

const host = (demo: boolean) =>
  ({
    ctx: {
      data: null,
      groups: [],
      tools: [],
      webPlugins: [],
      locale: 'en',
      demo,
      navigate: vi.fn(),
    },
    page: 'overview',
    openShortcuts: () => {},
  }) as unknown as PaletteHost;

it.each(['jump host', 'bastion', '跳板机'])('finds the routes by "%s"', (query) => {
  const found = searchItems(paletteItems(host(false)), query, []).flatMap((group) =>
    group.results.map((result) => result.item.id),
  );
  expect(found).toEqual(expect.arrayContaining(['page:sources', 'action:add-route']));
});

it('adds a route from the search, but not in example mode, which changes nothing', () => {
  const add = (demo: boolean) =>
    paletteItems(host(demo)).find((item) => item.id === 'action:add-route');
  add(false)!.run();
  expect(window.location.hash).toBe('#/sources?route=new');
  expect(add(true)).toBeUndefined();
});

it.each(['remind', '提醒'])(
  'finds the reminder on a job by "%s", where one can be set',
  (query) => {
    const remind = (readOnly: boolean) => {
      const found = host(false);
      found.ctx = { ...found.ctx, readOnly, tools: [{ id: 'notify' }] as typeof found.ctx.tools };
      return searchItems(paletteItems(found), query, [])
        .flatMap((group) => group.results.map((result) => result.item))
        .find((item) => item.id === 'action:remind');
    };
    remind(false)!.run();
    expect(window.location.hash).toBe('#/jobs?remind=1');
    expect(remind(true)).toBeUndefined();
  },
);

it('finds a saved view by its name, and opens it by what a rename keeps', () => {
  const view = {
    id: 'a1',
    name: 'Long runs',
    pinned: false,
    state: 'all',
    sort: '',
    scope: {},
  } as unknown as JobView;
  const [found] = searchItems(paletteItems(host(false), [view]), 'long runs', []);
  found.results[0].item.run();
  expect(window.location.hash).toContain('view=a1');
});

const cluster = () => {
  const found = host(false);
  found.ctx = {
    ...found.ctx,
    data: { nodes: [{ gpu_type: 'H100' }, { gpu_type: 'RTX 6000' }] } as typeof found.ctx.data,
  };
  return found;
};

it.each([
  ['4 h100', 'gpus=4&model=H100'],
  ['4 H100 12h', 'gpus=4&model=H100&hours=12'],
  ['4 H100 12', 'gpus=4&model=H100&hours=12'],
  ['4 h100 for 2 days', 'gpus=4&model=H100&hours=48'],
  ['4 张 H100 跑 1.5 小时', 'gpus=4&model=H100&hours=1.5'],
  ['4 张 H100 跑 3 个小时', 'gpus=4&model=H100&hours=3'],
  ['4 h100 12:30', 'gpus=4&model=H100&hours=12.5'],
  ['4 h100 1-12', 'gpus=4&model=H100&hours=36'],
  ['2 gpu 3天', 'gpus=2&hours=72'],
  ['4 rtx 6000', 'gpus=4&model=RTX+6000'],
])('opens Where to run with what "%s" asks', (query, asked) => {
  requestRow(cluster(), query)!.run();
  expect(window.location.hash).toBe(`#/plan?${asked}`);
});

// A model no cluster here has: its number is not a run time for another one.
it.each(['4 rtx 4090', '4 v100 12h', '4 12', '4 h100 12x'])('asks nothing for "%s"', (query) => {
  expect(requestRow(cluster(), query)).toBeNull();
});

it('offers what a button does under its name, and only where the button is', () => {
  const offered = (demo: boolean, readOnly: boolean) => {
    const found = host(demo);
    found.ctx = { ...found.ctx, readOnly, tools: [{ id: 'notify' }] as typeof found.ctx.tools };
    const ids = paletteItems(found).map((item) => item.id);
    return ['add-source', 'find-clusters', 'add-cloud', 'add-channel', 'backup', 'ssh'].filter(
      (id) => ids.includes(`action:${id}`),
    );
  };
  expect(offered(false, false)).toEqual([
    'add-source',
    'find-clusters',
    'add-cloud',
    'add-channel',
    'backup',
    'ssh',
  ]);
  expect(offered(true, false)).toEqual(['add-source', 'add-channel', 'ssh']);
  expect(offered(false, true)).toEqual([]);
});

function ending(id: string, day: number, array?: string) {
  return {
    id: day,
    type: 'job.finished',
    at: new Date(2026, 9, day, 12).toISOString(),
    data: {
      cluster_id: 'c',
      outcome: 'completed',
      job: { id: `c:${id}`, name: array ? 'sweep' : `train-${id}`, array_id: array },
    },
  } as unknown as DeckEvent;
}

it('lists ended jobs that are not current, a run once, and leads to History for the rest', () => {
  const found = host(false);
  const openEvent = vi.fn();
  found.ctx = {
    ...found.ctx,
    openEvent,
    data: { jobs: [{ id: 'c:7' }] } as typeof found.ctx.data,
  };
  const events = [
    ending('7', 8),
    ending('5_1', 6, '5'),
    ending('5_2', 7, '5'),
    ...[1, 2, 3, 4, 5].map((day) => ending(`${day}00`, day)),
  ];
  const rows = endedItems(found, events, '#10');
  expect(rows.map((row) => row.label)).toEqual([
    'sweep',
    'train-500',
    'train-400',
    'train-300',
    'train-200',
    'All matches in History',
  ]);
  expect(rows[0].meta).toContain('2 tasks · #5');
  rows[1].run();
  expect(window.location.hash).toBe('#/activity?range=30d&q=500');
  expect(openEvent).toHaveBeenCalledWith(events[7]);
  rows[5].run();
  expect(window.location.hash).toBe('#/activity?range=30d&q=10');
});
