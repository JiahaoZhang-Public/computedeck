import { jobCount } from '../domain';
import type { listedJobs } from '../domain';
import { t } from '../i18n';
import { summarizeView, useJobViews, viewLink } from '../jobViews';
import { Panel } from '../ui';
import type { Ctx } from './shared';

/** The saved job views pinned to the Overview, each with its counts. */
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
      actions={
        <a className="link" href="#/jobs">
          {t('views.all')}
        </a>
      }
    >
      <div className="rows pinned-views">
        {pinned.map((view) => {
          const stats = summarizeView(view, ctx.data, ctx.groups, listing);
          return (
            <div className="toolbar bare" key={view.name}>
              <a href={viewLink(view)}>
                <strong>{view.name}</strong>
              </a>
              <a className="tag green" href={viewLink(view, 'running')}>
                {t('status.RUNNING')} {jobCount(stats.running, Number(stats.incomplete))}
              </a>
              <a className="tag" href={viewLink(view, 'pending')}>
                {t('status.PENDING')} {jobCount(stats.pending, Number(stats.incomplete))}
              </a>
              <a className={stats.failed ? 'tag red' : 'tag'} href={viewLink(view, 'failed')}>
                {t('jobs.failed24h')} {jobCount(stats.failed, Number(stats.failuresPartial))}
              </a>
              {stats.lastKnown > 0 && (
                <span className="muted">{t('views.known', { count: stats.lastKnown })}</span>
              )}
              {stats.unseen > 0 && (
                <span className="muted">{t('views.absent', { count: stats.unseen })}</span>
              )}
              {(stats.incomplete || stats.failuresPartial) && (
                <span className="muted">{t('views.partial')}</span>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}
