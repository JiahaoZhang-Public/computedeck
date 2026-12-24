# Configuration file

Everything you set in the app can also be written as TOML and imported:

```sh
computedeck import config.toml     # create or update; nothing is deleted
computedeck export > config.toml   # current sources, instances and settings
```

Import keeps the collected data and state of sources that already exist. Run it while the service is stopped, or refresh in the app afterwards. A complete example is in [examples/config.toml](../examples/config.toml).

### Find my clusters

**Find my clusters**, on the setup page and under **Connections → Add connection**, lists the hosts of
`~/.ssh/config`. Nothing connects until you choose which to look at. Each chosen host then
answers one read-only command that shows whether it has Slurm, PBS, LSF, Kubernetes or GPUs.
Name what was found, choose what to keep, and add it all together. Git servers are listed last
and are never chosen for you. A host that fails says why, such as a refused login or an
unverified host key. Cloud accounts whose usual environment variable is set are offered by the
variable's name; its value is never shown.

For a host that is not listed, open **Not in the list?** and paste the command you log in with,
such as `ssh -p 2222 alice@login.example.org` (a port from 1 to 65535). ComputeDeck writes out
the lines that give it a name. A command that cannot be read is refused at the field.

In a terminal, `computedeck setup` does the same. Name hosts to skip the question, add `--yes`
to add without asking, or `--json` to only print what was found:

```sh
computedeck setup
computedeck setup cluster-a cluster-b --yes
```

中文：“查找我的集群”会列出 `~/.ssh/config` 中的主机。选择之前不会连接任何主机；选中的每台主机只会
运行一条只读命令，以判断是否有调度器或 GPU。确认名称后可一次添加全部。列表里没有的主机，在“列表里没有？”
下填写平时登录用的命令（端口为 1–65535），按提示给它起名；看不懂的命令会在输入框处指出。在终端中，
`computedeck setup` 有同样的作用。

### Moving from another server

When ComputeDeck used to run on another machine (say an always-on desktop with the network
access and keys) and should now run on this computer, import that server's sources over SSH:

```sh
computedeck import --from old-server                 # collected there, as a reading machine
computedeck import --from old-server --route jump    # collected here, through it as a jump host
computedeck import --from old-server --route direct  # collected here, directly
```

This runs `computedeck export` on `old-server` (a Host alias of this computer, connected to
non-interactively with strict host-key checking; use `--command` for another path or data
directory there, e.g. `--command "~/.local/bin/computedeck --data-dir /srv/computedeck"`).
With `collect`, a reading machine for the alias is created or updated and every imported
source uses it, so nothing changes about where they are collected. With `jump`, a jump host
is created and only sources that connect over SSH use it; with `jump` and `direct`, those
sources' SSH aliases must exist in this computer's `~/.ssh/config`. Settings, hand-added
machines and the other server's own `[[node]]` tables stay there; a source that server
collects through its own node is refused, since routes do not chain. Stop the other
server's service once this computer has taken over, so the sources are not collected twice.

## Terms / 术语

The interface uses the [English glossary](../README.md#terms) and
[中文术语表](../README.zh-CN.md#术语). Configuration keys keep their existing names:

| UI term / 界面术语 | Configuration meaning / 配置含义 |
|---|---|
| Connection / 连接 | A source: one login (`[[cluster.identity]]` or `[[cluster]]` with inline `username` / `ssh_alias`), or one `[[cloud]]` API account or SSH host / 一个来源（source）：一个账号（`[[cluster.identity]]` 或直接填写 `username` / `ssh_alias` 的 `[[cluster]]`），或一个 `[[cloud]]` 云 API 账号或 SSH 主机。 |
| Cluster or platform / 集群或平台 | A resource group: a `[[cluster]]` or a cloud platform name / 资源分组，由 `[[cluster]]` 或云平台名称表示。 |
| Instance / machine / 实例 / 机器 | A collected machine or hand-added `[[instance]]` / 采集到的机器或手动添加的机器。 |
| Reading machine / 远程采集机 | `[[node]]`, selected by a source's `node` field / 通过来源的 `node` 字段选择的远程采集机。 |
| Jump host / 跳板机 | `[[node]]` with `mode = "jump"`: SSH passes through it, nothing runs there / `mode = "jump"` 的 `[[node]]`：SSH 经由它连接，不在其上运行任何程序。 |
| Node / 节点 | A scheduler's compute node, not `[[node]]` / 调度器的计算节点，不是配置中的远程采集机。 |
| Needs you / 需要你处理 | Derived faults and warnings, not a configuration table / 根据当前状态生成的故障和警告列表，不是配置表。 |

## Top level

| Key | Meaning |
|---|---|
| `language` | UI language of this server: `"en"` or `"zh-CN"`. Not set, each viewer sees the language of their browser. Viewers can still choose their own in Settings. |
| `server_name` | Name shown in remote mode. Defaults to the host name. |

The browser starts with the device's language choice, otherwise the last server language
remembered for this origin, otherwise its own language when that is Chinese, otherwise
English. The remembered server language is only a
startup hint: `/settings` still supplies the current default and never creates a device
choice. A first visit to a Chinese-default server, a changed default, or unavailable
browser storage can therefore load both dictionaries. Later visits with a matching hint
load only that dictionary.

When you switch languages in Settings, the select shows the requested language and is
marked busy until loading finishes. The current page text stays visible until loading
succeeds; a failed switch restores the select, keeps the device preference unchanged,
and shows an error so you can select again to retry. A device selection takes precedence
over a late server-language response.

中文：浏览器优先使用设备上的语言选择，其次使用为当前来源记住的服务器语言，再次在
浏览器语言为中文时使用中文，否则使用英语。记住的服务器语言只是启动提示；`/settings` 仍提供当前默认值，且不会因此
保存设备选择。首次访问默认中文的服务器、默认语言发生变化或浏览器存储不可用时，
可能加载两份字典；之后若记住的语言与服务器一致，则只加载该语言字典。

在设置中切换语言时，下拉框立即显示所选语言并标记为忙碌，页面文字在加载成功前保持
不变。失败时下拉框恢复原值、设备偏好保持不变，并显示错误，可重新选择以重试。
设备上的选择优先于延迟返回的服务器默认语言。

## `[[cluster]]`

One table per cluster. `driver` defaults to `"slurm"`.

| Key | Meaning |
|---|---|
| `id` | Stable identifier used in job ids (`<id>:<JobID>`). Defaults to a slug of `label`. |
| `label` | Display name. |
| `driver` | Collection method. Built in: `slurm`, `kubernetes`, `pbs`, `lsf`. |

Each `[[cluster.identity]]` is one login:

| Key | Meaning |
|---|---|
| `username` | Login name on the cluster. Only this user's jobs are collected. |
| `ssh_alias` | A `Host` from `~/.ssh/config` on the machine that collects. ProxyJump, ProxyCommand and keys come from there; through a jump host, the jump host replaces the alias's own ProxyJump or ProxyCommand. |
| `options` | Driver-specific settings as an inline table, e.g. `options = { context = "lab" }` for Kubernetes. See [drivers](drivers/). |
| `node` | The `id` of a `[[node]]` this source is reached through: a reading machine collects it there; a jump host carries this machine's SSH connections to it. Empty (default) means the machine running the service connects directly. |
| `enabled` | `false` keeps the identity without collecting it. Default `true`. |
| `interval_minutes` | 5–1440. Default 10. |

A cluster without identity tables can put `username` and `ssh_alias` directly in the `[[cluster]]` table.

## `[[cloud]]`

One table per API account or machine. `driver` defaults to `"runpod"`; built in are also `vastai`, `lambda`, `aws-ec2`, `gpuhub` (beta) and `ssh` (one GPU machine collected over SSH).

| Key | Meaning |
|---|---|
| `id`, `label`, `driver` | As for clusters. |
| `credential` | Where the API key is read: `env:NAME`, `keychain:service/account` or `file:path`. |
| `ssh_alias` | For `ssh`: the alias or address that reaches the machine. |
| `username` | For `ssh`, optional: who logs in, where your SSH configuration does not say it. |
| `options`, `node`, `enabled`, `interval_minutes` | As for clusters. `aws-ec2` needs `options = { region = "us-east-1" }`, and may add your own USD prices per hour, as in `prices = "g5.xlarge=1.50"`. |

## `[[node]]`

A machine, reached over SSH, that sources go through when the machine running the service
cannot reach them directly. There are two kinds:

- **Reading machine** (`mode = "collect"`, the default): another computer that collects
  the sources naming it with its own drivers, SSH configuration, credentials and network. It
  needs ComputeDeck installed; no service has to run there.
- **Jump host** (`mode = "jump"`): a plain SSH server with nothing installed, such as a
  bastion. The machine running the service collects the sources naming it with its own
  drivers, SSH configuration and credentials, and every SSH connection of those sources goes
  through the jump host, as with `ssh -J`. Only sources that connect over SSH can use one:
  Slurm, PBS, LSF, an SSH machine, or Kubernetes with an `ssh_alias`. Cloud API sources and
  Kubernetes without an `ssh_alias` are refused.

| Key | Meaning |
|---|---|
| `id` | Identifier used by `node` in sources: lowercase letters, digits and dashes, up to 40. Defaults to a slug of `name`. |
| `name` | Display name. |
| `ssh_alias` | The alias, on the machine running the service, that reaches it. |
| `mode` | `"collect"` (default) or `"jump"`. `export` writes it only for jump hosts. |
| `command` | Reading machines only: how to run ComputeDeck there, a path and plain arguments, not empty. Default `computedeck`; SSH commands do not load your login `PATH`, so a full path such as `~/.local/bin/computedeck` is often needed. |

Through a jump host, both hops are non-interactive and strict (`BatchMode=yes`,
`StrictHostKeyChecking=yes`, a 10-second connect timeout), so log in once with
`ssh -J <jump-alias> <alias>` to accept both host keys. The jump host's own alias keeps its
settings from `~/.ssh/config` (user, port, keys). The source's alias loses any ProxyJump or
ProxyCommand of its own: the jump host is the only route, never chained after another one.
Its HostName is resolved by the jump host, so it may be a private name or address there.

When a routed connection fails, the jump host is reached once on its own to tell the hops
apart: `route_unreachable` names a jump host this machine cannot reach; a failure beyond it
keeps its usual code (such as `ssh_failed`) and names the jump host it went through. Each
collection also updates the jump host's status in the app.

The mode of a node that sources use cannot change, in the app or on import; move the sources
to another node first. Import refuses a jump host for a source that makes no SSH connection.

中文：`[[node]]` 是来源经由的机器，有两种。远程采集机（`mode = "collect"`，默认）需要安装
ComputeDeck，用它自己的驱动、配置和凭据采集。跳板机（`mode = "jump"`）上不安装任何东西：
由运行服务的这台电脑用自己的驱动、SSH 配置和凭据采集，来源的每个 SSH 连接都经由跳板机，
相当于 `ssh -J`。只有通过 SSH 连接的来源可以使用跳板机；云 API 来源和未填写 `ssh_alias`
的 Kubernetes 来源会被拒绝。两段连接都是非交互且严格校验主机密钥的，请先用
`ssh -J <跳板别名> <别名>` 登录一次以确认两个主机密钥。来源别名自身的 ProxyJump 或
ProxyCommand 会被跳板机取代。连接失败时会单独连一次跳板机来判断是哪一段出错：
`route_unreachable` 表示本机连不上跳板机；跳板机之后的失败保留原来的错误代码，并注明经由的跳板机。

## `[[instance]]`

A machine you reach over SSH and add by hand.

| Key | Meaning |
|---|---|
| `platform` | Free text, used to group instances (e.g. `"Lab workstation"`). |
| `id` | Your identifier for the machine; part of the generated alias `cd-<platform>-<id>`. |
| `name` | Display name. |
| `host`, `port`, `username`, `identity_file` | SSH endpoint. Without `username`, your SSH configuration decides it. `identity_file` must be absolute or start with `~/`. |
| `existing_alias` | `true` when `host` is an alias already in your SSH configuration; no Host block is generated. |
| `gpu_count`, `gpu_type` | Shown until a hardware snapshot reports the real values. |
| `hourly_cost`, `currency` | Whole-machine price per hour for cost estimates, not per GPU; `currency` is an ISO code such as `USD`. An omitted price stays unknown; `0` is a machine that costs you nothing. |
| `monitoring` | Automatic reading: read GPUs, their processes, CPU and memory over SSH every 10 minutes. The machine counts in GPUs in use while its last check is under 20 minutes old. Adding a machine in the app switches it on; a file or an API request without the key leaves it off. |

An edit or import keeps the last SSH check and measurements when `host`, `port`,
`username`, `identity_file` and `existing_alias` are unchanged. Renaming a machine,
changing its price or switching automatic reading preserves the check's original age; changing
its connection clears the check until it is run again.

中文：编辑或导入时，如果主机、端口、用户名、密钥文件和 `existing_alias` 均未改变，
会保留上次 SSH 检查结果和测量数据。重命名、修改价格或打开、关闭自动读取不会重置检查时间；
连接改变后会清除检查，需要重新检查。`monitoring` 即“自动读取”：在应用里添加机器时默认打开，
配置文件或 API 请求里不写则为关闭。`username` 可以不写，按你的 SSH 配置。

## Credentials

Paste an API key or a webhook address into its form and ComputeDeck puts it in the system
keychain, as a new entry of the service `computedeck`. It never shows the secret again:
**Replace** takes a new one and leaves the old entry in the keychain. When you remove a
connection, tick **Also delete its key from the system keychain** to delete its entry too;
this is offered only for a key that ComputeDeck stored and nothing else uses. Removing a
channel leaves its entry; delete it in the keychain when you no longer need it.

Spaces and line breaks around a pasted secret are cut off. An API key or a web address with a
space, a line break or a control character inside is refused at its field; a mail password may
hold spaces. For a stored key that has them, press **Replace** and paste it again.

中文：粘贴内容首尾的空格和换行会被去掉；API 密钥或网址中间有空格、换行或控制字符时，会在输入框处指出
（邮箱密码可以有空格）。已经存下的密钥有这个问题时，点“更换”重新粘贴。

Where there is no keychain, or the secret already has a place, choose **Use one stored
elsewhere** under the field. Sources and channels hold references, never secrets:

- `env:RUNPOD_API_KEY` — an environment variable of the service process. When the service runs as a login service, put the variable in its environment (launchd plist or systemd unit).
- `keychain:computedeck/runpod` — the system keychain through the `keyring` package (macOS Keychain, or Secret Service on Linux desktops). Store it with `keyring set computedeck runpod`.
- `file:~/.config/computedeck/runpod` — a file that only its owner can read (`chmod 600`); refused otherwise. Useful on servers and reading machines without a keychain.

A source collected on a reading machine resolves its reference there.

Plugins can add further schemes.

## Links and view state

The URL preserves view choices without storing credentials:

- Jobs: `#/jobs?state=pending&q=train`; add `group=<cluster-id>` to filter a cluster.
- History: `#/activity?type=failed&range=7d&q=train`; without `type` it lists jobs, with
  `type=all` everything. `group` scopes a cluster or platform,
  and `job_filter` selects one job's history. `#/activity?from=<ISO>&to=<ISO>` selects
  an exact interval (start inclusive, end exclusive; both timestamps include a timezone).
- Where to run: `#/plan?gpus=4&model=A100&hours=12`; `from=<job-id>` compares the places for a queued or failed job.
- Cloud and machines: `#/cloud?use=low` for sustained low use, or `use=unknown` for insufficient readings.
- Cluster nodes: `#/resources?nodes=abnormal`.
- Cost: `#/usage?range=24h`, `7d` (the default), `lastweek`, `month` or `lastmonth`; older numeric ranges
  (`24` → `24h`; `72`, `3d`, `168` → `7d`) still work. The range sets the period of the
  whole page. `end=<ISO with timezone>` shows the GPU use line up to that time.
  `by=account` shows GPU-hours by scheduler account instead of by login, when there are any.
- Add-ons: `#/toolbox?tab=market`; searches use `q` or `market-q`.

The route IDs and parameter values from 0.7 remain valid, including `state=pending`
and `tab=market`. `provider` remains a legacy alias for `group`; an explicit `group`
takes precedence. These additional route names resolve to the existing pages:

| Link | Canonical URL |
| --- | --- |
| `#/clusters` | `#/resources` |
| `#/nodes` | `#/resources?tab=nodes` |
| `#/marketplace` | `#/toolbox?tab=market` |
| `#/resources?nodes=abnormal&group=cluster-a` | `#/resources?nodes=abnormal&group=cluster-a&tab=nodes` |

Aliases replace the current history entry, so Back does not stop on a redirect.
Other filters, encoded IDs, and the connection/example-mode query before `#` are
preserved. The Nodes and Marketplace aliases set `tab=nodes` and `tab=market` even
if the alias URL names another tab. A legacy `resources?nodes=…` link gains
`tab=nodes` only when it has no explicit tab. `tab=nodes` opens every cluster's node
list and `tab=accounts` its logins.

Filter changes and reloads keep the other parameters in the address. `add=` and `edit=`
open the forms for a connection or a machine, `repair=` a connection's repair view, and
`step=` the step of a form. The panel addresses are listed under “Panels, forms and
notifications” below.

中文：`#/usage?end=<含时区的 ISO 时间>` 显示到该时间为止的 GPU 使用情况；
`#/activity?from=<ISO>&to=<ISO>` 选择精确时段（起点含、终点不含，均须带时区）。
0.7 的路由、参数及参数值保持有效（包括 `state=pending`、`tab=market`）。
`provider` 仍可代替 `group`，同时提供时以 `group` 为准。上表中的别名替换当前历史记录，
不会增加浏览器返回步骤；其他筛选、编码后的 ID 和 `#` 前的连接及示例模式参数均保留。
Nodes 和 Marketplace 别名分别固定选择 `tab=nodes`、`tab=market`；旧节点筛选链接仅在
未指定 `tab` 时补上 `tab=nodes`。`tab=nodes` 展开每个集群的节点列表，`tab=accounts` 展开账号。
筛选和刷新时，地址里的其他参数会保留。`add`、`edit` 打开连接或机器的表单，`repair` 打开连接的
修复视图，`step` 是表单的步骤。浮层地址见下文。

Opening a job, failed attempt or machine adds its ID to the current view URL. Browser Back
closes the detail while keeping the prior filters. Reloading a link restores the view, and
live details follow newly collected data. Arrays use `array=<cluster>:<array_id>`;
recorded jobs use `event=<id>` and keep the immutable facts saved with that event.
A link to an item no longer present, or to an expired event, says so.
The submit-copy format (flags or script headers) is a per-browser preference, not a
server setting or exported configuration. Copying does not submit anything.
These are links within your own dashboard; they do not grant access to its service.

中文：筛选、搜索、“找空卡”输入和详情保存在地址栏中，刷新和浏览器返回会恢复对应状态。
链接不会包含凭据，也不会授予他人访问服务的权限。调度器未提供时区的任务时间会明确标注；
无法可靠计算的等待时长保持未知。历史页保存类型、时间范围及搜索条件，`job_filter` 用于
单个任务的历史；`array` 打开当前数组，`event` 打开事件记录时的任务快照，后者不随采集变化。
“找空卡”的 `from` 参照一个排队中或失败的任务。“云和机器”的 `use=low` / `unknown` 分别筛选
持续低利用率与读数不足。提交参数的复制格式仅保存在当前浏览器，不随配置导出；复制不会提交任务。

## Notify job outcomes

Notification rules can select **Job finished** and any combination of outcomes. No selected
outcomes means all outcomes; this filter applies only to job endings. A new rule starts
with no outcome ticked; the **A job fails** switch is the one for failures only. Templates
support `{outcome}` in English and Chinese.

Existing saved `job.failed` rules migrate to `job.finished` with the failure outcomes;
`job.ended` rules, including rules containing both old types, migrate to all outcomes.
Channels, custom templates and other filters are preserved. Pending legacy events and
queued deliveries continue to work after upgrading. New-source and first-upgrade
terminal history is silent; endings found after a gap are sent, grouped.

中文：通知规则可选择“任务结束”及具体结果，未选择结果表示全部结果。新规则默认不勾选任何结果；只想在失败时
收到提醒，用“任务失败”开关。原失败规则迁移为
失败结果筛选，原离开队列规则迁移为全部结果；渠道、自定义模板和其他筛选条件保持不变。
`{outcome}` 会按界面语言显示结果。首次采集及升级后的首次历史记录不会发送通知。

## Follow one job

**Tell me when it ends** in a job's details sends one message when that job ends; for an array,
when its last element has ended, with a count by outcome. The job then leaves the list under
**Notifications**. While a single job still waits, the button is **Tell me when it starts and
ends** and sends one message for each. Nothing has to be set up first: the message goes to
**This computer**, a desktop notification on the machine that runs ComputeDeck. If Notifications
is off, the button asks once to turn it on. The system can hide notifications without telling
ComputeDeck, so use **Send test** once under **Notifications**. On a Mac they belong to **Script Editor** in the notification settings; on
Linux they need `notify-send` and a desktop session.

With an email or webhook channel, the button asks where to send the message. Opened through
`computedeck connect`, it offers only those channels, because a notification would appear on
the server.

A job that ends while ComputeDeck is stopped is reported after the next start. An outcome the
scheduler does not report is called unknown.

To add a link to each message, open **Settings → Add-ons**, choose **Settings** for
Notifications and set **Address of this page** to the address that works where you read them.

中文：在任务详情中选择“结束时提醒我”，任务结束时会发送一条消息；数组在最后一个任务结束后发送，
并按结果计数。之后该任务会从“提醒”的列表中移除。单个任务还在排队时，按钮是“开始和结束时提醒我”，
开始和结束各发一条。无需事先设置：消息默认发到“这台电脑”，即运行 ComputeDeck 的机器上的桌面通知。“提醒”没开启时，点按钮会先问一次要不要开启。
系统可能会隐藏通知而不告知 ComputeDeck，请在“提醒”中用“发送测试”试一次。在 Mac 上请在通知设置中允许“脚本编辑器”；在 Linux 上需要 `notify-send` 和桌面会话。
已有邮件或 Webhook 渠道时，按钮会询问发到哪里。通过 `computedeck connect` 打开时只提供这些渠道。
在“设置 → 扩展”里打开“提醒”的“设置”，填写“本页面的地址”，每条消息就会附上链接。

## Idle machines and clusters that are down

**A paid machine sits idle** sends a message when a machine with an hourly price has been idle, as
[low GPU use](#low-gpu-use-hints) measures it: under the same percentage and for the same time
as the Overview, both set under **Idle machines** in Settings. **A cluster goes down** sends one when none of a
cluster's GPU nodes can take work. Each is sent once, and again only after the machine was
used or stopped, or the cluster came back. Nothing is sent for what was already so when the
message was switched on, and a connection that does not answer is not a cluster that is down.
ComputeDeck looks once a minute, while it is running. Of a running paid machine whose GPU use
cannot be read, nobody can say that it sits idle: the same switch sends a message once it has run
for 24 hours. The page names these machines under **A paid machine sits idle**.

中文：“付费机器闲置”在有单价的机器闲置时发送消息，判断方式与总览相同，百分比和时长在设置的“闲置机器”里调整。
“集群停机”在集群的 GPU 节点全部无法运行任务时发送消息。每次只发一条；机器重新使用或停止、
集群恢复之后，再次发生才会再发。开启提醒时已经如此的情况不会发送；连接读取失败不算集群停机。
ComputeDeck 运行时每分钟检查一次。读不到 GPU 利用率的付费机器无法判断是否闲置，连续运行满 24 小时后
由同一个开关发一条消息；页面会在“付费机器闲置”下列出它们的名字。

## A day that costs more than your limit

**A day costs more than**, under **Tell me when** in Notifications, sends a message when the
day's spending passes an amount written beside it. Each currency your machines are priced in has an
amount of its own, written as a price is (`$50`, `50`, `3 元`); one left empty is not watched, and
currencies are never added together. The day is the calendar
day of the computer that runs ComputeDeck, and the spending is what [Cost](metrics.md#cost) shows
for **Today**: an estimate from recorded use and listed prices, not a bill.

For each limit one message is sent a day, and another that day only after the limit is raised and
passed again. A day already over when the message was switched on, or when the limit was first set,
is not news. Missing readings and unknown prices never cause a message; when some are missing, the
message says that the real amount may be higher. ComputeDeck looks once a minute, while it is
running.

The limits are the setting `cost_limits`. `PUT /api/settings` sets all of them, and `{}` removes
them. Configuration export holds them only while there are any, and such a file needs this version
or newer:

```toml
cost_limits = { USD = 50, EUR = 20 }
```

中文：在“提醒”的“何时提醒”里打开“一天花费超过”，当天花费超过旁边填写的金额时发一条消息。
机器用到的每种货币各填各的金额，写法和单价一样（`$50`、`50`、`3 元`）；留空的货币不提醒，不同货币从不相加。
“一天”按运行 ComputeDeck 的电脑的日历日计算，花费就是[费用](metrics.md#费用)页“今天”显示的数字：
按记录到的用量和标价估算，不是账单。每个上限每天发一条；只有调高上限后再次超过，当天才会再发。
开启提醒或第一次填写上限时当天已经超过的，不会发送。缺少读数或价格未知不会触发消息；
有缺失时，消息会说明实际金额可能更高。ComputeDeck 运行时每分钟检查一次。
上限即设置项 `cost_limits`，可用 `PUT /api/settings` 一次设置全部，传 `{}` 即去掉。
只有设置了上限时配置导出才包含它，这样的文件需要本版本或更新版本才能导入。

## Notification digests

Matching array elements in one collection share one notification per rule and event
type. An unrelated failure keeps its own message. Catch-up events after a collection gap
are also grouped; their messages show the collection window. The leader keeps your
template, and only its log is read if requested. A translated summary names the
remaining jobs. The collection window, summary and limit notice appear before the log
section. The delivery log uses one **Grouped · N events** row for the siblings,
retaining their IDs. Channel results show the total count including the leader. A
suppressed digest likewise uses one row, so a large array does not crowd out earlier
deliveries. Grouping spends one hourly slot. The last allowed message says the limit was
reached; subsequent events remain in History and are logged as suppressed. A limit of
zero sends nothing.

中文：同一轮采集中的数组元素按规则和事件类型合并通知，无关任务的失败单独发送。
采集中断后的补收事件也会合并，并注明采集时间区间。首个事件使用已有模板；启用日志时
只读取该事件的日志。采集时间区间、其他任务摘要及额度提醒均显示在日志段落之前。
每组合并事件只占一条“已合并 · N 个事件”记录，并保留各事件 ID；渠道结果显示含首个
事件在内的总数。被抑制的合并消息也只占一条
记录，大数组不会挤走此前的投递记录。
每条合并消息只占一个每小时额度；最后一条允许发送的消息提醒已达上限，后续事件保留在
历史中并记为已抑制。上限为零时不发送任何消息。

## Notification delivery and attention

The Notifications page refreshes its delivery log while visible and enabled. History
shows recorded delivery outcomes, and a channel's recent failed attempt appears under
**Needs you**. Hiding that item quiets it and takes it off the number on the app's icon;
it does not disable its rule or stop retries, and a service that cannot be reached still
shows. A later success clears the channel warning. Missing delivery records mean unknown,
not successful delivery.

Hidden items are saved on the service and shared by viewers; with example data
they stay in the browser and nothing is saved. **Hide until tomorrow** expires at the next
midnight in the service host's timezone. See [Needs you](metrics.md#needs-you).

中文：“提醒”开启且页面可见时会自动刷新发送记录。历史显示已记录的发送结果，近期发送失败的
渠道会出现在“需要你处理”中。隐藏只让这一项静默，并从应用图标的数字里去掉；不会停用规则、停止重试，
也不会隐藏服务本身的故障。之后发送成功会清除渠道警告；缺少发送记录表示未知，不表示成功。

隐藏的项目保存在服务端，所有查看者共享。“明天再提醒”到服务主机时区的次日零点为止。

## Low GPU use hints

**Idle machines** in Settings (**GPU use below** and **For at least**) sets two service-wide
values, shared by viewers:

| Setting | Default | Allowed values |
| --- | --- | --- |
| `low_use_threshold` | 10 (%) | Integer 1–50 |
| `low_use_window_minutes` | 60 (minutes) | Integer 30–360 |

`GET /api/settings` returns them; `PUT /api/settings` accepts either independently.
Configuration export includes these settings only when they differ from their defaults,
so default exports remain importable by 0.6. Import leaves omitted settings unchanged;
non-default values round-trip. For example, these top-level TOML settings select
strictly below 15% over at least 90 minutes:

```toml
low_use_threshold = 15
low_use_window_minutes = 90
```

Changes recompute hints from recorded readings. They do not enable any new collection
or SSH checks. At least three consecutive measurements must cover the chosen window, with no gap exceeding twice the
collection interval. A deliberately quiet inference server can be hidden under Needs you until it changes. Readings are retained for
seven days. See [sustained low GPU use](metrics.md#sustained-low-gpu-use) for coverage.

中文：设置里的“闲置机器”（“GPU 利用率低于”和“持续至少”）提供服务端共享设置：利用率阈值 `low_use_threshold` 默认 10%，
范围为整数 1–50；窗口 `low_use_window_minutes` 默认 60 分钟，范围为整数 30–360。
配置导出仅包含非默认值，使默认配置仍可导入 0.6；导入时未指定的设置保持不变。
更改后按已有读数重新计算，不会开启新的采集或 SSH 检查。至少需要 3 次连续测量覆盖窗口，
相邻间隔不得超过采集周期的两倍。对于有意保持低负载的推理服务，可在“需要你处理”中隐藏。
读数保留 7 天。

## Reproducible example data

Set `COMPUTEDECK_DEMO_NOW` to a timezone-qualified ISO datetime, such as
`2026-01-15T14:00:00Z`, to hold example data at a fixed UTC minute. It affects example
dashboards, history, events and reading machines only; live data keeps its normal clock.
Omit it for the current minute. Invalid or timezone-less values are rejected.
See [Local UI checks](ui-testing.md) for the isolated service and screenshot workflow.

中文：将 `COMPUTEDECK_DEMO_NOW` 设为带时区的 ISO 时间（如 `2026-01-15T14:00:00Z`），
即可将示例数据固定在对应的 UTC 分钟，仅影响示例概览、历史、事件和采集节点，实时数据仍使用正常时钟。
未设置时使用当前分钟；无效或不带时区的值会被拒绝。隔离服务和截图流程见[本地 UI 检查](ui-testing.md)。

### Device appearance

Settings → Appearance offers Follow system (default), Light and Dark, plus Comfortable
(default) and Compact table density. These choices live only in this browser/device's
`localStorage` (`computedeck.theme`, `computedeck.density`), not in server configuration.
A small inline head script applies them before first paint, even while the application
bundle is loading; application initialization also reapplies them. Follow system leaves
`data-theme` absent on `<html>` and responds immediately to OS theme changes; an explicit choice sets
`data-theme="light|dark"`. Invalid saved values use the defaults. If storage is blocked,
changes still work for the current page, but cannot survive a reload.

Comfortable tables use 44 px rows (64 px for the shared two-line pattern) and 32 px controls;
Compact uses 36/52 px rows and 30 px table controls. These sizes are for the browser's
default text size and grow with it; they include the hairline, and longer content can grow. A plugin's `table.compact` also selects the denser rows
in Comfortable. Coarse pointers use 44/60 px text rows, overriding both density choices.
Forms and panels are unaffected. In a wide window used with a mouse, Compact also sets a job row
of Jobs and History on one line of 32 px, two beside a panel, in cards with less padding; no name,
number or task count is cut.
Coarse-pointer controls are at least 44 px in either density. Appearance settings work in
example mode without writing example data to the server. High contrast, forced colours
and reduced motion follow the browser/OS preference. Older WebKit, including iOS 16,
uses the generated fallback palette with the same colours.

中文：设置 → 外观提供「跟随系统」（默认）、「浅色」、「深色」以及表格的「舒适」
（默认）和「紧凑」密度。选择仅保存到当前设备的浏览器 localStorage，不写入服务器。
内联 head 脚本在首次绘制前应用设置，无需等待应用脚本下载；应用初始化时再次应用。
跟随系统时根元素无 `data-theme`，系统主题变化会立即生效。
无效的存储值使用默认设置；存储受限时仍可临时切换，刷新后恢复默认。
舒适模式的单行/双行表格为 44/64 像素，控件为 32 像素；紧凑模式为 36/52 和
30 像素。以上为浏览器默认字号下的尺寸，会随字号放大；行高包含分隔线，较长内容可自然增高。插件的 `table.compact` 在舒适模式下
也选择紧凑行高；粗指针覆盖两种密度，使用 44/60 像素文字行。仅影响表格，不影响
表单与面板，触屏控件至少 44 像素。用鼠标的宽窗口里，紧凑密度还把任务页和历史的每个任务行排成一行（32 像素，
打开详情时两行），卡片留白更小；名称、编号和子任务数都不截断。示例模式也能切换，
不写入服务端示例数据。增强对比度、强制颜色和减少动态效果跟随系统，旧版 WebKit
（包括 iOS 16）使用生成的同色兼容样式。

### Display identity and clock

Identity colours belong to groups, not individual logins or status. The service persists
six slots in its existing configuration store and includes `identity_slots` in
`GET /api/dashboard`. All source-backed groups, including clouds, use their stable
`cluster_id`; manual machines use `platform:<platform name>` (trimmed, lowercase).
These are colour keys only: existing route and filter keys are unchanged. Two logins of
one group share a slot, even after the first login is renamed or removed. New groups take
a deterministic preferred slot
when free, otherwise the lowest free slot. After six groups, they share the least-used
slot. Removing a group releases its slot without recolouring surviving groups. Existing
sharing is retained when a larger fleet shrinks. Charts must distinguish shared slots
with a neutral/patterned series and direct labels.

Configuration export includes only explicit overrides in `[identity_slots]`; automatic
assignments stay local, so merging exports still fills free slots first. The table is
omitted when there are no overrides; only exports with explicit identity overrides
require 0.8 or later. Import can
override existing groups using integers 1–6, for example:

```toml
[identity_slots]
"cluster-a" = 2
"pods" = 5
```

Overrides are explicit colour choices and may deliberately share a slot. Unknown group
keys are ignored; import creates sources and machines before applying these choices.
Import merges overrides: omitting a key does not clear it. An override persists until
its group is removed; there is currently no reset to automatic assignment for an existing group.
Example mode has a separate deterministic map and never writes it to live configuration.

**Clock** in **Settings** selects 24-hour (default) or 12-hour time, stored on
this device as `computedeck.clock`. The shared time display offers a keyboard/touch
accessible disclosure with the full local date, time, timezone and relative age.
Readings outside today's local date show a short date even when collapsed. Table times
add the full description to the row link without a separate button. Prose durations use
the same localized spelling in every browser (for example, `3 h 10 min`).
Display values distinguish exact counts, partial totals (a line beside them names what is missing), estimates (“about $52”),
unknown values that say **Unknown**, and explicitly dated last-known readings. Stale exact values are displayed as unknown; a caller must explicitly supply a lower bound or a dated
last-known reading to retain a number. Copy controls copy text only and append
`# example data` on a new line in example mode.

中文：标识颜色按集群或平台分配，并由服务端保存。同一集群的多个登录共用颜色；
前六个组优先占用空闲色位，之后才共享使用最少的色位。删除组不会改变其他组的颜色；
超过六组后已有的共享关系在缩减组数时保留。`identity_slots` 随仪表盘返回，配置导入导出
使用同名表，色位为 1–6；导出仅包含显式覆盖，自动分配留在本地，合并导入时优先使用空闲色位。
没有覆盖时不导出该表；仅含显式标识颜色覆盖的导出配置需要 0.8 或更高版本。
所有由连接组成的组（含云平台）均使用稳定的 `cluster_id`，首个登录改名或删除不改变颜色；
手动机器键是 `platform:<平台名称>`（去除首尾空格并转小写），现有网址与筛选键不变。
可手动覆盖已有组的颜色，也可显式共享色位；不存在的组键会被忽略。示例模式不写入真实配置。
导入会合并覆盖，省略某个键不会清除它。覆盖会一直保留到该组被删除；目前无法将已有组重置为自动分配。
设置 → 外观 → 时间格式可选 24 或 12 小时制，保存在本设备。新时间组件可通过键盘和触摸
展开本地完整时间、时区及相对时间。非本地当天的读数在收起时也显示日期；表格时间直接
加入行链接描述，不增加按钮焦点。所有浏览器使用相同的本地化时长格式。
数值组件区分准确值、不完整的合计（旁边一行写明缺少什么）、估计值（“约 $52”）、写明「未知」的未知值和附时间的
最后已知值；过期的准确值不会当作当前数字显示。复制按钮只复制文本，示例模式
会在新行附加 `# example data`。

### Panels, forms and notifications

Content panels push a history entry. Back or Escape closes the panel, and a cold
link closes to the same page with its filters preserved. At 1024 px and wider,
read-only details use a non-modal beside panel; below that they use a native modal
sheet. Focus moves to the heading and returns to the current subject’s row, falling back to the opening row or button if it is gone.
A panel opened from a list has previous and next buttons with its position ("3 of 62"), and
j/k do the same. They follow that list's rows, including its filters, order and folded groups
(all members, in their order), scrolling the row into view without adding Back stops. With the
focus in a list inside the panel, such as an array's elements, j/k move along that list instead.
Fields, IME composition and modified keys are ignored.

With no panel open, j/k walk the rows of the page's lists, including Overview and History.
In a search field above a list, the down arrow moves to the first row and Enter opens the row
when only one is left. Following a link or using Back moves the focus to the new page's heading.
Search (Command/Ctrl+K) shows jobs of one name as one row with their number, lists an array
element by its index or ID, and offers the Jobs page when not every match fits. Below what is
current it lists ended jobs that History holds, by number or name, and opens the one chosen there.
When nothing current matches, the search on Jobs says whether History has it. A request such as
`4 H100 12h` opens **Where to run** with its run time, and actions go by the names on their buttons
(**Add connection**, **Find my clusters**, **Add channel**, **Back up now**), each only where the
button is offered.

If filters change while a beside panel
is open, Escape or Close removes only the layer keys and keeps the current filters;
Back still returns to the preceding history entry.

The existing `job`, `failure`, `event`, `array` and `instance` links keep working.
These additional links now open layers (IDs below are fictional):

| Address | Layer |
| --- | --- |
| `#/sources?source=example-source` | Connection panel |
| `#/sources?add=source&step=1` | Add connection: choose a type |
| `#/sources?add=ssh&step=2` | SSH machine form (`add` also accepts a driver ID) |
| `#/cloud?add=instance&step=1` | Hand-added machine form; also works on Connections |
| `#/sources?edit=example-source&step=2` | Edit connection |
| `#/sources?edit=example-source&step=3` | Connection check; it runs as soon as the link opens |
| `#/cloud?edit=example-machine&step=1` | Edit machine |
| `#/sources?repair=example-source` | Connection repair view |
| `#/cloud?section=ssh` | SSH configuration view |
| `#/toolbox?plugin=notify` | Add-on panel |
| `#/toolbox?plugin=notify&edit=notify&step=1` | Add-on settings |
| `#/toolbox?tab=market&plugin=example-tool%40example` | Marketplace entry |

Form steps are 1 (type), 2 (details) and 3 (the check of the saved connection).
Step 3 checks the saved connection when it opens: after a successful Save, and also from a
link, a reload or Back, where it does not claim that settings were just saved.
A step-3 add link without a saved connection explains that its settings are needed,
rather than starting a check. Add-on settings close after a successful Save and remain
open with an error on failure. Switching the tabs of Add-ons clears the plugin and edit view.
Step changes replace the current entry; Back closes the form. Draft fields are
not stored in the URL. Focus views and removal confirmations never dismiss from
a backdrop click. Confirmations start on **Keep**; the other button names the
removal.

Menus and explanatory popovers are transient, with no URL; Escape
or an outside click dismisses them. A menu becomes a sheet on touch devices.
Notifications share one polite region, show at most three at once and move inside
an open modal without restarting their timers or losing pause state. With a panel, dialog or menu open, Escape belongs to it; with nothing open it dismisses notifications without moving focus. Undo
lasts ten seconds, pauses on hover or focus, and supports Command/Ctrl+Z outside
editable fields. Errors stay until dismissed and are read with an **Error** prefix.
Example-mode read-only notices are temporary.

中文：内容面板打开时增加一条历史记录，返回或 Escape 关闭；直接打开链接时，关闭后
保留当前页面的筛选。宽度至少 1024 px 使用非模态旁侧面板，较窄时使用原生模态抽屉。
焦点先到标题，关闭后回到当前对象的行；该行已移除时才回到原触发行或按钮。从列表打开的面板带有“上一个”“下一个”按钮和位置（如 3 / 62），j/k 作用相同：按该列表实际显示的顺序和筛选遍历，折叠分组按其顺序逐个经过，将对应行滚动到可见范围，不增加返回步骤；焦点位于面板内的列表（如数组元素）时，j/k 改为在该列表内移动。
输入框、输入法组合输入和带修饰键的按键不触发切换。未打开面板时，j/k 在页面各列表的行间移动（含总览与历史页）。列表上方的搜索框中，向下键进入第一行，只剩一行时回车直接打开。
点击链接或返回上一页后，焦点落在新页面标题。命令面板中同名任务合并为一行并标出数量，数组元素可按序号或 ID 找到，放不下时给出前往任务页的入口。
历史里已结束的任务按编号或名称列在当前结果下面，选中后在历史页打开；任务页搜索没有当前匹配时，会说明历史里有没有。
`4 H100 12h` 这样的请求会带着运行时长打开“找空卡”；各项操作按按钮上的名字查找（“添加连接”“查找我的集群”“添加渠道”“立即备份”），
只在对应按钮可用时列出。上表中的新地址现已生效；旧详情
地址仍兼容。表单步骤为 1（类型）、2（详情）、3（保存后的检查），步骤变更替换当前
历史项，草稿字段不写入 URL。第 3 步打开时就检查已保存的连接：保存成功后如此，直接打开链接、
刷新或返回时也如此，但后几种情况不会提示“已保存”。

编辑、修复及移除确认不会因点击遮罩而关闭；确认框默认聚焦“取消”，另一按钮写明要移除什么。菜单和说明浮层
不占用 URL，触屏菜单使用抽屉。通知最多三条，
共用一个礼貌播报区域，打开模态框时移入其中，移动不重置计时或暂停状态。面板、对话框或菜单打开时，Escape 归它们；没有打开任何浮层时才清空通知，且不移动焦点。
撤销保留十秒，悬停或聚焦时暂停；非输入区域支持 Command/Ctrl+Z。错误持续到手动关闭，播报时带“错误”前缀；
示例模式的只读提示是临时通知。

中文：旁侧面板打开后修改筛选，Escape 或“关闭”只移除浮层参数并保留新筛选；浏览器返回
仍回到上一历史项。未保存连接的第 3 步链接显示说明，不启动检查。扩展设置保存成功后
关闭，失败时保留表单和错误；切换扩展页的标签清除插件及编辑视图。

### Live updates

Dashboard, health, toolbox and collection-machine reads run every 10 seconds with a fine
pointer (including the native macOS app), and every 30 seconds with a coarse pointer.
Reads pause while the page is hidden
and refresh on return or focus. This reads the service's stored data;
it does not start a cluster or cloud collection. Refresh and source collection still use
the existing one-second follow-up for at most 60 seconds. History, Message board and Notifications keep
their existing dedicated polling schedules.

Unchanged replies preserve the displayed rows and focus. Relative ages update once a
minute without rerendering the whole page. The shared polite notification region announces
health transitions, jobs joining/leaving the list or changing state, and changes in the
open attention count. It stays silent for the initial inventory, timestamps and unchanged
polls. A job leaving the list is not claimed to have finished successfully. Announcements
use the same region as toasts, including inside an open modal, and clear after 4.5 seconds.

仪表盘、健康、扩展与远程采集机的读取周期为精细指针 10 秒（含 macOS 原生应用）、粗略指针 30 秒。
页面隐藏时暂停，返回或获得焦点时刷新；只读取服务中已有数据，不会自动向集群或云端
发起采集。刷新和源采集仍保留最多 60 秒的每秒跟进。历史、留言板和通知保持各自
现有的专用轮询周期。

未变响应保留列表行和焦点；相对时间每分钟只更新文字，不重绘整个页面。共享的礼貌播报
区域仅报告健康变化、任务加入或离开列表、任务状态变化及“需要你处理”的数量变化，首次载入、
时间戳和未变轮询均不播报。任务离开列表不代表成功结束。播报与通知共用一个区域，打开
模态视图时也随通知移入其中，4.5 秒后清除播报文字。

### History charts

Cost draws its days, or the hours of today, as plain bars: one chart for each currency. Point at
a bar, tap it or reach it with the arrow keys, and its figure stands above it. Each chart is a
single Tab stop, and a hidden table gives a screen reader every figure.

**GPU use** is one line over the same period. Click or tap it to pin a moment, and again or
Escape to release it; a pinned moment links to that interval in History (`from` inclusive, `to`
exclusive). Left/Right move one step (Shift moves ten), Page Up/Down an hour of today or a day
of a longer period, Home/End reach the ends, Enter pins, and 1–4 choose the period while the
plot has focus. `[` and `]` look further back and return; a link keeps that window as
`#/usage?range=7d&end=<ISO time with timezone>`, and **Latest** leaves it. Only this line
moves: the sums keep the chosen period. Charts allow vertical page scrolling; there is no
brush, pinch, pan or scrub.

The shared minute clock checks for a new step while the current window is visible (5 minutes,
1 hour or 1 day). At that boundary only the chart is requested. A new history point refreshes
the sums too. Example and historical windows stay fixed. A failed request keeps the last data
beside its reason and time, and loading another period keeps the plot and its focus with
`aria-busy`.

Between collections, a step holds the last observation while it is younger than twice the
fastest recorded interval at its start (30 minutes for old records without intervals). Unknown
readings remain unknown, and overdue collection becomes a shaded gap that reads **No data**.
Fewer samples than expected never mean partial data by themselves.

### 历史图表

「费用」用柱形图显示每天（今天则为每小时），每个币种一张图。指向、轻触某根柱子，或用方向键移到它，
上方就显示它的数值。每张图只占一个 Tab 停留点，另有隐藏的表格供屏幕阅读器读取全部数值。

「GPU 使用情况」是同一时间范围内的一条线。点击或轻触可固定某个时刻，再次点击或按 Escape 取消；固定后
可打开该时段的历史（`from` 含，`to` 不含）。左右键移动一格（Shift 移动十格），Page Up/Down 在今天
移动一小时、在更长范围移动一天，Home/End 到两端，Enter 固定，焦点在图上时 1–4 选择时间范围。`[` 和
`]` 查看更早的时段和返回；链接 `#/usage?range=7d&end=<含时区的 ISO 时间>` 保留该时段，「最新」返回
现在。只有这条线会移动，总额仍按所选范围计算。图上允许纵向滚动页面，不提供框选、缩放、平移或滑动取值。

当前时段可见时，共享的分钟时钟检查是否跨入新的一格（5 分钟、1 小时或 1 天），跨过时只请求图表；出现
新的历史点时才一并刷新总额。示例和历史时段固定不变。请求失败时保留上次的数据，并显示原因和时间；切换
范围时保留图表及焦点，以 `aria-busy` 标记加载。

两次采集之间，某一格的起点距最近一次观测未满记录中最快采集周期的两倍时，沿用最近读数（没有周期的旧
记录使用 30 分钟）。未知读数保持未知；采集超时后显示带底色的空档，标注「无数据」。样本数少于预期本身
不表示数据不完整。

`section=ssh` remains the SSH overlay alias. Other `section` values belong to Settings
and are retained when opening/closing forms or switching example mode. Detail-list
navigation clears competing panel keys and steps only within its rendered list.
