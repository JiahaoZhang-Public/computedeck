<p align="center"><img src="docs/assets/computedeck-mark.svg" width="72" alt=""></p>

# ComputeDeck

**4.0.0rc1 为预发行版。** 可[试用候选版](https://github.com/JiahaoZhang-Public/computedeck/releases/tag/v4.0.0rc1)或[安装最新稳定版](https://github.com/JiahaoZhang-Public/computedeck/releases/latest)。

ComputeDeck 是一个只读的 GPU 工作仪表盘：无论任务跑在 Slurm、PBS、LSF 还是 Kubernetes
集群上，还是在云 GPU 账号或你自己的 SSH 机器上，都能在一处看清。哪些任务在运行、
为什么排队或失败、机器花了多少钱、下一个任务适合放在哪里，一目了然。它在你自己的电脑上
运行，沿用你已有的 SSH 别名和 API 密钥，不需要管理员权限，也不用在集群上安装任何代理程序。

[English](README.md) · [安装](docs/install.md) · [运行方式](docs/deployment.md) · [配置说明](docs/configuration.md) · [插件开发](docs/plugins.md) · [变更记录](CHANGELOG.md)

![使用内置示例数据的 ComputeDeck 总览：现在能用多少张 GPU、在哪些集群，哪些任务失败及其原因，正在运行和排队的任务，花了多少钱，以及需要你处理的事](docs/assets/screens/overview.png)

*截图均使用 ComputeDeck 内置的示例数据。*

## 能做什么

- **所有任务集中查看。** 汇总各集群账号中运行、排队和最近失败的任务，显示调度器给出的
  排队或失败原因；已知时还会显示时长上限和日志路径。
- **下一个任务放在哪里。** 说出要几张什么型号的卡、跑多久，就能得到一个答案和可以直接复制的
  命令，其他去处按好坏依次列在下面。空闲 GPU、你的配额和你自己排队的任务都算在内；ComputeDeck
  从不提交任务。
- **任务开始或结束时提醒你。** 在任务或任务数组上选择「结束时提醒我」，即可收到桌面通知、邮件或
  Webhook 消息；还在排队的任务，开始时也会提醒。在脚本里，`computedeck wait <任务>` 有同样的作用。
- **云 GPU 及其费用。** 查看 RunPod、Lambda、AWS EC2、Vast.ai 和 GPUhub 上的机器、
  已知的每小时价格、累计费用、每日用量，以及长时间闲置的机器。
- **自有机器上的空闲 GPU。** 显示 SSH 机器上每张 GPU 的显存、利用率和使用者，支持
  NVIDIA 和 AMD。
- **任务为什么失败。** 最近一天失败的任务排在最前面，并写明原因。在 Slurm 上，任务详情开头就是
  日志里的报错，以及下一步怎么做。
- **出了问题能修。** 需要你处理的事列在首页，每一项都有对应的按钮；连接检查会指出是哪一步、
  哪台机器出错。
- **直连不到的集群也能接入。** 通过跳板机或远程采集机访问集群，让 ComputeDeck 可以直接在
  笔记本上运行。添加连接时会根据 `~/.ssh/config` 推荐主机别名。
- **随手可达。** 按 ⌘K（Ctrl K）输入任务、机器、集群、页面或操作名称的一部分即可打开；
  按 `?` 查看全部快捷键。界面支持中文和英文、浅色和深色，电脑和手机均可使用。

<table>
  <tr>
    <td width="40%"><img src="docs/assets/screens/job-detail.png" alt="任务列表旁的失败任务详情：报错和它在日志里的位置，以及下一步怎么做"></td>
    <td width="40%"><img src="docs/assets/screens/where-to-run.png" alt="找空卡：4 张 H100 跑 24 小时该去哪里，附可以复制的命令，其他去处列在下面"></td>
    <td width="20%"><img src="docs/assets/screens/phone-overview.png" alt="手机上的总览：现在能用的 GPU 和失败的任务排成一列"></td>
  </tr>
</table>

## 三种运行方式

![ComputeDeck 的三种运行方式：1. 在你的电脑上直接访问所有集群和机器；2. 在你的电脑上运行，部分集群经由跳板机或远程采集机访问；3. 在常开的服务器上运行，从笔记本通过 SSH 隧道查看](docs/assets/ways-to-run.svg)

1. **在你的电脑上运行。** ComputeDeck 用你的 SSH 配置和密钥直接访问所有集群、云账号和
   机器，运行期间持续采集。
2. **在你的电脑上运行，部分连接走别的路径。** 电脑直连不到的，经由另一台机器访问。
   **跳板机**只转发你的 SSH 连接，无需安装任何东西；**远程采集机**上安装了 ComputeDeck，
   用它自己的密钥、凭据和网络读取集群。
3. **在常开的服务器上运行。** 服务全天采集；在笔记本上运行 `computedeck connect my-server`，
   通过 SSH 隧道打开它。

先从方式 1 开始，需要时再为单个连接添加路径：你自己的密钥能登录目标机器时用跳板机；只有那台
机器才有密钥、VPN 或所需软件时用远程采集机。笔记本休眠时也要继续采集，就选方式 3。
要从服务器迁到笔记本？运行 `computedeck import --from my-server` 即可接管服务器上的连接：
可以继续由服务器采集，也可以把它当作跳板机或改为直连（`--route collect|jump|direct`）。
详见[运行方式](docs/deployment.md)。

![连接页面的下半部分：每个连接的账号和上次读取时间，下面是连接路径，Lab gateway 负责读取 Cluster B，Campus bastion 是通往 Lab server 的跳板机](docs/assets/screens/routes.png)

## 快速开始

需要 macOS 或 Linux、Python 3.12 或 3.13，以及 OpenSSH 客户端。

**安装发布版。** [Releases 页面](https://github.com/JiahaoZhang-Public/computedeck/releases)
上的每个版本都附带已内置网页的 wheel。用 `uv tool install` 或 `pipx` 安装后运行
`computedeck serve --open` 即可；具体命令、升级方法和数据存放位置见
[安装说明](docs/install.md#install-a-release)。ComputeDeck 尚未发布到 PyPI。

**从源码运行。** 如果 Releases 页面还没有任何版本，或者你想使用最新代码，可以用
[uv](https://docs.astral.sh/uv/) 和 Node.js 22.18+（或 24）构建：

```bash
git clone https://github.com/JiahaoZhang-Public/computedeck.git
cd computedeck
uv sync --frozen
npm --prefix web ci
npm --prefix web run build
uv run computedeck serve --open
```

页面地址为 `http://127.0.0.1:8710`。接下来：

- 选择**浏览示例数据**，无需接入任何资源即可浏览界面。关闭前，示例模式会阻止一切修改。
- 选择**查找我的集群**，把 `~/.ssh/config` 中的集群和 GPU 机器一次添加进来，也可以在终端运行
  `computedeck setup`。SSH 必须能够免交互登录。
- 其他连接在**连接 → 添加连接**中添加。云账号直接粘贴 API 密钥即可：密钥存进系统钥匙串，不会写入
  ComputeDeck 的数据。详见[配置说明](docs/configuration.md)和 [Slurm 接入指南](docs/drivers/slurm.md)。
- 本机直连不到的，在表单中为它选择**连接路径**；跳板机和远程采集机在连接页面添加。
- 连接出错时，使用**测试连接**或 `uv run computedeck doctor --language zh-CN` 检查；
  结果说明见[诊断指南](docs/doctor.md)。`computedeck --version` 显示已安装的版本。

**在终端中**，`computedeck status`、`jobs` 和 `gpus` 使用同一组数字作答，`computedeck wait <任务号>` 会在任务结束时返回。见[终端指南](docs/terminal.md)。

## 能连接什么

| 集群 | 云 GPU | 其他机器 |
|---|---|---|
| Slurm、Kubernetes（测试版）、PBS（测试版）、LSF（测试版） | RunPod、Lambda、AWS EC2、Vast.ai（测试版）、GPUhub（测试版） | 通过 SSH 访问的 NVIDIA / AMD GPU 机器；手动添加的机器 |

测试版集成在真实系统上的验证还有限，已知情况见各[驱动说明](docs/drivers/)。插件可以添加
更多驱动。

## 值得信赖的数字

- **未知就是未知。** 缺失或无法读取的数据显示为未知，绝不当作 0 或空闲。
- **不完整会标明。** 页面会写明缺少哪台机器或哪个账号的数据，并提示实际合计可能更高。
- **口径一致。** 总览、费用和历史使用同一套统计方法。
- **使用中的 GPU** 指分配给你的任务和持有云实例的 GPU，或 SSH 机器上有计算进程、显存用量
  明显的 GPU；它不等于 GPU 利用率。
- **估计会注明。** 找空卡的答案、常见等待时间和费用都是估计，不代表调度器承诺或实际账单；
  过期数据会显示其采集时间。

详见[数字的计算方式](docs/metrics.md)。

## 安全与隐私

- **只读。** 核心只读取数据，从不提交任务、停止实例或修改集群。
- **仅限本机。** 服务只监听 `127.0.0.1`，只接受来自自身页面的修改。
- **可选访问令牌。** 与他人共用的机器上，在“设置”中打开“要求访问令牌”。
- **数据里没有密钥。** 粘贴的密钥存进系统钥匙串；ComputeDeck 只记下它在哪里，即 `env:`、
  `keychain:` 或 `file:` 引用。
- **不收集遥测。** 除了你添加的连接，以及你主动使用的插件市场和通知渠道，不会向任何地方
  发送数据。

插件以你的用户权限运行。详见 [SECURITY.md](SECURITY.md) 和[运行方式](docs/deployment.md#access-token)。

## 插件

插件可以添加工具、驱动、通知渠道和页面。请安装在运行服务的机器上，并在**设置 → 扩展**中
启用；内置的“提醒”和“留言板”默认关闭。

- [官方插件](https://github.com/JiahaoZhang-Public/computedeck-plugins)：网络诊断和 Shell
  凭据引用，首次发布仍在准备中。
- [开发插件](docs/plugins.md)：项目模板、Python API 和网页 API。

## 路线图

**[3.0 开发计划](docs/3.0-roadmap.md)** · [实验视图使用说明](docs/experiments.md) · 在[项目路线图](https://github.com/JiahaoZhang-Public/computedeck/projects)查看任务排查、实验视图、连接恢复和资源选择的进展。

- **4.0（预发行）：** 从首次使用到日常依赖：任务结束提醒、终端命令、每日自动核验的数据副本与
  恢复命令，重新设计、每页只回答一个问题的界面，以及适配平板、手机和大字号的布局。
- **3.0（预发行）：** 任务排查、保存的视图与实验、恢复后保留原位置，以及针对具体任务比较其他去处。
- **2.0：** 命令面板与键盘快捷键、可收起为图标栏的侧栏、可排序的表格、手机底部标签栏、
  让主要数字领先的页面、重复失败合并为一行、按登录身份统计用量，以及每个失败来源的下一步。
- **0.8：** 经由跳板机或远程采集机的路由，让 ComputeDeck 可以在笔记本上运行；
  能指出出错环节的连接检查；重新设计、更简洁的界面（细节按需展开）和手机布局；在 CI 中
  构建并检查的发布包。
- **下一步：** 配置好 Trusted Publishing 后发布到 PyPI；官方插件的首次发布。
- **之后：** 集中添加和修复连接的入口；测试版集成在真实系统上验证后转为正式支持。

计划可能调整。历史版本见[变更记录](CHANGELOG.md)。

## 术语

| 术语 | 含义 |
|---|---|
| 连接 | ComputeDeck 读取的一个对象：集群账号、云 API 账号或 SSH 机器。配置文件和插件接口里叫 source。 |
| 集群 | **GPU** 页上的一张卡片。同一集群的多个账号共用一张。 |
| 连接路径 | ComputeDeck 怎样到达一个连接：从本机直连、经由跳板机，或由远程采集机读取。 |
| 跳板机 | 转发你的 SSH 连接的机器，相当于 `ssh -J`。上面无需安装任何东西，使用的是本机的密钥和 SSH 配置。 |
| 远程采集机 | 安装了 ComputeDeck、用它自己的密钥、凭据和网络为你读取集群的机器。 |
| 节点 | 调度器报告的计算节点，与连接路径无关。 |
| 使用中的 GPU | 已分配或明显正在使用的 GPU，定义见上文；不等于利用率。 |
| 需要你处理 | 你能处理的故障和警告，集中在一张列表里；隐藏的项目发生变化后会重新出现。 |

任务详情使用各调度器自己的术语，例如 Slurm 的分区和 QoS、PBS 和 LSF 的队列。

## 参与贡献

请让每个 PR 只解决一个具体问题，写明行为变化和执行过的检查。测试、文档和截图请使用虚构
数据，见 [AGENTS.md](AGENTS.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，
不要提交公开 issue。

```bash
bash scripts/check.sh        # lint、格式、类型、测试和网页构建
bash scripts/check-ui.sh     # 浏览器 UI 检查：截图、axe、DOM 检查
bash scripts/build.sh        # 在 dist/ 中构建包含网页的 wheel 和 sdist
bash scripts/smoke-wheel.sh dist/computedeck-*.whl   # 安装并试用构建出的 wheel
```

Python 服务位于 `src/computedeck`，React 界面位于 `web`，Python 测试位于 `tests`。
浏览器、基线和页面筛选见[本地 UI 检查](docs/ui-testing.md)；发布流程见
[发布说明](docs/publishing.md)。

## 许可证

采用 [Apache-2.0](LICENSE)。见 [NOTICE](NOTICE)；包内附带的浏览器端依赖的许可声明见
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
