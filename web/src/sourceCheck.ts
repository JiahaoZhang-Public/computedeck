import { useEffect, useState } from 'react';
import type { CollectionNode, DriverInfo, Source } from './types';
import { errorText, formatMessage, localized, t } from './i18n';
import { testSource } from './sourceActions';
import { sourceFailure, type NextStep } from './sourceHelp';
import type { Diagnostic } from './ConnectionChecks';

/** Whether the first collection of a newly added source has finished. */
export function checkFinished(source: Source) {
  return !!source.last_attempt && source.status !== 'syncing' && source.status !== 'unconfigured'
    ? source.status === 'error' || !!source.last_success
    : false;
}

export type CheckRow = {
  id: string;
  label: string;
  state: Diagnostic['state'] | 'skipped';
  detail?: string;
  /** What the other side said, in its own words. */
  raw?: string;
  command?: string;
  /** What to do about a failure. */
  step?: NextStep | null;
};

/** A row as the service says it, in the reader's language. */
export const shown = (row: Diagnostic): CheckRow => ({
  ...row,
  label: localized(row.label),
  detail: localized(row.detail),
});

/**
 * What the check found and what the first reading brought, as one list in the order they
 * happen. The first step that failed carries the only advice; what comes after it was not tried.
 * `source` is left out while the reading is still under way.
 */
export function checkRows(
  found: Diagnostic[],
  source: Source | undefined,
  info: DriverInfo,
  nodes: CollectionNode[] = [],
): CheckRow[] {
  const done = !!source && checkFinished(source);
  const failed = done && source.status === 'error';
  const failure = failed ? sourceFailure(source, nodes) : null;
  const reads = new Set(info.checks.map((check) => check.capability));
  // What is read has rows of its own below, and a kind with no step to check needs no row.
  const rows = found.filter((row) => row.id !== 'connection' && !reads.has(row.id)).map(shown);
  // The recorded failure says what the rest of the app says about it.
  const told = failure && {
    detail: failure.line || formatMessage(source!.error),
    raw: failure.line ? failure.detail : undefined,
    step: failure.step,
    command: undefined,
  };
  const broken = rows.find((row) => row.state === 'failed');
  if (broken) Object.assign(broken, told);
  // The note on the key is about an answer that has since come.
  const key = rows.find((row) => row.id === 'credential' && row.state === 'ok');
  if (done && key) key.detail = undefined;
  if (!broken && (!done || failed || !reads.size))
    rows.push({
      id: 'read',
      label: t('source.check.read'),
      state: !done ? 'checking' : failed ? 'failed' : 'ok',
      ...told,
    });
  if (!done && !broken) return rows;
  for (const check of info.checks) {
    const notice = source?.warnings?.find(
      (item) => typeof item !== 'string' && item.code === check.warning,
    );
    rows.push({
      id: check.capability,
      label: localized(check.label),
      state:
        !done || failed
          ? 'skipped'
          : source.capabilities.includes(check.capability)
            ? 'ok'
            : 'missing',
      detail: notice ? formatMessage(notice) : undefined,
    });
  }
  return rows;
}

type Found = { key: string; rows: Diagnostic[] | null; done: boolean; error: string | null };

/** "Test connection" as it runs: the service's rows so far. Each `round` asks again. */
export function useChecks(sourceId: string | null, round = 0) {
  const key = `${sourceId}:${round}`;
  // With nothing to ask, nothing is waited for.
  const fresh: Found = { key, rows: null, done: !sourceId, error: null };
  const [found, setFound] = useState(fresh);
  useEffect(() => {
    if (!sourceId) return;
    let closed = false;
    const controller = new AbortController();
    const say = (next: Partial<Found>) => {
      if (closed) return;
      const start = { key, rows: null, done: false, error: null };
      setFound((last) => ({ ...(last.key === key ? last : start), ...next }));
    };
    void testSource(sourceId, { signal: controller.signal, onRows: (rows) => say({ rows }) })
      .then((rows) => rows && say({ rows, done: true }))
      .catch((reason) => say({ error: errorText(reason, 'error.service'), done: true }));
    return () => {
      closed = true;
      controller.abort();
    };
  }, [sourceId, key]);
  return found.key === key ? found : fresh;
}
