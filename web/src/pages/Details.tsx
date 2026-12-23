import { phoneMedia } from '../breakpoints';
import { ClockText } from '../data/ClockText';
import { useMedia } from '../layers/stack';
import { useConfirm } from '../layers/useConfirm';
import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronLeft, Copy, Ellipsis, Loader2 } from 'lucide-react';
import { MenuButton } from '../layers/Popover';
import type { DeckEvent, GpuRow, Instance, Job, SSHConfig } from '../types';
import {
  exitCode,
  failedOnResources,
  failureEnd,
  failureExplanation,
  inspectionCommand,
} from '../failures';
import {
  arrayStates,
  jobElapsed,
  jobReason,
  jobSeconds,
  jobTime,
  jobWaiting,
  expectedStart,
  queueEstimate,
  relativeStart,
  startEstimateLabel,
  waitsOnItself,
} from '../jobFacts';
import { groupLabel } from '../groups';
import { errorText, formatMessage, t } from '../i18n';
import type { JobArray } from '../domain';
import {
  elapsedSeconds,
  dateTime,
  percentage,
  arrayField,
  arrayLabel,
  groupArrays,
  instanceAllocation,
  jobGpuResources,
  listedJobs,
  lowUseText,
  money,
  PENDING_STATES,
  relativeTime,
  runningPrice,
  runningSince,
} from '../domain';
import { directSSHCommand, routeJump } from '../connections';
import { jobPlanLink } from '../submit';
import { routeHash, useHash } from '../routes';
import { jobTerms } from '../labels';
import { api } from '../api';
import { Meter, Status } from '../ui';
import type { Ctx } from './shared';
import { InstanceRunCost, JobsTable, MachineNodeNote, MoreJobs } from './shared';
import { snoozeItems } from './snooze';
import { JobOutput } from './Evidence';
import { WatchButton } from './Watch';
import { memoryFigure, useEvidence } from '../evidence';
import { WaitHistory } from '../WaitHistory';
import { typicalWait, waitSamples } from '../waitRange';

export function SSHConfigView({
  config,
  remote,
  serverName,
  busy,
  onInstall,
}: {
  config: SSHConfig;
  remote: boolean;
  serverName: string;
  busy: boolean;
  onInstall: () => Promise<void>;
}) {
  return (
    <>
      <header className="modal-header">
        <h2 id="modal-title">{remote ? t('ssh.title.remote') : t('ssh.title')}</h2>
        <p>{remote ? t('ssh.intro.remote', { server: serverName }) : t('ssh.intro')}</p>
      </header>
      <div className="config-path">
        <code>{config.path}</code>
        {!remote && (
          <Status
            state={config.installed ? 'ready' : 'unconfigured'}
            label={config.installed ? t('common.installed') : t('common.notInstalled')}
          />
        )}
      </div>
      <pre className="config-preview">{config.config || t('ssh.empty')}</pre>
      <footer className="modal-footer">
        <button
          className="button"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([config.config], { type: 'text/plain' }));
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = 'computedeck.conf';
            anchor.click();
            URL.revokeObjectURL(url);
          }}
        >
          {t('common.download')}
        </button>
        {!remote && (
          <button
            className="button primary"
            disabled={busy || config.installed || !config.config.trim()}
            onClick={() => void onInstall()}
          >
            {busy && <Loader2 size={14} className="spin" />}
            {config.installed ? t('common.installed') : t('ssh.install')}
          </button>
        )}
      </footer>
    </>
  );
}

function Metrics({ values }: { values: { label: string; value: number | null | undefined }[] }) {
  if (values.every((item) => item.value == null)) return null;
  return (
    <div className="drawer-metrics">
      {values.map((item) => (
        <div key={item.label}>
          <span>{item.label}</span>
          <Meter value={item.value ?? null} />
        </div>
      ))}
    </div>
  );
}

/** The drawer follows the full listed array on each poll, independently of page filters. */
export function ArrayDetail({ jobs, ctx }: { jobs: Job[]; ctx: Ctx }) {
  const listRef = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(50);
  const terms = jobTerms(
    ctx.data.sources.find((source) => source.id === jobs[0].source_id)?.driver ?? '',
  );
  const user = arrayField(jobs, 'user');
  const qos = arrayField(jobs, 'qos');
  const partition = arrayField(jobs, 'partition');
  const fact = ({ value, mixed }: ReturnType<typeof arrayField>) =>
    mixed ? t('jobs.array.mixed') : value || '—';
  return (
    <div
      className="drawer-body array-detail"
      ref={listRef}
      tabIndex={-1}
      aria-label={t('jobs.array.elements', { count: jobs.length })}
    >
      {/* The counts lead, in the job list's own state words; the region's name says the rest. */}
      <Figures items={arrayStates(jobs)} />
      <div className="drawer-actions">
        <WatchButton
          sourceId={jobs[0].source_id}
          job={`${jobs[0].cluster_id}:${jobs[0].array_id}`}
          name={jobs[0].name}
          array
          ctx={ctx}
        />
      </div>
      <dl className="kv">
        <div>
          <dt>{t('job.cluster')}</dt>
          <dd>{groupLabel(ctx.groups, jobs[0].cluster_id)}</dd>
        </div>
        <div>
          <dt>{t('job.user')}</dt>
          <dd>{fact(user)}</dd>
        </div>
        {terms.qos && (
          <div>
            <dt>{t(terms.qos)}</dt>
            <dd>{fact(qos)}</dd>
          </div>
        )}
        <div>
          <dt>{t(terms.partition)}</dt>
          <dd>{fact(partition)}</dd>
        </div>
      </dl>
      <JobsTable
        compact
        jobs={jobs.slice(0, limit)}
        groups={ctx.groups}
        onOpen={ctx.openJob}
        stale={listedJobs(ctx.data).stale}
        empty={null}
      />
      {jobs.length > limit && (
        <div className="drawer-actions">
          <MoreJobs list={listRef} limit={limit} setLimit={setLimit} />
        </div>
      )}
    </div>
  );
}

/** Underline tabs inside a drawer. Hidden panels stay in the document for search and print. */
function DrawerTabs({
  tabs,
}: {
  tabs: { id: string; label: string; content: ReactNode | false | null | undefined }[];
}) {
  const shown = tabs.filter((tab) => tab.content);
  const [selected, setSelected] = useState(shown[0]?.id);
  const active = shown.some((tab) => tab.id === selected) ? selected : shown[0]?.id;
  const id = useId();
  return (
    <>
      <div className="chips drawer-tabs" role="tablist" aria-label={t('drawer.sections')}>
        {shown.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${id}-${tab.id}-tab`}
            aria-selected={tab.id === active}
            aria-controls={`${id}-${tab.id}`}
            className={tab.id === active ? 'active' : ''}
            onClick={() => setSelected(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {shown.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${id}-${tab.id}`}
          aria-labelledby={`${id}-${tab.id}-tab`}
          className="drawer-panel"
          hidden={tab.id !== active}
        >
          {tab.content}
        </div>
      ))}
    </>
  );
}

/** Two or three key figures, laid out like stat tiles; a tag is the short note on one. */
function Figures({
  items,
}: {
  items: { label: string; value: ReactNode; tag?: string | false; tone?: 'amber' }[];
}) {
  return (
    <dl className="figures">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>
            {item.value}
            {item.tag && <span className={item.tone ? `tag ${item.tone}` : 'tag'}>{item.tag}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A command shown as it will be copied, with the copy action at the row's end. */
function CommandRow({
  text,
  label,
  copy,
  disabled,
}: {
  text: string;
  label: string;
  copy: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="command-row">
      <code>{text}</code>
      <button
        type="button"
        className="icon-button"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={copy}
      >
        <Copy size={14} />
      </button>
    </div>
  );
}

export function JobDetail({ job, ctx, event }: { job: Job; ctx: Ctx; event?: DeckEvent }) {
  const origin = useHash();
  const gpu = jobGpuResources(job);
  const source = ctx.data.sources.find((source) => source.id === job.source_id);
  const driver = event?.data.driver ?? source?.driver ?? '';
  const terms = jobTerms(driver);
  const failure = failureExplanation(job, driver);
  const historical = !!event || !!job.end || !!failure;
  const pending = !historical && PENDING_STATES.includes(job.state.toUpperCase());
  const explanation = pending ? jobReason(job, driver) : null;
  const nextStep = failure ? jobReason(job, driver)?.next : null;
  const command =
    historical && event?.data.outcome_reason !== 'outcomes_unavailable'
      ? inspectionCommand(job, driver)
      : null;
  const unknownEnd =
    event?.type === 'job.ended' ||
    (event?.type === 'job.finished' && event.data.outcome === 'unknown');
  const observed = event
    ? (event.data.observed_at ?? event.at)
    : historical
      ? ctx.data.failure_history_observed_at
      : job.observed_at;
  const phone = useMedia(phoneMedia);
  // Another place helps a queued job, or one the scheduler ended; not a program's own exit.
  const elsewhere = pending || (!!failure && failedOnResources(job));
  // The array this element belongs to, while two or more of its elements are listed.
  const array = job.array_id
    ? groupArrays(
        listedJobs(ctx.data).jobs.filter(
          (item) => item.cluster_id === job.cluster_id && item.array_id === job.array_id,
        ),
      ).find((row): row is JobArray => 'jobs' in row)
    : undefined;
  const evidence = useEvidence(job, ctx.demo);
  const live = event
    ? ctx.data.jobs.find((item) => item.id === job.id && item.source_id === job.source_id)
    : undefined;
  // Output is read from Slurm, for a job that failed or one that still runs.
  const canRead =
    driver === 'slurm' &&
    (ctx.demo || !ctx.readOnly) &&
    (!!failure || (job.state.toUpperCase() === 'RUNNING' && (!historical || !!live)));
  const actions = [
    elsewhere && (
      // Reading the output is the one clear button, where it is offered.
      <a
        key="place"
        className={canRead ? 'button' : 'button primary'}
        href={jobPlanLink(job, ctx.data.nodes, origin)}
      >
        {t('plan.findAnother')}
      </a>
    ),
    !historical && (
      <WatchButton key="watch" sourceId={job.source_id} job={job.id} name={job.name} ctx={ctx} />
    ),
    array && (
      <button
        key="array"
        type="button"
        className="button"
        title={`${array.name} ${arrayLabel(array.array_id)}`}
        onClick={() => ctx.openArray(array)}
      >
        <ChevronLeft size={14} />
        {t('drawer.array')}
      </button>
    ),
  ].filter(Boolean);
  const actionRow = actions.length > 0 && <div className="drawer-actions">{actions}</div>;
  // A failed job leads with its cause, so what to do next comes after it.
  const actionsLast = phone || !!failure;
  const inspection = command && (
    <section className="drawer-section">
      <h3>{t('failure.inspection')}</h3>
      <CommandRow
        text={command}
        label={t('failure.copyInspection')}
        copy={() => void ctx.copy(command, { kind: 'command' })}
      />
    </section>
  );
  const history = ctx.data.wait_history?.[job.source_id];
  const ownHistory =
    history?.status === 'unsupported' ||
    (source?.username === job.user && source.cluster_id === job.cluster_id);
  const request = [history, job.qos, job.partition, job.gpu_count] as const;
  // The range of this login's similar finished jobs, or how few of them there are so far.
  const typical = ownHistory ? typicalWait(...request) : null;
  const samples = ownHistory && !typical ? waitSamples(...request) : null;
  const waited = jobSeconds(job);
  const exit = exitCode(job);
  const limit = pending ? 0 : elapsedSeconds(job.time_limit);
  const timeUsed = limit && waited != null ? Math.min(100, (waited / limit) * 100) : null;
  const utilization = [
    { label: 'GPU', value: job.gpu_utilization },
    { label: 'CPU', value: job.cpu_utilization },
    { label: t('common.memory'), value: job.memory_utilization },
  ];
  // An ended job holds nothing now; what it had is what the scheduler recorded.
  const held = pending ? gpu.requested : historical ? job.gpu_count : gpu.allocated;
  const gpus = `${held ?? '—'} × ${job.gpu_type || 'GPU'}`;
  const ranFor = {
    label: t(unknownEnd || event?.type === 'job.started' ? 'jobs.col.elapsed' : 'failure.ranFor'),
    value:
      job.elapsed && job.time_limit
        ? t('failure.ranLimit', {
            elapsed: jobElapsed(job.elapsed),
            limit: jobElapsed(job.time_limit),
          })
        : jobElapsed(job.elapsed),
  };
  // The scheduler's own estimate, while it is still ahead.
  const expected = waitsOnItself(job, driver) ? null : expectedStart(job);
  const overview = (
    <>
      {!historical && ctx.data.summary.jobs.missing_source_ids.includes(job.source_id) && (
        <div className="callout amber">
          <ClockText>
            {() =>
              t('triage.staleDetail', {
                time: relativeTime(job.observed_at ?? source?.last_success),
              })
            }
          </ClockText>
          {source && (
            <button className="link" onClick={() => ctx.diagnose(source)}>
              {t('triage.check')}
            </button>
          )}
        </div>
      )}
      {event && <p className="panel-note">{t('event.recordedJob')}</p>}
      {unknownEnd && (
        <p className="callout">
          <ClockText>
            {() => t('event.lastSeenEnded', { time: relativeTime(job.observed_at) })}
          </ClockText>
          {event?.type === 'job.finished' && (
            <>
              {' '}
              {t(
                event.data.outcome_reason === 'outcomes_unavailable'
                  ? 'event.unknownUnavailable'
                  : event.data.outcome_reason === 'outside_lookback'
                    ? 'event.outsideLookback'
                    : 'event.unknownNotReported',
              )}
            </>
          )}
        </p>
      )}
      {failure && (
        <div className="callout red failure-explanation">
          {/* The scheduler's code is the chip beside the state; the sentence leads here. */}
          {failure.summary && <p className="lead">{failure.summary}</p>}
          {failure.evidence && <p>{failure.evidence}</p>}
          {nextStep && <p>{nextStep}</p>}
        </div>
      )}
      {explanation && (
        <div className="callout">
          <p className="lead">
            {driver === 'slurm' && explanation.kind === 'priority' && job.queue?.length
              ? t('job.queue.priorityReported')
              : explanation.summary}
          </p>
          {driver === 'slurm' && ['priority', 'resources'].includes(explanation.kind) && (
            <>
              {job.queue?.length ? (
                job.queue.map((entry) => (
                  <p key={entry.partition}>{queueEstimate(entry, explanation.kind)}</p>
                ))
              ) : (
                <p>
                  {t(
                    job.queue_unknown === undefined
                      ? 'job.queue.notCollected'
                      : job.queue_unknown === 'private_data'
                        ? 'job.queue.private'
                        : 'job.queue.failed',
                  )}
                </p>
              )}
              <p>
                {job.fairshare != null
                  ? t('job.queue.fairshare', {
                      account: job.account,
                      factor: job.fairshare.toFixed(2),
                    })
                  : t(
                      job.fairshare === undefined
                        ? 'job.queue.fairshareNotCollected'
                        : job.queue_unknown === 'failed'
                          ? 'job.queue.fairshareFailed'
                          : 'job.queue.fairshareUnknown',
                    )}
              </p>
              <p>
                <ClockText>{() => startEstimateLabel(job)}</ClockText>
              </p>
            </>
          )}
          <p>{explanation.next}</p>
        </div>
      )}
      <Figures
        items={
          pending
            ? [
                // The wait so far beside the typical one, each with the note that relates them.
                {
                  label: t('job.waiting'),
                  value: jobWaiting(job),
                  tag: !!typical && waited != null && waited > typical.high && t('wait.late'),
                  tone: 'amber',
                },
                {
                  label: t('wait.label'),
                  value: typical?.range,
                  tag: typical
                    ? t('wait.from', { count: typical.samples })
                    : samples == null
                      ? t('wait.noHistory')
                      : t(samples ? 'wait.few' : 'wait.none', { count: samples }),
                },
                ...(expected
                  ? [
                      {
                        label: t('job.expectedStart'),
                        value: (
                          <span title={dateTime(expected)}>
                            <ClockText>{() => relativeStart(expected)}</ClockText>
                          </span>
                        ),
                        tag: t('job.expectedStart.by'),
                      },
                    ]
                  : []),
                { label: t('job.requestedGpus'), value: gpus },
              ]
            : failure
              ? [
                  ranFor,
                  ...(driver === 'slurm' ? [memoryFigure(evidence.data)] : []),
                  { label: t('job.allocatedGpus'), value: gpus },
                ]
              : historical
                ? [
                    ranFor,
                    ...(exit.text != null
                      ? [
                          {
                            label: t('jobs.col.exitCode'),
                            value: <span title={exit.title}>{exit.text}</span>,
                          },
                        ]
                      : []),
                    ...(job.ended_at || job.end
                      ? [
                          {
                            label: t('jobs.col.ended'),
                            value: <ClockText>{() => failureEnd(job)}</ClockText>,
                          },
                        ]
                      : []),
                  ]
                : [
                    { label: t('job.allocatedGpus'), value: gpus },
                    { label: t('jobs.col.elapsed'), value: ranFor.value },
                    { label: t('job.node'), value: job.node || '—' },
                  ]
        }
      />
      {!historical && (
        <Metrics
          values={[
            ...(timeUsed != null ? [{ label: t('job.timeUsed'), value: timeUsed }] : []),
            ...(utilization.some((item) => item.value != null) ? utilization : []),
          ]}
        />
      )}
      {canRead && <JobOutput evidence={evidence} withMemory={!!failure} />}
      {failure && command && (
        <details className="drawer-more">
          <summary>{t('failure.inspection')}</summary>
          <CommandRow
            text={command}
            label={t('failure.copyInspection')}
            copy={() => void ctx.copy(command, { kind: 'command' })}
          />
        </details>
      )}
      {pending && (
        <details className="drawer-more">
          <summary>{t('wait.how')}</summary>
          {ownHistory ? (
            <WaitHistory
              history={history}
              qos={job.qos}
              partition={job.partition}
              gpus={job.gpu_count}
            />
          ) : (
            <p className="wait-history">{t('wait.ownOnly')}</p>
          )}
        </details>
      )}
    </>
  );
  const copyValue = (value: string, label: string) => (
    <button
      type="button"
      className="link"
      aria-label={t('common.copyValue', { value: label })}
      onClick={() => void ctx.copy(value)}
    >
      {t('common.copy')}
    </button>
  );
  const details = (
    <>
      <dl className="kv">
        {(!historical || failure) && (job.ended_at || job.end) && (
          <div>
            <dt>{t('jobs.col.ended')}</dt>
            <dd title={jobTime(job.ended_at || job.end)}>
              <ClockText>{() => failureEnd(job)}</ClockText>
            </dd>
          </div>
        )}
        {(!historical || failure) && exit.text != null && (
          <div>
            <dt>{t('jobs.col.exitCode')}</dt>
            <dd title={exit.title}>{exit.text}</dd>
          </div>
        )}
        <div>
          <dt>{t('job.id')}</dt>
          <dd>
            <span className="mono">{job.id}</span> {copyValue(job.id, t('job.id'))}
          </dd>
        </div>
        {job.reason && !/^none$/i.test(job.reason) && (
          <div>
            <dt>{t('job.reasonCode')}</dt>
            <dd>
              <span className="mono">{job.reason}</span>{' '}
              {copyValue(job.reason, t('job.reasonCode'))}
            </dd>
          </div>
        )}
        {!!event?.delivery?.length && (
          <div>
            <dt>{t('activity.notified')}</dt>
            <dd>
              {event.delivery
                .map((status) => t(`notify.status.${status}`))
                .join(t('common.listSeparator'))}
            </dd>
          </div>
        )}
        <div>
          <dt>{t('job.cluster')}</dt>
          <dd>{groupLabel(ctx.groups, job.cluster_id)}</dd>
        </div>
        <div>
          <dt>{t('job.user')}</dt>
          <dd>{job.user || '—'}</dd>
        </div>
        <div>
          <dt>{t(terms.account)}</dt>
          <dd>{job.account || '—'}</dd>
        </div>
        <div>
          <dt>{t(terms.partition)}</dt>
          <dd>{job.partition || '—'}</dd>
        </div>
        {terms.qos && (
          <div>
            <dt>{t(terms.qos)}</dt>
            <dd>{job.qos || '—'}</dd>
          </div>
        )}
        <div>
          <dt>{pending ? t('job.requestedGpus') : t('job.allocatedGpus')}</dt>
          <dd>{gpus}</dd>
        </div>
        <div>
          <dt>{t('job.cpus')}</dt>
          <dd>{job.cpu_count ?? '—'}</dd>
        </div>
        <div>
          <dt>{t('job.node')}</dt>
          <dd className="mono">{job.node || '—'}</dd>
        </div>
        {(!historical || job.submitted_at) && (
          <div>
            <dt>{t('job.submitted')}</dt>
            <dd>{jobTime(job.submitted_at)}</dd>
          </div>
        )}
        {(!historical || job.started_at) && (
          <div>
            <dt>{t('job.started')}</dt>
            <dd>{jobTime(job.started_at)}</dd>
          </div>
        )}
        {(!historical || (job.submitted_at && job.started_at)) && (
          <div>
            <dt>{t(pending ? 'job.waiting' : 'job.waited')}</dt>
            <dd>{jobWaiting(job)}</dd>
          </div>
        )}
        {!historical && (
          <div>
            <dt>{t('jobs.col.elapsed')}</dt>
            <dd>
              {pending
                ? '—'
                : job.elapsed && job.time_limit
                  ? t('failure.ranLimit', {
                      elapsed: jobElapsed(job.elapsed),
                      limit: jobElapsed(job.time_limit),
                    })
                  : jobElapsed(job.elapsed)}
            </dd>
          </div>
        )}
        {job.time_limit && !job.elapsed && (
          <div>
            <dt>{t('failure.limit')}</dt>
            <dd>{job.time_limit}</dd>
          </div>
        )}
        {job.log_path && (
          <div>
            <dt>{t('failure.logPath')}</dt>
            <dd className="mono">{job.log_path}</dd>
          </div>
        )}
        <div>
          <dt>
            {t(
              event
                ? 'event.observedAt'
                : historical
                  ? 'failure.historyUpdated'
                  : 'common.sampledAt',
            )}
          </dt>
          <dd title={jobTime(observed)}>
            <ClockText>{() => relativeTime(observed)}</ClockText>
          </dd>
        </div>
      </dl>
      {!failure && inspection}
      {event && (
        <div className="activity-actions">
          {live && (
            <button className="link" onClick={() => ctx.openJob(live)}>
              {t('activity.openJob')}
            </button>
          )}
          <a
            className="link"
            href={`${routeHash('activity')}?job_filter=${encodeURIComponent(job.id)}&range=30d`}
          >
            {t('activity.jobHistory')}
          </a>
          {source && (
            <button className="link" onClick={() => ctx.diagnose(source)}>
              {t('activity.openSource')}
            </button>
          )}
        </div>
      )}
    </>
  );
  return (
    <div className="drawer-body">
      {!actionsLast && actionRow}
      <DrawerTabs
        tabs={[
          { id: 'overview', label: t('drawer.overview'), content: overview },
          { id: 'details', label: t('drawer.details'), content: details },
        ]}
      />
      {actionsLast && actionRow}
    </div>
  );
}

export function InstanceDetail({
  item,
  ctx,
  onProbe,
  onEdit,
  onDelete,
}: {
  item: Instance;
  ctx: Ctx;
  onProbe: () => Promise<void>;
  onEdit: () => void;
  onDelete: () => Promise<void>;
}) {
  const [confirm, confirmation] = useConfirm();
  const { demo, remote, busy } = ctx;
  const direct = remote || !!item.existing_alias;
  // Busy GPUs, as the last SSH check counted them.
  const inUse = instanceAllocation(item);
  const since = runningSince(item);
  const source = ctx.data.sources.find((entry) => entry.id === item.source_id);
  async function copyCommand() {
    if (direct) {
      const command = directSSHCommand(item, routeJump(source, ctx.nodes));
      if (command) await ctx.copy(command, { kind: 'command' });
      return;
    }
    try {
      const config = await api<SSHConfig>('/ssh/config');
      await ctx.copy(
        config.installed
          ? `ssh ${item.ssh_alias}`
          : `ssh -F '${config.path.replaceAll("'", "'\\''")}' ${item.ssh_alias}`,
        { kind: 'command' },
      );
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.sshConfig'), 'error');
    }
  }
  const phone = useMedia(phoneMedia);
  const jump = routeJump(source, ctx.nodes);
  const command = direct
    ? directSSHCommand(item, jump)
    : item.ssh_alias
      ? `ssh ${item.ssh_alias}`
      : null;
  const snooze = snoozeItems(ctx, item.id);
  const actions = (
    <div className="drawer-actions">
      <button
        className="button primary"
        disabled={busy || demo || ctx.readOnly || !item.host}
        onClick={() => void onProbe()}
      >
        {remote ? t('instance.probeRemote', { server: ctx.serverName }) : t('instance.probe')}
      </button>
      {/* One action row: the check, then everything else (edit, remove, snooze) in "⋯". */}
      {!ctx.readOnly && (item.manual || snooze.length > 0) && (
        <MenuButton
          className="icon-button"
          aria-label={t('drawer.more')}
          items={[
            ...(item.manual
              ? [
                  { id: 'edit', label: t('common.edit'), disabled: demo, action: onEdit },
                  {
                    id: 'remove',
                    label: t('common.remove'),
                    disabled: demo || busy,
                    action: async () => {
                      if (
                        await confirm(
                          t('instance.deleteConfirm', { name: item.name }),
                          t('layer.removeInstance'),
                        )
                      )
                        void onDelete();
                    },
                  },
                ]
              : []),
            ...snooze,
          ]}
        >
          <Ellipsis size={16} />
        </MenuButton>
      )}
    </div>
  );
  const overview = (
    <>
      {item.ssh_status === 'error' && item.ssh_error && (
        <div className="callout red">
          <strong>{t('instance.probeFailed')}</strong>
          <span className="mono">{formatMessage(item.ssh_error)}</span>
        </div>
      )}
      <MachineNodeNote item={item} />
      <Figures
        items={[
          { label: 'GPU', value: `${item.gpu_count ?? '?'} × ${item.gpu_type || 'GPU'}` },
          ...(item.manual || item.metrics_scope === 'host_visible'
            ? [{ label: t('instance.gpusBusy'), value: inUse ?? '—' }]
            : []),
          {
            label: t('cost.price'),
            value:
              runningPrice(item) == null
                ? '—'
                : t('usage.hourlyRate', { price: money(runningPrice(item)!, item.currency) }),
          },
        ]}
      />
      {(item.manual || item.metrics_scope === 'host_visible') &&
        inUse == null &&
        !!item.probe_warnings?.length && (
          <p className="panel-note">{formatMessage(item.probe_warnings[0])}</p>
        )}
      {item.gpu_count !== 0 && (
        <section className="drawer-section">
          <h3>{t('lowUse.title')}</h3>
          {item.low_use?.state === 'low' ? (
            <p>{lowUseText(item, ctx.data.low_use_settings)}</p>
          ) : item.low_use?.state === 'busy' ? (
            <p className="panel-note">
              {t('lowUse.busy', { threshold: ctx.data.low_use_settings?.threshold ?? 10 })}
            </p>
          ) : (
            <p className="panel-note">
              {t('lowUse.unknown')}
              {' · '}
              {t(`lowUse.${item.low_use?.reason ?? 'no_reading'}`, {
                minutes: ctx.data.low_use_settings?.window_minutes ?? 60,
              })}{' '}
              {item.manual
                ? !item.monitoring && t('lowUse.monitor')
                : ['runpod', 'lambda', 'aws-ec2', 'gpuhub'].includes(source?.driver ?? '') &&
                    ['no_reading', 'coverage', 'stale'].includes(
                      item.low_use?.reason ?? 'no_reading',
                    )
                  ? t('lowUse.providerMissing')
                  : ''}
            </p>
          )}
          {item.low_use?.origin === 'provider' && item.low_use.state !== 'low' && (
            <p className="panel-note">{t('lowUse.provider')}</p>
          )}
        </section>
      )}
      <Metrics
        values={[
          { label: 'GPU', value: item.gpu_utilization },
          { label: 'CPU', value: item.cpu_utilization },
          { label: t('common.memory'), value: item.memory_utilization },
        ]}
      />
      {item.console_url?.startsWith('https://') && (
        <a className="link" href={item.console_url} target="_blank" rel="noreferrer">
          {t('lowUse.console')}
        </a>
      )}
    </>
  );
  const connect = (
    <>
      {command && (
        <section className="drawer-section">
          <h3>{remote ? t('instance.copyDirect') : t('instance.copyCommand')}</h3>
          <CommandRow
            text={command}
            label={remote ? t('instance.copyDirect') : t('instance.copyCommand')}
            copy={() => void copyCommand()}
            disabled={demo}
          />
          <p className="panel-note">
            {remote
              ? t('instance.note.remote', { server: ctx.serverName })
              : t('instance.note.local')}
          </p>
        </section>
      )}
      <dl className="kv">
        <div>
          <dt>{t('instance.sshState')}</dt>
          <dd>
            <Status state={item.ssh_status} />
            {item.last_probe_attempt && (
              <span className="muted">
                {' · '}
                <ClockText>
                  {() => t('instance.checked', { time: relativeTime(item.last_probe_attempt) })}
                </ClockText>
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt>{item.existing_alias ? t('instance.existingAlias') : t('instance.hostPort')}</dt>
          <dd className="mono">
            {item.existing_alias ? item.host : `${item.host || '—'}:${item.port ?? '—'}`}
          </dd>
        </div>
        <div>
          <dt>{t('instance.username')}</dt>
          <dd className="mono">{item.username}</dd>
        </div>
        <div>
          <dt>{t('cloud.col.alias')}</dt>
          <dd className="mono">{item.ssh_alias || '—'}</dd>
        </div>
        <div>
          <dt>
            {remote ? t('instance.keyRemote', { server: ctx.serverName }) : t('instance.key')}
          </dt>
          <dd className="mono">{item.identity_file || t('instance.defaultKey')}</dd>
        </div>
      </dl>
    </>
  );
  const cost = (
    <dl className="kv">
      <div>
        <dt>{t('cost.price')}</dt>
        <dd>
          {item.hourly_cost == null
            ? '—'
            : runningPrice(item) == null
              ? t('cloud.priceWhenRunning', { price: money(item.hourly_cost, item.currency) })
              : t('cost.perInstance', { price: money(item.hourly_cost, item.currency) })}
          {item.hourly_cost != null && (item.gpu_count ?? 0) > 0 && (
            <span className="sub">
              {t('cost.perGpu', {
                price: money(item.hourly_cost / item.gpu_count!, item.currency),
              })}
            </span>
          )}
        </dd>
      </div>
      <div>
        <dt>{t('cost.since')}</dt>
        <dd>
          {since
            ? t(`cost.since.${since.origin}`, { time: dateTime(since.at) })
            : item.manual
              ? t('cost.manualStartUnknown')
              : '—'}
        </dd>
      </div>
      <div>
        <dt>{t('cost.thisRun')}</dt>
        <dd>
          <InstanceRunCost item={item} source={source} />
        </dd>
      </div>
    </dl>
  );
  const details = (
    <>
      <dl className="kv">
        <div>
          <dt>{t('usage.col.platform')}</dt>
          <dd>{item.platform}</dd>
        </div>
        <div>
          <dt>{t('instance.id')}</dt>
          <dd className="mono">{item.id}</dd>
        </div>
        <div>
          <dt>{t('common.sampledAt')}</dt>
          <dd>
            <ClockText>{() => relativeTime(item.observed_at)}</ClockText>
          </dd>
        </div>
      </dl>
      <p className="panel-note">{t('instance.note.scope')}</p>
    </>
  );
  return (
    <div className="drawer-body">
      {confirmation}
      {!phone && actions}
      <DrawerTabs
        tabs={[
          { id: 'overview', label: t('drawer.overview'), content: overview },
          { id: 'connect', label: t('drawer.connect'), content: connect },
          {
            id: 'hardware',
            label: t('gpu.title'),
            content: !!item.gpus?.length && <GpuDetails item={item} />,
          },
          { id: 'cost', label: t('drawer.cost'), content: cost },
          { id: 'details', label: t('drawer.details'), content: details },
        ]}
      />
      {phone && actions}
    </div>
  );
}

function gpuMemory(value: number | null) {
  return value == null ? '—' : `${Math.round((value / 1024) * 10) / 10} GiB`;
}

function gpuOwners(gpu: GpuRow) {
  const owners = new Map<string | null, { count: number; memory: number | null }>();
  for (const process of gpu.processes ?? []) {
    const owner = owners.get(process.user) ?? { count: 0, memory: 0 };
    owner.count += 1;
    owner.memory =
      owner.memory == null || process.memory_mb == null ? null : owner.memory + process.memory_mb;
    owners.set(process.user, owner);
  }
  const labels = [...owners]
    .sort(([, a], [, b]) => (b.memory ?? -1) - (a.memory ?? -1) || b.count - a.count)
    .slice(0, 2)
    .map(([user, owner]) =>
      t('gpu.owner', {
        user: user ?? t('gpu.unknownUser'),
        count: owner.count,
        memory: gpuMemory(owner.memory),
      }),
    );
  if (owners.size > 2) labels.push(t('gpu.moreOwners', { count: owners.size - 2 }));
  if (gpu.processes_omitted) labels.push(t('gpu.omitted', { count: gpu.processes_omitted }));
  return labels.join(' · ');
}

function GpuDetails({ item }: { item: Instance }) {
  if (!item.gpus?.length) return null;
  return (
    <section className="gpu-details">
      <h3>{t('gpu.title')}</h3>
      <p className="panel-note" title={dateTime(item.gpus_observed_at)}>
        <ClockText>
          {() =>
            item.gpus_observed_at
              ? t('gpu.sampled', { time: relativeTime(item.gpus_observed_at) })
              : t('gpu.sampleUnknown')
          }
        </ClockText>
      </p>
      <ul className="rows">
        {item.gpus.map((gpu, index) => {
          const owners = gpuOwners(gpu);
          return (
            <li key={index}>
              <div className="grow">
                <strong>
                  {gpu.index ?? '—'} · {gpu.name ?? t('status.unknown')}
                </strong>
                <span className="sub">
                  {t('gpu.memory', {
                    used: gpuMemory(gpu.memory_used_mb),
                    total: gpuMemory(gpu.memory_total_mb),
                  })}{' '}
                  · {t('gpu.utilization', { value: percentage(gpu.utilization) })}
                </span>
                {owners && <span className="sub">{owners}</span>}
                <span className="tag">
                  {t(
                    gpu.in_use == null
                      ? 'status.unknown'
                      : !gpu.in_use
                        ? 'gpu.free'
                        : gpu.processes?.length
                          ? 'gpu.busy'
                          : 'gpu.busyHidden',
                  )}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
