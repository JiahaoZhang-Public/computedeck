import type { Source, Unmeasured } from '../types';
import type { Ctx } from './shared';
import { sourceLabel } from '../groups';
import { listText, locale, t } from '../i18n';
import '../ui/board.css';

/** A login or an account that did not answer, as the line below takes it. */
export const silent = ({ id, name }: Source): Unmeasured => ({
  subject: { kind: 'source', id, name },
  reason: { code: 'summary_source_stale' },
});

/**
 * The one line a page says about missing data: who did not answer, and that its totals may be
 * higher. It replaces a mark or a note beside every figure.
 */
export function PartialNote({
  ctx,
  items,
  hint = t('partial.hint'),
  uncounted = [],
}: {
  ctx: Ctx;
  items: Unmeasured[];
  /** What that means for this page, where it is not about totals. */
  hint?: string;
  /** Clusters that answered but did not say how many GPUs are free. */
  uncounted?: string[];
}) {
  // No line starts or ends with the dot of "Cluster A · bob", and a short name stays whole.
  const whole = (name: string) =>
    name.length > 24 ? name.replace(' · ', '\u00a0·\u00a0') : name.replaceAll(' ', '\u00a0');
  const named = (source: Source) => whole(sourceLabel(ctx.groups, source));
  const reads = (item: Unmeasured) => item.reason.code !== 'summary_capability_missing';
  const ids = new Set(items.filter(reads).map(({ subject }) => subject.id));
  // These logins answer, but keep no record of what failed.
  const unrecorded = items.filter((item) => !reads(item) && !ids.has(item.subject.id));
  // A cluster none of whose logins answered is named once; otherwise its login is.
  const names = ctx.groups.flatMap((group) => {
    const on = group.sources.filter((source) => source.enabled);
    const silent = on.filter((source) => ids.has(source.id));
    return silent.length && silent.length === on.length
      ? [whole(group.label)]
      : silent.map((source) => named(source));
  });
  const instances = items.filter(({ subject }) => subject.kind === 'instance');
  // A missing price or an unknown state is its own fact, not a missing GPU reading.
  const why = (...codes: string[]) =>
    instances.filter(({ reason }) => codes.includes(reason.code)).length;
  const prices = why('summary_price_missing');
  // These are named: a figure beside one of them looks as if it should have been added.
  const unsure = instances.filter(({ reason }) =>
    ['summary_lifecycle_unknown', 'summary_not_collected'].includes(reason.code),
  );
  const states = unsure.length;
  const machines = instances.length - prices - states;
  if (!names.length && !instances.length && !unrecorded.length && !uncounted.length) return null;
  const few = (all: string[]) =>
    listText(
      all.length > 3 ? [...all.slice(0, 2), t('partial.others', { count: all.length - 2 })] : all,
    );
  const rest = [
    uncounted.length > 0 && t('partial.free', { names: listText(uncounted) }),
    machines > 0 && t('partial.machines', { count: machines }),
    prices > 0 && t('partial.prices', { count: prices }),
    states > 0 && t('partial.states', { names: few(unsure.map(({ subject }) => subject.name)) }),
    unrecorded.length > 0 &&
      t('jobs.unrecorded', {
        names: listText(
          ctx.data.sources
            .filter((source) => unrecorded.some(({ subject }) => subject.id === source.id))
            .map((source) => named(source)),
        ),
      }),
    hint,
  ].filter(Boolean);
  // Chinese sentences follow one another without a space.
  const space = locale() === 'en' ? ' ' : '';
  return (
    <p className="partial-note">
      {names.length > 0 && (
        <>
          <a href="#/sources">{t('partial.silent', { names: few(names) })}</a>
          {space}
        </>
      )}
      {rest.join(space)}
    </p>
  );
}
