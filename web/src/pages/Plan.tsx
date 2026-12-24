import { useClock } from '../ui/clock';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { routeParams, setRouteParams, useRouteParam } from '../useRouteParam';
import {
  jobPlanRequest,
  jobWaitsHere,
  loginCommand,
  originalJobLink,
  planMemory,
  planPresets,
  sendCommand,
  stoppedByTime,
  submitFlags,
} from '../submit';
import type { Repeat, SubmitFormat } from '../submit';
import { useEvidence, useReadOnOpen } from '../evidence';
import { excludeLost, readRanges, taskRanges } from '../jobCommands';
import { listText, t } from '../i18n';
import {
  clustersUnread,
  dateTime,
  money,
  noMachines,
  PENDING_STATES,
  relativeTime,
  sourceHasData,
  uniqueNodes,
} from '../domain';
import { duration as spanOf, gpuModel, sameModel, unbroken } from '../format';
import { expectedStart, momentOf, relativeStart, timeLeft, waitsOnItself } from '../jobFacts';
import { causeKind, failureExplanation } from '../failures';
import { groupLabel } from '../groups';
import {
  contradictionText,
  duration,
  explain,
  joined,
  optionName,
  queuedLine,
  sentenceGap,
} from '../planExplanation';
import {
  gpuModels,
  hoursText,
  lowUseInstances,
  machineSamples,
  memoryShort,
  readHours,
  wallHours,
  wallUnknown,
} from '../plan';
import type { PlanOption, PlanRequest, Verdict } from '../plan';
import {
  answerFor,
  buildPlaces,
  readerName,
  shortest,
  shownVerdict,
  stillAsked,
  takes,
  unchecks,
} from '../places';
import type {
  Alternative,
  Answer,
  Blocker,
  ClusterPlace,
  MachinePlace,
  Place,
  PlanContext,
} from '../places';
import { routeHash, useHash } from '../routes';
import { Panel } from '../ui';
import { CellsKey, GpuCells, Named } from '../ui/board';
import { cellScale } from '../ui/cells';
import type { NodeCells } from '../ui/board';
import { cellsOf } from '../nodeFacts';
import { Command, Words } from '../ui/Command';
import { LazyMenuButton } from './LazyMenu';
import { ClustersPaused, NotConnected, Unread } from './SetupGuide';
import { NoMachine } from './NoMachine';
import { inTerms } from '../labels';
import type { Ctx } from './shared';
import type { CollectionNode, Job } from '../types';
import { causeText } from '../sourceHelp';
import { WaitHistory, WaitHistoryNote } from '../WaitHistory';
import './plan.css';

/** Colour says one thing each: green can start, amber is a wait, the rest is quiet. */
const TONES: Partial<Record<Verdict, string>> = {
  likely: 'ok',
  possible: 'wait',
  behind: 'wait',
  busy: 'wait',
};

/** A full job limit is the reader's own jobs running: no warning, here as on Overview. */
const tone = (option: PlanOption) => {
  const verdict = shownVerdict(option);
  return verdict === 'busy' && option.jobLimit ? '' : (TONES[verdict] ?? '');
};

/** One free GPU is not "full" to a reader who asked for four. */
const busyText = ({ gpus }: PlanRequest) =>
  gpus > 1 ? t('plan.verdict.few', { count: gpus }) : t('plan.verdict.busy');

const verdictText = (option: PlanOption, request: PlanRequest, reader?: string) => {
  if (wallUnknown(option, request) && option.verdict === 'unknown')
    return t('plan.verdict.wallUnknown');
  const verdict = shownVerdict(option);
  // A limit or a queued job of somebody else's login is not the reader's.
  const name = option.source.username;
  if (reader && name !== reader) {
    if (verdict === 'busy' && option.jobLimit) return t('plan.verdict.jobLimit.of', { name });
    if (verdict === 'behind' || verdict === 'limit')
      return t(`plan.verdict.${verdict}.of`, { name });
  }
  if (verdict === 'busy' && option.jobLimit) return t('overview.may.jobs');
  if (verdict === 'busy')
    return memoryShort(option, request) ? t('plan.verdict.memoryShort') : busyText(request);
  if (verdict !== 'none') return t(`plan.verdict.${verdict}`);
  return request.gpuType
    ? t('plan.verdict.none', { model: gpuModel(request.gpuType) })
    : t('plan.verdict.noGpus');
};

/** "16 H100", or "16 GPUs" when no model is named. */
function amount(count: number | string, model: string) {
  return model
    ? t('plan.amount', { count, model: gpuModel(model) })
    : t('plan.amount.any', { count });
}

/** "Queue long, up to 7 d": a queue is never named without how long a job may run in it. */
function queueText({ qos, maxWallHours: max, source }: PlanOption) {
  if (!qos) return '';
  const text =
    max == null
      ? t('plan.queue.unknown', { qos })
      : max === Infinity
        ? t('plan.queue.noLimit', { qos })
        : t('plan.queue', { qos, time: duration(max) });
  return inTerms(text, source.driver);
}

type CopyFormat = { value: SubmitFormat; change: (value: SubmitFormat) => void };
type Submission = (option: PlanOption, queued?: boolean) => ReturnType<typeof submitFlags>;

/** What every part of the page needs. */
type View = {
  ctx: Ctx;
  request: PlanRequest;
  submission: Submission;
  format: CopyFormat;
  /** The job the request came from. */
  job?: Job;
  /** What its command repeats of that job. */
  repeat?: Repeat;
  /** Its folder, script and memory are being read: the command only keeps its place. */
  unread: boolean;
};

/** The logins of a cluster a command could be run as: it cannot say which by itself. */
function runAs({ source }: PlanOption, { ctx }: View, reader: string) {
  const logins = ctx.data.sources
    .filter((item) => item.enabled && item.cluster_id === source.cluster_id)
    .map((item) => item.username);
  return new Set(logins).size > 1 || source.username !== reader ? source.username : '';
}

/** `notes` go with the message where the page does not already show them beside the command. */
function copyCommand(
  view: View,
  option: PlanOption,
  name: string,
  notes: string[] = [],
  queued = false,
) {
  const result = view.submission(option, queued);
  if (!result?.text) return;
  const queue = queueText(option);
  void view.ctx.copy(result.text, {
    kind: 'command',
    message: joined([
      name ? t('plan.submit.copiedAs', { name }) : t('plan.submit.copied'),
      queue && t('plan.queue.sentence', { queue }),
      ...notes,
    ]),
  });
}

function CommandText({ text, label, unread }: { text: string; label: string; unread?: boolean }) {
  return (
    <pre
      className="plan-command-text"
      tabIndex={0}
      aria-label={label}
      style={unread ? { visibility: 'hidden' } : undefined}
    >
      <Words text={text} />
    </pre>
  );
}

/** Log in, then submit: the two things to do, in order, each with what to type. */
function Steps({
  view,
  option,
  reader,
  queued,
  main,
}: {
  view: View;
  option: PlanOption;
  reader: string;
  queued?: boolean;
  /** The one thing to do on the page. */
  main?: boolean;
}) {
  const result = view.submission(option, queued);
  const button = main ? 'button primary' : 'button';
  if (!result) return null;
  if (!result.text) return <p className="meta plan-notes">{joined(result.notes)}</p>;
  const { format, ctx, repeat, unread } = view;
  const name = runAs(option, view, reader);
  const cluster = option.source.name;
  const login = loginCommand(option.source, ctx.nodes);
  const job = repeat?.job;
  // The command goes to the folder the job was submitted from, where that is known.
  const folder = format.value === 'command' ? repeat?.folder : undefined;
  const step =
    !repeat || format.value !== 'command'
      ? (`plan.step.${format.value}` as const)
      : repeat.script
        ? 'plan.step.submit'
        : 'plan.step.submitNamed';
  // Who has no script yet has the program on their own computer: it goes there first.
  const send = format.value === 'header' ? login && sendCommand(login, 'train.py') : null;
  const number = (step: number, text: string) => `${step + (send ? 1 : 0)}. ${text}`;
  // Until it is known what the command says, it is not shown: it is never one and then another.
  const kept = unread ? ({ visibility: 'hidden' } as const) : undefined;
  return (
    <>
      {job && job.cluster_id !== option.source.cluster_id && (
        <p className="plan-step" style={kept}>
          {t(folder ? 'plan.step.elsewhere.folder' : 'plan.step.elsewhere', {
            job: job.name,
            from: ctx.data.sources.find((source) => source.id === job.source_id)?.name ?? '',
            to: cluster,
            folder: folder ?? '',
          })}
        </p>
      )}
      {send && (
        <>
          <p className="plan-step">{number(0, t('plan.step.send', { cluster }))}</p>
          <Command
            text={send}
            label={t('common.copyValue', { value: send })}
            copy={() => void ctx.copy(send, { kind: 'command' })}
          />
        </>
      )}
      <p className="plan-step">
        {number(
          1,
          name ? t('plan.step.loginAs', { cluster, name }) : t('plan.step.login', { cluster }),
        )}
      </p>
      {login && (
        <Command
          text={login}
          label={t('plan.step.copyLogin', { cluster })}
          copy={() => void ctx.copy(login, { kind: 'command', message: t('plan.loginCopied') })}
        />
      )}
      <p className="plan-step" style={kept}>
        <Named>{number(2, t(step))}</Named>
      </p>
      <div className="command plan-command">
        <CommandText
          text={result.text}
          label={t('plan.submit.flagsFor', { name: optionName(option) })}
          unread={unread}
        />
        <div className="plan-submit">
          <button
            type="button"
            className={button}
            aria-label={t('plan.submit.copyFor', { name: optionName(option) })}
            disabled={unread}
            onClick={() => copyCommand(view, option, name, [], queued)}
          >
            {t('plan.submit.copy')}
          </button>
          <LazyMenuButton
            className={button}
            aria-label={t('plan.submit.formatFor', { name: optionName(option) })}
            // A job whose script is known needs no new one.
            items={(repeat?.script
              ? (['command', 'line'] as const)
              : (['command', 'line', 'header'] as const)
            ).map((value) => ({
              id: value,
              label: t(`plan.submit.${value}`),
              role: 'menuitemradio' as const,
              checked: format.value === value,
              action: () => format.change(value),
            }))}
          >
            <ChevronDown size={14} />
          </LazyMenuButton>
        </div>
      </div>
      {/* What the command leaves to fill in, read before pasting it. */}
      {result.notes.length > 0 && (
        <p className="meta plan-notes" style={kept}>
          {joined(result.notes)}
        </p>
      )}
      {format.value === 'header' && (
        <>
          <p className="plan-step">{number(3, t('plan.step.edit'))}</p>
          <Command
            text="sbatch your-job.sh"
            label={t('common.copyValue', { value: 'sbatch your-job.sh' })}
            copy={() => void ctx.copy('sbatch your-job.sh', { kind: 'command' })}
          />
        </>
      )}
      {/* Whoever repeats a job knows where it writes. */}
      {main && !repeat && (
        <p className="meta plan-notes">
          {joined([
            !!view.request.hours && t('plan.step.limit', { time: duration(view.request.hours) }),
            t('plan.step.after').replace(/slurm-.*out/, unbroken),
          ])}
        </p>
      )}
      {/* The other forms are in the menu; who never wrote a script would not look there. */}
      {main && (format.value === 'header' || (format.value === 'command' && !repeat)) && (
        <p>
          <button
            type="button"
            className="link"
            onClick={() => format.change(format.value === 'header' ? 'command' : 'header')}
          >
            {t(format.value === 'header' ? 'plan.step.haveScript' : 'plan.step.noScript')}
          </button>
        </p>
      )}
    </>
  );
}

/** The free GPUs of the answer's cluster, node by node; nothing when a node does not say. */
function cellNodes(ctx: Ctx, place: ClusterPlace, model: string): NodeCells[] | null {
  const nodes = uniqueNodes(
    ctx.data.nodes.filter(
      (node) =>
        node.cluster_id === place.key &&
        ctx.data.sources.some(
          (source) => source.id === node.source_id && sourceHasData(source, 'nodes'),
        ),
    ),
  ).filter(
    (node) =>
      node.gpu_count !== 0 &&
      (!model ||
        node.gpu_type
          ?.toLowerCase()
          .split(',')
          .map((item) => item.trim())
          .includes(model.toLowerCase())),
  );
  const cells = nodes.map(cellsOf);
  return cells.length && cells.every((cell) => cell !== null) ? cells : null;
}

/**
 * "You can use 8 more.": the reader's room, after their queued jobs. "In this queue" where another
 * of their queues there leaves a different figure.
 */
function room(option: PlanOption, place: ClusterPlace) {
  const { headroom, headroomAfterQueue: after, source } = option;
  if (headroom == null) return t('plan.room.unknown');
  if (headroom === Infinity) return '';
  if (after != null && after < headroom) return t('plan.room.after', { count: Math.max(0, after) });
  const differs = place.own.some(
    (other) => other.access !== 'not_associated' && other.headroom !== headroom,
  );
  return differs
    ? inTerms(t('plan.room.here', { count: headroom }), source.driver)
    : t('plan.room', { count: headroom });
}

/** What else is worth knowing about an answer before acting on it. */
function caveats(place: ClusterPlace, option: PlanOption, request: PlanRequest): Note[] {
  const rule = option.rules.find((item) => item.effect === 'doubt');
  const max = option.maxWallHours;
  // Without a run time the longest queue leads, unless it has no room left.
  const longer =
    request.hours == null &&
    max != null &&
    place.own.some((other) => (other.maxWallHours ?? 0) > max);
  const sentences: (Note | false | null | undefined)[] = [
    longer && { text: inTerms(t('plan.why.longer'), option.source.driver) },
    option.contradiction && {
      text: contradictionText(option),
      raw: option.contradiction.reason,
    },
    rule && { text: t('plan.why.doubt', { count: rule.limit }) },
    option.scattered && { text: t('plan.why.scattered') },
    option.queuedForRoom == null && { text: t('plan.why.queueUnknown') },
    option.source.cluster_state === 'degraded' && { text: t('plan.why.degraded') },
  ];
  return sentences.filter((note): note is Note => !!note);
}

function Checked({ at }: { at: string | null | undefined }) {
  return at ? (
    <>
      {sentenceGap()}
      <span className="nowrap" title={dateTime(at)}>
        {t('plan.sampleTime', { time: relativeTime(at) })}
      </span>
    </>
  ) : null;
}

/** Said once, of the places an answer offers whose nodes do not say their free memory. */
function memoryNote({ request }: View, places: Place[]) {
  const unread = places.filter((place) => place.kind === 'machine' || place.memoryUnread);
  const names = [...new Set(unread.map((place) => place.name))];
  return request.memory && names.length ? t('plan.memory.unread', { places: listText(names) }) : '';
}

/** Why here, then what to do, for the one place to go. */
function StartAnswer({
  view,
  place,
  option,
  reader,
}: {
  view: View;
  place: ClusterPlace;
  option: PlanOption;
  reader: string;
}) {
  const { request } = view;
  const model = place.model;
  const cells = place.partial ? null : cellNodes(view.ctx, place, model);
  const queue = queueText(option);
  const known = caveats(place, option, request);
  return (
    <>
      <p className="meta">
        <span className="free-text">
          {place.free == null
            ? t('plan.free.unknown')
            : t(place.partial ? 'plan.free.part' : 'plan.free', {
                amount: amount(place.free, model),
              })}
        </span>
        {sentenceGap()}
        {joined([queue && t('plan.queue.sentence', { queue }), room(option, place)])}
        <Checked at={option.nodesObservedAt} />
      </p>
      <p className="meta">{joined([t('plan.unread'), memoryNote(view, [place])])}</p>
      {known.length > 0 && <Said className="meta" notes={known} />}
      {cells && (
        <div className="data-line plan-cells" style={cellScale([cells])}>
          <GpuCells
            small
            nodes={cells}
            label={t('plan.cells', { name: place.name, amount: amount(place.free!, model) })}
          />
          <CellsKey
            off={cells.some((node) => node.off > 0)}
            demand={cells.some((node) => node.demand! > 0)}
          />
        </div>
      )}
      <Steps main view={view} option={option} reader={reader} />
      <details className="plan-queues-all">
        <summary>{inTerms(t('plan.queues', { place: place.name }), option.source.driver)}</summary>
        <Queues view={view} place={place} said={{ key: option.key, notes: known }} />
      </details>
    </>
  );
}

function MachineCopy({
  view,
  place,
  primary,
}: {
  view: View;
  place: MachinePlace;
  primary?: boolean;
}) {
  const { instance, command, free } = place.machine;
  if (!command) return null;
  const partial = free < view.request.gpus;
  return (
    <button
      type="button"
      className={primary && !partial ? 'button primary' : 'button'}
      aria-label={t('plan.machineCopyFor', { name: instance.name })}
      onClick={() =>
        void view.ctx.copy(command, { kind: 'command', message: t('plan.machineCopied') })
      }
    >
      {partial
        ? t('plan.machineCopyPartial', { count: free, requested: view.request.gpus })
        : t('plan.machineCopy')}
    </button>
  );
}

function MachineCommand({
  view,
  place,
  primary,
}: {
  view: View;
  place: MachinePlace;
  primary?: boolean;
}) {
  const { instance, command } = place.machine;
  return command ? (
    <div className="command plan-command">
      <CommandText text={command} label={t('plan.machineCommandFor', { name: instance.name })} />
      <div className="plan-submit">
        <MachineCopy view={view} place={place} primary={primary} />
      </div>
    </div>
  ) : null;
}

/** From the program on the reader's own computer to one that runs there, also once logged out. */
function MachineSteps({
  view,
  place,
  primary,
}: {
  view: View;
  place: MachinePlace;
  primary?: boolean;
}) {
  const { instance, command, send } = place.machine;
  if (!command || !send) return null;
  const copied = (text: string) => (
    <Command
      text={text}
      label={t('common.copyValue', { value: text })}
      copy={() => void view.ctx.copy(text, { kind: 'command' })}
    />
  );
  return (
    <>
      <p className="plan-step">1. {t('plan.step.send', { cluster: instance.name })}</p>
      {copied(send)}
      <p className="plan-step">2. {t('plan.step.login', { cluster: instance.name })}</p>
      <MachineCommand view={view} place={place} primary={primary} />
      <p className="plan-step">3. {t('plan.step.start')}</p>
      {copied('nohup python train.py >> train.log 2>&1 &')}
      <p className="meta">{t('plan.step.running')}</p>
    </>
  );
}

function machineFree(place: MachinePlace, key: 'plan.free' | 'plan.row.free') {
  const { free, unknown } = place.machine;
  return t(unknown ? `${key}.part` : key, { amount: amount(free, place.model) });
}

/** What stands in the way, a sentence each. */
function blockerText(view: View, stop: Blocker) {
  const text = blocker(view, stop);
  return 'option' in stop ? inTerms(text, stop.option.source.driver) : text;
}

function blocker({ request }: View, stop: Blocker) {
  const model = request.gpuType;
  switch (stop.kind) {
    case 'model':
      return t('plan.stop.model', { model: gpuModel(model) });
    case 'capacity':
      return t('plan.stop.capacity', {
        place: stop.place.name,
        amount: amount(stop.count, stop.place.model || model),
      });
    case 'maximum':
      return t('plan.stop.maximum', {
        count: stop.count,
        qos: stop.option.qos ?? '',
        place: stop.place.name,
      });
    case 'jobLimit':
      return t('plan.stop.jobLimit', { place: stop.place.name, job: stop.waiting.name });
    case 'busy':
      return t('plan.stop.busy', { place: stop.place.name, amount: amount(stop.count, model) });
    case 'memory':
      return t(stop.place.state === 'memory' ? 'plan.stop.tooLarge' : 'plan.stop.memory', {
        place: stop.place.name,
        memory: request.memory,
      });
    case 'behind':
      return t(stop.count ? 'plan.stop.behind' : 'plan.stop.behindFull', {
        place: stop.place.name,
        count: stop.count,
      });
    case 'wall':
      return t('plan.stop.wall', {
        place: stop.option.source.name,
        qos: stop.option.qos ?? '',
        time: duration(stop.hours),
      });
    case 'held': {
      const { qos, used, limit, source } = stop.option;
      // Counted as Jobs counts them: an array's are tasks, the rest jobs.
      const tasks = stop.ahead.filter((job) => job.array_id);
      const jobs = stop.ahead.filter((job) => !job.array_id);
      const queued = joined([
        jobs.length === 1
          ? t('plan.stop.ahead.job', {
              job: jobs[0].name,
              amount: amount(jobs[0].gpu_count!, ''),
            })
          : jobs.length > 1 && t('plan.stop.ahead.jobs', { count: jobs.length }),
        tasks.length > 0 && t('plan.stop.ahead.tasks', { count: tasks.length }),
      ]);
      const facts = {
        place: stop.place.name,
        qos: qos ?? '',
        count: stop.count,
        held: used ?? t('status.unknown'),
        limit: limit ?? t('status.unknown'),
      };
      // The latest time the reader's jobs can still hold those GPUs, when every one says.
      const ends = stop.jobs.map((job) => {
        const left = timeLeft(job);
        const at = Date.parse(job.observed_at ?? source.last_success ?? '');
        return left && Number.isFinite(at) ? at + (left.limit - left.used) * 1000 : null;
      });
      if (stop.refills || !ends.length || ends.some((end) => end == null))
        return joined([t('plan.stop.held', facts), queued]);
      const time = dateTime(new Date(Math.max(...(ends as number[]))).toISOString());
      return joined([
        stop.jobs.length === 1
          ? t('plan.stop.held.job', { ...facts, job: stop.jobs[0].name, time })
          : t('plan.stop.held.jobs', { ...facts, time }),
        queued,
      ]);
    }
  }
}

/** One cluster, one line: what stands in the way there, and what would change it. */
function Reason({ view, place, stops }: { view: View; place: Place; stops: Blocker[] }) {
  const { ctx, request } = view;
  // A login that does not answer says why in the words every page uses, with the way to a fix.
  if (place.kind === 'cluster' && place.state === 'offline')
    return (
      <p>
        {causeText(place.source, place.name, ctx.nodes)}
        {' · '}
        <a
          className="link"
          href={routeHash('sources', place.key)}
          aria-label={t('clusters.fixName', { name: place.name })}
        >
          {t('clusters.fix')}
        </a>
      </p>
    );
  const [first, held] = stops;
  // Of too many GPUs for the queues and for the cluster, the lower figure is the one reason.
  const told =
    first?.kind === 'maximum' && held?.kind === 'capacity'
      ? [held.count < first.count ? held : first]
      : stops;
  let why: string;
  // Both limits are filled by the reader's own jobs: one sentence says when the request fits.
  if (first?.kind === 'jobLimit' && held?.kind === 'held') {
    const { qos, used, limit, source } = held.option;
    const facts = {
      qos: qos ?? '',
      held: used ?? t('status.unknown'),
      limit: limit ?? t('status.unknown'),
      gpus: request.gpus,
    };
    why = inTerms(t('plan.stop.both', facts), source.driver);
  } else
    why = told.length
      ? joined(told.map((stop) => blockerText(view, stop)))
      : place.kind === 'machine' && place.state === 'full' && place.machine.free
        ? machineFree(place, 'plan.row.free')
        : words(place, request).filter(Boolean).at(-1)!;
  return <p>{t('plan.at', { place: place.name, why })}</p>;
}

/** A choice's button, what it gets, and the change to the request it makes. */
function choice(
  view: View,
  next: Exclude<Alternative, { kind: 'wait' }>,
): { button: string; text: string; values: Record<string, string>; what?: string } {
  const place = next.place.name;
  const room = (sure: boolean) => t(sure ? 'plan.alt.room' : 'plan.alt.room.maybe', { place });
  // A queued job stays as it is: say what the second one would lose.
  const again = (sure: boolean, time: string) =>
    view.job
      ? t(sure ? 'plan.alt.hours.again' : 'plan.alt.hours.again.maybe', { place, time })
      : room(sure);
  switch (next.kind) {
    case 'gpus':
      return {
        button: t('plan.alt.gpus.button', { count: next.count }),
        text: room(next.sure),
        values: { gpus: String(next.count) },
      };
    case 'most': {
      const { form, ...when } = next.at == null ? { form: '' as const } : momentOf(next.at);
      return {
        button: next.hours
          ? t('plan.alt.both.button', { count: next.count, time: duration(next.hours) })
          : t('plan.alt.gpus.button', { count: next.count }),
        what: amount(next.count, ''),
        text:
          next.at == null
            ? t('plan.alt.most', { place })
            : t(`plan.alt.most.at${form}`, { place, ...when }),
        values: {
          gpus: String(next.count),
          ...(next.hours && { hours: hoursText(next.hours) }),
        },
      };
    }
    case 'hours': {
      const time = duration(next.hours);
      return {
        button: t('plan.alt.hours.button', { time }),
        text: again(next.sure, time),
        values: { hours: hoursText(next.hours) },
      };
    }
    case 'both': {
      const time = duration(next.hours);
      return {
        button: t('plan.alt.both.button', { count: next.count, time }),
        text: again(next.sure, time),
        values: { gpus: String(next.count), hours: hoursText(next.hours) },
      };
    }
    case 'untimed':
      return {
        button: t('plan.alt.untimed.button'),
        text: t('plan.alt.untimed', { place }),
        values: { hours: '' },
      };
    case 'model':
      return {
        button: t('plan.alt.model.button', { model: gpuModel(next.model) }),
        text: t('plan.alt.model', { place, amount: amount(next.free ?? '', next.model) }),
        values: { model: next.model },
      };
  }
}

/** What would work instead, each one click; then how to wait for the request as it is. */
function Alternatives({
  view,
  list,
  reader,
  waiting,
  change,
}: {
  view: View;
  list: Alternative[];
  reader: string;
  /** The queued job the request came from. */
  waiting?: Job;
  change: (values: Record<string, string>) => void;
}) {
  const some = list.filter((item) => item.kind !== 'wait');
  // What a wait would get stands as a sentence beside what starts now, not as a button.
  const later = some.length > 1 ? some.find((item) => item.kind === 'most') : undefined;
  const changes = some.filter((item) => item !== later);
  const wait = list.find((item) => item.kind === 'wait');
  const most = later && choice(view, later);
  return (
    <>
      {changes.length > 0 && (
        <ul className="plan-choices">
          {changes.map((next, index) => {
            const { button, text, values } = choice(view, next);
            return (
              <li key={next.kind}>
                <button
                  type="button"
                  className={index ? 'button' : 'button primary'}
                  onClick={() => change(values)}
                >
                  {button}
                </button>
                <span className="meta">{text}</span>
              </li>
            );
          })}
        </ul>
      )}
      {most && (
        <p>
          {t(changes.length ? 'plan.alt.later' : 'plan.alt.waitFor', {
            what: most.what,
            when: most.text,
          })}
        </p>
      )}
      {waiting && list.length > 0 && <p className="meta">{t('plan.second')}</p>}
      {wait && (
        // With nothing else to choose, the command to wait with is what the page is for.
        <details className="plan-wait" open={!changes.length}>
          <summary>
            {inTerms(
              t('plan.alt.wait', { place: wait.place.name, qos: wait.option.qos ?? '' }),
              wait.option.source.driver,
            )}
          </summary>
          <Steps main={!changes.length} view={view} option={wait.option} reader={reader} queued />
        </details>
      )}
    </>
  );
}

function headline(answer: Answer, view: View, waiting: boolean) {
  if (answer.kind === 'start')
    return t(answer.option.verdict === 'likely' ? 'plan.head.now' : 'plan.head.maybe', {
      place: answer.place.name,
    });
  if (answer.kind === 'machine') return t('plan.head.machine', { place: answer.place.name });
  const { gpus, gpuType, hours } = view.request;
  if (answer.why === 'nothing')
    return t(waiting ? 'plan.head.nothingElse' : 'plan.head.nothing', {
      what: amount(gpus, gpuType),
    });
  if (answer.why === 'wall')
    return t('plan.head.wall', { what: amount(gpus, gpuType), time: duration(hours ?? 0) });
  return t(`plan.head.${answer.why}`);
}

/** The one sentence, why, and what to type; or why nothing takes it and what would. */
function AnswerCard({
  view,
  answer,
  places,
  reader,
  waiting,
  waitingJob,
  same,
  change,
}: {
  view: View;
  /** Undefined when the waiting job can only be helped by changing its own settings. */
  answer: Answer | undefined;
  places: Place[];
  reader: string;
  waiting?: string;
  waitingJob?: Job;
  /** The request is still what that job asks for. */
  same: boolean;
  change: (values: Record<string, string>) => void;
}) {
  const start = answer && answer.kind !== 'none';
  const expected = same && waitingJob && expectedStart(waitingJob);
  const title = useRef<HTMLHeadingElement>(null);
  function go(values: Record<string, string>) {
    change(values);
    // The button goes with the old answer: leave the keyboard on the new one.
    title.current?.focus();
  }
  const offered =
    answer?.kind === 'none'
      ? memoryNote(
          view,
          answer.alternatives.map((item) => item.place),
        )
      : '';
  // "Nothing has it" is only as good as what could be looked at.
  const said = answer?.kind === 'none' ? answer.reasons : [];
  const unchecked = places
    .filter((place) => unchecks(place.state) && !said.some((item) => item.place === place))
    .map((place) => place.name);
  return (
    <section className={`panel plan-answer${start ? ' plan-best' : ''}`}>
      <h2 className="figure" aria-live="polite" tabIndex={-1} ref={title}>
        {answer ? headline(answer, view, same) : t('plan.head.blocked')}
      </h2>
      {/* What stands in the way, below, is why the job waits too: it is said once. */}
      {!(answer?.kind === 'none' && answer.blockers.length) && waiting && (
        <p>{joined([waiting, start && t('plan.second')])}</p>
      )}
      {!answer && <p>{t('plan.answer.blocked')}</p>}
      {answer?.kind === 'start' && (
        <StartAnswer view={view} place={answer.place} option={answer.option} reader={reader} />
      )}
      {answer?.kind === 'machine' && (
        <>
          <p className="meta">
            <span className="free-text">{machineFree(answer.place, 'plan.free')}</span>
            {sentenceGap()}
            {joined([
              t('plan.machineNoQueue'),
              machineCost(view, answer.place),
              memoryNote(view, [answer.place]),
            ])}
            <Checked at={answer.place.machine.instance.gpus_observed_at} />
          </p>
          <MachineSteps view={view} place={answer.place} primary />
          <MachineMore view={view} place={answer.place} />
        </>
      )}
      {answer?.kind === 'none' && (
        <>
          {answer.why === 'silent' && (
            <p>
              {t('plan.silent')}
              {sentenceGap()}
              <a className="link" href={routeHash('sources')}>
                {t('plan.silent.fix')}
              </a>
            </p>
          )}
          {answer.why === 'waiting' && <p>{t('plan.firstUpdate')}</p>}
          {said.map(({ place, stops }) => (
            <Reason key={`${place.kind}:${place.key}`} view={view} place={place} stops={stops} />
          ))}
          {/* No place has the model: that is said once, for all of them. */}
          {!said.length && answer.blockers.length > 0 && (
            <p>{joined(answer.blockers.map((stop) => blockerText(view, stop)))}</p>
          )}
          {answer.blockers.length > 0 && expected && (
            <p>{t('plan.answer.expected', { when: relativeStart(expected) })}</p>
          )}
          <Alternatives
            // A new request starts with its commands folded again.
            key={JSON.stringify(view.request)}
            view={view}
            list={answer.alternatives}
            reader={reader}
            waiting={waitingJob}
            change={go}
          />
          {offered && <p className="meta">{offered}</p>}
          {unchecked.length > 0 && answer.why !== 'silent' && answer.why !== 'waiting' && (
            <p className="meta">{t('plan.unsure', { places: listText(unchecked) })}</p>
          )}
        </>
      )}
    </section>
  );
}

/** A sentence about a queue; `raw` is the scheduler's own word for it, kept on hover. */
type Note = { text: string; raw?: string };

/** What there is to say about a queue beyond its figures, a sentence each. */
function queueNotes({ ctx, request }: View, option: PlanOption): Note[] {
  const plain = (text: string): Note => ({ text });
  const reasons = option.reasons?.join(', ');
  const behind = option.verdict === 'behind';
  return [
    ...explain(option, request, ctx.data.summary.sources[option.source.id].nodes).map(
      (text, index) =>
        text === contradictionText(option)
          ? { text, raw: option.contradiction!.reason }
          : { text, raw: behind && index === 0 ? reasons : undefined },
    ),
    ...(option.access === 'unknown' ? [plain(t('plan.accessNote'))] : []),
    // Said already where these jobs take the room, or the one that disagrees with the figures.
    ...(option.queuedGpus && !option.contradiction && !behind
      ? [{ text: t('plan.queuedThere', { amount: amount(option.queuedGpus, '') }), raw: reasons }]
      : []),
  ];
}

/** What every one of several rows says is said once, not on each. */
function shared(notes: Note[][]) {
  return notes.length > 1
    ? notes[0].filter((note) => notes.every((list) => list.some((n) => n.text === note.text)))
    : [];
}

function Said({ notes, className }: { notes: Note[]; className?: string }) {
  return (
    <p className={className}>
      {notes.map((note, index) => (
        <Fragment key={note.text}>
          {index > 0 && sentenceGap()}
          <span title={note.raw}>{note.text}</span>
        </Fragment>
      ))}
    </p>
  );
}

/** The notes not already said for more rows than this. */
const without = (notes: Note[], said: Note[]) =>
  notes.filter((note) => !said.some((other) => other.text === note.text));

function similarWaits({ ctx, request }: View, option: PlanOption) {
  const history = ctx.data.wait_history?.[option.source.id];
  return (
    history?.status === 'available' &&
    history.buckets.some(
      (bucket) =>
        bucket.qos === option.qos &&
        request.gpus >= bucket.gpu_min &&
        request.gpus <= bucket.gpu_max &&
        bucket.samples >= 8,
    )
  );
}

/**
 * Queues with their limits, in the same order everywhere. `said` is what the answer above already
 * says about one of them.
 */
function QueueTable({
  view,
  options,
  reader,
  said,
}: {
  view: View;
  options: PlanOption[];
  reader: string;
  said?: { key: string; notes: Note[] };
}) {
  const [shown, setShown] = useState('');
  const id = useId();
  const sorted = [...options].sort(shortest);
  const driver = sorted[0]?.source.driver ?? '';
  // Another login's limits are its owner's: its figures stand without advice.
  const login = sorted[0]?.source.username;
  const other = login !== reader;
  const notes = new Map(
    sorted.map((option) => [option.key, other ? [] : queueNotes(view, option)]),
  );
  const everywhere = shared([...notes.values()]);
  const waits = view.ctx.data.wait_history;
  // What else there is to say of a queue stands under the table, so that its rows stay together.
  const about = sorted.flatMap((option) => {
    const { key } = option;
    const own = without(notes.get(key)!, [...everywhere, ...(said?.key === key ? said.notes : [])]);
    const here = jobWaitsHere(view.job, option);
    // Waits are the reader's own: another login's say nothing about them.
    const similar = !other && similarWaits(view, option);
    return here || own.length > 0 || similar ? [{ option, own, here, similar }] : [];
  });
  const similar = about.filter((item) => item.similar);
  const use = other ? t('plan.col.use.of', { name: login }) : t('plan.col.use');
  return (
    <>
      <div className="table-wrap">
        <table className="table plan-queues" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader">
                {t(driver === 'slurm' ? 'plan.col.qos' : 'plan.col.queue')}
              </th>
              <th role="columnheader">{t('plan.col.wall')}</th>
              <th role="columnheader">{use}</th>
              <th role="columnheader">{t('plan.col.verdict')}</th>
              <th role="columnheader">
                <span className="sr-only">{t('plan.command')}</span>
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {sorted.map((option) => {
              const { key, qos, maxWallHours: max } = option;
              const open = shown === key;
              return (
                <Fragment key={key}>
                  <tr role="row">
                    <td role="cell">{qos || t('status.unknown')}</td>
                    <td role="cell" data-label={t('plan.col.wall')}>
                      {max == null
                        ? t('status.unknown')
                        : max === Infinity
                          ? t('plan.noLimit')
                          : duration(max)}
                    </td>
                    <td role="cell" data-label={use}>
                      {usage(option)}
                    </td>
                    <td
                      role="cell"
                      data-label={t('plan.col.verdict')}
                      className={`plan-verdict ${tone(option)}`}
                    >
                      {verdictText(option, view.request, reader)}
                    </td>
                    <td role="cell">
                      {view.submission(option) && (
                        <button
                          type="button"
                          className="link plan-show"
                          aria-label={t('plan.command.for', { name: optionName(option) })}
                          aria-expanded={open}
                          aria-controls={`${id}${key}`}
                          onClick={() => setShown(open ? '' : key)}
                        >
                          {t('plan.command')}
                        </button>
                      )}
                    </td>
                  </tr>
                  {open && (
                    <tr className="note-row" role="row">
                      <td colSpan={5} role="cell" id={`${id}${key}`}>
                        <Steps view={view} option={option} reader={reader} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {everywhere.length > 0 && <Said className="meta" notes={everywhere} />}
      {about.map(({ option: { key, qos, source }, own, here, similar }) => (
        <div key={key} className="plan-about">
          {sorted.length > 1 && qos && <p className="meta">{t('plan.queue.about', { qos })}</p>}
          {here && <p>{t('plan.waitsHere')}</p>}
          {own.length > 0 && <Said className="meta" notes={own} />}
          {similar && (
            <WaitHistory compact history={waits?.[source.id]} qos={qos} gpus={view.request.gpus} />
          )}
        </div>
      ))}
      {similar.length > 0 && (
        <WaitHistoryNote
          histories={[...new Set(similar.map(({ option }) => waits?.[option.source.id]))]}
          relative
        />
      )}
    </>
  );
}

/** The reader's queues at a place; other people's logins stay folded, and are never counted. */
function Queues({
  view,
  place,
  said,
}: {
  view: View;
  place: ClusterPlace;
  said?: { key: string; notes: Note[] };
}) {
  const { own, others } = place;
  const reader = place.source.username;
  const logins = [...new Set(others.map((option) => option.source.username))];
  return (
    <>
      <QueueTable view={view} options={own} reader={reader} said={said} />
      {!!place.best?.onDemandGpus && (
        <p className="meta">{t('plan.why.onDemand', { count: place.best.onDemandGpus })}</p>
      )}
      {logins.length > 0 && (
        <details className="plan-queues-all">
          <summary>{t('plan.logins', { names: listText(logins) })}</summary>
          <p className="meta">{t('plan.logins.rule')}</p>
          {logins.map((login) => {
            const theirs = others.filter((option) => option.source.username === login);
            const known = theirs.some(
              (option) => option.maxWallHours != null || option.limit != null,
            );
            return (
              <Fragment key={login}>
                {logins.length > 1 && <h4>{login}</h4>}
                {known ? (
                  <QueueTable view={view} options={theirs} reader={reader} />
                ) : (
                  <p className="meta">
                    {t('plan.logins.unknown', {
                      queues: listText(theirs.map((option) => option.qos || t('status.unknown'))),
                    })}
                  </p>
                )}
              </Fragment>
            );
          })}
        </details>
      )}
    </>
  );
}

/** "8 of 16": what the login holds against what the queue lets it hold. */
function usage({ used, limit }: PlanOption) {
  if (used == null && limit == null) return t('status.unknown');
  const held = used ?? t('status.unknown');
  if (limit === Infinity) return t('plan.use.noLimit', { used: held });
  return t('plan.use', { used: held, limit: limit ?? t('status.unknown') });
}

/** What the time asked for costs there, when a time was given. */
function machineCost({ request }: View, { machine: { instance } }: MachinePlace) {
  if (request.hours == null || request.hours <= 0) return '';
  return instance.hourly_cost != null && instance.currency
    ? t('plan.machineCost', {
        hours: request.hours,
        amount: money(instance.hourly_cost * request.hours, instance.currency),
      })
    : t('plan.machineNoPrice');
}

/** GPUs the last reading did not cover, and the way to the machine's own view. */
function MachineMore({ view, place }: { view: View; place: MachinePlace }) {
  const { instance, unknown } = place.machine;
  return (
    <>
      {unknown > 0 && <p className="meta">{t('plan.machineUnknown', { count: unknown })}</p>}
      <button type="button" className="link" onClick={() => view.ctx.openInstance(instance)}>
        {t('plan.machineOpen', { name: instance.name })}
      </button>
    </>
  );
}

function MachineFacts({ view, place }: { view: View; place: MachinePlace }) {
  const { free, total, unknown } = place.machine;
  const cost = machineCost(view, place);
  return (
    <>
      <p>{t(unknown ? 'plan.machineFree.part' : 'plan.machineFree', { free, total })}</p>
      {cost && <p className="meta">{cost}</p>}
      <MachineMore view={view} place={place} />
    </>
  );
}

/** One row: what it has for this request, and whether it takes it. */
function words(place: Place, request: PlanRequest, nodes?: CollectionNode[]): [string, string] {
  const lacks = () =>
    place.models.length && request.gpuType
      ? t('plan.row.noModel', {
          model: gpuModel(request.gpuType),
          has: listText(place.models.map(gpuModel)),
        })
      : t('plan.verdict.noGpus');
  if (place.kind === 'machine') {
    if (place.state === 'model') return [lacks(), ''];
    const free =
      !place.machine.free && place.machine.unknown
        ? t('plan.row.freeUnknown')
        : machineFree(place, 'plan.row.free');
    if (place.state === 'limit') return [free, t('plan.row.total', { count: place.machine.total })];
    // Idle by its GPU use, yet taken: a program that does nothing still holds the memory.
    if (place.state === 'full' && place.machine.instance.low_use?.state === 'low')
      return [t('plan.row.held'), t('cloud.held')];
    const verdict = place.state === 'now' ? 'likely' : place.state === 'full' ? 'busy' : 'unknown';
    return [
      `${free} · ${t('plan.row.noQueue')}`,
      verdict === 'busy'
        ? busyText(request)
        : verdict === 'unknown'
          ? t('plan.row.unsure', { count: request.gpus })
          : t(`plan.verdict.${verdict}`),
    ];
  }
  const { state, best, source } = place;
  if (state === 'model') return [lacks(), ''];
  if (state === 'down') return [t('plan.verdict.unavailable'), ''];
  if (state === 'denied') return [t('plan.verdict.denied'), ''];
  if (state === 'offline') return [causeText(source, place.name, nodes), ''];
  if (state === 'waiting') return [t('plan.row.waiting'), ''];
  if (state === 'stale')
    return [
      t('plan.row.stale', {
        time: spanOf((Date.now() - Date.parse(source.last_success!)) / 1000),
      }),
      '',
    ];
  const free =
    place.free == null
      ? t('plan.row.freeUnknown')
      : t(place.partial ? 'plan.row.free.part' : 'plan.row.free', {
          amount: amount(place.free, place.model),
        });
  const what = [free, best && queueText(best)].filter(Boolean).join(' · ');
  // Said at every size: no count of GPUs gets a job started there.
  if (state === 'limit' && best?.jobLimit) return [what, t('overview.may.jobs')];
  if (state === 'limit' && best?.headroom != null && !best.rule)
    return [what, t('plan.row.limit', { count: best.headroom })];
  if (state === 'wall' && best?.maxWallHours != null)
    return [what, t('plan.row.wall', { time: duration(best.maxWallHours) })];
  return [what, best ? verdictText(best, request) : t('plan.verdict.unknown')];
}

function PlaceRow({ view, place }: { view: View; place: Place }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { ctx, request } = view;
  const [what, state] = words(place, request, ctx.nodes);
  // Without the service, what a place would do now is not known.
  const verdict = ctx.disconnected ? '' : state;
  const colour =
    place.state === 'now'
      ? 'ok'
      : place.kind === 'cluster' && place.best
        ? tone(place.best)
        : place.state === 'full'
          ? 'wait'
          : '';
  const silent = ['offline', 'stale', 'waiting'].includes(place.state);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <li className={takes(place.state) ? 'plan-place' : 'plan-place quiet'}>
      <div className="item">
        <button
          type="button"
          className="item-open"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <span className="item-name">
            <strong>{place.name}</strong>
          </span>
          <span className="item-what">{what}</span>
          <span className="item-end">
            <span className={`plan-state ${colour}`}>{verdict}</span>
            <Chevron size={16} aria-hidden="true" />
          </span>
        </button>
      </div>
      <div id={id} className="plan-detail" hidden={!open}>
        {place.kind === 'machine' ? (
          <div className="plan-machine">
            <MachineFacts view={view} place={place} />
            <MachineSteps view={view} place={place} />
          </div>
        ) : (
          <>
            {silent && (
              <p>
                <a className="link" href={routeHash('sources', place.key)}>
                  {t('plan.row.fix', { name: place.name })}
                </a>
              </p>
            )}
            {takes(place.state) && place.best && (
              <Steps view={view} option={place.best} reader={place.source.username} />
            )}
            {/* A login that reported no queue at all has no limits to show. */}
            {(!silent || [...place.own, ...place.others].some((option) => option.qos)) && (
              <Queues view={view} place={place} />
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** How the answer is chosen, and what its figures leave out. */
function How({ view: { request }, places }: { view: View; places: Place[] }) {
  return (
    <details className="panel plan-how">
      <summary>{t('plan.how')}</summary>
      <p>
        {joined([
          request.hours == null
            ? t('plan.how.rule')
            : t('plan.how.rule.timed', { time: duration(request.hours) }),
          places.some((place) => place.kind === 'cluster') && t('plan.how.queue'),
          places.some((place) => place.kind === 'machine') && t('plan.machineHow'),
          !!request.memory && t('plan.how.memory', { memory: request.memory }),
        ])}
      </p>
    </details>
  );
}

/** "I need [4] [H100] for [24] hours.": the request as one sentence with fields in it. */
function Sentence({
  gpus,
  model,
  hours,
  models,
  invalid,
  change,
}: {
  /** As typed: the fields never put another number in place of the reader's. */
  gpus: string;
  model: string;
  hours: string;
  models: string[];
  invalid: { gpus: boolean; hours: boolean };
  change: (values: Record<string, string>) => void;
}) {
  // A count being retyped is empty for a moment; it is judged on leaving the field or Enter.
  // Kept against the count it was emptied from, so another count (Back, a preset) shows at once.
  const [emptiedFrom, setEmptiedFrom] = useState<string | null>(null);
  const emptied = emptiedFrom === gpus;
  // "12:00" or "2 days" is read back, so that nobody takes it for something else.
  const readAs = !invalid.hours && !/^[\d.]*$/.test(hours) ? readHours(hours) : null;
  // A time with its own unit or marks is not followed by "hours".
  const ownUnit = !/^[\d.,]*$/.test(hours);
  // Wide enough for what is typed, or for the placeholder; a Chinese character takes two.
  const width = (text: string) => ({
    '--chars': [...text].reduce((sum, char) => sum + (char > '\u2e80' ? 2 : 1), 0),
  });
  const field = (name: 'gpus' | 'hours', value: string) => ({
    // A number field would drop what it cannot read: the text stays as typed.
    type: 'text',
    value,
    // A run time may be typed as 12:00 or 1-12, which a phone's number pad does not have.
    inputMode: name === 'gpus' ? ('numeric' as const) : undefined,
    style: width(value || (name === 'hours' ? t('plan.anyRuntime') : '')) as React.CSSProperties,
    'aria-invalid': invalid[name] || undefined,
    'aria-describedby': invalid[name]
      ? `plan-invalid-${name}`
      : name === 'hours' && readAs
        ? 'plan-read'
        : undefined,
    onBlur: () => setEmptiedFrom(null),
    // Typing replaces the number: 8 after a click on 1 asks for 8, not 81.
    onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.target.select(),
    onMouseDown: (event: React.MouseEvent<HTMLInputElement>) => {
      // The browser would put the cursor inside the number after that.
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.select();
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === 'Enter') setEmptiedFrom(null);
      // The count steps as a number field does.
      const step = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
      const next = Number(gpus) + step;
      if (name === 'gpus' && step && next >= 1 && next <= 1024) {
        event.preventDefault();
        change({ gpus: String(next) });
      }
    },
  });
  const fields: Record<string, ReactNode> = {
    '{gpus}': (
      <input
        key="gpus"
        {...field('gpus', emptied ? '' : gpus)}
        aria-label={t('plan.gpus')}
        onChange={(event) => {
          setEmptiedFrom(event.target.value ? null : gpus);
          if (event.target.value) change({ gpus: event.target.value });
        }}
      />
    ),
    '{model}': (
      <select
        key="model"
        value={model}
        aria-label={t('plan.model')}
        onChange={(event) => change({ model: event.target.value })}
      >
        <option value="">{t('plan.anyModel', { count: Number(gpus) })}</option>
        {(model && !models.includes(model) ? [model, ...models] : models).map((name) => (
          <option key={name} value={name}>
            {gpuModel(name)}
          </option>
        ))}
      </select>
    ),
    '{hours}': (
      <input
        key="hours"
        {...field('hours', hours)}
        placeholder={t('plan.anyRuntime')}
        aria-label={t('plan.runtime')}
        onChange={(event) => change({ hours: event.target.value })}
      />
    ),
  };
  return (
    <>
      <form className="plan-form" onSubmit={(event) => event.preventDefault()}>
        {/* Two clauses, so a narrow screen breaks the sentence between them. */}
        {(
          [
            'plan.sentence.what',
            !hours ? 'plan.sentence.anyTime' : ownUnit ? 'plan.sentence.own' : 'plan.sentence.time',
          ] as const
        ).map((key, clause) => (
          <span key={clause}>
            {t(key)
              .split(/(\{\w+\})/)
              .map(
                (part) => fields[part] ?? (part.trim() && <span key={part}>{part.trim()}</span>),
              )}
          </span>
        ))}
      </form>
      {readAs != null && (
        <p id="plan-read" className="meta" role="status">
          {t('plan.hours.read', { time: toTheMinute(readAs) })}
        </p>
      )}
      {(['gpus', 'hours'] as const).map(
        (name) =>
          invalid[name] && (
            <p key={name} id={`plan-invalid-${name}`} className="plan-invalid" role="status">
              {t(`plan.invalid.${name}`)}
            </p>
          ),
      )}
    </>
  );
}

/** "1 d 12 h", "12 h 20 min": to the minute, as the command asks for it. */
function toTheMinute(hours: number) {
  const minutes = Math.max(1, Math.round(hours * 60));
  return (
    [
      ['cost.duration.days', Math.floor(minutes / 1440)],
      ['cost.duration.hours', Math.floor(minutes / 60) % 24],
      ['cost.duration.minutes', minutes % 60],
    ] as const
  )
    .filter(([, count]) => count)
    .map(([key, count]) => t(key, { count }))
    .join(' ');
}

/** The run time the first question starts with. */
const USUAL_HOURS = '8';

/** What makes a request: its numbers, and the job it is for with all that this job needs. */
const REQUEST = ['gpus', 'model', 'hours', 'from', 'record', 'name', 'filters', 'memory', 'tasks'];

/** The question asked last in this tab, for whoever comes back by the menu. */
function lastAsked(demo: boolean, question?: Record<string, string>) {
  const key = `computedeck.plan${demo ? '.demo' : ''}`;
  try {
    if (question) window.sessionStorage.setItem(key, new URLSearchParams(question).toString());
    return Object.fromEntries(new URLSearchParams(window.sessionStorage.getItem(key) ?? ''));
  } catch {
    return {};
  }
}

export function PlanPage({ ctx }: { ctx: Ctx }) {
  // Machine eligibility expires with sample age even when no collection arrives.
  useClock();
  const { data } = ctx;
  const [from] = useRouteParam('from');
  const [fromName] = useRouteParam('name');
  const [filters] = useRouteParam('filters');
  const [record] = useRouteParam('record');
  // A requeued job can have the same scheduler ID as a recent failure.
  const live = record === 'failure' ? undefined : data.jobs.find((job) => job.id === from);
  const fromJob =
    live ?? (record === 'job' ? undefined : data.recent_failures?.find((job) => job.id === from));
  const preset = fromJob ? jobPlanRequest(fromJob, data.nodes) : null;
  const [requestedGpus] = useRouteParam('gpus');
  const [format, setFormat] = useState<SubmitFormat>(() => {
    try {
      const stored = localStorage.getItem('computedeck.submitFormat');
      return stored === 'header' || stored === 'line' ? stored : 'command';
    } catch {
      return 'command';
    }
  });
  const presets = planPresets(data);
  const [requestedModel] = useRouteParam('model');
  // "L4" in an address is the "NVIDIA L4" of the list.
  const gpuType =
    (requestedModel &&
      gpuModels(data.nodes, data.instances).find((name) => sameModel(name, requestedModel))) ||
    requestedModel ||
    (!requestedGpus ? (preset?.gpuType ?? '') : '');
  const [hours] = useRouteParam('hours');
  // What the job asked for and where its script lies, read as its panel reads them.
  const evidence = useEvidence(fromJob, ctx.demo);
  const driver = data.sources.find((source) => source.id === fromJob?.source_id)?.driver ?? '';
  const stale =
    !!ctx.disconnected ||
    (!!fromJob && data.summary.jobs.missing_source_ids.includes(fromJob.source_id));
  useReadOnOpen(
    () => void evidence.read(),
    driver === 'slurm' &&
      (ctx.demo || !ctx.readOnly) &&
      (!stale || (!!fromJob && !!failureExplanation(fromJob, driver))),
    fromJob ? `${fromJob.source_id} ${fromJob.id} ${fromJob.state}` : '',
  );
  const unread = !!evidence.busy && !evidence.data && !evidence.error;
  const [asked] = useRouteParam('memory');
  const given = Number(asked) > 0 && Number(asked) <= 1e5 ? Math.ceil(Number(asked)) : 0;
  const memory = given || (fromJob && planMemory(fromJob, evidence.data)) || null;
  const [askedTasks] = useRouteParam('tasks');
  // Of an array, the command runs the tasks the link named, else the job itself.
  const tasks = fromJob?.array_id
    ? readRanges(askedTasks)
      ? askedTasks
      : taskRanges([fromJob.array_index])
    : null;
  const ranges = (tasks && readRanges(tasks)) || [];
  const named = !tasks
    ? [fromJob ?? []].flat()
    : [...data.jobs, ...(data.recent_failures ?? [])].filter(
        (job) =>
          job.cluster_id === fromJob!.cluster_id &&
          job.array_id === fromJob!.array_id &&
          ranges.some(([from, to]) => +job.array_index! >= from && +job.array_index! <= to),
      );
  const repeat: Repeat | undefined = fromJob && {
    job: fromJob,
    tasks,
    exclude: excludeLost(named.filter((job) => causeKind(job, driver) === 'node')),
    megabytes: causeKind(fromJob, driver) === 'memory' ? null : evidence.data?.memory?.requested_mb,
    folder: evidence.data?.folder,
    script: evidence.data?.script,
  };
  // A job's own script is not written anew.
  const shown = repeat?.script && format === 'header' ? 'command' : format;
  // What was typed stays in the fields and the address, whether or not it can be read.
  const gpus = requestedGpus || String(preset?.gpus ?? 1);
  const digits = gpus.normalize('NFKC').trim();
  const count = /^\d+$/.test(digits) ? Number(digits) : 0;
  const time = readHours(hours);
  const invalid = {
    gpus: !(count >= 1 && count <= 1024),
    hours: !!hours.trim() && !(time! > 0),
  };
  const valid = !invalid.gpus && !invalid.hours;
  const request: PlanRequest = {
    gpus: invalid.gpus ? 1 : count,
    gpuType,
    hours: invalid.hours ? null : time,
    memory,
    // As many CPU cores for each GPU as the job had, where one task had them.
    cpus:
      evidence.data?.cpus && fromJob?.cpu_count && fromJob.gpu_count
        ? Math.ceil((fromJob.cpu_count / fromJob.gpu_count) * (invalid.gpus ? 1 : count))
        : null,
  };
  /** The button whose job this still asks for, as that job did. */
  const pressed = presets.find(
    (job) =>
      job === fromJob &&
      count === preset?.gpus &&
      gpuType === preset.gpuType &&
      (!askedTasks || askedTasks === job.array_index),
  );
  // Resolve from-only links once; explicit inputs then survive polling and job expiry.
  useEffect(() => {
    if (fromJob && !requestedGpus) {
      setRouteParams({
        gpus,
        model: gpuType,
        hours: hours || (preset?.hours == null ? null : hoursText(preset.hours)),
      });
    }
  }, [fromJob, requestedGpus, gpus, gpuType, hours, preset?.hours]);
  const hash = useHash();
  useEffect(() => {
    const params = routeParams(hash);
    if (params.get('gpus'))
      lastAsked(
        ctx.demo,
        Object.fromEntries(REQUEST.map((name) => [name, params.get(name) ?? ''])),
      );
  }, [ctx.demo, hash]);
  // An address without a question brings back the last one. The first has a run time already:
  // without one the queue for the longest jobs would be the answer. Where no queue says how long
  // a job may run, a time nobody asked for would only make every answer unknown.
  const [bare] = useState(!from && !requestedGpus && !hours);
  const timed = ctx.data.sources.some(({ qos }) =>
    qos?.some(({ limits }) => wallHours(limits?.MaxWallPJ) != null),
  );
  useEffect(() => {
    const last = { ...(timed && { hours: USUAL_HOURS }), ...lastAsked(ctx.demo) };
    if (bare) setRouteParams(requestedModel ? { hours: last.hours ?? null } : last);
    // Pressed again, the page's own link in the menu has no question either: the request stays.
    const again = ({ isTrusted }: Event) => {
      if (isTrusted && !routeParams().toString())
        setRouteParams({ ...last, ...lastAsked(ctx.demo) });
    };
    window.addEventListener('hashchange', again);
    return () => window.removeEventListener('hashchange', again);
  }, [bare, ctx.demo]); // eslint-disable-line react-hooks/exhaustive-deps
  /** `push` for a button's change, so Back brings the request before it. */
  function changeRequest(values: Record<string, string | null>, push = false) {
    setRouteParams({ model: gpuType, hours, gpus, ...values }, push);
  }
  function changeFormat(value: SubmitFormat) {
    setFormat(value);
    try {
      localStorage.setItem('computedeck.submitFormat', value);
    } catch {
      // Copying still works when browser storage is unavailable.
    }
  }

  // A job still queued is compared with the other places, not offered its own queue again.
  const waiting = live && PENDING_STATES.includes(live.state.toUpperCase()) ? live : undefined;
  const reader = readerName(data, fromJob);
  const context: PlanContext = {
    data,
    request,
    name: (cluster) => groupLabel(ctx.groups, cluster),
    reader,
    nodes: ctx.nodes,
    job: stillAsked(waiting, request),
  };
  const places = buildPlaces(context);
  const waitingSource = data.sources.find((source) => source.id === waiting?.source_id);
  const blocked = !!waiting && waitsOnItself(waiting, waitingSource?.driver ?? '');
  // A cached dashboard cannot say where something starts now.
  const answer =
    valid && !ctx.disconnected && !blocked && places.length
      ? answerFor(context, places)
      : undefined;
  const waitingText =
    waiting &&
    queuedLine({
      job: waiting,
      cluster: groupLabel(ctx.groups, waiting.cluster_id),
      driver: waitingSource?.driver ?? '',
      current: !ctx.disconnected && !!waitingSource && sourceHasData(waitingSource, 'jobs'),
    });

  const currentSources = new Map(
    data.sources
      .filter((source) => sourceHasData(source, 'jobs'))
      .map((source) => [source.id, source]),
  );
  const jobsByLogin = new Map<string, Job[]>();
  const currentJobs = data.jobs.filter((job) => {
    const source = currentSources.get(job.source_id);
    return source?.cluster_id === job.cluster_id && source.username === job.user;
  });
  for (const job of [...currentJobs, ...(data.recent_failures ?? [])]) {
    const key = JSON.stringify([job.cluster_id, job.user]);
    const own = jobsByLogin.get(key);
    if (own) own.push(job);
    else jobsByLogin.set(key, [job]);
  }
  const nodes = uniqueNodes(data.nodes);
  const view: View = {
    ctx,
    request,
    format: { value: shown, change: changeFormat },
    job: fromJob,
    repeat,
    unread,
    submission: (option, queued) => {
      const result = submitFlags(
        option,
        request,
        jobsByLogin.get(JSON.stringify([option.source.cluster_id, option.source.username])) ?? [],
        nodes,
        shown,
        queued,
        repeat,
      );
      return (
        result && {
          ...result,
          notes: !result.text
            ? result.notes
            : [
                ...result.notes,
                ...(request.hours == null ? [t('plan.submit.noTime')] : []),
                // The command repeats a job as far as it is known here.
                ...(tasks
                  ? [
                      t('plan.submit.tasks', {
                        tasks,
                        count: ranges.reduce((all, [from, to]) => all + to - from + 1, 0),
                      }),
                    ]
                  : fromJob?.array_id
                    ? [t('plan.submit.task')]
                    : []),
                ...(fromJob && !memory && !unread ? [t('plan.submit.noMemory')] : []),
              ],
        }
      );
    },
  };

  const hasClusters = data.sources.some((source) => source.kind === 'cluster');
  const staleMachines = machineSamples(data).staleCount;
  const lowUse = lowUseInstances(data.instances);
  if (!places.length && !hasClusters && !noMachines(data)) return <NoMachine ctx={ctx} />;
  if (!places.length && !staleMachines) {
    if (hasClusters) return <ClustersPaused />;
    return <NotConnected ctx={ctx} title={t('setup.none')} text={t('setup.none.plan')} />;
  }
  if (clustersUnread(data) && !data.instances.length) return <Unread ctx={ctx} />;
  // The answer's own cluster is not repeated below it; its queues are with the answer.
  const chosen = answer?.kind === 'start' || answer?.kind === 'machine' ? answer.place : undefined;
  const rows = places.filter((place) => place !== chosen);
  const known = !!fromJob?.gpu_count && fromJob.gpu_count > 0;
  const ranOut = !!fromJob && causeKind(fromJob, '') === 'memory';
  return (
    <>
      {ctx.disconnected && <p className="callout amber">{t('plan.offline')}</p>}
      <Panel className="plan-ask">
        <Sentence
          gpus={gpus}
          model={gpuType}
          hours={hours}
          models={gpuModels(
            data.nodes,
            places.flatMap((p) => (p.kind === 'machine' ? [p.machine.instance] : [])),
          )}
          invalid={invalid}
          change={changeRequest}
        />
        {presets.length > 0 && (
          <div className="plan-presets" role="group" aria-labelledby="plan-presets">
            <span id="plan-presets" className="meta">
              {t('plan.presets')}
            </span>
            <div>
              {presets.map((job) => {
                const next = jobPlanRequest(job, data.nodes);
                const kind = data.recent_failures?.some((failure) => failure === job)
                  ? 'failure'
                  : 'job';
                return (
                  <button
                    type="button"
                    className="button"
                    key={`${kind}:${job.source_id}:${job.id}`}
                    aria-pressed={job === pressed}
                    onClick={() => {
                      // Only the reader's own duration carries over to another job.
                      const given = preset ? preset.hours : Number(USUAL_HOURS);
                      const custom = !invalid.hours && request.hours !== given ? hours : '';
                      if (job === pressed)
                        setRouteParams(
                          {
                            from: null,
                            record: null,
                            name: null,
                            filters: null,
                            memory: null,
                            tasks: null,
                          },
                          true,
                        );
                      else
                        changeRequest(
                          {
                            gpus: String(next.gpus),
                            model: gpuModel(next.gpuType),
                            hours: custom || (next.hours == null ? null : hoursText(next.hours)),
                            from: job.id,
                            record: kind,
                            name: null,
                            filters: null,
                            memory: null,
                            tasks: null,
                          },
                          true,
                        );
                    }}
                  >
                    {t(next.gpuType ? 'plan.preset' : 'plan.preset.noModel', {
                      count: next.gpus,
                      model: gpuModel(next.gpuType),
                      // One task of an array is named: the command runs only that one.
                      name: /^\d+$/.test(job.array_index ?? '')
                        ? t('plan.taskOf', { name: job.name, task: job.array_index! })
                        : job.name,
                    })}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {/* A job among the buttons above is named there, pressed; pressing it again lets it go. */}
        {from && !pressed && (
          <div className="plan-from meta">
            <span>
              {fromJob || fromName
                ? t('plan.forJob', { name: fromJob?.name ?? fromName })
                : t('plan.fromMissing', { id: from.split(':').at(-1)! })}
            </span>
            {fromJob && (
              <a
                className="link"
                href={originalJobLink(
                  fromJob,
                  !!data.recent_failures?.some((failure) => failure === fromJob),
                  filters,
                )}
              >
                {t('plan.viewJob')}
              </a>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label={t('plan.clearFrom')}
              onClick={() =>
                setRouteParams(
                  { from: null, record: null, filters: null, memory: null, tasks: null },
                  true,
                )
              }
            >
              <X size={14} />
            </button>
          </div>
        )}
        {fromJob && (
          <p className="plan-origin meta">
            {joined([
              !known && t('plan.fromUnknown'),
              data.summary.jobs.missing_source_ids.includes(fromJob.source_id) &&
                !fromJob.end &&
                t('plan.snapshotFrom'),
              !gpuType && !preset?.gpuType && t('plan.modelNone'),
              stoppedByTime(fromJob) &&
                preset?.hours != null &&
                request.hours === preset.hours &&
                t('plan.timeout', {
                  limit: duration(preset.hours / 2),
                  double: duration(preset.hours),
                }),
              preset?.hours == null && request.hours == null && t('plan.walltimeNone'),
              ranOut &&
                !unread &&
                (memory
                  ? t('plan.rerun.memory', { name: fromJob.name, memory })
                  : t('plan.rerun.memoryUnknown', { name: fromJob.name })),
            ])}
          </p>
        )}
      </Panel>
      {valid && (answer || (blocked && !ctx.disconnected)) && (
        <AnswerCard
          view={view}
          answer={answer}
          places={places}
          reader={reader}
          waiting={waitingText}
          waitingJob={waiting}
          same={!!context.job}
          change={(values) => changeRequest(values, true)}
        />
      )}
      {valid && (rows.length > 0 || staleMachines > 0 || lowUse.length > 0) && (
        <Panel
          title={rows.length > 0 ? t(chosen ? 'plan.others' : 'plan.places') : undefined}
          className="plan-options"
        >
          {rows.length > 0 && (
            <ul className="list">
              {rows.map((place) => (
                <PlaceRow key={`${place.kind}:${place.key}`} view={view} place={place} />
              ))}
            </ul>
          )}
          {staleMachines > 0 && (
            <p className="meta">{t('plan.machinesStale', { count: staleMachines })}</p>
          )}
          {lowUse.length > 0 && (
            <p className="meta">
              <a className="link" href="#/cloud?use=low">
                {t(lowUse[0].currency ? 'lowUse.pointer' : 'lowUse.pointer.unpriced', {
                  count: lowUse.length,
                  name: lowUse[0].name,
                  price: lowUse[0].currency
                    ? money(lowUse[0].hourly_cost!, lowUse[0].currency)
                    : '',
                })}
              </a>
            </p>
          )}
        </Panel>
      )}
      {valid && places.length > 0 && <How view={view} places={places} />}
    </>
  );
}
