# Slurm permissions and availability

Collection reads the current user's jobs, visible nodes, QoS limits and recent failures.
Only when your jobs wait on Priority or Resources, it also reads their partitions'
pending queue (priorities and reasons; counts kept, no other users' ids retained).
All commands are read-only. Example outputs in the tests use fictional users and clusters.

QoS definitions and partition `AllowQos` values do not prove that a user may use that QoS.
The collector requests `scontrol show assoc_mgr users=<login> flags=assoc` and reads explicit
association grants when present. Upstream Slurm's text formatter omits the association QOS
list in common versions. When that happens, the collector also requests:

```text
sacctmgr --noheader --parsable2 show assoc where user=<login> cluster=<controller-cluster> format=Cluster,Account,User,Partition,QOS
```

The cluster filter comes from the controller, not the dashboard's display name or SSH alias.
Returned records must match both that cluster and the login. This second query needs
slurmdbd; permission failures, timeouts and unrecognized output leave access `unknown`.
Both permission queries have a 10-second timeout. No observed job, default QoS, other user
or other cluster can prove an association grant.

An explicit grant is `verified`; a successfully read effective list that omits a QoS is
`not_associated`. Verification means at least one association grants the QoS. Account,
partition and other scheduling constraints can still prevent a particular job from starting.
Where to run counts only your own login. Other logins of the same cluster are listed apart,
folded. Unknown access keeps an estimate at “Not known”; it cannot produce “Has room”.
PBS, LSF and Kubernetes report `unknown` access until their own permission checks are
implemented.

Estimates account for the login's eligible queued GPU demand in the same QoS. Held,
dependency, begin-time and array-throttled jobs are left out; unknown demand that could
consume the remaining room prevents “Has room”. Free GPUs that are not together on one node
(or, for more than one node holds, on whole nodes) only make it “May wait”. Within each
estimate, places rank by whether the request fits one node, room after your queue, free GPUs
and verified access. With a run time, the shortest queue that allows it is named; without
one, the queue that allows the longest.
These are estimates, not a queue position or a guarantee that Slurm will start the job.

How long a job may run is the QoS's `MaxWallPJ`. Where the QoS sets none, it is the `MaxTime`
of the partitions that accept the QoS, when they agree; partitions your own jobs in that QoS
use come first. Otherwise the limit is unknown, and a request with a run time is not
estimated there: it is neither counted as room nor offered as a command.

A pending personal-limit wait (for example `QOSMaxGRESPerUser` or
`AssocMaxJobsLimit`) whose known GPU request fits the collected headroom lowers
“Has room” to “May wait”. The explanation names the job and reason: the
scheduler may count differently or enforce limits that were not collected. A larger
limit-held job does not trigger this cap, and stale or unknown relevant data is not
treated as proof of a contradiction.
GPU-limit waits only use a known matching job model when any finite per-model cap
exists, because only the requested model's room was checked. Job-count and submit-count
waits (`QOSMaxJobsPerUserLimit`, `QOSMaxSubmitJobPerUserLimit`, `AssocMaxJobsLimit`,
`AssocMaxSubmitJobLimit`) still cap the estimate when QoS count limits are missing or
unlimited. Association limits are separate from QoS `MaxJobsPU` / `MaxSubmitJobsPU`
and are not collected; a wait can also reflect an uncollected partition QoS limit.
Any collected jobs or submit rule already at its limit prevents contradiction evidence.
Zero-GPU GRES waits and CPU-limit waits are not used because their resource headroom
is not evaluated.
CPU-only running jobs do not make model-specific GPU use unknown. The scheduler's own
reasons for your waiting jobs show on hover.
Duplicate sources for the same cluster and username merge per QoS, preferring current
QoS-limit data, then current job data, then the latest successful collection.
Jobs from either current source are deduplicated by their newest
observation, even when the retained QoS source's job list is not current. An empty
QoS list does not add a separate row if a twin lists QoS options.
Different usernames retain separate options.

The cluster state describes the visible inventory: all nodes unavailable means `unavailable`;
fewer than 20% available means `degraded`. An empty or uncertain inventory remains `unknown`.
Usable/free GPU counts exclude nodes with no partition and FUTURE/ERROR state tokens.
DYNAMIC_FUTURE is a separate flag and does not make an idle node unavailable.
A partitioned power-saving node with an idle, free or empty base state and no fault
is shown as "Available on demand", with or without CLOUD. Nodes with assigned work
(allocated, mixed, completing or job-busy) remain usable even with power flags,
so their allocations still count while booting or awaiting power-down. On-demand GPUs
are counted separately from usable and unavailable capacity. On-demand nodes count as healthy in the cluster's availability ratio; a
cluster entirely at rest stays available with zero free GPUs. DOWN, reserved or
otherwise faulty nodes keep their unavailable classification, even with power flags.
The node table retains the scheduler's raw state alongside the on-demand label or
"Not in any partition" reason. Where to run counts on-demand GPUs for the requested
model only, with no count shown when the matching count or model is unknown.
Partition `AllowQos` matching is not part of this capacity check; QoS and access checks
still apply separately in Where to run.

Node rows retain IP-valued `NodeAddr` as `host_addresses` for matching SSH machines
to scheduler nodes, and `NodeHostName` as `host_names` to corroborate an IP match
with the probed hostname. `NodeName` and `NodeHostName` alone are not identity evidence;
DNS-only addresses remain unmatched without a lookup. Matching does not change
scheduler allocations or add a cluster query. See [machine/node accounting](../metrics.md#machines-that-are-also-scheduler-nodes).

Node memory is `RealMemory=`, what Slurm can give to jobs, and `AllocMem=`, what it has given,
both in MB, from the same output. `FreeMem=` is the operating system's and does not decide what a
job gets, so it is not read. `RealMemory=1`, the value where nobody set it, counts as unknown.

Why a node is out comes from the `Reason=` of the same `scontrol show nodes` output, kept only
for nodes that cannot take work: the text on one line, without control characters, at most
200 characters, and `reason_at` from its time stamp, read at the login node's offset. The name
of who set it, a colleague's login, is removed. Anything an operator wrote into the text itself
stays. The node table and panel show it; `sinfo -R` is suggested only where there is none.

References: [scontrol](https://slurm.schedmd.com/scontrol.html),
[sacctmgr](https://slurm.schedmd.com/sacctmgr.html),
[association text formatter](https://github.com/SchedMD/slurm/blob/master/src/scontrol/info_assoc_mgr.c).

## Job requests and times

GPU requests accept both `gres:gpu` and `gres/gpu` forms, including model-specific
counts. The parser uses job-wide GPU TRES first, then per-job requests, then per-node
requests multiplied by the requested node count when GPU accounting is unavailable.
An untyped GPU total takes precedence over its typed breakdown to avoid double counting.
Missing or unrecognised resource information stays unknown; it is not treated as zero.

The same read-only [`squeue` listing](https://slurm.schedmd.com/squeue.html) supplies
`TimeLimit` for resource comparisons. ComputeDeck keeps the limit separate from elapsed
time and queue wait. An unlimited or unset value leaves the duration field empty.

The existing `squeue` query reads `SubmitTime` and `StartTime` with
`SLURM_TIME_FORMAT=%Y-%m-%dT%H:%M:%S%z`. If a timestamp has no UTC offset, the
collector uses the login node's current offset from `date +%z` in the same SSH
call. The command still starts with `env SLURM_TIME_FORMAT=… squeue` so existing
SSH `Match command` rules apply. The clock runs only after a successful listing.
That offset can differ across a daylight-saving transition. If the offset
cannot be read, collection continues and offset-free times stay unknown.

For a pending job, `StartTime` is the estimate shown by
[`squeue --start`](https://slurm.schedmd.com/squeue.html#OPT_start). It requires
Slurm's backfill scheduler. ComputeDeck stores the estimate in `expected_start_at`
and leaves `started_at` empty. `N/A`, `Unknown` and empty values become `null`.
The estimate comes from your own job listing, so it survives a hidden queue
(`PrivateData=jobs` or `all`) or a failed partition query.
Observed waiting time stops at the job's last collection, even when that sample becomes stale.

Array elements such as `1234_7` carry `array_id=1234` and `array_index=7` in queue and
accounting rows. Ranges, heterogeneous jobs and job steps are not inferred as elements.
Known limit: a cancellation reported only as an accounting range such as `1234_[5-10]`
is not matched back to individually listed pending elements. Those elements can be
reported as unknown alongside the cancelled range.

## Terminal job history

The 24-hour failure query now also requests offset-bearing times using
`env SLURM_TIME_FORMAT=%Y-%m-%dT%H:%M:%S%z`. Its additive `ended_at` retains the offset;
the legacy `end` keeps its local-time text without an offset so existing event keys
stay stable. `exit_status` and `exit_signal` split the raw `ExitCode` (`status:signal`),
which is preserved. Missing or unrecognized values stay null. Both accounting queries
read the long-standing `Timelimit` field into `time_limit`; `UNLIMITED`, `Partition_Limit`,
empty and unknown values become null. No `StdOut` or `StdErr` fields are requested.
A second, terminal-state `sacct` query runs in the same SSH call, separated by a marker. It includes
COMPLETED, CANCELLED and all failure states, and reads Submit, Start and End under
`env SLURM_TIME_FORMAT=%Y-%m-%dT%H:%M:%S%z`. Its window starts five minutes before the
previous successful collection, rounded up to minutes and capped at 24 hours plus
seven minutes (five minutes of overlap and the two-minute collection timeout). If the
previous collection lacked history, or the snapshot has no lifecycle baseline after an
upgrade, it reads the full 24 hours instead. The baseline records that history silently
so a later accounting recovery cannot announce pre-upgrade endings again. Both queries
remain read-only.

Terminal records feed lifecycle events without enlarging the retained failure list.
If `sacct` is missing, denied or unavailable, current jobs and nodes can still be collected,
but that collection supplies no failure history. This is an optional capability gap, not
proof that no jobs failed. A source that has never reported accounting resolves departed
jobs as unknown immediately. If accounting worked before, departures wait for a successful
history collection, up to 24 hours during an outage; see [job lifecycle](../metrics.md#job-lifecycle-and-history).
PBS and LSF use the offset from their existing remote clock for terminal timestamps;
that current offset may differ across a daylight-saving transition. Their legacy
failure-row `end` strings also remain unchanged, with `ended_at` carrying the offset. No extra SSH connection is added.

### Copy-only submit command

Where to run can copy an `sbatch` command, its flags alone or `#SBATCH` header lines, using the requested GPU count and
optional run time. A safe QoS name always comes from the selected option. GPU model
spelling comes from current scheduler node records in that cluster, regardless of health,
and must have one unambiguous safe spelling matching the request case-insensitively.
Account and partition come from your own current jobs or recent failures in that QoS,
including current jobs from twin logins with the same cluster and username. Where they used
several accounts, the command takes that of the latest job and a note names the others.
A request that comes from a job keeps its CPU cores for each GPU (`-c`); one that ran out of
memory asks for one and a half times what it had (`--mem`), when that was read. A partition
also needs a currently observed usable matching node, large enough for its share of that memory.
Unknown or unsafe flags are
combined into one visible note; model, multi-node and zero-time notes remain separate.
No copied format includes notes. Uniform known node capacity permits an exact
multi-node split with one task a node, started with `srun`; other layouts remain manual. This is not a submission or an access check.
See [request copying](../metrics.md#copying-requests-and-reusing-job-shapes)
for the evidence, rounding and preset rules.

## Output and memory of one job

**Show log** in a job's details reads that job from its cluster at that moment, over the same
SSH login as collection:

- the last 60 lines of its output file, 8,000 characters at most. The path comes from `scontrol show job`;
  when the job has a separate, non-empty error file, that one is shown.
- requested and peak memory from `sacct`. Peak memory (`MaxRSS`) is the largest single task,
  sampled at intervals, so it is compared with the job's request only for a job of one task on
  one node.
- the folder it was submitted from (`WorkDir`) and its script (`Command`), for the command that
  submits it again. `Command` is used only for a batch job, and only when it is one absolute path
  without spaces: an argument may hold a secret. `SubmitLine`, `Comment` and the environment are not
  read.

Nothing is stored or logged, because output may hold secrets, and read-only mode does not offer
the button. Slurm forgets a job's output path and script some minutes after it ends (`MinJobAge`);
after that ComputeDeck says so and shows the memory, and the folder where `sacct` gives it. It is
not available for other schedulers or for a source collected by a reading machine.

## Queue estimates and fair-share

Only when your own jobs are PENDING for `Priority` or `Resources`, normal collection
also reads the pending queue in their partitions:

```text
squeue -h --array --local -P -t PD -p <partitions> --sort=-p,i -o '%Q|%P|%i|%r'
```

As documented by [squeue](https://slurm.schedmd.com/squeue.html), `-P` lists a job
separately for each partition; the sort uses scheduler order, including partition
priority. A single pass counts earlier rows waiting on Priority or Resources.
Held jobs, dependencies and limit waits are excluded. Earlier equal-priority rows
become `ties`, separate from `ahead`; the drawer shows `ahead` to `ahead + ties`.
Reservations, preemption and backfill can change the order. Resources waits say they
are next in line and waiting for nodes to free up only when both `ahead` and `ties`
are zero for that partition; otherwise they show the same count or range as Priority
waits. The drawer also shows [Slurm's estimated start](#job-requests-and-times)
when available. These values do not change Where-to-run rankings.

Other users' job ids exist only in the transient query/parser input: they are never
stored, logged, returned in the dashboard or included in warnings. Only counts per
partition are kept on your jobs. The existing own-job query fields are unchanged.
If a job is missing from any requested partition after a successful query (including
an empty listing), its queue stays null with `queue_unknown=failed`, without a batch
warning: jobs can start or change reasons between queries. Unrecognized output or a
failed step also leaves the queue null, with a generic `queue_unavailable` warning
only when attempted work fails, without remote error text. The warning creates no
capability gap or attention item.

`scontrol show config` has a 15-second timeout and its successful settings are cached
in process for one hour per source and SSH identity. Missing `PriorityType` or
`PrivateData` prevents a queue estimate. `PriorityWeightFairShare` is optional: a
missing weight leaves fair-share unknown without preventing queue counts, including
on `priority/basic` clusters, which do not print priority weights.
`PrivateData=jobs` suppresses the partition query entirely
and explains that the cluster hides other users' jobs. The queue query also has a
15-second timeout. Neither extra query runs when there are no eligible waits.

Fair-share uses the last value on `SharesRaw/Norm/Level/Factor=` in the association
output already collected for this login, keyed by Account. Conflicting account
factors remain unknown. A value is shown only for `PriorityType=priority/multifactor`
and a positive `PriorityWeightFairShare`. Missing factors are null, never invented
zeroes; a measured zero remains valid. The drawer gives the 0–1 scale and explains
that recent use lowers the factor. Its sample age is the job's collection time.
PBS, LSF and Kubernetes queue estimates are deferred.

## Typical waits from accounting

Normal collection already reads the login's own finished allocations with `sacct
--allocations --user=<username>` and offset-bearing Submit, Start and End fields.
ComputeDeck now retains usable submit-to-start observations for 30 days, grouped by
cluster, username, QoS, partition and GPU-count bucket. Where to run and pending-job
drawers show a 25th–75th percentile range only with at least eight samples, always as
“typical wait for your jobs, not a prediction”. Slurm and PBS explicitly support
this through the optional driver class attribute `supports_wait_history = True`.
LSF, Kubernetes and plugins without that opt-in show an unsupported-history
explanation. Smaller samples and unreadable accounting are explained separately.
This does not use other users' queue rows or change ranking.

There is no extra SSH call or expanded lookback: samples accumulate from the existing
terminal query after upgrading, with its existing outage and retention limitations.
Jobs lacking an actual start or valid ordered aware timestamps are excluded. A
nonempty AllocTRES without GPUs gives zero only when the collected nodes' CfgTRES
confirms GPU tracking, as for live jobs. Without that evidence, missing GPU counts
stay null and contribute to the login's `unknown_gpu_samples`, not a GPU bucket.
Empty AllocTRES stays null; unallocated cancellations whose Start equals End remain
excluded. Missing accounting counts are explained when a bucket has insufficient
history, rather than always showing zero jobs. Repeated observations of the same
job/start count once. See
[wait-history semantics](../metrics.md#typical-wait-from-your-job-history) for buckets,
percentile interpolation and coverage limitations.

Slurm 记账与实时任务采用相同证据：只有节点 CfgTRES 确认追踪 GPU 时，非空但没有
GPU 条目的 AllocTRES 才表示零 GPU。否则数量保持未知，计入此登录的
`unknown_gpu_samples`，不进入 GPU 分组。空 AllocTRES 保持未知，未分配资源且
Start 等于 End 的取消记录仍排除。匹配分组历史不足时说明记账数量缺失，不再永久显示零任务。

节点内存取自同一条输出：`RealMemory=` 是 Slurm 能分给任务的内存，`AllocMem=` 是已经分出去的，单位都是 MB。
`FreeMem=` 是操作系统的读数，不决定任务能分到多少，所以不读取。`RealMemory=1` 是没有配置时的默认值，按未知处理。

节点为什么不可用，取自同一条 `scontrol show nodes` 输出中的 `Reason=`，只为不能接任务的
节点保留：原文并成一行、去掉控制字符、最多 200 个字符；`reason_at` 取自其中的时间，按登录节点
的时区偏移解读。设置者的账号名（同事的账号）会被删掉，管理员写在原文里的内容保持原样。
节点列表和节点面板直接显示它；只有读不到原因时，才建议运行 `sinfo -R`。
