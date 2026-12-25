import { jobCount } from '../domain';
import type { listedJobs } from '../domain';
import { t } from '../i18n';
import { summarizeView, useJobViews, viewLink } from '../jobViews';
import { Panel } from '../ui';
import type { Ctx } from './shared';

/** The saved job views pinned to the Overview, each with what it counts that is not zero. */
export function PinnedViews({
  ctx,
  listing,
}: {
  ctx: Ctx;
  listing: ReturnType<typeof listedJobs>;
}) {
  const { views } = useJobViews(ctx);
  const pinned = views.filter((view) => view.pinned);
  if (!pinned.length) return null;
  return (
    <Panel
      title={t('views.pinned')}
      className="pinned-views"
      actions={
        <a className="link" href="#/jobs">
          {t('views.all')}
        </a>
      }
    >
      <ul className="list">
        {pinned.map((view) => {
          const stats = summarizeView(view, ctx.data, ctx.groups, listing);
          // A count of none read says nothing; the note below says what is missing.
          const counts = [
            ['running', 'overview.running', stats.running, stats.incomplete],
            ['pending', 'overview.queued', stats.pending, stats.incomplete],
            ['failed', 'overview.failedJobs', stats.failed, stats.failuresPartial],
          ] as const;
          return (
            <li className="item" key={view.name}>
              <div className="item-open">
                <a className="link item-name" href={viewLink(view)}>
                  <strong>{view.name}</strong>
                </a>
                <span className="item-what toolbar">
                  {counts.map(
                    ([state, key, count, partial]) =>
                      count > 0 && (
                        <a
                          key={state}
                          className={state === 'failed' ? 'link red-text' : 'link muted'}
                          href={viewLink(view, state)}
                        >
                          {t(key, { count: jobCount(count, Number(partial)) })}
                        </a>
                      ),
                  )}
                  {stats.unseen > 0 && (
                    <span className="muted">{t('views.absent', { count: stats.unseen })}</span>
                  )}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
