import { Fragment, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { ClockText } from '../data/ClockText';
import {
  arrayField,
  elapsedSeconds,
  groupArrays,
  holdsAllocation,
  listedJobs,
  PENDING_STATES,
  qosGpuLimit,
  qosGpuUsed,
  relativeTime,
  uniqueNodes,
} from '../domain';
import type { JobArray } from '../domain';
import { findError, lastCheckpoint, memoryUse, useEvidence, useReadOnOpen } from '../evidence';
import {
  causeCounts,
  causeKind,
  causeText,
  exitCode,
  failedOnResources,
  failureEnd,
  failureExplanation,
  inspectionCommand,
  schedulerId,
} from '../failures';
import { dateTime, duration } from '../format';
import { groupLabel, sourceLabel } from '../groups';
import { formatMessage, listText, locale, t } from '../i18n';
import type { MessageKey } from '../i18n';
import {
  excludeLost,
  jobCommands,
  limitCommand,
  onCluster,
  submitCommand,
  taskRanges,
} from '../jobCommands';
import type { JobCommand } from '../jobCommands';
import {
  elapsedNow,
  endBy,
  endsByText,
  expectedStart,
  freesAt,
  givesRoom,
  jobElapsed,
  jobLimit,
  jobReason,
  jobSeconds,
  momentOf,
  jobTime,
  jobWaiting,
  waitedNow,
  limitHolders,
  marksYou,
  ownership,
  paused,
  queueEstimate,
  relativeStart,
  startEstimateLabel,
  timeLeft,
  waitsOnItself,
} from '../jobFacts';
import { inTerms, jobTerms, statusLabel } from '../labels';
import { freeCores, freeGpus } from '../nodeFacts';
import { routeHash, useHash } from '../routes';
import { planOptions } from '../plan';
import {
  jobPlanLink,
  loginCommand,
  planMemory,
  roomierMemory,
  onOneNode,
  sameOptions,
  waitsForRoom,
} from '../submit';
import type { ComputeNode, DeckEvent, Job, JobEvidence } from '../types';
import { Meter } from '../ui';
import { List, Named } from '../ui/board';
import { Command } from '../ui/Command';
import { WaitHistory } from '../WaitHistory';
import { typicalWait } from '../waitRange';
import { JobOutput } from './Evidence';
import {
  driverOf,
  eachGpu,
  gpuText,
  joined,
  JobRow,
  Progress,
  RunRow,
  waitReason,
} from './JobRows';
import { NodeName } from './NodeName';
import { MoreJobs } from './shared';
import type { Ctx } from './shared';
import { WatchButton } from './Watch';
import './job-panel.css';

const dots = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');
/** Tasks shown at first: a run's are mostly alike. */
const TASKS = 8;
const queued = (job: Job) => PENDING_STATES.includes(job.state.toUpperCase());
/** The states whose name says more than the words for them. */
const SLURM_WORDS = ['OUT_OF_MEMORY', 'TIMEOUT', 'NODE_FAIL'];

/** The line the scheduler's verdict shows on, for the causes it decides. */
const SIGNS: Partial<Record<string, RegExp>> = {
  memory: /oom[-_ ]?kill|out of memory|MemoryError/i,
  timeout: /time limit/i,
  node: /node[_ ]?fail/i,
};

/** The next limits to try: twice the time, half as much memory again, in whole gigabytes. */
function roomierLimits(job: Job, data?: JobEvidence) {
  const seconds = elapsedSeconds(job.time_limit) * 2;
  const days = Math.floor(seconds / 86400);
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, 0]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
  const gigabytes = roomierMemory(data?.memory?.requested_mb ?? 0);
  return {
    time: duration(seconds),
    timeOption: days ? `${days}-${clock}` : clock,
    gigabytes,
    memory: `${gigabytes} GB`,
    memoryOption: `${gigabytes}G`,
  };
}

/** What a failed job's panel says first, and what to do about it. */
export function diagnosis(job: Job, driver: string, data?: JobEvidence) {
  const kind = causeKind(job, driver) ?? 'unknown';
  const log = data?.log?.text;
  const found = log ? findError(log) : null;
  // A time limit or a lost node is the scheduler's own verdict: a log's last error is not it.
  const own = ['error', 'killed', 'command', 'unknown'].includes(kind);
  const error = own ? found : null;
  const sign = SIGNS[kind];
  const lines = sign && log ? log.split('\n') : [];
  const signed = lines.reduce((last, line, index) => (sign!.test(line) ? index : last), -1);
  const mark = error?.at ?? (signed < 0 ? undefined : signed);
  const limit = jobLimit(job.time_limit);
  const saved = kind === 'timeout' && log ? lastCheckpoint(log) : null;
  // Slurm counts memory for each node: the figure of a job on several is none to ask for.
  const requested = onOneNode(job) ? memoryUse(data).requested : null;
  const larger = roomierLimits(job, data);
  // Slurm's own option for the advice, to copy; its name alone where no figure is known.
  const slurm = driver === 'slurm';
  const option = !slurm
    ? null
    : kind === 'node' && job.node
      ? excludeLost([job])
      : kind === 'timeout' && limit !== '—'
        ? `-t ${larger.timeOption}`
        : kind === 'memory' && requested
          ? `--mem=${larger.memoryOption}`
          : null;
  const flag = (name: string) => (slurm ? t('job.advice.flag', { flag: name }) : '');
  const advice = {
    error: t(error ? 'job.advice.error' : 'job.advice.errorUnread'),
    timeout: [
      limit === '—'
        ? t('job.advice.timeout', { flag: flag('-t') })
        : t('job.advice.timeoutLimit', { limit, more: larger.time }),
      saved && t('job.advice.checkpoint', { file: saved }),
    ]
      .filter(Boolean)
      .join(locale() === 'en' ? ' ' : ''),
    memory: requested
      ? t('job.advice.memoryOver', { requested, more: larger.memory })
      : t('job.advice.memory', { flag: flag('--mem') }),
    node: t(option ? 'job.advice.nodeExclude' : 'job.advice.node'),
    preempted: t('job.advice.preempted'),
    cancelled: t('job.advice.cancelled'),
    killed: t('job.advice.killed'),
    command: t('job.advice.command'),
    scheduler: t('job.advice.scheduler'),
    unknown: t('job.advice.unknown'),
  }[kind];
  return { kind, answer: error?.text ?? causeText(job, driver), error, mark, advice, option };
}

/**
 * What a reader who submits it to that queue now would meet, where a limit of theirs is full: the
 * planner's finding, in its words. Nothing where the limit has room or is not known.
 */
function fullLimit(job: Job, queue: string | null, ctx: Ctx) {
  const login = ctx.data.sources.find((item) => item.id === job.source_id)?.username;
  const model = job.gpu_type ?? '';
  const request = {
    gpus: job.gpu_count ?? 0,
    gpuType: model.includes(',') ? '' : model,
    hours: null,
  };
  const option = planOptions(ctx.data, request).find(
    ({ source, qos }) =>
      source.cluster_id === job.cluster_id && source.username === login && qos === queue,
  );
  if (!option) return null;
  const said = (text: string) => inTerms(text, option.source.driver);
  // Slurm refuses a job over this one: it does not wait.
  const full = option.rules.find((rule) => rule.kind === 'submit' && rule.effect === 'limit');
  if (full)
    return said(t('plan.why.submit', { count: full.limit, limit: full.limit, used: full.used }));
  if (option.jobLimit && option.verdict === 'busy')
    return said(t('plan.why.jobLimit', { job: option.jobLimit.name }));
  if (!waitsForRoom(option, request)) return null;
  const { rule, limit, used, headroom } = option;
  const why = rule
    ? t('plan.why.jobs', { count: rule.limit, limit: rule.limit, used: rule.used })
    : t('plan.stop.held', {
        place: groupLabel(ctx.groups, job.cluster_id),
        qos: queue ?? '',
        count: headroom,
        held: used,
        limit,
      });
  return said(t('job.again.waits', { why }));
}

/**
 * How to run a job once more with the option its failure calls for, if any: the line to paste,
 * what is left to fill in, the queue's name where the time asked for needs another one, and
 * whether it would wait. `tasks` is what of an array to run.
 */
function resubmission(
  job: Job,
  option: string | null,
  ctx: Ctx,
  tasks?: string,
  data?: JobEvidence,
) {
  const source = ctx.data.sources.find((item) => item.id === job.source_id);
  const longer = option?.startsWith('-t ') ? (elapsedSeconds(job.time_limit) * 2) / 3600 : 0;
  const same = sameOptions(job, source, longer, data?.cpus);
  const { folder, script } = data ?? {};
  if (!same || !(same.flags.length || option || tasks || script)) return null;
  const { flags, most, queue } = same;
  // Slurm reads memory per node, as it does the GPUs that stand beside it.
  const mb = data?.memory?.requested_mb;
  const memory =
    mb && !option?.startsWith('--mem') && flags.some((flag) => flag.startsWith('--gres'))
      ? `--mem=${mb % 1024 ? `${mb}M` : `${mb / 1024}G`}`
      : null;
  return {
    text: submitCommand([...flags, memory, tasks && `--array=${tasks}`, option], folder, script),
    login: loginOf(job, ctx),
    say: (!folder
      ? 'job.resubmit'
      : script
        ? 'job.resubmit.whole'
        : 'job.resubmit.folder') as MessageKey,
    note: queue
      ? t('job.advice.queue', { queue: job.qos!, most: duration(most! * 3600), other: queue })
      : null,
    wait: fullLimit(job, queue ?? job.qos ?? null, ctx),
  };
}

/** The part of a log to hand to someone else: the trace that ends at the error, else its line. */
function trace(log: string, at: number) {
  const lines = log.split('\n');
  let from = at;
  while (from > 0 && !lines[from].startsWith('Traceback')) from--;
  return lines.slice(lines[from].startsWith('Traceback') ? from : at, at + 1).join('\n');
}

/** The GPU limit of a queued job's queue, and what the reader's running jobs hold of it. */
function gpuQuota(job: Job, ctx: Ctx) {
  const source = ctx.data.sources.find((item) => item.id === job.source_id);
  const qos = source?.qos.find((item) => item.name === job.qos);
  const limit = qos ? qosGpuLimit(qos, job.gpu_type ?? '') : null;
  if (!qos || limit == null || !Number.isFinite(limit) || !job.gpu_count) return null;
  const running = ctx.data.jobs.filter(
    (item) => item.source_id === job.source_id && item.qos === job.qos && holdsAllocation(item),
  );
  const used =
    qosGpuUsed(qos) ??
    (running.some((item) => item.gpu_count == null)
      ? null
      : running.reduce((sum, item) => sum + item.gpu_count!, 0));
  return { limit, used, need: job.gpu_count, queue: qos.name };
}

/** "1 × A100 and 8 CPU cores, for up to 24 h": what a job asks the cluster for. */
function asked(job: Job) {
  const limit = jobLimit(job.time_limit);
  const parts = [
    gpuText(job),
    job.cpu_count ? t('job.asks.cores', { count: job.cpu_count }) : null,
  ].filter((part) => !!part) as string[];
  if (!parts.length) return null;
  const what = listText(parts);
  return limit === '—' ? what : t('job.asks.time', { what, limit });
}

/**
 * Why a queued job waits, in the words its row uses, with what bears it out, when it can start,
 * what to do, and the running jobs that hold it back where a limit of the reader's own does.
 * `task` speaks of each task of a run.
 */
function waiting(job: Job, driver: string, ctx: Ctx, task = false) {
  const reason = jobReason(job, driver);
  const kind = reason?.kind ?? 'unknown';
  const answer = reason?.label ?? t('job.short.waiting');
  const quota = driver === 'slurm' ? gpuQuota(job, ctx) : null;
  const notes: string[] = [];
  let advice: string | undefined = reason?.next;
  let holders: Job[] = [];
  /** The GPUs that must come free, where the limit counts them. */
  let missing: number | null = null;
  // Its start is the limit's to decide, so no wait of the past says when.
  const limited = !!quota && quota.need > quota.limit ? true : kind === 'personalLimit';
  const expected = waitsOnItself(job, driver) ? null : expectedStart(job);
  const expects =
    expected &&
    t('job.expects', {
      scheduler: driver === 'slurm' ? 'Slurm' : t('job.theScheduler'),
      relative: relativeStart(expected)!,
    });
  if (quota && quota.need > quota.limit) {
    notes.push(inTerms(t('job.quota.over', { ...quota }), driver));
    advice = t('job.next.requestLimit');
  } else if (kind === 'personalLimit') {
    const gpus = /GRES/.test(job.reason ?? '') && quota?.used != null ? quota : null;
    const free = gpus ? Math.max(0, gpus.limit - gpus.used!) : 0;
    // The scheduler and the limits ComputeDeck can read may not agree: with room in the queue,
    // ending the reader's own jobs is not known to start this one.
    const room = !!gpus && free >= gpus.need;
    if (gpus)
      notes.push(
        t(room ? 'job.quota.room' : 'job.quota.full', {
          used: gpus.used!,
          limit: gpus.limit,
          count: gpus.need,
          queue: gpus.queue,
          free,
        }),
      );
    if (room) advice = undefined;
    else {
      holders = limitHolders(job, ctx.data.jobs);
      missing = gpus && gpus.need - free;
      const at = freesAt(givesRoom(holders, ctx.data.jobs), missing);
      if (at == null) notes.push(t('job.start.unknown'));
      else {
        const { form, ...when } = momentOf(at);
        notes.push(t(`job.limit.frees${form}`, when));
      }
      if (holders.length) advice = free > 0 ? t('job.next.heldFewer', { count: free }) : undefined;
    }
  } else if (['priority', 'resources', 'groupLimit', 'unknown'].includes(kind)) {
    const what = asked(job);
    notes.push(expects || t('job.start.unknown'));
    if (driver === 'slurm' && ['priority', 'resources'].includes(kind))
      for (const entry of job.queue ?? []) notes.push(queueEstimate(entry, kind));
    if (what) {
      // "Waiting for free resources" beside free GPUs needs a word.
      const room =
        kind === 'resources' && driver === 'slurm' ? nodeRoom(job, ctx.data.nodes) : null;
      const cluster = groupLabel(ctx.groups, job.cluster_id);
      const more = room && t(`job.wait.${room.why}`, { ...room, cluster });
      if (room?.why === 'unseen') advice = t('job.next.ask');
      const asks = t(task ? 'job.asks.each' : 'job.asks', { what });
      notes.push([asks, more].filter(Boolean).join(locale() === 'en' ? ' ' : ''));
    }
  } else if (expects) notes.push(expects);
  return { answer, notes, advice, holders, missing, limited };
}

/**
 * What the node list says of a job that waits for resources: `few` GPUs are free, or they are
 * `spread` over nodes with too few each; `cores`, where the nodes with enough free GPUs lack CPU
 * cores, and `unseen`, where some have both. Null where the nodes do not say.
 */
export function nodeRoom(job: Job, nodes: ComputeNode[]) {
  const gpus = job.gpu_count;
  if (!gpus) return null;
  const room = uniqueNodes(nodes).flatMap((node) => {
    const free = freeGpus(node);
    if (
      free == null ||
      node.cluster_id !== job.cluster_id ||
      (job.partition && !node.partitions.includes(job.partition)) ||
      (job.gpu_type && node.gpu_type && job.gpu_type !== node.gpu_type)
    )
      return [];
    // A job for more GPUs than one node has takes whole ones.
    const share = Math.min(gpus, node.gpu_count!);
    const cores = freeCores(node);
    const enough = cores == null || cores >= ((job.cpu_count ?? 0) * share) / gpus;
    return [{ free, share, enough }];
  });
  if (!room.length) return null;
  const whole = room.filter((node) => node.free >= node.share);
  const sum = (list: typeof room, of: 'free' | 'share') =>
    list.reduce((total, node) => total + node[of], 0);
  const count = sum(room, 'free');
  const together = sum(whole, 'share');
  const why =
    count < gpus
      ? 'few'
      : together < gpus
        ? 'spread'
        : sum(
              whole.filter((node) => node.enough),
              'share',
            ) < gpus
          ? 'cores'
          : 'unseen';
  return { why, count, together, share: Math.max(...room.map((node) => node.share)) } as const;
}

/** The login a job's cluster is read through, as typed on the reader's computer. */
function loginOf(job: Job, ctx: Ctx) {
  const source = ctx.data.sources.find((item) => item.id === job.source_id);
  return source ? loginCommand(source, ctx.nodes) : null;
}

/** Where the login is not known, the commands are bare: this says on which cluster they run. */
function Elsewhere({ job, ctx }: { job: Job; ctx: Ctx }) {
  if (loginOf(job, ctx)) return null;
  const cluster = groupLabel(ctx.groups, job.cluster_id);
  return <p className="meta">{t('job.commands.where', { cluster })}</p>;
}

/** Commands for a terminal, folded, each under what it does. */
function Commands({
  commands,
  job,
  ctx,
  tasks = 0,
  running = 0,
}: {
  commands: JobCommand[];
  job: Job;
  ctx: Ctx;
  /** Of a whole array: its tasks that have not ended, and how many of them run. */
  tasks?: number;
  running?: number;
}) {
  if (!commands.length) return null;
  return (
    <details className="job-commands">
      <summary>{t('job.commands')}</summary>
      <Elsewhere job={job} ctx={ctx} />
      {commands.map(({ kind, text }) => {
        const what = t(`job.command.${kind}`, { count: tasks, running });
        return (
          <div key={kind}>
            <p className="meta">{what}</p>
            <Command
              text={text}
              label={t('job.command.copy', { what })}
              copy={() => void ctx.copy(text, { kind: 'command' })}
            />
          </div>
        );
      })}
    </details>
  );
}

/**
 * How to make room, for the reader to run: a command for each job that holds the limit. A run
 * gives up only the tasks that are needed, one for a job limit and as many as hold the
 * `missing` GPUs for the other, and starts no more of its own in their place. The run that
 * waits is none of them: one of its tasks lost for another gains nothing.
 */
function EndCommands({
  waiting,
  jobs: holders,
  missing,
  ctx,
}: {
  waiting: Job;
  jobs: Job[];
  missing: number | null;
  ctx: Ctx;
}) {
  const jobs = holders.filter((job) => !job.array_id || job.array_id !== waiting.array_id);
  if (!jobs.length) return null;
  const login = loginOf(jobs[0], ctx);
  const commands = groupArrays(jobs).map((row) => {
    const tasks = 'jobs' in row ? row.jobs : [row];
    const each = tasks[0].gpu_count || 1;
    const count = Math.min(tasks.length, missing == null ? 1 : Math.ceil(missing / each));
    const ids = tasks.slice(-count).flatMap((task) => schedulerId(task) ?? []);
    const left = tasks.length - count;
    const run = tasks[0].array_id;
    const waits =
      !!run &&
      ctx.data.jobs.some(
        (job) => job.source_id === tasks[0].source_id && job.array_id === run && queued(job),
      );
    const atOnce = (most: number) => `scontrol update JobId=${run} ArrayTaskThrottle=${most}`;
    const cancel = `scancel ${ids.join(' ')}`;
    // One job, or the last task of a run.
    if (tasks.length === 1 && !waits) return { what: row.name, command: cancel };
    // A limit of zero would lift the run's own instead of closing it: its queue is held.
    if (waits && !left)
      return {
        what: t('job.holders.stop', { name: row.name }),
        command: `scontrol hold ${run} && ${cancel}`,
        undo: {
          what: t('job.holders.release', { name: row.name }),
          command: `scontrol release ${run}`,
        },
      };
    return {
      what: t(waits ? 'job.holders.tasksHeld' : 'job.holders.tasks', {
        name: row.name,
        count,
        total: tasks.length,
        left,
      }),
      command: waits ? `${atOnce(left)} && ${cancel}` : cancel,
      undo: waits && {
        what: t('job.holders.restore', { name: row.name, count: tasks.length }),
        command: atOnce(tasks.length),
      },
    };
  });
  return (
    <details className="job-commands">
      <summary>{t('job.holders.end', { count: commands.length })}</summary>
      <p className="meta">{t('job.holders.cost')}</p>
      <Elsewhere job={jobs[0]} ctx={ctx} />
      {commands
        .flatMap(({ undo, ...first }) => (undo ? [first, undo] : [first]))
        .map(({ what, command }) => {
          const text = onCluster(login, command);
          return (
            <div key={command}>
              <p className="meta">{what}</p>
              <Command
                text={text}
                label={t('job.command.copy', { what })}
                copy={() => void ctx.copy(text, { kind: 'command' })}
              />
            </div>
          );
        })}
    </details>
  );
}

/** The jobs that hold a limit, as rows of the list, so each opens its own panel. */
function Holders({
  waiting,
  jobs,
  missing,
  driver,
  ctx,
}: {
  /** The job they keep from starting. */
  waiting: Job;
  jobs: Job[];
  missing: number | null;
  driver: string;
  ctx: Ctx;
}) {
  const listed = listedJobs(ctx.data);
  const lens = {
    groups: ctx.groups,
    stale: listed.stale,
    // A personal limit is held by jobs of one login.
    owner: () => null,
  };
  const ids = new Set(jobs.map((job) => job.id));
  const runs = new Set(jobs.map((job) => job.array_id && `${job.source_id} ${job.array_id}`));
  // A run is shown whole, so that its row says how many tasks it has, not how many hold.
  const rows = groupArrays(
    listed.jobs.filter(
      (job) => ids.has(job.id) || (job.array_id && runs.has(`${job.source_id} ${job.array_id}`)),
    ),
  );
  return (
    <section className="job-holders job-rows">
      <h3>{t('job.holders')}</h3>
      <List label={t('job.holders')}>
        {rows.map((row) =>
          'jobs' in row ? (
            <RunRow
              key={row.id}
              array={row}
              part="running"
              lens={lens}
              selected={false}
              onOpen={ctx.openArray}
            />
          ) : (
            <JobRow key={row.id} job={row} lens={lens} selected={false} onOpen={ctx.openJob} />
          ),
        )}
      </List>
      {driver === 'slurm' && (
        <EndCommands waiting={waiting} jobs={jobs} missing={missing} ctx={ctx} />
      )}
    </section>
  );
}

type Fact = { label: string; value: ReactNode; title?: string };

function Facts({ items }: { items: (Fact | false | null | undefined)[] }) {
  const known = items.filter((item) => !!item);
  // An empty list would still take its place between the sections.
  if (!known.length) return null;
  return (
    <dl className="kv job-facts">
      {known.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd title={item.title}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function memoryFact(data: JobEvidence | undefined): Fact | null {
  if (!data) return null;
  const { peak, requested, oneTask } = memoryUse(data);
  if (!peak)
    return requested
      ? { label: t('job.memory'), value: t('job.memory.requested', { requested }) }
      : data.memory_reason
        ? { label: t('job.memory'), value: <span className="muted">{t('status.unknown')}</span> }
        : null;
  // "22.1 of 64 GB": a unit both figures share is said once.
  const unit = requested?.split(' ')[1];
  const figure = !oneTask && unit && peak.endsWith(` ${unit}`) ? peak.split(' ')[0] : peak;
  return {
    label: t('job.memory.peak'),
    value: requested
      ? t(oneTask ? 'job.memory.task' : 'job.memory.of', { peak: figure, requested })
      : peak,
  };
}

/** What a running job uses of what it holds, as bars; each says how old it is once it is not current. */
function Usage({ job, seen }: { job: Job; seen: string | null }) {
  const values = (
    [
      ['job.use.gpu', job.gpu_utilization],
      ['job.use.cpu', job.cpu_utilization],
      ['job.use.memory', job.memory_utilization],
    ] as const
  ).filter(([, value]) => value != null);
  if (!values.length) return null;
  return (
    <div className="drawer-metrics">
      {values.map(([key, value]) => (
        <div key={key}>
          <span>
            {seen ? (
              <ClockText>
                {() => t('job.use.at', { use: t(key), time: relativeTime(seen) })}
              </ClockText>
            ) : (
              t(key)
            )}
          </span>
          <Meter value={value!} />
        </div>
      ))}
    </div>
  );
}

/** Says "Copied" where it was pressed, for two seconds, beside the message the app shows. */
function CopyError({ text, ctx }: { text: () => string; ctx: Ctx }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="button"
      onClick={async () => {
        if ((await ctx.copy(text())) !== false) setCopied(true);
      }}
    >
      {t(copied ? 'display.copied' : 'job.copyError')}
    </button>
  );
}

function CopyValue({ value, label, ctx }: { value: string; label: string; ctx: Ctx }) {
  return (
    <button
      type="button"
      className="job-id"
      aria-label={t('common.copyValue', { value: label })}
      title={t('common.copyValue', { value: label })}
      onClick={() => void ctx.copy(value)}
    >
      <Copy size={13} aria-hidden="true" />
    </button>
  );
}

/** The scheduler's id of a job or run, which a click copies: the start of the quiet line. */
function IdCopy({ text, id, ctx }: { text: string; id: string; ctx: Ctx }) {
  const label = t('common.copyValue', { value: text });
  return (
    <button
      type="button"
      className="job-id"
      aria-label={label}
      title={label}
      onClick={() => void ctx.copy(id)}
    >
      {text}
      <Copy size={13} aria-hidden="true" />
    </button>
  );
}

/** Advice as a sentence, with a scheduler's option kept whole and set as code. */
const withOptions = (text: string) =>
  text
    // "4 h" stays on one line.
    .replace(/(\d) (?=[a-z]{1,3}\b)/gi, '$1\u00a0')
    .split(/(?<![\w-])(--?[a-z]+)/)
    .map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));

/** What follows the first words of a quiet line, each part after its dot. */
const after = (parts: ReactNode[]) => joined(parts, { after: true });

/** What the advice asks for, ready to paste: the scheduler's option, or the whole command. */
function Option({ option, unread, ctx }: { option: string; unread?: boolean; ctx: Ctx }) {
  return (
    <Command
      text={option}
      unread={unread}
      label={t('job.copyOption')}
      copy={() => void ctx.copy(option, { kind: 'command' })}
    />
  );
}

/**
 * The command that runs a failed job again, under what there is to know about it. While its folder
 * and script are read it only keeps its place: it is never one command and then another.
 */
function Again({
  repeat,
  before,
  told,
  cluster,
  unread,
  ctx,
}: {
  repeat: NonNullable<ReturnType<typeof resubmission>>;
  /** What of an array it runs. */
  before?: string;
  /** Whether it would wait is said above already. */
  told?: boolean;
  cluster: string;
  unread: boolean;
  ctx: Ctx;
}) {
  const { login } = repeat;
  const kept = unread ? ({ visibility: 'hidden' } as const) : undefined;
  return (
    <div className="pane-head">
      {!told && repeat.wait && <p className="muted">{repeat.wait}</p>}
      <p className="meta" style={kept}>
        {[before, repeat.note, t(login ? 'job.resubmit.login' : 'job.resubmit.there', { cluster })]
          .filter(Boolean)
          .join(locale() === 'en' ? ' ' : '')}
      </p>
      {/* Logging in is a command of its own: inside a sentence it would break where lines end. */}
      {login && (
        <Command
          text={login}
          unread={unread}
          label={t('plan.step.copyLogin', { cluster })}
          copy={() => void ctx.copy(login, { kind: 'command', message: t('plan.loginCopied') })}
        />
      )}
      <p className="meta" style={kept}>
        <Named>{t(repeat.say)}</Named>
      </p>
      <Option option={repeat.text} unread={unread} ctx={ctx} />
    </div>
  );
}

function Inspection({ job, driver, ctx }: { job: Job; driver: string; ctx: Ctx }) {
  const source = ctx.data.sources.find((item) => item.id === job.source_id);
  const command = inspectionCommand(job, driver, source?.options?.context);
  if (!command) return null;
  return (
    <Command
      text={command}
      label={t('failure.copyInspection')}
      copy={() => void ctx.copy(command, { kind: 'command' })}
    />
  );
}

/** Everything technical: codes, ids, the request and the times, folded. */
function Details({
  job,
  ctx,
  event,
  driver,
  historical,
  logPath,
  folder,
}: {
  job: Job;
  ctx: Ctx;
  event?: DeckEvent;
  driver: string;
  historical: boolean;
  logPath?: string | null;
  folder?: string;
}) {
  const terms = jobTerms(driver);
  const pending = !historical && queued(job);
  const exit = exitCode(job);
  const source = ctx.data.sources.find((item) => item.id === job.source_id);
  const observed = event
    ? (event.data.observed_at ?? event.at)
    : historical
      ? ctx.data.failure_history_observed_at
      : job.observed_at;
  const code = job.reason && !/^none$/i.test(job.reason) ? job.reason : null;
  const kind = pending ? jobReason(job, driver)?.kind : null;
  // The id, the cluster, the GPUs and the node are in the lines at the top.
  const rows: (Fact | false | null | undefined)[] = [
    !!(job.ended_at || job.end) && {
      label: t('jobs.col.ended'),
      value: jobTime(job.ended_at || job.end),
    },
    exit.text != null && { label: t('jobs.col.exitCode'), value: exit.text, title: exit.title },
    !!code && {
      label: t('job.reasonCode'),
      value: (
        <>
          <code>{code}</code> <CopyValue value={code} label={t('job.reasonCode')} ctx={ctx} />
        </>
      ),
    },
    !!event?.delivery?.length && {
      label: t('activity.notified'),
      value: event.delivery
        .map((status) => t(`notify.status.${status}`))
        .join(t('common.listSeparator')),
    },
    {
      label: t('job.user'),
      value: !job.user
        ? t('status.unknown')
        : marksYou(job.user, job.cluster_id, ctx.data.sources)
          ? t('job.userYou', { name: job.user })
          : job.user,
    },
    !!job.account && { label: t(terms.account), value: job.account },
    !!job.partition && { label: t(terms.partition), value: job.partition },
    !!(terms.qos && job.qos) && { label: t(terms.qos!), value: job.qos },
    job.cpu_count != null && { label: t('job.cpus'), value: job.cpu_count },
    !!job.submitted_at && { label: t('job.submitted'), value: jobTime(job.submitted_at) },
    !!job.started_at && { label: t('job.started'), value: jobTime(job.started_at) },
    !!(job.submitted_at && job.started_at) && { label: t('job.waited'), value: jobWaiting(job) },
    !!job.time_limit && { label: t('failure.limit'), value: jobLimit(job.time_limit) },
    !!folder && { label: t('job.folder'), value: <code>{folder}</code> },
    !!logPath && { label: t('failure.logPath'), value: <code>{logPath}</code> },
    !!observed && {
      label: t(event ? 'event.observedAt' : 'job.updated'),
      title: jobTime(observed),
      value: <ClockText>{() => relativeTime(observed)}</ClockText>,
    },
  ];
  const history = ctx.data.wait_history?.[job.source_id];
  const ownHistory =
    history?.status === 'unsupported' ||
    (source?.username === job.user && source.cluster_id === job.cluster_id);
  const live = event
    ? ctx.data.jobs.find((item) => item.id === job.id && item.source_id === job.source_id)
    : undefined;
  return (
    <details className="job-details">
      <summary>{t('drawer.details')}</summary>
      <dl className="kv">
        {rows.map(
          (row) =>
            row && (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd title={row.title}>{row.value}</dd>
              </div>
            ),
        )}
      </dl>
      {driver === 'slurm' && (kind === 'priority' || kind === 'resources') && (
        <div className="meta">
          {!job.queue?.length && (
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
                  user: job.user,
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
        </div>
      )}
      {pending &&
        (ownHistory ? (
          <WaitHistory
            history={history}
            qos={job.qos}
            partition={job.partition}
            gpus={job.gpu_count}
          />
        ) : (
          <p className="wait-history">{t('wait.ownOnly')}</p>
        ))}
      {historical &&
        driver !== 'slurm' &&
        event?.data.outcome_reason !== 'outcomes_unavailable' && (
          <Inspection job={job} driver={driver} ctx={ctx} />
        )}
      {event && (
        <p className="row-actions">
          {live && (
            <button type="button" className="link" onClick={() => ctx.openJob(live)}>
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
            <button type="button" className="link" onClick={() => ctx.diagnose(source)}>
              {t('activity.openSource')}
            </button>
          )}
        </p>
      )}
    </details>
  );
}

/**
 * A job's log is read from Slurm: by itself for a job that failed, and for one that holds its
 * node while the login that would read it answers.
 */
function useLog(
  job: Job,
  ctx: Ctx,
  driver: string,
  { failed, live, stale }: { failed: boolean; live: boolean; stale?: boolean },
) {
  const evidence = useEvidence(job, ctx.demo);
  const readable = driver === 'slurm' && (ctx.demo || !ctx.readOnly) && (failed || live);
  useReadOnOpen(
    () => void evidence.read(),
    readable && (failed || !stale),
    `${job.source_id} ${job.id}`,
  );
  return {
    evidence,
    readable,
    blocked: driver === 'slurm' && (failed || live) && !readable,
    // The first reading is under way.
    unread: !!evidence.busy && !evidence.data && !evidence.error,
  };
}

/** The "Where else can it run?" link, with the memory it asked for, or more where it ran out. */
function elsewhere(job: Job, ctx: Ctx, origin: string, data?: JobEvidence, tasks?: string | null) {
  return jobPlanLink(job, ctx.data.nodes, origin, planMemory(job, data), tasks);
}

export function JobDetail({ job, ctx, event }: { job: Job; ctx: Ctx; event?: DeckEvent }) {
  const origin = useHash();
  const source = ctx.data.sources.find((item) => item.id === job.source_id);
  const driver = event?.data.driver ?? source?.driver ?? '';
  const state = job.state.toUpperCase();
  const failed = !!failureExplanation(job, driver);
  const historical = !!event || !!job.end || failed;
  const pending = !historical && queued(job);
  const running = !historical && holdsAllocation(job);
  const silent =
    !historical &&
    (!!ctx.disconnected || ctx.data.summary.jobs.missing_source_ids.includes(job.source_id));
  const unknownEnd =
    event?.type === 'job.ended' ||
    (event?.type === 'job.finished' && event.data.outcome === 'unknown');
  const live = event
    ? ctx.data.jobs.find((item) => item.id === job.id && item.source_id === job.source_id)
    : undefined;
  const pausedNow = !historical && paused(job);
  const { evidence, readable, blocked, unread } = useLog(job, ctx, driver, {
    failed,
    live: running || pausedNow || (!!live && state === 'RUNNING'),
    stale: silent || historical,
  });
  const found = failed ? diagnosis(job, driver, evidence.data) : null;
  // One task of an array runs again as that task, not as the whole script.
  const task = failed && /^\d+$/.test(job.array_index ?? '') ? job.array_index! : undefined;
  // Who cancelled it comes first; a program that is not Slurm's has no command here.
  const again = driver === 'slurm' && found && found.kind !== 'cancelled';
  const repeat = again ? resubmission(job, found.option, ctx, task, evidence.data) : null;
  const wait = pending ? waiting(job, driver, ctx) : null;
  // It has run on since its login was read; with no current data, only what was read is said.
  const ran = running && !silent ? { ...job, elapsed: elapsedNow(job) } : job;
  const left = running ? timeLeft(ran) : null;
  const end = running ? endBy(job) : null;
  const array = job.array_id
    ? [...listedJobs(ctx.data).jobs, ...(ctx.data.recent_failures ?? [])].filter(
        (item) => item.cluster_id === job.cluster_id && item.array_id === job.array_id,
      )
    : [];
  const tasks = new Set(array.map((item) => item.id)).size;
  const owner = ownership(ctx.data.sources, ctx.data.jobs).owner(job);
  const cluster = groupLabel(ctx.groups, job.cluster_id);
  const elapsed = jobElapsed(ran.elapsed);
  const gpus = gpuText(job);
  const nodeFailed = found?.kind === 'node';
  const node = job.node && <NodeName job={job} ctx={ctx} />;
  // What happened and where, in our words, with the scheduler's own where it says something else.
  const stateLine = () => {
    // "Failed 2 h ago", and only "Failed" when the scheduler gave no end.
    const told = (key: MessageKey) => {
      const end = failureEnd(job);
      return t(key, { time: end === '—' ? '' : end }).trim();
    };
    const took = elapsed !== '—' && t('job.ranFor', { time: elapsed });
    let said: string;
    let rest: ReactNode[];
    if (failed) {
      said = told(state === 'PREEMPTED' ? 'job.state.preempted' : 'job.state.failed');
      // A lost node has its own line under the headline.
      rest = [cluster, took, gpus, !nodeFailed && node, owner];
    } else if (unknownEnd) {
      said = t('job.state.ended');
      rest = [cluster, gpus, node, owner];
    } else if ((historical && state === 'CANCELLED') || state === 'COMPLETED') {
      said = told(state === 'CANCELLED' ? 'job.state.cancelled' : 'job.state.completed');
      rest = [cluster, took, gpus, node, owner];
    } else {
      const label = silent
        ? t(pending ? 'jobs.queuedAgo' : 'jobs.runningAgo', {
            time: relativeTime(job.observed_at ?? source?.last_success),
          })
        : pausedNow
          ? t('jobs.tab.paused')
          : statusLabel(job.state);
      const waited = pending && !silent ? waitedNow(job) : '—';
      said = waited === '—' ? label : `${label} ${waited}`;
      rest = [cluster, gpus, !pending && node, owner];
    }
    // Slurm's own word only where it says more than ours does.
    const word = driver === 'slurm' && !unknownEnd && !silent && SLURM_WORDS.includes(state);
    return after([said, word && <code>{state}</code>, ...rest]);
  };
  const soFar = () =>
    elapsed === '—' ? statusLabel(job.state) : t('jobs.soFar', { time: elapsed });
  const answer = () => {
    if (found) return found.answer;
    // Old news is told as such; when it was to end is among the facts.
    if (silent) return t('jobs.noList');
    if (wait) return wait.answer;
    if (end != null) {
      const text = endsByText(end);
      return text.charAt(0).toLocaleUpperCase() + text.slice(1);
    }
    if (pausedNow) return t('jobs.tab.paused');
    if (running) return soFar();
    return unknownEnd ? t('job.outcomeUnknown') : statusLabel(job.state);
  };
  const id = schedulerId(job) ?? job.id;
  const where = found?.error?.where;
  // A running job's peak is not known yet, so its log says nothing about memory.
  const memory = driver === 'slurm' && historical ? memoryFact(evidence.data) : null;
  const history = ctx.data.wait_history?.[job.source_id];
  const typical =
    pending &&
    !wait?.limited &&
    source?.username === job.user &&
    source.cluster_id === job.cluster_id
      ? typicalWait(history, job.qos, job.partition, job.gpu_count)
      : null;
  const waited = jobSeconds(job);
  // The lines at the top have the time run, the GPUs and the node.
  const facts: (Fact | false | null | undefined)[] = pending
    ? [
        typical && {
          label: t('wait.label'),
          value: dots([
            typical.range,
            t('wait.from', { count: typical.samples }),
            waited != null && waited > typical.high && t('wait.late'),
          ]),
        },
      ]
    : [
        memory,
        silent &&
          end != null && {
            label: t('job.limitEnds'),
            value: dateTime(new Date(end).toISOString()),
          },
      ];
  const commands =
    driver === 'slurm' && schedulerId(job)
      ? jobCommands(schedulerId(job)!, {
          login: loginOf(job, ctx),
          ended: historical,
          running,
          logPath: evidence.data?.log?.path ?? job.log_path,
          limit: wait?.limited ? limitCommand(job) : null,
        }).filter(
          // Without accounting there is no record to ask for.
          ({ kind }) =>
            kind !== 'accounting' || event?.data.outcome_reason !== 'outcomes_unavailable',
        )
      : [];
  const copyText = () => {
    const log = evidence.data?.log?.text;
    if (found?.mark != null && log) return trace(log, found.mark);
    return dots([job.name, schedulerId(job) ?? job.id, cluster, found?.answer]);
  };
  // Another place helps a queued job, or one the scheduler ended; not a program's own exit.
  const place = (pending && !waitsOnItself(job, driver)) || (failed && failedOnResources(job));
  const actions = [
    // Another place takes a second submission: the one that waits is not moved.
    pending && place && (
      <p key="second" className="meta job-second">
        {t('job.second')}
      </p>
    ),
    failed && <CopyError key="copy" text={copyText} ctx={ctx} />,
    // A job that failed is fixed first; one that waits has nothing better to be done for it.
    place && (
      <a
        key="place"
        className={pending ? 'button primary' : 'button'}
        href={elsewhere(job, ctx, origin, evidence.data)}
      >
        {t('plan.findAnother')}
      </a>
    ),
    !historical && (
      <WatchButton
        key="watch"
        sourceId={job.source_id}
        job={job.id}
        name={job.name}
        waits={queued(job)}
        primary={!place && !silent}
        ctx={ctx}
      />
    ),
    tasks > 1 && (
      <button
        key="run"
        type="button"
        className="button"
        onClick={() =>
          ctx.openArray({ id: `${job.cluster_id}:${job.array_id}` } as Parameters<
            Ctx['openArray']
          >[0])
        }
      >
        {t('job.allTasks', { count: tasks })}
      </button>
    ),
  ].filter(Boolean);
  return (
    <>
      <div className="drawer-body pane">
        <div className="pane-head">
          <p className="meta">
            <IdCopy text={t('job.idShort', { id })} id={id} ctx={ctx} />
            <ClockText>{stateLine}</ClockText>
          </p>
          <p className={failed ? 'figure pane-answer red' : 'figure pane-answer'}>
            <ClockText>{answer}</ClockText>
          </p>
          {nodeFailed && node && (
            <p>
              {/* The sentence is cut where its name goes, so that the name can be pressed. */}
              {t('job.failedNode', { node: '\n' })
                .split('\n')
                .flatMap((part, index) =>
                  index ? [<Fragment key="node">{node}</Fragment>, part] : [part],
                )}
            </p>
          )}
          {left && <Progress {...left} />}
          {where && <p className="meta">{t('job.where', where)}</p>}
          {wait?.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
          {pausedNow && <p>{t('job.paused')}</p>}
          {pausedNow && job.reason && !/^none$/i.test(job.reason) && (
            <p className="muted">
              {t('job.reasonCode')}: <code>{job.reason}</code>
            </p>
          )}
          {(found?.advice ?? wait?.advice) && (
            <p className="job-advice">{withOptions((found?.advice ?? wait?.advice)!)}</p>
          )}
          {repeat && <Again repeat={repeat} cluster={cluster} unread={unread} ctx={ctx} />}
        </div>
        {!!wait?.holders.length && (
          <Holders
            waiting={job}
            jobs={wait.holders}
            missing={wait.missing}
            driver={driver}
            ctx={ctx}
          />
        )}
        {silent && source && (
          <div className="job-stale">
            <p className="job-old">{t('job.noData', { login: sourceLabel(ctx.groups, source) })}</p>
            {source.error && <p className="meta">{formatMessage(source.error)}</p>}
            <button type="button" className="button" onClick={() => ctx.diagnose(source)}>
              {t('job.fix')}
            </button>
          </div>
        )}
        {unknownEnd && (
          <p className="muted">
            <ClockText>
              {() => t('event.lastSeenEnded', { time: relativeTime(job.observed_at) })}
            </ClockText>
            {event?.type === 'job.finished' &&
              ['outcomes_unavailable', 'outside_lookback'].includes(
                event.data.outcome_reason ?? '',
              ) && (
                <>
                  {locale() === 'en' ? ' ' : ''}
                  {t(
                    event.data.outcome_reason === 'outcomes_unavailable'
                      ? 'event.unknownUnavailable'
                      : 'event.outsideLookbackSentence',
                  )}
                </>
              )}
          </p>
        )}
        {blocked && <p className="meta">{t('evidence.readOnly')}</p>}
        {running && <Usage job={job} seen={silent ? (job.observed_at ?? null) : null} />}
        {readable && (
          <JobOutput
            evidence={evidence}
            cluster={cluster}
            mark={found?.mark}
            login={loginOf(job, ctx)}
            following={running}
          />
        )}
        <Facts items={facts} />
        <Commands commands={commands} job={job} ctx={ctx} />
        <Details
          job={job}
          ctx={ctx}
          event={event}
          driver={driver}
          historical={historical}
          logPath={evidence.data?.log?.path ?? job.log_path}
          folder={evidence.data?.folder}
        />
      </div>
      {actions.length > 0 && <div className="drawer-actions">{actions}</div>}
    </>
  );
}

/** A run's tasks as its panel lists them: the failed by cause, then the rest by state. */
export function runTasks(jobs: Job[], driver: string) {
  const at = (job: Job) => Date.parse(job.ended_at || job.end || '') || 0;
  const failures = jobs
    .filter((job) => failureExplanation(job, driver))
    .sort((a, b) => at(b) - at(a));
  const running = jobs.filter(holdsAllocation);
  const pending = jobs.filter(queued);
  const rest = jobs.filter(
    (job) => !failures.includes(job) && !holdsAllocation(job) && !queued(job),
  );
  const causes = causeCounts(failures, () => driver);
  const held = rest.filter(paused);
  // Each group says how many of the run's tasks it has, in one sentence.
  const groups = [
    ...causes.map(({ kind, jobs }) => ({
      id: kind as string,
      title: t(`cause.count.${kind}`, { count: jobs.length }),
      jobs,
      failed: true,
    })),
    {
      id: 'running',
      title: t('jobs.run.running', { count: running.length }),
      jobs: running,
      failed: false,
    },
    {
      id: 'pending',
      title: t('jobs.run.waiting', { count: pending.length }),
      jobs: pending,
      failed: false,
    },
    {
      id: 'paused',
      title: t('jobs.run.paused', { count: held.length }),
      jobs: held,
      failed: false,
    },
    ...[...new Set(rest.filter((job) => !paused(job)).map((job) => job.state))].map((state) => {
      const jobs = rest.filter((job) => job.state === state);
      const title = t('jobs.run.other', { count: jobs.length, state: statusLabel(state) });
      return { id: state, title, jobs, failed: false };
    }),
  ].filter((group) => group.jobs.length);
  return { failures, causes, running, pending, groups };
}

/** A run of array tasks: why the failed ones failed, then every task, grouped by cause. */
export function ArrayDetail({ jobs, of, ctx }: { jobs: Job[]; of?: number; ctx: Ctx }) {
  const origin = useHash();
  const listRef = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(TASKS);
  const [first] = jobs;
  const source = ctx.data.sources.find((item) => item.id === first.source_id);
  const driver = source?.driver ?? driverOf(ctx.groups, first.source_id);
  const { failures, causes, running, pending, groups } = runTasks(jobs, driver);
  // The commonest failure speaks for the run, through its latest task's log.
  const sample = causes[0]?.jobs[0] ?? running[0] ?? pending[0] ?? first;
  const failed = failures.length > 0;
  const silent =
    !!ctx.disconnected || ctx.data.summary.jobs.missing_source_ids.includes(first.source_id);
  const { evidence, readable, blocked, unread } = useLog(sample, ctx, driver, {
    failed,
    live: running.length > 0,
    stale: silent,
  });
  const found = failed ? diagnosis(sample, driver, evidence.data) : null;
  const wait = !failed && pending.length ? waiting(pending[0], driver, ctx, true) : null;
  const cluster = groupLabel(ctx.groups, first.cluster_id);
  const user = arrayField(jobs, 'user');
  const owner = user.mixed ? null : ownership(ctx.data.sources, ctx.data.jobs).owner(first);
  const answer =
    found?.answer ??
    (running.length
      ? t('jobs.run.of', { count: running.length, total: jobs.length })
      : (wait?.answer ?? (jobs.every(paused) ? t('jobs.tab.paused') : statusLabel(first.state))));
  const index = sample.array_index ?? '';
  // Only one log was read: the others are known to have ended alike, not to say the same.
  const alike = causes[0]?.jobs.every((job) => exitCode(job).text === exitCode(sample).text);
  const gpu = eachGpu(jobs);
  const stateLine = () => {
    const said = failed
      ? t('job.state.failed', { time: failureEnd(failures[0]) })
      : statusLabel(running.length ? 'RUNNING' : 'PENDING');
    return after([said, cluster, gpu, owner]);
  };
  const lens = {
    groups: ctx.groups,
    stale: listedJobs(ctx.data).stale,
    owner: () => null,
  };
  const place =
    (failed && failedOnResources(sample)) ||
    (!failed && pending.length > 0 && !waitsOnItself(pending[0], driver));
  const live = running.length + pending.length > 0;
  /** The run holds its own tasks back: that is all there is to say of those that wait. */
  const own = !failed && pending.length > 0 && waitsOnItself(pending[0], driver);
  const terms = jobTerms(driver);
  const qos = arrayField(jobs, 'qos');
  const partition = arrayField(jobs, 'partition');
  const shared = ({ value, mixed }: ReturnType<typeof arrayField>) =>
    mixed ? t('jobs.array.mixed') : value || t('status.unknown');
  const memory = driver === 'slurm' && failed ? memoryFact(evidence.data) : null;
  // The whole array's record, by the id its tasks share.
  const whole = { ...first, id: `${first.cluster_id}:${first.array_id}` };
  const unended = [...running, ...pending, ...jobs.filter(paused)];
  // Of some tasks only, a command names each: the array's id would take the others along.
  const ids = of
    ? (unended.length ? unended : jobs).flatMap((job) => schedulerId(job) ?? [])
    : first.array_id!;
  const where = found?.error?.where;
  const lost = (tasks: Job[]) => [...new Set(tasks.flatMap((task) => task.node || []))];
  const exclude = (tasks: Job[]) => (driver === 'slurm' ? excludeLost(tasks) : null);
  const nodes = causes[0]?.kind === 'node' ? lost(causes[0].jobs) : [];
  /** Only these tasks once more, with what the advice asks for. */
  const again = (tasks: Job[], option: string | null) => {
    if (driver !== 'slurm' || causes[0].kind === 'cancelled') return null;
    const which = taskRanges(tasks.map((task) => task.array_index));
    return which || option
      ? resubmission(tasks[0], option, ctx, which || undefined, evidence.data)
      : null;
  };
  const option = found?.option && (nodes.length ? exclude(causes[0].jobs) : found.option);
  const repeat = failed ? again(causes[0].jobs, option || null) : null;
  /** Whether its tasks wait for different reasons; one they share is said once, above them. */
  const differ = (tasks: Job[]) =>
    new Set(tasks.map((task) => waitReason(task, ctx.groups))).size > 1;
  /** What a group of tasks adds to its title: why the queued wait, and Slurm's word and node. */
  const said = (group: ReturnType<typeof runTasks>['groups'][number]) => {
    if (group.id === 'pending') {
      // The head of the panel says it already.
      if (wait) return [];
      const at = expectedStart(group.jobs[0]);
      return [
        waitReason(group.jobs[0], ctx.groups),
        at && t('jobs.starts', { relative: relativeStart(at)! }),
      ];
    }
    if (!group.failed || driver !== 'slurm') return [];
    const states = new Set(group.jobs.map((task) => task.state.toUpperCase()));
    const [word] = states;
    return [
      states.size === 1 && word !== 'FAILED' && word,
      ...(group.id === 'node' ? lost(group.jobs) : []),
    ];
  };
  return (
    <>
      <div
        className="drawer-body pane array-detail"
        ref={listRef}
        tabIndex={-1}
        aria-label={t('jobs.array.elements', { count: jobs.length })}
      >
        <div className="pane-head">
          <p className="meta">
            <IdCopy
              text={t('job.arrayShort', { id: first.array_id! })}
              id={first.array_id!}
              ctx={ctx}
            />
            <ClockText>{stateLine}</ClockText>
          </p>
          {of && (
            <p className="meta">
              {t('jobs.run.some', { count: jobs.length, total: of })}
              {' · '}
              <button
                type="button"
                className="link"
                onClick={() => ctx.openArray({ id: whole.id } as JobArray)}
              >
                {t('jobs.array.showAll')}
              </button>
            </p>
          )}
          <p className={failed ? 'figure pane-answer red' : 'figure pane-answer'}>{answer}</p>
          {nodes.length > 0 && (
            <p>{t('job.failedNode', { node: nodes.join(t('common.listSeparator')) })}</p>
          )}
          {where && (
            <p className="meta">
              {t('job.where', where)}
              {' · '}
              {causes[0].jobs.length > 1
                ? t(alike ? 'job.seenIn' : 'job.seenInError', {
                    task: index,
                    count: causes[0].jobs.length - 1,
                  })
                : t('job.task', { task: index })}
            </p>
          )}
          {/* Beside tasks that run, those that wait have their own reason. */}
          {wait && running.length > 0 && (
            <p>{joined([t('jobs.run.waiting', { count: pending.length }), !own && wait.answer])}</p>
          )}
          {wait?.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
          {(found?.advice ?? wait?.advice) && (
            <p className={own ? 'muted' : 'job-advice'}>
              {withOptions((found?.advice ?? wait?.advice)!)}
            </p>
          )}
          {repeat && (
            <Again
              repeat={repeat}
              before={t('job.again', { count: causes[0].jobs.length })}
              cluster={cluster}
              unread={unread}
              ctx={ctx}
            />
          )}
        </div>
        {!!wait?.holders.length && (
          <Holders
            waiting={pending[0]}
            jobs={wait.holders}
            missing={wait.missing}
            driver={driver}
            ctx={ctx}
          />
        )}
        <div className="job-tasks job-rows">
          {groups.map((group) => (
            <details key={group.id} open={groups.length === 1}>
              <summary>
                <span>
                  {joined([
                    <strong key="title" className={group.failed ? 'job-cause' : undefined}>
                      {group.title}
                    </strong>,
                    ...said(group).map(
                      (text) =>
                        text && (
                          <span key={text} className="job-note">
                            {text}
                          </span>
                        ),
                    ),
                  ])}
                </span>
              </summary>
              {group.id === 'paused' && <p className="meta">{t('job.paused')}</p>}
              {group.id === 'node' && !nodes.length && exclude(group.jobs) && (
                <>
                  <p>{t('job.advice.nodeExclude')}</p>
                  <Again
                    repeat={again(group.jobs, exclude(group.jobs))!}
                    told={!!repeat}
                    cluster={cluster}
                    unread={unread}
                    ctx={ctx}
                  />
                </>
              )}
              <List label={group.title}>
                {group.jobs.slice(0, limit).map((job) => (
                  <JobRow
                    key={job.id}
                    job={job}
                    lens={lens}
                    inRun={differ(group.jobs) ? 'why' : 'plain'}
                    selected={false}
                    onOpen={ctx.openJob}
                  />
                ))}
              </List>
              {group.jobs.length > limit && (
                <p className="row-actions">
                  <MoreJobs
                    list={listRef}
                    limit={limit}
                    setLimit={setLimit}
                    total={group.jobs.length}
                  />
                </p>
              )}
            </details>
          ))}
        </div>
        {blocked && <p className="meta">{t('evidence.readOnly')}</p>}
        {readable && (
          <JobOutput
            evidence={evidence}
            cluster={cluster}
            mark={found?.mark}
            title={t('evidence.ofTask', { task: index })}
            login={loginOf(sample, ctx)}
            following={!failed}
          />
        )}
        <Facts
          items={[
            memory && { ...memory, label: t('job.memoryOfTask', { task: index }) },
            !!sample.time_limit && {
              label: t('failure.limit'),
              value: jobLimit(sample.time_limit),
            },
          ]}
        />
        {driver === 'slurm' && (
          <Commands
            commands={jobCommands(ids, {
              login: loginOf(first, ctx),
              ended: !live && !jobs.some(paused),
              // A shell opens on one task's node, not on a whole array.
              running: false,
              tasks: {
                queued: pending.length,
                started: running.length > 0 || jobs.some(paused),
              },
            })}
            job={first}
            ctx={ctx}
            tasks={unended.length}
            running={running.length}
          />
        )}
        <details className="job-details">
          <summary>{t('drawer.details')}</summary>
          <dl className="kv">
            <div>
              <dt>{t('job.user')}</dt>
              <dd>{shared(user)}</dd>
            </div>
            {terms.qos && (
              <div>
                <dt>{t(terms.qos)}</dt>
                <dd>{shared(qos)}</dd>
              </div>
            )}
            <div>
              <dt>{t(terms.partition)}</dt>
              <dd>{shared(partition)}</dd>
            </div>
            {terms.account && (
              <div>
                <dt>{t(terms.account)}</dt>
                <dd>{shared(arrayField(jobs, 'account'))}</dd>
              </div>
            )}
          </dl>
          {failed && !of && driver !== 'slurm' && (
            <Inspection job={whole} driver={driver} ctx={ctx} />
          )}
        </details>
      </div>
      <div className="drawer-actions">
        {!failed && place && <p className="meta job-second">{t('job.second')}</p>}
        {failed && (
          <CopyError
            ctx={ctx}
            text={() => {
              const log = evidence.data?.log?.text;
              return found!.mark != null && log
                ? trace(log, found!.mark)
                : dots([first.name, first.array_id, cluster, found!.answer]);
            }}
          />
        )}
        {place && (
          <a
            className="button primary"
            // The tasks the command above runs, else those that wait.
            href={elsewhere(
              failed ? sample : pending[0],
              ctx,
              origin,
              evidence.data,
              taskRanges((failed ? causes[0].jobs : pending).map((task) => task.array_index)),
            )}
          >
            {t('plan.findAnother')}
          </a>
        )}
        {live && !of && (
          <WatchButton
            sourceId={first.source_id}
            job={whole.id}
            name={first.name}
            primary={!place}
            array
            ctx={ctx}
          />
        )}
      </div>
    </>
  );
}
