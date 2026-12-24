// @vitest-environment jsdom
// What the chart must never do: draw a value it does not have, or hide that one is a lower bound.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Chart } from './Chart';
import { average, compactRange, compactTime, reading } from './labels';
import { chartFixture } from './test-data';
import { gapBands, segments, timeX, y } from './geometry';
import { setLocale, t } from '../i18n';
import { clockTime, dateTime, money } from '../format';
import type { HistoryPoint } from '../types';

const point = (value: number | null, extra: Partial<HistoryPoint> = {}): HistoryPoint => ({
  at: '2026-10-13T10:00:00Z',
  allocated_gpus: value,
  gpu_utilization: value,
  coverage_count: 4,
  ...extra,
});
afterEach(() => {
  vi.useRealTimers();
  setLocale('en');
});
/** The chart of one series of these five-minute points, utilization unless asked. */
function markup(points: HistoryPoint[], series = 0) {
  const data = chartFixture(
    points.map((p, i) => ({ ...p, at: new Date(Date.parse(p.at) + i * 300000).toISOString() })),
  );
  data.series = [data.series[series]];
  data.start = data.series[0].buckets[0].start;
  data.end = data.series[0].buckets.at(-1)!.end;
  data.as_of = data.end;
  const node = document.createElement('div');
  node.innerHTML = renderToStaticMarkup(<Chart data={data} title="GPU use" />);
  return { node, data, buckets: data.series[0].buckets };
}

describe.each(['en', 'zh-CN'] as const)('chart honesty %s', (locale) => {
  it('breaks the line at unknown buckets and keeps isolated readings visible', () => {
    setLocale(locale);
    const { node, buckets } = markup([point(4), point(null), point(6), point(null), point(8)]);
    expect(segments(buckets).map((segment) => segment.indices)).toEqual([[0], [2], [4]]);
    expect(node.querySelectorAll('.bucket-line')).toHaveLength(3);
    expect(node.querySelectorAll('.bucket-gap')).toHaveLength(2);
    expect(node.querySelectorAll('.bucket-dot')).toHaveLength(3);
    for (const path of node.querySelectorAll('.bucket-line'))
      expect(path.getAttribute('d')).not.toContain('L');
  });

  it('keeps a trailing outage visible instead of stretching the last reading to now', () => {
    setLocale(locale);
    const { node } = markup([point(4), point(null), point(null), point(null)]);
    expect(node.querySelectorAll('.bucket-gap')).toHaveLength(1);
    expect(node.querySelector('.bucket-gap-label')!.textContent).toBe(t('chart.noData'));
    expect(Number(node.querySelector('.bucket-dot')!.getAttribute('cx'))).toBeLessThan(200);
  });

  it('dashes only lower bounds, and says how much of the fleet a figure covers', () => {
    setLocale(locale);
    const { node, buckets } = markup(
      [point(8), point(null, { known_allocated_gpus: 8, unknown_allocation_sources: 1 })],
      1,
    );
    expect(buckets.map((bucket) => bucket.value)).toEqual([8, 8]);
    expect(node.querySelectorAll('[data-lower-bound=false][stroke-dasharray]')).toHaveLength(0);
    expect(node.querySelector('[data-lower-bound="true"]')!.getAttribute('stroke-dasharray')).toBe(
      '3 3',
    );
    const eight = t('chart.atLeast', { value: `8 ${t('chart.gpuUnit')}` });
    expect(reading(buckets[1], 'allocation')).toContain(eight);
    expect(reading(buckets[1], 'allocation')).not.toContain('+');
    expect(reading(buckets[1], 'allocation')).toContain(t('chart.sources', { known: 1, total: 2 }));
    // The average of a period with a lower bound in it is one too.
    expect(node.querySelector('.chart-readout')!.textContent).toBe(
      t('chart.inUseAverage', { value: eight }),
    );
  });

  it('draws nothing where nothing was read, and gives no average of it', () => {
    setLocale(locale);
    const { node, buckets } = markup([point(null)]);
    expect(node.querySelector('.chart-empty')).not.toBeNull();
    expect(node.querySelector('.bucket-line')).toBeNull();
    expect(node.querySelector('.chart-readout')!.textContent).toBe('');
    expect(average(buckets)).toBeNull();
  });

  it('puts units beside values and never rounds a lower bound up', () => {
    setLocale(locale);
    const { buckets } = markup([point(60.9)]);
    expect(reading(buckets[0], 'utilization')).toContain('61%');
    const bound = { ...buckets[0], value: 12.3456, lower_bound: true };
    const series = chartFixture([point(1)]).series[0];
    const as = (format: NonNullable<typeof series.format>) => ({ ...series, format });
    const atLeast = (value: string) => t('chart.atLeast', { value });
    expect(reading(bound, 'allocation')).toBe(atLeast(`12.3 ${t('chart.gpuUnit')}`));
    expect(reading({ ...bound, value: 60.99 }, 'utilization')).toBe(atLeast('61%'));
    expect(reading(bound, as({ kind: 'money', currency: 'USD' }))).toBe(
      atLeast(money(12.34, 'USD')),
    );
    // A complete figure is rounded to the nearest, and claims no "at least".
    expect(reading({ ...bound, lower_bound: false }, as({ kind: 'money', currency: 'EUR' }))).toBe(
      money(12.35, 'EUR'),
    );
  });
});

it('weighs the average by the readings behind each bucket', () => {
  const [bucket] = chartFixture([point(10)]).series[0].buckets;
  expect(average([bucket, { ...bucket, value: 40, samples: 3 }])).toEqual({
    value: 32.5,
    lower: false,
  });
});

it('maps bucket edges to elapsed time, not to equal columns', () => {
  expect(timeX(0, 0, 24, 640)).toBe(0);
  expect(timeX(24, 0, 24, 640)).toBe(640);
  expect(timeX(6, 0, 24, 640)).toBe(160);
  // Zero and the top stay inside the plot.
  expect(y(0, 100)).toBe(108);
  expect(y(100, 100)).toBe(4);
});

it('covers one outage with one band and continues the line through held bins', () => {
  const { buckets } = markup(
    [point(null), point(null), point(null), point(8), point(8)],
    1 /* allocation */,
  );
  buckets[2].gap_reason = { code: 'chart_not_collecting' };
  buckets[4].samples = 0;
  buckets[4].held_from = buckets[3].start;
  expect(gapBands(buckets)).toEqual([{ start: buckets[0].start, end: buckets[2].end }]);
  expect(segments(buckets).map((segment) => segment.indices)).toEqual([[3, 4]]);
});

describe.each(['en', 'zh-CN'] as const)('compact chart time %s', (locale) => {
  it('uses local short times, dates only when needed, and labels held readings', () => {
    setLocale(locale);
    vi.useFakeTimers();
    const now = '2026-01-15T14:00:00Z',
      start = '2026-01-15T13:55:00Z';
    vi.setSystemTime(new Date(now));
    expect(compactRange(start, now)).toBe(
      `${clockTime(Date.parse(start))} – ${clockTime(Date.parse(now))}`,
    );
    const yesterday = '2026-01-14T13:55:00Z';
    expect(compactTime(yesterday)).toBe(dateTime(yesterday));
    expect(compactRange(yesterday, now)).toBe(`${dateTime(yesterday)} – ${dateTime(now)}`);
    const bucket = chartFixture([point(8)]).series[0].buckets[0];
    expect(reading({ ...bucket, held_from: start, samples: 0 }, 'utilization')).toContain(
      t('chart.held', { time: clockTime(Date.parse(start)) }),
    );
  });
});
