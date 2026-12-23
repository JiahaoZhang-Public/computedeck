# Changelog

## Unreleased

## 4.0.0rc1 (2026-12-22)

This release candidate is for testing. [2.0.0](https://github.com/JiahaoZhang-Public/computedeck/releases/tag/v2.0.0) remains the stable release. The configuration format, saved data and plugin interfaces (`PLUGIN_API = 1`, `WEB_API = 1`) carry over, and the HTTP API only gains fields and routes. A plugin that declares an upper bound below 4.0, such as `requires=">=0.3,<4"`, must widen it (for example to `<5`) before it loads. The first-look and seven-day field trials that began with 3.0 are still open.

### See what matters first

- Open the app to how many GPUs are free and where, then to the jobs that failed in the last 24 hours, each with its cause. Jobs of one name or array share a row, which opens a job that failed that way. When some logins have no records, the count is a lower bound.
- See each cluster and cloud as one row with its state, its load and what is free. Click anywhere on a row or figure to open it.
- Read what changed since your last visit in one line: how many jobs failed, completed and started, each linked to exactly those jobs.
- See what stops the first collection, instead of a row of dashes, until something has been read.
- Read why each **Needs attention** item is there. The status panel lists everything it counts and leads with the sources that have problems, as Sources does. When one login of a cluster is out of date, its name stands beside the state.
- Use a calmer sidebar: the daily pages first, then sources and tools, without counters. **Example data** is now a switch in Settings, in search and on the setup page.
- Read a chart's values as figures above it, and move between periods with buttons beside the title.
- See the limits of each cluster account in the table, the time used of a running job's limit, the GPUs a queued array asked for, and why a cluster has no usable GPUs.
- Copy a complete `sbatch` command on Where to run with one button. The flags alone and `#SBATCH` lines are in the menu beside it. When several logins of a cluster are connected, the command says which one to run it with.
- Read every estimate on Where to run on one scale: likely to start, might start, likely to wait behind your jobs. Queued GPUs that the estimate leaves out are counted beside it.
- See the price of every machine without scrolling sideways in a small window: a long SSH name is shortened first.
- On a phone, the filters of Jobs open from one button and choices scroll in one row instead of filling the screen. The figures and the command of Where to run fit one screen, and recent notifications read as cards.

### Get around faster

- Go through a list without closing its panel: buttons for the previous and next item show the position, such as "3 of 62". **J** and **K** do the same and also open folded groups. They now walk the lists of Overview and Activity and the elements of a job array.
- Find a job in fewer rows. Jobs of one name are one result with their count, the elements of an array are found by ID, and a last line leads to all matches in Jobs.
- Go from a search field to its results with the down arrow, and open the only result with Enter.
- Keep your place: a new page starts at its heading, going back returns to where you were, a list stays where it is when its panel closes, and Escape closes the open panel before it dismisses a message.
- Type right after **⌘K** (**Ctrl K**): the first letters are kept while search opens.
- Use the keyboard without losing the focus when a button changes, a job in an array closes or a list ends.
- Refresh what you are looking at: the button also reloads the open page's history and says how it went once the answer is there.
- On a phone, open **More** from the bottom of the screen and close any panel by swiping it down. Going back no longer leaves a panel open over another page. Small buttons are easier to hit, and long names and addresses stay readable beside them.
- Read that the list of tools could not be loaded, with a button to try again, instead of seeing tools as missing or off.

### At home on every screen

The layout and controls were checked against published platform guidance (Apple's Human Interface Guidelines, Material Design 3 and WCAG 2.2, as collected in [platform-design-skills](https://github.com/ehmo/platform-design-skills)).

- On a tablet, every page is one press away in a narrow bar of icons with their names, in place of a menu that had to be opened first. From 1024 pixels, details open beside the list instead of over it; before, that took 1200.
- Make text larger in the browser and everything follows: text, rows, controls and the layout itself. At twice the size, no page needs sideways scrolling on a phone 375 pixels wide.
- On a touch screen, body text is 16 pixels, every page name in the sidebar takes a full 44-pixel press, and a phone no longer zooms in when a field is chosen. The current tab is filled as well as coloured.
- See what can be pressed: one blue marks links, primary buttons, switches that are on and focus. A pressed button responds at once.
- Turn **Single-key shortcuts** and **Example data** on or off with a switch in Settings.
- Open a job, failure or machine in a new tab with **⌘** (**Ctrl**) and a click or Enter, as for a link.
- Install ComputeDeck as an app from the browser: it gets its own icon and window, with Jobs, Where to run and Activity in the icon's menu. Where the browser allows it, the icon shows how many items need attention while the app is open. See [the installation guide](docs/install.md#use-it-as-an-app).
- Save a view, send a team message or enter the access token with something missing, and the page points at the field, instead of greying the button out.
- Rely on your system settings: surfaces are solid when you ask for less transparency or more contrast, and nothing sits under the notch or the home bar of a phone.

### Start without a manual

- Choose **Find my clusters** to see which hosts of your SSH configuration are clusters or GPU machines, name them and add them together. `computedeck setup` does the same in the terminal.
- Read the app in Chinese at once when your browser is set to Chinese and nothing else was chosen.
- Save a source and have it checked at once. A failed SSH connection leads with its cause and the next step.
- Read which entry and field `computedeck import` could not accept, and what it accepts.

### Find out why a job failed

- Choose **Show output** on a failed Slurm job to read its last lines and compare peak memory with the request. ComputeDeck reads them from the cluster only when you ask and does not store them. The end of the output is in view first.
- Read a job's name and state first, with its number in the array; its identifiers are under Details, with a copy button. Rows in Activity open the same panel, and an ended job shows its recorded GPUs.

### Hear when a job ends

- Choose **Tell me when it ends** in a job's details and get one message when it does; for an array, one message when its last element has ended, with a count by outcome. Nothing has to be set up first: the message is a desktop notification on this computer, and a test is shown at once. With email or webhook channels the button asks where to send it.
- Use **This computer** as a channel in any notification rule. Set **Address of this page** in the Notifications settings to add a link to the job to every message.
- Choose **Tell me when a job fails** on the Notifications page to set up the most common rule in one step. The page leads with followed jobs and rules; with example data it shows example ones and never your own.
- Get "outcome unknown" for a followed job whose ending was not recorded, instead of no message.
- Let the AI model finish: its reply was limited to 800 tokens, which its own thinking could use up. A refused or cut-off reply now sends the template text and says so.

### Answers in the terminal

- Run `computedeck status`, `jobs` and `gpus` for the same figures as the app, with the service running or stopped. `--json` serves scripts, and `--example` shows them without a source.
- Run `computedeck wait <job>` to continue when a job or array ends. The exit status tells completed, failed, not found, unknown outcome and timed out apart; it never reports success when it cannot tell. See [the terminal guide](docs/terminal.md).
- See the address and the data directory when `computedeck serve` is ready, and the reason in one line when it cannot start: the port is taken, the data directory is in use or cannot be written, or the database is damaged.
- Read the known source ids when `computedeck doctor --source` is given one it does not know.

### Your data is safe

- Keep checked copies of the database without doing anything: one a day (the newest three) and one before each upgrade (the newest two), beside the copies you make yourself. A copy is checked before an older one is removed, so a damaged database never replaces the good copies.
- Put a copy back with `computedeck restore`. It lists the copies, refuses a damaged or newer one, refuses while the service runs, and keeps the database it replaces.
- Restore on a new computer, with the changes that were still in the database's log and without sending old messages again.
- See **Needs attention** when the database is damaged or a daily copy cannot be written, and what to do when a damaged database stops the service from starting.
- Keep history when the computer's clock is wrong. A clock far ahead no longer removes it, and an observation dated in the future is no longer shown as current.
- Record a collection's figures and its events together or not at all, so a failed write cannot lose the end of a job.
- Collect from other clusters while one is slow: a source that waits for its cluster no longer holds a place that others need. Collection also continues at once after the clock is set back.

### Usage and cost

- Lead Usage & cost with today's spend in large figures, one card per currency with its last seven days, and the GPU-hours of the week; then current use and the chart. The tables are behind one disclosure and name the period they cover. Currencies keep one order: most spent in seven days first.
- Lead with GPU use when nothing has a price, and say what will appear when no source is connected.
- See when the scheduler expects a queued job to start next to how long it has waited, also when a limit holds it.
- Compare waiting with moving. **Find another place** for a queued job says in one line where to submit it instead, or that waiting looks best, and below it how long and why the job waits now. The queue it is already in is no longer offered.
- Fold the request into one line on Where to run when it came from a job.

### Faster with a long history

- Load the dashboard, usage history and Activity much faster with many jobs and months of history. A slow request no longer holds up the rest of the page.
- Search and filter a large event log without stalling the service: filtering by source, or asking for a few rows, could take minutes.

## 3.0.0rc1 (2026-12-21)

This release candidate is for testing. [2.0.0](https://github.com/JiahaoZhang-Public/computedeck/releases/tag/v2.0.0) remains the stable release. Back up the data directory before upgrading. Check each plugin's package and runtime requirements for 3.0 support. The first-look and seven-day field trials are still open.

- Return keyboard focus to the service status button when Escape closes its panel, even while the command palette is loading in WebKit.
- Give light and dark mode a neutral canvas, grey selections and blue links, focus rings and GPU meters. The stack mark uses cyan and blue in both modes.
- Scan Recent activity by job, source or node, status and time. Expand a batch without shifting the other columns. Narrow panels use two lines, and observed times stay labelled.
- Use native Mac fonts throughout the interface. The sidebar shows the full remote service name below its connection status.
- Use a read-only viewer to inspect the current snapshot and save local views. Refresh reads existing observations without triggering collection. Plugins can use the optional `readOnly` flag.
- Follow an experiment in Jobs using a saved filter, a login-specific name prefix or selected jobs. Pin the view to Overview and open counts to inspect individual failures.
- See which work was last observed when collection falls behind. Trace the collection path and retry a lost connection without closing the inspector.
- Compare a job with its observed time limit. Return to the original job and filters after editing the request. The existing Slurm listing now reads `TimeLimit`.
- Pin frequently used tools, follow headline figures to their lists and navigate horizontally scrolling usage tables from the keyboard.
- Show Slurm's estimated start time beside queue position and fair-share for jobs waiting on Priority or Resources. The estimate remains visible when the cluster hides other users' jobs. It never counts as an actual start.
- Use the login node's current UTC offset for `squeue` times that lack one. If the offset is unavailable, those times remain unknown. The listing keeps its original command prefix for SSH connection reuse.

## 2.0.0 (2026-12-16)

- A new way to move through the interface, on the same service. The configuration format, command line, saved data and plugin interfaces (`PLUGIN_API = 1`, `WEB_API = 1`) of 1.0 carry over unchanged, and the HTTP API only gains opt-in fields. A plugin that declares an upper bound below 2.0, such as `requires=">=0.3,<2"`, must widen it (for example to `<3`) before it loads.
- Make the main information lead. Lists and tables sit on cards above a quieter canvas, headline figures are larger, column labels and the cells that only describe a row are quieter than its name and numbers, and the smallest text is one size larger throughout. On wide screens the Overview is a two-column dashboard: what needs attention and the current jobs, with clusters and recent activity beside them.
- Open anything from one field. Press **⌘K** (**Ctrl K**) or the search button in the top bar and type part of a page, job, machine, source, cluster or action; recent choices come first. Actions include refreshing, adding a source, switching theme, language and density, and copying a link to the current view.
- Move around from the keyboard: **G** then a letter goes to a page, **/** focuses the page's search, **R** collects now, **[** collapses the sidebar, **J** and **K** step through a list, and **?** lists every shortcut. Shortcuts made of a single key can be switched off in that list or in Settings; **⌘K** always works. A search field's hint is now **/**, and **⌘K** no longer focuses it.
- Collapse the sidebar to a rail of icons with the button beside the page title; the choice is remembered on the device. The sidebar names its sections: Compute, Manage and Tools.
- Reach the main pages with a thumb on a phone: Overview, Jobs, Where to run and Activity sit in a bar at the bottom, with **More** for everything else.
- Sort Jobs, Cloud and machines, cluster nodes and Sources from their column headers. The order is kept in the page link (`sort`, `nsort`) and unknown values always sort last.
- Use a violet accent for primary actions, links, the current page and the selected row. The dark theme is deeper, with a faint violet tint.
- Draw focus, selection and controls one way. Every focus ring is the accent; the chosen filter, the palette's active row and switches that are on use the accent like the current page and the selected row; buttons share one shape and a quiet edge, and only fields keep the strong one. A heading that takes focus after you move with the keyboard no longer shows a ring. Text is tinted like the surfaces, with a clearer step between secondary and tertiary text in the light theme, and the light accent is the same violet as the dark one.
- Keep the search and the health mark in one place in the top bar: a page's own actions now sit before them. On a wide window the health mark says what its number counts.
- Close the palette on a phone with **Cancel** or by going back. The other language is found by its name in either language (for example `chinese` or `中文`), and a language file that cannot load after an update offers a reload.
- Use **J** and **K** on every list whose rows open something, including Sources. After **G** and a letter, focus moves to the new page's heading. Sorting by state lists trouble first in any language.
- Fit a phone better: a figure that opens its sources stays in its line and column, a tap no longer leaves a row highlighted, the search shares its row with one filter, long sums of money fit their cards, and the tab bar's **More** is the one way into the drawer.
- Show keys as key caps, list the shortcuts in two columns, start bars that are compared from one edge, and give panes, sheets and the palette a short movement from where they open (off when the system asks for reduced motion). Toasts follow the theme instead of inverting it. A theme chosen in another tab is followed at once.
- Lead a cluster's card with its free GPUs ("20 GPUs free", then "12 of 32 allocated"), and read a node's state in plain words with the same shapes as every other state: Idle, Partly used, Full, Down, Not responding, Not taking jobs, Maintenance or Reserved. The scheduler's own word stays in the tooltip and still matches the search; sorting nodes by state lists trouble first.
- Answer first on Where to run: the best estimate leads with the cluster and its verdict, then names the login and QoS to use ("login bob · QoS long"). Its reason is one plain sentence with both values, and it no longer cites a figure on which the other option is ahead when that option's access was never checked.
- Say what a waiting job's typical wait rests on ("from 12 past jobs") and mark a job that has waited past it **Longer than usual**; with too few past jobs it says so in place of a dash. A queue position of one reads "Up to 1 job ahead".
- Put the command that inspects a failed job directly under what went wrong. **Find another place** is offered for a queued job and for a job the scheduler ended (memory, time limit, node, preemption), not for a program's own exit. Exit codes read "exit 1" or "signal 9" with the scheduler's code in the tooltip; a job the scheduler ended keeps the scheduler's code.
- Summarize a job array by state in the job list's own words, and step from one of its elements back to the array.
- Read one cause as one row among failed jobs: failures of the same job name or array on a cluster that ended with the same result and exit code fold into one row with their count ("train-sweep × 59"), the latest end and, in its tooltip, the period they cover. Opening the row lists each job by its scheduler id; a link to a job inside a folded row opens the row and marks the job.
- Show under each kind of source what it reads when adding one, mark every example in a field as an example ("e.g. cluster-a"), and show that the SSH alias field has suggestions before it is used. Routes say in one line what they are.
- Start Settings with Appearance, one preference a row with its control on the right. The service's own lines say what they mean: "Off · collects only on Refresh", "SSH aliases in ~/.ssh/config: Not added".
- Show a quiet dash with the reason beneath it where Usage has no figure, instead of the reason at headline size.
- Move along a row of filter tabs with the arrow keys, Home and End.
- In forced-colours mode, underline a time or a partial figure with a solid line instead of a dotted one, which browsers draw differently from one load to the next.
- See who used the GPU time on Usage. **GPU-hours by login** ranks every login for the chosen range, with its estimated spend where a price was observed, and **Account** switches to scheduler accounts when a scheduler reports them (`by=account` in the link). Both start with the first sample collected after upgrading: earlier history holds cluster totals only, so a range that reaches further back reads as a lower bound ("≥ n") or **Not recorded**, never as a split that was not measured. `GET /api/history?breakdown=1` returns the same figures; other responses and saved history are unchanged.
- Put the Usage range control in the heading of the **Over time** panel, which it changes as a whole, and the today and seven-day spend totals above that panel, where they keep their own periods.
- Let plugins add actions to the command palette: `commands` in a web plugin's registration lists them while the plugin is on. The field is additive; `WEB_API` stays 1 and earlier versions ignore it.
- Say what to do about a failing source. The health panel and a source's details show the error itself, with the remote's own words one click away, and one next step under it: the `ssh` command to run once in a terminal (through the source's route when it has one), the variable, keychain entry or file an unreadable key belongs in, that an HTTP 401 or 403 means the key was refused and a 429 will be retried, or a link to the source's settings, the routes or the Toolbox when the fix is there. Errors without a known fix keep **Test connection** as the way to find out. No API change.

## 1.0.0 (2026-11-26)

- First stable release. The configuration format, command line, HTTP API, saved data and plugin interfaces (`PLUGIN_API = 1`, `WEB_API = 1`) of 0.8 carry over unchanged. A plugin that declares an upper bound below 1.0, such as `requires=">=0.3,<0.9"`, must widen it (for example to `<2`) before it loads.
- Give the interface one visual language: a 52-pixel header with the page title, tables with a tinted header band and dark column labels, larger section headings, separate cards for the headline figures, pill filters with their counts under the title, one chevron for every disclosure, 32-pixel controls on one radius and a single highlighted card for the answer a page leads with. Headings, buttons and filters use a medium weight. The dark theme is lighter, with a darker sidebar. Text prefers Inter and IBM Plex Mono when they are installed and otherwise uses the system fonts as before.
- Switch between light, dark and the system theme from the sidebar; Settings keeps the same choice. The sidebar also names the service the page shows.
- List every source in one table on Sources: each login, API account and machine is a row with its type, connection, route, last success and state, in place of one table per cluster or cloud. **Add login** and **Remove** are in the menu of a source's details, and a failing source says to use **Test connection** to see which step fails. Routes follow the table, and **Add source** stays visible while example data is on.
- Ask for the request first on Where to run, with recent jobs as shortcuts under it; a shortcut marks itself as chosen, leaves a run time you typed, and clears when pressed again. Options are listed by the estimate each row shows, so one whose access was not checked no longer sits above options with an estimate.
- Show the flags with the estimate on Where to run. The best estimate lists the flags it copies, any flag it could not confirm and, when your own finished jobs allow, the typical wait. Each option has one copy icon; opening an option shows its flags and one line of why, with the queue detail and the seven factors under **Why this estimate**. On a narrow screen an option is three lines: where, the estimate and the numbers.
- Copy over plain HTTP from another computer, where browsers offer pages no clipboard access: copying falls back to a selection.
- Keep a form open when Escape only dismisses a field's suggestions; the dialog and what was typed stay.
- Answer instead of greying out in example mode: a change that example data refuses says so and offers to turn example data off, in a source's details as well as in the top bar.
- List what needs a look first in the health panel, worst first, and fold sources that are fine into one line. Its count links to the Needs attention list, a source being collected counts as fine, and the next attempt is shown only when it is overdue or backing off.
- Name example data once, in a label beside the page title with a cross that leaves it, instead of a line across every page.
- Start with **Connect your first source** and one sentence on what ComputeDeck shows, before anything is connected, and offer example data as a button.
- Write every duration the same way: a job's run time and wait read **1 d 6 h**, **12 h 42 min** or **2 h** in lists, details and Activity, and minutes are **min** everywhere.
- Make an Activity row one sentence and one time. Where it happened is in the row's details, a known end time reads like any other time, and only a time that was not observed exactly keeps its words. The Jobs page lists job activity only, and that list follows the page's cluster filter and search.
- Remove the Needs attention figure from the Overview's headline figures; the list sits directly under them and the top bar carries the count.
- Shorten search fields to **Search**, with what they search as their tooltip. Escape clears a search, or closes an open pane first and leaves the search as it is.
- Keep facts whole on a phone: a line of facts wraps instead of being cut short, a fact that does not apply to a row is left out rather than shown as a dash, filters wrap onto further lines, and a figure stays on one line.
- Open every partial figure on Usage: a spend total for a period that was not observed in full opens how much was, and the GPUs that are not counted are named in words.
- Show a dash on Cloud for a machine without a utilisation reading, and stop cutting SSH aliases short on wide screens. Cluster cards say what their figure counts.
- Put the Usage range control beside the daily tables it changes, under the today and seven-day totals that keep their own periods, and move the chart's range caption and legend into **How to read this chart**.
- Name each page in the browser tab.

## 0.8.0 (2026-11-18)

- Run ComputeDeck on your own laptop even when some sources are only reachable from another machine. Add routes with **Add route** in the Routes panel of the Sources page (or as `[[node]]` in a configuration file) and set each source's **Route**; every other source still connects directly from this computer. The panel draws each route as a path, such as *This computer → Lab gateway → Cluster B*, with its kind and status, and a routed login names its route in the **Route** column.
- Add jump hosts (`mode = "jump"`): a source's SSH connections pass through that machine, as with `ssh -J`, with this computer's keys, SSH configuration and credentials. Nothing is installed there and collection runs here. The route carries collection, connection checks, SSH checks of machines and the job logs that notifications read, and replaces the target alias's own `ProxyJump` or `ProxyCommand`. The hop is as strict as any other connection: no prompts, verified host keys, no forwarding. Jump hosts carry clusters and SSH machines; a source that does not connect over SSH is refused, with a hint to use a collection machine.
- Keep collection machines (`mode = "collect"`) for sources that need another machine's keys, credentials, VPN or software. Existing collection machines and `[[node]]` entries without a `mode` keep working unchanged as collection machines. A route's kind cannot be changed while sources use it.
- Name the failing hop when a routed source fails. A connection check for a jump-routed source starts with **Reach {name} from this computer**; an unreachable jump host is reported as such with OpenSSH's own message, and failures beyond it keep their usual SSH message and name the jump host they went through. Successful collections make no extra connection.
- Suggest host aliases from your `~/.ssh/config` when you add a source or a route.
- Adopt an existing server's sources from your laptop with `computedeck import --from <ssh-alias> [--route collect|jump|direct] [--command <path>]`. It runs `computedeck export` there over SSH; by default the server becomes a collection machine for every source, `jump` routes SSH sources through it, and `direct` connects them all from the laptop. It first lists what it would create, including any credential on this computer a source would read and any existing source it would replace, and asks before applying; `--yes` skips the question. The server's settings, hand-added machines and own routes stay behind, and the command reminds you to stop the old service. Importing from a file is unchanged.
- Print the installed version with `computedeck --version`.
- Make main pages show what something is and its state, and leave the why to its details. A row is one line and a cell holds one value; nothing is cut off with an ellipsis. A queued or failed job shows a short reason such as **Resources** or **User limit**; the scheduler's wording, its code and the next step are in the job's details. Sources lists each login with its host, route, last success and state; what it can read, the error and the connection actions are in the source's details.
- Open a partial total such as **≥ 27** to see which sources were not counted. Partial totals still show `≥` and unknown is never shown as zero, without lines of caveats beside the number.
- Dismiss a Needs attention item with one click; it stays hidden until it changes, and **Dismissed** brings it back. Snoozing moves to the item's details. The indicator in the top bar shows how many items still need attention and returns to the collection age when none do; a service that cannot be reached still shows. Example data lets you try this without changing anything.
- Give every page the same shape: its title, tabs directly under it, one row with search and filters, then the list on the page with a detail pane beside it. Navigation, buttons and tabs are black on white (white on black in dark mode), and colour is kept for status and charts. Plugin colour names keep working.
- Where to run lists the options that can take the request and folds the rest under one line.
- Give the interface a calmer, more consistent look: new colour and type scales in light, dark and higher-contrast modes, checked against WCAG 2.2 AA; status shown by shape as well as colour; unknown values shown as a dash with their reason; consistent ages, durations, copy feedback and persistent group colours.
- Open details, forms and diagnoses in panels beside the list on wide screens and as sheets on phones. Escape and Back close them and return focus; menus, confirmations and notices work from the keyboard, and `j` / `k` step through rows.
- Redraw the Usage trend as stacked charts that can be pinned with a keyboard, mouse or touch, with gaps and partial coverage marked and a table of the same figures.
- Update live data without redrawing unchanged rows, keep focus while rows change, and announce job state changes to screen readers. Load pages and the selected language on first use, so the first download is smaller.
- Keep existing links working, including older page addresses and their filters. Plugin pages keep their styling and the WEB_API 1 components keep their behaviour; the outlines of compatibility status pills changed slightly.
- Build the wheel and sdist with the web app included, check that both install and serve the app in a clean environment, and attach them to a draft GitHub release for each version tag. Installing from the sdist needs no Node.js. PyPI publishing is prepared but not enabled.
- Rewrite the README around what ComputeDeck does and the three ways to run it, and add an install guide, a routes guide and a security policy.

## 0.7.0 (2026-10-24)

- Fix final-review issues: size copied Slurm flags within the proven partition; allow example-mode copying; wrap copy notes and show explanation factors across the row. Improve preset tap targets, accessible control names and Cloud sampling labels.
- Treat busy GPU utilization as evidence of use even when processes are invisible. Keep legacy plugin start-time text readable, treating ambiguous instance starts as unknown. Round partial spend down consistently and never guess a currency for low-use costs.
- Collapse consecutive unrecorded days in usage history, clarify shared-host scope, and keep unknown-currency sources out of currency-specific bars. Preserve timeout duration in notification attention through retries.

- Count only scheduler nodes that can take work now as usable or free. Show resting power-saving and PBS provisioning nodes as “Available on demand”, separately from unavailable capacity. Keep active allocations visible, and explain Slurm nodes without a partition.
- Make Where to run more cautious when your scheduler reports personal limits despite apparent room. Merge duplicate logins for the same account, retain separate users, and keep CPU-only jobs from consuming model-specific GPU headroom.
- Expand “Why this estimate” on every resource option to see seven factors, their effects, source logins and data ages. Explain the first ranking difference from the next option, or say when options tie; unknown evidence stays unknown.
- Show per-GPU availability, memory, utilization and owners on SSH machines, with no PIDs in the interface. Offer current free GPUs in a separate Machines panel with copy-only NVIDIA setup. GPUs with significant memory use now count as in use even with an empty process list; unreadable evidence stays unknown, never free.
- Reuse recent jobs as resource presets, find alternatives from pending or failed jobs, and copy Slurm submit flags or script headers. Use the selected QoS, current node model spelling and your own job evidence for partition and account flags; explain unconfirmed flags separately. Copying never submits a job.
- Show running-since and cost-so-far estimates, distinguishing provider start times from ComputeDeck observation windows. Freeze stale estimates at the last successful collection. Keep currencies separate, name missing prices and show incomplete hourly totals as “≥”. GPUhub prices remain unknown for multi-GPU containers or unknown GPU counts because the price unit is ambiguous.
- Make Usage & cost the home of trends, current GPU use and hourly spend by group. Add daily GPU-hours and spend, today and seven-day estimates, and 24-hour / seven-day / 30-day ranges. Mark partial-day spans, missing observations and unknown measurements; pre-upgrade history stays “Not recorded”. Costs are estimates, not bills.
- Detect sustained low GPU use from at least three measured readings over a configurable window, checking per-GPU maxima where available and gaps between readings. Show acknowledgeable hints, Cloud filters and provider console links; include covered-duration cost only when priced. No instances are stopped and no automatic provider SSH checks are added.
- Explain Slurm Priority and Resources waits with per-partition queue estimates and account fair-share when available. Hidden or unreadable queues stay unknown; only counts are retained, never other users' job ids.
- Show typical waits from your own Slurm or PBS accounting jobs over the last 30 days, grouped by login, queue/QoS, partition and GPU count. Show a 25th–75th percentile range only with at least eight matching samples, labelled “not a prediction”. Explain missing GPU counts, insufficient history and unsupported or unavailable accounting. History builds from normal collections without a backfill or ranking changes.
- Recognize SSH machines that are also scheduler nodes using a unique session IP match corroborated by the probed hostname. Label the shared host and count its GPUs with the cluster in summaries and new history; keep hardware checks and separate prices. Missing or ambiguous identity stays unmatched, with no extra connections or DNS lookups.
- Keep plugin API, web API, database schema versions and route IDs unchanged. Add optional measurement, cost, queue, wait-history and host-identity fields, opt-in usage rollups, and low-use settings. Existing event subscriptions are unchanged.

## 0.6.0 (2026-10-22)

- Collapse QoS lists by default and show their entry counts. Keep cluster account columns readable when expanded, with queue labels wrapping within their column and cards on narrow screens.
- Browse a searchable Activity page with failed, job, source, gap, your-change and plugin filters, cluster or platform scope, and 24-hour, 7-day or 30-day history. Load older rows, expand recorded facts and open job snapshots; new arrivals wait behind a button instead of moving the list.
- See recent activity on Overview and mark it seen in this browser. This summary replaces the "Failed in the last 24 hours" table; failed attempts remain under Jobs › Failed. Failures and connection problems come first; read state stays separate for each viewer.
- Report one ending per job attempt, using the scheduler's outcome and end time when available. Include short jobs found only in accounting, label unknown outcomes and observation times, and recover failures after accounting outages without duplicate notifications. The first collection after upgrading establishes a silent baseline.
- Group Slurm, PBS and LSF job arrays into one row with state counts and GPU totals. Open an array to inspect its elements; job totals still count individual elements.
- Combine matching array and catch-up notifications into one digest per rule and event type, while unrelated failures keep their own messages. Filter notifications by job outcome, preserve existing rules, show grouped or suppressed deliveries and avoid resending them after a restart.
- Explain job failures with scheduler-reported causes, clearly labelled likely causes and their evidence. Show run time against the limit and log paths when known, and offer inspection commands to copy without running them.
- Show gaps in source observations and periods when ComputeDeck was stopped or the computer was asleep. Record source, machine, tool and import changes in Activity using changed field names, never setting values.
- Acknowledge Needs attention items until they change, or snooze them for an hour or until the service host's next midnight. Muted items remain available to unmute; changed causes and severity reopen them, and service health stays visible.
- Show recorded notification delivery outcomes beside Activity rows and warn about failing channels in Needs attention. Refresh the Notifications log automatically while its page is visible.
- Preserve hand-added machines' SSH checks across edits and imports when the connection is unchanged. Give specific connection-failure guidance, retry transient timeouts and closed connections once, and keep machine checks separate from collection concurrency.
- Avoid duplicate refreshes when returning to the app and stop fast polling when the requested collections finish. Offer Add source in the health panel once an authenticated, loaded dashboard confirms there are no sources.
- Preserve pre-upgrade Activity history and catch-up endings, recover short failures reported late, and retain Kubernetes container-failure notifications. Keep `sdk.EVENT_TYPES` at its 0.5 set and interpret old Notify rules without rewriting them. Mixed digests and expanded Activity groups prioritize failures; long outages explain unchecked accounting history.
- Make observation times visible on touch screens, announce attention actions and retain keyboard focus, improve phone controls and numeric table layout, and keep example array failures consistent across views.
- Keep plugin API, web API and database schema versions unchanged. New event types require explicit subscriptions; existing plugin handlers keep receiving legacy job endings. Event filters, grouped reads, change history and notification delivery status are opt-in API additions.

## 0.5.1 (2026-10-20)

- Recognize both `gres:gpu` and `gres/gpu` in Slurm job requests, including typed GPUs and per-node counts when GPU accounting is unavailable. Missing resource information remains unknown.

## 0.5.0 (2026-10-20)

- Show connection-check progress as each step runs, with specific guidance for authentication, host identity, network and port failures. Closing the check cancels its request. Existing JSON diagnostics remain available.
- Keep connection and credential-reference edits open until a fresh collection result arrives; saving settings and resolving a credential are not treated as proof of successful collection.
- Explain common Slurm wait reasons and terminal job failures while retaining the original scheduler reason. Show submitted and started times where available; unknown scheduler timezones stay explicit, and pending start estimates are not shown as actual starts.
- Show observed waiting time without extending stale samples to the present. Normal queued and starting states use an informational tone.
- Turn resource, job, failure, source and usage tables into labeled cards when space is limited, keeping status, prices and connection details visible.
- Preserve group/search/state filters, chart ranges, tool tabs and planner inputs in the URL. Job, failed-attempt and machine details support direct links, browser navigation and live updates; missing items are explained.
- Keep plugin API, web API and database versions unchanged. Existing rows without the new job times continue to display unknown values.

## 0.4.0 (unreleased)

- Use the same GPU, job and utilization figures across Overview, Usage, cluster views and history. Partial totals name the machines or logins that could not be measured; machines with monitoring off are excluded.
- Count running instances reported by a cloud provider as GPUs in use, including RunPod pods. SSH checks measure utilization without changing the provider's allocation.
- Keep an instance's last SSH check across provider updates until its connection changes or the instance is released. Hand-added machines count measured GPUs with compute processes while their checks are current; failed, old or unavailable readings stay unknown.
- Show usable GPU capacity separately from unavailable GPUs. A cluster with every node down reads “0 usable”; unknown node states preserve a lower bound instead of appearing free.
- Show collection age and service health on every page. Age follows the oldest enabled source, so it may look older after upgrading. Open the health panel for failures, retries and collection progress; Refresh remains available during background collection.
- Use one Needs attention list and count for collection failures, stale data, cluster faults, lost capabilities, failed SSH checks and service or plugin errors. Missing capabilities that have never worked and unchecked connections no longer count as faults. Source items open connection diagnosis. A first collection failure appears as a warning.
- Clarify the interface with “Clusters & clouds” and “Cloud and machines”, a bilingual glossary and job-detail labels appropriate to Slurm, PBS, LSF or Kubernetes.
- Make example data read-only across tools and plugin requests, while still allowing sign-in. Keep example mode in the URL and show a neutral banner on every page. Examples now include failed and stale logins, a rate-limited cloud account, a timed-out job and an all-down cluster.
- Pause browser requests while the tab is hidden, send a small response when the dashboard is unchanged and follow Refresh, SSH checks and newly added resources more quickly. Service health checks do less work; example timestamps advance once per minute.
- Account for your eligible queued GPU demand in Where to run, with a “Likely to wait for your queue” estimate when it uses the available room. Held, dependency, delayed-start and array-throttled jobs are excluded; unknown counts stay unknown. Kubernetes quota usage is not counted twice.
- Show options with unchecked access in the main planning table, with one note per login. Within each verdict, rank by whether the request fits one node, room after your queue, free GPUs and verified access. Show the first row as the best estimate only when it is likely or possible.
- Put Needs attention, current jobs and recent failures before Clusters & clouds and the history chart on Overview. Plugin overview cards appear beside the chart at the bottom.
- Preserve existing history points. The corrected allocation and monitoring rules can cause a step in the chart after upgrading. Repointing a source clears its old capability history; switching it off or on preserves that history and clears collection errors and retry counts.

## 0.3.0 (unreleased)

- Verify Slurm QoS association access and separate unknown or unassociated planner choices.
- Distinguish optional capabilities from source failures; surface unavailable and degraded clusters.
- Count an SSH GPU as in use when it has compute processes; preserve unknown process visibility.
- Rotate service logs and restrict data-directory and log permissions at startup.
- Provide isolated plugin files, JSON state, SQLite transactions and strict SSH execution in the SDK.
- Add shared CLI and web connection diagnostics with repair guidance and credential redaction.
- Recognize the official plugin marketplace and show its copyable add command.
