import { useState } from 'react';
import { api } from './api';
import { number } from './format';
import { errorText, t } from './i18n';
import type { Job, JobEvidence } from './types';

/** A job's output and memory use, read only when asked and kept only while its panel is open. */
export function useEvidence(job: Job, demo: boolean) {
  const key = `${demo} ${job.source_id} ${job.id} ${job.state}`;
  const [state, setState] = useState<{
    key: string;
    busy?: boolean;
    data?: JobEvidence;
    error?: string;
  }>();
  const current = state?.key === key ? state : undefined;
  async function read() {
    if (current?.busy) return;
    const data = current?.data;
    setState({ key, busy: true, data });
    // A reply for a job that is no longer shown is dropped.
    const settle = (next: { data?: JobEvidence; error?: string }) =>
      setState((now) => (now?.key === key ? { key, ...next } : now));
    const body = { source_id: job.source_id, job_id: job.id };
    try {
      settle({
        data: demo
          ? await api<JobEvidence>(
              `/jobs/inspect?${new URLSearchParams({ demo: 'true', ...body })}`,
            )
          : await api<JobEvidence>('/jobs/inspect', body),
      });
    } catch (reason) {
      settle({ data, error: errorText(reason, 'evidence.error') });
    }
  }
  return { ...current, read };
}

/** MiB, as Slurm counts, under the names people use. */
function memory(megabytes: number) {
  const [value, unit] = megabytes < 1024 ? [megabytes, 'MB'] : [megabytes / 1024, 'GB'];
  return `${number(value, { maximumFractionDigits: 1 })} ${unit}`;
}

export function memoryFigure(data: JobEvidence | undefined) {
  const { peak_mb, requested_mb, basis } = data?.memory ?? {};
  const requested = requested_mb == null ? null : memory(requested_mb);
  const label = t('evidence.peak');
  if (peak_mb == null)
    return { label, value: '—', tag: !!requested && t('evidence.requested', { requested }) };
  const peak = memory(peak_mb);
  if (basis === 'job' && requested)
    return {
      label,
      value: t('evidence.ofRequested', { peak, requested }),
      tag: t('evidence.sampled'),
    };
  // The largest task of several does not compare with what the whole job asked for.
  return {
    label,
    value: peak,
    tag: requested ? t('evidence.perTask', { requested }) : t('evidence.oneTask'),
  };
}
