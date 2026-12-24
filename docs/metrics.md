# Reading the numbers

The service computes the headline figures once for the fleet, each cluster
or platform, and each source. Overview, Cost, GPUs and new history points
read those figures. **Unknown** means just that, never zero. A total
is what is known: where something was not measured, one line on the page names it and says that totals may be higher.

- **Freshness.** The top bar reads **Updated** and the age of the oldest figures among the enabled sources that work; one that is failing or behind is reported by itself and does not age the rest. A source that was never read makes it **Not read yet**, and with nothing enabled it reads **Nothing connected yet**. Disabled sources and manual SSH checks do not count. A fault of the service itself takes the age's place. Press it for **Updates**: service faults, the connections that are behind and why, figures kept from an earlier read, and **Refresh all**. **Connections** in the navigation carries the number of connections that need you; when each is tried again is in that connection's panel.
- **Free GPUs** leads Overview. It adds up the unallocated GPUs on the usable nodes of your clusters (**GPUs free now**), and lists the clusters with the most beneath. Where your own limits leave you fewer, the headline is that smaller number (**GPUs you can use now**), the line under it says how many are free, and each cluster, here and on GPUs, says what you can use there or which limit is full. Where another of your queues on a cluster gives a different number, the queue the number holds in is named (`normal`, the queue Slurm starts with, goes without saying; which queue is your login's own default is not read). Your running and waiting jobs are counted against the limits. A cluster whose nodes were not read makes it a lower bound, said once under the card (**No current data from …** **Totals may be higher.**); a cluster without usable GPUs adds none. Limits that were not read are never guessed: then the free number stands alone. For one request, with its model and run time, ask **Where to run**. Until a source has been read, Overview shows no figures and says what stands in the way. Without a cluster, your machines lead instead: the GPUs free now on those read lately, how many machines there are and in what state (the count **GPUs** shows), and a row for each that runs, was not read yet or is not read automatically; one that does not answer is under **Needs you** with its cause. **Find where to run** is there when a machine can be offered, **Open machines** otherwise, and **Turn on automatic reading** where a hand-added machine has it off. **GPUs** then opens on **Cloud and machines**, which leads with the same figure, or with why none can be told.
- **GPUs in use** counts GPUs allocated to your running jobs and running cloud instances. For SSH GPU machines it counts all users’ GPUs with visible compute processes or an empty process list with known memory and either memory use at least max(1024 MiB, 5% of total GPU memory) or utilization at least 5%. Unavailable process visibility (for example on AMD GPUs), or missing memory without visible processes, remains unknown. A machine added by hand with automatic reading on counts while its last SSH check, less than 20 minutes old, reached it; otherwise its use is unknown. Machines with automatic reading off are not counted. Where a total is partial, the line under it names what was not measured. Checking a cloud instance over SSH never changes the GPUs its provider lists. When a source has not been collected recently, the number is a subtotal and is labeled as such.
- **Provider-reported running** instances (for example RunPod) count their listed GPUs as held. This is an allocation report, not a readiness check. `desired_running` remains unknown because it can mean provisioning. Stopped, terminated, deleted, desired-stopped and desired-terminated instances hold no GPUs. A missing GPU count or a stale source still makes the total partial. The same lifecycle table drives the headline, history and low-use suggestions.
- **SSH checks** of a cloud instance are kept across provider listings while its host, port and user stay the same, so a failed connection stays failed until it is checked again. A listing that reports the instance no longer holds GPUs clears the old check, even if it retains an endpoint. The check shows its own age next to the listing's; counting a provider's allocation never makes an old utilization reading fresh.
- **Usable capacity** includes only healthy nodes from enabled, current sources. Down, drained, reserved, UNKNOWN, FUTURE, ERROR and nonresponsive (`*`) nodes are unavailable. Slurm nodes must belong to a partition. Power-saving nodes with idle, free or empty base states, and PBS provisioning, sleep and wait-provisioning nodes, cannot contribute current usable or free GPUs. Nodes with assigned work remain usable and retain their allocations even with power flags. DYNAMIC_FUTURE is not the FUTURE state and does not exclude an idle node. Non-faulty resting Slurm power-saving nodes (with or without CLOUD) and PBS sleep/provisioning nodes are labelled **available on demand**, never free now. They remain healthy for cluster status and do not count as unhealthy nodes. Usable, unavailable and on-demand GPU counts are separate parts of the total inventory; GPUs on unknown-state nodes remain unknown. A cluster with no usable GPUs becomes one line saying why instead of a card. **Unallocated** GPUs are usable capacity minus the allocations on those usable nodes. QoS limits and your access still constrain where you can run.
- **QoS limits** are what the scheduler shows for your login. Limits alone do not prove access. Where to run answers for your own login only; other logins of the same cluster are listed apart, folded, and are never counted as yours. Limits of different QoS do not add up.
- **Where to run** estimates account for this login's eligible queued jobs in the same QoS. Held, dependency, begin-time and array-task-limit jobs are excluded. Eligible jobs are considered in listed order, subtracting each only if it fits the room left after previously counted jobs. A larger job is skipped because it cannot start first. If the remaining queued GPUs starting first would leave insufficient headroom for the request, the place reads "Waits for your jobs". This is an estimate, not FIFO or a promise of scheduling order. Unknown queued GPU counts that could consume remaining room, or a job list that is no longer current, prevent "Has room". An unlimited room is unaffected by queued demand, even when its GPU count is unknown. Model-specific limits count the matching queued GPUs; generic limits count all models. Kubernetes resource-quota usage already includes admitted pending pods, so those queues are not subtracted again. Access that could not be verified reads "Not known", as does a time limit that could not be read when the request has a run time. Free GPUs that are not together on one node, or for a larger request not on whole nodes, only make it "May wait". ComputeDeck does not read priorities or reservations, and the page says so under the answer. Opened from a queued job, the queue the job is already in is marked **This job waits here** and is not offered as the answer, and a wait the job asked for itself (a dependency, a hold, a begin time or an array limit) gets no other queue. Within a verdict, queues sort by fitting on one node, room after your queue, free GPUs, then verified access. With a run time, the shortest queue that allows it is named; without one, the queue that allows the longest. With a memory request, a node counts as having room only if its free memory holds the share of the request that lands there. A place with free GPUs but too little memory beside them reads **Short of memory**, and one where no node is large enough **Nodes too small**. Where a node does not say its memory, it is not checked there, and the answer says so. CPU cores are not checked.
  If an eligible pending job waits on a personal-limit reason even though its known GPU request fits the collected headroom, "Has room" becomes "May wait". The explanation names the job and scheduler code: the scheduler may count differently or enforce limits that were not collected. This does not assert that the new request will wait. Larger limit-held jobs do not trigger this cap; stale jobs, unknown relevant counts or models, and Kubernetes resource quotas do not supply contradiction evidence. If any finite per-model GPU cap exists, GPU-limit evidence must name exactly the requested model. Job-count and submit-count waits (`QOSMaxJobsPerUserLimit`, `QOSMaxSubmitJobPerUserLimit`, `AssocMaxJobsLimit`, `AssocMaxSubmitJobLimit`) still cap the estimate when QoS count limits are missing or unlimited. Association limits are separate from QoS limits and are not collected; a wait can also reflect an uncollected partition QoS limit. Any collected jobs or submit rule already at its limit prevents contradiction evidence. Zero-GPU GRES waits and CPU-limit waits are not used because their resource headroom is not evaluated. CPU-only running jobs consume no model-specific GPU headroom. The scheduler's own reasons for your waiting jobs show on hover.
  Sources with the same cluster and username share one option per QoS, preferring current QoS-limit data, then current job data, then the latest successful collection. Jobs attributed to either current twin are counted once, using their newest observation, even when the retained QoS source's job list is not current; an empty twin QoS list adds no extra row; different usernames remain separate options.

  若同一登录、同一 QoS 的可调度等待任务因个人配额受限，而已知 GPU 请求仍能放入采集到的余量，“有空位”会降为“可能要排队”。说明列出任务和调度器原因码，提示调度器计数可能不同，也可能存在未采集到的限制，不保证新任务一定等待。超过余量的任务不触发此规则；过期任务、相关数量或型号未知的数据以及 Kubernetes 资源配额不作为矛盾证据。存在有限的型号 GPU 配额时，GPU 限制任务必须具有与请求一致的单一已知型号。任务数和提交数等待（`QOSMaxJobsPerUserLimit`、`QOSMaxSubmitJobPerUserLimit`、`AssocMaxJobsLimit`、`AssocMaxSubmitJobLimit`）在 QoS 计数上限缺失或无限制时仍会降低估计。关联限制独立于 QoS 限制且未被采集，等待也可能来自未采集的分区 QoS 限制。若已采集的任一任务数或提交数规则已达上限，则不提供矛盾证据。零 GPU 任务的 GRES 等待和 CPU 限制等待不触发矛盾提示，因为对应资源的余量未计算。纯 CPU 运行任务不占用特定型号 GPU 配额。悬停可见调度器给出的原因。同一集群和用户名的重复连接按 QoS 合并，优先保留 QoS 配额数据当前有效的来源，其次比较任务数据是否当前有效，最后比较最近成功采集时间；两条连接的当前任务按最新观测去重，即使保留的 QoS 来源没有当前任务列表也会使用另一条连接的当前任务，空 QoS 列表的重复连接不再增加额外行，不同用户名保持独立。

  请求带内存时，节点的空闲内存放得下分到它的那一份，才算有空位。有空闲 GPU 但旁边内存不够的地方写“空闲内存不够”，没有节点装得下的写“节点内存太小”。节点没有给出内存时不检查它的内存，结果里会说明。不检查 CPU 核数。

  Where nothing takes the request, the answer gives each cluster one line: what stands in the way there and what would change it, with your queued array tasks counted as tasks, as Jobs counts them. **You can use … more** adds **in this queue** where another queue of yours there leaves a different number.

  没有地方放得下时，答案为每个集群写一行：卡在哪里，怎样才能放下；排队中的数组子任务按子任务计数，与“任务”页一致。同一集群上另一个 QoS 还能用的张数不同时，会写明是“这个 QoS 里”还能用几张。总览和“GPU”页也一样：这时写出“你能用几张”对应哪个 QoS；Slurm 自带的 `normal` 不另说明，账号自己的默认 QoS 并未读取。

- **How this is worked out**, under the places, says the rule in sentences: whether a run time was asked for, that only your own waiting jobs are counted, how machines are judged and, with a memory request, what was checked of memory. Each place opens to its command and its queues: the longest run time, how much of your limit is used, and what holds the request there. Node evidence follows the deduplicated node rows, even when another login collected them; job evidence follows the merged login snapshots. Values that are no longer current do not become estimates.

  **怎么算出来的**列在各个位置下面，用几句话说明规则：是否填写了时长，只计入你自己排队中的任务，机器如何判断，以及请求带内存时检查了什么。每个位置都可展开，查看命令和各队列的最长时长、你的用量和上限，以及卡在哪里。不再是最新的数据不会用于估计。

- **Utilization** is a percentage, separate from allocation. GPU utilization is weighted by the number of GPUs observed, and the coverage figure reports how many GPUs contributed. CPU and memory utilization are simple means of available samples, not weighted by cores or RAM. Samples come from current running jobs and reachable SSH readings less than twelve minutes old; missing samples are left out, not treated as idle. Machines with monitoring off do not contribute. An instance reading covers the visible host, which can include more than the container. The twenty-minute rule for a hand-added machine's allocation does not extend the twelve-minute utilization window.
- **History** uses the same server allocation and utilization figures as Overview and Cost. Periods without data stay empty. Older points stay unchanged; excluding machines with automatic reading off can create a step at upgrade.
- **Jobs counts** count rows: a run of an array is one job. They include only current jobs from enabled logins; if an enabled login lacks a current list, the count is partial. Last-known jobs are listed under **No current data** and do not increase the current count.
- **Prices** are for the whole instance per hour, not per GPU. Only held instances (`running` or `reported_running`) contribute to the current hourly estimate. Other states show the known price as “while running”; their running cost is unknown, never zero. Currencies are never added together.

## Scope and freshness

On each cluster card, the **free** GPUs and their total (**of … GPUs**) cover all users in the
visible scheduler inventory; the total is usable capacity. The card's sentence about your own use
covers the configured logins on that cluster, and **Logins** shows each login's **GPUs in use**,
**GPUs queued** and limits. Where something was not read, the line under the cards names it and says
totals may be higher; unknown node states can make capacity a lower bound. **Show nodes** lists the
nodes and what is free on each (GPUs, CPU cores and, where the cluster says it, memory), with **All**, **Has free** and **Out of service** filters when there are more than four. A
cluster with no usable GPUs is one line saying why (for example **… is in maintenance**) instead of
a card.

A source is current when enabled, successfully collected, in a ready or collecting
state, without an error or stale flag, and with the capability needed by the figure.
Data becomes stale after the collection interval plus 10% and two minutes of grace.
The top bar's age is that of the oldest source that works. With no enabled sources it
reads **Nothing connected yet**. Example mode uses the same
health severity rules for its fictional sources; the example banner identifies the mode.
An SSH check has its own timestamp and does not refresh the provider's listing.

Browser polling is separate from collection: hidden tabs pause requests, unchanged
dashboards reuse the previous response, and returning to a tab triggers one refresh.
**Refresh** also reads each hand-added machine that has automatic reading on.
After Refresh or adding a source, faster polling stops when the requested sources finish,
or after sixty seconds. Completed machine checks and manual additions reload once.
These actions do not turn retained observations into new measurements. Example timestamps
advance once per minute.

浏览器轮询与采集相互独立：隐藏标签页暂停请求，未变化的仪表盘复用先前响应，
返回标签页时刷新一次。“刷新”也会读取每台打开了自动读取的手动添加机器。刷新或添加连接后，快速轮询在目标连接采集结束时停止，
最长持续六十秒。机器检查完成或手动添加机器后只重新加载一次。
这些操作不会把保留的观测变成新测量。示例时间每分钟更新一次。

## Machine checks / 机器检查

Editing a hand-added machine or importing its configuration keeps its last SSH check
and measurements when the host, port, username, identity file and alias mode are unchanged.
Renaming it, changing its price or switching automatic reading does not erase the check. Changing
its connection clears the check and readings until it is checked again. GPU inventory
fields supplied in the form or import still take effect.

A machine's panel says when it was last checked (**checked …**), from the SSH check's own time
(`last_probe_attempt`), never a provider's listing time. A missing check time is unknown. SSH
sources record this time when they successfully check the machine during collection.

Machine checks have two concurrent slots separate from source collections. A timeout or
closed or reset SSH connection is retried once after two seconds. Authentication, host-key,
unreachable-network and refused-connection failures have specific guidance and are not
retried automatically. Remote command failures (SSH exit status other than 255) retain
their detail as a generic error, without connection guidance or retries. Unknown errors
remain generic. A first transient failure is not
saved as a failed check while its retry is pending.

编辑手动添加的机器或导入配置时，如果主机、端口、用户名、密钥文件和别名模式未改变，
会保留上次 SSH 检查和测量。重命名、修改价格或打开、关闭自动读取不会清除检查；连接设置改变后，
检查和测量会清空，直到再次检查。表单或导入中的 GPU 数量与型号仍会生效。

机器详情里写的检查时间（**…检查**）取自 SSH 检查本身（`last_probe_attempt`），不是云平台列表的更新时间。
缺少检查时间表示未知。SSH 连接在采集时成功检查机器后也会记录该时间。

机器检查使用独立于连接采集的两个并发名额。SSH 超时、连接关闭或重置后，等待两秒重试一次。
认证失败、主机密钥验证失败、网络不可达及连接被拒绝都有具体指引，不会自动重试。
未知错误保留通用说明。在重试期间，不会将第一次瞬时故障保存为检查失败。
远程命令失败（SSH 退出码不是 255）保留原始详情并使用通用错误说明，不提供连接指引或重试。

## Upgrading to 0.7

New samples use the corrected node-usability and SSH GPU-use rules, and omit
machines matched to scheduler nodes. Existing history is not rewritten, so a step
at upgrade can reflect a counting change rather than a workload change. Resting
on-demand GPUs are shown separately from capacity that is free now.

[Cost](#cost) builds group breakdowns from new
observations; older days remain not recorded. [Running cost](#running-cost-estimates)
uses a documented provider start or a labelled observation window.
[Low-use hints](#sustained-low-gpu-use) need enough actual readings, and
[typical waits](#typical-wait-from-your-job-history) need at least eight matching
own-job samples collected after upgrading. [Slurm queue estimates](#slurm-queue-estimates)
appear after a normal collection with an eligible pending job. None of these
estimates is a scheduling guarantee or a bill.

中文：升级后的新采样采用修正的节点可用性和 SSH GPU 使用规则，已匹配到集群节点的
机器不再重复计数；旧历史不重算，因此升级时的跳变不一定表示工作负载变化。按需可用 GPU
与当前空闲容量分开显示。分组用量从新观测开始积累，旧日期显示“无数据”；运行费用使用
平台记录的启动时间或明确标注的观测窗口。低利用率提示需要足够的实际读数，通常等待区间
需要升级后采集的至少 8 个匹配的自身任务样本。Slurm 队列估计在存在符合条件的等待任务时
随正常采集出现。这些估计都不是调度保证或账单。

## Upgrading from 0.3

Older history points are not recalculated. New points count provider-reported
running instances, use measured allocation for hand-added machines and exclude
machines with automatic reading off. These changes can produce a step at the upgrade;
they do not by themselves indicate a workload change. The age can also appear older
because it now follows the oldest source that works instead of the newest one.

## Needs you

The **Needs you** card on Overview, the connections that **Connections** puts first and the number
on it in the navigation read one list on the server. The first collection failure appears as a
warning; two consecutive failures or stale data make it an error. Stale data becomes an error after
three collection intervals. Built-in drivers classify cluster availability using the node-health
rule over GPU-capable nodes (positive or unknown GPU counts), so healthy CPU-only nodes cannot hide
a GPU outage. One item per cluster uses the worst state reported by its current logins.
Source-failure and stale-data items replace retained cluster faults and collection warnings. A
capability warning counts only when the source has delivered that capability before; permanent gaps
stay on Connections. Other warnings are all included. Unchecked connections and machines produce no
attention item. Every failed SSH check of a machine does, with automatic reading off too, since you asked
for it; where the SSH connection to the machine fails itself, that item is the only one. Disabled
sources and plugins do not produce items. Disabling or re-enabling a source
clears its collection error and retry count while preserving retained observations and capability
history. It clears `last_success` so the next collection establishes a silent event baseline.
Retained inventories do not override the cluster state reported by the latest collection.

Each line of the card is a sentence about one thing, with **Fix** or **Open**, which leads to the
connection, the machine, **Updates**, **Add-ons** or **Notifications** (messages that did not
arrive). The card leaves out what you cannot act on: a cluster with only some nodes out, and a
connection turned away by a rate limit or a server error (429 or 5xx). In the API each item also has
`since`, the last successful collection of a failing or stale source (no good data has arrived since
then; null for all other cases), and `observed_at`, the latest observation: the collection that
observed a source condition, the latest failed attempt for a source that never succeeded, an SSH
check, or a background error report. Repeated observations do not imply a new incident onset.
Unreadable rows and plugin health errors have neither time. Attention is derived on every dashboard
read without an additional collection request.

**×** hides an item until its cause or severity changes. A connection's or a machine's panel can
also hide it **for 1 hour** or **until tomorrow** (the next midnight where the service runs); a
changed cause or severity ends that early. Names, observation times and free-text error output do not
reopen items. A resolved item loses its saved acknowledgement after the next collection, machine
check, attention action, source or machine edit/removal, or tool update. Unreadable acknowledgement
rows are discarded during the same cleanup; dashboard reads never delete saved state.

Hidden items are named under the card (**Hidden: …**), each with **Show again** and how long it
stays hidden. This state is saved on the service and shared by all viewers. Background-task faults
and unreadable rows cannot be hidden. In example data, hiding and showing again change only the open
page: nothing is sent, and a reload resets them.

**×** 让一项保持静默，直到原因或严重程度发生变化。连接和机器的详情里还可以选“1 小时内不再提醒”或
“明天再提醒”（到服务所在电脑时区的次日零点）；原因或严重程度变化会让它提前重新出现。名称、观测时间和错误
输出文本变化不会重新提醒。问题解决后，下次采集、机器检查、对这些项目的操作、连接或机器的编辑/删除，或扩展更新
会清除其已保存的确认状态。无法读取的确认记录也会在清理时删除；读取仪表盘不会删除保存的状态。

隐藏的项目在“需要你处理”卡片下方列出名称（**已隐藏：…**），每项可以“重新显示”，并写明隐藏到什么时候。
状态保存在服务端，所有查看者共享。后台任务故障和无法读取的数据行不能隐藏。示例数据中，隐藏和重新显示只改变当前
页面：不发送任何请求，刷新后复原。

`gpu_count_unknown`, `partitions_unavailable` and `instances_skipped` count as partial data, even
when the gap is permanent.

## Job times / 任务时间

Submitted and started times are shown when the scheduler reports them. Times with an
explicit offset are displayed in the viewer's timezone; times without an offset stay
labelled as scheduler time. A pending Slurm start estimate is not an actual start.
For pending jobs, waiting time runs from submission to the last observation, not the
current clock, so an old sample never implies that the job is still waiting. Missing or
unreliable times stay unknown. A job's **Details** leave out a submitted, started or waiting
time that is unknown rather than invent one.

调度器报告提交或开始时间时，界面会显示这些时间。带时区偏移的时间转换为查看者所在时区；
没有偏移的时间保留“调度器时间”标注。Slurm 排队任务的预计开始时间不视为实际开始时间。
排队任务的等待时长从提交时间计算到最后一次观测，不延伸到当前时刻，因此旧数据不会暗示任务仍在等待。
缺失或不可靠的时间保持未知；任务的“详情”里不列出未知的提交、开始和排队时间，不做推测。

## Job lifecycle and History

History shows one reconciled ending per job attempt, with a scheduler outcome where
available. Jobs that start and end between collections can be found in terminal history.
A job leaving the queue is not assumed successful: sources without accounting say
**Ended; this cluster does not say how.** With history, an unmatched departure waits for the next successful accounting
collection before being reported as unknown, bounded by 24 hours during an outage. A later accounting row does not announce it twice.

End times with offsets are displayed in the viewer's timezone; the hover text states
how many minutes later ComputeDeck observed the ending. Without a reliable end time,
the time reads **seen …**: when ComputeDeck noticed. History sorts the fetched page by event time.
The Failed tab still reads the existing 24-hour failure list. Kubernetes container
failures remain in that list while a pod is running. When the pod disappears without a
terminal record, its last observed container failure supplies the ending, unless it
predates the job start. A reported terminal outcome takes precedence. Container failures
also retain their `job.failed` notifications while the pod is running or when it later
succeeds. Pre-upgrade History rows remain visible alongside new endings.

After an observation gap, completed, cancelled and unknown endings remain visible and
deliverable; Notifications groups catch-up messages. Only the upgrade baseline stays silent.
When accounting cannot cover the full unobserved period, unknown outcomes explain that
lookback limit instead of implying the scheduler has not reported the job.

中文：历史为每次任务结束显示一条记录，优先使用调度器报告的结果与带时区的结束时间。
没有记账能力时会明确说明结果不可用；有历史能力时等待下一次成功的记账采集，记账中断期间最多等待 24 小时。悬停可查看观测延迟，
未知结束时间不会伪装成精确时间。失败标签页仍保留原有的 24 小时失败记录。
Kubernetes Pod 运行期间的容器失败保留在失败列表中；Pod 消失且没有终态记录时，使用此前观测到的容器失败作为结果，但不使用早于任务开始的失败。已有终态记录优先。
Pod 运行中或最终成功时，此前的容器失败仍产生 `job.failed` 通知；升级前的历史记录继续显示。
观测中断后的完成、取消和未知结果仍可见并发送通知，由“提醒”合并补收消息；仅升级基线保持静默。
记账窗口无法覆盖完整空档时，未知结果会说明历史查询范围的限制。

## History / 历史

**History** is the second tab of Jobs. It lists what ComputeDeck saw change, grouped by day.
It opens on **Jobs**; choose **Failed**, **Connections**, **Changes** or **All** and a cluster,
search names, job IDs, nodes, users and clusters, and choose **Last 24 hours**, **Last 7 days**,
**Last 30 days** or **One day**. The choices stay in the address, where `type=gaps` also lists only
the times without data. In a job's details, **All history of this job** shows only that job
(`job_filter` in the address; `job` still opens a job that is listed now). Search finds the rows
that hold every word you typed; it ignores case for ASCII letters, and other characters match exactly.
A word that is a job's whole ID finds that job alone: `48200_3` is not `48200_30` as well. A word
that begins with a digit matches where a number begins: `1` is in `stage 1` and `stage10`, not in
`48211` or `v1`.

When the chosen range or day has no match, History looks over all it keeps (30 days), says on which
day the latest match is and offers **Show 30 days**. When there is none, it says that the record,
which starts with the first collection, does not hold it. The scheduler's own accounting may.

Each row says what happened and when; a job that ended says when it began as well, with the day
where that was another. A row of several events opens to show each of them, and a
day's lost and restored connections fold into one **Connections** line. A job opens its panel: the
live job while it is listed, otherwise the record made when it ended. Other rows open in place, with
**Open connection** or **Open machine**. End times use your timezone when an offset is known;
otherwise they are labelled as scheduler time. A time marked **seen** is when ComputeDeck noticed
the change, not when it happened. Hover a time for the full date. **One day** also lists the runs
that began before it was over and ended later, each once, by its end and with its date; runs that
are still going are under Jobs.

**Load older** goes further back without splitting a group. What arrives while you read stands
behind an **… new** button. Loading, a failed request with a retry, an empty history and a filter
with no matches are told apart; a failed request keeps the rows already shown. The range uses the
event's own time, so a job whose end was noticed late can fall outside it. Failures that were
found during the first refresh of a new connection are listed under Jobs, not in History.

中文：**历史**是任务页的第二个标签，按日期列出 ComputeDeck 看到的变化。打开时只列任务，也可以选“失败”“连接”
“改动”“全部”，按集群筛选，搜索名称、任务 ID、节点、用户和集群，选择“近 24 小时”“近 7 天”“近 30 天”或“指定日期”；
这些选择保存在地址里，`type=gaps` 只列没有数据的时段。任务详情里的“这个任务的全部历史”只看这个任务（地址里是
`job_filter`；`job` 参数仍用于打开当前列出的任务）。搜索结果包含输入的每个词，忽略 ASCII 字母的大小写，其他字符按原样匹配；
某个词正好是一个任务的完整 ID 时只找这个任务（`48200_3` 不会带出 `48200_30`）。以数字开头的词从数字的开头匹配：
`1` 能匹配 `stage 1` 和 `stage10`，不匹配 `48211` 或 `v1`。

所选时间范围或日期里没有匹配时，历史页会查找保留的全部记录（30 天），写明最近匹配的一条在哪一天，并提供“查看 30 天”。
全部记录里也没有时，会说明记录（从第一次采集开始）里没有；调度器自己的记账里可能有。

每行写明发生了什么和时间；已结束的任务同时写开始时间，不在同一天时带日期。合并的一行可以展开逐条查看，同一天里连接的断开和恢复合成一行“连接”。点开任务会
显示详情：任务仍在列表中时显示当前状态，否则显示结束时留下的记录；其他行原地展开，带“查看连接”或“打开机器”。
已知时区偏移时，结束时间按本地时区显示，否则标明为调度器时间。没有自身时间的事件，标出的是
ComputeDeck 看到它的时间，不是变化发生的时间。悬停时间可看完整日期。“指定日期”还会列出当天已在运行、之后才结束的任务，
每次运行只列一次，写结束时间并带日期；仍在运行的见任务页。

“加载更早的记录”不会拆开同一组。阅读期间出现的新记录收在“…条新记录”按钮后面。加载中、请求失败（可重试）、
没有历史和没有匹配项分别说明；请求失败时保留已显示的内容。时间范围按事件自身的时间计算，较晚才发现结束的任务
可能不在范围内。新连接第一次刷新时发现的失败列在任务页，不在历史里。

## Observation gaps / 观测空档

When a job source goes unobserved long enough to risk missing history, History shows a grey
**No data for …** row. Opening it gives the interval between the two observations and, where a
known history window does not cover it, which earlier failures could not be checked. Unknown windows and unavailable history never imply complete
coverage. Slurm and PBS check 24 hours; LSF is limited by its readable `CLEAN_PERIOD`
(at most 24 hours); Kubernetes cannot recover deleted pods. Collection lookbacks and
the Failed tab are unchanged. Normal daily scheduling does not produce a gap each day.
With a known history window, a gap must exceed the largest of the window minus one
hour, one collection interval plus 15 minutes, and one hour. For example, a daily
source produces a row after 24 hours 15 minutes; a one-hour window with a 10-minute
interval produces one after an hour. Unknown or unavailable history instead requires
a gap longer than both one hour and two collection intervals.

A separate row, **Off or asleep for …**, appears when more than five minutes pass between
service heartbeats. Source gaps covered by that
service gap are suppressed unless a known history window leaves part of the unobserved
period unchecked. In that case the source warning remains alongside the service gap.
An unknown history window adds no coverage boundary, so the covering service gap is shown
alone. These are History records, never notifications; plugins must explicitly subscribe to `source.gap` or `service.gap`. Cloud and SSH-host sources
do not produce source gap events.

中文：任务来源长时间未被观测时，历史里出现一行灰色的“连接曾中断…”。点开可看两次观测之间的完整区间，
以及（已知的历史窗口覆盖不到时）哪个时间之前的失败记录无法检查。
历史窗口未知或本次历史采集失败时，不会暗示记录完整。Slurm 和 PBS 检查最近 24 小时；
LSF 受可读取的 `CLEAN_PERIOD` 限制，最多 24 小时；Kubernetes 无法恢复已删除的 Pod。
采集回溯范围与失败标签页保持不变，正常的每日采集不会每天生成空档记录。
历史窗口已知时，空档必须超过以下三者中的最大值：历史窗口减一小时、一个采集间隔加 15 分钟、一小时。
例如，每日采集的来源超过 24 小时 15 分钟后才显示空档；历史窗口为一小时且每 10 分钟采集时，超过一小时后显示。
历史窗口未知或历史不可用时，空档必须同时超过一小时和两个采集间隔才会显示。
服务心跳间隔超过五分钟时，会单独出现一行“关闭或休眠了…”，
被服务空档覆盖的来源空档通常不再单独显示；如果已知记账窗口无法覆盖完整的未观测区间，
仍保留来源空档以说明无法检查的历史。窗口未知时没有额外的覆盖边界信息，仅显示覆盖该区间的服务空档。
这些记录只出现在历史中，不触发通知；
插件需明确订阅 `source.gap` 或 `service.gap`。云来源和 SSH 主机不生成来源空档事件。

## Understanding a failure

A failed job's row on Jobs or Overview opens its panel. It leads with the cause: the scheduler's
own verdict (time limit, CPU memory, node, preemption, cancellation) or, for a program that stopped
with an error, the error line found in its log. A line of advice follows, on Slurm with the command
to submit again. Where Slurm tells the folder the job was submitted from and its script, it is one
line to paste once you are logged in, since `sbatch` hands the job the environment it is run in:
`cd /home/alice/vision && sbatch -p gpu -q normal -A demo-lab --mem=192G train.sh`.
It asks for the partition, QoS and account the job had; add the other options you gave sbatch.
Slurm counts GPUs, memory and cores for each node or task, so those stand in the line only for a job
on one node, and the cores only where it ran one task there. A
`--wrap` job has no script, and a command with arguments or a script path with spaces is not read as
one: the line then keeps `YOUR-SCRIPT.sh` for you to name. Where the folder is not known either, the
command is bare, to run in your script's folder. Of an array it runs only the tasks that failed
(`--array=1-59`), and it leaves out a node that failed under a job on one node (`--exclude`).
Where the job's QoS does not allow the longer time, it names another of yours that does. Above the
command, the panel says so when a limit of yours is full there now, as **Where to run** does: how
many of your jobs may run or be queued, or how many GPUs you may hold. A checkpoint named in the log
of a job that ran out of time is named in the advice; a new job starts over unless your script loads
it. Then come **Copy error** and, when the failure is blamed on
memory, time, a node or preemption, **Where to run it**. **Details** holds the end time, exit code,
the scheduler's reason code, user, queue, CPU cores, submitted and started times, time limit, the
folder it was submitted from, log path and when it was last read; what is unknown is left out.
**Log** reads the end of a Slurm job's log by itself.

Signal 9 reads **Killed, often for using too much memory** and status 127 **A command was not
found**; neither is guessed when the scheduler gave a reason. Exit statuses 1–125 are program errors
even with a reason, PBS negative codes are scheduler codes, and other raw codes stay **Cause not
reported**. Exit 137 alone is never treated as proof of running out of memory.

Slurm reads the accounting time limit, PBS reads requested walltime and the output path (including
any host prefix), and Kubernetes reads the pod deadline. LSF limits and log paths remain
unavailable; Slurm does not query version-sensitive stdout/stderr fields. On Slurm, **Commands for a
terminal** lists `sacct`, `scontrol` and the log command for the job. For a job that has left the
queue on PBS, LSF or Kubernetes, **Copy inspection command** copies `qstat -fx`, `bhist -l` or
`kubectl describe pod`. ComputeDeck never runs any of them. Unknown outcomes on clusters without
history offer no inspection command.

Job rows in History, including those inside a folded row, open the record made when the job ended
(`?event=<id>` in the address), so they still work after the job leaves the 24-hour failure list,
within event retention. **Recorded** says when ComputeDeck noted it. Where the cluster does not say
how a job ended, the panel reads **Ended; this cluster does not say how. Last seen …** and keeps the
reason it is unknown. A missing or expired event says it is no longer there.

中文：任务页或总览里失败任务的一行打开任务详情。开头是原因：调度器给出的结论（超时、CPU 内存、节点故障、被抢占、
取消），程序出错退出时则是日志里找到的错误行。下面是一条建议，Slurm 上附上重新提交的命令。Slurm 给出提交目录和脚本时，
它是登录后可以直接粘贴的一行（`sbatch` 会把当前环境带给任务，所以请先登录）：
`cd /home/alice/vision && sbatch -p gpu -q normal -A demo-lab --mem=192G train.sh`。
分区、QoS 和计费账户与原任务相同；当时给 sbatch 的其他选项请自己加上。Slurm 按节点或进程计算 GPU、内存和核数，
所以只有单节点任务的命令里才写它们，核数还要求任务只有一个进程。`--wrap` 任务没有脚本，带参数的命令和路径里有空格的
脚本也不当作脚本读取：这时保留 `YOUR-SCRIPT.sh`，由你填写脚本名。目录也不知道时只给出 sbatch 命令，请在脚本所在目录运行。
任务数组只重新运行失败的子任务（`--array=1-59`），单节点任务所在的故障节点会被排除（`--exclude`）。原来的 QoS 不允许更长的时间时，
改用你的另一个允许的 QoS。你在那里的某项配额（可运行或可排队的任务数，或可占用的 GPU 数）现在已满时，面板会在命令上方说明，
与“找空卡”一致。超时任务的日志里提到检查点时，建议里会写出它；脚本不加载它，新任务就从头开始。然后是“复制错误信息”；
原因归于内存、时间、节点或抢占时还有“找空卡”。“详情”里有结束时间、退出码、
调度器原因代码、用户、QoS、CPU 核数、提交和开始时间、时限、提交目录、日志路径以及上次读取时间，未知的不列出。“日志”会自动
读取 Slurm 任务日志的末尾。

信号 9 写作“被强制结束，常见原因是内存不足”，状态 127 写作“找不到某个命令”；调度器给出原因时两者都不作推测。
1–125 是程序出错的退出状态，即使有原因文本也是如此；PBS 负值属于调度器代码，其余退出码写“原因未知”。
仅凭 137 不推断内存不足。
Slurm 读取记账时间限制，PBS 读取申请的运行时限及输出路径（保留主机前缀），Kubernetes 读取 Pod 截止时长。
LSF 暂不读取限制与日志路径；Slurm 不查询依赖版本的标准输出或错误路径字段。Slurm 任务的“终端命令”列出
`sacct`、`scontrol` 和查看日志的命令；PBS、LSF 和 Kubernetes 上已离开队列的任务可用“复制检查命令”复制
`qstat -fx`、`bhist -l` 或 `kubectl describe pod`。这些命令 ComputeDeck 都不会执行。没有历史能力的集群，
其结果未知的任务不提供检查命令。

历史里的任务记录（含合并行展开后的子项）通过地址里的 `?event=<id>` 打开结束时留下的记录，任务离开 24 小时
失败列表后，在事件保留期内仍可打开。“记录时间”是 ComputeDeck 记下它的时间。集群没给出结束原因时，详情写
“已结束，这个集群没给出结束原因。最后一次看到是…”，并保留未知的原因。不存在或已过期的事件会说明已经不在了。

## Job arrays

Jobs and Overview show two or more listed tasks with the same cluster and array id as one row,
**… tasks**. Filtering by tab, cluster or search happens first, so the row covers only the matching
tasks; a single matching task stays an ordinary row. Searching matches the array id as well as task
ids. The counts on Jobs and Overview count rows: a run is one job.

The row says how many tasks are running, queued and paused, why the queued ones wait, and by when the
running ones will have ended. Any stale task puts the run under **No current data**. CPU and elapsed
totals are not inferred; inspect the individual tasks.

Click or press Enter on a row to open the run (`?array=<cluster>:<array_id>` in the address). It
lists all currently listed tasks of that array, independently of the page filters, including retained
last-known jobs, grouped by cause or state; the first 8 of a group show, then **Show … more** and
**Show all**. Opening a task shows its job panel; Back returns. A failed run offers a command that
submits again the failed tasks of its most common cause, to copy. The panel follows membership on each poll, and says so
when the array is no longer listed. It does not run scheduler commands.

Under **Failed, last 24 h**, failures of one array, or of one job name, on a cluster fold into one row
with the count, the causes and the latest end. It opens the run for an array, or the latest of the
jobs.

任务页和总览把同一集群、同一数组中至少两个已列出的子任务合并为一行（**…个子任务**）。先按标签、集群和搜索条件
筛选，再分组，因此这一行只包含匹配的子任务；仅匹配一个时仍显示普通任务行。搜索同时匹配数组 ID 和子任务 ID。
任务页和总览里的数字按行计算，一次数组提交算一个任务。

这一行写明运行中、排队中和已暂停的子任务数，排队的在等什么，运行中的最晚何时结束。任一子任务数据过期时，整行
归到“暂无最新数据”。CPU 和运行时长不推算总数，请查看单个子任务。

点击一行或按 Enter 打开这次数组提交（地址里是 `?array=<cluster>:<array_id>`）。它不受页面筛选条件限制，列出
当前列出的全部子任务（含保留的上次观测任务），按原因或状态分组；每组先显示 8 个，可“再显示 … 个”或“显示全部”。
打开子任务进入任务详情，返回可回到数组。失败的数组给出一条命令，只重新提交最常见原因下的那些失败子任务，供复制。每次轮询更新成员，
数组不再列出时明确提示；不执行调度器命令。

“失败（近 24 小时）”下，同一集群上同一数组或同名任务的失败合并为一行，写明数量、原因和最晚结束时间。数组打开
这次提交，同名任务打开最近的那一个。

## History collection groups / 历史采集合并

History folds three or more events of the same type and source collected together into one row with
their count. Open it to see them; with more than 12, the first 10 show and **Show … more** brings the
rest. The service sends the first 50 with the row (failures first, then unknown outcomes, rarer
outcomes before common ones, newest first) and the rest are read from the log. The row's count and
times cover the whole group. Known job times
always take precedence: children retain their own end/start times, and a group whose
children all have known times shows their first-to-last range. Only children without a
known time use the previous-success-to-observation window after a gap; a group containing
such children also shows that window. Equal range endpoints display a single time.
Unknown times keep their observation-time labels, including on group rows when any
child lacks its own time, even without a collection gap. Grouping does not change job
or failure totals.

历史将同一来源、同一类型、同一轮采集中的三个及以上事件合为一行并写明数量。点开查看；超过 12 条时先显示
10 条，“再显示 … 条”取回其余。服务端随行返回前 50 条（失败优先，其次结果未知，同类里少见的结果在前，新的
在前），其余从日志读取。合并行的数量和时间覆盖整组。
已知任务时间优先：子事件显示自身结束或开始时间；全部子事件时间已知时，合并行显示
最早至最晚时间。只有时间未知的补收事件及包含这些事件的合并行，才显示上次成功采集
至本次观测的区间；区间起止相同时只显示一个时间。未知时间保留观测时间标注；
只要任一子事件自身时间未知，合并行也显示该标注，即使没有采集中断。
合并展示不改变任务数或失败总数。

## Your changes / 你的更改

History also lists the successful changes you make in ComputeDeck: adding, editing, pausing,
resuming or removing connections; adding, editing or removing reading machines and hand-added
machines; switching add-ons on or off or saving their settings; and importing configuration. These
are grey rows, separate from job outcomes and collection gaps. Open one for its facts and, while the
connection or machine exists, **Open connection** or **Open machine**. The recorded name is the name
at the time of the action. Installed add-ons use their current localized name; removed ones keep the
recorded name. Saving unchanged source, machine or add-on settings produces no row.

Records keep the names of the changed fields, never their values; add-on settings keep no names.
Opening an edit shows **Changed** with those fields; a pause or resume lists only other fields that
changed with it, and added, removed, add-on and import rows list none. Imports produce one summary
with counts. Pausing and immediately resuming keeps both records. These records are kept for 30 days
and never trigger notifications or plugin handlers. Language and server-name preferences do not
produce records. History requests `include=changes`; API event lists omit them unless requested
explicitly.

历史还列出你在 ComputeDeck 中成功保存的改动：添加、编辑、暂停、恢复或移除连接；添加、编辑或移除远程采集机和
手动添加的机器；开启、关闭扩展或保存扩展设置；以及导入配置。这些灰色记录与任务结果、采集空白分开显示。点开可看
详情，连接或机器还在时带“查看连接”或“打开机器”。名称保留为操作发生时的名称。已安装的扩展使用当前语言的名称；
已卸载的保留记录时的名称。保存未改动的连接、机器或扩展设置不会产生记录。

记录只保留改动的字段名，不保留字段值；扩展设置连字段名也不记录。点开一条编辑记录，“已更改”一栏写明这些
字段；暂停或恢复记录只列出同时改动的其他字段，添加、移除、扩展和导入记录不列字段。每次导入只生成一条带数量的
摘要。暂停后立即恢复会保留两条记录。这些记录保留 30 天，不会触发通知或插件处理程序。语言和服务器名称偏好设置
不产生记录。历史会请求 `include=changes`；API 默认不返回这些记录。

## Notification delivery / 通知发送状态

Notifications refreshes its recent-message log about every 30 seconds while the page is
visible and the add-on is on. A configured channel whose latest recorded attempt in the
last 24 hours failed appears under **Needs you** as **Messages to … are not arriving**.
Pending retries count too. **Fix** goes to that channel on Notifications. A later successful
attempt or test clears it; switching the add-on off hides it.

An event opened in History shows the recorded outcomes under **Notifications**: **Sent**,
**Not delivered**, **Suppressed**, **Grouped** or **Dropped**. Grouped means included in a digest,
not delivery success; mixed outcomes can mean different rules or channels. Channel delivery results
are shown on the digest leader and aggregate row; siblings show Grouped rather than implying each
had a separate message. Suppressed siblings retain the rate-limit status. Outcomes use the retained
500-row log, so a missing label means unknown. History reads these outcomes when it loads the rows;
**Messages sent** on Notifications has the automatically refreshed log. Example mode shows fictional
outcomes and a failing Team alerts channel, without reading live deliveries.

中文：“提醒”页面在可见且扩展开启时，约每 30 秒刷新发送记录。已配置渠道在最近 24 小时内的最后一次发送尝试
失败时，“需要你处理”里出现“发到…的消息没有送达”，等待重试的失败也包括在内。“修复”打开“提醒”页面上的这个渠道；
之后发送或测试成功会清除这一条，关闭扩展会隐藏它。

在历史里打开一条事件，“通知”一栏写明记录到的状态：已发送、未送达、已静默、已合并或已丢弃。已合并表示包含在
摘要中，不代表发送成功；多个结果可能来自不同规则或渠道。摘要首条事件和汇总行显示消息发送结果，其余事件仅显示
“已合并”，避免误以为每个事件都单独发送了消息；限流事件仍显示“已静默”。状态来自保留的最近 500 条日志，未显示
状态表示未知。历史加载记录时读取这些状态；“提醒”页面的“发送记录”会自动刷新。示例模式使用虚构状态和发送失败的
Team alerts 渠道，不读取真实发送记录。

### Per-GPU SSH availability / SSH 单卡可用状态

A machine's panel lists each GPU that an SSH source read, under **GPUs**: **Free**, **Busy**,
**Busy, processes not visible** or **Unknown**, with its use and memory, and up to two owners with
their process counts and memory. Use and memory that were not read are unknown. Owners sort by memory
(unknown last), then process count. Owner totals cover only the shown processes when the 16-process
cap is reached; PIDs are not displayed. The list has its own reading time (`gpus_observed_at`), which
probes never refresh; readings without one say **Update time unknown**.

Where to run lists a running SSH-source machine as a place of its own beside the clusters, from GPU
readings no older than twice the collection interval. Missing instances are excluded, and older
readings are counted in one line (**… machines have no recent GPU reading.**). Only `in_use: false`
counts as free; unknown states or models keep the free count a lower bound. A machine has no queue
(**No queue**), and one without a matching GPU says so. Where some GPUs are known free, **Copy SSH
command** copies a setup that selects the known-free indexes in ascending order, up to the requested
count; with fewer free, the button says how many of the requested it copies. The copied setup is one
command: `ssh -t lab-server 'export CUDA_DEVICE_ORDER=PCI_BUS_ID CUDA_VISIBLE_DEVICES=2; exec "${SHELL:-sh}" -l'`.
Pasting it opens an SSH shell with the selected GPU settings; run your command in that shell.
Copying runs nothing and reserves no GPU. SSH hosts do not appear in the paid-cloud idle list.
A hand-added machine is listed the same way, from a check less than twenty minutes old; its
reading says which GPUs are taken, not by whom. With no cluster and no machine to offer, the
page lists the machines there are and why none can take a request: not connected, not read yet,
automatic reading off, listed by a cloud account, or without a recent reading.

机器详情的“GPU 明细”逐卡显示 SSH 连接读到的 GPU：空闲、使用中、使用中但进程不可见或未知，以及利用率、
显存和最多两位用户的进程数与显存。没读到的利用率和显存记为未知。用户按显存用量（未知排最后）、进程数降序排列。
可见进程或空进程列表下达到 max(1024 MiB, 总显存的 5%) 的用量表示使用中；只有空进程列表且已知显存低于阈值才是
空闲。进程不可读，或没有可见进程且显存未知时，状态保持未知。任一卡未知都会使机器的总使用量未知。每卡最多保留
16 个进程，超出时说明用户合计仅覆盖已显示的进程；不显示 PID。单卡列表使用独立采样时间，探测不会刷新它；没有时间
的旧读数写“更新时间未知”。

“找空卡”把运行中的 SSH 来源机器和集群并列，只采用最近两个采集周期内的单卡读数；不再报告的实例不参与，
读数过旧的另起一行写明数量（“… 台机器最近没读到 GPU 状态。”）。只有 `in_use: false` 计为空闲，未知的卡或型号
使空闲数成为下界。单台机器没有队列（“无队列”），没有匹配 GPU 的机器会写明。有已知空闲卡时，“复制 SSH 命令”按
编号升序选取它们，最多选取请求数量；不足时按钮上写明选取数量和请求数量。复制内容是一条 SSH 命令，会在远端设置
`CUDA_DEVICE_ORDER=PCI_BUS_ID` 和 `CUDA_VISIBLE_DEVICES`，然后打开 shell；粘贴后在该 shell 中运行你的命令。
复制操作不会执行命令或预留 GPU。SSH 主机不出现在付费云实例的低利用率列表中；手动添加的机器在最近一次检查不超过 20 分钟时
同样列出，读数只说明哪些卡被占用，不说明被谁占用。没有集群、也没有可提供的机器时，页面列出现有机器和各自的原因。

The partial-total reason `summary_gpu_processes_unavailable` means GPU use could not be
read on every GPU, whether because processes were unreadable or memory was missing without
visible processes. The reason code is unchanged; it does not imply the process query failed.

部分总量的原因码 `summary_gpu_processes_unavailable` 表示部分 GPU 的使用情况无法读取：
可能是进程不可读，也可能是没有可见进程且显存缺失。原因码保持不变，并不表示进程查询一定失败。

### Copying requests and reusing job shapes

Where to run offers the command on Slurm queues that have room, may wait, wait for your
own jobs or are full now, or are over your limit only until your own jobs end, unless a per-job
rule decides the verdict or the time limit is unknown. It copies only; the message confirms that nothing was submitted. The command is
`sbatch <flags> your-job.sh`, with the name of your own script to put in. Compared from a job,
through its panel or its button, it is the command the panel gives: where Slurm tells the folder and
script, `cd <folder> && sbatch <flags> <script>`; of an array it names the task or tasks it was
opened for (`--array`); it leaves out a node that failed (`--exclude`); and on the job's own cluster
it keeps the partition and account. The menu beside
it chooses the flags alone, or a new script instead: one command that writes `your-job.sh`
with these flags as `#SBATCH` lines, and a second that submits it once your own command
stands in its last line. The choice is remembered in this browser when storage is available.
A place on another cluster than the job you started from says that its code and data have
to be there first.

QoS always comes from the selected option when its name can be used safely in a flag.
Model spelling comes from current scheduler node records for this cluster, regardless of
node health: a case-insensitive match must yield exactly one safe spelling. The partition
requires an unambiguous value from your own current jobs or recent failures in that QoS;
the account is the one your latest job there used, and a note names the others you have
used. Current jobs from any twin login with the same cluster and username can provide
evidence. A partition also needs a currently observed usable matching node, large enough for its
share of any memory asked for. Missing or unsafe flags are combined into one visible note. Model
omissions, multi-node layout and zero-time notes stay separate; no copied format
contains these notes. A model containing spaces, or without one unambiguous current
spelling, is omitted with a note to add the model before submitting. Generic GPU counts
and entered run time come from the request. The run time is read as it is written: `12`, `12h`,
`1,5`, `2 days`, `12:00` (hours and minutes here, though Slurm reads it as minutes and seconds),
`1-12` (days and hours) or `1-12:00:00`. The field keeps what you typed and says what it read; for
what it cannot read it says why, and there is no command to copy. Positive hours round to the nearest minute
(at least one minute); zero is omitted because Slurm would interpret it as unlimited. Without a run
time, a note says that the queue's default time limit applies. The page's first question asks for
8 hours where a queue states how long a job may run, so that the shortest queue that fits is
named; after that it keeps your own last question. A line under a command for a new job says which
file its output goes to.
Node count is added only when every matching usable node has the same known GPU capacity
and the request exceeds that capacity and is an exact multiple of it; the GPU flag then
uses the per-node count, with one task a node and a note to start it with `srun`. A
request that comes from a job keeps its CPU cores for each GPU (`-c`) and its memory (`--mem`), read
from the cluster when the job is chosen; one that ran out of memory asks for one and a half times
what it had, and where the memory cannot be read a note says to add your own. Otherwise a known need
for multiple nodes is explained without inventing a layout. Review these partial flags before using them. PBS, LSF and
Kubernetes do not offer submission copying.

**Like a recent job** offers up to three buttons from your current jobs and recent failures, newest
first by submission time (end time for failures, else observation time), one for each different GPU
count, model and run time. A button fills the GPUs, the model and the job's time limit (twice it if
the limit stopped the job); unlisted or multiple models become a model-less request, and a run time
you typed yourself stays. A button for an array names one task (**train-sweep, task 0**), and its
command runs only that one. Pressing it again drops the job; asking for other GPUs releases the button. Pending and failed job panels link to the
same form (**Where to run it**, `#/plan?from=<job id>`), which also carries the memory to ask for.
From-only links resolve the job while it is available; explicit form parameters win and survive the
job leaving the list. A job that is not one of the buttons, or no longer asked for as it was, is named below them (**For …**), with
**View job** and a way to drop it. An unknown or zero GPU count asks you to enter one. A job still
queued is compared with the other places; neither queue counts nor ranking are adjusted.

中文：“找空卡”在 Slurm 的“有空位”“可能要排队”“需等你的任务结束”和“现在已满”队列上提供命令（“超出个人配额”但只需等自己的任务结束时也提供），
由每任务规则决定或时限未知的队列除外。操作只复制，提示明确说明没有提交任何任务。复制的命令为 `sbatch <参数> your-job.sh`，请换成自己的脚本名。
从某个任务出发时（经任务详情或它的按钮），给出的就是任务详情里的命令：Slurm 给出提交目录和脚本时为 `cd <目录> && sbatch <参数> <脚本>`；
任务数组会写明针对哪个或哪些子任务（`--array`）；出故障的节点会被排除（`--exclude`）；在原集群上沿用原来的分区和计费账户。
旁边的菜单可改为只复制参数，或改为“新脚本”：第一条命令写出带 `#SBATCH` 参数的 `your-job.sh`，在最后一行填好自己的命令后，用第二条命令提交。格式偏好在浏览器允许时保存。
换到另一个集群时，会提醒先把代码和数据复制过去。
QoS 始终来自所选选项，只要名称可安全用于参数。型号写法来自该集群当前的调度器节点记录，
不受节点健康状态影响：忽略大小写匹配后必须只有一种可安全用于参数的写法。账户和分区仍需
同一集群、用户名和 QoS 的当前任务或近期失败记录提供唯一值；任一相同账户的重复连接都可
提供当前任务证据。分区还必须出现在当前观测的、符合型号且可用的节点上；请求带内存时，节点还要装得下分到它的那一份。
未知或不安全的参数合并为一行提示，型号、多节点布局和零运行时间的提示保持独立；复制的
内容均不包含提示文字。包含空格或无法确认唯一当前写法的型号会省略，提示提交前补充。
GPU 数和运行时间来自表单。时长按照写法读取：`12`、`12h`、`1,5`、`2 days`、`12:00`（这里是小时和分钟，而 Slurm 会读成分和秒）、
`1-12`（天和小时）或 `1-12:00:00`；输入框保留你的原文并写出读到的时长，读不出时说明原因，也不给出可复制的命令。正数小时四舍五入到分钟（至少一分钟），零因在 Slurm
表示不限时而省略；没有填写时长时会注明将使用队列的默认时限。仅在所有匹配可用节点的 GPU 容量一致且已知、请求超过单节点容量并可整除时
添加节点数，同时把 GPU 参数改为每节点数量；其他已知多节点需求只提示，不推测布局。
从任务出发时还沿用它每张卡的 CPU 核数（`-c`）和内存（`--mem`），内存在选中任务时从集群读取；因内存不足失败的任务按原来的一倍半申请；读不到内存时提示你自己补上。
使用前请检查这些可能不完整的参数。PBS、LSF 和 Kubernetes 不提供提交参数复制。

“按最近任务填写”最多给出三个按钮，来自当前任务和近期失败记录，按提交时间（失败任务按结束时间，否则按观测时间）
从新到旧，GPU 数量、型号和时长不同才各占一个。按下会填入 GPU 数量、型号和该任务的时限（因超时结束的填两倍）；数组的按钮写明是哪一个子任务，命令只运行它；
未列出或多个型号按不指定型号处理；你自己填过的时长保留；再按一次取消参照，改了 GPU 数量或型号后按钮不再显示为选中。等待和失败任务的详情里也有“找空卡”
链接（`#/plan?from=<任务 ID>`），还会带上要申请的内存。仅含 from 的链接在任务仍存在时解析，显式填写的参数优先，
任务离开列表后仍保留。任务不在按钮里，或要求已经改动时，下面另写“针对 <名称>”，带“查看任务”和取消按钮。GPU 数未知或为零时需要你
填写。仍在排队的任务会和其他位置比较；队列数量和排序均不改变。

## Running cost estimates

**Cloud and machines** says what you pay **an hour now**, from `summary.spend` for the
selected group, before text-search filtering. The server computes the same figures for the
fleet, each group and each login. Only held instances from current, enabled cloud API listings
count, including third-party cloud drivers. A hand-added machine takes part only when an hourly
price was typed (including zero): `manual_state()` running counts its price; otherwise it
is listed with `summary_lifecycle_unknown`. Hand-added machines without a typed price are
neither counted nor listed as unknown; where **Cost** says what is not counted, it names the
running ones, here and read over SSH alike, as having no price set. A machine read over SSH takes part once its connection has a
**Price per hour**; without one, its rows and its source are outside spend, also when the source
failed or is stale. Disabled sources are excluded.

What is missing is named above the figure: machines without a known price or state, and the
connections that have no current data, with the words that totals may be higher. An unknown
total says so in words. Each currency has its own hourly total, never added to another. If
nothing priced is running and no cost is unknown, Cost says **Nothing you pay for is running
now.** The line is hidden in scopes with neither an enabled cloud API source nor a hand-added
machine with a typed price; the server decides this as `summary.spend.applies`. A supplied zero
price remains a known zero.

The state column says **Running for 3 d 4 h** from a provider's start or **Running for 2 h or
more** from what ComputeDeck saw. The cost so far is in the machine's panel, only when it is
known, with where the start comes from, the price of the whole instance and, for a known number
of GPUs, about how much each GPU costs an hour. Durations show days and hours, or whole minutes
below an hour, rounded down. The cost is the current price times the elapsed hours, **not a
bill**: it does not reconstruct past price changes or include storage and other charges.

`started_at` is used only as a provider-documented start of the current run: RunPod's
[`lastStartedAt`](https://docs.runpod.io/api-reference/pods/GET/pods) for RUNNING pods, and
EC2's [`LaunchTime`](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_Instance.html)
for running instances. Invalid or timezone-free values are unknown. EC2 reports no price: its
instances have a cost only once you [enter your own](drivers/aws-ec2.md). Vast.ai's
`start_date` is not used because its reset-on-restart semantics have not been confirmed.
Lambda, GPUhub and SSH sources do not supply a start. GPUhub prices are used only for single-GPU
containers: its API reference does not specify whether the hourly base price is per
GPU or per container. Multi-GPU containers and those with unknown GPU counts stay
unpriced pending confirmation (see [GPUhub](drivers/gpuhub.md)).

When no provider start is known, `seen_running_since` gives the time over which every
observation found the machine running. It carries only between observations at most two
collection intervals apart; a stop, uncertain state, disappearance, backwards time, observed
provider restart or longer gap resets it. Polling can miss a stop and restart, so this is never
a claim about the whole run. An unobserved start remains unknown. Hand-added machines do not
receive a stored observation window. When the source is stale, disabled, failed or lacks current
instance data, estimates stop at its last successful collection and say **as of** when. A
missing observation time leaves the cost unknown. What each day cost is described under
[Cost](#cost) below.

## 运行费用估算

**云和机器**写明现在每小时花多少钱，数值来自所选分组的 `summary.spend`，不受文字搜索筛选影响。
服务端统一计算全局、分组及各账号的结果。仅计入已启用且数据为最新、状态为
`running` 或 `reported_running` 的云 API 实例，包括第三方云驱动。手动添加的机器仅在
填写了小时单价（包括零）后参与费用统计：`manual_state()` 为运行时计入单价，否则
以 `summary_lifecycle_unknown` 列出。未填写单价的手动机器不计入，也不列为费用未知；其中正在运行的（通过 SSH 读取的机器同样），
会在“费用”的“未计入”一句里点名，说明未填价格。
通过 SSH 读取的机器，在连接里填写「每小时价格」后才参与费用统计；没有填写的，机器和连接都不计入，
连接过期或读取失败时也一样。
已停用的连接不计入。

缺少的内容写在金额上方：价格或状态未知的机器、暂无最新数据的连接，并说明实际合计可能更高。全部费用
未知时用文字说明。各币种分别汇总，绝不相加。没有已知单价的实例在运行、也没有未知费用时，
费用页显示「现在没有计费的机器在运行。」。所选范围内既无已启用的云 API 连接，也无填写单价的手动
机器时，隐藏整条费用说明；该显示条件由服务端 `summary.spend.applies` 统一提供。明确填写的零单价按已知零处理。

状态一列根据平台给出的启动时间写明已运行多久，没有启动时间时写明 ComputeDeck 至少看到它运行了多久。
到目前为止的费用在机器详情里，仅在已知时显示，并写明起始时间的来源、整个实例的单价，GPU 数量已知时
另列每张 GPU 每小时的大致价格。时长向下取整，显示天和小时，不足一小时显示分钟。费用等于当前单价乘以
时长，**不是账单**：不还原历史价格变动，也不包含存储及其他费用。

RunPod 和 EC2 使用平台记录的本次启动时间。EC2 不提供价格，[自己填写](drivers/aws-ec2.md)后才有费用。
其他平台仅使用连续观测窗口。GPUhub API 文档未说明小时基础价格是每 GPU 还是每容器，因此仅使用单 GPU
容器的价格；多 GPU 或 GPU 数未知的容器单价保持未知，等待确认（见 [GPUhub](drivers/gpuhub.md)）。

缺少平台启动时间时，`seen_running_since` 给出每次观测都看到机器在运行的时段。连续两次观测的间隔不得超过
两倍采集周期；停止、状态未知、消失、时间倒退、平台报告重启或更长的间隔会重新开始计算。轮询可能漏掉中间的
停止和重启，因此这不代表整次运行的时长。手动添加的机器不记录观测起始时间。连接过期、失败、停用或缺少
当前实例数据时，估算停在最后一次成功读取的时间，并写明截至何时；时间未知则费用未知。每天花了多少见下方
「费用」。

## Cost

Cost (`#/usage`) answers what the GPUs cost, over **Today**, **7 days** (the default),
**This week**, **Last week**, **This month** or **Last month**. One switch sets the period of the
whole page and stays in the link (`24h`, `7d`, `week`, `lastweek`, `month`, `lastmonth`; the older
`24` means Today, `72`, `3d` and `168` mean 7 days, and `30d` still opens the last 30 days). A
period is whole calendar days in the viewer's timezone. Weeks run from Monday to Sunday, and
months start at 00:00 on the 1st. When the record covers all of it, the period before is named for
comparison: a period that includes today against what had been spent by the same point of the one
before, Last week and Last month against the whole one before.

- **The answer** is one sum for each currency, the largest first; currencies are never added
  together. Where the record begins inside the period it says since when. Below it stands
  what runs now by the hour. One note at the top names what did not answer and says that
  totals may be higher.
- **Bars** show each day, or each hour of today, one chart for each currency. A week of bars
  carries its figures; point at a bar, or move to it with the arrow keys, to read the others. This
  month has a place for every day of the month. A day that lost more than a tenth of its time is shaded;
  a day without any reads **No data**, never zero.
- **What it went on** lists the platforms that cost money, and those with a machine whose
  price is unknown. A row opens to the machines that run now, with each one's price, how long
  it has run and what it cost, then those that ran in the period and are gone. Each line has
  its GPU-hours, and what no known machine explains is on a last line, **No known machine**.
  A price you entered is marked **your price**. What costs nothing is not listed.
- **GPU use** shows how busy the GPUs were, or how many were in use where nothing reports
  utilization, beside **GPU-hours by login** or by account.
- **Daily figures** holds the same numbers as a table. **Save as CSV** beside it saves the
  period shown for a spreadsheet: a line a day and platform with the date, name, GPU-hours,
  amount and currency. A day's lines add up to what the table says of the day. A name that a
  spreadsheet would run as a formula is saved with `'` before it.

With no price and no spend recorded, the page leads with GPU-hours instead of money.

Every sum is **estimated from the hourly prices observed while ComputeDeck was collecting; it
is not a bill**. Collection gaps, provider billing, storage charges and prices before
observation are not reconstructed. The sums are separate from each machine's own estimate,
which starts at its start time.

### How the sums are made

New history points keep the group figures already computed: known allocation, missing-source
counts, currency rates and cost uncertainty. Raw points are kept for 32 days, then one in
each ten minutes up to 63 days, so that a month can be compared with the one before. The
server adds up these raw points, never the thinned points of a chart: a sample holds until the next one,
for at most 30 minutes, whatever the period. The same hour therefore has the same GPU-hours,
spend and coverage in every period, and nothing is carried past the response time. Hours that
cross the edge of a day are shared between the days, including timezone offsets and changes to
summer time. A machine that still runs is also counted for the time inside the record that was
not read: at its price, as it was billed then too, and with its GPUs, as it held them. Machines
whose GPUs are not measured, or only as the host's, add no GPU-hours.

Where something in the period was not measured, the figures may be higher. Money is rounded to
the nearest unit shown and GPU-hours down, and the lines a row opens to add up to the row. A
machine's GPU-hours are recorded priced or not; hours from before an upgrade that noted only
paid machines are under **No known machine**. Days before an upgrade and days without collection read **No
data**. A group that was collected but entirely unmeasured reads **Unknown**. Groups without
an enabled connection are left out of new samples even when their cloud instances are
retained, so paused groups leave missing time. Machines added by hand remain included. Spend
coverage means collection time, not proof that every price was known. Groups that are no
longer configured are marked “removed”.

### GPU-hours by login and by account

**GPU-hours by login** answers “whose were they”. A login is one enabled connection: a scheduler login
(its own running jobs), a cloud account (its held instances) or a GPU machine over SSH (every
user's GPUs on it, as **GPUs in use** does). Two scheduler logins with the same cluster and
username list the same jobs and count once. Machines added by hand have no login and appear
under their platform, so the rows add up to the groups. A login that has since been removed
keeps its recorded hours, marked “removed”.

When a scheduler reports accounts, **Account** shows one row for each cluster and account
(Slurm account, PBS `Account_Name`, LSF project, Kubernetes namespace), and the link keeps the
choice (`by=account`). It counts the GPUs of the configured logins' running jobs under each
job's account, not the account's use by other people. An account is no more certain than its
cluster: while any login of the cluster is not current, or a running job has no GPU count,
every account of that cluster may be higher than shown. Jobs without an account, cloud instances and machines
are not in this view, so it can add up to less.

Both begin with the first sample recorded after upgrading: earlier points hold cluster and
platform figures only, and are never split in proportion.

The example includes two currencies, a collection gap and history from before an upgrade,
three usernames on one cluster and three scheduler accounts. Its group figures add up to each
chart point's known allocation, and each group's logins and accounts add up to that group. A
gap starts at the last successful collection of its connection.

## 费用

「费用」（`#/usage`）回答 GPU 花了多少钱，时间范围可选「今天」「7 天」（默认）「本周」「上周」「本月」或「上月」。
一个开关决定整页的时间范围，并保存在链接中（`24h`、`7d`、`week`、`lastweek`、`month`、`lastmonth`；旧链接
`24` 即今天，`72`、`3d`、`168` 即 7 天，`30d` 仍显示近 30 天）。时间范围按查看者时区的完整日历日计算。
每周从周一到周日，每个月从 1 日 00:00 起。当记录足够完整时，还会写明上一时段的金额以便比较：包含今天的时段
与上一时段到同一时刻相比，「上周」和「上月」与再前一整周、整月相比。

- **答案**：每个币种一个总额，金额最高的在前，不同币种从不相加。如果记录从中途才开始，会写明
  从哪天算起。下面写明正在运行的机器每小时多少钱。页面顶部的一条说明写明哪些连接没有响应，以及
  实际合计可能更高。
- **柱形图**：每天一根，今天则每小时一根，每个币种一张图。一周的柱形直接标出数值；其他时候指向某一根，或用
  方向键移到它，就能看到数值。「本月」为整月的每一天留出位置。缺失
  超过十分之一时间的日期带底色，完全没有记录的日期显示「无数据」，不会当作零。
- **费用去向**：列出花了钱的平台，以及有机器价格未知的平台。展开后先列出正在运行的机器（单价、已
  运行多久、花了多少），再列出这段时间运行过、现在已经不在的机器。每行都有卡时；已知机器解释不了的
  部分放在最后一行「机器未知」。自己填写的价格标为「自填价格」。没有花钱的不列出。
- **GPU 利用率**：GPU 有多忙；没有利用率读数时显示使用中的 GPU 数。旁边是各账号或各计费账户的卡时。
- **每日明细**：同样的数字，以表格列出。旁边的「存为 CSV」把所选时段存成表格文件：每天每个平台一行，
  包含日期、名称、卡时、金额和币种；每天各行之和与表格一致。会被电子表格当作公式执行的名称，前面加 `'`。

没有价格也没有费用记录时，页面以卡时代替金额。

所有总额都是**根据采集期间观察到的小时价格估算，不是账单**。采集中断、平台账单、存储费和采集之前的
价格都不会补算。它们与每台机器从启动时间算起的估算分开。

### 总额如何计算

新的历史点保留已算好的分组数值：已知用量、未测量的连接数、各币种每小时费用和不确定项。原始记录保留
32 天，之后每十分钟留一条，最长 63 天，以便本月与上月比较。服务端直接累加原始记录，不使用图表抽稀后的数据：每个采样保持到下一次采样，最长 30 分钟，
与所选范围无关。因此同一小时在任何范围内的卡时、费用和覆盖率都相同，也不会超过响应时间。跨过零点的
小时按比例分给两天，并兼顾时区与夏令时。仍在运行的机器，记录范围内没有读到的时间也按其单价计入，
因为那段时间同样在计费。

时间范围内有未测量的部分时，实际数值可能更高。金额按显示精度四舍五入，卡时向下取整，展开的各行之和
等于所在平台的数值。机器的卡时不论有无价格都会记录；升级前只记录了付费机器，那段时间的部分归在
「机器未知」。升级之前以及没有采集的日期显示「无数据」。已采集但完全没有测量到的组显示「未知」。没有启用连接的组不写入新采样，即使保留了
云实例，暂停期间也保持缺失；手动添加的机器仍会记录。费用的覆盖率只表示采集时长，不保证所有价格都
已知。已不在配置中的组标注「已移除」。

### 各账号和各计费账户的卡时

**各账号的卡时**回答“是谁用的”。一个账号就是一个启用的连接：调度器登录（只含它自己的运行任务）、
云平台账号（其持有的实例）或通过 SSH 连接的 GPU 机器（与「使用中的 GPU」一样，包含该机器上所有用户的
GPU）。同一集群、同一用户名的两个调度器登录看到相同的任务，只计一次。手动添加的机器没有账号，按
所属平台显示，因此各行之和等于各组。已移除的账号保留已记录的卡时，并标注「已移除」。

调度器报告计费账户时，可切换到「计费账户」：每个集群和计费账户一行（Slurm account、PBS `Account_Name`、LSF
project、Kubernetes 命名空间），选择保存在链接中（`by=account`）。它统计已配置登录的运行任务在各计费账户
下占用的 GPU，不是该计费账户下其他人的用量。计费账户不会比所在集群更确定：只要该集群有登录不是当前数据，或
有运行任务缺少 GPU 数量，该集群所有计费账户的实际数值都可能更高。没有计费账户的任务、云实例和机器不在此视图中，因此
合计可能更小。

两种拆分都从升级后记录的第一个采样开始：更早的历史点只有集群和平台的数值，不会按比例拆分。

示例包含两种币种、一次采集中断和升级之前的历史，同一集群上有三个用户名，另有三个计费账户。各组之和
等于图表每个点的已知用量，各组的账号与计费账户之和等于该组。空档从该连接最后一次成功采集开始。

## Sustained low GPU use

The app calls a machine **idle** when its GPU use stays low. This is an observation hint, not a
claim that the machine is safe to stop.
The default threshold is strictly below 10% over at least 60 minutes (change it under **Idle
machines** in Settings). At least three
actual readings must cover that window, every mean and available per-GPU maximum must
stay below the threshold, and no gap may exceed twice the expected collection interval.
SSH-source instances use the source's collection interval even when checks add readings
in between. Other probe readings use the existing ten-minute probe interval. The reported
duration ends at the last reading; it never extends through unobserved time. SSH collections
and probes share one measurement family and preserve the window and its acknowledgement.
Provider readings are a separate family: probing a Vast.ai instance restarts its window,
as does returning to provider readings. A failed probe records nothing and preserves prior
samples; gaps and stale readings end coverage when measurements stop. A high reading clears
the hint; old or insufficient readings mean unknown. Lifecycle changes, known provider
restarts, changed endpoints and incomplete checks break the window. SSH readings must cover every listed GPU; a low mean with one
busy GPU cannot qualify. CPU-only machines do not qualify.

Coverage comes from Vast.ai's provider utilization, normal SSH-source collections and
hardware probes. Vast.ai values say **provider reading**: the provider does not document
its sampling window or how it combines GPUs. SSH sources without a **Price per hour** get
hints with the duration only. Hand-added machines with automatic reading on are probed on
the existing schedule and can include a typed price. RunPod, Lambda, EC2 and GPUhub do
not provide utilization here; their on-demand checks contribute individual readings,
never an assumed continuous duration. No periodic provider SSH checks are added.

Cloud and machines shows low-use duration, filters low-use and insufficient-reading
rows through `?use=low|unknown`, and explains missing coverage in the machine panel. Where to run
links to this list when a low-use instance has a positive known price. Needs you
uses the same server result and supports acknowledgement and snoozing. More readings
in the same low-use period do not reopen an acknowledgement; a new period or changed
threshold/window does. When priced, the hint multiplies the covered span by the current
whole-instance hourly price and labels it an estimate, not a bill. It is not historical
billing and makes no claim about savings. Provider console links open the provider's
site; ComputeDeck never stops an instance.

## 持续低 GPU 利用率

“闲置”是一项观测提示，不表示可以安全停止机器。默认要求（可在设置的“闲置机器”里改）至少 3 次实际读数覆盖
60 分钟，每次平均利用率及可读取的单卡最大利用率均严格低于 10%，相邻读数间隔不超过
采集周期的两倍。SSH 来源的实例始终使用该来源的采集周期，期间的硬件检查只会缩短读数间隔；
其他硬件检查使用现有的 10 分钟周期。持续时间截至最后一次读数，不延伸到未观测时段。
SSH 常规采集与硬件检查属于同一测量类别，交替进行不会中断窗口或清除确认状态。
服务商读数属于独立类别：对 Vast.ai 实例进行硬件检查，或随后恢复服务商读数，都会重启窗口。
检查失败不记录读数，也不删除已有样本；测量停止后，由间隔和过期规则结束覆盖。
读数升高会清除提示，读数过旧或不足则为未知。
生命周期变化、已知的服务商重启、端点变化及不完整检查会中断窗口。SSH 读数必须覆盖全部
已知 GPU，不能用平均值掩盖某张繁忙 GPU。纯 CPU 机器不会产生提示。

覆盖范围包括 Vast.ai 的服务商读数、SSH 来源的常规采集和硬件检查。Vast.ai 未说明采样窗口
或多卡聚合方式，因此明确标为“服务商读数”。SSH 来源没有标价，只显示持续时间。手动添加且
打开自动读取的机器沿用现有检查周期，填写价格后也可显示估算费用。RunPod、Lambda、EC2 和
GPUhub 在此不提供利用率，只能通过按需硬件检查获取单次读数；不会新增服务商实例的自动 SSH 检查。

“云和机器”通过 `?use=low|unknown` 筛选低利用率或读数不足的实例，机器详情说明覆盖不足的原因。
“找空卡”在存在标价大于零的低利用率机器时提供列表链接。“需要你处理”使用同一个服务端结果，
支持确认和暂缓。同一低利用率时段积累更多读数不会重新提醒；新的时段或阈值、窗口变化会重新提醒。
费用按观测覆盖时长乘以当前整实例每小时标价，明确标为估算值，非账单，也不声称是历史计费或可节省费用。
服务商控制台链接仅打开服务商网站，ComputeDeck 不会停止实例。

## Slurm queue estimates

For your PENDING jobs waiting on Priority or Resources, the job panel says how many jobs of the
partition's queue, read with the normal collection, are ahead (**About … jobs are ahead of it in
partition …**).
Reservations, preemption and backfill can change the order. Only earlier Priority/Resources rows
count; held, dependency and limit waits do not. Earlier equal-priority rows form an uncertainty range
(**Between … and …** or **Up to …**), and each partition is shown separately. With none ahead and no
ties, a Resources wait reads **Next in line in partition …** and a Priority wait **No other eligible
job is ahead of it …**. These facts do not affect resource ranking.

**Details** adds your account's fair-share factor from 0 to 1; recent use lowers it. It is shown only
when Slurm reports a factor and uses multifactor priority with a positive `PriorityWeightFairShare`.
An absent weight leaves fair-share unknown but does not prevent queue estimates. Both values refer to
the panel's sample time, including retained older observations. A hidden queue, unreadable output or
a job missing from the listing says so (**Place in the queue: could not be read.**), never an
invented zero; older snapshots without these fields say **not read yet**. Fair-share that is missing
or not used by the policy says so too. Only aggregate queue counts are retained; other users' job ids
are never stored or logged.

The panel shows Slurm's estimated start in your timezone with a relative time (**Slurm estimates it
starts in about 3 h.**), and in full under **Details**. It comes from your own job's `StartTime`, so
it can appear even when the cluster hides other users' jobs. It does not lead the panel for a wait
the job asked for itself, while a limit holds the job back, or once the time has passed. The estimate
can change; a missing or unreadable one reads **Slurm start estimate unavailable.**, and snapshots
without `expected_start_at` say it has not been read yet. See the
[Slurm driver](drivers/slurm.md#job-requests-and-times) for timezone handling.

## Slurm 队列估计

对于因 Priority 或 Resources 等待的 PENDING 任务，任务详情根据正常采集所得的分区队列写明前面有多少任务
（“分区 … 里约有 … 个任务排在它前面”）。资源预留、抢占和回填调度都可能改变顺序。只计算前方因 Priority 或
Resources 等待的任务，不计挂起、依赖或配额限制中的任务。前方优先级相同的任务单独形成区间（“… 到 … 个”或“最多有
… 个”），多分区分别展示。前方任务数和同优先级任务数均为零时，Resources 任务写“在分区 … 中排在队首”，Priority 任务
写“没有其他任务排在它前面”。这些信息不改变资源推荐排名。

“详情”里另有你账户的公平共享因子，范围 0 至 1，近期使用量越多则越低。仅当 Slurm 报告该因子、使用 multifactor
优先级且 `PriorityWeightFairShare` 大于零时展示。权重缺失时因子保持未知，但仍可计算队列估计。队列和因子都对应详情
中的采样时间，保留的旧观测也不会被当作新数据。集群隐藏队列、读取失败或列表中找不到任务时会说明（“排队位置：读不到。”），
不会填成零；没有这些字段的旧快照写“还没读取”。因子缺失或调度策略未使用它时也会说明。只保留队列汇总数量，不保存或
记录其他用户的任务 ID。

详情按你的时区显示 Slurm 预计开始时间和相对时间（“Slurm 估计约 3 小时后开始。”），“详情”里写完整时间。
预计时间取自你自己任务的 `StartTime`，即使集群隐藏其他用户的任务，也可以显示。任务自身要求的等待、被配额卡住的
任务以及时间已过时，开头不显示它。预计时间可能变化；Slurm 未提供或无法解析时写“暂时无法获取 Slurm 预计开始时间。”，
没有 `expected_start_at` 字段的旧快照写明还没读取。时区处理详见
[Slurm 驱动说明](drivers/slurm.md#job-requests-and-times)。

## Typical wait from your job history

A waiting job's panel shows **Typical wait** for its queue, with how many past jobs the range comes
from, and **Longer than usual** once it has waited past the upper end; **Details** has the same under
**Typical wait for this login’s jobs**. Where to run shows it under a queue in **Queues on …**, where that
queue has enough samples. Both say it is not a prediction and when the past jobs were read. The range
is the 25th–75th percentile of submit-to-start seconds from this login's own finished accounting
records ending in the last 30 days (a rolling 30 × 24 hours, selected by job end time).
This includes time held for dependencies, scheduled begin times, user holds or array
throttling; PBS uses queue-entry time (`qtime`) rather than creation time (`ctime`).
At least eight samples are required in the matching group. With fewer it reads
**Not enough history (… jobs).** Missing accounting and history not yet read
have their own explanations, as does a driver that cannot supply usable accounting times.
**Past jobs read …** gives the accounting collection time; stale history does not advance to the
present or change planner verdicts or ranking.

Groups are separate for each cluster, username, queue/QoS, partition and GPU-count
bucket: 0, 1, 2, 3–4, 5–8, 9–16, and so on, doubling the upper bound. GPU models are
pooled and the UI says so. Same-account twin logins share samples, deduplicated by
job id and actual start time. Repeated polls do not increase the count; a new attempt
with a different start can count again. Quartiles use linear interpolation at
`(n - 1) × 0.25` and `(n - 1) × 0.75`. A zero wait is valid. A job cancelled before
starting, missing or timezone-free timestamps, or times out of order cannot supply a
sample. Failed jobs that did start can supply one. Jobs with valid times but unknown
GPU counts are retained separately and counted per login, outside the GPU buckets.
When a matching bucket has fewer than eight samples and such jobs exist, the UI
explains the login's missing accounting GPU counts instead of claiming an empty or
complete sample count. A range still requires eight jobs with known counts.
On Slurm, a nonempty CPU-only AllocTRES means zero GPUs only when the collected nodes
confirm GPU TRES tracking; otherwise the count stays unknown. Empty AllocTRES stays
unknown, and unallocated cancellations with Start equal to End remain excluded.

Where to run has no partition selector, so it shows each observed partition separately
for the queue and count bucket, with partition labels only when several rows need
distinguishing. Durations use whole hours/minutes, rounded to the nearest minute, or seconds for
sub-minute waits. The job panel matches the job's partition(s), showing insufficient history for any
without samples. It never borrows another login's, queue's, partition's or GPU-count bucket's range.
An unknown queue gets its own explanation instead of a zero-sample count.

History accumulates after upgrading from the existing normal terminal-history query;
there is no additional accounting query or 30-day backfill. Collection gaps and the
scheduler's own retention can leave jobs unobserved. Slurm already provides aware
Submit/Start/End fields. PBS terminal records apply the remote clock offset to all
three times and are supported too. LSF and Kubernetes are not yet supported: LSF
keeps naive submit/start text, and Kubernetes lacks complete terminal times and
reliable login ownership. Plugin drivers must explicitly opt in. Unsupported drivers
get an explanation rather than a permanent zero-sample message. A supported driver
whose accounting is not readable reports unavailable instead. Only own-job identifiers,
grouping fields and timestamps are retained locally, for 30 days; the dashboard
sends aggregates.
Deleting or repointing a login clears its retained samples; pausing it preserves them.

## 根据你的任务历史展示通常等待时间

等待中的任务详情写出所在 QoS 的“通常等待”区间和基于多少个历史任务，超过区间上限后标“比平时久”；“详情”里另有
“这个账号的任务通常等多久”。“找空卡”在样本足够的 QoS 下（“… 的 QoS”表里）也显示。两处都写明这只是参考，并写明历史任务的
读取时间。范围取自此账号自己的已结束任务记账记录，计算提交至实际开始的时长，按任务结束时间筛选最近滚动的
30 × 24 小时。此时长包含依赖、预定开始时间、用户挂起或数组并发限制带来的等待；PBS 使用进入队列的时间（`qtime`），
而不是创建时间（`ctime`）。匹配分组至少有 8 个样本才显示第 25–75 百分位及任务数；不足时写“历史记录不够（… 个任务）。”
驱动不支持等待历史、记账不可用和尚未读取分别说明。“历史任务读取于 …”是最近一次记账读取时间；旧历史不会随当前时间
延长，也不影响规划结论或排序。

按集群、用户名、队列/QoS、分区及 GPU 数量分组：0、1、2、3–4、5–8、9–16，
之后上界依次翻倍。分组包含所有 GPU 型号，界面明确说明。同集群同用户名的重复登录共享
样本，以任务 ID 和实际开始时间去重；重复采集不增加数量，重新运行且开始时间不同的尝试
可以另计。百分位在排序后的 `(n - 1) × 0.25` 和 `(n - 1) × 0.75` 处线性插值。
零等待有效。未开始就取消、时间缺失或没有时区、时间顺序错误的任务不计入；
实际开始后失败的任务可以计入。时间有效但 GPU 数量未知的任务单独保留，按登录计数，
不进入 GPU 分组。匹配分组不足 8 个样本且存在此类任务时，界面说明此登录的记账记录缺少
GPU 数量，不再声称样本为零或完整。区间仍要求至少 8 个 GPU 数量已知的任务。
Slurm 仅在采集到的节点确认追踪 GPU TRES 时，将非空且只含 CPU 等资源的 AllocTRES
解释为零 GPU，否则保持未知。空 AllocTRES 仍为未知；未分配资源且 Start 等于 End 的
取消记录仍排除。

“找空卡”没有分区选择器，因此按分区分别展示当前 QoS 和 GPU 数量分组的历史，仅在有多个分区需要区分时显示分区名。
时长四舍五入到整分钟，以小时和分钟表示；不足一分钟时显示秒。任务详情匹配该任务的各个分区，没有样本的分区单独说明
历史不足。不会借用其他账号、QoS、分区或 GPU 数量分组的数据。QoS 未知时给出专门说明，不显示零样本。

升级后利用原有的正常终态历史采集逐步积累，不新增记账查询，也不回查完整 30 天。
采集中断和调度器自身的保留期可能造成缺失。Slurm 已提供带时区的提交、开始、结束时间；
PBS 的终态记录也为三个时间应用远程时钟偏移，因此支持此估计。LSF 和 Kubernetes
暂不支持：LSF 的提交/开始时间没有时区，Kubernetes 缺少完整的终态时间及可靠的登录归属。
插件驱动须显式选择支持。不支持的驱动会给出专门说明，不再永久显示零样本。支持此功能但
当前记账不可读的来源则说明不可用。本地只保留自己的任务标识、分组字段和时间戳 30 天，
仪表盘仅返回汇总。删除登录或修改其连接身份会清除相应样本；暂停登录保留样本。

## Machines that are also scheduler nodes

A hand-added or SSH-source machine can be another view of a collected scheduler
node. During the existing hardware check, ComputeDeck reads the server IP and port
from `SSH_CONNECTION`. It matches that address against explicit node addresses
already collected from Slurm (`NodeAddr`), PBS (`Mom`) or Kubernetes (InternalIP /
ExternalIP). No extra connection or DNS request is made. Names, SSH aliases, GPU
models and manually typed endpoints alone never establish identity.

An IP match also requires the hostname read by `os.uname().nodename` in that same
probe to agree with the node name, Slurm `NodeHostName` or Kubernetes Hostname
address. Comparison uses the short hostname (before the first dot), ignoring
case; an IP written as a hostname is not a second signal. This applies to all
addresses, including private IPv4, IPv6 ULA and shared CGNAT ranges, because
different networks reached by one computer can reuse an address. Missing or
different hostnames leave machines separate.

A unique match within the same collection-node context is noted in the machine's panel
(**Same host as … in …**). Its measurements stay available and hardware checks still work,
but its GPUs and utilization are excluded from fleet, group and login aggregates
and newly recorded history. The cluster remains authoritative: the card's sentence about your own use
still counts your scheduler jobs, while node capacity/allocation covers all users.
The machine is also excluded from Where to run's unscheduled machine options and
paid low-use suggestions. A typed hourly price remains a separate expense.

Retained node identity still applies during a cluster outage, so scheduler
allocation stays unknown instead of being replaced with a host process count.
An SSH-source row can link only while its source has a successful collection.
Editing its connection clears that success and removes the retained row's link
until collection succeeds again; failed collection keeps the total incomplete.
A later failure on an unchanged connection keeps the previous identity.
Pausing/removing the cluster or removing/changing the node address removes the
match. Ambiguous addresses, missing identity in older snapshots, DNS-only node
addresses, nonstandard SSH ports and loopback/link-local addresses stay unmatched.
LSF currently supplies no explicit address. Matching uses port 22; other ports can
represent forwarded services or containers. Refresh the machine and cluster after
upgrading to collect identity evidence. Existing history is not rewritten.

Slurm's `NodeAddr` often defaults to a hostname, and PBS `Mom` is usually a hostname;
when the scheduler supplies only names, no match is made and the machine's GPU
readings still count separately. To avoid counting twice, turn off automatic reading for
a hand-added machine (on-demand hardware checks remain available); an SSH source
has no switch for automatic reading, so pause the source, which also stops its
scheduled readings.

## 同时属于集群节点的机器

手动添加的机器或 SSH 连接可能是已采集集群节点的另一种视图。现有硬件检查会从
`SSH_CONNECTION` 读取服务端 IP 和端口，与 Slurm 的 `NodeAddr`、PBS 的 `Mom` 或
Kubernetes 的 InternalIP / ExternalIP 匹配，不增加连接或 DNS 请求。显示名称、SSH
别名、GPU 型号及手动填写的连接地址本身都不能证明主机相同。

IP 相同还必须由同次探测中 `os.uname().nodename` 读取的主机名佐证，匹配节点名称、
Slurm 的 `NodeHostName` 或 Kubernetes 的 Hostname 地址。比较时取第一个点之前的
短主机名并忽略大小写；把 IP 写成主机名不算第二项证据。此要求适用于所有地址，包括
私有 IPv4、IPv6 ULA 和共享 CGNAT 地址，因为同一电脑访问的不同网络可能重复使用地址。
主机名缺失或不一致时，机器保持独立计数。

同一采集节点范围内的唯一匹配会写在机器详情里（“和 … 的节点 … 是同一台机器”）。硬件读数和检查功能仍然保留，
但不会重复计入总览、分组、登录级别的 GPU 与利用率统计，也不会重复计入新记录的历史。
集群卡片上你自己的用量仍按自己的调度任务分配量计算，节点容量和分配量则涵盖所有用户。
匹配的机器不会作为无调度器的空闲机器或付费低利用率建议出现在“找空卡”中。
手动填写的小时价格仍作为独立费用计算。

集群采集中断时，保留的节点身份仍有效，调度分配量保持未知，不会改用主机进程数。
SSH 连接只有保留成功采集记录时才能匹配。修改连接会清除该成功记录并解除旧行的匹配，
直到新连接成功采集；采集失败时总量保持不完整。连接未改变时，后续失败仍保留原身份。
暂停或删除集群、删除节点或更改节点地址后，匹配会消失。地址有歧义、旧快照缺少身份、
节点仅提供 DNS 名称、非标准 SSH 端口、回环或链路本地地址均不匹配。LSF 目前没有
提供明确地址。仅匹配端口 22，其他端口可能指向转发服务或容器。升级后刷新机器与集群
即可采集身份信息；不会改写已有历史。

Slurm 的 `NodeAddr` 通常默认为主机名，PBS 的 `Mom` 也通常是主机名；如果调度器只提供
名称，就不会匹配，机器的 GPU 读数仍会单独计入。为避免重复计数，手动添加的机器可以
关闭自动读取（仍可按需检查硬件）；SSH 连接没有自动读取开关，需要暂停连接，这也会
停止其定期读数采集。

## Observed chart buckets

`GET /api/history?chart=1` adds `chart`; existing `points` and opt-in `rollups` keep
their meaning. Charts use raw stored observations, without the legacy 600-point
thinning. Bins align to UTC boundaries: five minutes for up to 24 hours, one hour
for up to seven days, one day thereafter. Edge bins are clipped to the resolved range.
`end` (timezone required, capped at now) pages only the chart. Visible current charts
refresh at a new bucket boundary, requesting `chart=1` without rollups or a week request;
new history points retain the existing full refetch. Summaries and table use these same bins.

Each bucket returns `start`, `end`, `value`, `min`, `max`, `samples`, `expected_samples`,
`known_sources`, `total_sources`, `partial`, `lower_bound`, `gap_reason`, `so_far`, and
`held_from`. With new samples, value is their known-value mean, and min/max are their
extrema. `samples` counts numeric observations. Expected samples sum the configured
collection rates, rounded up for the bin; this is informational and never makes a bin
partial or a lower bound. Source counts and intervals are recorded at collection time;
older records return null coverage/expected counts. Aggregate known count is the minimum
and total count the maximum observed in the bin. Utilization coverage counts subjects
with running GPU jobs or instances (`gpu_count > 0`), plus subjects whose allocation
is unknown at collection time, because whether they had GPU work is also unknown.
Linked `same_node` instances do not count twice. Fresh idle and CPU-only sources do
not imply missing utilization samples.
Allocation coverage still includes all enabled sources and hand-added machines that are read automatically.

An empty bin holds the most recent observation from an earlier bin or preceding row
when its age **at the bin's start** is less than twice the fastest recorded interval
(`HOLD_SECONDS`, 1800 seconds, if no interval was recorded). Its value, min and max all
equal that reading, `samples` is zero, and `held_from` names the observation time.
Coverage and completeness flags come from that observation. These bins continue the
line as last readings, not interpolated samples. The UI labels the held time explicitly.
An unknown held reading stays a `chart_unknown` gap. At or beyond the threshold, empty
bins are `chart_not_collecting`; `chart_no_samples` means no earlier observation exists.
`held_from` also identifies a held unknown reading; it is null on new-sample bins and
on overdue/no-prior gaps. No unknown is replaced by zero.

Allocation is a lower bound only if some contributing sample (or held observation)
has a null allocation with a known subtotal, a positive unknown-allocation-source count,
or recorded allocation coverage known < total. Partial means that lower-bound condition,
a sample with an unknown value, or recorded known < total for that metric. A measured
utilization mean is never an allocation lower bound. A five-of-six complete sample hour
is exact; scheduler drift is not missing source coverage.

Only lower-bound lines are dashed. Hatches mark merged missing-data bands, whose reasons
stay in the readout/table. Other partial coverage is labelled in text. Longer ranges show
min/max bands, not uncertainty or forecasts. Compact local labels have full time/zone
disclosures. The server summary includes held readings in the bucket means and extrema,
and reports contiguous gap runs, their total duration and the partial bucket count.
`last_sample` includes the most recent retained observation before an empty window. Tables and schema versions are unchanged.

Chart summaries return null `mean`, `min` and `max` when no value is known. Otherwise
all three use one decimal place (rounded down for bounds). Summary `lower_bound` is
true when any contributing allocation bucket is a bound; it applies to all three
statistics. Utilization summaries never imply a lower bound. The UI attaches units
to each figure and formats gap `minutes` as prose duration. Unsupported UTC `end`
conversions or windows return 422 with `chart_end_invalid` in both live and example mode.
The sample count includes an observation exactly at the final end; the expected count
is a cadence estimate, not a maximum.

### 图表分桶

`/api/history?chart=1` 增加 `chart`，原有 `points` 和可选 `rollups` 含义不变。
图表使用未抽稀样本：24 小时按 5 分钟、7 天按小时、更长范围按 UTC 天分桶，
边界按请求时段裁切。带时区的 `end` 仅翻阅图表，不能超过当前时间。可见的当前图表
跨入新区间时仅请求 `chart=1`，不请求汇总或额外周数据；新历史点仍触发原有完整刷新。
摘要和表格使用相同区间。

区间返回起止、均值、最小/最大值、新数值样本数、预期样本数、已知/全部源数、
不完整/下界标记、缺失原因、“截至目前”及 `held_from`。有新样本时只对已知值求均值。
预期样本数由配置频率乘区间长度后向上取整，仅供参考，不能导致不完整或下界标记。
覆盖数及周期在采集时记录；旧记录缺失部分返回 null。聚合覆盖数取已知源最小值和
全部源最大值。利用率覆盖统计有运行中 GPU 任务或实例（`gpu_count > 0`）的来源，
也将采集时分配量未知的对象计入总数，因为无法确定它们是否有 GPU 工作。
不重复计入 `same_node` 实例；数据新鲜的空闲或纯 CPU 来源不意味着利用率采样缺失。
分配量覆盖仍包含所有启用来源及开启监测的手动机器。

空区间在**起点**距最近观测未满最快记录周期的两倍时，沿用前一区间或窗口前记录的
读数；无周期记录时使用 `HOLD_SECONDS`（1800 秒）。均值、最小值、最大值均为该读数，
新样本数为零，`held_from` 为观测时间，覆盖数和完整性标记取自同一观测。线继续连接
这些最近读数，但不将其算作新采样或插值；界面明确标注沿用时间。未知读数仍是
`chart_unknown` 间隙。达到或超过阈值后，空区间为 `chart_not_collecting`；只有此前
完全没有观测时才用 `chart_no_samples`。沿用的未知读数也保留 `held_from`；新样本区间
及超时/从未观测的间隙为 null。未知绝不补零。

仅当贡献样本或沿用观测的分配总数为 null 但有已知小计、未知分配源数大于零，或分配
覆盖数已知 < 全部时，才标下界。不完整表示该下界条件、样本数值未知，或该指标覆盖数
已知 < 全部。利用率均值不标分配量下界。一小时只有 5 个完整样本、预计 6 个，仍然
是完整数据；采集时间漂移不等于缺少连接。

虚线仅表示下界，斜线仅表示合并缺失区间，原因保留在读数和表格中。其余不完整情况
使用文字说明。长范围色带是最小/最大值，不是置信区间或预测。紧凑本地时间可展开完整
时间及时区。服务端摘要的区间均值和极值包含沿用读数，并报告连续缺失段数、总缺失时长和不完整区间数。
`last_sample` 保留空窗口前最近观测。数据库表和版本不变。

摘要在无已知值时将 `mean`、`min`、`max` 返回 null，否则统一保留一位小数，
下界向下取整。任一贡献分配区间为下界时，摘要 `lower_bound` 为 true，适用于三个
统计值；利用率摘要不标下界。界面每个数值紧跟单位，将间隙 `minutes` 转为文字时长。
实时和示例模式中，超出 UTC 日期范围的 `end` 转换或窗口返回 422 / `chart_end_invalid`。
样本数包含恰好位于最终终点的观测；预计样本数为频率估算，不是上限。

### Chart formats and usage integrals

`chart.series` now includes additive `format` metadata (`percent` or `gpu`) without
changing the existing utilization/allocation buckets. `chart.usage_series` adds
`gpu_hours:<group-key>` and `money:<currency>` series with the same bucket edges and
null/gap/partial/lower-bound fields. Money series never combine currencies. Each has
format metadata (`gpu_hours`, or `money` plus `currency`), a label and a numeric summary;
group series also expose `group_key` for the UI's group label and identity lookup.

These are observed integrals from recorded `by_group` history, using the existing
30-minute maximum hold. Missing history stays null, and partial coverage is a lower
bound. `samples` counts recorded observations; source coverage remains unknown because
historic group rollups do not record per-source counts. Integrals use `min`/`max` equal
to the bucket total (they are not instantaneous-rate extrema). Summaries describe the
bucket totals, not forecasts. Original hourly rollups keep their interval and meaning.

The client chart accepts per-series format/scope, a chart title/scope and `sharedScale`.
Shared scales compare series of the same unit and currency only. P4 chooses the visible
groups (five plus Other) and labels them; the server retains all groups without truncation.
