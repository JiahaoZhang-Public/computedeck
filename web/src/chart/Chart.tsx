import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { absoluteTime, clockTime, formatDate } from '../format';
import { t } from '../i18n';
import { RANGES } from '../usage';
import type { Range } from '../usage';
import type { ChartData } from './types';
import {
  average,
  bucketTime,
  bucketValue,
  compactRange,
  compactTime,
  figure,
  qualifiers,
  reading,
  seriesFormat,
  seriesLabel,
} from './labels';
import { H, W, gapBands, segments, timeX, y } from './geometry';
import './chart.css';

/**
 * One line over time, under a heading that says its average. Pointing at it, or moving along it
 * with the arrow keys, puts that moment's figure where the average stood.
 */
export function Chart({
  data,
  title,
  onRange,
  onPage,
}: {
  data: ChartData;
  title: string;
  onRange?: (range: Range) => void;
  onPage?: (direction: -1 | 1) => void;
}) {
  const id = useId();
  const pointer = useRef({ x: 0, y: 0, moved: false });
  const [selected, setSelected] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(W);
  const [announcement, setAnnouncement] = useState('');
  const series = data.series[0];
  const buckets = series.buckets;
  const drawn = buckets.some((bucket) => bucket.value !== null);
  useEffect(() => {
    if (!plot.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(plot.current);
    return () => observer.disconnect();
  }, [drawn]);
  const selectedIndex = buckets.findIndex((bucket) => bucket.start === selected);
  const index = selectedIndex < 0 ? Math.max(0, buckets.length - 1) : selectedIndex;
  const active = selectedIndex < 0 ? undefined : buckets[selectedIndex];
  const isPinned = pinned && !!active;
  const percent = seriesFormat(series).kind === 'percent';
  const max = percent ? 100 : Math.max(1, ...buckets.map((bucket) => bucket.value ?? 0));
  const edgeX = (at: string) =>
    timeX(Date.parse(at), Date.parse(data.start), Date.parse(data.end), width);
  const x = (i: number) => (edgeX(buckets[i].start) + edgeX(buckets[i].end)) / 2;
  const mean = average(buckets);
  const meanText =
    mean &&
    t(percent ? 'chart.busyAverage' : 'chart.inUseAverage', {
      value: figure(mean.value, mean.lower, series),
    });
  function select(next: number, pin = isPinned) {
    const i = Math.max(0, Math.min(buckets.length - 1, next));
    if (!buckets[i]) return;
    setSelected(buckets[i].start);
    setPinned(pin);
    setAnnouncement(`${absoluteTime(buckets[i].start)} · ${reading(buckets[i], series)}`);
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? 10 : 1;
    const tick = Math.max(1, (data.bucket_seconds === 300 ? 3600 : 86400) / data.bucket_seconds);
    const moves: Record<string, number> = {
      ArrowLeft: index - step,
      ArrowRight: index + step,
      PageUp: index - tick,
      PageDown: index + tick,
      Home: 0,
      End: buckets.length - 1,
    };
    const range = RANGES[Number(event.key) - 1];
    if (Object.hasOwn(moves, event.key)) select(moves[event.key]);
    else if (event.key === 'Enter') select(index, !isPinned);
    else if (event.key === 'Escape' && isPinned) {
      setPinned(false);
      setAnnouncement('');
    } else if ((event.key === '[' || event.key === ']') && onPage && !event.shiftKey)
      onPage(event.key === '[' ? -1 : 1);
    else if (range && onRange && !event.shiftKey) onRange(range);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function nearest(event: { clientX: number; currentTarget: HTMLElement }) {
    const rect = event.currentTarget.getBoundingClientRect();
    const position = ((event.clientX - rect.left) / rect.width) * width;
    let nearest = 0;
    buckets.forEach((_, i) => {
      if (Math.abs(x(i) - position) < Math.abs(x(nearest) - position)) nearest = i;
    });
    return nearest;
  }
  function hover(event: PointerEvent<HTMLDivElement>) {
    if (
      event.buttons &&
      Math.hypot(event.clientX - pointer.current.x, event.clientY - pointer.current.y) > 8
    )
      pointer.current.moved = true;
    if (event.pointerType !== 'mouse' || event.buttons || isPinned || !buckets.length) return;
    setSelected(buckets[nearest(event)].start);
  }
  const ticks = [
    data.start,
    // The middle of a day so far is an odd minute, which helps nobody.
    ...(data.bucket_seconds === 300
      ? []
      : [new Date((Date.parse(data.start) + Date.parse(data.end)) / 2).toISOString()]),
    data.end,
  ].map((at) =>
    at === data.end && data.end === data.as_of
      ? t('chart.now')
      : data.bucket_seconds === 300
        ? clockTime(Date.parse(at))
        : // A period ends at midnight: its last day is the one before.
          formatDate(new Date(Date.parse(at) - Number(at === data.end)), {
            month: 'short',
            day: 'numeric',
          }),
  );
  return (
    <div className="chart-kit">
      <header className="panel-header">
        <h2>{title}</h2>
        <p className="chart-readout meta" data-pinned={isPinned}>
          {active ? (
            <>
              <span title={absoluteTime(active.start)}>
                {bucketTime(active.start, data.bucket_seconds)}
              </span>{' '}
              ·{' '}
              {active.value === null ? (
                <strong>{reading(active, series)}</strong>
              ) : (
                <>
                  <strong>{bucketValue(active, series)}</strong>
                  {qualifiers(active) && ` · ${qualifiers(active)}`}
                </>
              )}
              {isPinned && ' · '}
              {isPinned && (
                <a
                  className="link"
                  href={`#/activity?type=all&from=${encodeURIComponent(active.start)}&to=${encodeURIComponent(active.end)}`}
                >
                  {t('chart.activity')}
                </a>
              )}
            </>
          ) : (
            [
              meanText,
              // A band too narrow for its own words is explained here.
              gapBands(buckets).some((band) => edgeX(band.end) - edgeX(band.start) < 64) &&
                t('chart.gapKey'),
            ]
              .filter(Boolean)
              .join(' · ')
          )}
        </p>
      </header>
      {/* The plot in words, for those who cannot see it. */}
      <p id={`${id}-summary`} className="sr-only">
        {[seriesLabel(series), meanText, compactRange(data.start, data.end)]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      {!drawn ? (
        <p className="chart-empty meta">
          {data.last_sample
            ? `${t('chart.empty')} · ${t('chart.lastSample')} ${compactTime(data.last_sample)}`
            : t('chart.noLastSample')}
        </p>
      ) : (
        <>
          <div className="chart-frame">
            <div className="chart-axis meta" aria-hidden="true">
              <span>{figure(max, false, series)}</span>
              <span>0</span>
            </div>
            <div
              ref={plot}
              className="chart-plot"
              role="group"
              aria-roledescription={t('chart.kind')}
              aria-label={title}
              aria-describedby={`${id}-summary ${id}-keys`}
              tabIndex={0}
              onKeyDown={key}
              onBlur={() => {
                if (!isPinned) setSelected(null);
              }}
              onPointerDown={(event) => {
                pointer.current = { x: event.clientX, y: event.clientY, moved: false };
              }}
              onPointerMove={hover}
              onPointerLeave={(event) => {
                if (event.pointerType === 'mouse' && !isPinned) setSelected(null);
              }}
              onClick={(event) => {
                if (pointer.current.moved) return;
                const at = nearest(event);
                select(at, !(isPinned && at === index));
              }}
            >
              <svg viewBox={`0 0 ${width} ${H}`} height={H} aria-hidden="true">
                {gapBands(buckets).map((band) => {
                  // An hour in a week is thinner than a grid line: it is drawn to be seen.
                  const real = edgeX(band.end) - edgeX(band.start),
                    span = Math.max(real, 8),
                    left = Math.min(edgeX(band.start) - (span - real) / 2, width - span);
                  return (
                    <g key={band.start}>
                      <rect className="bucket-gap" x={left} width={span} y="4" height={H - 8} />
                      {span >= 64 && (
                        <text
                          className="bucket-gap-label"
                          x={left + span / 2}
                          y={H / 2}
                          textAnchor="middle"
                        >
                          {t('chart.noData')}
                        </text>
                      )}
                    </g>
                  );
                })}
                {[0, 1].map((tick) => (
                  <line
                    key={tick}
                    className="bucket-grid"
                    x1="0"
                    x2={width}
                    y1={y(tick * max, max)}
                    y2={y(tick * max, max)}
                  />
                ))}
                {segments(buckets).map(({ indices, lowerBound }, segment) => (
                  <g key={segment}>
                    <path
                      className="bucket-line"
                      data-lower-bound={lowerBound}
                      d={indices
                        .map((i, j) => `${j ? 'L' : 'M'}${x(i)} ${y(buckets[i].value!, max)}`)
                        .join(' ')}
                      strokeDasharray={lowerBound ? '3 3' : undefined}
                    />
                    {indices.length === 1 && (
                      <circle
                        className="bucket-dot"
                        cx={x(indices[0])}
                        cy={y(buckets[indices[0]].value!, max)}
                        r="2.5"
                      />
                    )}
                  </g>
                ))}
                {active && (
                  <line className="bucket-cursor" x1={x(index)} x2={x(index)} y1="0" y2={H} />
                )}
                {active && active.value !== null && (
                  // Fill only: a stroked circle made text underlines rasterise unevenly.
                  <>
                    <circle className="bucket-ring" cx={x(index)} cy={y(active.value, max)} r="6" />
                    <circle className="bucket-dot" cx={x(index)} cy={y(active.value, max)} r="4" />
                  </>
                )}
              </svg>
              <div className="chart-ticks meta">
                {ticks.map((tick, i) => (
                  <span key={i}>{tick}</span>
                ))}
              </div>
            </div>
          </div>
          <p id={`${id}-keys`} className="sr-only">
            {t('chart.keys')}
          </p>
        </>
      )}
    </div>
  );
}
