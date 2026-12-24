import { elapsedSeconds, PENDING_STATES, qosGpuLimit, sourceHasData } from './domain';
import { causeKind } from './failures';
import { listText, t } from './i18n';
import type { MessageKey } from './i18n';
import { gpuModels, holdsMemory, hoursText, wallHours } from './plan';
import type { PlanOption, PlanRequest } from './plan';
import { sshTarget } from './sshAddress';
import { NODE, submitCommand } from './jobCommands';
import type { CollectionNode, ComputeNode, Dashboard, Job, JobEvidence, Source } from './types';

export type SubmitFormat = 'command' | 'line' | 'header';

/** A flag named for the person who has to fill it in. */
const FLAG_NAMES: Record<string, MessageKey> = {
  '-q': 'plan.flag.queue',
  '-p': 'plan.flag.partition',
  '-A': 'plan.flag.account',
};

export function canCopySubmit(option: PlanOption) {
  return (
    option.source.driver === 'slurm' &&
    ['likely', 'possible', 'behind', 'busy'].includes(option.verdict) &&
    option.rule?.kind !== 'perJob'
  );
}

/**
 * A limit the reader's own running jobs fill, not one the request breaks by itself: submitted,
 * the job queues until there is room.
 */
export function waitsForRoom(option: PlanOption, request: PlanRequest) {
  const { verdict, rule, limit, headroom } = option;
  if (verdict !== 'limit') return false;
  // A queue that runs none of your jobs is not one to wait in.
  if (rule)
    return rule.kind === 'jobs' && rule.limit > 0 && (limit == null || request.gpus <= limit);
  return limit != null && headroom != null && headroom < request.gpus && request.gpus <= limit;
}

/** A word a shell takes as it stands. */
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_.@-]*$/;

/**
 * What to type on this computer to reach the login's cluster. The alias stands in the SSH
 * config of whichever computer reads the cluster: this one, one behind a jump host, or another
 * computer to log in to first. Null when it cannot be said.
 */
export function loginCommand(source: Source, nodes: CollectionNode[] | undefined) {
  const target = sshTarget(source);
  if (!PLAIN.test(target)) return null;
  if (!source.node) return `ssh ${target}`;
  const node = nodes?.find((item) => item.id === source.node);
  if (!node || !PLAIN.test(node.ssh_alias)) return null;
  return node.mode === 'jump'
    ? `ssh -J ${node.ssh_alias} ${target}`
    : `ssh -t ${node.ssh_alias} ssh ${target}`;
}

/** The line that sends one file to a login's home folder, typed where that file lies. */
export function sendCommand(login: string, file: string) {
  const hops = login.replace(/ -t\b/, '').split(' ssh ');
  // What only a machine on the way can name has to go through it.
  if (hops.length > 1) return `${hops[0]} "ssh ${hops[1]} 'cat > ${file}'" < ${file}`;
  const [, ...words] = login.split(' ');
  return ['scp', ...words.slice(0, -1), file, `${words.at(-1)}:`].join(' ');
}

/** The job a request repeats, as far as it is known here. */
export type Repeat = {
  job: Job;
  /** Of an array: the tasks to run, as `--array` takes them. */
  tasks: string | null;
  /** The option that leaves out the nodes they were lost with. */
  exclude: string | null;
  /** The memory it asked for, where it asks for the same again. */
  megabytes?: number | null;
  /** Where its script lies, where Slurm told. */
  folder?: string;
  script?: string;
};

/** Use the option's QoS, current node model spelling, and this account's own jobs.
 * Nodes must already be deduplicated with uniqueNodes, shared across all options.
 * `queued` writes the command for a queue that takes it only once the reader's jobs end.
 */
export function submitFlags(
  option: PlanOption,
  request: PlanRequest,
  jobs: Job[],
  nodes: ComputeNode[],
  format: SubmitFormat,
  queued = false,
  repeat?: Repeat,
) {
  const waits = queued && option.source.driver === 'slurm' && waitsForRoom(option, request);
  if (!canCopySubmit(option) && !waits) return null;
  const mine = jobs.filter(
    (job) => job.cluster_id === option.source.cluster_id && job.user === option.source.username,
  );
  const own = mine.filter((job) => job.qos === option.qos);
  const flags: string[] = [];
  const notes: string[] = [];
  const unknownFlags: string[] = [];
  // A value that is not safe to type is left out, and the note says so.
  const token = (value: string) => TOKEN.test(value);
  const only = (values: (string | null)[]) => {
    const known = [...new Set(values.filter((value) => value && token(value)))];
    return known.length === 1 && values.every((value) => !value || token(value)) ? known[0] : null;
  };
  const add = (flag: string, value: string | null) => {
    if (value) flags.push(`${flag} ${value}`);
    else unknownFlags.push(flag);
  };
  const currentNodes = nodes.filter(
    (node) =>
      node.cluster_id === option.source.cluster_id &&
      option.evidence.nodes.some((item) => item.source.id === node.source_id && item.current),
  );
  const matching = currentNodes.filter(
    (node) =>
      node.health === 'usable' &&
      (node.gpu_count == null || node.gpu_count > 0) &&
      holdsMemory(node, request) &&
      (!request.gpuType ||
        node.gpu_type
          ?.toLowerCase()
          .split(',')
          .map((model) => model.trim())
          .includes(request.gpuType.toLowerCase())),
  );
  const ownPartition = only(own.map((job) => job.partition));
  // With no job of theirs in this queue, the one partition that holds these GPUs.
  const nodePartition = own.some((job) => job.partition)
    ? null
    : only(matching.map((node) => (node.partitions?.length === 1 ? node.partitions[0] : '?')));
  // Of a job of this cluster, what it was submitted with, as its panel's command has it.
  const here = repeat?.job.cluster_id === option.source.cluster_id;
  const same = here && repeat.job.user === option.source.username ? repeat.job : null;
  const holds = (name: string | null | undefined) =>
    !!name && token(name) && matching.some((node) => node.partitions?.includes(name));
  const partition = holds(same?.partition)
    ? same!.partition!
    : holds(ownPartition)
      ? ownPartition
      : nodePartition;
  // In the order the job's panel writes them.
  add('-p', partition);
  add('-q', option.qos && token(option.qos) ? option.qos : null);
  // The account of their jobs in this queue, else the only one their jobs there use.
  // Where they have used several, that of the latest job, and the note says so.
  const latest = [...(own.length ? own : mine)].sort(
    (a, b) => (Date.parse(b.submitted_at ?? '') || 0) - (Date.parse(a.submitted_at ?? '') || 0),
  );
  const accounts = [
    ...new Set(
      [...latest, ...mine].flatMap((job) => (token(job.account ?? '') ? job.account! : [])),
    ),
  ];
  const [account, ...rest] = same?.account && token(same.account) ? [same.account] : accounts;
  add('-A', account ?? null);
  if (unknownFlags.length)
    notes.push(
      t('plan.submit.unknown', {
        cluster: option.source.name,
        flags: listText(unknownFlags.map((flag) => t(FLAG_NAMES[flag]))),
      }),
    );
  if (rest.length) notes.push(t('plan.submit.accounts', { account, accounts: listText(rest) }));
  const model = only(
    currentNodes
      .flatMap((node) => node.gpu_type?.split(',').map((value) => value.trim()) ?? [])
      .filter((value) => value.toLowerCase() === request.gpuType.toLowerCase()),
  );
  let perNode = request.gpus;
  let nodeCount = 1;
  const partitionNodes = partition
    ? matching.filter((node) => node.partitions?.includes(partition))
    : matching;
  // A model the command cannot name matters only where another model could be given instead.
  const elsewhere = currentNodes.filter(
    (node) => node.gpu_count !== 0 && (!partition || node.partitions?.includes(partition)),
  );
  const alone =
    elsewhere.length > 0 &&
    elsewhere.every(
      (node) => node.gpu_type?.trim().toLowerCase() === request.gpuType.toLowerCase(),
    );
  if (request.gpuType && !model && !alone) notes.push(t('plan.submit.model'));
  const sizes = partitionNodes.map((node) =>
    request.gpuType && node.gpu_type?.includes(',') ? null : node.gpu_count,
  );
  const size = sizes[0];
  if (
    size &&
    sizes.every((count) => count === size) &&
    request.gpus > size &&
    request.gpus % size === 0
  ) {
    nodeCount = request.gpus / size;
    flags.push(`--nodes=${nodeCount}`, '--ntasks-per-node=1');
    perNode = size;
    notes.push(t('plan.submit.srun', { count: nodeCount }));
  } else if (size && sizes.every((count) => count != null && count < request.gpus)) {
    // Slurm counts --gres for each node: no command asks for this many over nodes that small.
    const whole = Math.floor(request.gpus / size) * size;
    const params = { count: request.gpus, size, less: whole, more: whole + size };
    const even = sizes.every((count) => count === size);
    return { text: '', notes: [t(even ? 'plan.submit.uneven' : 'plan.submit.multiNode', params)] };
  }
  flags.push(`--gres=gpu${request.gpuType && model ? `:${model}` : ''}:${perNode}`);
  // What the job this one repeats had, shared out over the nodes, each of which runs one task.
  if (request.cpus) flags.push(`-c ${Math.ceil(request.cpus / nodeCount)}`);
  if (request.hours != null && request.hours > 0) {
    // Keep a positive sub-minute request from becoming Slurm's unlimited zero.
    const minutes = Math.max(1, Math.round(request.hours * 60));
    const days = Math.floor(minutes / 1440);
    const hh = String(Math.floor((minutes % 1440) / 60)).padStart(2, '0');
    const mm = String(minutes % 60).padStart(2, '0');
    flags.push(`-t ${days}-${hh}:${mm}:00`);
  } else if (request.hours === 0) notes.push(t('plan.submit.zeroTime'));
  if (request.memory) {
    // The job's own figure to the megabyte, where this still asks for it on one node.
    const exact =
      nodeCount === 1 && request.memory === Math.ceil((repeat?.megabytes ?? 0) / 1024)
        ? repeat!.megabytes!
        : 0;
    flags.push(
      exact % 1024 ? `--mem=${exact}M` : `--mem=${Math.ceil(request.memory / nodeCount)}G`,
    );
  }
  if (repeat?.tasks) flags.push(`--array=${repeat.tasks}`);
  if (here && repeat.exclude) flags.push(repeat.exclude);
  const line = flags.join(' ');
  const text = {
    // Flags after the script's name would go to the script, so the name comes last.
    command: repeat
      ? submitCommand(flags, repeat.folder ?? undefined, repeat.script ?? undefined)
      : `sbatch ${line} your-job.sh`,
    line,
    // Pasted at a prompt it writes the file: no editor is needed to make one.
    header: [
      "cat > your-job.sh <<'END'",
      '#!/bin/bash',
      ...flags.map((flag) => `#SBATCH ${flag}`),
      '',
      `# ${t('plan.script.env')}`,
      // A line that runs as it is, so that there is one place to type and srun stays before it.
      `# ${t('plan.script.yours')}`,
      `${nodeCount > 1 ? 'srun ' : ''}python train.py`,
      'END',
    ].join('\n'),
  }[format];
  return { text, notes };
}

export function stoppedByTime(job: Job) {
  return job.state === 'TIMEOUT';
}

/** Safe in shell arguments and #SBATCH directives alike. */
const TOKEN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export const onOneNode = ({ node }: Pick<Job, 'node'>) => NODE.test(node ?? '');

/**
 * The options a job is submitted again with, as far as its record says: its partition, queue,
 * account, GPUs and time, so that one submitted without them in its script asks for the same.
 * A run of `hours` goes to the login's shortest queue that allows it where its own
 * does not; null where none does, as Slurm would refuse the command. `cpus` are the cores of
 * its one task, where that is known.
 */
export function sameOptions(job: Job, source: Source | undefined, hours = 0, cpus?: number) {
  const longest = (name: string | null) =>
    wallHours(source?.qos.find((qos) => qos.name === name)?.limits?.MaxWallPJ);
  let queue = job.qos;
  const most = longest(queue);
  if (most != null && most < hours) {
    const [other] = (source?.qos ?? [])
      .filter(
        (qos) =>
          qos.access !== 'not_associated' &&
          (longest(qos.name) ?? 0) >= hours &&
          (qosGpuLimit(qos, job.gpu_type ?? '') ?? Infinity) >= (job.gpu_count ?? 0),
      )
      .sort((a, b) => longest(a.name)! - longest(b.name)!);
    if (!other) return null;
    queue = other.name;
  }
  const flags = Object.entries({ '-p': job.partition, '-q': queue, '-A': job.account })
    .filter(([, value]) => value && TOKEN.test(value))
    .map(([flag, value]) => `${flag} ${value}`);
  // Slurm counts GPUs for each node here: of a job on several, or with several models, the
  // record does not say how many each gave.
  const type = job.gpu_type ?? '';
  if (onOneNode(job) && !type.includes(',')) {
    // A model that no option can name, such as "A100 80GB", is left out; the number stays.
    const model = TOKEN.test(type) ? `:${type}` : '';
    if (job.gpu_count) flags.push(`--gres=gpu${model}:${job.gpu_count}`);
    if (cpus) flags.push(`-c ${cpus}`);
  }
  if (!hours && /^(\d+-)?\d+:\d\d:\d\d$/.test(job.time_limit ?? ''))
    flags.push(`-t ${job.time_limit}`);
  return { flags, most, queue: queue !== job.qos ? queue : null };
}

export function jobPlanRequest(job: Job, nodes: ComputeNode[]): PlanRequest {
  const model = job.gpu_type;
  // A scheduler time limit is a requested ceiling. Elapsed and queue time are unrelated.
  const limit = job.time_limit?.trim() ?? '';
  const seconds = /^(?:(?:\d+-)?\d+:)?[0-5]\d:[0-5]\d$/.test(limit) ? elapsedSeconds(limit) : 0;
  const hours = Number.isSafeInteger(seconds) && seconds > 0 ? Math.ceil(seconds / 60) / 60 : null;
  return {
    gpus: job.gpu_count != null && job.gpu_count >= 1 && job.gpu_count <= 1024 ? job.gpu_count : 1,
    gpuType: model && !model.includes(',') && gpuModels(nodes).includes(model) ? model : '',
    // A run its time limit stopped needs more than that limit: ask for twice as long.
    hours: hours != null && stoppedByTime(job) ? hours * 2 : hours,
  };
}

function jobFilters(params: URLSearchParams) {
  const filters = new URLSearchParams();
  for (const key of ['view', 'state', 'q', 'group', 'sort']) {
    const value = params.get(key);
    if (value) filters.set(key, value);
  }
  return filters;
}

/** Half as much memory again, in whole gigabytes. */
export const roomierMemory = (megabytes: number) => Math.ceil((megabytes * 1.5) / 1024);

/** What to ask for this time, in GB: what the job asked, more where it ran out; 0 if not known. */
export function planMemory(job: Job, data?: JobEvidence) {
  const asked = data?.memory?.requested_mb ?? 0;
  return causeKind(job, '') === 'memory' ? roomierMemory(asked) : Math.ceil(asked / 1024);
}

/**
 * `memory` in GB is what to ask for this time, where the job's own request is known; `tasks`
 * which of an array's tasks, where not the job itself.
 */
export function jobPlanLink(
  job: Job,
  nodes: ComputeNode[],
  origin = '',
  memory?: number | null,
  tasks?: string | null,
) {
  const request = jobPlanRequest(job, nodes);
  const query = new URLSearchParams(origin.split('?')[1]);
  const params = new URLSearchParams({
    from: job.id,
    record: job.end || query.get('failure') === job.id ? 'failure' : 'job',
    gpus: String(request.gpus),
  });
  // A job of the past is in no list there: the link says whose request it is.
  if (job.name && job.name !== job.id) params.set('name', job.name);
  if (request.gpuType) params.set('model', request.gpuType);
  if (request.hours != null) params.set('hours', hoursText(request.hours));
  if (memory) params.set('memory', String(memory));
  if (tasks) params.set('tasks', tasks);
  if (origin.startsWith('#/jobs?')) {
    if (query.get('job') === job.id || query.get('failure') === job.id) {
      const filters = jobFilters(query).toString();
      if (filters) params.set('filters', filters);
    }
  }
  return `#/plan?${params}`;
}

/** Only list filters can be restored. Never navigate to a supplied URL or open an unrelated layer. */
export function originalJobLink(job: Job, failed: boolean, filters: string) {
  const result = jobFilters(new URLSearchParams(filters));
  if (failed) result.set('state', 'failed');
  result.set(failed ? 'failure' : 'job', job.id);
  return '#/jobs?' + result.toString();
}

export function planPresets(data: Dashboard) {
  const seen = new Set<string>();
  const failures = new Set<Job>(data.recent_failures ?? []);
  const recentTime = (job: Job) =>
    (failures.has(job)
      ? Date.parse(job.ended_at ?? '') || Date.parse(job.end ?? '')
      : Date.parse(job.submitted_at ?? '')) ||
    Date.parse(job.observed_at ?? '') ||
    0;
  return [
    ...data.jobs.filter((job) =>
      data.sources.some((source) => source.id === job.source_id && sourceHasData(source, 'jobs')),
    ),
    ...(data.recent_failures ?? []),
  ]
    .filter(
      (job) =>
        job.gpu_count != null &&
        job.gpu_count > 0 &&
        job.gpu_count <= 1024 &&
        data.sources.some((source) => source.id === job.source_id && source.username === job.user),
    )
    .sort((a, b) => recentTime(b) - recentTime(a))
    .filter((job) => {
      const request = jobPlanRequest(job, data.nodes);
      const key = `${request.gpus}:${request.gpuType}:${request.hours}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 3);
}

export function jobWaitsHere(job: Job | undefined, option: PlanOption) {
  return (
    !!job &&
    PENDING_STATES.includes(job.state.toUpperCase()) &&
    job.cluster_id === option.source.cluster_id &&
    job.user === option.source.username &&
    job.qos === option.qos
  );
}
