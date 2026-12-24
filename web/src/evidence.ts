import { useLayoutEffect, useRef, useState } from 'react';
import { api } from './api';
import { number } from './format';
import { errorText } from './i18n';
import type { Job, JobEvidence } from './types';

/** A job's output and memory use, read only when asked and kept only while its panel is open. */
export function useEvidence(job: Job | undefined, demo: boolean) {
  const key = `${demo} ${job?.source_id} ${job?.id} ${job?.state}`;
  const [state, setState] = useState<{
    key: string;
    busy?: boolean;
    data?: JobEvidence;
    error?: string;
  }>();
  const current = state?.key === key ? state : undefined;
  async function read() {
    if (!job || current?.busy) return;
    const data = current?.data;
    setState({ key, busy: true, data, error: current?.error });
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

/**
 * A failed job's log loads by itself, once, when its panel opens or steps to it: never later,
 * never for a list. Reading it is one command on the cluster.
 */
export function useReadOnOpen(read: () => void, wanted: boolean, opened: string) {
  const asked = useRef('');
  // Before the panel is painted, so that nothing shows as if the log were not on its way.
  useLayoutEffect(() => {
    if (asked.current === opened) return;
    asked.current = opened;
    if (wanted) read();
  });
}

// Python and most runtimes end a trace with "SomethingError: message".
const RAISED = /^(?:\w+\.)*(\w*(?:Error|Exception|Interrupt|Exit))(?::\s*(.*))?$/;
const SAYS_ERROR = /\b(?:error|fatal|out of memory|segmentation fault|command not found)\b/i;
// The scheduler's own lines repeat what the job's state already says.
const SCHEDULER = /^(?:slurmstepd|srun|sbatch)\b/;
const FRAME = /^\s*File "([^"]+)", line (\d+)/;

/**
 * The line of a log that says why the program stopped, and where its own code was. Nothing is
 * guessed: without such a line there is no answer.
 */
export function findError(log: string) {
  const lines = log.split('\n').map((line) => line.trimEnd());
  const last = (match: (line: string) => boolean) => {
    for (let at = lines.length - 1; at >= 0; at--) if (match(lines[at])) return at;
    return -1;
  };
  let at = last((line) => RAISED.test(line));
  if (at < 0) at = last((line) => SAYS_ERROR.test(line) && !SCHEDULER.test(line));
  if (at < 0) return null;
  const raised = RAISED.exec(lines[at]);
  // A module path and the quotes a KeyError adds say nothing to a reader.
  const message = raised?.[2]?.replace(/^'(.*)'$|^"(.*)"$/, '$1$2');
  const text = raised ? [raised[1], message].filter(Boolean).join(': ') : lines[at].trim();
  let where: { file: string; line: string } | null = null;
  for (let i = at - 1; i >= 0 && !where; i--) {
    const frame = FRAME.exec(lines[i]);
    // The reader's own file, not a library's.
    if (frame && !/site-packages|dist-packages|^<|\/lib\/python/.test(frame[1]))
      where = { file: frame[1].split('/').slice(-2).join('/'), line: frame[2] };
  }
  return { at, text, where };
}

/** The last checkpoint file a log names, to resume from. */
export function lastCheckpoint(log: string) {
  const named = [...log.matchAll(/[\w./-]+\.(?:pt|pth|ckpt|safetensors)\b/g)];
  return named.at(-1)?.[0].split('/').at(-1) ?? null;
}

/** MiB, as Slurm counts, under the names people use. */
function memory(megabytes: number) {
  const [value, unit] = megabytes < 1024 ? [megabytes, 'MB'] : [megabytes / 1024, 'GB'];
  return `${number(value, { maximumFractionDigits: 1 })} ${unit}`;
}

/** Peak and requested CPU memory, as far as accounting tells them. */
export function memoryUse(data: JobEvidence | undefined) {
  const { peak_mb, requested_mb, basis } = data?.memory ?? {};
  return {
    peak: peak_mb == null ? null : memory(peak_mb),
    requested: requested_mb == null ? null : memory(requested_mb),
    // The largest task of several does not compare with what the whole job asked for.
    oneTask: peak_mb != null && basis !== 'job',
  };
}
