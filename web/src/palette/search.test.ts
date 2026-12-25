// @vitest-environment jsdom
import { Activity } from 'lucide-react';
import { beforeEach, expect, it } from 'vitest';
import type { PaletteItem } from './items';
import { readRecent, rememberRecent, searchItems } from './search';

const item = (id: string, group: PaletteItem['group'], label: string, keywords?: string[]) =>
  ({ id, group, label, keywords, icon: Activity, run: () => undefined }) satisfies PaletteItem;
const items = [
  item('page:jobs', 'pages', 'Jobs'),
  item('page:usage', 'pages', 'Usage & cost'),
  item('action:refresh', 'actions', 'Refresh'),
  ...Array.from({ length: 12 }, (_, index) =>
    item(`job:${index}`, 'jobs', `train-sweep ${index}`, ['alice']),
  ),
  item('instance:1', 'machines', 'train-box'),
];

beforeEach(() => window.localStorage.clear());

it('lists recent choices, pages and actions before anything is typed', () => {
  const groups = searchItems(items, '  ', ['job:3', 'gone', 'page:usage']);
  expect(groups.map((group) => group.group)).toEqual(['recent', 'pages', 'actions']);
  expect(groups[0].results.map((result) => result.item.id)).toEqual(['job:3', 'page:usage']);
  expect(groups[1].results).toHaveLength(2);
  expect(searchItems(items, '', []).map((group) => group.group)).toEqual(['pages', 'actions']);
});

it('keeps the best matches of each kind and puts the closest kind first', () => {
  const groups = searchItems(items, 'train', []);
  expect(groups.map((group) => group.group)).toEqual(['jobs', 'machines']);
  expect(groups[0].results).toHaveLength(8);
  expect(groups[0].results[0].ranges).toEqual([[0, 5]]);
  // "Jobs" the page is a closer match for "job" than any job found by keyword.
  expect(searchItems(items, 'jobs', [])[0].group).toBe('pages');
  expect(searchItems(items, 'alice', [])[0].results).toHaveLength(8);
  expect(searchItems(items, 'zzz', [])).toEqual([]);
});

it('remembers choices newest first, each once, and survives unusable storage', () => {
  rememberRecent('page:jobs');
  rememberRecent('job:1');
  rememberRecent('page:jobs');
  expect(readRecent()).toEqual(['page:jobs', 'job:1']);
  for (let index = 0; index < 12; index += 1) rememberRecent(`job:${index}`);
  expect(readRecent()).toHaveLength(8);
  window.localStorage.setItem('computedeck.palette.recent', '{not json');
  expect(readRecent()).toEqual([]);
  window.localStorage.setItem('computedeck.palette.recent', '["a", 3, null]');
  expect(readRecent()).toEqual(['a']);
});

it('answers a request before anything that only matches its words', () => {
  const request = item('request:4:H100', 'actions', 'Where to run 4 × H100');
  const groups = searchItems(items, 'train', [], undefined, () => request);
  expect(groups.map((group) => group.group)).toEqual(['actions', 'jobs', 'machines']);
  expect(groups[0].results.map((result) => result.item.id)).toEqual(['request:4:H100']);
});

it('finds only the job whose id was typed in full, not those it begins', () => {
  const tasks = ['3', '30', '31'].map((task) =>
    item(`job:cluster-a:48200_${task}`, 'jobs', `sweep [${task}]`, [`48200_${task}`]),
  );
  const found = (query: string) =>
    searchItems(tasks, query, []).flatMap((group) => group.results.map((result) => result.item.id));
  expect(found('48200_3')).toEqual(['job:cluster-a:48200_3']);
  expect(found('#48200_3')).toEqual(['job:cluster-a:48200_3']);
  expect(found('48200_')).toHaveLength(3);
});
