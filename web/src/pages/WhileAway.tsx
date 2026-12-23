import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../api';
import { closeAway, countEvents, useAwaySince } from '../away';
import type { AwayCounts } from '../away';
import { ClockText } from '../data/ClockText';
import { relativeTime } from '../domain';
import { t } from '../i18n';
import type { DeckEvent } from '../types';
import type { Ctx } from './shared';

/** The service's limit of rows; with that many, the counts are lower bounds. */
const LIMIT = 200;
const KINDS = ['failed', 'completed', 'started'] as const;

/** One line on return: how the jobs went since the last visit, each count a link to them. */
export function WhileAway({ ctx }: { ctx: Ctx }) {
  const last = useAwaySince();
  const [closed, setClosed] = useState(false);
  // Example data shows what a morning looks like.
  const [example] = useState(() => new Date(Date.now() - 8 * 3_600_000).toISOString());
  const since = ctx.demo ? (closed ? null : example) : last;
  const [seen, setSeen] = useState<{
    since: string;
    to: string;
    counts: AwayCounts;
    more: boolean;
  } | null>(null);
  useEffect(() => {
    if (!since) return;
    let current = true;
    const query = new URLSearchParams({
      demo: String(ctx.demo),
      group: '1',
      category: 'jobs',
      limit: String(LIMIT),
      since,
    });
    const to = new Date().toISOString();
    // A line that cannot be read is left out: Activity itself says what is wrong.
    api<DeckEvent[]>(`/events?${query}`).then(
      (rows) => {
        if (current) setSeen({ since, to, counts: countEvents(rows), more: rows.length === LIMIT });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [since, ctx.demo, ctx.data.token]);

  if (!since || !seen) return null;
  const { counts, more } = seen;
  const kinds = KINDS.filter((kind) => counts[kind] > 0);
  if (!kinds.length) return null;
  const period = new URLSearchParams({ from: seen.since, to: seen.to });
  return (
    <section className="while-away" aria-label={t('away.title')}>
      <span>
        <ClockText>{() => t('away.since', { time: relativeTime(seen.since) })}</ClockText>
      </span>
      {kinds.map((kind) => (
        <a key={kind} className="tag" href={`#/activity?type=jobs&outcome=${kind}&${period}`}>
          {t(`away.${kind}`, { count: `${more ? '≥ ' : ''}${counts[kind]}` })}
        </a>
      ))}
      <button
        className="icon-button"
        aria-label={t('away.close')}
        title={t('away.close')}
        onClick={() => {
          if (ctx.demo) setClosed(true);
          else closeAway();
          document.getElementById('attention')?.focus();
        }}
      >
        <X size={14} />
      </button>
    </section>
  );
}
