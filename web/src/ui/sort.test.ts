import { describe, expect, it } from 'vitest';
import { compareValues, formatSort, nextSort, parseSort, sortRows } from './sort';
import type { Sort, SortValue } from './sort';

const sorted = (values: SortValue[], direction: Sort['direction']) =>
  [...values].sort((a, b) => compareValues(a, b, direction));

describe('comparing values', () => {
  it('orders numbers by size, not as text', () => {
    expect(sorted([10, 9, 100, 0], 'asc')).toEqual([0, 9, 10, 100]);
    expect(sorted([10, 9, 100, 0], 'desc')).toEqual([100, 10, 9, 0]);
  });

  it('orders text as people read it: numbers inside by size, case and accents aside', () => {
    expect(sorted(['node10', 'node2', 'Node1'], 'asc')).toEqual(['Node1', 'node2', 'node10']);
    expect(sorted(['node10', 'node2', 'Node1'], 'desc')).toEqual(['node10', 'node2', 'Node1']);
    expect(compareValues('gpu-a', 'GPU-A')).toBe(0);
  });

  it.each(['asc', 'desc'] as const)('keeps unknown values last when sorting %s', (direction) => {
    const numbers = sorted([null, 2, undefined, 0, NaN, 1], direction);
    expect(numbers.slice(0, 3)).toEqual(direction === 'asc' ? [0, 1, 2] : [2, 1, 0]);
    expect(numbers.slice(3).every((value) => value == null || Number.isNaN(value))).toBe(true);
    const text = sorted(['—', 'b', '', 'a', null], direction);
    expect(text.slice(0, 2)).toEqual(direction === 'asc' ? ['a', 'b'] : ['b', 'a']);
    expect(text.slice(2)).toEqual(['—', '', null]);
  });

  it('does not treat zero as unknown', () => {
    expect(sorted([null, 0, 3], 'desc')).toEqual([3, 0, null]);
  });
});

describe('the URL value', () => {
  const columns = ['name', 'gpu'];

  it('reads a column as ascending and a leading minus as descending', () => {
    expect(parseSort('gpu', columns)).toEqual({ column: 'gpu', direction: 'asc' });
    expect(parseSort('-gpu', columns)).toEqual({ column: 'gpu', direction: 'desc' });
  });

  it.each([null, undefined, '', '-', 'price', '-price', '--gpu', 'GPU', 'toString'])(
    'ignores %j',
    (value) => {
      expect(parseSort(value, columns)).toBeNull();
    },
  );

  it('writes what it reads, and nothing for no sort', () => {
    for (const value of ['name', '-name', 'gpu', '-gpu'])
      expect(formatSort(parseSort(value, columns))).toBe(value);
    expect(formatSort(null)).toBe('');
  });

  it('cycles a header through its first direction, the other one and no sort', () => {
    const text = nextSort(null, 'name');
    expect(text).toEqual({ column: 'name', direction: 'asc' });
    expect(nextSort(text, 'name')).toEqual({ column: 'name', direction: 'desc' });
    expect(nextSort(nextSort(text, 'name'), 'name')).toBeNull();
    const number = nextSort(null, 'gpu', 'desc');
    expect(number).toEqual({ column: 'gpu', direction: 'desc' });
    expect(nextSort(number, 'gpu', 'desc')).toEqual({ column: 'gpu', direction: 'asc' });
    expect(nextSort(nextSort(number, 'gpu', 'desc'), 'gpu', 'desc')).toBeNull();
    // Another column starts its own cycle, whatever was sorted before.
    expect(nextSort(text, 'gpu', 'desc')).toEqual({ column: 'gpu', direction: 'desc' });
  });
});

describe('sorting rows', () => {
  type Row = { id: string; gpus: number | null; user: string };
  const rows: Row[] = [
    { id: 'a', gpus: 2, user: 'bo' },
    { id: 'b', gpus: null, user: 'al' },
    { id: 'c', gpus: 8, user: 'bo' },
    { id: 'd', gpus: 2, user: 'al' },
    { id: 'e', gpus: 2, user: '' },
  ];
  const values = { gpus: (row: Row) => row.gpus, user: (row: Row) => row.user };
  const ids = (sort: Sort | null) => sortRows(rows, sort, values).map((row) => row.id);

  it('keeps equal rows in the order they came in, in both directions', () => {
    expect(ids({ column: 'gpus', direction: 'asc' })).toEqual(['a', 'd', 'e', 'c', 'b']);
    expect(ids({ column: 'gpus', direction: 'desc' })).toEqual(['c', 'a', 'd', 'e', 'b']);
    expect(ids({ column: 'user', direction: 'asc' })).toEqual(['b', 'd', 'a', 'c', 'e']);
    expect(ids({ column: 'user', direction: 'desc' })).toEqual(['a', 'c', 'b', 'd', 'e']);
  });

  it('returns the given order without a sort or for a column it does not know', () => {
    expect(ids(null)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(ids({ column: 'price', direction: 'asc' })).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(ids({ column: 'toString', direction: 'desc' })).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('leaves the rows it was given untouched', () => {
    const before = [...rows];
    sortRows(rows, { column: 'gpus', direction: 'desc' }, values);
    expect(rows).toEqual(before);
  });
});
