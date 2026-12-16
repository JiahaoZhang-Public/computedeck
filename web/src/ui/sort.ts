export type SortDirection = 'asc' | 'desc';
export type Sort = { column: string; direction: SortDirection };
export type SortValue = string | number | null | undefined;
/** What each sortable column of a table sorts a row by. */
export type SortValues<Row> = Record<string, (row: Row) => SortValue>;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Missing data is not zero and not text: it has no place in an order. */
function unknown(value: SortValue) {
  return value == null || value === '' || value === '—' || Number.isNaN(value);
}

/** Numbers by size and text as people read it ("node2" before "node10"); unknowns always last. */
export function compareValues(a: SortValue, b: SortValue, direction: SortDirection = 'asc') {
  if (unknown(a) || unknown(b)) return Number(unknown(a)) - Number(unknown(b));
  const order =
    typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
  return direction === 'asc' ? order : -order;
}

/** The URL value: `gpu` is ascending and `-gpu` descending; anything else is no sort. */
export function parseSort(
  value: string | null | undefined,
  columns: readonly string[],
): Sort | null {
  if (!value) return null;
  const descending = value.startsWith('-');
  const column = descending ? value.slice(1) : value;
  return columns.includes(column) ? { column, direction: descending ? 'desc' : 'asc' } : null;
}

export function formatSort(sort: Sort | null) {
  return sort ? (sort.direction === 'desc' ? '-' : '') + sort.column : '';
}

/** A click on a header: its first direction, then the other, then the default order again. */
export function nextSort(
  current: Sort | null,
  column: string,
  first: SortDirection = 'asc',
): Sort | null {
  if (current?.column !== column) return { column, direction: first };
  if (current.direction !== first) return null;
  return { column, direction: first === 'asc' ? 'desc' : 'asc' };
}

/** A sorted copy; rows that compare equal keep the order they came in. */
export function sortRows<Row>(rows: readonly Row[], sort: Sort | null, values: SortValues<Row>) {
  const value = sort && Object.hasOwn(values, sort.column) ? values[sort.column] : null;
  if (!sort || !value) return [...rows];
  return rows
    .map((row) => ({ row, value: value(row) }))
    .sort((a, b) => compareValues(a.value, b.value, sort.direction))
    .map(({ row }) => row);
}
