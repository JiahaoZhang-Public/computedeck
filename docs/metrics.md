# Reading the numbers

The service computes the headline figures once for the fleet, each cluster
or platform, and each source. Overview, Usage, cluster views and new history points
read those figures. `—` means unknown or no measurement; `≥ n` is a known subtotal,
with named missing evidence. Neither means zero.

- **Freshness** in the topbar uses the oldest enabled source’s last successful collection. If any enabled source has never succeeded, it says "Not collected yet". Disabled sources and manual SSH checks do not make the fleet age newer. The top bar shows the number of items that still need attention (service faults always show); when none do, it shows only this age, in a neutral colour. A turning Refresh icon means a collection is running, and Refresh can queue the other sources. Open it on any page for source ages, next attempts, backoff and service faults. The age can look older than in earlier releases because it no longer follows the newest source.
- **Free GPUs** leads Overview. It adds up the unallocated GPUs on the usable nodes of your clusters and names the two clusters with the most. A cluster whose nodes were not collected makes it a lower bound that opens the logins concerned; a cluster without usable GPUs adds none. Your own limits can still be smaller: ask Where to run. Until a source has been read for the first time, Overview shows no figures and leads with what stops the collection.
- **GPUs in use** counts GPUs allocated to your running jobs and running cloud instances. For SSH GPU machines it counts all users’ GPUs with visible compute processes or an empty process list with known memory and either memory use at least max(1024 MiB, 5% of total GPU memory) or utilization at least 5%. Unavailable process visibility (for example on AMD GPUs), or missing memory without visible processes, remains unknown. A monitored machine added by hand counts while its last SSH check, less than 20 minutes old, reached it; otherwise its use is unknown. Machines with monitoring off are excluded and included in the tile's count of what is not counted. A partial total is its own trigger: the number (“≥ 27”, accessible name “≥ 27, 6 not counted”) opens a list that names each unmeasured machine or login, explains why and links to it. Checking a cloud instance over SSH never changes the GPUs its provider lists. When a source has not been collected recently, the number is a subtotal and is labeled as such.
- **Provider-reported running** instances (for example RunPod) count their listed GPUs as held, with the label "Running (reported by provider)". This is an allocation report, not a readiness check. `desired_running` remains unknown because it can mean provisioning. Stopped, terminated, deleted, desired-stopped and desired-terminated instances hold no GPUs. A missing GPU count or a stale source still makes the total partial. The same lifecycle table drives the headline, history and low-use suggestions.
- **SSH checks** of a cloud instance are kept across provider listings while its host, port and user stay the same, so a failed connection stays failed until it is checked again. A listing that reports the instance no longer holds GPUs clears the old check, even if it retains an endpoint. The check shows its own age next to the listing's; counting a provider's allocation never makes an old utilization reading fresh.
- **Usable capacity** includes only healthy nodes from enabled, current sources. Down, drained, reserved, UNKNOWN, FUTURE, ERROR and nonresponsive (`*`) nodes are unavailable. Slurm nodes must belong to a partition. Power-saving nodes with idle, free or empty base states, and PBS provisioning, sleep and wait-provisioning nodes, cannot contribute current usable or free GPUs. Nodes with assigned work remain usable and retain their allocations even with power flags. DYNAMIC_FUTURE is not the FUTURE state and does not exclude an idle node. Non-faulty resting Slurm power-saving nodes (with or without CLOUD) and PBS sleep/provisioning nodes are labelled **available on demand**, never free now. They remain healthy for cluster status and do not count as unhealthy nodes. Usable, unavailable and on-demand GPU counts are separate parts of the total inventory; GPUs on unknown-state nodes remain unknown. An outage reads "0 usable · N unavailable", alongside the total inventory. **Unallocated** GPUs are usable capacity minus the allocations on those usable nodes. QoS limits and your access still constrain where you can run.
- **QoS limits** are what the scheduler shows for your login. Limits alone do not prove access. The planner shows verified and unknown-access options together, with one access note per login. Only options without an association are collapsed. Limits of different QoS do not add up.
- **Where to run** estimates account for this login's eligible queued jobs in the same QoS. Held, dependency, begin-time and array-task-limit jobs are excluded. Eligible jobs are considered in listed order, subtracting each only if it fits the room left after previously counted jobs. A larger job is skipped because it cannot start first. If the remaining queued GPUs starting first would leave insufficient headroom for the request, the option reads "Likely to wait behind your jobs". This is an estimate, not FIFO or a promise of scheduling order. Unknown queued GPU counts that could consume remaining room, or a job list that is no longer current, prevent "Likely to start". An unlimited room is unaffected by queued demand, even when its GPU count is unknown. Model-specific limits count the matching queued GPUs; generic limits count all models. Queued GPUs that are not subtracted are counted in the option's details ("Not subtracted"). "Room used by queue", in each option's details, shows the reduction in available headroom across these limits, rather than the total GPUs requested by all queued jobs. Kubernetes resource-quota usage already includes admitted pending pods, so those queues are not subtracted again. An option whose access could not be verified shows the estimate **Unknown**, with the reason in its details. The best-estimate card is the first table row, and appears only when that row reads "Likely to start" or "Might start". Opened from a queued job, the card says instead where to submit the job, or that waiting looks best; the queue the job is already in is not offered, and a wait the job asked for itself (a dependency, a hold, a begin time or an array limit) gets no other queue. Within a verdict, options sort by fitting on one node, room after the queue, free GPUs, then verified access.
  If an eligible pending job waits on a personal-limit reason even though its known GPU request fits the collected headroom, "Likely to start" becomes "Might start". The explanation names the job and scheduler code: the scheduler may count differently or enforce limits that were not collected. This does not assert that the new request will wait. Larger limit-held jobs do not trigger this cap; stale jobs, unknown relevant counts or models, and Kubernetes resource quotas do not supply contradiction evidence. If any finite per-model GPU cap exists, GPU-limit evidence must name exactly the requested model. Job-count and submit-count waits (`QOSMaxJobsPerUserLimit`, `QOSMaxSubmitJobPerUserLimit`, `AssocMaxJobsLimit`, `AssocMaxSubmitJobLimit`) still cap the estimate when QoS count limits are missing or unlimited. Association limits are separate from QoS limits and are not collected; a wait can also reflect an uncollected partition QoS limit. Any collected jobs or submit rule already at its limit prevents contradiction evidence. Zero-GPU GRES waits and CPU-limit waits are not used because their resource headroom is not evaluated. CPU-only running jobs consume no model-specific GPU headroom. The queue column uses short translated reason-class labels and keeps the raw code on hover; unrecognised reasons remain visible as reported.
  Sources with the same cluster and username share one option per QoS, preferring current QoS-limit data, then current job data, then the latest successful collection. Jobs attributed to either current twin are counted once, using their newest observation, even when the retained QoS source's job list is not current; an empty twin QoS list adds no extra row; different usernames remain separate options.

  若同一登录、同一 QoS 的可调度等待作业因个人配额受限，而已知 GPU 请求仍能放入采集到的余量，“很可能”会降为“可能”。说明列出作业和调度器原因码，提示调度器计数可能不同，也可能存在未采集到的限制，不保证新作业一定等待。超过余量的作业不触发此规则；过期作业、相关数量或型号未知的数据以及 Kubernetes 资源配额不作为矛盾证据。存在有限的型号 GPU 配额时，GPU 限制作业必须具有与请求一致的单一已知型号。作业数和提交数等待（`QOSMaxJobsPerUserLimit`、`QOSMaxSubmitJobPerUserLimit`、`AssocMaxJobsLimit`、`AssocMaxSubmitJobLimit`）在 QoS 计数上限缺失或无限制时仍会降低估计。关联限制独立于 QoS 限制且未被采集，等待也可能来自未采集的分区 QoS 限制。若已采集的任一作业数或提交数规则已达上限，则不提供矛盾证据。零 GPU 作业的 GRES 等待和 CPU 限制等待不触发矛盾提示，因为对应资源的余量未计算。纯 CPU 运行作业不占用特定型号 GPU 配额。排队列对已识别的原因显示简短分类标签，悬停可见原始代码；未识别的原因直接显示调度器原文。同一集群和用户名的重复连接按 QoS 合并，优先保留 QoS 配额数据当前有效的来源，其次比较作业数据是否当前有效，最后比较最近成功采集时间；两条连接的当前作业按最新观测去重，即使保留的 QoS 来源没有当前作业列表也会使用另一条连接的当前作业，空 QoS 列表的重复连接不再增加额外行，不同用户名保持独立。

- **Why this estimate** expands on every Where-to-run option, including options without access. Seven factors show free usable GPUs, the most measured free GPUs on one node versus the request, your GPU limit and use (plus binding or unchecked scheduler rules), your eligible queue, maximum run time, access verification and data age. Each factor names its source login, capability (nodes, limits, jobs or access) and observation age, with the absolute timestamp formatted in the viewer's locale and local time, visible on phones too. Node evidence follows the deduplicated node rows, even when another login collected them; job evidence follows the merged login snapshots. Missing timestamps stay unknown. Limits and access use the source's last successful collection time, the timestamp available in the current contract. Stale or unavailable capabilities are labelled and their retained values do not become current estimates.
  Factors state whether they support or lower the estimate, remain unknown, or leave the verdict unchanged. An exhausted GPU limit lowers the limit factor even when another rule is unknown; the queue lowers the estimate only when it takes the available room or contradicts the collected limits. Data age reflects source freshness, not capabilities the driver does not offer. Current degraded or unavailable cluster states are explained in the free-GPU factor and lower the estimate. Single-node fit only affects ranking. Maximum and requested run times use the same duration formatting as the table, rounding hours to one decimal place. A missing requested or maximum run time is explicitly unchecked and does not cap the verdict, preserving the existing calculation. The best-estimate card compares its first differing sorting factor with the next visible option: verdict, single-node fit, room after your queue, free GPUs, then verified access. Equal factors are described as a tie broken by display order; no advantage is invented. There is no comparison when only one visible option exists. These explanations add no collection calls or scheduling actions.

  **为什么这样估计**可在每个“在哪里运行”选项中展开，包括无权限选项。七项因素展示可用节点上的空闲 GPU、单节点已测得的最多空闲 GPU 与请求的比较、个人 GPU 上限和用量（以及生效或未能核对的调度规则）、个人可调度队列、最长运行时间、权限验证与数据时间。每项列出实际来源登录及观测时间，绝对时间使用查看者的语言格式和本地时区，手机上也直接显示。节点来源跟随去重后的节点记录，作业来源跟随合并后的登录快照；缺失的时间保持未知。上限和权限使用当前接口提供的最近成功采集时间。过期或缺少能力的数据会标明状态，保留的旧值不会变成当前估计。
  每条来源说明标明节点、上限、作业或访问权限，区分同一登录的不同观测时间。因素会说明支持、降低估计、未知或不改变判断。GPU 余量不足时，即使其他规则未知，上限因素仍会降低估计；只有队列占去可用余量或与已采集的限制矛盾时，队列因素才会降低估计。数据时间只反映来源是否当前有效，不把驱动未提供的能力当成数据过期。节点数据当前有效但集群降级或不可用时，空闲 GPU 因素会说明原因并降低估计。单节点容纳能力只影响排序。最长与请求运行时间使用和表格一致的时长格式，小时数四舍五入到一位小数；请求或最长运行时间未知时明确表示未核对，不会降低判断。最佳估计卡与下一个可见选项比较首个不同的排序因素：判断、单节点容纳能力、队列后余量、空闲 GPU、已验证权限。所有因素相同时明确表示并列，仅按显示顺序排列；只有一个可见选项时不作比较。这些说明不增加采集调用，也不执行调度操作。

- **Utilization** is a percentage, separate from allocation. GPU utilization is weighted by the number of GPUs observed, and the coverage figure reports how many GPUs contributed. CPU and memory utilization are simple means of available samples, not weighted by cores or RAM. Samples come from current running jobs and reachable SSH readings less than twelve minutes old; missing samples are left out, not treated as idle. Machines with monitoring off do not contribute. An instance reading covers the visible host, which can include more than the container. The twenty-minute rule for a hand-added machine's allocation does not extend the twelve-minute utilization window.
- **History** uses the same server allocation and utilization figures as Overview and Usage. Periods without data stay empty. Older points stay unchanged; excluding unmonitored machines can create a step at upgrade.
- **Jobs counts** include only current jobs from enabled logins. If an enabled login lacks a current list, the count is partial. Last-known jobs remain visible as stale rows but do not increase the current count. The unfiltered Jobs count uses the same server selection.
- **Prices** are for the whole instance per hour, not per GPU. Only held instances (`running` or `reported_running`) contribute to the current hourly estimate. Other states show the known price as “while running”; their running cost is unknown, never zero. Currencies are never added together.

## Scope and freshness

On each cluster card, **Free GPUs** and **Allocated** cover all users in the visible
scheduler inventory. The denominator is usable capacity. **My GPUs** covers the
configured logins on that cluster. Select a partial count to see which readings are
missing. Unknown node states can make capacity a lower bound (`≥ n`). Missing node
data displays `—`. The Nodes table has the node count and health filters.

A source is current when enabled, successfully collected, in a ready or collecting
state, without an error or stale flag, and with the capability needed by the figure.
Data becomes stale after the collection interval plus 10% and two minutes of grace.
The topbar age still uses the oldest success even when a source is failing. With no
enabled sources it reads “No sources connected”. Example mode uses the same
health severity rules for its fictional sources; the example banner identifies the mode.
An SSH check has its own timestamp and does not refresh the provider's listing.

Browser polling is separate from collection: hidden tabs pause requests, unchanged
dashboards reuse the previous response, and returning to a tab triggers one refresh.
After Refresh or adding a source, faster polling stops when the requested sources finish,
or after sixty seconds. Completed machine checks and manual additions reload once.
These actions do not turn retained observations into new measurements. Example timestamps
advance once per minute. Once an authenticated dashboard reports no sources, the health
panel’s “Add source” button opens the add-source dialog directly; it is hidden in example mode.

浏览器轮询与采集相互独立：隐藏标签页暂停请求，未变化的仪表盘复用先前响应，
返回标签页时刷新一次。刷新或添加数据源后，快速轮询在目标数据源采集结束时停止，
最长持续六十秒。机器检查完成或手动添加机器后只重新加载一次。
这些操作不会把保留的观测变成新测量。示例时间每分钟更新一次。
通过身份验证且仪表盘已加载并确认没有数据源时，健康面板的“添加来源”按钮直接打开添加对话框；示例模式下隐藏该按钮。

## Machine checks / 机器检查

Editing a hand-added machine or importing its configuration keeps its last SSH check
and measurements when the host, port, username, identity file and alias mode are unchanged.
Renaming it, changing its price or switching monitoring does not erase the check. Changing
its connection clears the check and readings until it is checked again. GPU inventory
fields supplied in the form or import still take effect.

“Recently reachable” uses the SSH check time (`last_probe_attempt`), never a provider's
listing time. A missing check time is unknown. SSH sources record this time when they
successfully check the machine during collection.

Machine checks have two concurrent slots separate from source collections. A timeout or
closed or reset SSH connection is retried once after two seconds. Authentication, host-key,
unreachable-network and refused-connection failures have specific guidance and are not
retried automatically. Remote command failures (SSH exit status other than 255) retain
their detail as a generic error, without connection guidance or retries. Unknown errors
remain generic. A first transient failure is not
saved as a failed check while its retry is pending.

编辑手动添加的机器或导入配置时，如果主机、端口、用户名、密钥文件和别名模式未改变，
会保留上次 SSH 检查和测量。重命名、修改价格或切换监控不会清除检查；连接设置改变后，
检查和测量会清空，直到再次检查。表单或导入中的 GPU 数量与型号仍会生效。

“最近可连接”使用 SSH 检查时间（`last_probe_attempt`），不使用云平台的列表更新时间。
缺少检查时间表示未知。SSH 数据源在采集时成功检查机器后也会记录该时间。

机器检查使用独立于数据源采集的两个并发名额。SSH 超时、连接关闭或重置后，等待两秒重试一次。
认证失败、主机密钥验证失败、网络不可达及连接被拒绝都有具体指引，不会自动重试。
未知错误保留通用说明。在重试期间，不会将第一次瞬时故障保存为检查失败。
远程命令失败（SSH 退出码不是 255）保留原始详情并使用通用错误说明，不提供连接指引或重试。

## Upgrading to 0.7

New samples use the corrected node-usability and SSH GPU-use rules, and omit
machines matched to scheduler nodes. Existing history is not rewritten, so a step
at upgrade can reflect a counting change rather than a workload change. Resting
on-demand GPUs are shown separately from capacity that is free now.

[Usage & cost](#usage--cost-now-and-over-range) builds group breakdowns from new
observations; older days remain not recorded. [Running cost](#running-cost-estimates)
uses a documented provider start or a labelled observation window.
[Low-use hints](#sustained-low-gpu-use) need enough actual readings, and
[typical waits](#typical-wait-from-your-job-history) need at least eight matching
own-job samples collected after upgrading. [Slurm queue estimates](#slurm-queue-estimates)
appear after a normal collection with an eligible pending job. None of these
estimates is a scheduling guarantee or a bill.

中文：升级后的新采样采用修正的节点可用性和 SSH GPU 使用规则，已匹配到集群节点的
机器不再重复计数；旧历史不重算，因此升级时的跳变不一定表示工作负载变化。按需可用 GPU
与当前空闲容量分开显示。分组用量从新观测开始积累，旧日期保持“未记录”；运行费用使用
平台记录的启动时间或明确标注的观测窗口。低利用率提示需要足够的实际读数，通常等待区间
需要升级后采集的至少 8 个匹配的自身作业样本。Slurm 队列估计在存在符合条件的等待作业时
随正常采集出现。这些估计都不是调度保证或账单。

## Upgrading from 0.3

Older history points are not recalculated. New points count provider-reported
running instances, use measured allocation for hand-added machines and exclude
machines with monitoring off. These changes can produce a step at the upgrade;
they do not by themselves indicate a workload change. The age can also appear older
because it now follows the oldest enabled source instead of the newest one.

## Needs attention

The status button, its panel and the Overview list count the same server list of
unmuted items. The first collection failure appears as a warning; two consecutive
failures or stale data make it an error. Stale data becomes an error after three
collection intervals. Built-in drivers classify cluster availability using the
node-health rule over GPU-capable nodes (positive or unknown GPU counts), so healthy
CPU-only nodes cannot hide a GPU outage. One item per cluster uses the worst state
reported by its current logins. Source-failure and stale-data items replace retained
cluster faults and collection warnings. A capability warning counts only when the source
has delivered that capability before; permanent gaps stay on Sources. Other warnings are
all included. Unchecked connections and machines with monitoring off do not produce
attention items; failed SSH checks on monitored machines and provider instances do.
Disabled sources and plugins do not produce items. Disabling or re-enabling a source
clears its collection error and retry count while preserving retained observations and
capability history. It clears `last_success` so the next collection establishes a silent
event baseline. Retained inventories do not override the cluster state reported by the
latest collection.

Rows link to diagnosis (the last error and an explicit Test connection button), the
instance, service health, Toolbox or Notifications (channel delivery warnings). Their
times use existing observations: `since` is the last successful collection for a failing
or stale source: no good data has arrived since then. It is null for all other cases.
`observed_at` records the latest observation, shown as "Last seen": the collection that
observed a source condition, the latest failed attempt for a source that never
succeeded, an SSH check, or a background error report. Repeated observations do not
imply a new incident onset. Unreadable rows and plugin health errors have neither time.
Attention is derived on every dashboard read without an additional collection request.
Dismiss (the row's × button) keeps an item quiet until its cause or severity changes. Snooze,
in the item's detail pane, keeps it quiet for one hour or until the next midnight in the
service host's timezone; a changed
cause or severity also ends a snooze early. Names, observation times and free-text error
output do not reopen items. A resolved item loses its saved acknowledgement after the
next collection, machine check, attention action, source or machine edit/removal, or
tool update. Unreadable acknowledgement rows are discarded during the same cleanup;
dashboard reads never delete saved state.

The status button, its panel and the list count only items that are not dismissed or snoozed.
Those remain in the collapsed "Dismissed (N)" group with Restore and their snooze expiry,
when applicable. This state is saved on the service and shared by all viewers. Background-task
faults and unreadable rows cannot be dismissed. In example data, dismissing and restoring change
only the open page: nothing is sent, and a reload resets them. Rows name what and its state
only; the cause, readings, cost and times are in the detail each row opens.

忽略（行末 × 按钮）会让待处理项保持静默，直到原因或严重程度发生变化。暂缓位于该项的详情中，可持续一小时，或持续到服务主机
时区的次日零点；原因或严重程度变化也会提前结束暂缓。名称、观测时间和错误输出文本变化
不会重新提醒。问题解决后，下次采集、机器检查、待处理项操作、数据源或机器的编辑/删除，
或工具更新会清除其已保存的确认状态。无法读取的确认记录也会在清理时删除；读取概览不会删除保存的状态。

状态按钮、其面板和列表只统计未忽略、未暂缓的项目。这些项目保留在默认折叠的
“已忽略（N）”中，可点“恢复”，并显示暂缓截止时间。状态保存在服务端，所有查看者共享。后台任务
故障和无法读取的数据行不能忽略。示例数据中，忽略和恢复只改变当前页面：不发送任何请求，刷新后复原。
每行只写“是什么”和状态；原因、读数、费用和时间在该行打开的详情中。

Follow-up: classify `gpu_count_unknown`, `partitions_unavailable` and
`instances_skipped` as driver capability checks or coverage-only conditions.
They currently count as partial data, including when the gap is permanent.

## Job times / 作业时间

Submitted and started times are shown when the scheduler reports them. Times with an
explicit offset are displayed in the viewer's timezone; times without an offset stay
labelled as scheduler time. A pending Slurm start estimate is not an actual start.
For pending jobs, waiting time runs from submission to the last observation, not the
current clock, so an old sample never implies that the job is still waiting. Missing or
unreliable times stay unknown. Historical job drawers hide unknown submitted, started
and waiting values rather than inventing them.

调度器报告提交或开始时间时，界面会显示这些时间。带时区偏移的时间转换为查看者所在时区；
没有偏移的时间保留“调度器时间”标注。Slurm 排队作业的预计开始时间不视为实际开始时间。
排队作业的等待时长从提交时间计算到最后一次观测，不延伸到当前时刻，因此旧数据不会暗示作业仍在等待。
缺失或不可靠的时间保持未知；历史作业详情隐藏未知的提交、开始及等待时间，不进行推测。

## Job lifecycle and Activity

Activity shows one reconciled ending per job attempt, with a scheduler outcome where
available. Jobs that start and end between collections can be found in terminal history.
A job leaving the queue is not assumed successful: sources without accounting say that
they do not report outcomes. With history, an unmatched departure waits for the next successful accounting
collection before being reported as unknown, bounded by 24 hours during an outage. A later accounting row does not announce it twice.

End times with offsets are displayed in the viewer's timezone; the hover text states
how many minutes later ComputeDeck observed the ending. Without a reliable end time,
the event is labelled as an observation. Activity sorts the fetched page by event time.
The Failed tab still reads the existing 24-hour failure list. Kubernetes container
failures remain in that list while a pod is running. When the pod disappears without a
terminal record, its last observed container failure supplies the ending, unless it
predates the job start. A reported terminal outcome takes precedence. Container failures
also retain their `job.failed` notifications while the pod is running or when it later
succeeds. Pre-upgrade Activity rows remain visible alongside new endings.

After an observation gap, completed, cancelled and unknown endings remain visible and
deliverable; Notify groups catch-up messages. Only the upgrade baseline stays silent.
When accounting cannot cover the full unobserved period, unknown outcomes explain that
lookback limit instead of implying the scheduler has not reported the job.

中文：动态为每次作业结束显示一条记录，优先使用调度器报告的结果与带时区的结束时间。
没有记账能力时会明确说明结果不可用；有历史能力时等待下一次成功的记账采集，记账中断期间最多等待 24 小时。悬停可查看观测延迟，
未知结束时间不会伪装成精确时间。失败标签页仍保留原有的 24 小时失败记录。
Kubernetes Pod 运行期间的容器失败保留在失败列表中；Pod 消失且没有终态记录时，使用此前观测到的容器失败作为结果，但不使用早于作业开始的失败。已有终态记录优先。
Pod 运行中或最终成功时，此前的容器失败仍产生 `job.failed` 通知；升级前的动态记录继续显示。
观测中断后的完成、取消和未知结果仍可见并发送通知，由任务提醒合并补收消息；仅升级基线保持静默。
记账窗口无法覆盖完整空档时，未知结果会说明历史查询范围的限制。

## Exploring activity / 浏览动态

**Since your last visit** on Overview counts the job events recorded after this browser last had
ComputeDeck open, once at least an hour has passed. Each count opens Activity for exactly those
jobs and that period. Cancelled jobs and unknown outcomes are not counted as failed or completed. The time of
the last visit is kept in the browser and never sent.

中文：总览上的“上次查看以来”统计此浏览器上次打开 ComputeDeck 之后记录的作业事件（间隔至少一小时）。
点击数字可在动态页面中查看同一时间段内的这些作业。取消和结果未知的作业不计入失败或完成。上次访问时间只保存在浏览器中。

Open **Activity** from the sidebar, or **All activity** on Overview or Jobs. Choose
Failed, Jobs, Sources, Gaps, My changes or Plugins; Plugins currently shows changes to
tool switches and settings. Scope by cluster/platform, search names and job IDs, and choose
24 hours, 7 days or 30 days. Filters are kept in the URL. A job's **All activity for this
job** link uses `job_filter` on the page (the existing `job` URL parameter still opens a
live-job drawer). Search ignores case for ASCII letters; other characters match exactly.

On Jobs, **Recent activity** lines up the job name, source or node, status and time.
In narrow panels, the source and status move below the job and time. Expand a batch to see
individual results. A time marked **seen** records an observation. A range bounds an event
or covers several events. Hover for the full date and timing details.

Activity groups rows by day. Expand a row for recorded state,
exit code, nodes, elapsed time and translated errors. End times use your local timezone
when an offset is known; otherwise they are labelled as scheduler time. Open the live job
if still listed, otherwise its immutable event snapshot; connections and existing machines
have their own links. **Load older** pages back without splitting collection groups. New
arrivals appear behind an **N new** button until you choose to refresh. Loading, fetch
errors with Retry, an empty history and filters with no matches are shown separately;
errors retain the last successfully loaded rows. If there is no activity in the selected
24-hour or 7-day range, **Show 30 days** widens the range. **Clear filters** removes type,
search, job and scope filters and returns to the default 24 hours, wherever you click it.
Time ranges use the event's own time: a late-observed job ending outside the range will not
appear in that view or its **N new** button. Overview's teaser has no time-range filter.

Overview shows up to five recent changes, with failures and connection problems or
recoveries first. **Mark seen** marks the current activity as read; the teaser then shows
changes that arrive afterward, under **Since you last looked**. Before the first mark,
the heading is **Activity**. Opening Activity does not mark anything seen. Read state
stays in this browser and is not shared with other viewers. Without browser storage,
the teaser shows recent activity and hides the read controls. Example mode also shows
recent activity without reading or changing your read state. The Jobs Failed tab still
includes failures found during the first collection, which do not appear in Activity.

中文：从侧栏进入**动态**，或点击概览及作业页的**全部动态**。可按失败、作业、来源、观测空档、
我的更改、插件筛选；插件目前显示工具开关和设置的更改。支持集群或平台范围、名称及作业 ID 搜索，
以及 24 小时、7 天、30 天范围，筛选保存在 URL 中。作业动态链接使用 `job_filter`，
原有 `job` 参数仍用于打开实时作业抽屉。搜索忽略 ASCII 字母的大小写，其他字符按原样匹配。

作业页的**最近动态**按作业、来源或节点、状态、时间分列。窄屏下，来源和状态移到第二行。
展开分组可查看每个作业的结果。“观测于”表示采集服务看到变化的时间。
时间范围表示一次变化可能发生的区间，或一组事件覆盖的时段。悬停可查看完整日期与时间说明。

动态页按日期分组。展开后显示已记录的状态、退出码、节点、运行时长及翻译后的错误。
已知时区的结束时间显示为本地时间，否则标注为调度器时间。
仍在列表中的作业打开实时详情，其余打开事件快照；存在的连接和机器也有详情链接。**加载更早的动态**
不会拆分采集合并组，新动态通过按钮提示，点击后才刷新列表。加载中、加载失败并重试、历史为空及筛选无匹配
分别显示，失败时保留上次成功加载的内容。所选的 24 小时或 7 天内没有动态时，点击**查看 30 天**可扩大范围。
两处**清除筛选**都会移除类型、搜索、作业和集群或平台筛选，并恢复默认的 24 小时。
时间范围按事件自身的时间筛选：延迟观测到的作业结束若不在范围内，不会出现在该视图或新动态按钮中。
概览摘要不按时间范围筛选。

概览最多显示五条最近动态，优先显示失败及连接故障和恢复。**标为已读**将当前动态标记为已读，
此后摘要显示新到达的动态，并使用“自上次查看以来”标题；首次标记前标题为“动态”。
打开动态页不会自动标记。已读状态仅保留在当前浏览器，不与其他查看者共享。
浏览器存储不可用时，摘要显示最近动态并隐藏已读控件。示例模式同样显示最近动态，不读取或更改你的已读状态。
作业页的失败标签仍包括首次采集发现的失败，这些记录不会出现在动态中。

## Observation gaps / 观测空档

Activity shows grey rows with absolute times when job sources go unobserved long enough
to risk missing history. The row gives the full interval between observations. When a
known history window does not cover it, a second sentence says which earlier failures
could not be checked. Unknown windows and unavailable history never imply complete
coverage. Slurm and PBS check 24 hours; LSF is limited by its readable `CLEAN_PERIOD`
(at most 24 hours); Kubernetes cannot recover deleted pods. Collection lookbacks and
the Failed tab are unchanged. Normal daily scheduling does not produce a gap each day.
With a known history window, a gap must exceed the largest of the window minus one
hour, one collection interval plus 15 minutes, and one hour. For example, a daily
source produces a row after 24 hours 15 minutes; a one-hour window with a 10-minute
interval produces one after an hour. Unknown or unavailable history instead requires
a gap longer than both one hour and two collection intervals.

A separate row says that ComputeDeck was not running or the computer was asleep when
more than five minutes pass between service heartbeats. Source gaps covered by that
service gap are suppressed unless a known history window leaves part of the unobserved
period unchecked. In that case the source warning remains alongside the service gap.
An unknown history window adds no coverage boundary, so the covering service gap is shown
alone. These are Activity records, never Notify alerts; plugins must explicitly subscribe to `source.gap` or `service.gap`. Cloud and SSH-host sources
do not produce source gap events.

中文：作业来源长时间未被观测时，动态显示灰色空档记录，并以绝对时间标明两次观测之间的完整区间。
如果已知的历史窗口无法覆盖该区间，会补充说明哪个时间之前的失败记录无法检查。
历史窗口未知或本次历史采集失败时，不会暗示记录完整。Slurm 和 PBS 检查最近 24 小时；
LSF 受可读取的 `CLEAN_PERIOD` 限制，最多 24 小时；Kubernetes 无法恢复已删除的 Pod。
采集回溯范围与失败标签页保持不变，正常的每日采集不会每天生成空档记录。
历史窗口已知时，空档必须超过以下三者中的最大值：历史窗口减一小时、一个采集间隔加 15 分钟、一小时。
例如，每日采集的来源超过 24 小时 15 分钟后才显示空档；历史窗口为一小时且每 10 分钟采集时，超过一小时后显示。
历史窗口未知或历史不可用时，空档必须同时超过一小时和两个采集间隔才会显示。
服务心跳间隔超过五分钟时，会单独说明 ComputeDeck 未运行或电脑处于睡眠状态，
被服务空档覆盖的来源空档通常不再单独显示；如果已知记账窗口无法覆盖完整的未观测区间，
仍保留来源空档以说明无法检查的历史。窗口未知时没有额外的覆盖边界信息，仅显示覆盖该区间的服务空档。
这些记录只出现在动态中，不触发 Notify 通知；
插件需明确订阅 `source.gap` 或 `service.gap`。云来源和 SSH 主机不生成来源空档事件。

## Understanding a failure

Failure rows open the job drawer. The Result column shows how long the attempt ran;
Ended is relative, with the absolute time on hover, only when its timezone is known.
Old records without an offset keep their labelled scheduler time. The drawer distinguishes
"What happened" (a scheduler-reported cause and its verbatim reason) from "Likely" hints.
Signal 9 supports the SIGKILL hint; status 127 supports command not found. Each hint shows
its evidence; hints are suppressed when a scheduler reason is present. Statuses 1–125
remain factual program exits even with a reason, PBS negative codes are scheduler codes,
and other raw codes remain unexplained. Exit 137 alone is never treated as proof of OOM.

The drawer shows ran-for versus time limit and the log path when supplied; missing values
are not inferred. Slurm reads the accounting time limit, PBS reads requested walltime
and the output path (including any host prefix), and Kubernetes reads the pod deadline.
LSF limits and log paths remain unavailable; Slurm does not query version-sensitive
stdout/stderr fields. Failure cards retain a "Next step" below the explanation.
A copy-only inspection command (`sacct`, `qstat -fx`, `bhist -l`, or `kubectl describe pod`)
helps inspect those details on the matching cluster or Kubernetes context. ComputeDeck
never runs it. Unknown outcomes on clusters without history do not offer an inspection
command. History freshness is labelled "Failure history updated".

Job rows in Activity, including expanded group children, open an event snapshot addressed
by `?event=<id>`. Links remain usable after the attempt leaves the 24-hour failure list,
within event retention. Event snapshots hide utilization meters. Legacy `job.ended` records
and unknown `job.finished` outcomes say "Last seen …; ended between collections", using
the job snapshot's observation time separately from "Event observed". The latter uses
the event's `data.observed_at`, or its `at` collection time for legacy records. Unknown outcomes
also keep their reason for being unknown. Missing or expired events show an unavailable drawer.

中文：失败记录可打开作业详情；结果列显示运行时长。只有已知时区的结束时间才显示相对时间，
悬停显示绝对时间；旧记录仍标注为调度器时间。“发生了什么”区分调度器报告的原因、原始原因文本
和附有依据的“可能原因”。只有信号 9 才提示 SIGKILL，状态 127 提示找不到命令；已有调度器原因时不显示推测。
1–125 是程序退出状态，即使有原因文本也保留该事实；PBS 负值属于调度器代码，其余退出码不作解释。仅凭 137 不推断内存不足。
已提供时才显示运行时长与时间限制、日志路径：Slurm 读取记账时间限制，PBS 读取申请的运行时限
及输出路径（保留主机前缀），Kubernetes 读取 Pod 截止时长。LSF 暂不读取限制与日志路径；
Slurm 不查询依赖版本的标准输出或错误路径字段。失败解释下方保留“下一步”建议。
检查命令只复制、不执行，请在对应集群或 Kubernetes 上下文中运行。没有历史能力的集群，其未知结果不提供检查命令。历史新鲜度标为“失败历史更新于”。
动态中的作业记录（含展开的分组子项）通过 `?event=<id>` 打开事件快照，在事件保留期内不受
24 小时失败列表限制。快照不显示利用率仪表；旧的结束事件和未知结果均标注作业快照的最后观测时间与
“在两次采集之间结束”，与“事件观测时间”分开显示。后者使用事件的 `data.observed_at`，旧记录则使用 `at` 采集时间。
未知结果还保留其原因。已过期或不存在的事件显示不可用提示。

## Job arrays

Jobs and Overview group two or more listed elements with the same cluster and array id
into one row. Filtering by tab, cluster or search happens first, so a summary includes only
the matching elements; a single matching element remains an ordinary job row. Searching
matches the array id as well as element ids. Overview takes its first eight rows after grouping.
Tiles, tabs and panel counts still count elements using the server summary.

The array row shows one summary ("30 jobs · 4 running", or "· N queued" when nothing runs),
queue or QoS (`mixed` when they differ), and a short label for the most common reported pending
reason. The per-state counts (running includes configuring and completing), the partition, the
reason sentence and every element's own reason are in the array drawer.
Missing reasons are not counted. GPUs held sum
only elements holding an allocation: a missing GPU count makes the result `≥ N`, or `—` if no
positive subtotal is known. Pending requests are not
held GPUs. Any stale element marks the array as last-known: the row is dimmed and one mark in
its State cell gives its oldest observation time. CPU and elapsed totals are not inferred; inspect the individual elements.

Click or press Enter on an array row to open its `?array=<cluster>:<array_id>` drawer.
It lists all currently listed members of that array, independently of the page filters,
including retained last-known jobs. Shared cluster, user, queue or QoS and partition facts
appear once above a compact element table (`mixed` for differing values, `—` for unknowns).
The drawer uses the scheduler's terms: Partition and QoS for Slurm, or a single Queue for PBS and LSF.
Each row shows the element index and full job id, state, allocated or requested GPUs,
node or pending reason, run or wait time, and a stale tag when needed.
The first 50 are shown, with **Show next 50** and
**Show all** controls. Opening an element uses its existing job drawer; Back returns to the
array. The drawer follows membership on each poll, and explains when the array is no longer
listed. It does not run scheduler commands. The Failed table folds failures of one job name or
array on a cluster that ended with the same state and exit code into one row with their count;
opening the row lists each job, and a failure seen once stays an ordinary row.

作业页和总览把同一集群、同一数组中至少两个已列出的元素合并为一行。先按标签、集群和
搜索条件筛选，再分组，因此摘要只包含匹配的元素；仅匹配一个元素时仍显示普通作业行。
搜索同时匹配数组 ID 和元素 ID。总览在分组后取前八行。卡片、标签和面板的
计数仍按元素计算，使用服务端汇总。

数组摘要显示数量非零的运行中（含配置和收尾）、等待中及其他状态、队列或 QoS、分区
（不同则显示“混合”），以及最常见的已报告等待原因和其他已报告原因的种类数，不计入缺失原因。
GPU 占用仅汇总已占用资源的元素；部分数量未知时显示 `≥ N`，没有已知的正数小计时显示 `—`，不会把等待请求当成
占用。任一元素过期时整组标记为上次已知状态，观测时间取最早值。CPU 和运行时长不推算总数，
可查看单个元素。

点击数组行或按 Enter 可打开独立的 `?array=<cluster>:<array_id>` 抽屉。抽屉不受页面筛选
条件限制，列出当前已列出的全部成员（含保留的上次观测作业）。集群、用户、队列或 QoS 和分区
只在紧凑元素表上方显示一次，值不同时显示“混合”，未知时显示 `—`。抽屉使用调度器自身的术语：
Slurm 显示“分区”和“QoS”，PBS 和 LSF 仅显示一个“队列”。每行显示元素索引及完整作业 ID、
状态、占用或请求的 GPU、节点或等待原因、运行或等待时长，以及必要的过期标记。
先显示 50 个，可“再显示 50 个”
或“显示全部”。打开元素进入原有作业抽屉，返回可回到数组。每次轮询更新成员，数组不再列出时
明确提示；不执行调度器命令。失败表把同一集群上作业名或数组相同、且结束状态与退出码相同的失败合并为一行并显示数量；展开该行可逐个查看作业，只出现一次的失败仍是普通行。

## Activity collection groups / 动态采集合并

Activity collapses three or more events of the same type and source collected together.
Expand a row to see up to 50 events, prioritizing failures, then unknown outcomes,
then other events (newest ID first within each class), followed by “and N more”
for larger groups. Totals, names, outcome counts, failure indicators and time ranges
cover the entire group, with failures first and a red dot if any child failed. Known job times
always take precedence: children retain their own end/start times, and a group whose
children all have known times shows their first-to-last range. Only children without a
known time use the previous-success-to-observation window after a gap; a group containing
such children also shows that window. Equal range endpoints display a single time.
Unknown times keep their observation-time labels, including on group rows when any
child lacks its own time, even without a collection gap. Grouping does not change job
or failure totals.

动态将同一来源、同一类型、同一轮采集中的三个及以上事件合为一行，展开后可查看最多
50 个事件及结果，依次优先显示失败、未知和其他结果，同类按事件 ID 从新到旧排列，更多事件显示为“另有 N 个事件”。合并行的总数、名称、结果数量
（失败优先）、失败标记及时间范围仍涵盖全部事件，含失败事件时显示红点。
已知作业时间优先：子事件显示自身结束或开始时间；全部子事件时间已知时，合并行显示
最早至最晚时间。只有时间未知的补收事件及包含这些事件的合并行，才显示上次成功采集
至本次观测的区间；区间起止相同时只显示一个时间。未知时间保留观测时间标注；
只要任一子事件自身时间未知，合并行也显示该标注，即使没有采集中断。
合并展示不改变作业数或失败总数。

## Your changes / 你的更改

Recent activity includes successful changes you make in ComputeDeck: adding, editing,
pausing, resuming or removing sources; adding, editing or removing collection machines
and hand-added machines; switching tools on/off or saving their settings; and importing
configuration. These are grey rows, separate from job outcomes and collection gaps. A
source change scrolls its Sources group into view while that source still exists, keeping
all groups visible; removed sources have no link. The recorded name is the name at the
time of the action. Installed tools use their current localized name; removed tools keep
the recorded name. Saving unchanged source, machine or tool settings produces no row.

Records contain changed field names, never their values; tool settings omit even the
field names. Edited rows show raw changed field names, never values; pause/resume rows
show any other changed fields except `enabled`, while added, removed, tool and import
rows show no field list. Imports produce one summary with counts. Pausing and immediately resuming
keeps both records. These records are kept for 30 days and never trigger notifications or
plugin handlers. Language and server-name preferences do not produce records. Activity
requests `include=changes`; API event lists omit them unless requested explicitly.

最近动态会显示你在 ComputeDeck 中成功保存的更改：添加、编辑、暂停、恢复或移除数据源；
添加、编辑或移除采集机器和手动添加的机器；开启、关闭工具或保存工具设置；以及导入配置。
这些灰色记录与作业结果、采集空白分开显示。数据源仍存在时，更改记录会滚动到对应的数据源分组，同时保留其他分组；
已移除的数据源不再显示链接。名称保留为操作发生时的名称。
已安装的工具使用当前语言的名称；已卸载的工具保留记录时的名称。保存未更改的数据源、机器或工具设置不会产生记录。

记录只包含更改的字段名，不包含字段值；工具设置连字段名也不记录。
编辑记录显示更改的原始字段名，不显示字段值；暂停或恢复记录只显示 `enabled` 之外的更改字段，
添加、移除、工具和导入记录不显示字段列表。每次导入只生成一条带数量的摘要。
暂停后立即恢复会保留两条记录。这些记录保留 30 天，不会触发通知或插件处理程序。
语言和服务器名称偏好设置不产生记录。动态面板会请求 `include=changes`；API 默认不返回这些记录。

## Notification delivery / 通知发送状态

Notifications refreshes its recent-message log about every 30 seconds while the page is
visible and the tool is on. A configured channel whose latest recorded attempt in the
last 24 hours failed appears as a Notifications warning in Needs attention, with its
channel label and last error code. Pending retries count too. Opening the warning goes
to Notifications. A later successful attempt or test clears the warning; switching the
tool off hides it. The time shown is the last failed attempt, not when the problem began.

Activity shows recorded notification outcomes beside the event: Sent, Failed, Suppressed,
Grouped or Dropped. Grouped means included in a digest, not delivery success; mixed
outcomes can mean different rules or channels. Channel delivery results are shown on
the digest leader and aggregate row; siblings show Grouped rather than implying each
had a separate message. Suppressed siblings retain the rate-limit status. Outcomes use the retained 500-row log,
so a missing label means unknown. Activity reads these outcomes when it loads the rows;
Notifications has the automatically refreshed delivery log. Example mode shows fictional
outcomes and a failing Team alerts channel, without reading live deliveries.

中文：任务提醒页面在可见且工具开启时，约每 30 秒刷新近期消息。已配置渠道在最近 24 小时内的
最后一次发送尝试失败时，待处理列表显示带有“任务提醒”标签的警告，列出渠道名称和最后的错误代码，
等待重试的失败也包括在内。点击警告进入任务提醒页面；之后发送或测试成功会清除警告，关闭工具会隐藏它。
显示的时间是最后一次失败尝试的时间，不代表问题开始时间。

动态在事件旁显示已记录的通知状态：已发送、失败、已抑制、已合并或已丢弃。已合并表示包含在摘要中，
不代表发送成功；多个结果可能来自不同规则或渠道。摘要首条事件和汇总行显示消息发送结果，
其余事件仅显示“已合并”，避免误以为每个事件都单独发送了消息；限流事件仍显示“已抑制”。状态来自保留的最近 500 条日志，未显示状态表示未知。
动态加载记录时读取这些状态；任务提醒页面的发送日志会自动刷新。示例模式使用虚构状态和发送失败的
Team alerts 渠道，不读取真实发送记录。

### Per-GPU SSH availability / SSH 单卡可用状态

Machine drawers show Free, Busy, Busy (processes not visible), or Unknown for each GPU,
with memory, utilization, and up to two owners with process counts and memory. Unknown
memory is shown as `—`, just like unknown utilization. Owners sort by memory (unknown last),
then process count. Owner totals cover only the shown processes when the 16-process
cap is reached; PIDs are not displayed. The section uses its own `gpus_observed_at`,
which probes never refresh. Older samples without a timestamp say “Sample time unknown”.

Where to run has a separate Machines panel for running SSH-source instances with GPU samples
no older than twice the collection interval. Missing instances are excluded. Only `in_use: false`
counts as free. Unknown states or models keep free counts as lower bounds, with the missing count stated. Rows sort by
known free GPUs and are muted when fewer than requested are known free. Model filtering
includes machine models; machines with no matching GPU are hidden with a count note, while
unknown models remain visible. Copy-only SSH and NVIDIA CUDA settings select known-free indexes
in ascending index order, up to the requested count; fewer free GPUs means fewer selected,
with both counts stated on the copy button.
A separate count note identifies machines hidden because their GPU sample is missing or too old.
The copied setup is one command: `ssh -t 'lab-server' 'export CUDA_DEVICE_ORDER=PCI_BUS_ID CUDA_VISIBLE_DEVICES=2; exec "${SHELL:-sh}" -l'`.
Pasting it opens an SSH shell with the selected GPU settings; run your command in that shell.
Copying runs nothing and reserves no GPU. SSH hosts
do not appear in the paid-cloud idle list. Hand-added machines do not yet retain per-GPU data.

机器抽屉逐卡显示空闲、使用中、使用中但进程不可见或未知，以及显存、利用率和最多两位
用户的进程数与显存。未知显存与未知利用率统一显示为 `—`。用户按显存用量（未知排最后）、
进程数降序排列。可见进程或空进程列表下达到 max(1024 MiB, 总显存的 5%) 的用量
表示使用中；只有空进程列表且已知显存低于阈值才是空闲。进程不可读，或没有可见进程且
显存未知时，状态保持未知。任一卡未知都会使机器的总使用量未知。每卡最多保留 16 个进程，
超出时说明用户合计仅覆盖已显示的进程；不显示 PID。单卡列表使用独立采样时间，探测不会刷新它。
旧采样缺少时间戳时显示“采样时间未知”。

“在哪里运行”的机器面板仅采用运行中 SSH 来源实例最近两个采集周期内的有效单卡采样，
不再报告的实例不参与比较。未知卡不计为空闲，空闲数标为下界并说明未知数量。按已知空闲卡数排序，不足请求数量时淡化显示。
型号筛选包含机器型号；没有匹配 GPU 的机器隐藏并汇总数量，型号未知的机器仍然显示。
SSH 和 NVIDIA CUDA 设置仅供复制，按编号升序选取已知空闲卡，
最多选取请求数量；不足时选取所有已知空闲卡，并在复制按钮上说明选取数量和请求数量。
GPU 采样缺失或过旧而隐藏的机器会单独汇总数量。
复制内容是一条 SSH 命令，会在远端设置 `CUDA_DEVICE_ORDER=PCI_BUS_ID` 和 `CUDA_VISIBLE_DEVICES`，
然后打开 shell；粘贴后在该 shell 中运行你的命令。
复制操作不会执行命令或预留 GPU。SSH 主机不再出现在付费云实例的低利用率列表中；手动添加机器尚不保留单卡数据。

The partial-total reason `summary_gpu_processes_unavailable` means GPU use could not be
read on every GPU, whether because processes were unreadable or memory was missing without
visible processes. The reason code is unchanged; it does not imply the process query failed.

部分总量的原因码 `summary_gpu_processes_unavailable` 表示部分 GPU 的使用情况无法读取：
可能是进程不可读，也可能是没有可见进程且显存缺失。原因码保持不变，并不表示进程查询一定失败。

### Copying requests and reusing job shapes

Where to run offers **Copy command** on Slurm options estimated likely, possible,
behind your queue or busy, unless a per-job rule decides the verdict. It copies only;
the toast confirms that nothing was submitted. When several logins of the cluster are
connected, the option and the toast name the login to run it with. The command is
`sbatch <flags> your-job.sh`, with the name of your own script to put in. The menu beside
it chooses the flags alone or `#SBATCH` header lines instead and remembers the choice in
this browser when storage is available.

QoS always comes from the selected option when its name can be used safely in a flag.
Model spelling comes from current scheduler node records for this cluster, regardless of
node health: a case-insensitive match must yield exactly one safe spelling. Account and
partition still require an unambiguous value from your own current jobs or recent
failures in that QoS. Current jobs from any twin login with the same cluster and
username can provide evidence. A partition also needs a currently observed usable
matching node. Missing or unsafe flags are combined into one visible note. Model
omissions, multi-node layout and zero-time notes stay separate; no copied format
contains these notes. A model containing spaces, or without one unambiguous current
spelling, is omitted with a note to add the model before submitting. Generic GPU counts
and entered run time come from the request. Positive hours round to the nearest minute
(at least one minute); zero is omitted because Slurm would interpret it as unlimited.
Node count is added only when every matching usable node has the same known GPU capacity
and the request exceeds that capacity and is an exact multiple of it; the GPU flag then
uses the per-node count. Otherwise a known need for multiple nodes is explained without
inventing a layout. Review these partial flags before using them. PBS, LSF and
Kubernetes do not offer submission copying.

Up to four preset chips reuse distinct positive GPU-count/model shapes from your current
jobs and recent failures, newest first by submission time for current jobs and end time
for failures, falling back to observation time when those times are unknown.
Labels and deduplication use the count and model actually
filled; unlisted or multiple models become a model-less request. They clear the optional
run time and perform no action on a source. Pending and failed job drawers link to the
same form with `#/plan?from=<job id>` plus the GPU count and, if listed, a single model.
From-only links resolve the job while it is available; explicit form parameters win and
survive the job leaving the list. Unknown or zero job GPU counts require you to enter
the intended request. The banner names the source job and its own GPU count, or just its
name when that count is unknown or zero. Its waiting login/QoS is marked, including a
merged twin login. Neither queue counts nor ranking are adjusted. Clearing the job
context keeps the form values. Clearing the GPU count retains its current value and does
not restore the source job's model over your selection.

Prefilling run time in presets and drawer links remains deferred in this slice. Jobs already have an optional
`time_limit` (including Slurm/PBS failure records and example data); a later change could
fill hours from it when known and parseable.

中文：“在哪里运行”在 Slurm 的“很可能开始”“可能开始”“可能排在你的作业之后”和“空闲不足”选项上提供“复制命令”，
由每作业规则决定的选项除外。操作只复制，提示明确说明未提交任何作业。同一集群连接了多个登录身份时，选项和提示会写明该用哪个身份运行。复制的命令为 `sbatch <参数> your-job.sh`，请换成自己的脚本名。
旁边的菜单可改为只复制参数或 `#SBATCH` 脚本头部，格式偏好在浏览器允许时保存。
QoS 始终来自所选选项，只要名称可安全用于参数。型号写法来自该集群当前的调度器节点记录，
不受节点健康状态影响：忽略大小写匹配后必须只有一种可安全用于参数的写法。账户和分区仍需
同一集群、用户名和 QoS 的当前作业或近期失败记录提供唯一值；任一相同账户的重复连接都可
提供当前作业证据。分区还必须出现在当前观测的、符合型号且可用的节点上。
未知或不安全的参数合并为一行提示，型号、多节点布局和零运行时间的提示保持独立；复制的
内容均不包含提示文字。包含空格或无法确认唯一当前写法的型号会省略，提示提交前补充。
GPU 数和运行时间来自表单；正数小时四舍五入到分钟（至少一分钟），零因在 Slurm
表示不限时而省略。仅在所有匹配可用节点的 GPU 容量一致且已知、请求超过单节点容量并可整除时
添加节点数，同时把 GPU 参数改为每节点数量；其他已知多节点需求只提示，不推测布局。
使用前请检查这些可能不完整的参数。PBS、LSF 和 Kubernetes 不提供提交参数复制。

最多四个预设按钮复用当前作业和近期失败记录的资源需求，按实际填入的 GPU 数量和型号生成
标签并去重；按当前作业的提交时间或失败作业的结束时间从新到旧排列，时间未知时使用观测时间。
未列出的型号或多型号请求按不指定型号处理。预设会清空可选运行时间，
不操作任何来源。等待和失败作业详情可通过 `#/plan?from=<作业 ID>` 及资源参数进入表单；
型号只有在列表中存在且为单一型号时才填入。仅含 from 的链接在作业仍存在时解析，显式资源参数
优先，并在作业离开列表后保留。GPU 数未知或为零时提示填写需求。横幅显示作业自身的 GPU 数，未知或为零时仅显示名称。
页面标明关联作业及其等待的登录/QoS，合并的重复登录也可识别；队列数量和排序均不改变。清除作业关联保留资源输入。
清空 GPU 数量时保留当前数值，不会用来源作业的型号覆盖已选型号。

本项的预设和详情链接暂不自动填入运行时间。作业已有可选的 `time_limit` 字段（包括 Slurm/PBS 失败记录和示例数据）；
后续可在该值已知且可解析时用于填入小时数。

## Running cost estimates

Cloud and machines shows **Running now** from `summary.spend` for the selected group,
before text-search filtering. The server computes the same figures for the fleet, each
group and each login. Only held instances from current, enabled cloud API listings count,
including third-party cloud drivers. A hand-added machine participates only when an hourly
price was typed (including zero): `manual_state()` running counts its price; otherwise it
is listed with `summary_lifecycle_unknown`. Hand-added machines without a typed price are
neither counted nor listed. The built-in `ssh` driver's rows and sources are outside spend,
including failed or stale SSH sources. Disabled sources are excluded.

For cloud API sources, missing prices or currencies, uncertain lifecycles and unavailable
listings are named behind the figure itself: the **Running now** tile's “≥ $1.04/h” opens a list
(accessible name “≥ $1.04/h, 2 unpriced”) with links and reasons. Known totals read **≥** when
that coverage is incomplete; unknown totals show **—**. Each currency has its own tile. If
nothing priced is running and no cost is unknown, Cloud shows no running-cost tile and Usage &
cost says **No priced instance running**. The tiles are hidden in scopes with
neither an enabled cloud API source nor a hand-added machine with a typed price.
The server supplies this visibility decision as `summary.spend.applies`. Each currency has
its own hourly total. A supplied zero price remains a known zero.

Rows have one compact platform/state line: **up 3 d 4 h** for a provider start or
**seen running 2 h** for an observation window, followed by **≈ cost** only when known.
Unknown parts are omitted. The panel note and drawer label estimates as **not a bill**;
the drawer keeps the start's origin and any **As of** cutoff. Durations show days and hours,
or whole minutes below an hour, rounded down. The drawer also states the whole-instance
price and, for a known positive GPU count, the approximate price per GPU-hour. Cost is
current price × elapsed hours; it does not reconstruct past price changes or include
storage and other charges. This note appears in the drawer only
when a cost estimate is shown.

`started_at` is used only as a provider-documented start of the current run: RunPod's
[`lastStartedAt`](https://docs.runpod.io/api-reference/pods/GET/pods) for RUNNING pods, and
EC2's [`LaunchTime`](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_Instance.html)
for running instances. Invalid or timezone-free values are unknown. EC2 has no collected
price, so it shows the start without a cost. Vast.ai's `start_date` is not used because its
reset-on-restart semantics have not been confirmed. Lambda, GPUhub and SSH sources do not
supply a provider start in this slice. GPUhub prices are used only for single-GPU
containers: its API reference does not specify whether the hourly base price is per
GPU or per container. Multi-GPU containers and those with unknown GPU counts stay
unpriced pending confirmation (see [GPUhub](drivers/gpuhub.md)).

When no provider start is known, `seen_running_since` gives the contiguous observation
window. It carries only between held observations at most two source intervals apart;
a stop, uncertain state, disappearance, backwards time, observed provider restart or
longer gap resets it. The drawer says **3 d 4 h since ComputeDeck first saw it running
in this observation window**, never a lower-bound claim about this run: polling can miss
a stop and restart. An unobserved start remains unknown. Hand-added machines do not receive a stored observation window.
When the source is stale, disabled, failed or lacks current instance data, estimates stop
at its last successful collection and say **As of** with the local time. A missing
observation time leaves cost unknown. Observed daily estimates are described under
Usage & cost below.

## 运行费用估算

「云与机器」的当前费用来自所选分组的 `summary.spend`，不受文字搜索筛选影响。
服务端统一计算全局、分组及各登录的结果。仅计入已启用且采集有效、状态为
`running` 或 `reported_running` 的云 API 实例，包括第三方云驱动。手动添加的机器仅在
填写了小时单价（包括零）后参与费用统计：`manual_state()` 为运行时计入单价，否则
以 `summary_lifecycle_unknown` 列出。未填写单价的手动机器不计入，也不列为费用未知。
内置 `ssh` 驱动的机器和数据源均不参与费用统计，包括采集过期或失败的 SSH 数据源。
已停用的数据源不计入。

云 API 实例缺少单价或币种、运行状态未知或采集不可用时，仍列出名称、原因和链接；
已知金额显示 **≥**，全部费用未知时显示 **—**。没有已知单价的实例运行且没有未知费用时，
显示「当前无已知单价的实例运行」。所选范围内既无已启用的云 API 数据源，也无填写单价的手动
机器时，隐藏整条费用说明；该显示条件由服务端 `summary.spend.applies` 统一提供。各币种分别汇总，绝不相加；明确填写的零单价按已知零处理。

行中仅保留一条平台与状态信息，追加「已运行 3 天 4 小时」或「已观测运行 2 小时」，
费用已知时再追加「≈ 金额」；未知部分不显示占位符。面板说明及详情注明「估算，非账单」，
详情保留起始时间的来源和「截至」时间。时长向下取整，显示天和小时，不足一小时显示分钟。
小时单价属于整个实例；GPU 数量已知且大于零时另列每 GPU 小时的近似价格。估算使用当前单价乘以时长，不还原历史
价格变动，也不包含存储及其他费用；详情中仅在显示费用估算时附上此说明。
RunPod 和 EC2 使用平台记录的本次启动时间；EC2 没有采集单价，因此只显示起始时间。其他平台在本阶段仅使用连续观测窗口。
GPUhub API 文档未说明小时基础价格是每 GPU 还是每容器，因此仅使用单 GPU 容器的价格；
多 GPU 或 GPU 数未知的容器单价保持未知，等待确认（见 [GPUhub](drivers/gpuhub.md)）。

缺少平台启动时间时，详情显示「距 ComputeDeck 在本次观测窗口首次看到运行已过 3 天 4 小时」。
手动添加的机器不记录观测起始时间。连续两次观测必须均为运行状态，间隔不超过两倍采集周期；停止、状态未知、消失、时间倒退、平台
报告重启或更长的间隔会重置窗口。轮询可能漏掉中间的停止和重启，因此这不是本次运行
费用的下界。采集过期、失败、停用或缺少当前实例数据时，估算停在最后成功采集时间并
显示「截至」；时间未知则费用未知。按观测历史汇总的每日费用见下方「用量与费用」。

## Usage & cost: now and over range

Usage & cost (`#/usage`) is the home of the allocation/utilization chart; Overview
links to it. It leads with one **Spend today** card for each currency, with the last seven
days in one line below it, the currency with most spent in seven days first, and one
**GPU-hours, 7 days** card for all connected logins together. Then come GPUs in use now, the
spend rate now and GPU utilization, and the chart. With no price and no spend recorded,
GPU-hours, GPUs in use and GPU utilization lead. Until the history arrives, the cards hold
placeholders, as the order of the currencies is not yet known. The tables are behind one
disclosure, which also holds the average CPU and memory utilization; a link with `by=` opens
it. The current figures use `summary.groups` for your GPUs
in use and `summary.spend` for hourly rates by group, with currencies kept separate. The top
eight groups are shown separately; Other retains any unknown members as a lower bound. Unknown values
use an empty hatched track. Missing prices, uncertain lifecycle states and unavailable
cloud connections remain named behind the figures themselves: each partial figure opens the
list. The current rate is an estimate, not a bill. Priced running instances are a table (Instance, Rate,
Running for, Cost so far) whose rows open their drawers by keyboard or pointer; a run only
seen running, not reported by the provider, reads as a lower bound. No run detail is shown
when the start is unknown. Disabled connections are excluded.

**Over range** keeps `24h`, `7d` or `30d` in the URL; legacy `24` maps to 24h,
while `72`, `3d` and `168` map to 7d so an offered chip is always selected. New history
points retain the already-computed group figures, including known allocation,
missing-source counts, currency rates and cost uncertainty. Raw points
are kept for 30 days. Opt-in server rollups integrate these raw observations, never
the chart's thinned points, using sample-and-hold until the next observation, capped
at 30 minutes in every range. This uses the chart rule's floor at raw resolution,
without its scaling for thinned points. The same observed hour therefore has the
same GPU-hours, spend and coverage in every range. Nothing is extrapolated past
the response time. Daily bars use the viewer's local calendar days;
boundary hourly buckets are prorated, including timezone offsets and DST boundaries.
Days cut off by the range show the local start or end time they cover.

Partial days show observation coverage (on hover in the daily tables, as a mark on the
period figures); uncertain quantities show lower bounds or unknown. Before-upgrade days and days without collection read **Not recorded**, not
zero. GPU-hours rows use the time that the group's allocation or lower bound was known;
a collected but entirely unknown group reads **Not measured**. Groups without an enabled
source are omitted from new samples even when cloud instances are retained, so paused
groups leave missing time. Hand-added platform groups remain included.
Spend coverage still means collection time, not proof that every price was known.
Values following ≥ are rounded down to the displayed precision. Historical groups
no longer configured carry a “removed” label.
Daily spend and the **Spend today** cards with their seven-day lines are **estimated from hourly prices
observed while ComputeDeck was collecting, not a bill**. The two headline totals use
the last seven days, independent of the selected range, so they lead the page; the range
control in the heading of **Over time** changes the chart, the daily tables and the bars by
login. They exclude collection
gaps and do not reconstruct provider billing, storage charges or prices before
observation. They are separate from each instance's start-time-based estimate.

**GPU-hours by login** answers "by whom" for the selected range: one bar per login, ranked,
with the same integrals, 30-minute hold, lower bounds and unknowns as the tables above it.
A login is one enabled source: a scheduler login (its own running jobs), a cloud account
(its held instances) or an SSH machine (which counts every user's GPUs on that machine, as
**GPUs in use** does). Two scheduler logins with the same cluster and username list the
same jobs and count once. Machines added by hand have no login and appear under their
platform, so the bars add up to the cluster and platform columns. A login's estimated
spend is printed under its bar only when a price was observed for it; no figure there is
not a claim of no cost. The top eight are shown, then Other. A login that has since been
removed keeps its recorded hours under its source id, marked “removed”.

When a scheduler reports accounts, **Account** switches the bars to **GPU-hours by
account**, one per cluster and account (Slurm account, PBS `Account_Name`, LSF project,
Kubernetes namespace), and keeps the choice in the link (`by=account`). It counts the GPUs
of the configured logins' running jobs under each job's account, not the account's use by
other people. An account is a known zero while its cluster is listed without a job of it,
and no more certain than its cluster: while any login of the cluster is not current, or a
running job has no GPU count, every account of that cluster is a lower bound. Jobs without
an account, cloud instances and machines are not in this view, so it can add up to less
than the cluster columns. Prices belong to instances, never to jobs, so accounts carry no spend.

Both breakdowns begin with the first sample recorded after upgrading: history points from
before then hold cluster and platform figures only, and nothing in them says which login or
account held a GPU. Until a whole range has been recorded this way, its bars read as lower
bounds (“≥ n”), or **Not recorded** when none of it has; earlier usage is never
reconstructed or split in proportion.
The example includes two currencies, a collection gap and pre-upgrade history, three usernames on one cluster and three scheduler accounts. Its per-group GPU counts sum to each chart point’s known allocation, each group's logins and accounts sum to that group, and groups become unknown when their collection failed, as a login does from its own last collection. Source gaps start at the last successful collection; an unprobed machine starts contributing unknown usage only after it was added, and an unknown GPU reading only from its observation time. Groups containing only machines not yet added are absent from earlier points.

## 用量与费用：当前与所选时间范围

「用量与费用」（`#/usage`）集中展示用量趋势图，概览通过链接进入。页面先为每个币种显示一张「今天
费用」卡片，下面一行是近七天费用（七天内花费最多的币种在前），另有一张「近 7 天 GPU 小时」卡片，
合计所有已连接的登录身份。随后是当前使用中的 GPU、当前每小时费用和 GPU 利用率，然后是趋势图。
没有价格也没有费用记录时，改由 GPU 小时、使用中的 GPU 和 GPU 利用率领先。历史数据到达前币种顺序
未知，卡片只显示占位块。各表格收在一个折叠区内（CPU 与内存平均利用率也在其中），带 `by=` 的链接
会将其展开。当前数值直接读取
服务端分组汇总，展示你使用中的 GPU 及每小时费用，不混合币种。前八组单独显示，
「其他」包含未知项时仍标为下界；未知数值使用空的斜线条，并列出未测量或费用未知的
对象。当前费率为估算、非账单。可通过键盘打开有价格的运行中
实例详情；起始时间未知时不追加运行详情。停用的连接不参与统计。当前数据不受时间范围影响。

「所选时间范围」将 `24h`、`7d`、`30d` 保存在 URL 中；旧链接 `24` 对应 24h，
`72`、`3d`、`168` 对应 7d，始终选中一个范围按钮。原始历史保留
30 天；服务端直接积分原始采样，不使用趋势图抽稀后的数据。每个采样保持到下一次采样，
所有范围的上限均为 30 分钟，采用趋势图规则在原始分辨率下的下限，不使用抽稀后的
范围缩放。因此同一小时在各范围的 GPU 小时、费用与覆盖率保持一致，且不超过响应时间。
每日柱形图使用查看者的本地日期，边界小时按比例分摊，兼顾时区与夏令时边界。
被时间范围截断的日期会标明实际覆盖的本地起止时间。

部分采集的日期显示观测覆盖率；缺失价格或用量显示下界或未知。升级前及未采集的日期
显示「未记录」，不会填零。GPU 小时行的覆盖率只计入该组用量或下界已知的时长；
已采集但用量完全未知的组显示「未测量」。没有启用来源的组不写入新采样，即使保留了云实例，
暂停期间也保持缺失。手动添加的平台分组仍会记录。
费用覆盖率仍只表示采集时长，不保证所有价格均已知。
≥ 后的数值按显示精度向下取整。已移除的历史分组标注「已移除」。
今日与最近七天的估算固定使用最近七天的数据，不随范围切换改变，因此位于页面最前；
范围切换位于「历史用量」标题处，趋势图、每日表格和按登录身份的条形图都随它变化。
这些数值仅来自采集期间观察到
的小时价格，并非账单，不补算采集间断、存储费或采集前价格，与实例本次运行估算分开。

「各登录身份的 GPU 小时」回答所选范围内“谁用了多少”：每个登录身份一条，按用量排序，积分方式、
30 分钟保持上限、下界与未知的含义都与上方表格相同。一个登录身份就是一个启用的来源：调度器
登录（只含它自己的运行作业）、云平台账号（其持有的实例）或 SSH 机器（与「使用中的 GPU」
一样，包含该机器上所有用户的 GPU）。同一集群、同一用户名的两个调度器登录看到相同的作业，
只计一次。手动添加的机器没有登录身份，按所属平台显示，因此各条之和等于集群和平台各列。
只有观察到价格时才在条形下方显示该登录身份的估算费用；不显示并不表示没有费用。显示前八项，
其余归入「其他」。已移除的登录身份以来源 ID 保留已记录的用量，并标注「已移除」。

调度器报告账户时，可切换为「各账户的 GPU 小时」，按集群和账户（Slurm account、PBS
`Account_Name`、LSF project、Kubernetes 命名空间）各一条，选择保存在链接中（`by=account`）。
它统计已配置登录的运行作业在各账户下占用的 GPU，不是该账户下其他人的用量。集群已采集
但没有某账户的作业时，该账户为已知的零；账户不会比所在集群更确定：只要该集群有登录不是
当前数据，或有运行作业缺少 GPU 数量，该集群的所有账户都只是下界。没有账户的作业、云实例和
机器不在此视图中，因此合计可能小于集群各列。价格属于实例而非作业，账户不显示费用。

两种拆分都从升级后记录的第一个采样开始：此前的历史点只有集群和平台的数值，无法得知哪个
登录身份或账户占用了 GPU。在整个范围都按此方式记录之前，条形显示为下界（“≥ n”），完全
没有记录时显示「未记录」；更早的用量不会被重建，也不会按比例拆分。
示例包含两种币种、采集中断及升级前历史，同一集群上有三个用户名，另有三个调度器账户。每个点的分组 GPU 数量之和与曲线的已知用量一致，各组的登录身份与账户之和等于该组，分组在采集失败时才变为未知，登录身份则从其最后一次成功采集起变为未知。来源空档从最后一次成功采集开始；未探测机器仅在添加后计入未知用量，未知 GPU 读数仅从其观测时间开始计入。仅包含尚未添加机器的组不会出现在更早的采样中。

## Sustained low GPU use

Low GPU use is an observation hint, not a claim that a machine is idle or safe to stop.
The default threshold is strictly below 10% over at least 60 minutes. At least three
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
its sampling window or how it combines GPUs. SSH sources have no listed price, so their
hints contain duration only. Hand-added machines with monitoring enabled are probed on
the existing schedule and can include a typed price. RunPod, Lambda, EC2 and GPUhub do
not provide utilization here; their on-demand checks contribute individual readings,
never an assumed continuous duration. No periodic provider SSH checks are added.

Cloud and machines shows low-use duration, filters low-use and insufficient-reading
rows through `?use=low|unknown`, and explains missing coverage in the drawer. Where to run
links to this list when a low-use instance has a positive known price. Needs attention
uses the same server result and supports acknowledgement and snoozing. More readings
in the same low-use period do not reopen an acknowledgement; a new period or changed
threshold/window does. When priced, the hint multiplies the covered span by the current
whole-instance hourly price and labels it an estimate, not a bill. It is not historical
billing and makes no claim about savings. Provider console links open the provider's
site; ComputeDeck never stops an instance.

## 持续低 GPU 利用率

低利用率是一项观测提示，不表示机器闲置或可以安全停止。默认要求至少 3 次实际读数覆盖
60 分钟，每次平均利用率及可读取的单卡最大利用率均严格低于 10%，相邻读数间隔不超过
采集周期的两倍。SSH 来源的实例始终使用该来源的采集周期，期间的硬件检查只会缩短读数间隔；
其他硬件检查使用现有的 10 分钟周期。持续时间截至最后一次读数，不延伸到未观测时段。
SSH 常规采集与硬件检查属于同一测量类别，交替进行不会中断窗口或清除确认状态。
供应商读数属于独立类别：对 Vast.ai 实例进行硬件检查，或随后恢复供应商读数，都会重启窗口。
检查失败不记录读数，也不删除已有样本；测量停止后，由间隔和过期规则结束覆盖。
读数升高会清除提示，读数过旧或不足则为未知。
生命周期变化、已知的供应商重启、端点变化及不完整检查会中断窗口。SSH 读数必须覆盖全部
已知 GPU，不能用平均值掩盖某张繁忙 GPU。纯 CPU 机器不会产生提示。

覆盖范围包括 Vast.ai 的供应商读数、SSH 来源的常规采集和硬件检查。Vast.ai 未说明采样窗口
或多卡聚合方式，因此明确标为“供应商读数”。SSH 来源没有标价，只显示持续时间。手动添加且
启用监控的机器沿用现有检查周期，填写价格后也可显示估算费用。RunPod、Lambda、EC2 和
GPUhub 在此不提供利用率，只能通过按需硬件检查获取单次读数；不会新增供应商实例的自动 SSH 检查。

“云与机器”通过 `?use=low|unknown` 筛选低利用率或读数不足的实例，抽屉说明覆盖不足的原因。
“在哪里运行”在存在标价大于零的低利用率实例时提供列表链接。“待处理”使用同一个服务端结果，
支持确认和暂缓。同一低利用率时段积累更多读数不会重新提醒；新的时段或阈值、窗口变化会重新提醒。
费用按观测覆盖时长乘以当前整实例每小时标价，明确标为估算值，非账单，也不声称是历史计费或可节省费用。
供应商控制台链接仅打开供应商网站，ComputeDeck 不会停止实例。

## Slurm queue estimates

For your PENDING jobs waiting on Priority or Resources, the job drawer uses the
partition queue from normal collection. “About N jobs ahead” estimates queue position.
Reservations, preemption and backfill can change the order.
Only earlier Priority/Resources rows count; held, dependency and limit waits do not.
Earlier equal-priority rows form an uncertainty range, shown as N to N+T, and each
partition is shown separately. Resources waits say they are next in line, waiting
for nodes to free up, only when that partition has zero jobs ahead and zero ties.
Otherwise they show the same count or range as Priority waits. These facts do not
affect resource ranking.

The fair-share line is your account's factor from 0 to 1; recent use lowers it. It is
shown only when Slurm reports a factor and uses multifactor priority with a positive
`PriorityWeightFairShare`. An absent weight leaves fair-share unknown but does not
prevent queue estimates. Both values refer to the drawer's displayed sample time, including
retained older observations. Hidden queues, unreadable output and jobs missing from
the listing show “—” with a reason, never an invented zero. Older snapshots without
queue fields say “Not collected yet”. Fair-share that is missing
or not used by the policy also shows “—”. Only aggregate queue counts are retained;
other users' job ids are never stored or logged.

The drawer shows Slurm's estimated start in your timezone, with a relative time
such as “in ~3 h”. This comes from your own job's `StartTime`, so it can appear
even when the cluster hides other users' jobs. It leads as **Expected start** while the
time is ahead, for every wait that the job did not ask for itself. The estimate can change. Missing
or unreadable estimates show as unavailable. Older snapshots without
`expected_start_at` say the estimate has yet to be collected. See the
[Slurm driver](drivers/slurm.md#job-requests-and-times) for timezone handling.

## Slurm 队列估计

对于因 Priority 或 Resources 等待的 PENDING 作业，作业详情展示正常采集所得的分区队列。
“前方约有 N 个作业”表示估算的队列位置。资源预留、抢占和回填调度都可能改变顺序。
只计算前方因 Priority 或 Resources 等待的作业，不计挂起、依赖或配额限制中的作业。
前方优先级相同的作业单独形成 N 至 N+T 的范围，多分区分别展示。
Resources 作业仅在该分区的前方作业数和同优先级作业数均为零时，说明已排在队首、等待节点释放资源；
否则和 Priority 作业一样显示数量或范围。这些信息不改变资源推荐排名。

公平共享因子属于你的账户，范围 0 至 1，近期使用量越多则越低。仅当 Slurm 报告该因子、
使用 multifactor 优先级且 `PriorityWeightFairShare` 大于零时展示。权重缺失时因子保持未知，
但仍可计算队列估计。队列和因子都对应详情中显示的采样时间，
保留的旧观测也不会被当作新数据。集群隐藏队列、读取失败或列表中找不到作业时，展示“—”并解释原因，
不会填成零。没有队列字段的旧快照显示“尚未采集”。因子缺失或调度策略未使用它时也展示“—”。
只保留队列汇总数量，不保存或记录其他用户的作业 ID。

详情面板按你的时区显示 Slurm 预计开始时间，并附上“约 3 小时后”这样的相对时间。
预计时间取自你自己作业的 `StartTime`，即使集群隐藏其他用户的作业，也可以显示。
只要时间未过，且不是作业自身要求的等待，就以“预计开始”列在前面。
预计时间可能变化。Slurm 未提供时间或时间无法解析时，面板会提示暂时无法获取。
没有 `expected_start_at` 字段的旧快照会提示尚未采集。时区处理详见
[Slurm 驱动说明](drivers/slurm.md#job-requests-and-times)。

## Typical wait from your job history

Where to run (in each estimate's details) and a waiting job's drawer show “Typical wait
for your jobs”. The drawer says how many past jobs the range comes from and marks a job
that has already waited past its upper end “Longer than usual”; “How this is estimated”
states that it is not a prediction. The range is the 25th–75th percentile of submit-to-start
seconds from this login's own finished accounting records ending in the last 30 days
(a rolling 30 × 24 hours, selected by job end time).
This includes time held for dependencies, scheduled begin times, user holds or array
throttling; PBS uses queue-entry time (`qtime`) rather than creation time (`ctime`).
At least eight samples are required in the matching group. With fewer, the value is
“— · Not enough history (n jobs)”. Missing accounting and history not yet collected
have their own explanations, as does a driver that cannot supply usable accounting times.
The drawer shows the accounting collection time in local time;
stale history does not advance to the present or change planner verdicts or ranking.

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
for the selected QoS and count bucket, with partition labels only when several rows
need distinguishing. Each option uses one compact wait line. The non-prediction note
and oldest relevant accounting age appear once per panel, with the absolute time on
hover. The best card puts waits after the ranking comparison; the drawer puts them
after the scheduler reason and queue position. Durations use whole hours/minutes,
rounded to the nearest minute, or seconds for sub-minute waits. The drawer matches
the job's partition(s), showing insufficient history for any without samples. It never
borrows another login's, QoS's, partition's or GPU-count bucket's range.
An unknown queue/QoS gets its own explanation instead of a zero-sample count.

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

## 根据你的作业历史展示通常等待时间

“在哪里运行”和等待中的作业详情展示“你的作业通常等待多久”，并明确标注“不是预测”。
范围取自此登录自己的已结束作业记账记录，计算提交至实际开始的时长，按作业结束时间筛选
最近滚动的 30 × 24 小时。此时长包含依赖、预定开始时间、用户挂起或数组并发限制带来的
等待；PBS 使用进入队列的时间（`qtime`），而不是创建时间（`ctime`）。
匹配分组至少有 8 个样本才显示第 25–75 百分位及作业数；
不足时显示“— · 历史不足（n 个作业）”。驱动不支持等待历史、记账不可用和尚未采集分别说明。最近一次记账
采集时间以本地时间展示；旧历史不会随当前时间延长，也不影响规划结论或排序。

按集群、用户名、队列/QoS、分区及 GPU 数量分组：0、1、2、3–4、5–8、9–16，
之后上界依次翻倍。分组包含所有 GPU 型号，界面明确说明。同集群同用户名的重复登录共享
样本，以作业 ID 和实际开始时间去重；重复采集不增加数量，重新运行且开始时间不同的尝试
可以另计。百分位在排序后的 `(n - 1) × 0.25` 和 `(n - 1) × 0.75` 处线性插值。
零等待有效。未开始就取消、时间缺失或没有时区、时间顺序错误的作业不计入；
实际开始后失败的作业可以计入。时间有效但 GPU 数量未知的作业单独保留，按登录计数，
不进入 GPU 分组。匹配分组不足 8 个样本且存在此类作业时，界面说明此登录的记账记录缺少
GPU 数量，不再声称样本为零或完整。区间仍要求至少 8 个 GPU 数量已知的作业。
Slurm 仅在采集到的节点确认追踪 GPU TRES 时，将非空且只含 CPU 等资源的 AllocTRES
解释为零 GPU，否则保持未知。空 AllocTRES 仍为未知；未分配资源且 Start 等于 End 的
取消记录仍排除。

“在哪里运行”没有分区选择器，因此按分区分别展示当前 QoS 和 GPU 数量分组的历史，
仅在有多个分区需要区分时显示分区名。每个选项使用紧凑的一行；“不是预测”及最早的相关
记账采集时间每个面板只显示一次，悬停可查看绝对时间。最佳估计卡片先展示排序比较，
再展示等待历史；作业详情先展示调度器原因和队列位置，再展示历史。时长四舍五入到整分钟，
以小时和分钟表示；不足一分钟时显示秒。
作业详情匹配该作业的各个分区，没有样本的分区单独说明历史不足。不会借用其他登录、QoS、
分区或 GPU 数量分组的数据。
队列/QoS 未知时给出专门说明，不显示零样本。

升级后利用原有的正常终态历史采集逐步积累，不新增记账查询，也不回查完整 30 天。
采集中断和调度器自身的保留期可能造成缺失。Slurm 已提供带时区的提交、开始、结束时间；
PBS 的终态记录也为三个时间应用远程时钟偏移，因此支持此估计。LSF 和 Kubernetes
暂不支持：LSF 的提交/开始时间没有时区，Kubernetes 缺少完整的终态时间及可靠的登录归属。
插件驱动须显式选择支持。不支持的驱动会给出专门说明，不再永久显示零样本。支持此功能但
当前记账不可读的来源则说明不可用。本地只保留自己的作业标识、分组字段和时间戳 30 天，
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

A unique match within the same collection-node context is labelled on the machine
row and drawer. Its measurements stay available and hardware checks still work,
but its GPUs and utilization are excluded from fleet, group and login aggregates
and newly recorded history. The cluster remains authoritative: “My GPUs in use”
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
readings still count separately. To avoid counting twice, turn off monitoring for
a hand-added machine (on-demand hardware checks remain available); an SSH source
has no separate monitoring toggle, so pause the source, which also stops its
scheduled readings.

## 同时属于集群节点的机器

手动添加的机器或 SSH 数据源可能是已采集集群节点的另一种视图。现有硬件检查会从
`SSH_CONNECTION` 读取服务端 IP 和端口，与 Slurm 的 `NodeAddr`、PBS 的 `Mom` 或
Kubernetes 的 InternalIP / ExternalIP 匹配，不增加连接或 DNS 请求。显示名称、SSH
别名、GPU 型号及手动填写的连接地址本身都不能证明主机相同。

IP 相同还必须由同次探测中 `os.uname().nodename` 读取的主机名佐证，匹配节点名称、
Slurm 的 `NodeHostName` 或 Kubernetes 的 Hostname 地址。比较时取第一个点之前的
短主机名并忽略大小写；把 IP 写成主机名不算第二项证据。此要求适用于所有地址，包括
私有 IPv4、IPv6 ULA 和共享 CGNAT 地址，因为同一电脑访问的不同网络可能重复使用地址。
主机名缺失或不一致时，机器保持独立计数。

同一采集节点范围内的唯一匹配会显示在机器行和详情中。硬件读数和检查功能仍然保留，
但不会重复计入总览、分组、登录级别的 GPU 与利用率统计，也不会重复计入新记录的历史。
“我的 GPU 使用量”仍采用自己的调度任务分配量，节点容量和分配量则涵盖所有用户。
匹配的机器不会作为无调度器的空闲机器或付费低使用率建议出现在“在哪里运行”中。
手动填写的小时价格仍作为独立费用计算。

集群采集中断时，保留的节点身份仍有效，调度分配量保持未知，不会改用主机进程数。
SSH 数据源只有保留成功采集记录时才能匹配。修改连接会清除该成功记录并解除旧行的匹配，
直到新连接成功采集；采集失败时总量保持不完整。连接未改变时，后续失败仍保留原身份。
暂停或删除集群、删除节点或更改节点地址后，匹配会消失。地址有歧义、旧快照缺少身份、
节点仅提供 DNS 名称、非标准 SSH 端口、回环或链路本地地址均不匹配。LSF 目前没有
提供明确地址。仅匹配端口 22，其他端口可能指向转发服务或容器。升级后刷新机器与集群
即可采集身份信息；不会改写已有历史。

Slurm 的 `NodeAddr` 通常默认为主机名，PBS 的 `Mom` 也通常是主机名；如果调度器只提供
名称，就不会匹配，机器的 GPU 读数仍会单独计入。为避免重复计数，手动添加的机器可以
关闭监控（仍可按需检查硬件）；SSH 数据源没有独立的监控开关，需要暂停数据源，这也会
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
Allocation coverage still includes all enabled sources and monitored manual machines.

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
全部源最大值。利用率覆盖统计有运行中 GPU 作业或实例（`gpu_count > 0`）的来源，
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
是完整数据；采集时间漂移不等于缺失数据源。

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
