import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Bookmark, Pencil, SlidersHorizontal } from 'lucide-react';
import {
  hasMissingLogin,
  jobScope,
  matchesJobQuery,
  useJobViews,
  viewLink,
  type JobView,
} from '../jobViews';
import { JobViewEditor } from './JobViewEditor';
import { useRouteParam } from '../useRouteParam';
import { groupLabel, sourceLabel } from '../groups';
import { t } from '../i18n';
import { groupArrays, jobCount, jobsMissing, listedJobs, partialCount } from '../domain';
import { jobSortValues } from '../jobFacts';
import { routeHash } from '../routes';
import { Chips, Empty, Panel } from '../ui';
import { useSort } from '../ui/SortHeader';
import type { Ctx } from './shared';
import { FailuresTable, JobsMissingNote, JobsNotCollected, JobsTable, SearchBox } from './shared';

export function JobsPage({ ctx }: { ctx: Ctx }) {
  const { data, group, query, groups } = ctx;
  const [viewName] = useRouteParam('view');
  const { views, save } = useJobViews(ctx);
  const view = views.find((item) => item.name === viewName);
  const scope = view && jobScope(view.scope, groups);
  const [editing, setEditing] = useState(false);
  const [requestedTab, setTab] = useRouteParam('state', 'all');
  const tab = ['all', 'running', 'pending', 'failed'].includes(requestedTab) ? requestedTab : 'all';
  const sort = useSort('sort', jobSortValues(groups));
  // On a phone search and cluster wait behind one button, which says how many are set.
  const [filtering, setFiltering] = useState(false);
  const filters = Number(!!query.trim()) + Number(group !== 'all');
  // The chips scroll sideways on a phone; a linked tab must still be in sight.
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' });
  }, [tab]);
  const clusters = groups.filter(
    (item) => item.kind === 'cluster' && (!scope || item.sources.some(scope.source)),
  );
  const inView = (clusterId: string) => group === 'all' || clusterId === group;
  const viewLogins = data.sources.filter(
    (source) => source.enabled && source.kind === 'cluster' && (!scope || scope.source(source)),
  );
  const logins = viewLogins.filter((source) => inView(source.cluster_id));
  const missing = jobsMissing(data).filter((source) => logins.includes(source));
  const missingLogin = !!view && hasMissingLogin(view.scope, viewLogins);
  const collected = logins.some((source) => !missing.includes(source));
  const { jobs: listed, stale } = listedJobs(data);
  const inScope = (job: (typeof listed)[number]) =>
    inView(job.cluster_id) && (!scope || scope.job(job)) && matchesJobQuery(job, query, groups);
  const scoped = listed.filter(inScope);
  const runningIds = new Set(data.summary.jobs.running_ids);
  const pendingIds = new Set(data.summary.jobs.pending_ids);
  const running = scoped.filter((job) => runningIds.has(job.id));
  const pending = scoped.filter((job) => pendingIds.has(job.id));
  const covered = (data.failure_history_sources ?? []).filter((id) =>
    logins.some((source) => source.id === id),
  );
  const failures = (data.recent_failures ?? []).filter(inScope);
  const shown = tab === 'running' ? running : tab === 'pending' ? pending : scoped;
  const summary = group === 'all' ? data.summary : data.summary.groups[group];
  const count = (jobs: typeof scoped, state: 'all' | 'running' | 'pending') => {
    if (!query && !scope && summary) {
      const known =
        state === 'all'
          ? summary.jobs.known
          : state === 'running'
            ? summary.known_running
            : summary.known_pending;
      return jobCount(known, summary.jobs.missing_source_ids.length);
    }
    return jobCount(
      jobs.filter((job) => !stale.has(job.source_id)).length,
      missing.length || Number(missingLogin),
    );
  };
  // The Overview's figure for queued GPUs leads here, so it is here too.
  const queuedGpus =
    tab === 'pending' && !query && !scope && summary?.known_requested
      ? t('plan.request.noModel', {
          count: partialCount(summary.requested, summary.known_requested),
        })
      : undefined;
  const hasClusters = data.sources.some((source) => source.kind === 'cluster' && source.enabled);
  // Failure records are an exception worth a line only when some logins do not provide them.
  const partialCoverage =
    covered.length > 0 && logins.some((source) => !covered.includes(source.id));
  const coverage = covered
    .map((id) => {
      const source = data.sources.find((item) => item.id === id);
      return source ? `${source.name} (${source.username})` : id;
    })
    .join(', ');
  // A locally saved link must never silently broaden to all jobs on a different device.
  if (viewName && !view)
    return (
      <Empty
        title={t('views.unavailable')}
        action={
          <a className="button" href="#/jobs">
            {t('views.all')}
          </a>
        }
      />
    );
  const source = view?.scope.kind === 'prefix' ? logins[0] : undefined;
  const failureCount = covered.length
    ? jobCount(failures.length, partialCoverage || (view && missingLogin) ? 1 : 0)
    : '—';
  return (
    <>
      {editing && (
        <JobViewEditor
          ctx={ctx}
          state={tab}
          view={view}
          views={views}
          close={() => setEditing(false)}
          save={(next: JobView[], selected?: JobView) => {
            if (!save(next)) return false;
            setEditing(false);
            window.location.hash = selected ? viewLink(selected) : '#/jobs';
            return true;
          }}
        />
      )}
      {views.length > 0 && (
        <div className="toolbar bare">
          <select
            className="chip"
            aria-label={t('views.list')}
            value={viewName}
            onChange={(e) => {
              const choice = views.find((item) => item.name === e.target.value);
              window.location.hash = choice ? viewLink(choice) : '#/jobs';
            }}
          >
            <option value="">{t('views.all')}</option>
            {views.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
          {view && (
            <>
              <span className="muted">
                {view.scope.kind === 'prefix'
                  ? [
                      source ? sourceLabel(groups, source) : view.scope.source,
                      view.scope.prefix + '…',
                    ].join(' · ')
                  : view.scope.kind === 'selection'
                    ? t('views.selectedCount', { count: view.scope.members.length })
                    : [
                        view.scope.group === 'all'
                          ? t('jobs.allClusters')
                          : groupLabel(groups, view.scope.group),
                        view.scope.query,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
              </span>
              <a className="link toolbar-end" href="#/jobs">
                {t('views.all')}
              </a>
            </>
          )}
        </div>
      )}
      {missingLogin && (
        <p className="panel-note" role="status">
          {t('views.missingLogin')}
        </p>
      )}
      {/* Views of the list are page tabs under the title; filters sit in the toolbar. */}
      <div className="page-tabs" ref={tabs}>
        <Chips
          label={t('jobs.tabs')}
          value={tab}
          onChange={setTab}
          options={[
            // "All" needs no count: the result count below the tabs says it.
            { value: 'all', label: t('filter.all') },
            { value: 'running', label: t('status.RUNNING'), count: count(running, 'running') },
            { value: 'pending', label: t('status.PENDING'), count: count(pending, 'pending') },
            {
              value: 'failed',
              label: t('jobs.failed24h'),
              // Without a source of failure records, the number of failures is unknown.
              count: failureCount,
            },
          ]}
        />
      </div>
      <Panel>
        <div className="toolbar jobs-toolbar">
          <button
            type="button"
            className="button filter-toggle"
            aria-expanded={filtering}
            onClick={() => setFiltering(!filtering)}
          >
            <SlidersHorizontal size={14} />
            {filters ? t('jobs.filtersOn', { count: filters }) : t('jobs.filters')}
          </button>
          <div className={filtering ? 'job-filters open' : 'job-filters'}>
            <SearchBox ctx={ctx} placeholder={t('jobs.search')} />
            {(clusters.length > 1 || (view && group !== 'all')) && (
              <select
                className="chip"
                value={group}
                onChange={(event) => ctx.setGroup(event.target.value)}
                aria-label={t('jobs.byCluster')}
              >
                <option value="all">{t('jobs.allClusters')}</option>
                {clusters.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            )}
          </div>
          <span className="toolbar-end">
            <button className="button" onClick={() => setEditing(true)}>
              {view ? <Pencil size={14} /> : <Bookmark size={14} />}
              {t(view ? 'views.edit' : 'views.save')}
            </button>
            <ResultCount
              also={queuedGpus}
              value={
                tab === 'failed'
                  ? failureCount
                  : count(
                      shown,
                      tab === 'pending' ? 'pending' : tab === 'running' ? 'running' : 'all',
                    )
              }
              trigger={
                // Only a partial count opens whose jobs it leaves out; an exact one is plain text.
                tab !== 'failed' && missing.length > 0 && shown.length > 0
                  ? (value) => (
                      <JobsMissingNote
                        ctx={ctx}
                        missing={missing}
                        staleRows={shown.some((job) => stale.has(job.source_id))}
                        staleCount={shown.filter((job) => stale.has(job.source_id)).length}
                        value={value}
                      />
                    )
                  : undefined
              }
            />
          </span>
        </div>
        {tab === 'failed' ? (
          <>
            {failures.length ? (
              <FailuresTable jobs={failures} groups={groups} onOpen={ctx.openJob} />
            ) : (
              <Empty
                title={covered.length ? t('jobs.failures.none') : t('jobs.failures.unavailable')}
                text={covered.length ? undefined : t('jobs.failures.unavailableHint')}
              />
            )}
            {partialCoverage && (
              <p className="panel-note">{t('jobs.failures.coverage', { sources: coverage })}</p>
            )}
          </>
        ) : (
          <>
            <JobsTable
              jobs={groupArrays(shown)}
              groups={groups}
              onOpen={ctx.openJob}
              onOpenArray={ctx.openArray}
              stale={stale}
              sort={sort}
              empty={
                query ? (
                  <Empty
                    title={t('jobs.empty.query')}
                    action={
                      <button className="button" onClick={() => ctx.setQuery('')}>
                        {t('search.clear')}
                      </button>
                    }
                  />
                ) : missing.length ? (
                  <JobsNotCollected groups={groups} missing={missing} partial={collected} />
                ) : view ? (
                  <Empty title={t('views.noMatches')} />
                ) : (
                  <Empty
                    title={t('jobs.empty')}
                    text={
                      !hasClusters
                        ? t('jobs.empty.unconfigured')
                        : scoped.length || group !== 'all'
                          ? t('jobs.empty.filtered')
                          : undefined
                    }
                    action={
                      !hasClusters && !ctx.demo ? (
                        <button
                          className="button primary"
                          onClick={() => ctx.configure(undefined, { kind: 'cluster' })}
                        >
                          {t('clusters.add')}
                        </button>
                      ) : undefined
                    }
                  />
                )
              }
            />
          </>
        )}
      </Panel>
      {!view && (
        <p className="panel-note">
          <a className="link" href={routeHash('activity')}>
            {t('activity.all')}
          </a>
        </p>
      )}
    </>
  );
}

/** "≥ 36 jobs": the result count of the current view; a partial number is its own trigger. */
function ResultCount({
  value,
  also,
  trigger,
}: {
  value: number | string;
  also?: string;
  trigger?: (value: number | string) => ReactNode;
}) {
  // The number is its own element (it may be a button); the words around it stay translated.
  const marker = '\u0000';
  const [before, after] = t(value === 1 ? 'jobs.resultCount.one' : 'jobs.resultCount', {
    count: marker,
  }).split(marker);
  return (
    <span className="result-count">
      {before}
      {trigger ? trigger(value) : value}
      {after}
      {also && ` · ${also}`}
    </span>
  );
}
