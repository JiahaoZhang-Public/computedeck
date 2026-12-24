import type { ReactNode } from 'react';
import { t } from '../i18n';
import { CELLS } from './cells';
import './board.css';

/**
 * The one figure a page is opened for, with what it counts beside it. Words in front of
 * "{value}" stand in a line above it: Chinese says for what before how many.
 */
export function Answer({ value, children }: { value: ReactNode; children: string }) {
  const at = children.indexOf('{value}');
  const [lead, unit] =
    at < 0 ? ['', children] : [children.slice(0, at), children.slice(at + '{value}'.length)];
  return (
    <p className="answer">
      {lead && <span className="answer-lead">{lead.trim()} </span>}
      <strong>{value}</strong>
      <span>{unit.trim()}</span>
    </p>
  );
}

/** A sentence that names machines: "gpu-eval" is not broken at its hyphen, nor from its comma. */
export function Named({ children }: { children: string }) {
  return children.split(/(\w+(?:-\w+)+)/).map((part, index) =>
    index % 2 && part.length < 32 ? (
      <span key={index} className="whole">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

/** The GPUs of one node. */
export interface NodeCells {
  key: string;
  used: number;
  free: number;
  /** Down, drained or reserved: neither in use nor free. */
  off: number;
  /** Powered off until a job asks for it: not a fault. */
  demand?: number;
  /** Read on hovering the node's cells, when the page says which node is which. */
  title?: string;
}

const KINDS = ['used', 'free', 'off', 'demand'] as const;
type Kind = (typeof KINDS)[number];

/** Usable nodes, then those that start on demand, then those out of service. */
const rank = (node: NodeCells) => (node.used + node.free ? 0 : node.demand ? 1 : 2);

/** The one kind of every GPU of a node, or "mixed" when some are free and some in use. */
const nodeKind = ({ used, free, demand }: NodeCells) =>
  used && free ? 'mixed' : used ? 'used' : free ? 'free' : demand ? 'demand' : 'off';

/**
 * One cell a GPU, grouped by node. The shapes differ as well as the colours: free is a full
 * green bar, in use a half-height grey one, out of service an outline, on demand a dashed one.
 * Too many to count at a glance, a cell stands for a node; beyond that, one bar for them all.
 * The figure beside it says the number, so the picture has a name and no parts to read.
 */
export function GpuCells({
  nodes,
  label,
  small = false,
  onOpen,
  selected,
}: {
  nodes: NodeCells[];
  label: string;
  small?: boolean;
  /** Opens a node from its cells: a pointer's shortcut to what a list beside them says. */
  onOpen?: (key: string) => void;
  selected?: string;
}) {
  const sum = (of: Kind) => nodes.reduce((total, node) => total + (node[of] ?? 0), 0);
  const total = { used: sum('used'), free: sum('free'), off: sum('off'), demand: sum('demand') };
  const named = { role: 'img', 'aria-label': label } as const;
  const opens = (key: string) =>
    onOpen && { onClick: () => onOpen(key), 'data-open': key === selected ? 'at' : '' };
  if (nodes.length > CELLS)
    return (
      <span className="cells bar" {...named}>
        {KINDS.map(
          (kind) =>
            total[kind] > 0 && <i key={kind} className={kind} style={{ flexGrow: total[kind] }} />,
        )}
      </span>
    );
  // What can be used is read in one stretch.
  const sorted = [...nodes].sort((a, b) => rank(a) - rank(b));
  const one = total.used + total.free + total.off + total.demand > CELLS;
  return (
    <span className={`cells${small ? ' small' : ''}${one ? ' many' : ''}`} {...named}>
      {one ? (
        <span>
          {sorted.map((node) => (
            <i
              key={node.key}
              {...opens(node.key)}
              title={node.title}
              className={nodeKind(node)}
              style={
                nodeKind(node) === 'mixed'
                  ? ({
                      '--share': `${(node.free / (node.used + node.free)) * 100}%`,
                    } as React.CSSProperties)
                  : undefined
              }
            />
          ))}
        </span>
      ) : (
        sorted.map((node) => (
          <span key={node.key} title={node.title} {...opens(node.key)}>
            {KINDS.flatMap((kind) =>
              Array.from({ length: node[kind] ?? 0 }, (_, index) => (
                <i key={`${kind}${index}`} className={kind} />
              )),
            )}
          </span>
        ))
      )}
    </span>
  );
}

/** What the cells mean, once on a page that shows them. Their names already say it aloud. */
export function CellsKey({ off = true, demand = false }: { off?: boolean; demand?: boolean }) {
  const shown = { free: true, used: true, off, demand };
  return (
    <p className="cells-key meta" aria-hidden="true">
      {(['free', 'used', 'off', 'demand'] as const).map(
        (kind) =>
          shown[kind] && (
            <span key={kind}>
              <span className="cells small">
                <i className={kind} />
              </span>
              {t(`clusters.key.${kind}`)}
            </span>
          ),
      )}
    </p>
  );
}

export function List({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="list" aria-label={label} data-detail-list>
      {children}
    </ul>
  );
}

/**
 * One row of at most two lines: what it is, what is happening with it, and when or how much.
 * The whole row is one control; `action` stands beside it.
 */
export function Item({
  name,
  sub,
  what,
  whatSub,
  end,
  endSub,
  href,
  onOpen,
  selected,
  action,
  detail,
  id,
}: {
  name: ReactNode;
  sub?: ReactNode;
  what?: ReactNode;
  whatSub?: ReactNode;
  end?: ReactNode;
  endSub?: ReactNode;
  href?: string;
  onOpen?: () => void;
  selected?: boolean;
  action?: ReactNode;
  /** Where focus returns after the panel this row opened closes. */
  id?: string;
  /** Lets the open panel find its row again: data-detail-* attributes. */
  detail?: Record<`data-${string}`, string>;
}) {
  // J and K move among the rows that say they take focus and open the panel.
  const stop = detail ? 0 : undefined;
  const body = (
    <>
      <span className="item-name">
        <strong>{name}</strong>
        {sub && <small>{sub}</small>}
      </span>
      {what && (
        <span className="item-what">
          {what}
          {whatSub && <small>{whatSub}</small>}
        </span>
      )}
      {end && (
        <span className="item-end">
          {end}
          {endSub && <small>{endSub}</small>}
        </span>
      )}
    </>
  );
  return (
    <li className={selected ? 'item selected' : 'item'}>
      {href ? (
        <a className="item-open" href={href} tabIndex={stop} {...detail}>
          {body}
        </a>
      ) : onOpen ? (
        <button
          type="button"
          className="item-open"
          id={id}
          tabIndex={stop}
          onClick={onOpen}
          aria-current={selected || undefined}
          {...detail}
        >
          {body}
        </button>
      ) : (
        <div className="item-open">{body}</div>
      )}
      {action}
    </li>
  );
}
