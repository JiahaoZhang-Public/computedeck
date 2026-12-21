import { ClockText } from '../data/ClockText';
import { useId, useState } from 'react';
import { ChevronRight, Cloud, Server, Terminal, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Attention, Job } from '../types';
import { UnmeasuredLinks } from './UnmeasuredLinks';
import { attentionText } from '../health';
import { errorText, localized, t } from '../i18n';
import { sortDrivers } from '../drivers';
import {
  groupArrays,
  jobCount,
  jobsMissing,
  listedJobs,
  partialCount,
  relativeTime,
  dateTime,
} from '../domain';
import { summarizeView, useJobViews, viewLink } from '../jobViews';
import { routeHash } from '../routes';
import { Empty, Meter, Panel, Stat, Status } from '../ui';
import { ActivityTeaser } from './Activity';
import type { Ctx } from './shared';
import { JobsMissingNote, JobsNotCollected, JobsTable } from './shared';
import { allocationText, groupSummary } from './summary';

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
  const asides =
    demo && !__TEST_PLUGIN_SLOTS__ ? [] : ctx.webPlugins.filter((plugin) => plugin.overview);
  // Before anything is connected the dashboard has nothing to say; show how to start.
  if (setupNeeded) return <SetupGuide ctx={ctx} />;
  const waiting =
    !demo &&
    data.sources.length > 0 &&
    data.sources.every((source) => !source.last_success && source.status !== 'error');
  return (
    <>
      {waiting && (
        <div className="callout amber first-collection">
          <strong>{t('overview.waiting')}</strong>
          <span>{t('overview.waitingHint')}</span>
        </div>
      )}
      <div className="stats">
        <Stat
          label={t('overview.allocated')}
          href="#/resources"
          value={
            <UnmeasuredLinks
              value={partialCount(summary.allocated, summary.known_allocated)}
              items={summary.unmeasured}
              ctx={ctx}
              label={t('unmeasured.count', {
                count: summary.unmeasured.length + summary.unmonitored,
              })}
              note={
                summary.unmonitored > 0 && t('summary.unmonitored', { count: summary.unmonitored })
              }
            />
          }
        />
        <Stat
          label={t('overview.queued')}
          href="#/jobs?state=pending"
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
      </div>
      {/* What needs you and what is running lead; capacity and history sit beside them. */}
      <div className="overview-grid">
        <div className="overview-main">
          <AttentionSection ctx={ctx} issues={issues} jobs={allJobs} />
          <PinnedViews ctx={ctx} listing={listing} />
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
            <GroupsTable ctx={ctx} />
          </Panel>
          <ActivityTeaser key={String(demo)} ctx={ctx} />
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

function PinnedViews({ ctx, listing }: { ctx: Ctx; listing: ReturnType<typeof listedJobs> }) {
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

function AttentionRow({ item, ctx, jobs }: { item: Attention; ctx: Ctx; jobs?: Job[] }) {
  const affected =
    jobs &&
    item.action === 'diagnose' &&
    ctx.data.summary.jobs.missing_source_ids.includes(item.subject.id)
      ? jobs.filter((job) => job.source_id === item.subject.id)
      : null;
  const labelId = useId();
  const title = attentionText(item, ctx.tools);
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
          {affected && (
            <span className="impact">
              {affected.length
                ? t(affected.length === 1 ? 'triage.lastJob' : 'triage.lastJobs', {
                    name: affected[0].name,
                    count: affected.length - 1,
                  })
                : t('triage.noSnapshot')}{' '}
              <span className="accent-action">{t('triage.check')} →</span>
            </span>
          )}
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

function SetupGuide({ ctx }: { ctx: Ctx }) {
  const names = (kind: 'cluster' | 'cloud') =>
    sortDrivers(ctx.drivers)
      .filter((driver) => driver.kind === kind && driver.name !== 'ssh')
      .map((driver) => localized(driver.label))
      .join(' · ');
  const ssh = ctx.drivers.some((driver) => driver.name === 'ssh');
  const choices: {
    key: string;
    icon: LucideIcon;
    title: string;
    text: string;
    open: () => void;
  }[] = [
    {
      key: 'cluster',
      icon: Server,
      title: t('setup.cluster'),
      text: names('cluster'),
      open: () => ctx.configure(undefined, { kind: 'cluster' }),
    },
    {
      key: 'cloud',
      icon: Cloud,
      title: t('setup.cloud'),
      text: names('cloud'),
      open: () => ctx.configure(undefined, { kind: 'cloud' }),
    },
    {
      key: 'machine',
      icon: Terminal,
      title: t('setup.machine'),
      text: t('setup.machineHint'),
      // Without the SSH driver a machine can still be entered by hand.
      open: () => (ssh ? ctx.configure(undefined, { driver: 'ssh' }) : ctx.addInstance()),
    },
  ];
  return (
    <section className="panel setup hero">
      <h2>{t('setup.title')}</h2>
      <p className="setup-lead">{t('setup.lead')}</p>
      <div className="type-cards setup-cards">
        {choices.map((choice) => (
          <button key={choice.key} className="type-card" onClick={choice.open}>
            <choice.icon size={20} strokeWidth={1.75} aria-hidden="true" />
            <strong>{choice.title}</strong>
            <span>{choice.text}</span>
            <ChevronRight className="go" size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
      <button className="button" onClick={ctx.toggleDemo}>
        {t('setup.demo')}
      </button>
    </section>
  );
}

/** GPUs in use for one row: "≥ n" when part of the use is unknown, never a false 0. */
function GroupsTable({ ctx }: { ctx: Ctx }) {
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
    <div className="table-wrap">
      <table className="table stack-on-phone meta-on-phone">
        <thead>
          <tr>
            <th>{t('overview.col.source')}</th>
            <th className="num">{t('overview.col.allocated')}</th>
            <th>{t('overview.col.capacity')}</th>
            <th>{t('overview.col.state')}</th>
            <th className="num col-mid">{t('overview.col.updated')}</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => {
            const row = groupSummary(data, group);
            const { nodes } = row;
            const cluster = group.kind === 'cluster';
            const open = () => ctx.navigate(cluster ? 'resources' : 'cloud', group.key);
            return (
              <tr
                key={group.key}
                className="clickable"
                tabIndex={0}
                onClick={open}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && event.target === event.currentTarget) open();
                }}
              >
                <td>
                  <strong>{group.label}</strong>
                </td>
                <td className="num key" data-label={t('overview.col.allocated')}>
                  <UnmeasuredLinks
                    value={partialCount(row.scoped.allocated, row.scoped.known_allocated)}
                    items={row.scoped.unmeasured}
                    ctx={ctx}
                  />
                </td>
                <td
                  data-label={t('overview.col.capacity')}
                  className={cluster && nodes.nodes > 0 ? undefined : 'no-value'}
                >
                  {cluster && nodes.nodes > 0 ? (
                    <Meter value={nodes.ratio} text={allocationText(nodes)} />
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td data-label={t('overview.col.state')}>
                  <Status state={row.state} />
                </td>
                <td className="num muted col-mid" data-label={t('overview.col.updated')}>
                  <ClockText>{() => (row.updated ? relativeTime(row.updated) : '—')}</ClockText>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
