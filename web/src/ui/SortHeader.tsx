import type { ReactNode } from 'react';
import { t } from '../i18n';
import { useRouteParam } from '../useRouteParam';
import { formatSort, nextSort, parseSort, sortRows } from './sort';
import type { Sort, SortDirection, SortValues } from './sort';
import './sort.css';

type SortState = { current: Sort | null; set: (next: Sort | null) => void };
export type TableSort<Row> = SortState & {
  /** The rows in the chosen order; a copy in the order given while no column is chosen. */
  rows: (rows: readonly Row[]) => Row[];
};

/** One table's sort, kept in the page link under `param` as `<column>` or `-<column>`. */
// eslint-disable-next-line react-refresh/only-export-components -- the hook and its header are one unit
export function useSort<Row>(param: string, values: SortValues<Row>): TableSort<Row> {
  const [value, setValue] = useRouteParam(param);
  const current = parseSort(value, Object.keys(values));
  return {
    current,
    set: (next) => setValue(formatSort(next)),
    rows: (rows) => sortRows(rows, current, values),
  };
}

/**
 * A column header that sorts its table: first direction, the other one, then the default order.
 * Without `sort` it is a plain header cell, for lists that are not sortable.
 */
export function SortHeader({
  sort,
  column,
  first = 'asc',
  className,
  title,
  children,
}: {
  sort?: SortState;
  column: string;
  /** Text starts ascending; numbers and times start descending. */
  first?: SortDirection;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  if (!sort)
    return (
      <th className={className} title={title}>
        {children}
      </th>
    );
  const direction = sort.current?.column === column ? sort.current.direction : null;
  const next = nextSort(sort.current, column, first);
  const action = t(
    !next ? 'sort.clear' : next.direction === 'asc' ? 'sort.ascending' : 'sort.descending',
  );
  return (
    <th
      className={className}
      aria-sort={direction ? (direction === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      {/* The tooltip says what a click does, after the column's own hint when it has one. */}
      <button
        type="button"
        className="sort-button"
        title={title ? `${title} · ${action}` : action}
        onClick={() => sort.set(next)}
      >
        {children}
      </button>
    </th>
  );
}
