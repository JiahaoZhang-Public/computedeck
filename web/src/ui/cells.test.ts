import { expect, it } from 'vitest';
import { cellScale } from './cells';

const node = (used: number, free: number, off = 0, demand = 0) => ({
  key: `${used}-${free}`,
  used,
  free,
  off,
  demand,
});

it('takes the scale of every row from the one with the most GPUs', () => {
  const rows = [[node(4, 4), node(8, 0)], [node(1, 0, 2, 1)]];
  expect(cellScale(rows)).toEqual({ '--gpus': 16, '--nodes': 2 });
  expect(cellScale([])).toEqual({ '--gpus': 1, '--nodes': 0 });
});

it('leaves out a cluster that is drawn one cell a node', () => {
  const large = Array.from({ length: 13 }, () => node(8, 0));
  expect(cellScale([large, [node(2, 6)]])).toEqual({ '--gpus': 8, '--nodes': 1 });
});
