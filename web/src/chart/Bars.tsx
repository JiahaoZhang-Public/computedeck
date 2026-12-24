import { useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { t } from '../i18n';
import { roundTop } from './labels';
import './chart.css';

export interface Bar {
  key: number;
  /** Null: not recorded. It is shown as missing, never as zero. */
  value: number | null;
  /** The figure as said: "$25+" or "No data". */
  text: string;
  /** Which day or hour: "Thu, Dec 17". */
  name: string;
  /** What the axis says under this bar, where it says anything. */
  tick?: string;
  /** Some of this time was not recorded: its bar is an outline. */
  gap?: boolean;
  /** Not here yet: empty, which is not the same as missing. */
  future?: boolean;
}

const partly = (bar: Bar) => !!bar.gap && bar.value !== null;
/** Its name in full, for who does not see that it is an outline. */
const said = (bar: Bar) => (partly(bar) ? t('usage.partly', { name: bar.name }) : bar.name);

/** Runs of bars that lack data, so one wash and one "No data" cover each outage. */
function gaps(bars: Bar[]) {
  const runs: { from: number; to: number }[] = [];
  bars.forEach((bar, i) => {
    if (bar.future || bar.value !== null) return;
    const last = runs.at(-1);
    if (last?.to === i) last.to = i + 1;
    else runs.push({ from: i, to: i + 1 });
  });
  return runs;
}

/**
 * Plain bars over time against a scale, so that charts of unlike sums are not read as alike.
 * A week of bars carries its figures; of more of them, the bar under the pointer or focus, at
 * rest the latest, says its figure above the plot. The plot is one tab stop, moved along with
 * the arrow keys, and a table gives every figure to a screen reader.
 */
export function Bars({
  bars,
  label,
  scale,
  columns,
  over = false,
  axis,
  top,
  share = 1,
  keyed = false,
}: {
  bars: Bar[];
  /** Named above the bars, so two charts beside each other are not read as one. */
  label: string;
  /** How the scale says a value: "$36". */
  scale: (value: number) => string;
  columns: [when: string, what: string];
  /** A period that has ended has no latest bar to point out. */
  over?: boolean;
  /** The longest scale of the charts it stands with, in characters: their days line up. */
  axis?: number;
  /** What the scale goes up to, where charts share one; else the round figure over its bars. */
  top?: number;
  /** How tall it is beside the tallest of the charts it stands with, up to 1. */
  share?: number;
  /** Says what the grey wash is, where nothing beside the chart names what is missing. */
  keyed?: boolean;
}) {
  const [pointed, setPointed] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const past = bars.filter((bar) => !bar.future).length;
  const stop = Math.min(focused ?? past - 1, past - 1);
  const at =
    over && pointed === null && focused === null ? -1 : Math.min(pointed ?? stop, past - 1);
  const max = top ?? roundTop(Math.max(0, ...bars.map((bar) => bar.value ?? 0)));
  const reading = bars[at];
  // Seven sums of a thousand and more, in cents, would run into each other.
  const each = bars.length <= 7 && bars.every((bar) => bar.text.length < 9);
  function point(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - rect.left) / rect.width) * bars.length);
    if (bars[index] && !bars[index].future) setPointed(index);
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    const to = { ArrowLeft: stop - 1, ArrowRight: stop + 1, Home: 0, End: past - 1 }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setPointed(null);
    const marks = event.currentTarget.querySelectorAll<HTMLElement>('[role="img"]');
    marks[Math.max(0, Math.min(past - 1, to))]?.focus();
  }
  // The figure stands over its bar, and its name beside it, towards the middle of the plot.
  const late = at >= bars.length / 2;
  const side = late ? bars.length - 1 - at : at;
  const place = {
    [late ? 'right' : 'left']:
      `calc(${((side + 0.5) / bars.length) * 100}% - min(0.875rem, ${50 / bars.length}%))`,
  };
  return (
    <figure
      className={each ? 'bars bars-each' : 'bars'}
      style={{ '--share': share } as CSSProperties}
    >
      <figcaption className="meta">
        {[
          label,
          keyed && gaps(bars).length > 0 && t('chart.gapKey'),
          bars.some(partly) && t('chart.partKey'),
        ]
          .filter(Boolean)
          .join(' · ')}
      </figcaption>
      <p className="bars-reading meta" aria-hidden="true">
        {reading && (
          <span style={place}>
            {late && `${reading.name} `}
            <strong>{reading.text}</strong>
            {!late && ` ${reading.name}`}
          </span>
        )}
      </p>
      {max > 0 && (
        <p className="bars-scale meta" style={{ minWidth: axis && `${axis}ch` }} aria-hidden="true">
          <span>{scale(max)}</span>
          <span>0</span>
        </p>
      )}
      <div
        className="bars-plot"
        role="group"
        aria-label={label}
        onPointerMove={point}
        onPointerDown={point}
        onPointerLeave={(event) => {
          // A tapped bar keeps its figure; a pointer that moves away gives it back.
          if (event.pointerType === 'mouse') setPointed(null);
        }}
        onKeyDown={key}
      >
        {gaps(bars).map((run) => (
          <span
            key={run.from}
            className="bars-gap meta"
            style={{
              left: `${(run.from / bars.length) * 100}%`,
              width: `${((run.to - run.from) / bars.length) * 100}%`,
            }}
            aria-hidden="true"
          >
            <span>{t('chart.noData')}</span>
          </span>
        ))}
        {bars.map((bar, i) =>
          bar.future ? (
            <span key={bar.key} className="bar" />
          ) : (
            <span
              key={bar.key}
              className={`bar${i === at ? ' active' : ''}${partly(bar) ? ' partly' : ''}`}
              role="img"
              aria-label={`${said(bar)}: ${bar.text}`}
              tabIndex={i === stop ? 0 : -1}
              onFocus={() => setFocused(i)}
            >
              {bar.value !== null && (
                <i style={{ height: `${max ? (bar.value / max) * 100 : 0}%` }}>
                  {each && <span className="bar-figure meta">{bar.text}</span>}
                </i>
              )}
            </span>
          ),
        )}
      </div>
      <div className="bars-ticks meta" aria-hidden="true">
        {bars.map((bar) => (
          <span key={bar.key}>{bar.tick && <span>{bar.tick}</span>}</span>
        ))}
      </div>
      {/* A table grows with its text whatever its width says, so a box around it does the hiding. */}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th>{columns[0]}</th>
              <th>{columns[1]}</th>
            </tr>
          </thead>
          <tbody>
            {bars.slice(0, past).map((bar) => (
              <tr key={bar.key}>
                <th>{said(bar)}</th>
                <td>{bar.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
