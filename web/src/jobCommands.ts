import type { Job } from './types';

/** Commands about a Slurm job to run in one's own terminal. ComputeDeck runs none of them. */

/** Ids and paths are written as they are, so only those a shell reads as written are offered. */
const ID = /^[0-9A-Za-z_.+]+$/;
const PATH = /^[\w./~][\w./~@:+=,-]*$/;
/** One node, not a list such as "gpu-[1-4]". */
export const NODE = /^[\w.-]+$/;

/** One word for a shell: bare where it reads the same, else quoted. */
export function quoted(word: string) {
  if (/^[\w./][\w./+:@%=,-]*$/.test(word)) return word;
  // Around words already quoted, double quotes read better, where nothing inside is expanded.
  if (word.includes("'") && !/["$`\\!]/.test(word)) return `"${word}"`;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** The command on the cluster: through the login's SSH where that is known. */
export function onCluster(login: string | null, command: string, interactive = false) {
  if (!login) return command;
  // Two commands go as one: SSH would run the second here. Each SSH on the way hands its words
  // to a shell, so they are quoted once for each.
  if (command.includes('&&'))
    for (const word of login.split(' ')) if (word === 'ssh') command = quoted(command);
  // A terminal program needs one on every hop.
  return `${interactive ? login.replace(/\bssh (?!-t )/g, 'ssh -t ') : login} ${command}`;
}

/**
 * `sbatch` with these options as one line to paste: run from the folder the job was submitted
 * from, with its script, written from there when it lies in it. What is not known is left for
 * the reader to put in. It is for the reader's own login, not one SSH command: `sbatch` hands the
 * environment it is run in to the job, and SSH would run it without what a login sets up.
 */
export function submitCommand(
  options: (string | false | null | undefined)[],
  folder?: string,
  script?: string,
) {
  let name = 'YOUR-SCRIPT.sh';
  if (folder && script) {
    name = script.startsWith(`${folder}/`) ? script.slice(folder.length + 1) : script;
    // sbatch would read a leading dash as an option.
    if (name.startsWith('-')) name = `./${name}`;
  }
  const command = ['sbatch', ...options, quoted(name)].filter(Boolean).join(' ');
  return folder ? `cd ${quoted(folder)} && ${command}` : command;
}

/** The whole log, from its end; still followed while the job writes it (Ctrl-C to scroll). */
export function logCommand(login: string | null, path: string | null | undefined, follow: boolean) {
  if (!path || !PATH.test(path)) return null;
  return onCluster(login, `less ${follow ? '+F' : '+G'} ${path}`, true);
}

export type JobCommand = {
  kind:
    | 'limit'
    | 'details'
    | 'accounting'
    | 'shell'
    | 'log'
    | 'logEnded'
    | 'cancelQueued'
    | 'cancel'
    | 'cancelSome'
    | 'cancelAll';
  text: string;
};

/** The tasks as `--array` takes them, "0-3,7"; null where one of them is not known. */
export function taskRanges(indexes: (string | number | null | undefined)[]) {
  if (!indexes.length || !indexes.every((index) => /^\d+$/.test(String(index)))) return null;
  const ranges: [number, number][] = [];
  for (const index of [...new Set(indexes.map(Number))].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last?.[1] === index - 1) last[1] = index;
    else ranges.push([index, index]);
  }
  return ranges.map(([from, to]) => (from === to ? from : `${from}-${to}`)).join(',');
}

/** What `taskRanges` writes, back as first and last indexes; null for anything else. */
export function readRanges(text: string) {
  if (!/^\d{1,9}(-\d{1,9})?(,\d{1,9}(-\d{1,9})?)*$/.test(text)) return null;
  return text.split(',').map((range) => {
    const [from, to = from] = range.split('-').map(Number);
    return [from, to];
  });
}

/**
 * The option that leaves out every node these tasks were lost with. A task on several does not
 * say which of them failed: Slurm itself keeps new jobs off a node that is down.
 */
export function excludeLost(tasks: Job[]) {
  const nodes = [...new Set(tasks.flatMap(({ node }) => (node && NODE.test(node) ? node : [])))];
  return nodes.length ? `--exclude=${nodes.join(',')}` : null;
}

/** What shows how large the limit is that holds a job: ComputeDeck does not read those. */
export function limitCommand(job: Pick<Job, 'reason' | 'user' | 'qos'>) {
  const word = (value: string | null | undefined) => !!value && ID.test(value);
  if (job.reason?.startsWith('Assoc') && word(job.user))
    return `sacctmgr show assoc where user=${job.user} format=Account,Partition,MaxJobs,MaxSubmit,GrpTRES`;
  if (job.reason?.startsWith('QOS') && word(job.qos))
    return `sacctmgr show qos where name=${job.qos} format=Name,MaxJobsPU,MaxSubmitPU,MaxTRESPU`;
  return null;
}

/**
 * What a reader may want to type about a job, a whole array, or some of an array's tasks, by
 * scheduler id. Cancelling comes last.
 */
export function jobCommands(
  id: string | string[],
  {
    login,
    ended,
    running,
    logPath,
    limit,
    tasks,
  }: {
    login: string | null;
    /** It has left the queue: only accounting and its log still know it. */
    ended: boolean;
    running: boolean;
    logPath?: string | null;
    /** Shows the limit it waits for, where one holds it. */
    limit?: string | null;
    /** For a whole array: how many of its tasks wait, and whether others have started. */
    tasks?: { queued: number; started: boolean };
  },
): JobCommand[] {
  const ids = [id].flat();
  if (!ids.length || !ids.every((each) => ID.test(each))) return [];
  const some = Array.isArray(id);
  const named = ids.join(' ');
  const log = logCommand(login, logPath, running);
  const commands: (JobCommand | false)[] = [
    !!limit && { kind: 'limit', text: onCluster(login, limit) },
    // `scontrol show job` takes one id.
    !ended && !some && { kind: 'details', text: onCluster(login, `scontrol show job ${named}`) },
    ended && {
      kind: 'accounting',
      text: onCluster(
        login,
        `sacct -j ${ids.join(',')} --format=JobID,State,ExitCode,Elapsed,Timelimit,ReqMem,MaxRSS,NodeList,WorkDir`,
      ),
    },
    running && {
      kind: 'shell',
      text: onCluster(login, `srun --jobid=${named} --overlap --pty bash`, true),
    },
    !!log && { kind: running ? 'log' : 'logEnded', text: log },
    // Cancelling an array ends its running tasks too: those that wait can go alone.
    !ended &&
      !!tasks?.queued &&
      tasks.started && {
        kind: 'cancelQueued',
        text: onCluster(login, `scancel --state=PENDING ${named}`),
      },
    !ended && {
      kind: some ? 'cancelSome' : tasks ? 'cancelAll' : 'cancel',
      text: onCluster(login, `scancel ${named}`),
    },
  ];
  return commands.filter((command) => !!command);
}
