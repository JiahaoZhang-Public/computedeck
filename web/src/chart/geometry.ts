import type { Bucket } from './types';

export const W = 640;
export const H = 112;
export const timeX = (at: number, start: number, end: number, width = W) =>
  ((at - start) / (end - start)) * width;
/** Four pixels of air above and below, so a line at 0 or at the top keeps its width. */
export const y = (value: number, max: number, height = H) =>
  height - 4 - (value / max) * (height - 8);

/** Break only at gaps; an edge touching a lower bound is dashed. */
export function segments(buckets: Bucket[]) {
  const result: { indices: number[]; lowerBound: boolean }[] = [];
  buckets.forEach((bucket, i) => {
    if (bucket.value === null) return;
    const previous = result.at(-1);
    if (previous?.indices.at(-1) === i - 1 && buckets[i - 1].end === bucket.start) {
      const lowerBound = buckets[i - 1].lower_bound || bucket.lower_bound;
      if (previous.lowerBound === lowerBound) previous.indices.push(i);
      else result.push({ indices: [i - 1, i], lowerBound });
    } else result.push({ indices: [i], lowerBound: bucket.lower_bound });
  });
  return result;
}

/** Merge neighbouring missing buckets, so one wash covers a whole outage. */
export function gapBands(buckets: Bucket[]) {
  const bands: { start: string; end: string }[] = [];
  for (const bucket of buckets) {
    if (bucket.value !== null) continue;
    const previous = bands.at(-1);
    if (previous?.end === bucket.start) previous.end = bucket.end;
    else bands.push({ start: bucket.start, end: bucket.end });
  }
  return bands;
}
