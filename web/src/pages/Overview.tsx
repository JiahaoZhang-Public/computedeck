import { ClockText } from '../data/ClockText';
import { Suspense, useId, useState } from 'react';
import { X } from 'lucide-react';
import type { Attention, Job } from '../types';
import { GpusInUse, UnmeasuredLinks } from './UnmeasuredLinks';
import { attentionCause, attentionText } from '../health';
import { commonCause, failureCoverage, failureEnd, failuresByName } from '../failures';
import { errorText, t } from '../i18n';
import {
  groupArrays,
  jobCount,
  jobsMissing,
  listedJobs,
  partialCount,
  relativeTime,
  dateTime,
} from '../domain';
import { groupLabel } from '../groups';
import { routeHash } from '../routes';
import { Empty, Meter, Panel, Stat, Status } from '../ui';
import type { Ctx } from './shared';
import { lazyView } from '../app/lazyView';
import { JobsMissingNote, JobsNotCollected, JobsTable } from './shared';
import { allocationText, groupSummary } from './summary';

// Nothing waits for these: they come after a request, or not on every visit.
const ActivityTeaser = lazyView(async () => ({
  default: (await import('./Activity')).ActivityTeaser,
}));
const WhileAway = lazyView(async () => ({ default: (await import('./WhileAway')).WhileAway }));
const PinnedViews = lazyView(async () => ({
  default: (await import('./PinnedViews')).PinnedViews,
}));
// The first run only: its own file, loaded when needed.
const SetupGuide = lazyView(async () => ({ default: (await import('./SetupGuide')).SetupGuide }));

export function OverviewPage({ ctx }: { ctx: Ctx }) {
  const { data, demo } = ctx;
  const summary = data.summary;
  // Current jobs first, then the last-known jobs of logins whose job list is not current.
  const listing = listedJobs(data);
  const { jobs: allJobs, stale } = listing;
  const jobRows = groupArrays(allJobs).slice(0, 8);
  const visibleJobs = jobRows.flatMap((row) => ('jobs' in row ? row.jobs : [row]));
  const missingJobs = jobsMissing(data);
  const setupNeeded =
    !demo && !data.sources.length && !data.instances.length && !ctx.attention.length;
  const issues = data.attention_count ?? ctx.attention.length;
  const clusterLogins = data.sources.filter(
    (source) => source.kind === 'cluster' && source.enabled,
  ).length;
  const hasClusters = clusterLogins > 0;
  const jobsKnown = summary.jobs.missing_source_ids.length < clusterLogins;
  const coverage = failureCoverage(data);
  const failures = data.recent_failures ?? [];
  const failedCount = coverage.known ? jobCount(failures.length, coverage.missing.length) : '—';
  const uncounted = (count: number) => count > 0 && t('unmeasured.count', { count });
  const asides =
    demo && !__TEST_PLUGIN_SLOTS__ ? [] : ctx.webPlugins.filter((plugin) => plugin.overview);
  // Before anything is connected the dashboard has nothing to say; show how to start.
  if (setupNeeded)
    return (
      <Suspense>
        <SetupGuide ctx={ctx} />
      </Suspense>
    );
  // Nothing was read yet: there is no figure to show, so what stops it comes first.
  const unread =
    !demo &&
    data.sources.length > 0 &&
    !data.instances.length &&
    data.sources.every((source) => !source.last_success);
  const waiting = unread && data.sources.every((source) => source.status !== 'error');
  return (
    <>
      {waiting && (
        <div className="callout amber first-collection">
          <strong>{t('overview.waiting')}</strong>
          <span>{t('overview.waitingHint')}</span>
        </div>
      )}
      <Suspense>
        <WhileAway ctx={ctx} />
      </Suspense>
      {!unread && (
        <div className={hasClusters ? 'stats with-free' : 'stats'}>
          {hasClusters && <FreeGpus ctx={ctx} />}
          <Stat
            label={t('overview.allocated')}
            href="#/usage"
            hint={uncounted(summary.unmeasured.length + summary.unmonitored)}
            value={<GpusInUse ctx={ctx} />}
          />
          <Stat
            label={t('overview.queued')}
            href="#/jobs?state=pending"
            hint={
              hasClusters &&
              summary.requested == null &&
              uncounted(summary.queued_unmeasured.length)
            }
            value={
              <UnmeasuredLinks
                value={partialCount(summary.requested, summary.known_requested)}
                items={hasClusters && summary.requested == null ? summary.queued_unmeasured : []}
                ctx={ctx}
              />
            }
          />
          <Stat
            label={t('overview.running')}
            href="#/jobs?state=running"
            value={
              <UnmeasuredLinks
                value={partialCount(summary.running, jobsKnown ? summary.known_running : null)}
                items={
                  hasClusters && summary.running == null
                    ? summary.queued_unmeasured.filter((item) =>
                        summary.jobs.missing_source_ids.includes(item.subject.id),
                      )
                    : []
                }
                ctx={ctx}
              />
            }
          />
          {hasClusters && (
            <Stat
              label={t('jobs.failed24h')}
              href="#/jobs?state=failed"
              alert={coverage.known && failures.length > 0}
              hint={uncounted(coverage.missing.length)}
              value={<UnmeasuredLinks value={failedCount} items={coverage.missing} ctx={ctx} />}
            />
          )}
        </div>
      )}
      {/* What needs you and what is running lead; capacity and history sit beside them. */}
      <div className="overview-grid">
        <div className="overview-main">
          <FailedJobs ctx={ctx} />
          <AttentionSection ctx={ctx} issues={issues} jobs={allJobs} />
          {unread && !ctx.readOnly && (
            <p>
              <button className="link" onClick={ctx.toggleDemo}>
                {t('setup.demo')}
              </button>
            </p>
          )}
          <Suspense>
            <PinnedViews ctx={ctx} listing={listing} />
          </Suspense>
          <Panel
            title={
              <>
                {t('overview.jobs')}
                {/* A partial count is its own trigger: it opens whose jobs are not counted. */}
                <span className="count">
                  {missingJobs.length > 0 && allJobs.length > 0 ? (
                    <JobsMissingNote
                      ctx={ctx}
                      missing={missingJobs}
                      staleRows={visibleJobs.some((job) => stale.has(job.source_id))}
                      staleCount={visibleJobs.filter((job) => stale.has(job.source_id)).length}
                      value={jobCount(summary.jobs.known, summary.jobs.missing_source_ids.length)}
                    />
                  ) : (
                    jobCount(summary.jobs.known, summary.jobs.missing_source_ids.length)
                  )}
                </span>
              </>
            }
            actions={
              <a className="link" href={routeHash('jobs')}>
                {t('overview.allJobs')}
              </a>
            }
          >
            <JobsTable
              jobs={jobRows}
              groups={ctx.groups}
              onOpen={ctx.openJob}
              onOpenArray={ctx.openArray}
              stale={stale}
              empty={
                missingJobs.length ? (
                  <JobsNotCollected
                    groups={ctx.groups}
                    missing={missingJobs}
                    partial={hasClusters && missingJobs.length < clusterLogins}
                  />
                ) : (
                  <Empty
                    title={t('overview.jobs.empty')}
                    text={hasClusters ? undefined : t('overview.jobs.emptyHint')}
                  />
                )
              }
            />
          </Panel>
        </div>
        <div className="overview-side">
          <Panel
            title={t('overview.sources')}
            actions={
              <a className="link" href={routeHash('sources')}>
                {t('overview.manageSources')}
              </a>
            }
          >
            <Places ctx={ctx} />
          </Panel>
          <Suspense fallback={<Panel title={t('activity.title')}>{t('common.loading')}</Panel>}>
            <ActivityTeaser key={String(demo)} ctx={ctx} />
          </Suspense>
        </div>
      </div>
      {asides.map((plugin) => {
        const Aside = plugin.overview!;
        return (
          <div className="plugin-slot" data-plugin={plugin.id} key={plugin.id}>
            <Aside {...ctx.plugin} />
          </div>
        );
      })}
    </>
  );
}

/** Needs attention: each item can be dismissed; an empty list is one quiet line. */
function AttentionSection({ ctx, issues, jobs }: { ctx: Ctx; issues: number; jobs: Job[] }) {
  const active = ctx.attention.filter((item) => !item.muted);
  const muted = ctx.attention.filter((item) => item.muted);
  const restore = muted.length > 0 && (
    <details className="attention-muted">
      <summary>{t('attention.acknowledged', { count: ctx.attention.length - issues })}</summary>
      <ul className="attention">
        {muted.map((item) => (
          <AttentionRow key={item.key} item={item} ctx={ctx} />
        ))}
      </ul>
    </details>
  );
  if (!active.length)
    return (
      <section className="attention-quiet" id="attention" tabIndex={-1}>
        <p>{t('overview.attention.none')}</p>
        {restore}
      </section>
    );
  return (
    <Panel title={t('overview.attention')} id="attention" tabIndex={-1}>
      <ul className="attention">
        {active.map((item, i) => (
          <AttentionRow key={item.key} item={item} ctx={ctx} jobs={i === 0 ? jobs : undefined} />
        ))}
      </ul>
      {restore}
    </Panel>
  );
}

/** The GPUs free on all clusters, and which clusters have most of them. */
function FreeGpus({ ctx }: { ctx: Ctx }) {
  const places = ctx.groups
    // A cluster that is switched off is not missing from the count.
    .filter((group) => group.kind === 'cluster' && group.sources.some((source) => source.enabled))
    .map(({ key, label }) => {
      const { nodes, unmeasured } = ctx.data.summary.groups[key];
      return { label, unmeasured, free: nodes.nodes ? nodes.unallocated : null };
    });
  const known = places.filter((place) => place.free != null);
  const total = known.reduce((sum, { free }) => sum + free!, 0);
  return (
    <Stat
      label={t('clusters.freeUnit')}
      href="#/resources"
      value={
        <UnmeasuredLinks
          value={
            known.length === places.length ? total : partialCount(null, known.length ? total : null)
          }
          items={places.flatMap(({ free, unmeasured }) => (free == null ? unmeasured : []))}
          ctx={ctx}
        />
      }
      hint={known
        .filter(({ free }) => free! > 0)
        .sort((a, b) => b.free! - a.free!)
        .slice(0, 2)
        .map(({ label, free }) => `${label} ${free}`)
        .join(' · ')}
    />
  );
}

/** Failed jobs of the last day, one row a job name or array, the latest three. */
function FailedJobs({ ctx }: { ctx: Ctx }) {
  const groups = failuresByName(ctx.data.recent_failures ?? []);
  if (!groups.length) return null;
  const driver = (job: Job) =>
    ctx.data.sources.find((source) => source.id === job.source_id)?.driver ?? '';
  return (
    <Panel
      title={t('overview.failures')}
      actions={
        <a className="link" href="#/jobs?state=failed">
          {t('overview.allFailures')}
        </a>
      }
    >
      <ul className="attention" data-detail-list>
        {groups.slice(0, 3).map((jobs) => {
          const [latest] = jobs;
          // The row names the commonest cause, so that is what it opens.
          const cause = commonCause(jobs, driver);
          return (
            <li className="failed-jobs" key={latest.id}>
              <button
                className="attention-open"
                data-detail-members={JSON.stringify(jobs.map((job) => job.id))}
                onClick={() => ctx.openJob(cause.job)}
              >
                <span className="dot red" />
                <span className="attention-title">
                  <strong>
                    {latest.name}
                    {jobs.length > 1 && ` ×${jobs.length}`}
                  </strong>
                  <span className="impact">
                    {groupLabel(ctx.groups, latest.cluster_id)} · {cause.text}
                  </span>
                </span>
                <span className="attention-age">
                  <ClockText>{() => failureEnd(latest)}</ClockText>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function AttentionRow({ item, ctx, jobs }: { item: Attention; ctx: Ctx; jobs?: Job[] }) {
  const affected =
    jobs &&
    item.action === 'diagnose' &&
    ctx.data.summary.jobs.missing_source_ids.includes(item.subject.id)
      ? jobs.filter((job) => job.source_id === item.subject.id)
      : null;
  const labelId = useId();
  const title = attentionText(item, ctx.tools);
  const cause = attentionCause(item, ctx.data);
  const [busy, setBusy] = useState(false);
  async function update(action: 'acknowledge' | 'clear', from: HTMLElement) {
    // Focus moves to the next item (or the previous one, or the section) once this one leaves.
    const row = from.closest('li');
    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('button');
    setBusy(true);
    try {
      await ctx.muteAttention(item, action);
      if (action === 'acknowledge')
        ctx.notify(t('attention.acknowledgedToast'), 'ok', {
          label: t('layer.undo'),
          undo: true,
          run: () =>
            void ctx
              .muteAttention(item, 'clear')
              .catch((error) => ctx.notify(errorText(error, 'error.save'), 'error')),
        });
      else ctx.notify(t('attention.unmutedToast'));
      (next?.isConnected ? next : document.getElementById('attention'))?.focus();
    } catch (error) {
      ctx.notify(errorText(error, 'error.save'), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <li>
      {/* Keep the original cause in the diagnosis. A stale job is not a failed job. */}
      <button className="attention-open" onClick={() => ctx.openAttention(item)}>
        <span className={`dot ${item.severity === 'error' ? 'red' : 'amber'}`} />
        <span className="attention-title">
          <strong id={labelId}>{title}</strong>
          <span className="impact">
            {[
              cause,
              affected &&
                (affected.length
                  ? t(affected.length === 1 ? 'triage.lastJob' : 'triage.lastJobs', {
                      name: affected[0].name,
                      count: affected.length - 1,
                    })
                  : t('triage.noSnapshot')),
            ]
              .filter(Boolean)
              .join(' · ')}
            {item.action === 'diagnose' && (
              <>
                {(cause || affected) && '\u00a0· '}
                <span className="accent-action">{t('triage.check')} →</span>
              </>
            )}
          </span>
        </span>
        <span className="attention-age">
          <ClockText>
            {() =>
              item.muted
                ? item.muted.state === 'snoozed'
                  ? t('attention.snoozedUntil', { time: dateTime(item.muted.until) })
                  : t('attention.untilChanges')
                : relativeTime(item.since ?? item.observed_at)
            }
          </ClockText>
        </span>
      </button>
      {/* A service fault cannot be dismissed; everything else has one control. */}
      {!ctx.readOnly &&
        item.mutable !== false &&
        (item.muted ? (
          <button
            className="button small quiet"
            disabled={busy}
            aria-describedby={labelId}
            onClick={(event) => void update('clear', event.currentTarget)}
          >
            {t('attention.unmute')}
          </button>
        ) : (
          <button
            className="icon-button attention-dismiss"
            disabled={busy}
            aria-label={t('attention.dismiss', { title })}
            title={t('attention.dismiss', { title })}
            onClick={(event) => void update('acknowledge', event.currentTarget)}
          >
            <X size={14} />
          </button>
        ))}
    </li>
  );
}

/** Each cluster or platform: how it is, and the GPUs free there, or in use where none are ours. */
function Places({ ctx }: { ctx: Ctx }) {
  const { data, groups } = ctx;
  if (!groups.length)
    return (
      <Empty
        title={t('overview.sources.empty')}
        action={
          ctx.demo || ctx.readOnly ? undefined : (
            <button className="button" onClick={() => ctx.configure()}>
              {t('source.add')}
            </button>
          )
        }
      />
    );
  return (
    <ul className="rows places">
      {groups.map((group) => {
        const row = groupSummary(data, group);
        const { nodes } = row;
        const cluster = group.kind === 'cluster';
        // A cluster whose GPUs all come on demand has none that wait to be used.
        const measured = cluster && nodes.nodes > 0 && !(nodes.on_demand && !nodes.usable);
        return (
          <li key={group.key}>
            <span className="place-name">
              <a href={routeHash(cluster ? 'resources' : 'cloud', group.key)}>{group.label}</a>
              <Status state={row.state} label={row.stateLabel} />
            </span>
            {measured && nodes.usable === 0 ? (
              <span className="muted">{t('clusters.noUsable')}</span>
            ) : measured ? (
              <>
                <Meter value={nodes.ratio} text={allocationText(nodes)} />
                <span className="place-figure">
                  {nodes.unallocated ?? '—'} <small>{t('overview.free')}</small>
                </span>
              </>
            ) : (
              <span className="place-figure">
                <UnmeasuredLinks
                  value={partialCount(row.scoped.allocated, row.scoped.known_allocated)}
                  items={row.scoped.unmeasured}
                  ctx={ctx}
                />{' '}
                <small>{t('overview.inUse')}</small>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
