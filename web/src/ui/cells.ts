import type { CSSProperties } from 'react';
import type { NodeCells } from './board';

/** More GPUs than these are not drawn one by one: a cell then stands for a node. */
export const CELLS = 96;

/**
 * The most GPUs and nodes any of these rows draws: set around them, one GPU is as wide in each
 * row, so that the longer one has more. A row with one cell a node keeps its own width.
 */
export function cellScale(rows: NodeCells[][]) {
  const drawn = rows
    .map((nodes) => ({
      nodes: nodes.length,
      gpus: nodes.reduce(
        (sum, { used, free, off, demand = 0 }) => sum + used + free + off + demand,
        0,
      ),
    }))
    .filter(({ gpus }) => gpus <= CELLS);
  return {
    '--gpus': Math.max(1, ...drawn.map(({ gpus }) => gpus)),
    '--nodes': Math.max(0, ...drawn.map(({ nodes }) => nodes)),
  } as CSSProperties;
}
