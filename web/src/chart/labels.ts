import { calendarDate, clockTime, dateTime, formatDate, money, number } from '../format';
import { formatMessage, t } from '../i18n';
import type { Bucket, ChartSeries } from './types';

export function compactTime(at: string, now = Date.now()) {
  return calendarDate(new Date(at)) === calendarDate(new Date(now))
    ? clockTime(Date.parse(at))
    : dateTime(at);
}
export function compactRange(start: string, end: string, now = Date.now()) {
  const sameDay = calendarDate(new Date(start)) === calendarDate(new Date(end));
  return sameDay
    ? `${compactTime(start, now)} – ${clockTime(Date.parse(end))}`
    : `${dateTime(start)} – ${dateTime(end)}`;
}
/** When one bucket was: its day, with the hour where a bucket is shorter than a day. */
export function bucketTime(at: string, seconds: number, now = Date.now()) {
  const day = { month: 'short', day: 'numeric' } as const;
  if (seconds >= 86400) return formatDate(new Date(at), day);
  return calendarDate(new Date(at)) === calendarDate(new Date(now))
    ? clockTime(Date.parse(at))
    : formatDate(new Date(at), { ...day, hour: '2-digit', minute: '2-digit' });
}

export function seriesLabel(series: ChartSeries) {
  return series.label ?? t(series.id === 'utilization' ? 'chart.utilization' : 'chart.allocated');
}
export function seriesFormat(series: ChartSeries | string): NonNullable<ChartSeries['format']> {
  return typeof series === 'string'
    ? { kind: series === 'utilization' ? ('percent' as const) : ('gpu' as const) }
    : (series.format ?? seriesFormat(series.id));
}
export function figure(value: number | null, lower: boolean, series: ChartSeries | string) {
  if (value === null) return t('status.unknown');
  const format = seriesFormat(series);
  const said = (text: string) => (lower ? t('chart.atLeast', { value: text }) : text);
  // Round bounds down explicitly, including on older WebKit without roundingMode.
  if (format.kind === 'money') return said(money(value, format.currency ?? 'XXX', lower));
  const text = number(lower ? Math.floor(value * 10) / 10 : Math.round(value * 10) / 10, {
    maximumFractionDigits: format.kind === 'percent' ? 0 : 1,
  });
  if (format.kind === 'percent') return said(`${text}%`);
  return said(`${text} ${t(format.kind === 'gpu_hours' ? 'chart.gpuHoursUnit' : 'chart.gpuUnit')}`);
}
export function bucketValue(bucket: Bucket, id: ChartSeries | string) {
  return figure(bucket.value, bucket.lower_bound, id);
}
/** What qualifies a bucket's figure; a complete one needs no words. */
export function qualifiers(bucket: Bucket) {
  return [
    bucket.known_sources !== null && bucket.known_sources < bucket.total_sources!
      ? t('chart.sources', { known: bucket.known_sources, total: bucket.total_sources! })
      : bucket.partial
        ? t('chart.partialData')
        : '',
    bucket.held_from ? t('chart.held', { time: compactTime(bucket.held_from) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
export function reading(bucket: Bucket, id: ChartSeries | string) {
  const value = bucket.value === null ? formatMessage(bucket.gap_reason) : bucketValue(bucket, id);
  return [value, qualifiers(bucket)].filter(Boolean).join(' · ');
}

/** The mean of what was recorded in the buckets shown, weighted by their samples. */
export function average(buckets: Bucket[]) {
  let sum = 0,
    weight = 0,
    lower = false;
  for (const bucket of buckets) {
    if (bucket.value === null) continue;
    const samples = bucket.samples || 1;
    sum += bucket.value * samples;
    weight += samples;
    lower ||= bucket.lower_bound;
  }
  return weight ? { value: sum / weight, lower } : null;
}

/** Where a scale from 0 ends: the next round number, so that its bars stand against $50, not $40.16. */
export function roundTop(max: number): number {
  if (!(max > 0)) return 0;
  const unit = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 3, 4, 5, 6, 8].find((step) => step * unit >= max)! * unit || 10 * unit;
}
