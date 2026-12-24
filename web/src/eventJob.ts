import type { DeckEvent, Job } from './types';

/** An immutable event snapshot, with missing fields kept unknown. */
export function eventJob(event: DeckEvent): Job | null {
  const row = event.data.job;
  if (!row?.id || !['job.started', 'job.finished', 'job.failed', 'job.ended'].includes(event.type))
    return null;
  const job: Job = {
    source_id: event.source_id ?? '',
    cluster_id: event.data.cluster_id ?? '',
    name: row.id,
    user: event.data.username ?? '',
    account: '',
    partition: null,
    qos: null,
    state: 'unknown',
    gpu_count: null,
    gpu_type: null,
    cpu_count: null,
    node: null,
    elapsed: '',
    reason: null,
    gpu_utilization: null,
    cpu_utilization: null,
    memory_utilization: null,
    observed_at: null,
    ...row,
    id: row.id,
  };
  if (event.type === 'job.finished') {
    job.state =
      event.data.state ?? (event.data.outcome === 'unknown' ? 'unknown' : (row.state ?? 'unknown'));
    job.exit_code = event.data.exit_code === undefined ? row.exit_code : event.data.exit_code;
    job.ended_at = event.data.ended_at;
    if (event.data.outcome === 'unknown') {
      job.end = null;
      job.reason = null;
    }
  }
  if (event.type === 'job.ended') {
    job.state = 'unknown';
    job.end = null;
    job.ended_at = null;
  }
  return job;
}
