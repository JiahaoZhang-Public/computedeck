import { expect, it } from 'vitest';
import { highlight, matchText } from './match';

it('matches every typed word in the label or a keyword', () => {
  expect(matchText('', 'Jobs')).toEqual({ score: 0, ranges: [] });
  expect(matchText('job', 'Jobs')?.ranges).toEqual([[0, 3]]);
  expect(matchText('dev box', 'dev-box')?.ranges).toEqual([
    [0, 3],
    [4, 7],
  ]);
  // A keyword matches without marking the label.
  expect(matchText('alice', 'llm-sft / ablation', ['alice', '4242'])?.ranges).toEqual([]);
  expect(matchText('sft bob', 'llm-sft / ablation', ['alice'])).toBeNull();
  expect(matchText('nothing', 'Jobs', ['queue'])).toBeNull();
});

it('ranks a label that starts with the query above one that only contains it', () => {
  const start = matchText('clu', 'Clusters')!;
  const word = matchText('clu', 'All clusters')!;
  const inside = matchText('ust', 'Clusters')!;
  expect(start.score).toBeGreaterThan(word.score);
  expect(word.score).toBeGreaterThan(inside.score);
  // The whole phrase beats the same words found apart.
  expect(matchText('where to', 'Where to run')!.score).toBeGreaterThan(
    matchText('to where', 'Where to run')!.score,
  );
});

it('takes a single letter for the start of a word, as in "cluster d"', () => {
  expect(matchText('cluster d', 'Cluster D')).not.toBeNull();
  expect(matchText('cluster d', 'Cluster A · Nodes')).toBeNull();
  expect(matchText('cluster d', 'Cluster A', ['node', 'data center'])).not.toBeNull();
  expect(matchText('cluster d', 'Cluster A', ['node', 'loaded'])).toBeNull();
});

it('accepts an abbreviation only from the start of a word', () => {
  expect(matchText('wtr', 'Where to run')?.ranges).toEqual([
    [0, 1],
    [6, 7],
    [9, 10],
  ]);
  expect(matchText('llm', 'Theme: Follow system')).toBeNull();
  expect(matchText('xq', 'Usage & cost')).toBeNull();
  // Han characters are matched as written, never as scattered letters.
  expect(matchText('作业', '作业')?.ranges).toEqual([[0, 2]]);
  expect(matchText('作列', '作业列表')).toBeNull();
});

it('splits a label into plain and matched pieces', () => {
  expect(highlight('dev-box', [[0, 3]])).toEqual([
    { text: 'dev', hit: true },
    { text: '-box', hit: false },
  ]);
  expect(highlight('Jobs', [])).toEqual([{ text: 'Jobs', hit: false }]);
});

it('ranks several words that are one of its own above the same words found apart', () => {
  const there = matchText('cluster a', 'llm-sft / lr sweep', ['Cluster A'])!;
  const apart = matchText('cluster a', 'rl-agent / rollout', ['Cluster B'])!;
  expect(there.score).toBeGreaterThan(apart.score);
});
