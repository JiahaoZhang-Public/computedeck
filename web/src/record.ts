/** What History's record holds of the jobs a search asks for. */
import { useEffect, useState } from 'react';
import { api } from './api';
import { formatDate } from './format';
import { routeHash } from './routes';
import type { DeckEvent } from './types';

/** How long the service keeps its events. */
const KEPT_MS = 30 * 86_400_000;
const NONE: DeckEvent[] = [];

/** A search as the service takes it: without the "#" that rows put before a number. */
export const recordQuery = (query: string) =>
  query
    .replace(/(^|\s)#(?=\d)/g, '$1')
    .trim()
    .slice(0, 64);

export const shortDay = (at: string | number) =>
  formatDate(new Date(at), { month: 'short', day: 'numeric' });

/** The day the record starts; null before anything was collected. */
export const recordStart = (since: string | null | undefined) =>
  since ? shortDay(Math.max(Date.parse(since), Date.now() - KEPT_MS)) : null;

/** When the latest of some events happened. */
export const latestAt = (events: DeckEvent[]) =>
  Math.max(...events.map((event) => Date.parse(event.at)));

/** History over everything it keeps, with a search filled in. */
export const historyHash = (query: string, group = 'all') =>
  `${routeHash('activity')}?${new URLSearchParams({
    range: '30d',
    q: recordQuery(query),
    ...(group !== 'all' && { group }),
  })}`;

/**
 * The endings of jobs that the record holds for a search. Asked once typing pauses; an answer
 * to an earlier search is dropped.
 */
export function useEndedJobs(query: string, demo: boolean, cluster = 'all') {
  const q = recordQuery(query);
  let params = '';
  // One letter would name half the record.
  if (q.length > 1) {
    const search = new URLSearchParams({ demo: String(demo), q, range: '30d', limit: '200' });
    for (const type of ['job.finished', 'job.failed', 'job.ended']) search.append('type', type);
    if (cluster !== 'all') search.set('cluster_id', cluster);
    params = search.toString();
  }
  const [answer, setAnswer] = useState<{ params: string; events: DeckEvent[] | null }>();
  useEffect(() => {
    if (!params) return;
    let late = false;
    const timer = window.setTimeout(() => {
      void api<DeckEvent[]>(`/events?${params}`).then(
        (events) => !late && setAnswer({ params, events }),
        () => !late && setAnswer({ params, events: null }),
      );
    }, 250);
    return () => {
      late = true;
      window.clearTimeout(timer);
    };
  }, [params]);
  const mine = params && answer?.params === params ? answer : undefined;
  return {
    asking: !!params && !mine,
    failed: mine?.events === null,
    /** The answer is here, and holds nothing. */
    none: mine?.events?.length === 0,
    events: mine?.events ?? NONE,
  };
}
