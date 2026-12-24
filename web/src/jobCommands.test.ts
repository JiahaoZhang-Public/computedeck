import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  excludeLost,
  jobCommands,
  limitCommand,
  onCluster,
  submitCommand,
  taskRanges,
} from './jobCommands';
import type { Job } from './types';

describe('the tasks of an array, as `--array` takes them', () => {
  it('runs neighbours together, in order, each task once', () => {
    expect(taskRanges([7, '1', 0, '2', 3, 7])).toBe('0-3,7');
    expect(taskRanges(['5'])).toBe('5');
    expect(taskRanges([9, 2])).toBe('2,9');
  });

  // A list with a task left out would look like the whole of it.
  it.each([[[]], [[1, null]], [[1, undefined]], [['1-3']]])('offers none for %o', (indexes) => {
    expect(taskRanges(indexes)).toBeNull();
  });
});

describe('the option that leaves lost nodes out', () => {
  const on = (...nodes: (string | null)[]) => excludeLost(nodes.map((node) => ({ node }) as Job));

  it('names each node once, and none of a job on several, where one of them failed', () => {
    expect(on('gpu-07', 'gpu-09', 'gpu-07')).toBe('--exclude=gpu-07,gpu-09');
    expect(on('gpu-[1-4]', 'gpu-07')).toBe('--exclude=gpu-07');
    expect(on('gpu-[1-4]')).toBeNull();
    expect(on(null, '$(id)')).toBeNull();
  });
});

describe('the command that shows the limit a job waits for', () => {
  const job = { user: 'alice', qos: 'normal' };

  it('asks about the login for a limit of its association, about the queue for one of its QoS', () => {
    expect(limitCommand({ ...job, reason: 'AssocMaxJobsLimit' })).toBe(
      'sacctmgr show assoc where user=alice format=Account,Partition,MaxJobs,MaxSubmit,GrpTRES',
    );
    expect(limitCommand({ ...job, reason: 'QOSMaxGRESPerUser' })).toBe(
      'sacctmgr show qos where name=normal format=Name,MaxJobsPU,MaxSubmitPU,MaxTRESPU',
    );
  });

  it('offers none where no limit is the reason', () => {
    expect(limitCommand({ ...job, reason: 'Priority' })).toBeNull();
    expect(limitCommand({ ...job, reason: null })).toBeNull();
  });

  it('writes no name a shell would not read as written', () => {
    expect(limitCommand({ ...job, reason: 'AssocMaxJobsLimit', user: 'a;id' })).toBeNull();
    expect(limitCommand({ ...job, reason: 'QOSMaxGRESPerUser', qos: '$(id)' })).toBeNull();
    expect(limitCommand({ ...job, reason: 'QOSMaxGRESPerUser', qos: null })).toBeNull();
  });
});

describe('the commands for some tasks of an array', () => {
  const some = (more: object) =>
    jobCommands(['48300_1', '48300_2'], { login: 'ssh cluster-a', ...more } as never).map(
      (each) => each.text,
    );

  // The array's own id would take the others along.
  it('name each task, and never the array', () => {
    expect(some({ tasks: { queued: 1, started: true } }).slice(-2)).toEqual([
      'ssh cluster-a scancel --state=PENDING 48300_1 48300_2',
      'ssh cluster-a scancel 48300_1 48300_2',
    ]);
    expect(some({ ended: true })[0]).toContain('sacct -j 48300_1,48300_2 ');
    expect(some({}).join()).not.toContain('scontrol');
  });
});

describe('the line that submits a job again', () => {
  const options = ['-p gpu', null, '--array=1-59'];
  const folder = '/home/alice/vision';
  const line = (from?: string, script?: string) => submitCommand(options, from, script);

  it('runs from the job’s folder, the script written from there', () => {
    expect(line(folder, `${folder}/jobs/train.sh`)).toBe(
      'cd /home/alice/vision && sbatch -p gpu --array=1-59 jobs/train.sh',
    );
    // A neighbour whose name only begins the same is another folder.
    expect(line(folder, `${folder}2/train.sh`)).toBe(
      'cd /home/alice/vision && sbatch -p gpu --array=1-59 /home/alice/vision2/train.sh',
    );
  });

  it('leaves what is not known for the reader to put in', () => {
    expect(line(folder)).toBe('cd /home/alice/vision && sbatch -p gpu --array=1-59 YOUR-SCRIPT.sh');
    // Without the folder it is run where the script is.
    expect(line(undefined, `${folder}/train.sh`)).toBe('sbatch -p gpu --array=1-59 YOUR-SCRIPT.sh');
  });

  // SSH hands its words to the other side's shell. These stand in for it, and for what it runs.
  const reaches = (command: string) =>
    execFileSync(
      'sh',
      [
        '-c',
        `ssh() { while [ "\${1#-}" != "$1" ]; do [ "$1" = -J ] && shift; shift; done; shift; eval "$*"; }
cd() { printf '%s\\n' "$1"; }
sbatch() { printf '%s\\n' "$@"; }
${command}`,
      ],
      { encoding: 'utf8' },
    ).split('\n');

  it.each([
    '/home/alice/my project',
    "/home/alice/it's",
    '/home/alice/$(echo ran)',
    '/home/alice/a;b&&c',
    '/home/alice/"q" `id` \\ !',
    '/home/alice/实验',
  ])('arrives as written from %s, typed there or through one SSH or two', (from) => {
    for (const login of [
      null,
      'ssh cluster-a',
      'ssh -J gate cluster-a',
      'ssh -t gate ssh cluster-a',
    ]) {
      for (const [script, written] of [
        [`${from}/run(1).sh`, 'run(1).sh'],
        [`${from}/-x.sh`, './-x.sh'],
        ["/opt/o'k.sh", "/opt/o'k.sh"],
      ])
        expect(
          reaches(onCluster(login, submitCommand(["--exclude='gpu-[1-2]'"], from, script))),
        ).toEqual([from, '--exclude=gpu-[1-2]', written, '']);
    }
  });
});
