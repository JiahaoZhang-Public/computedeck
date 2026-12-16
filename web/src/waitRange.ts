import { lowUseDuration, t } from './i18n';
import type { WaitHistory as History } from './types';

/** A login's wait history and the request to look up in it. */
type Request = [
  history: History | undefined,
  qos: string | null,
  partition: string | null | undefined,
  gpus: number | null,
];

export function waitDuration(seconds: number) {
  if (seconds < 60) return t('wait.seconds', { count: Math.round(seconds) });
  return lowUseDuration(Math.round(seconds / 60));
}

/** Buckets of the login's finished jobs that asked for what this request asks for. */
function similar(...[history, qos, partition, gpus]: Request) {
  const partitions = partition?.split(',').map((value) => value.trim());
  return (history?.status === 'available' ? history.buckets : []).filter(
    (item) =>
      item.qos === qos &&
      (partitions ? partitions.includes(item.partition ?? '') : item.partition === null) &&
      gpus != null &&
      gpus >= item.gpu_min &&
      gpus <= item.gpu_max,
  );
}

/**
 * The 25th–75th percentile range of a matching bucket with enough samples, with what it
 * rests on: the number of finished jobs, and the upper end in seconds.
 */
export function typicalWait(...request: Request) {
  const bucket = similar(...request).find(
    (item) => item.samples >= 8 && item.p25_seconds != null && item.p75_seconds != null,
  );
  return bucket
    ? {
        range: t('wait.rangeShort', {
          low: waitDuration(bucket.p25_seconds!),
          high: waitDuration(bucket.p75_seconds!),
        }),
        samples: bucket.samples,
        high: bucket.p75_seconds!,
      }
    : null;
}

/**
 * How many similar finished jobs there are when they are too few for a range; null when
 * that is not known either (no usable accounting, or a request it cannot be matched to).
 */
export function waitSamples(...[history, qos, partition, gpus]: Request) {
  if (history?.status !== 'available' || history.unknown_gpu_samples) return null;
  if (qos == null || gpus == null) return null;
  return Math.max(0, ...similar(history, qos, partition, gpus).map((item) => item.samples));
}

/** The 25th–75th percentile range alone, when a matching bucket has enough samples. */
export function waitRange(...request: Request) {
  return typicalWait(...request)?.range ?? null;
}
