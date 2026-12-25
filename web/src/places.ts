/**
 * Where to run, as the page says it: one place per cluster and per machine, best first, and the
 * one answer above them. Only the reader's own login counts; what another one could do is listed
 * and never offered. Every estimate is plan.ts's; nothing here changes a verdict.
 */
import { holdsAllocation, PENDING_STATES, sourceHasData, uniqueNodes, freeMemory } from './domain';
import { sameModel } from './format';
import { t } from './i18n';
import { inTerms } from './labels';
import { freesAt, givesRoom, readerName as usualLogin, waitsOnItself } from './jobFacts';
import {
  comparePlans,
  gpuModels,
  machineOptions,
  memoryShort,
  models,
  planOptions,
  verdictRank,
} from './plan';
import type { PlanOption, PlanRequest, Verdict } from './plan';
import { canCopySubmit, jobWaitsHere, planPresets, waitsForRoom } from './submit';
import type { CollectionNode, Dashboard, Job, Source } from './types';

/** Why a place stands where it does, best first. */
const STATES = [
  'now',
  'maybe',
  'behind',
  'full',
  /** It may have it; the three after cannot, whatever their state. */
  'unknown',
  'limit',
  'wall',
  'memory',
  'model',
  'offline',
  'stale',
  'waiting',
  'down',
  'denied',
] as const;
export type PlaceState = (typeof STATES)[number];

const BY_VERDICT: Record<Verdict, PlaceState> = {
  likely: 'now',
  possible: 'maybe',
  behind: 'behind',
  busy: 'full',
  limit: 'limit',
  wall: 'wall',
  memory: 'memory',
  unknown: 'unknown',
  none: 'model',
  unavailable: 'down',
  denied: 'denied',
};

export interface ClusterPlace {
  kind: 'cluster';
  key: string;
  name: string;
  state: PlaceState;
  /** The reader's login there, or the busiest one when theirs is not connected. */
  source: Source;
  /** That login's options, best first, and the best of them. */
  own: PlanOption[];
  best: PlanOption | undefined;
  /** The options of other logins connected to this cluster. */
  others: PlanOption[];
  /** Free GPUs of the requested model; null when not known. */
  free: number | null;
  partial: boolean;
  /** GPUs of the requested model on nodes in service or on demand; null when not known. */
  total: number | null;
  /** The model asked for, else the only one there, else ''. */
  model: string;
  models: string[];
  /** Not every node there says its free memory, so a request's memory is not all checked. */
  memoryUnread: boolean;
}

export interface MachinePlace {
  kind: 'machine';
  key: string;
  name: string;
  state: PlaceState;
  machine: ReturnType<typeof machineOptions>[number];
  model: string;
  models: string[];
}

export type Place = ClusterPlace | MachinePlace;

export interface PlanContext {
  data: Dashboard;
  request: PlanRequest;
  /** A cluster's name as the rest of the app shows it. */
  name: (cluster: string) => string;
  /** The login name that leads; see readerName. */
  reader: string;
  nodes?: CollectionNode[];
  /** The queued job the request came from: the queue it waits in is not offered back to it. */
  job?: Job;
}

/** Access not checked means the estimate is not known either; the explanation says why. */
export function shownVerdict(option: PlanOption): Verdict {
  return option.access === 'unknown' ? 'unknown' : option.verdict;
}

export function startsNow(option: PlanOption | undefined) {
  return !!option && ['likely', 'possible'].includes(shownVerdict(option));
}

function busiest(logins: Source[], jobs: Job[]) {
  const held = (source: Source) => jobs.filter((job) => job.source_id === source.id).length;
  return [...logins].sort((a, b) => held(b) - held(a))[0];
}

/**
 * Whose login leads: the job's, else the name the logins say is the reader, else that of the
 * latest job, else the login with most jobs.
 */
export function readerName(data: Dashboard, job?: Job) {
  if (job) return job.user;
  const logins = data.sources.filter((source) => source.kind === 'cluster' && source.enabled);
  return (
    usualLogin(data.sources) ??
    planPresets(data)[0]?.user ??
    busiest(logins, data.jobs)?.username ??
    ''
  );
}

/**
 * Submitting there starts it (0), queues it (1), or queues it once the reader's own jobs end (2);
 * the rest do none of these.
 */
function turn(option: PlanOption, request: PlanRequest) {
  const verdict = shownVerdict(option);
  if (verdict === 'likely' || verdict === 'possible') return 0;
  if (verdict === 'behind' || verdict === 'busy') return 1;
  return waitsForRoom(option, request) ? 2 : 3;
}

/**
 * A login's queues at one place, the one to submit to first. Without a run time, the longest
 * time limit that has room: a short queue would stop a long job, and nobody asked for short.
 * With one, the shortest that allows it, which leaves the long queue to long jobs. Where the
 * time asked for is too long for all, the one that allows most is the one to name.
 */
function preferred(request: PlanRequest) {
  const longest = (a: PlanOption, b: PlanOption) =>
    byReach(b.maxWallHours ?? -1, a.maxWallHours ?? -1);
  return (a: PlanOption, b: PlanOption) =>
    turn(a, request) - turn(b, request) ||
    (request.hours == null && turn(a, request) < 2 ? longest(a, b) : 0) ||
    verdictRank(shownVerdict(a)) - verdictRank(shownVerdict(b)) ||
    // None takes the request: the one that would take most of it is the one to name.
    (turn(a, request) === 3 ? byReach(b.headroom ?? -1, a.headroom ?? -1) : 0) ||
    (shownVerdict(a) === 'wall' ? longest(a, b) : request.hours == null ? 0 : shortest(a, b));
}

const byReach = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);

/** Queues by how long they let a job run, one not known last: their order wherever listed. */
export const shortest = (a: PlanOption, b: PlanOption) =>
  byReach(a.maxWallHours ?? Infinity, b.maxWallHours ?? Infinity) ||
  Number(a.maxWallHours == null) - Number(b.maxWallHours == null);

/** Verdicts under which submitting there gets the job run, now or in turn. */
const TAKES: PlaceState[] = ['now', 'maybe', 'behind', 'full'];

export const takes = (state: PlaceState) => TAKES.includes(state);

/** States in which nothing is known about whether it would take the request. */
const UNCHECKED: PlaceState[] = ['unknown', 'offline', 'stale', 'waiting'];

export const unchecks = (state: PlaceState) => UNCHECKED.includes(state);

function clusterPlaces({ data, request, name, reader, job }: PlanContext): ClusterPlace[] {
  const options = planOptions(data, request);
  const logins = data.sources.filter((source) => source.kind === 'cluster' && source.enabled);
  const nodes = uniqueNodes(
    data.nodes.filter((node) =>
      data.sources.some((source) => source.id === node.source_id && sourceHasData(source, 'nodes')),
    ),
  );
  return [...new Set(logins.map((source) => source.cluster_id))].map((cluster) => {
    const here = logins.filter((source) => source.cluster_id === cluster);
    const source = here.find((item) => item.username === reader) ?? busiest(here, data.jobs);
    const listed = options
      .filter((option) => option.source.cluster_id === cluster)
      .sort(preferred(request));
    const own = listed.filter((option) => option.source.username === source.username);
    const others = listed.filter((option) => option.source.username !== source.username);
    const best =
      (job &&
        own.find(
          (option) => !jobWaitsHere(job, option) && takes(BY_VERDICT[shownVerdict(option)]),
        )) ??
      own[0];
    let state = best ? BY_VERDICT[shownVerdict(best)] : 'unknown';
    // Nothing current to go on at all: say why, as the reader's login reports it.
    if (state === 'unknown' && !here.some((item) => sourceHasData(item, 'nodes')))
      state = source.error
        ? 'offline'
        : !source.last_success
          ? 'waiting'
          : source.stale
            ? 'stale'
            : 'unknown';
    const inCluster = nodes.filter((node) => node.cluster_id === cluster);
    const models = gpuModels(inCluster);
    const counted = inCluster.filter(
      (node) =>
        node.health !== 'unavailable' &&
        (!request.gpuType ||
          node.gpu_type
            ?.toLowerCase()
            .split(',')
            .some((model) => model.trim() === request.gpuType.toLowerCase())),
    );
    const total =
      counted.length && counted.every((node) => node.gpu_count != null)
        ? counted.reduce((sum, node) => sum + node.gpu_count!, 0)
        : null;
    const ready = inCluster.filter((node) => node.health === 'usable' && node.gpu_count !== 0);
    // Capacity belongs to the cluster, so any login's option carries it.
    const any = best ?? others[0];
    return {
      kind: 'cluster',
      key: cluster,
      name: name(cluster),
      state,
      source,
      own,
      best,
      others,
      free: any?.freeGpus ?? null,
      partial: !!any?.freeGpusPartial,
      total,
      model: request.gpuType || (models.length === 1 ? models[0] : ''),
      models,
      memoryUnread: !ready.length || ready.some((node) => freeMemory(node) == null),
    };
  });
}

function machinePlaces({ data, request, nodes }: PlanContext): MachinePlace[] {
  return machineOptions(data, request, undefined, nodes).map((machine) => {
    const models = gpuModels([], [machine.instance]);
    return {
      kind: 'machine',
      key: machine.instance.id,
      name: machine.instance.name,
      state:
        machine.free >= request.gpus
          ? 'now'
          : !machine.total && !machine.unknown
            ? 'model'
            : machine.free + machine.unknown >= request.gpus
              ? 'unknown'
              : // Too few GPUs in all of it: waiting would not help, as with a limit.
                machine.total + machine.unknown < request.gpus
                ? 'limit'
                : 'full',
      machine,
      model: request.gpuType || (models.length === 1 ? models[0] : ''),
      models,
    };
  });
}

/** A machine with room starts at once: only a likely cluster goes before it. */
function rank(place: Place) {
  return place.kind === 'machine' && place.state === 'now' ? 0.5 : STATES.indexOf(place.state);
}

/** One row per cluster or machine, best first. */
export function buildPlaces(context: PlanContext): Place[] {
  return [...clusterPlaces(context), ...machinePlaces(context)].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.kind === 'cluster' && b.kind === 'cluster' && a.best && b.best
        ? comparePlans(a.best, b.best, context.request).order
        : 0) ||
      Number(a.kind === 'machine') - Number(b.kind === 'machine') ||
      a.name.localeCompare(b.name),
  );
}

/** What a cluster's rules let the reader start now, and what stops them where that is nothing. */
export interface Allowance {
  /** Null where the limits, or whether the login may use the queue, are not known. */
  count: number | null;
  full: 'jobs' | 'gpus' | 'queue' | 'behind' | null;
  /** The login whose limits these are. */
  login: string;
  /** The job that already waits for one of the reader's to end, where the jobs are limited. */
  waiting?: Job | null;
  /** The queue the count holds in, where another of the reader's gives a different one. */
  queue: string | null;
  driver: string;
}

type Room = Pick<Allowance, 'count' | 'full' | 'waiting'>;

/** The free GPUs one queue would give the reader now. */
function allowed(option: PlanOption, free: number): Room {
  const { headroom, headroomAfterQueue, jobLimit, rules } = option;
  const none = (full: Allowance['full']) => ({ count: 0, full });
  if (option.access === 'not_associated') return none('queue');
  if (jobLimit || rules.some(({ kind, effect }) => kind !== 'group' && effect === 'limit'))
    return { ...none('jobs'), waiting: jobLimit };
  if (rules.some(({ effect }) => effect === 'limit' || effect === 'busy')) return none('queue');
  if (option.access === 'unknown' || headroom == null) return { count: null, full: null };
  if (!headroom) return none('gpus');
  const left = Math.min(free, headroomAfterQueue ?? headroom);
  return left > 0 ? { count: left, full: null } : none('behind');
}

/**
 * How many of each cluster's free GPUs the reader could start on now, by the same estimate as
 * Where to run: the queue that gives the most, as a job goes to one queue.
 */
export function allowances(data: Dashboard, free: Map<string, number>): Map<string, Allowance> {
  const reader = readerName(data);
  const byModel = new Map<string, ClusterPlace[]>();
  const placesFor = (gpuType: string) => {
    const known = byModel.get(gpuType);
    if (known) return known;
    const request = { gpus: 1, gpuType, hours: null };
    const places = clusterPlaces({ data, request, name: (key) => key, reader });
    byModel.set(gpuType, places);
    return places;
  };
  return new Map(
    [...free].flatMap(([key, count]) => {
      const any = placesFor('').find((place) => place.key === key);
      if (!any) return [];
      // A limit on one model says something only once that model is the one asked for.
      const place = any.model ? placesFor(any.model).find((item) => item.key === key)! : any;
      const queues = place.own.map((option) => allowed(option, count));
      const best = queues.reduce<Room | null>(
        (most, queue) => ((queue.count ?? 0) > (most?.count ?? 0) ? queue : most),
        null,
      );
      const unknown = queues.find((queue) => queue.count == null);
      const found = best ?? unknown ?? queues[0] ?? { count: null, full: null };
      // `normal`, the queue a scheduler starts out with, goes without saying. Which queue is the
      // login's own default is not read.
      const gives = (qos: string | null) =>
        place.own.some((option, at) => option.qos === qos && queues[at].count === best?.count);
      const named =
        !!best &&
        !gives('normal') &&
        place.own.some(
          (option, at) => option.access !== 'not_associated' && queues[at].count !== best.count,
        );
      const queue = named ? place.own[queues.indexOf(best)].qos : null;
      const { username: login, driver } = place.source;
      return [[key, { ...found, queue, login, driver }] as const];
    }),
  );
}

export type Start =
  | { kind: 'start'; place: ClusterPlace; option: PlanOption }
  | { kind: 'machine'; place: MachinePlace };

/**
 * One click that gets somewhere: a change to the request, or waiting in a queue. `sure`: nothing
 * known speaks against it, as the page would then say itself.
 */
export type Alternative =
  | { kind: 'gpus'; place: Place; count: number; sure: boolean }
  /** The most a queue lets the reader hold, where nothing starts that many now; `at`: by when. */
  | { kind: 'most'; place: ClusterPlace; count: number; hours?: number; at: number | null }
  | { kind: 'hours'; place: Place; hours: number; sure: boolean }
  /** Both at once, where neither alone starts anything. */
  | { kind: 'both'; place: Place; count: number; hours: number; sure: boolean }
  /** No run time, where a queue does not say how long it allows. */
  | { kind: 'untimed'; place: Place }
  | { kind: 'model'; place: Place; model: string; free: number | null }
  | { kind: 'wait'; place: ClusterPlace; option: PlanOption };

/** What stands in the way of a request nothing takes now. */
export type Blocker =
  | { kind: 'model' }
  | { kind: 'capacity'; place: Place; count: number }
  | { kind: 'maximum'; place: ClusterPlace; option: PlanOption; count: number }
  /**
   * The reader's running jobs fill part of a limit the request would fit on its own; `ahead`
   * are their jobs that wait for the same room already.
   */
  | {
      kind: 'held';
      place: ClusterPlace;
      option: PlanOption;
      count: number;
      jobs: Job[];
      ahead: Job[];
      /** An array among them has more tasks to start: when these end says nothing. */
      refills: boolean;
    }
  /** The reader may not have one more job running there: the next place goes to `waiting`. */
  | { kind: 'jobLimit'; place: ClusterPlace; waiting: Job }
  | { kind: 'busy'; place: Place; count: number }
  /** Too little memory beside the free GPUs there, or no node large enough at all. */
  | { kind: 'memory'; place: Place }
  | { kind: 'behind'; place: ClusterPlace; count: number }
  | { kind: 'wall'; option: PlanOption; hours: number };

export type Answer =
  | Start
  | {
      kind: 'none';
      why: 'nothing' | 'wall' | 'silent' | 'waiting' | 'unsure';
      alternatives: Alternative[];
      blockers: Blocker[];
      /** What stands in the way at each cluster, or at each machine where there is no cluster. */
      reasons: { place: Place; stops: Blocker[] }[];
    };

/**
 * The queued job, while the request is still that job's: for fewer GPUs, or another model, the
 * queue it waits in may have room.
 */
export function stillAsked(job: Job | undefined, { gpus, gpuType }: PlanRequest) {
  const fewer = !!job?.gpu_count && gpus < job.gpu_count;
  const other =
    !!gpuType && !!job?.gpu_type && !models(job.gpu_type).includes(gpuType.toLowerCase());
  return fewer || other ? undefined : job;
}

/** The reader's options there, without the queue the job is already waiting in. */
function open(place: ClusterPlace, job?: Job) {
  return place.own.filter((option) => !jobWaitsHere(job, option));
}

/** Where it can start now: a likely cluster, then a machine, then a possible cluster. */
function firstStart(places: Place[], job: Job | undefined): Start | undefined {
  const found = places.flatMap((place): { rank: number; start: Start }[] => {
    if (place.kind === 'machine')
      return place.state === 'now' ? [{ rank: 1, start: { kind: 'machine', place } }] : [];
    const option = open(place, job)[0];
    return startsNow(option)
      ? [
          {
            rank: option.verdict === 'likely' ? 0 : 2,
            start: { kind: 'start', place, option },
          },
        ]
      : [];
  });
  return found.sort((a, b) => a.rank - b.rank)[0]?.start;
}

/** The queue that would take the request as it is, in turn: a wait, not a refusal. */
function inTurn(places: Place[], { request, job }: PlanContext) {
  const found = places.flatMap((place) =>
    place.kind === 'cluster'
      ? open(place, job)
          .filter(
            (option) =>
              option.source.driver === 'slurm' &&
              // A second job would wait behind the first for the same place among the running.
              !(job && option.jobLimit) &&
              ((canCopySubmit(option) && turn(option, request) === 1) ||
                waitsForRoom(option, request)),
          )
          .map((option) => ({ kind: 'wait' as const, place, option }))
      : [],
  );
  // One that only waits its turn comes first; where the reader's own jobs must end, the queue
  // with the most room already, which is the one the reason above the button names.
  const room = ({ option }: (typeof found)[number]) =>
    turn(option, request) === 1 ? Number.MAX_SAFE_INTEGER : (option.headroom ?? 0);
  return found.sort((a, b) => room(b) - room(a))[0];
}

/** The most GPUs a queue lets the login hold at once; null when not known or not limited. */
function ceiling(option: PlanOption) {
  const perJob = option.rules.filter((rule) => rule.kind === 'perJob').map((rule) => rule.limit);
  const most = Math.min(option.limit ?? Infinity, ...perJob);
  return Number.isFinite(most) ? most : null;
}

/** Queues that allow the run time asked for and may be used at all. */
function usable(places: Place[], { hours }: PlanRequest) {
  return places.flatMap((place) =>
    place.kind === 'cluster' && !['memory', 'model', 'down', 'denied'].includes(place.state)
      ? place.own
          .filter(
            (option) =>
              option.verdict !== 'unknown' &&
              option.verdict !== 'denied' &&
              (hours == null || option.maxWallHours == null || hours <= option.maxWallHours),
          )
          .map((option) => ({ place, option }))
      : [],
  );
}

/** By when the login's running jobs in that queue have given back what `gpus` need; 0 for now. */
function roomAt({ source, qos, headroom }: PlanOption, jobs: Job[], gpus: number) {
  if (headroom == null) return null;
  if (headroom >= gpus) return 0;
  const holders = jobs.filter(
    (job) => job.source_id === source.id && job.qos === qos && holdsAllocation(job),
  );
  return freesAt(givesRoom(holders, jobs), gpus - headroom);
}

function blockers(context: PlanContext, places: Place[], why: 'nothing' | 'wall'): Blocker[] {
  const { data, request } = context;
  const { gpus, hours } = request;
  const wanted = request.gpuType;
  const offers = (place: Place) =>
    !wanted || place.models.some((model) => sameModel(model, wanted));
  const having = places.filter(offers);
  if (wanted && !having.length) return [{ kind: 'model' }];
  const queues = usable(places, request);
  // No queue lets the reader hold that many, however long they wait.
  const maximum = (all: typeof queues): Blocker[] => {
    const ceilings = all.map((item) => ({ ...item, count: ceiling(item.option) }));
    if (!ceilings.length || ceilings.some((item) => item.count == null || item.count >= gpus))
      return [];
    const top = [...ceilings].sort((a, b) => b.count! - a.count!)[0];
    return [{ kind: 'maximum', place: top.place, option: top.option, count: top.count! }];
  };
  if (why === 'wall') {
    const longest = having
      // A place that takes no jobs now does not say how long one may run.
      .flatMap((place) =>
        place.kind === 'cluster' && !['down', 'denied'].includes(place.state) ? place.own : [],
      )
      .filter((option) => hours != null && option.maxWallHours != null)
      .sort((a, b) => b.maxWallHours! - a.maxWallHours!)[0];
    if (longest && longest.maxWallHours! < hours!)
      // Less time alone would not do where it is too many GPUs as well.
      return [
        { kind: 'wall', option: longest, hours: longest.maxWallHours! },
        ...maximum(usable(places, { ...request, hours: null })),
      ];
  }
  const found = maximum(queues);
  // Nor is any one place big enough.
  const sizes = having.flatMap((place) => {
    const count = place.kind === 'machine' ? place.machine.total : place.total;
    return count == null ? [] : [{ place, count }];
  });
  const biggest = [...sizes].sort((a, b) => b.count - a.count)[0];
  if (biggest && sizes.length === having.length && biggest.count < gpus)
    found.push({ kind: 'capacity', ...biggest });
  if (found.length) return found;

  /** What the login's own jobs hold of a queue's limit, and those that wait there already. */
  const holding = (held: (typeof queues)[number]): Blocker => {
    const { source, qos, headroom } = held.option;
    const theirs = data.jobs.filter(
      (job) =>
        job.cluster_id === source.cluster_id &&
        job.user === source.username &&
        job.qos === qos &&
        !!job.gpu_count,
    );
    const jobs = theirs.filter(holdsAllocation);
    // A job that holds itself back takes no room from another.
    const ahead = theirs.filter(
      (job) =>
        job !== context.job &&
        PENDING_STATES.includes(job.state.toUpperCase()) &&
        !waitsOnItself(job, source.driver),
    );
    const refills = givesRoom(jobs, theirs).length < jobs.length;
    return { kind: 'held', ...held, count: headroom!, jobs, ahead, refills };
  };
  const taken = queues.find(({ option }) => option.jobLimit && shownVerdict(option) === 'busy');
  if (taken) {
    const { headroom, jobLimit } = taken.option;
    return [
      { kind: 'jobLimit', place: taken.place, waiting: jobLimit! },
      // A job fewer would not do where the queue has no room for so many GPUs either.
      ...(headroom != null && headroom < gpus ? [holding(taken)] : []),
    ];
  }
  const held = queues
    .filter(({ option }) => waitsForRoom(option, request) && option.headroom != null)
    .sort((a, b) => b.option.headroom! - a.option.headroom!)[0];
  if (held) return [holding(held)];
  const full = queues.find(({ option }) => shownVerdict(option) === 'busy');
  if (full?.option.freeGpus != null && full.option.freeGpus < gpus)
    return [{ kind: 'busy', place: full.place, count: full.option.freeGpus }];
  if (full && memoryShort(full.option, request)) return [{ kind: 'memory', place: full.place }];
  const behind = queues.find(({ option }) => shownVerdict(option) === 'behind');
  if (behind?.option.headroomAfterQueue != null)
    return [
      {
        kind: 'behind',
        place: behind.place,
        count: Math.max(0, behind.option.headroomAfterQueue),
      },
    ];
  const small = having.find((place) => place.state === 'memory');
  return small ? [{ kind: 'memory', place: small }] : [];
}

function alternatives(context: PlanContext, places: Place[], stops: Blocker[]): Alternative[] {
  const { data, request, job } = context;
  const retry = (change: Partial<PlanRequest>) => {
    const asked = { ...request, ...change };
    const same = stillAsked(job, asked);
    const next = { ...context, job: same, request: asked };
    const changed = buildPlaces(next);
    return { start: firstStart(changed, same), wait: () => inTurn(changed, next) };
  };
  /** The first of these changes that surely starts, else the first that may. */
  const first = <T extends Partial<PlanRequest>>(changes: T[]) => {
    let maybe: { place: Place; change: T; sure: boolean } | undefined;
    for (const change of changes) {
      const { start } = retry(change);
      if (!start) continue;
      const sure = start.kind === 'machine' || start.option.verdict === 'likely';
      const found = { place: start.place, change, sure };
      if (sure) return found;
      maybe ??= found;
    }
    return maybe;
  };
  const own = places.flatMap((place) => (place.kind === 'cluster' ? open(place, job) : []));
  const wanted = request.gpuType;
  // The other model with the most free, where one would start the request as it is.
  const other = (wanted ? gpuModels(data.nodes, data.instances) : [])
    .flatMap((model) => {
      const start = sameModel(model, wanted) ? undefined : retry({ gpuType: model }).start;
      if (!start) return [];
      const free = start.kind === 'machine' ? start.place.machine.free : start.option.freeGpus;
      return [{ kind: 'model' as const, place: start.place, model, free }];
    })
    .sort((a, b) => (b.free ?? 0) - (a.free ?? 0))[0];
  if (wanted && !places.some((place) => place.models.some((model) => sameModel(model, wanted))))
    return other ? [other] : [];

  // Fewer GPUs: the most that any place could start now.
  const counts = [
    ...places
      .flatMap((place) => (place.kind === 'cluster' ? place.own : []))
      .map((option) =>
        Math.min(
          option.roomGpus ?? option.freeGpus ?? Infinity,
          option.headroomAfterQueue ?? option.headroom ?? Infinity,
          ...option.rules.filter((rule) => rule.kind === 'perJob').map((rule) => rule.limit),
        ),
      ),
    ...places.map((place) => (place.kind === 'machine' ? place.machine.free : 0)),
  ];
  const down = (values: number[], below: number) =>
    [...new Set(values)].filter((value) => value > 0 && value < below).sort((a, b) => b - a);
  const { hours } = request;
  const gpuSteps = down(counts, request.gpus).map((gpus) => ({ gpus }));
  // Less time: the longest a queue allows that would start the request now.
  const timeSteps =
    hours == null
      ? []
      : down(
          own.flatMap((option) => option.maxWallHours ?? []),
          hours,
        ).map((limit) => ({ hours: limit }));
  const fewer = first(gpuSteps);
  const shorter = first(timeSteps);

  // The most a queue allows, where that is less than asked and more than starts now.
  let most: Alternative | undefined;
  const limit = stops.find((stop) => stop.kind === 'maximum');
  if (limit && limit.count > (fewer?.change.gpus ?? 0)) {
    const time = stops.find((stop) => stop.kind === 'wall')?.hours;
    const found = retry({ gpus: limit.count, ...(time && { hours: time }) });
    if (found.start || found.wait()) {
      most = {
        kind: 'most',
        place: limit.place,
        count: limit.count,
        hours: time,
        at: roomAt(limit.option, data.jobs, limit.count),
      };
    }
  }
  const tooLong = places.some((place) => place.state === 'wall');
  const less =
    !shorter && (!fewer || tooLong)
      ? first(timeSteps.flatMap((time) => gpuSteps.map((step) => ({ ...step, ...time }))))
      : undefined;
  // Less time may keep far more of the GPUs than the one machine without a time limit has.
  const both = less && less.change.gpus > (fewer?.change.gpus ?? 0) ? less : undefined;
  const untimed = hours != null && !fewer && !shorter && !both && retry({ hours: null }).start;
  // Where only the run time is too long, less time is the change: not a smaller machine.
  const onlyTime = shorter && tooLong;
  return [
    both && {
      kind: 'both' as const,
      place: both.place,
      count: both.change.gpus,
      hours: both.change.hours,
      sure: both.sure,
    },
    fewer &&
      !onlyTime && {
        kind: 'gpus' as const,
        place: fewer.place,
        count: fewer.change.gpus,
        sure: fewer.sure,
      },
    shorter && {
      kind: 'hours' as const,
      place: shorter.place,
      hours: shorter.change.hours,
      sure: shorter.sure,
    },
    untimed && { kind: 'untimed' as const, place: untimed.place },
    most,
    other,
    inTurn(places, context),
  ].filter((item) => !!item);
}

/** One line for each cluster: its own reason. None where no place has the model asked for. */
function reasons(context: PlanContext, places: Place[], stops: Blocker[]) {
  if (stops[0]?.kind === 'model') return [];
  const clusters = places.filter((place) => place.kind === 'cluster');
  return (clusters.length ? clusters : places).map((place) => ({
    place,
    // Where nothing was looked at, or the model is not there, the place's own words say it.
    stops: ['down', 'denied', 'offline', 'stale', 'waiting', 'model'].includes(place.state)
      ? []
      : blockers(context, [place], place.state === 'wall' ? 'wall' : 'nothing'),
  }));
}

/** The answer at the head of the page. */
export function answerFor(context: PlanContext, places: Place[]): Answer {
  const { job } = context;
  const start = firstStart(places, job);
  if (start) return start;
  const states = places.map((place) => place.state);
  // While any login has not had its first update, "not answering" would be too early to say.
  if (states.every((state) => ['offline', 'stale', 'waiting'].includes(state)))
    return {
      kind: 'none',
      why: states.includes('waiting') ? 'waiting' : 'silent',
      alternatives: [],
      blockers: [],
      reasons: [],
    };
  const blocked = states.filter((state) => !unchecks(state));
  const why = !blocked.length
    ? 'unsure'
    : // Somewhere the GPUs are there and only the run time is too long.
      blocked.includes('wall')
      ? 'wall'
      : 'nothing';
  const stops = why === 'unsure' ? [] : blockers(context, places, why);
  return {
    kind: 'none',
    why,
    blockers: stops,
    reasons: why === 'unsure' ? [] : reasons(context, places, stops),
    alternatives: alternatives(context, places, stops),
  };
}

const FULL = {
  jobs: 'overview.may.jobs',
  gpus: 'overview.may.gpus',
  queue: 'overview.may.queue',
  behind: 'overview.may.behind',
} as const;

/** "in queue “long”", after a count that another queue would not give. */
export function whereMay({ queue, driver }: Allowance) {
  return queue ? inTerms(t('overview.may.in', { queue }), driver) : '';
}

/** "8 for you", or what stops the reader there; nothing where the limits are not known. */
export function mayUse({ count, full }: Allowance) {
  if (count) return t('overview.may', { count });
  return full ? t(FULL[full]) : '';
}
