# Plugins

ComputeDeck can be extended without changing it. A plugin is an ordinary Python package
that the service finds through entry points. It can add:

- **tools**: API routes, background work, settings and reactions to events, listed in the
  Add-ons page where their owner switches them on or off;
- **drivers**: new kinds of data source (schedulers, clouds, machines);
- **notification channels** for the Notifications tool;
- **web pages**: a prebuilt bundle the web app loads at run time.

Plugins are shared through **marketplaces**: catalogs that list plugins with pinned
sources. Everything below that a plugin imports comes from `computedeck.sdk`, the stable
surface; other modules may change between releases.

A plugin runs inside the service with the permissions of the user who runs it. Install
only plugins you trust, and say plainly in your plugin what it does.

## Compatibility with 0.7.0

`PLUGIN_API = 1`, `WEB_API = 1`, `SCHEMA_VERSION = 2` and existing route IDs stay
unchanged. The `instance_samples` and `job_wait_samples` tables join the existing
`attention_state` table through `CREATE TABLE IF NOT EXISTS`; no schema-version
migration is required. Event filters, grouping, change history and delivery status
remain opt-in; the default `GET /api/events` response remains a plain list.

Plugins tested across 0.3–0.7 can declare `requires=">=0.3,<0.8"`; widen matching pip
dependencies and marketplace entries too, after testing against 0.7. Features
introduced in 0.4 still require at least 0.4. Plugins relying on 0.7 fields should
require `>=0.7,<0.8` or handle their absence on older cores; the same rule applies
to 0.6 fields with a minimum of 0.6. An existing `<0.7` bound excludes 0.7 even
though its API version is unchanged.

ComputeDeck 1.0 keeps `PLUGIN_API = 1` and `WEB_API = 1`. A plugin whose upper bound is
below 1.0, such as `requires=">=0.3,<0.9"`, does not load on 1.0 until the bound is
widened (for example `requires=">=0.3,<2"`, with the matching pip dependency and
marketplace entry), after testing against 1.0.

ComputeDeck 2.0 also keeps `PLUGIN_API = 1` and `WEB_API = 1`: it changes the interface, not
the contracts. A plugin whose upper bound is below 2.0, such as `requires=">=0.3,<2"`,
does not load on 2.0 until the bound is widened (for example `requires=">=0.3,<3"`, with
the matching pip dependency and marketplace entry), after testing against 2.0. A plugin
made with `computedeck plugin new` on 2.0 is given `<3`.

The 3.0 viewer passes an optional `readOnly` flag to web plugins. Older hosts
omit it. When true, show existing observations, disable management controls
and skip probes and automatic updates that start work. For example, read a
saved queue estimate without submitting another request. Check Python
package requirements, runtime `requires` and catalog entries together when
testing a new core version. The viewer flag does not grant or revoke API access.

Pending Slurm jobs can include an optional `expected_start_at` estimate. Plugins
should allow for older rows that omit the field. The plugin API version stays the same.

ComputeDeck 4.0 keeps `PLUGIN_API = 1`, `WEB_API = 1` and the database schema. A plugin whose
upper bound is below 4.0, such as `requires=">=0.3,<4"`, does not load on 4.0 until the bound
is widened (for example to `<5`, with the matching pip dependency and marketplace entry), after
testing against 4.0. A channel kind can say with `available` whether this computer can send it.

The 0.7 additions are optional per-GPU readings, run-start and spend fields,
[usage rollups](#observed-usage-rollups-07),
[low-use hints and settings](#low-gpu-use-additions-07), Slurm queue estimates,
[own-job wait history](#own-job-wait-history-07) and
[machine/node identity](#machinenode-identity-07-additive). Consumers should accept
missing fields on older snapshots and the new `on_demand` node-health value.
Existing counts follow the corrected measurement rules: resting on-demand nodes
are not free, SSH GPU use includes significant memory use, and matched machines
are counted with their scheduler node. See [Dashboard summaries](#dashboard-summaries)
and [Reading the numbers](metrics.md). No new event type or subscription rule is
introduced by 0.7; `instance_low_use` is an attention condition, not a plugin event.

New event types reach only handlers that name them. A handler that does not subscribe
to `job.finished` continues to receive one legacy `job.failed` or `job.ended` per ending;
wildcard handlers and subscriptions using `sdk.EVENT_TYPES` retain the five 0.5 types.
`EVENT_TYPES` stays frozen at that set; subscribe to `"job.finished"` by name to opt in.
Gap events also require named subscriptions.
`change.*` events are never delivered to plugins. See [Events](#events) for the full
contract and [Notification delivery status](#notification-delivery-status) for the
optional delivery fields.

Notify interprets stored 0.5 rules at read time without rewriting them, so a downgrade
keeps those rules usable until the user edits them in 0.6. Kubernetes container failures
still produce legacy `job.failed` events while a pod is running or when it later succeeds;
these describe a failed container run, separately from the pod's terminal outcome.
If a departure reuses the same failure already reported while the job was present,
`job.finished` carries `data.failure_announced: true`. Its failure outcome remains
visible in History, but API-1 handlers receive `job.ended` for this departure and
Notify rules with outcome filters do not match the failure again. Rules matching all
outcomes can still receive the departure. A different failure end time is a new failure.
Mapped Slurm, PBS and LSF legacy events keep scheduler-local naive `data.job.end`, while
`data.ended_at` retains the offset. The job payload for a known ending is the accounting
record, rather than the last queue sample; absent utilization fields remain unknown.

## Quick start

While packages are unreleased, follow the [local plugin development guide](https://github.com/JiahaoZhang-Public/computedeck-plugins/blob/main/CONTRIBUTING.md#create-a-plugin)
to use an adjacent core checkout. After release, the scaffold can resolve its core dependency from PyPI:

```bash
computedeck plugin new lab-alerts --web     # add --driver for a data source
cd computedeck-lab-alerts
uv sync && uv run pytest
npm --prefix web install && npm --prefix web run build   # only with --web
uv run computedeck plugin validate .
```

Try it against your own ComputeDeck by installing it into the same environment
(`uv pip install -e .`), restarting the service and switching it on in Add-ons.

## The plugin object

```python
from computedeck.sdk import Plugin, PluginContext, SettingField

plugin = Plugin(
    id="lab-alerts",  # lowercase, digits and dashes; also the route prefix
    setup=setup,  # called once at startup, see below
    name={"en": "Lab alerts", "zh-CN": "实验室提醒"},
    description={"en": "One line on what it does."},
    permissions=({"en": "posts failed jobs to the lab chat"},),
    settings=(SettingField(key="room", label={"en": "Chat room"}, required=True),),
    default_enabled=False,  # start off until the owner turns it on
    requires=">=0.3,<0.8",  # ComputeDeck versions it supports
    api=1,  # the plugin API it was written for
    page="lab-alerts",  # the page its web bundle adds, if any
    web=Path(__file__).parent / "web",  # the built web bundle, if any
    author="Example Lab",
    homepage="https://example.com/lab-alerts",
)
```

Register it in `pyproject.toml`:

```toml
[project.entry-points."computedeck.plugins"]
lab-alerts = "computedeck_lab_alerts:plugin"
```

`name`, `description` and `permissions` are shown in Add-ons before anyone switches the
plugin on, in English and, when given, Chinese. Write permissions as what the plugin will
do ("reads job logs over SSH", "posts to the webhook you set"); they inform people, they
are not enforced.

A plugin that needs a newer plugin API or another ComputeDeck version is listed in the
Add-ons with the reason and not set up. The service's `policy.toml` can block plugins.

The entry-point name must equal `Plugin.id`. Before importing code, policy checks the
entry-point name, the distribution package name and, for a plugin installed from a
marketplace, its catalog name and marketplace. Importing one entry point runs its
package's code, so blocking any plugin or driver of a package blocks all of them (the
tools shipped with ComputeDeck are blocked one by one). A different runtime `Plugin.id`
can only be checked after import; installed plugins run trusted Python code, without a
sandbox.

## setup(ctx)

`setup` runs at service start even while the plugin is off, so it should only register
what follows. Nothing it registers runs or resolves until the plugin is switched on.

| | |
|---|---|
| `ctx.router` | A FastAPI router served at `/api/plugins/<id>/…`. Requests need the access token like every API call, and the routes answer 404 while the plugin is off. |
| `ctx.settings()` | The declared settings with saved values. Kinds: `text`, `textarea`, `number`, `boolean`, `select`, `credential` (a reference such as `env:NAME`, never a secret; what a reader pastes goes to the system keychain first). |
| `ctx.validate_settings(fn)` | Check settings beyond their kinds; raise `ValueError("message_code")`. |
| `ctx.on_event(handler, types)` | Receive events while on (see below). |
| `ctx.background(loop)` | A coroutine run while the plugin is on; restarted after a crash, stopped when switched off. |
| `ctx.on_startup(fn)`, `ctx.on_shutdown(fn)` | Prepare and release resources, e.g. tables in `ctx.store.db`. Startup runs once, when the plugin is first on (at service start or when switched on); shutdown runs at service stop if startup ran. |
| `ctx.health` | A function returning a small dict, shown in Add-ons and `/api/health` while the plugin is on. Also called synchronously on every `/api/dashboard` request, so it must be cheap. Exceptions and non-dict results are reported as plugin health errors. |
| `ctx.credential_scheme(name, resolver)` | Add a credential reference scheme, e.g. `vault:path`. While the plugin is off, its references fail with a message saying so. |
| `ctx.runtime.cluster_lock(id)`, `ctx.runtime.semaphore` | Share the collector's connection budget when you reach clusters: take the cluster's lock first, then the semaphore. The other order can hold a place while waiting for a slow cluster, or deadlock with a collection. |
| `ctx.data_dir` | Private files in `plugins/<id>/` below the service data directory (mode 700). |
| `ctx.get_state(key, default)`, `ctx.set_state(key, value)` | Persistent JSON values scoped to this plugin. |
| `ctx.database()` | A context manager for a standard SQLite transaction in this plugin's database. |
| `ctx.sources()`, `ctx.source(id)` | Read configured sources without importing core internals. |

### Events

Events are recorded between collections, stored, and delivered in order to each plugin
that is on, from where it left off; a short restart loses nothing. Switching a plugin on
starts it with events from then on, and so does starting the service with a plugin its
previous run did not load (newly installed, reinstalled, or no longer blocked): it never
receives the backlog of an earlier installation.

| Type | When | `data` |
|---|---|---|
| `job.started` | a job is first seen running or changes to running | `job`, `started_at`, `observed_at`, optional `since` |
| `job.finished` | one reconciled ending, including jobs seen only in history | `job`, `outcome`, `state`, `exit_code`, `submitted_at`, `started_at`, `ended_at`, `observed_at`, `outcome_reason`, optional `since` |
| `job.ended` | legacy delivery of a non-failure ending | `job` (as last seen for unknown departures) |
| `job.failed` | legacy delivery of a failure ending | `job` with `exit_code`, `end` |
| `source.failed` | a source that worked could not be collected | `error` |
| `source.recovered` | a failing source was collected again | |
| `source.gap` | a job source was not observed long enough to risk missing history | `unobserved_from`, `unobserved_to`, `failures_checked_from` (or null) |
| `service.gap` | more than five minutes between service heartbeats | `from`, `to` |
| `machine.idle` | a machine with an hourly price begins to sit idle, or has run for a day while its GPU use cannot be read | `subject_id`, `name`, `hourly_cost`, `currency`, `idle_minutes` (null in the second case, which has `running_minutes`), `observed_at` |
| `cluster.down` | no GPU node of a cluster can take work | `observed_at` |
| `cost.limit` | today's spending in one currency passes the limit set for a day | `amount`, `limit`, `currency`, `partial`, `name`, `hourly_cost`, `observed_at` |

Every event has `id`, `type`, `at`, `source_id` and `data`. Collection source events include
`source_name`, `cluster_id`, `username` and `driver` in `data`; `service.gap` has no
source context and its `source_id` is null. The first collection of a new source records what
already exists without delivering it. The first successful collection after upgrading to
reconciled endings also records terminal history silently.

User actions use `events.CHANGE_TYPES`, separate from `TYPES` and `sdk.EVENT_TYPES`:
`change.source` (added, edited, enabled, disabled, removed), `change.node` and
`change.instance` (added, edited, removed), `change.tool` (on, off, settings), and
`change.import` (imported). They are never delivered to any plugin, even one subscribing
by name, and are not Notify rule types. `Store.recent_events()` excludes them by default.
`GET /api/events` returns them only with `include=changes`, including grouped and ID
lookups; filtering happens before `limit`. Changes remain individual rows under `group=1`.

Each source, collection-machine, hand-added-machine or add-on save/removal that changes data
records one event after saving. `data` contains `subject_id`, the subject's display `name`,
`action`, and `fields`: top-level field names only, never old/new values, credentials,
connection details or nested option keys. Adds list only explicitly supplied, non-null fields;
removals have an empty field list. Edits list only fields whose values changed;
saving unchanged data records nothing. A source enable/disable takes precedence
over edited when one save changes both. Tool settings always have an empty field list and
are recorded only when the saved settings differ; when a save also switches the tool on/off,
that switch is the action. Stored tool names use the plugin's English display name, falling
back to its ID; History uses the current localized name while the tool is installed.
Other changes have `source_id` null;
`change.source` retains its source ID after removal. These rows do not carry the collection
source context described above.

Removal events are recorded immediately after deleting the saved record, before updating
the SSH include file, so a file-write failure does not hide a completed deletion.

`config.apply` (also used by CLI import) records one `change.import` after a successful
import, with `data.counts = {sources, nodes, instances}` instead of individual records.
Language and server-name preferences are not logged. Rejected writes create no change row.
There is no merge window: a quick pause/resume keeps both actions. These events use the
existing 30-day retention and do not add a table or change an API version.

`job.finished` is stored once. Its `outcome` is `completed`, `cancelled`, `failed`, `timeout`,
`out_of_memory`, `node_fail`, `boot_fail`, `deadline`, `preempted`, or `unknown`. A departed
job waits until the next successful accounting collection when history has been available.
During an accounting outage it stays pending for up to 24 hours; a successful history
collection that still omits it, or expiry of that window, resolves it as unknown.
Sources that have never reported history resolve departures immediately as unknown. `outcome_reason` distinguishes `outcomes_unavailable`
(this connection cannot read accounting) from `outcome_not_reported` (history had not
reported this job by the observation) and `outside_lookback` (accounting could not cover
the full unobserved period). Late accounting does not deliver a second ending for an unknown one.

`at` uses the offset-bearing job end time (start time for `job.started`) when known;
otherwise it is the observation time. `data.observed_at` always records collection time.
Unknown job times are null. After a gap longer than two collection intervals plus 240 seconds
(allowing for a failed attempt and recovery, each bounded by the 120-second collection timeout),
all endings remain visible and eligible for delivery, including departures resolved in a
later collection. Notify groups catch-up messages. Job events found after that gap carry `data.since`, the
previous successful collection time; the collection window is `since` to `observed_at`,
not a claim that every job ended or started at recovery. Unknown departures preserve `data.job` as last seen;
`data.outcome` is `unknown`, and top-level `data.state` and `data.exit_code` are null.

**Named-type delivery:** new event types reach only handlers that explicitly name them
in `ctx.on_event(handler, types=[...])`. API-1 wildcard handlers retain the original set
of five types above. For a handler that does not name `job.finished`, failure outcomes
map to one `job.failed`, and all other outcomes to one `job.ended`. A handler that names
`job.finished` receives that event once, even if it also names the legacy types. Stored
legacy rows remain readable and deliverable; cursors still use event IDs. `PLUGIN_API`
and `WEB_API` remain 1.

`machine.idle` and `cluster.down` say that a state has begun. Notify records them while it
is on, looking once a minute, and records each again only after the state has ended. What was
already so when it was switched on, or when it first saw the machine or cluster, is not
recorded. Idle is measured as on the Overview ([low GPU use](configuration.md#low-gpu-use-hints));
a cluster is down when the Overview says so, and a login that does not answer, or old data,
neither begins nor ends that. `cluster.down` carries `source_name` (the cluster's name),
`cluster_id`, `username` and `driver`; `machine.idle` also has `source_name`, `cluster_id` and
`username`, and a null `source_id` for a hand-added machine. History lists `cluster.down`.
`machine.idle` appears in no list of events; `GET /api/events?id=` still returns it.

Notify records `cost.limit` only while the setting `cost_limits` has a limit and an enabled rule
asks for it: once a day for each currency, and again that day only when a raised limit is passed too (see
[a day that costs more than your limit](configuration.md#a-day-that-costs-more-than-your-limit)).
`amount` is what Cost shows for Today, and `partial` is true when prices or readings are missing,
so the real amount may be higher. `name` and `hourly_cost` are those of the running machine that
costs the most an hour in that currency, or null when none with a price runs. `source_id` is
null. History lists it.

The new types `job.finished`, `service.gap`, `source.gap`, `machine.idle`, `cluster.down` and
`cost.limit` are outside `sdk.EVENT_TYPES`.
Subscribe to new types by name. Wildcard handlers do not receive gap events, and
Notify refuses `service.gap` and `source.gap` as rule types. Gap events use the
observation time at the end of the gap for `at`.
`source.gap` describes the full span between successful observations, not job end times.
`failures_checked_from` uses the current successful history query's lookback. It is
null when the window is unknown or history could not be collected. A known window
does not guarantee that the scheduler retained every record.

For a known window, the gap threshold is
`max(window - 1 hour, interval + 15 minutes, 1 hour)`, allowing fixed scheduling
slack even for daily collections. Without history or with an unknown window, it is
`max(2 * interval, 1 hour)`. Only job sources produce source gaps.
The service records its heartbeat at most once a minute and reports a gap after more
than five minutes, on startup, a later scheduling tick, or before recording a successful
collection. Source gaps are suppressed when the most recent service gap starts no later
than one collection interval after the last successful observation, allowing another
75 seconds for heartbeat/tick granularity and 120 seconds for a collection in flight,
and the time from service resume to successful
collection is no longer than the source-gap threshold. This includes failed attempts
and retries shortly after waking up. When the accounting window is known, it must also
cover the whole unobserved period; otherwise the source gap remains visible to explain
unchecked history. When the window is unknown or history is unavailable, a covering
service gap suppresses the redundant source gap.
First collections have no source gap; repeated observations use the same deduplication
key. Lookbacks and the Failed tab's 24-hour meaning are unchanged.

`GET /api/events?id=<positive integer>` returns a list containing that exact visible
stored event, or an empty list when missing, expired or silent. With `demo=true` it
reads only example events. The optional id takes precedence over grouping and leaves
the default list response unchanged. The web uses it to restore `?event=<id>` job drawers.

Drivers may supply `Batch.finished` as terminal history, separate from `Batch.failures`
(the retained 24-hour failure list). Finished rows undergo the same row validation but
are not copied into snapshots. `lifecycle_ended` records add an optional normalized
`ended_at` to compare end instants across raw formats without changing event keys; old
records fall back to an offset-bearing `end`. Reconciliation retains only pending departures and recent
ending IDs/times in snapshot lists.

### Collection digests

Individual events remain stored and delivered to third-party handlers unchanged. Notify
combines matching array events of the same type and source in one collection into a
message per rule. Ordinary non-array jobs keep their own messages, including a failure
alongside a large array burst. Non-array catch-up events with `data.since` are combined
separately. Rules filter every child before grouping; silent events are excluded.
Collection identity uses `data.observed_at`, falling back to `at` for legacy rows, never
the job's end time.

The lowest-ID failure outcome leads when present; otherwise the lowest event ID leads.
The leader's template and optional log are used. A translated tail lists failure groups
and their IDs before other outcomes, and names the other jobs, grouped by array, name and outcome, with at most ten groups and
ten additional job IDs; omitted events are counted. Opt-in AI composition receives the
total count, this summary, and template facts for at most twenty siblings, rather than
full sibling records. Full siblings are used only in memory during composition. The
queued message and JSON webhook `event` contain only the leader event; the message body
carries the digest summary. Stored events are unchanged.

Notify records one `grouped` row per digest and rule, with `digest` and `event` (the
leader ID), `events` (the sibling IDs), and `count` (the total number of events including the leader).
This row is reserved with the queued message in one transaction. Channel `sent`/`failed`
records retain the total count including the leader. A suppressed digest gets one
`suppressed` row with the total count, leader ID and sibling IDs. These compact records
preserve the earlier delivery history; replay resolves each sibling to its recorded
leader. A digest spends one rate-limit slot. The last allowed message includes a limit
notice, without exceeding the cap. A zero limit sends no message or notice. Retries use
the existing delivery queue.

`GET /api/events` still returns the plain event list by default. Opt-in `group=1`
collapses three or more non-silent events sharing source, type and observation time.
Each group is an event-shaped row with an additional `group` object: `count`, `ids`,
`first_at`, `last_at`, `names` (up to ten `{name, count}` entries), `outcomes` (outcome
to count for `job.finished`, empty for other types), and `events` containing at most
50 children, with failure outcomes first, then unknown outcomes, then other endings,
newest ID first within each class. `count`, `ids`, names and outcome counts cover the
whole group. `observed_time` is true when any child lacks its own start/end time;
`since` is the collection-gap start for such children, or null. These fields cover
omitted children too, so the time label and failure indicator remain accurate.
The group row's `at` is `last_at`, so History sorts it by its latest child time.
`limit` counts display rows. The History panel expands groups in place and shows
“and N more” when children are omitted. No event types, database columns or contract
versions were added.

### History filters

`GET /api/events` accepts optional `before_id` and `after_id` (exclusive ID cursors),
repeatable `type`, `source_id`, `cluster_id`, `job` (the full stored job ID),
`range=24h|7d|30d`, ISO `since`, and `q` (up to 64 characters). Types must be one of
`TYPES`, `GAP_TYPES`, `CHANGE_TYPES` or `STANDING_TYPES`. Change rows still require `include=changes`,
even with a type filter. All reads exclude silent rows. `limit` remains 1–200 and the
response remains a plain list. The exact `id` lookup takes precedence over filters.

`category=failed|jobs|sources|gaps|changes|plugins` supplies the page's type filters;
`outcome=failed|completed|started` keeps only the job events that went that way; a failure
already reported by `job.failed` is not repeated by its `job.finished`.
Failed includes `job.failed`, `source.failed`, `cluster.down` and the failure outcomes of
`job.finished`.
Sources includes collection failures and recoveries; gaps has its own category.
Plugins currently selects `change.tool` (tool switches and settings), and also requires
`include=changes`; it does not introduce plugin-emitted event types.

Search matches literal substrings in recorded cluster IDs, job IDs and names, source names
and changed-object names. `%` and `_` are literal characters. Cluster/platform scope also
resolves change rows through currently configured sources and manual machines; a deleted
object without recorded scope cannot be matched that way. `since` compares instants,
assuming UTC for an offset-free timestamp; when supplied with `range`, the later cutoff wins.

Filters run before grouping. With `group=1`, the display row ID is the newest matching
child ID. Cursor bounds apply to that display ID, and the whole matching collection is
returned (with the existing 50-child detail cap). Use the last returned display ID as
`before_id` and the first as `after_id`. One- and two-event collections remain individual
rows, so paging through interleaved collections loses no rows. A collection extended since
the previous read can reappear with a newer display ID; clients should refresh it rather
than append a second copy. Stored events and plugin/Notify reads are unchanged.

Known limit: grouped reads scan the event history, so large histories can slow History
polls.

## Drivers

A driver turns one configured source into one `Batch`. Built-in drivers are in
`src/computedeck/drivers/` and are good examples: `slurm` and `pbs` (SSH), `kubernetes`
(kubectl), `runpod` and `lambda` (HTTP APIs), `aws-ec2` (a CLI), `ssh` (one machine).

```python
from typing import Any, ClassVar, Literal

from computedeck.sdk import (
    Batch,
    DriverCheck,
    DriverInfo,
    SourceError,
    ssh_alias_field,
    username_field,
)


class TorqueDriver:
    name: ClassVar[str] = "torque"
    kind: ClassVar[Literal["cluster", "cloud"]] = "cluster"
    info: ClassVar[DriverInfo] = DriverInfo(
        label={"en": "Torque cluster"},
        description={"en": "Your jobs, read through SSH."},
        details={"en": "Read-only queries through an SSH host alias on {where}."},
        fields=[username_field(), ssh_alias_field()],
        checks=[DriverCheck(capability="jobs", command="qstat", label={"en": "Your jobs"})],
        beta=True,
    )

    def validate(self, source: dict[str, Any]) -> None:
        if not source.get("ssh_alias") or not source.get("username"):
            raise SourceError("cluster_connection_required")

    async def collect(self, source: dict[str, Any]) -> Batch:
        jobs = ...  # read-only queries
        return Batch(jobs=jobs, capabilities=["jobs"])
```

```toml
[project.entry-points."computedeck.drivers"]
torque = "computedeck_torque:TorqueDriver"
```

`info` builds the add-source form: `username`, `ssh_alias` and `credential` are common
fields; any other field key is stored in `source["options"]` (read it with
`computedeck.sdk.options(source)`). `checks` become the first-collection checklist and
the **Reads** list in the source's details. `description` is printed under the name on
the type's tile: say what the source shows in about 30 characters (a longer line stops
after two). `details`, on the next step, says how it is read.

Rules that keep the numbers honest:

- `None` means not collected: `Batch(jobs=None)` is "not collected", `Batch(jobs=[])` is
  "no jobs". Never report an unknown value as zero.
- Raise `SourceError(code, detail)` on failure; the previous results are kept.
- Ids are `<cluster_id>:<id>`, so two logins on one cluster count a job once.
- Fields shown as text (`name`, `user`, `qos`, `node`, `elapsed`, ...) are strings or
  `None`; numbers are stored as text, and a list or object rejects the whole batch.
- Jobs may add `submitted_at` and `started_at` as text or `None`. Offset-bearing
  timestamps identify an instant; scheduler timestamps without an offset remain text
  and must not be interpreted in the viewer's timezone. Missing fields on older rows
  mean unknown.
- For pending Slurm jobs, keep `started_at` empty. The optional `expected_start_at`
  holds an offset-bearing estimate or `None` when unavailable. Older snapshots can
  omit the field. A hidden queue does not clear the user's own estimate. Never
  use it as a lifecycle start. See [Slurm job times](drivers/slurm.md#job-requests-and-times).
- Slurm pending jobs with Priority or Resources reasons may add `queue` (a list of
  `{partition, ahead, ties}`, or `None`), `fairshare` (a number from 0 to 1, or `None`),
  and `queue_unknown` (`private_data`, `failed`, or `None`). `ahead` and `ties` are
  nonnegative integers: eligible earlier rows with unequal and equal priority,
  respectively, in that partition's scheduler order. The drawer shows the range
  `ahead` to `ahead + ties`. Other users' ids are never persisted. Missing fields on
  older snapshots stay unknown. These are optional JSON additions with no new
  capability, event, schema version or plugin API version.
  Including `queue_unknown` opts a row into validation of all three queue-estimate
  fields. Rows without that key retain their existing plugin-defined `queue` and
  `fairshare` values (for example, `queue: "batch"` or `fairshare: 45.0`). The web
  drawer displays these estimates only for Slurm jobs. Use `partition` for scheduler
  queue names shown in the web app, and `qos` for queues carrying limits, as PBS and LSF do.
- Accounting rows may add `exit_status` and `exit_signal` (nonnegative integers or
  `None`). Keep `exit_code` raw: missing normalized fields do not enable exit-code
  heuristics. Slurm splits `status:signal`; PBS values above 256 supply a signal,
  negatives have no program status; LSF supplies a status; Kubernetes supplies the
  container exit status and its explicit signal when present. `reason` retains the
  scheduler reason, including LSF `EXIT_REASON`.
- `ended_at` is the optional offset-bearing end time; legacy `end` retains its meaning
  and event-key format. Optional text fields `time_limit` (duration as reported) and
  `log_path` display only when supplied. Slurm supplies `Timelimit` (unlimited and
  unspecified values are null), PBS supplies `Resource_List.walltime` and `Output_Path`
  unchanged, and Kubernetes formats `spec.activeDeadlineSeconds` as an elapsed duration.
  LSF does not request additional fields for limits or log paths.
- Jobs and accounting rows may add `array_id` and `array_index` (text or `None`).
  Missing fields mean no known array membership; the web app never guesses from a job id.
  `array_id` is scheduler-local and grouped together with `cluster_id`; `array_index` is
  the element index as text. Slurm uses `1234` / `7` for `1234_7`, PBS `1234[]` / `7`
  for `1234[7].server`, and LSF `1234` / `7` for `1234[7]`. Unrecognised forms,
  including Slurm heterogeneous jobs and ranges, remain ungrouped. Kubernetes does
  not set these fields. Existing snapshots and third-party drivers need no change.
- Put optional parts that failed in `Batch.warnings` as `{"code": ..., "detail": ...}`.
- `Batch.history_window_seconds` is an optional nonnegative integer, defaulting to
  `None` (unknown). The collector stores it on the source beside `capabilities`, not
  in the snapshot. Slurm and PBS use 86400; LSF uses the lesser of 86400 and the
  readable `CLEAN_PERIOD` from `bparams -l`, otherwise unknown. Kubernetes leaves it
  unknown because deleted pods are no longer visible. The `history` capability must
  also be present in the current batch before this window describes checked failures.
- Only read. Quote or strictly validate everything placed in a command, and never pass a
  provider's error body on: it may echo secrets.

### A new cloud provider

Cloud GPU providers share most of their work, so a provider is a small subclass of
`CloudDriver`: say where the API is and how the key is sent, then turn the provider's
rows into `CloudInstance`. The base resolves the key reference, maps HTTP failures to
messages without the provider's reply, validates SSH endpoints, tries fallback hosts,
builds the add-source form and records the instances.

```python
from computedeck.sdk import CloudDriver, CloudInstance, parse_ssh_command


class ExampleCloud(CloudDriver):
    name = "example-cloud"
    label = {"en": "Example Cloud", "zh-CN": "示例云"}
    base_url = "https://api.example.com"
    key_env = "EXAMPLE_CLOUD_API_KEY"  # the form suggests env:EXAMPLE_CLOUD_API_KEY
    # Shown under the key field: where the reader finds it, and the least it must allow.
    key_hint = {"en": "In the console: Account → API keys. Read-only is enough."}
    auth_scheme = "Bearer"  # "" sends the key alone

    async def instances(self, api, source):
        rows = await api.get("/v1/instances")
        return [
            CloudInstance(
                id=row["id"],
                name=row["name"],
                state="running" if row["status"] == "active" else "unknown",
                gpu_count=row.get("gpus"),
                gpu_type=row.get("gpu_model"),
                hourly_cost=row.get("price_per_hour"),
            )
            for row in rows
        ]
```

`CloudInstance.hourly_cost` is the price of the **whole instance per hour**, not per GPU.
Its optional `started_at` is a timezone-aware ISO 8601 timestamp for the provider-documented
start of the current run, or `None`. Never substitute creation time or an undocumented
field. Unparseable or timezone-free instance `started_at` values become `None`,
including legacy API-1 plugin rows and stored snapshots; the instance is kept.
Core-computed `seen_running_since` remains strict. Job `started_at` text keeps its
existing contract even when the job has a `platform` field. The store supplies `seen_running_since` for contiguous held
observations within two source intervals, resetting across gaps, state changes and known
restarts. Consumers must label this as an observation window, not a guaranteed run start.
Both fields are optional on older rows. No schema or API version changes are required.

Override `account(api, source)` to return `Account(balance=...)` when the provider has a
balance call; it is shown next to the source. `drivers/runpod.py` and `drivers/gpuhub.py`
are complete examples.

Drivers emitting `reported_running` or other SDK values introduced in 0.4 must declare
`requires=">=0.4,<0.8"`, or use `desired_running` on 0.3.

`CloudInstance.state` also accepts `reported_running`: the provider's normal running
report without an observation of readiness, as with RunPod REST. It can still be starting
its image; it is not proof that SSH or the workload is ready. `desired_running` retains
its meaning for transitional or intended running states (for example EC2 pending).

The allocation lifecycle is defined in `drivers/cloud.py` by `INSTANCE_LIFECYCLE` and
`instance_lifecycle(state)`, mirrored in the web app with a parity test:

| Allocation lifecycle | Instance states |
| --- | --- |
| `held` | `running`, `reported_running` |
| `not_held` | `stopped`, `terminated`, `deleted`, `desired_stopped`, `desired_terminated` |
| `unknown` | Everything else, including `desired_running`, `unknown`, `missing` and absent states |

Held instances count their listed `gpu_count`; a missing count or stale source remains
unknown. SSH checks do not replace a provider's allocation with a process count. Existing
stored states are unchanged until the next collection. `PLUGIN_API` and `WEB_API` remain 1.

## Notification channels

The Notifications tool sends to this computer, email and webhooks. A plugin can add a channel
kind:

```python
from computedeck.sdk import ChannelKind, Message, SettingField, register_channel


async def send(
    config: dict, message: Message
) -> None: ...  # raise SourceError("send_failed") on failure


def setup(ctx):
    register_channel(
        ChannelKind(
            kind="lab-pager",
            label={"en": "Lab pager"},
            fields=(SettingField(key="number", label={"en": "Pager number"}, required=True),),
            send=send,
        )
    )
```

Each delivery, one rule's message to one channel, is stored before it is sent and is sent
on its own: a slow or failing channel holds up no other channel, rule or event. One call
to `send` gets 30 seconds in all, from connecting to the end of the answer; after that it
is cancelled and counts as a failure. Do not retry or wait inside `send`. A failure is
tried again after 20 and then 90 seconds, also after a restart, except a `SourceError`
with the code `credential_unavailable`, `webhook_url_invalid`, `channel_kind_unknown` or
`desktop_unavailable`, or any other exception, which fail at once. Blocking work belongs in a thread that
cancellation can stop, or the thread keeps running after the attempt is given up.

## Web pages

A plugin package can ship a prebuilt bundle: a folder with `index.js` (and optionally
`index.css`), named by `Plugin.web`. While one of the package's plugins is on, the web app
loads it from `/plugin-web/<package>/`. The bundle is a classic script that uses the page's
React through `window.ComputeDeck` and registers itself:

```jsx
const { components, register } = window.ComputeDeck;

register({
  id: 'lab-alerts',
  requires: 'lab-alerts',            // hidden while this server plugin is off
  pages: [{ id: 'lab-alerts', label: { en: 'Lab alerts' }, icon: Icon, render: (props) => <Page {...props} /> }],
  overview: OverviewCard,             // optional: below the usage link at the bottom of the Overview
  settings: SettingsPanel,            // optional: on the Settings page
  banner: Banner,                     // optional: above every page
  commands: [                         // optional: actions in the command palette
    { id: 'mute', label: { en: 'Mute lab alerts for an hour' }, keywords: ['snooze'], run: (props) => mute(props) },
  ],
});
```

`commands` lists actions in the command palette (⌘K or Ctrl K) while the plugin is on. Each
has an `id` that is unique within the plugin, a `label` (a string or one per language), an
optional `icon` and `keywords` that are matched but not shown, and `run(props)`, which
receives the same props as a page. The palette closes before `run` is called. The field is
additive: `WEB_API` remains 1, and a ComputeDeck older than the release that introduced the
palette ignores it.

中文：`commands` 在插件启用时把操作加入命令面板（⌘K 或 Ctrl K）。每项包含插件内唯一的
`id`、`label`（字符串或按语言提供）、可选的 `icon` 与只用于匹配的 `keywords`，以及
`run(props)`，其参数与页面组件相同；面板会在调用 `run` 之前关闭。该字段为新增内容，
`WEB_API` 仍为 1，不含命令面板的旧版本会忽略它。

`window.ComputeDeck` offers `React`, `jsxRuntime`, `components` (`Panel`, `Empty`, `Status`,
`Switch`, `Chips`, `Stat`, `Meter`, `BrandMark`), `request(path, body?, method?)` for the
API, `format.relativeTime` and `format.dateTime`, `routeHash`, `routeAliases`, `locale()` and
`localized(text)`. Page components receive `{ request, demo, remote, locale, page, health,
navigate }`. `computedeck plugin new --web` sets up the build: Vite in library mode, IIFE
output, with `react` and `react/jsx-runtime` mapped to `ComputeDeck.React` and
`ComputeDeck.jsxRuntime`. Build the bundle before building the wheel, and include the
folder with `artifacts` (hatch) or package data.

`routeHash(page, group?)` and the page prop `navigate(page)` share the built-in
aliases: `clusters` → `resources`, `nodes` → `resources?tab=nodes`, and
`marketplace` → `toolbox?tab=market`. The read-only `routeAliases` map on
`window.ComputeDeck` exposes these targets (without `#/`). `clusters`, `nodes` and
`marketplace` are reserved route names that resolve to core pages; plugin pages
must not use them. Other existing core and plugin page IDs keep their meaning;
`WEB_API` remains 1.

中文：`routeHash(page, group?)` 和页面属性 `navigate(page)` 共用上述别名。
`window.ComputeDeck.routeAliases` 提供只读映射，目标字符串不含 `#/`。
`clusters`、`nodes` 和 `marketplace` 是指向核心页面的保留路由名称，插件页面不得使用。
其他现有核心及插件页面 ID 保持有效，`WEB_API` 仍为 1。

While example data is on, the host's `request` rejects every non-GET request before
fetching, except the access-token check (`POST /session`). This includes requests
from Notify, Chat and plugins. File uploads use the same guard. Reads still return
each tool's own settings and data; the banner says so. Plugins must use the supplied
`request` for API calls. This browser safeguard does not sandbox plugin code or
pause the service's background collectors. Example resource IDs use the `example:`
namespace; example data is never stored.

`request(path, body?, method?)` defaults to GET without a body and POST with one.
An explicit method is honored even without a body, normalized to uppercase, and
every non-GET request includes `X-ComputeDeck: 1`. Turning example mode on adds
`?demo=true` to the URL; turning it off removes that parameter. Either change closes
open dialogs and drawers.

## Instance observations

Dashboard instance rows can carry `last_probe_attempt`, independently of the provider
listing's `observed_at`. The last `ssh_status`, `ssh_error` and check time survive a
listing with the same host, port and user, until the provider reports the instance
released. Provider allocation fields are not overwritten by an SSH check.

Hand-added rows carry `gpu_allocated` (GPUs with visible compute processes or significant
GPU memory use, or null when processes are unreadable or memory is missing without visible
processes) and `probe_warnings`, such as `{"code": "gpu_processes_unavailable", "detail": "rocm-smi"}`.
Their `gpus` say of each GPU whether it is taken, never by which process or user (`processes: null`).
Their dashboard `state` is `running` while a successful check is less than twenty
minutes old, otherwise `unknown`. Use `summary` for totals: typed-in GPU inventory
is not evidence of use, and hand-added machines with automatic reading off (`monitoring: false`) are excluded.

## Dashboard summaries

`GET /api/dashboard` (including example data) adds `summary`. Existing dashboard
keys and `WEB_API = 1` remain unchanged. The summary contains fleet figures and the
same figures under `groups[cluster_id]` (or `platform:<lowercase platform>` for
hand-added machines) and `sources[source_id]`:

- `allocated`, `requested`, `running`, `pending` are complete totals or `null`.
  `known_allocated`, `known_requested`, `known_running`, `known_pending` are their
  observed subtotals. A null total must never be displayed as zero.
- `unmeasured` and `queued_unmeasured` name missing allocation and queue evidence as
  `{subject: {kind: "source" | "instance", id, name}, reason: {code}}`. Reason codes
  have English and Chinese translations. `unmonitored` counts excluded hand-added
  machines with automatic reading off.
- `utilization` is GPU-weighted, with `covered` measured GPUs. `cpu_utilization` and
  `memory_utilization` are means of available samples. Provider allocation and SSH
  sample freshness are independent.
- `nodes` gives `capacity`, `usable`, `known_usable`, `unavailable` GPU counts,
  allocation and unallocated GPUs **on usable nodes**, node counts, and the oldest
  observation. `usable` is null when node health is partly unknown; `known_usable`
  preserves the subtotal on known usable nodes, displayed as a lower bound.
  `observed_at` is the oldest contributing observation.
  Only enabled, current inventories contribute.
  Each dashboard node has `health: "usable" | "unavailable" | "on_demand" | "unknown"`.
  `on_demand` is an additive state for non-faulty resting Slurm power-saving nodes (with or
  without CLOUD) and PBS provisioning/sleep/wait-provisioning nodes. `nodes.on_demand`
  counts their GPUs (null when their count is unknown), separately from `usable`
  and `unavailable`; they contribute no `unallocated` GPUs. These three capacity
  categories, plus GPUs on unknown-state nodes, partition the total inventory.
  On-demand nodes count as healthy for cluster status and never as `abnormal` nodes.
  Slurm nodes with empty or missing `partitions` are unavailable; other drivers do
  not require a Slurm partition. Faults, including FUTURE/ERROR, always take
  precedence over power-saving flags. FUTURE/ERROR match whole state tokens;
  DYNAMIC_FUTURE alone is not a fault. Nodes with assigned work keep `health: "usable"`
  and their allocation even with power flags. Dashboard nodes also carry the additive
  `health_reason: "no_partition" | null`, explaining missing Slurm membership without
  requiring consumers to infer the scheduler rule.
  The server supplies this shared classification; web consumers should use `health`
  rather than interpreting the raw scheduler state.
- `jobs` supplies `known`, `total` and `missing_source_ids` at every scope. Only the
  fleet-level `summary.jobs` includes `current_ids`, `listed_ids`, `running_ids` and
  `pending_ids`; these lists are not repeated under groups or sources. The running
  and pending IDs select the corresponding tabs from listed jobs using the server's
  state rules. Listed and tab IDs include retained stale jobs; counts exclude those rows.

`unknown_allocation_sources` retains the history coverage count: provider instances
share their login's missing count; unmeasured hand-added machines count individually.
`spend` is additive at all three scopes: `{applies: boolean, rates: {currency: hourly_total}, priced: n,
unpriced: [{subject, reason}]}`. `applies` is true when the scope has an enabled cloud API
source or eligible instance rows (including hand-added machines with a typed price).
Consumers use this flag to show the spend note, even for an empty cloud listing;
disabled-only, SSH-only and unpriced-manual-only scopes have `applies: false`. Rates include
only held instances from fresh enabled cloud API sources, including third-party `CloudDriver` plugins. A hand-added machine takes
part only when `hourly_cost` is not `None` (zero is a typed price): `manual_state()` running
counts it; any other state produces `summary_lifecycle_unknown`. Hand-added machines without
a typed price are neither counted nor listed. The built-in `ssh` driver's rows and sources
are outside spend, even when stale or failed. Disabled sources are excluded. Cloud API
rows retain the missing-price and coverage rules below.
Unpriced entries name missing prices/currencies (`summary_price_missing`), unknown
lifecycles (`summary_lifecycle_unknown`) and unavailable source listings (the existing
source reason codes). Consumers must keep currencies separate and mark partial totals.
This is an hourly estimate, not billing or failure-history coverage.

## Dashboard freshness

`GET /api/dashboard` also adds `as_of`, `behind` and `collecting`:

- `as_of` is the oldest enabled source's `last_success`, or null if any enabled
  source has never succeeded (also null when none are enabled). Disabled sources
  and manual probes do not contribute. `updated_at` keeps its previous meaning.
- `behind` lists enabled source IDs without current successful collection, using
  the same freshness rule as the summary, without requiring a specific capability.
- `collecting` lists pending source IDs, sorted. `refreshing` remains unchanged.
  Refresh may still enqueue sources that are not already pending.

Source rows also expose `next_due_at` and `failures` for retry scheduling. A pending
source may still be queued; only `status: "syncing"` means collection has started.

The optional health fields `background_errors` and `unreadable_rows` are now typed
for web plugins. Collector scheduling errors use `collector:schedule`; commit
errors use `collector:commit:<source_id>`. A clean scheduling pass or a successful
commit for that same source clears its error. Commit errors are also cleared when
the source is deleted or disabled. Unreadable rows are reported by table; consult
the service log for details.

## Connection-check progress

`POST /api/sources/{source_id}/check` keeps its existing JSON list response by default.
With `Accept: application/x-ndjson`, it streams newline-delimited objects containing
`rows`, a list of the accumulated checks identified by `id`; the final object also has
`done: true`. Each check reports a `state` of `checking`, `ok`, `failed` or `missing`
(for an unavailable optional capability).
Use these updates to replace prior rows with the same ID. Closing the request cancels
the check. It uses the existing authentication and write checks and does not establish
a successful collection or replace the source snapshot.

## Dashboard attention

`GET /api/dashboard` adds an `attention` list, also present in example data. It is
computed on read, with acknowledgement state stored separately and no new events. Each
item has `key`, `kind`, `subject: {kind, id, name}`, `severity` (`error` or `warn`), a
translatable `message`, all relevant `details`, nullable `since`, `observed_at` and
`next_attempt` times, and an `action` (`diagnose`, `instance`, `health`, `toolbox` or
`notify`). Each item also has a `fingerprint` and a boolean `mutable` (false for
service-loop faults and unreadable rows), plus nullable `muted`: `{state: "acknowledged"
| "snoozed", at, until}`. `at` is the action time; `until` is the snooze expiry or null.
All items remain in the list. The additive `attention_count` is the number with `muted
== null`, used by the tile, badge and panel.

`PUT /api/attention/{key}` accepts `{action: "acknowledge" | "snooze" | "clear", until?:
"1h" | "tomorrow", fingerprint?: string | null}` under the usual origin and
`X-ComputeDeck` checks. Snooze requires `until`; tomorrow means the next midnight in the
service host's timezone. Unknown or resolved keys return 404 (`attention_not_found`);
`service_loop_failed` and `unreadable_rows` return 422 (`attention_not_mutable`) for every
action. Example mode refuses writes in the web request layer; example keys are absent from
the live list and return 404.

For acknowledge and snooze, a supplied fingerprint must match the current item or the
request returns 409 (`attention_changed`) without saving acknowledgement state. Omitting
it preserves the behaviour of acknowledging the current item; clear ignores it. The web
sends the displayed fingerprint and reloads the dashboard after every attention action,
including failures, while showing any error.

The fingerprint covers kind, severity, message parameters except the name, and structured
detail codes/statuses. Free-text errors and observation times are excluded. A different
fingerprint or expired snooze reopens the item on read, changing the dashboard content
token. Resolved or changed state is cleared after collection commits, machine checks,
attention actions, source or machine edits/removals, and tool updates. Unreadable rows
in the disposable acknowledgement table are deleted during this cleanup. Cleanup failures
are logged without changing a completed collection or machine check's outcome.
GET never writes acknowledgement state. The additive
`attention_state` table uses `CREATE TABLE IF NOT EXISTS`, with no schema-version bump.
Acknowledgement is shared by viewers and does not change source health or event delivery.

`since` is the last success for `source_failed` and `source_stale` (no good data
since that collection), otherwise null. `observed_at` is the latest observation,
not the incident onset: the latest attempt for collection failures, the last
success for stale data and source conditions, the SSH check time, or the recorded
loop error time. Both fields are null for unreadable rows and plugin health errors.
Capability regressions include the machine-readable `capability` and the driver's
check `command` in the message; the UI displays the command.

Kinds are `source_failed`, `source_stale`, `cluster_unavailable`,
`cluster_degraded`, `capability_regressed`, `partial_data`, `instance_ssh_failed`,
`service_loop_failed`, `unreadable_rows`, `plugin_error` and `notification_failed`. Plugin
errors use the existing health report's `error` key; Notify channel failures use its
`delivery_failures` key, described below. There is no general plugin-raised attention API.
A first collection failure produces a warning item; repeated failures or stale
data escalate it to an error.
Source rows gain `capabilities_seen`, the union of capabilities delivered by
successful collections. Older rows need no migration: their current capabilities
seed the union on the next successful collection. Connection changes through
source edits or configuration import clear both current and seen capabilities;
name, interval and enabled edits preserve them. Connection changes also clear
warnings and cluster state from the old connection. `Batch.cluster_state` is honored
as reported by the driver; retained node inventories do not override it. Built-in
drivers classify availability over GPU-capable nodes (unknown or positive GPU counts).
Enabled toggles clear the collection error and retry count, resetting status to
`ready` or `unconfigured`, clearing last success to establish a silent event baseline
on the next collection. Current and seen capabilities are preserved.

## Notification delivery status

Notify health adds `delivery_failures`, a list of `{channel, channel_name, error_code,
error, at}` for configured channels whose latest recorded attempt in the last 24 hours failed.
It reads the retained 500 delivery-log rows and pending retries. Retry records now keep
`last_attempt_at` and a safe `last_error` message in the existing queue JSON, so a restart
keeps their warning. Older pending records without these fields remain unknown until
another attempt. A later successful attempt (including Send test), removal of the channel,
or expiry of the 24-hour window clears the warning. Switching Notify off hides it.
The additive `error` message retains its code and safe formatting parameters (currently
`seconds` for `send_timeout`), including through retries. No channel configuration,
recipient address or raw error detail is copied into this list.

The dashboard lifts these failures as `notification_failed` warning items, labelled as
Notifications and linking to its page (`action: "notify"`). Their keys are
`notification_failed:notify:<channel>`. `observed_at` is the latest failed attempt;
`since` stays null because the start of the failure is unknown. The displayed error code
participates in acknowledgement matching; channel renames and timestamps do not.
This is specific to Notify, not a new plugin attention API.

`GET /api/events?delivery=true` adds a `delivery` list of distinct recorded outcomes:
`sent`, `failed`, `suppressed`, `grouped` and `dropped`. Default event reads are unchanged.
The lookup uses existing log `event` IDs and digest sibling `events` IDs; it does not
rewrite events or deliver new event types. Per rule/channel the newest outcome wins;
different channels and rules may produce different outcomes for the same event.
Grouped rows summarize all their IDs, including children omitted from the display cap,
and displayed children carry their own outcomes. `grouped` means included in a digest,
not successfully delivered. Channel outcomes (`sent`, `failed`, `dropped`) attach to
the leader; siblings carry `grouped`, or `suppressed` for a rate-limited message.
The aggregate row still shows all recorded outcomes across its members.

Only retained, linked log records contribute. An absent/empty list means no retained
outcome is known, not that nothing was sent. Test messages and records without an event
ID do not attach to History. Example mode uses fictional outcomes only. No subjects,
message bodies, channel settings or error details are added to the event response.
No table, schema version or plugin API version changes are needed.

## Marketplaces

A marketplace is a `computedeck-marketplace.json` file at the root of a git repository, at
an https address, or in a folder. The format follows Claude Code's `marketplace.json`:

```json
{
  "name": "example-lab",
  "owner": { "name": "Example Lab" },
  "plugins": [
    {
      "name": "lab-alerts",
      "display_name": { "en": "Lab alerts", "zh-CN": "实验室提醒" },
      "description": { "en": "Posts failed jobs to the lab chat." },
      "version": "1.0.0",
      "source": { "type": "pypi", "package": "computedeck-lab-alerts", "version": "1.0.0",
                  "sha256": ["<sha256 of the wheel>"] },
      "permissions": [{ "en": "posts failed jobs to the lab chat" }],
      "requires": ">=0.3,<0.8",
      "license": "MIT",
      "homepage": "https://example.com/lab-alerts"
    }
  ],
  "renames": {}
}
```

Sources must be pinned: `pypi` (package and exact version, sha256 recommended), `wheel`
(https URL and sha256), `git` (URL and a 40-character commit `sha`, optional
`subdirectory`; built from source) or `path` (inside the marketplace folder; for private
and local catalogs).

```bash
computedeck plugin marketplace add example-lab/computedeck-plugins   # or a URL or folder
computedeck plugin search alerts
computedeck plugin info lab-alerts
computedeck plugin install lab-alerts@example-lab
computedeck plugin list
computedeck plugin uninstall lab-alerts
```

Installing shows where the plugin comes from, how it will be installed and what it says it
will do, and asks before going on. It installs into the environment ComputeDeck runs in
(with uv when available, otherwise pip), takes wheels only from PyPI, and checks hashes.
It never installs or uninstalls ComputeDeck, a package it depends on, or a package that
was installed some other way. Restart ComputeDeck afterwards. The web app's Add-ons page lists marketplaces and their plugins
but does not install anything: anyone who can open the page could otherwise run code on
the machine.

Each added catalog is checked again when it is read. One that an earlier version of
ComputeDeck accepted but this one does not is marked as unreadable, with the reason, in
`plugin marketplace list`, `plugin search` and the web app; the other marketplaces work as
usual. `computedeck plugin marketplace update NAME` reads it again.

The tier shown next to a plugin comes from where its catalog was added, never from the
catalog itself: **internal** (named in `policy.toml`), **community** (any other
marketplace), **local** (a folder) and **official** (the ComputeDeck project's catalog).

### policy.toml

An owner or administrator can put `policy.toml` in the data directory:

```toml
allowed_marketplaces = ["https://github.com/example-lab/*"]   # only these may be added
blocked_marketplaces = []
internal_marketplaces = ["https://github.com/example-lab/*"]  # shown as Internal
blocked_plugins = ["unwanted-tool", "risky@*", "*@untrusted"] # names, name@market or packages
allow_local = true                                            # folder marketplaces and sources
```

Names compare as Python packages do (`Evil.Pkg`, `evil_pkg` and `evil-pkg` are the same).
Blocked plugins are not loaded. A policy file that cannot be read blocks every plugin
not shipped with ComputeDeck.

## Before you publish

- `computedeck plugin validate .` passes, with names, permissions and `requires` set.
- Secrets are credential references; nothing secret is logged, stored or returned.
- Collected data uses `None` for unknown, and failures raise `SourceError`.
- The web bundle is built into the wheel and uses the page's React.
- The marketplace entry pins the source and lists the same permissions.

## Persistent plugin data and SSH

Import `Plugin`, `PluginContext`, `now`, `ssh_command`, and `SSHBusyError` from
`computedeck.sdk`. `now()` returns an aware UTC ISO timestamp. `ssh_command` executes
a strict, non-interactive SSH command; wrap it in `asyncio.timeout` to set your timeout.
Use `wait=False` to raise `SSHBusyError` when another operation is using that destination.
The separate `parse_ssh_command` parses a provider's connection string without executing it.

A source can be routed through an SSH jump host (`[[node]]` with `mode = "jump"`). Its
driver then runs on this machine as usual, and every `ssh_command` (or `computedeck.sdk.ssh`
call) made during `collect` goes through the jump host, including in tasks the driver starts;
no signature changes. Do not start `ssh` yourself, which would bypass the route. Only sources
whose driver declares the `ssh_alias` field, with an alias set, can use a jump host.

```python
ctx.set_state("last_refresh", {"at": now()})
previous = ctx.get_state("last_refresh", {})
with ctx.database() as db:
    db.execute("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT)")
    db.execute("INSERT INTO notes(body) VALUES (?)", ("Example note",))
```

Each plugin owns its directory and SQLite database, created with modes 700 and 600.
The database context commits on success, rolls back on exceptions, and closes the connection.
Keep transactions short and do not hold one across an `await`. `plugin_state` is reserved
for the key/value helpers; use your own names for other tables. Use `ctx.sources()` to
read source settings, rather than importing `computedeck.store`. Installed plugins are
trusted Python code: this storage separation is not an operating-system sandbox.

Core database backups do not include the separate plugin directories. Include each plugin's
files and SQLite database in your own backups while its database connections are closed.

## Machine check results

Manual instance edits and config imports retain check results and measurements for an
unchanged connection (host, port, username, identity file and alias mode). Changed
connections start unverified. Provider listing carryover keeps its existing semantics.
The SSH source driver also sets `last_probe_attempt` on a successful collection; clients
use it, rather than `observed_at`, to decide whether an SSH check is recent.

Machine check failures return HTTP 502 and store a structured `ssh_error`. Known causes
use `ssh_authentication`, `ssh_host_key`, `ssh_network`, `ssh_refused`, `ssh_timeout` or
`ssh_closed` (including connection resets); unclassified SSH failures use `ssh_failed`.
The optional `detail` remains the remote diagnostic. Checks use two slots independent of
source collection and retry only `ssh_timeout` and `ssh_closed` once after two seconds.
Only the final result is saved.
No API or database version changes are required.

## Dashboard polling

Every full `GET /api/dashboard` response includes `token`, a short SHA-256 of the serialized
response before the token is added. Send it back as `?since=<token>` (alongside
`demo=true` for example data). When the content matches, the service returns HTTP
200 with `{"unchanged": true, "token": "..."}`; otherwise it returns the complete
dashboard and its new token. Callers without `since` always receive the complete
response, including `history`. Responses still use `Cache-Control: no-store`;
there are no ETags or 304 responses. The token covers time-derived freshness,
summaries, attention, the sliding history window and pending collections, so it
can change without a database write. Live and example data have separate tokens;
example timestamps advance once per minute.

Keep health reports cheap and avoid changing error text on every call (for example,
by embedding the current time). Plugin health errors feed attention and therefore
the dashboard token; a changing error prevents unchanged responses.

The web pauses polling while hidden and reloads on visibility or focus. Requests
made through its request function while the page is hidden wait until it is
visible again; this includes plugin requests and writes. Visible requests do
not wait for visibility. Hidden GETs to the same path share one request on return,
with a separate response body for each caller; writes remain separate.

Visible dashboard polls run every ten seconds with a fine pointer (including the native
macOS app), and every thirty seconds with a coarse pointer. They run every second for up to sixty
seconds after Refresh or starting collection for an added source. Fast polling stops
when the targeted sources leave `collecting`; unrelated collections do not prolong a
source-specific follow-up. Probe and manual-add responses complete before one reload.
The paired visibility and focus events on return trigger only one refresh. Health, toolbox and
collection-machine status keep their normal ten/thirty-second cadence; `/api/health` checks
only the managed SSH include prefix, without building a dashboard. History
polls every fifteen seconds and when the dashboard token changes. Core relative-age
labels continue to advance on the shared minute clock even when the dashboard is unchanged,
without rerendering their parent rows. The host no longer rerenders plugin pages or slots
on a timer. `window.ComputeDeck.format.relativeTime` formats the time at the call; its
output does not tick by itself. Plugins displaying relative ages must arrange their own
updates and clean up their timers on unmount. The existing chart window has its own timer.

`GET /api/health`, `/api/toolbox` and `/api/nodes` also accept `since`. All four
poll endpoints return `X-ComputeDeck-Since`; the dashboard and health objects also
include `token`. Add-on and collection-node full replies remain arrays. A matching
request returns the same small `{unchanged, token}` object as the dashboard. Do not
send a token for one path or example/live mode to another. Ordinary requests without
`since` retain their complete response. The browser remembers tokens only from accepted
responses; a superseded reply cannot replace newer data or its token.
Switching example mode clears the dashboard and collection-node list, but retains tools
and health while the new dashboard loads, keeping enabled plugin pages and navigation
mounted. The next poll requests full replies for the new mode.

Dashboard sources, jobs, instances, compute nodes, recent failures, attention and history
rows, plus toolbox and collection-node rows, include an opaque content `rev`. It is not a
database revision or a timestamp. The browser keeps equal rows by `source_id` plus `id`
(or `key` / `at`), including across reorders, and shares other unchanged JSON branches.
Missing revisions on older services are compared by content. A changed poll publishes
one snapshot; an unchanged poll publishes nothing. There is no retained row history in
this store; the later page work owns departed-row presentation.

Responses of at least 1,000 bytes use gzip when the client accepts it. Since-tokens are
independent of transport encoding; unchanged replies remain below 1 KB combined across
the four endpoints. Source-check NDJSON stays uncompressed (`Content-Encoding: identity`)
so progress arrives as it is produced. This middleware also covers plugin routes: SSE
(`text/event-stream`) is excluded automatically; other plugin streams currently need an
explicit `Content-Encoding: identity` header to bypass compression. That header is a
temporary workaround, not a standard Content-Encoding value; a content-type exclusion
for NDJSON is a follow-up. API versions and the public Request signature
are unchanged.

仪表盘、健康、扩展与采集节点的正常轮询周期为精细指针 10 秒（含 macOS 原生应用）、
粗略指针 30 秒；页面隐藏时暂停，重新可见或获得焦点时刷新。
用户发起采集后的每秒跟进仍保留，
辅助接口仍使用正常周期。四个接口都支持 `since` 并返回 `X-ComputeDeck-Since` 响应头；
仪表盘和健康对象另有 `token` 字段。扩展与采集节点的完整响应仍是数组，内容未变时
返回 `{unchanged, token}`。不传 `since` 时始终返回完整内容。令牌按接口和示例模式区分，
过期请求不会覆盖新数据或令牌。现有 History、Chat、Notify 的专用轮询周期不变。
切换示例模式时清空仪表盘与采集节点列表，但新仪表盘加载期间保留工具与健康信息，
使已启用的插件页面及导航保持挂载。下一次轮询请求新模式的完整响应。

上述列表行新增不透明的内容标识 `rev`，不写入数据库。浏览器按来源和行 ID 保留未变行的
对象身份，重排行也能复用；旧服务缺少 `rev` 时比较内容。更新一次发布一个快照，未变时
不发布。离开列表的行如何展示由后续页面改造负责。核心相对时间每分钟只更新文字组件；
宿主不再按计时器重绘插件页面或插槽。`window.ComputeDeck.format.relativeTime` 只格式化
调用时的时间，输出不会自行更新；需要更新相对时间的插件自行安排刷新，并在卸载时清理
计时器。现有图表窗口仍有自己的计时器。

客户端接受 gzip 时，至少 1,000 字节的响应会压缩；内容令牌与压缩方式无关，四个接口
未变响应的正文总计不超过 1 KB。源检查的 NDJSON 保持不压缩，确保进度及时到达。
插件路由也经过压缩中间件：SSE（`text/event-stream`）自动排除，其他插件流目前需显式
设置 `Content-Encoding: identity` 绕过压缩。这是临时措施，并非标准 Content-Encoding
值；按内容类型排除 NDJSON 留待后续处理。公开 Request 签名与 API 版本均不变。

### Per-GPU readings (0.7)

SSH-source instances may include optional `gpus_observed_at` and `gpus` rows with
`index`, `name`, `utilization`, `memory_used_mb`, `memory_total_mb`, `processes`,
`in_use: true | false | null`, and `processes_omitted`. Process rows retain their existing
`pid`, `user`, and `memory_mb` fields, with at most 16 rows per GPU. Missing fields in
older snapshots mean unknown. When present and non-null, `gpus_observed_at` must be a
timezone-aware ISO 8601 timestamp; rows with a timestamp without a timezone are rejected.
See [the SSH driver](drivers/ssh.md#per-gpu-availability) for the memory-floor rule and
timestamp semantics. No API or schema version changes.

### Observed usage rollups (0.7)

`GET /api/history?hours=24&rollup=1` adds `rollups` alongside the unchanged `hours`
and `points` response. `hours` accepts 1–1512, enough for a calendar month and the one before. Without `rollup=1`, the response
shape stays unchanged. Dashboard history and its content token omit per-group data.
No schema, plugin API or web API version changes are required.

New stored history points add `by_group`, keyed exactly as `summary.groups`:
`{allocated, known_allocated, unknown_allocation_sources, spend: {currency: rate},
spend_unknown}`. `spend_unknown` is the count of unpriced subjects in that group.
Groups without an enabled source are omitted from new samples, even if cloud instances
are retained; hand-added platform groups remain included.
Raw history is kept for 32 days, then one point in ten minutes up to 63 days; older rows
without this field are not backfilled.

`rollups` contains `start`, `end` and hourly `buckets`. Each bucket has `at`, `end`,
`observed_seconds` (time with a post-upgrade breakdown) and `groups`. Each group has
`gpu_hours` (nullable), `spend` (a currency-to-amount map), `observed_seconds`,
`gpu_observed_seconds` (time with a known allocation or known lower bound, including zero),
`gpu_partial`, `spend_partial` and `spend_known`. The last flag distinguishes an
observed zero rate from entirely unknown prices. Empty group maps and zero observed
time mean not recorded, not zero usage. Partial flags cover both uncertain values
and gaps within the bucket; clients must also account for missing buckets across
larger ranges. Group `observed_seconds` retains its meaning as time present in the
breakdown, even when values are unknown; GPU-row coverage uses `gpu_observed_seconds`.
Currency keys are never converted or combined.

Integrals use raw, unthinned rows and include a preceding observation when it still
covers the range boundary. Samples are held until the next point, the response time,
or 1800 seconds, whichever comes first, independent of the requested range. The
preceding-observation lookback uses the same 1800-second cap. Hourly
buckets are UTC; daily displays use local dates and prorate boundary buckets.
These are estimates over observed time, not billing records.

`rollups` also counts a running machine with a price for the time that was not read, from the
first bucket with observed time on: it was billed then too. The buckets it adds to have
`spend_partial` true. A listing that is no longer current counts only up to its source's last
answer. `points` and `breakdowns` are unchanged.

### Usage by login and account (additive)

`GET /api/history?breakdown=1` adds `breakdowns` to the response; without it, `hours`,
`points`, `rollups` and `chart` are exactly as before. `breakdowns.login` and
`breakdowns.account` each have the shape of `rollups` (`start`, `end`, hourly `buckets`
with `at`, `end`, `observed_seconds` and `groups`, with the same fields, hold, partial
flags and `null` meaning) for the same range and end, so the same client code totals them.
In `login`, `groups` is keyed by source id, or by the `platform:<name>` group key for
machines that belong to no source. In `account`, it is keyed `<cluster_id>/<account>`
(split at the first `/`; a cluster id never contains one) and `spend` is always empty.
`observed_seconds` there counts only time recorded with that breakdown.

`breakdowns.machine` has the same shape too, keyed by machine id, with GPU-hours and `spend`.
Beside it, `machines` says which machine an id
was, also after it has ended and left the provider's list:
`{id: {name, group, gpu_type, gpu_count, last}}`, where `group` is its `rollups` group key
and `last` the time of the last point that has it.

New stored history points add `by_login`, with the entries of `by_group` for each enabled
source (scheduler logins with one cluster and username share the first one's entry), and
`by_account`, `{cluster_id: {account: GPUs}}` for the running jobs of each cluster with an
enabled login. They also add `by_machine`,
`{id: {name, group, gpu_type, gpu_count, gpus, rate, currency}}` for each held machine that
adds GPU-hours or money: `gpus` is what it adds to its group (null if nothing), and `rate` and
`currency` are null where no price is known. All three are omitted from `points` and the dashboard, like
`by_group`. Older rows have none of them and are read as before; nothing is backfilled, and `SCHEMA_VERSION`,
`PLUGIN_API` and `WEB_API` are unchanged. See
[metrics](metrics.md#cost) for what the figures cover.

中文：`/api/history?breakdown=1` 在响应中增加 `breakdowns`，不带该参数时响应与原来完全相同。
`breakdowns.login` 与 `breakdowns.account` 的结构与 `rollups` 相同，范围和终点也一致；
`login` 的 `groups` 以来源 ID（无来源的机器用 `platform:<名称>`）为键，`account` 以
`<cluster_id>/<账户>` 为键且不含费用。`breakdowns.machine` 以机器 ID 为键，含卡时和费用（价格
未知的机器没有费用），并附带 `machines`（名称、分组、GPU 型号和数量、最后一次出现的时间），机器结束后仍能知道
它是哪一台。新历史点增加 `by_login`、`by_account` 与 `by_machine`，旧记录没有这几项，仍按
原样读取，不回填，各接口与数据版本不变。

### Low GPU use additions (0.7)

API and schema versions stay unchanged. `instance_samples` is created with
`CREATE TABLE IF NOT EXISTS` and retains seven days of actual utilization readings:
`instance_id`, `at`, `gpu_util`, nullable `gpu_util_max`, and `origin`
(`provider`, `source`, or `probe`). Polls and fleet history never create samples.

Dashboard instances gain optional `gpu_utilization_max` and a derived `low_use` object:

```json
{"state":"low","since":"2026-01-01T00:00:00+00:00","covered_minutes":60,"samples":7,"origin":"probe","reason":null}
```

`state` is `low`, `busy` (latest reading at/above threshold), or `unknown`.
`since` and `origin` may be null. Unknown `reason` is `no_reading`, `not_running`,
`stale`, or `coverage`. Low requires at least three complete, consecutive readings
covering the configured window, below the threshold at both mean and available maximum.
`source` and `probe` share one SSH measurement family for continuity and acknowledgement;
`low_use.origin` still reports the latest reading's actual origin. SSH-source instances use
the source interval for all their readings. Switching between the SSH and `provider`
families starts a new window (including a probe of a Vast.ai instance). Lifecycle, endpoint
or known provider-run changes also restart it. Failed probes preserve samples and rely on
gap/stale rules; incomplete actual readings still break coverage. The dashboard also returns
`low_use_settings: {threshold, window_minutes}`. Settings adds
`low_use_threshold` (integer 1–50, default 10) and `low_use_window_minutes`
(integer 30–360, default 60). Incomplete readings remain unknown.

`instance_low_use` is a warn-level, acknowledgeable attention kind with an instance
subject and action. Its message code is `attention_instance_low_use`; parameters include
threshold, window, sample count, covered minutes, origin and optional estimated cost/currency.
It is a current condition, not a new event or plugin notification. Growing duration and
cost preserve acknowledgement of the same streak. A new streak or changed detection
settings reopens it.

Cloud drivers can optionally declare `console_url: ClassVar[str | None] = None`.
Only HTTPS templates with `{id}` and `{region}` placeholders are supported; both values
are URL-encoded and the id is the provider id without the source's cluster prefix.
The dashboard exposes the expanded `instances[].console_url`, or null. Existing drivers
need no change. The drawer only opens a link; it sends no provider mutation.

### Own-job wait history (0.7)

`GET /api/dashboard` adds optional `wait_history`, keyed by cluster source id:

```typescript
{
  status: 'available' | 'unavailable' | 'unsupported' | 'not_collected';
  observed_at: string | null; // latest accounting-capable login collection, ISO time
  unknown_gpu_samples?: number; // own attempts with valid times but missing GPU counts
  buckets: {
    qos: string | null;
    partition: string | null;
    gpu_min: number;
    gpu_max: number;
    samples: number;
    p25_seconds: number | null;
    p75_seconds: number | null;
  }[];
}
```

Cluster drivers opt in with `supports_wait_history: ClassVar[bool] = True`. The
optional class attribute is not required by the driver protocol; absent or non-true
values mean unsupported. Opt in only when `Batch.finished` provides the login’s own
terminal accounting with timezone-aware submit, start and end times (including
successful jobs). Slurm and PBS opt in; LSF and Kubernetes do not yet. Plugins are
unsupported by default, so incomplete or failure-only history never masquerades as
an empty sample. Unsupported sources return `status: "unsupported"`, no buckets and
a null observation time, with their own UI explanation.

For opted-in drivers, the service computes aggregates from `Batch.finished` only
when the batch has `history`. Each sample must match the source's `cluster_id` and
`username` and carry
`submitted_at`, `started_at`, `ended_at` with timezone offsets, in that order, plus a
known nonnegative integer `gpu_count` to enter a bucket. Null GPU counts are retained
and counted in additive `unknown_gpu_samples` per cluster/login over the same window,
never filled with zero. Twin logins deduplicate these attempts; a known count from
either twin resolves the missing count. Unknown-count jobs with start equal to end
are excluded because they can represent unallocated cancellations. Unsupported
drivers return zero for this count. Older services may omit the count.
No new job field or query is required. Individual missing or invalid times are
still excluded on supported drivers. An unreadable accounting capability remains
`unavailable`, distinct from unsupported drivers and insufficient sample counts.
Older dashboards may omit `wait_history`.

`unknown_gpu_samples` 是新增的可选字段：按集群/登录统计同一 30 天窗口内时间有效但
GPU 数量未知的任务尝试，不填成零 GPU，也不进入百分位分组。同账号重复登录共享去重
计数；任一登录提供已知数量即可消除该尝试的不确定性。GPU 数量未知且开始等于结束的
记录可能是未分配资源的取消，不计入。不支持的驱动返回零，旧服务可以省略此字段。

The window is 30 days by completion time. Buckets are 0, 1, 2, 3–4, 5–8, 9–16, etc.,
separate per cluster/user/QoS/partition. Same-account twins share deduplicated job/start
observations. Percentiles use inclusive linear interpolation and are null below eight
samples. `observed_at` remains the collection time even when stale. A currently
unavailable history capability suppresses the displayed range, although unexpired
samples are retained for recovery. No job identifiers or individual job times appear
in these aggregates.

The new `job_wait_samples` table is created with `CREATE TABLE IF NOT EXISTS`, with
30-day retention. It stores only own-job identifiers, grouping fields and timestamps;
no names, paths or other users' jobs. Source deletion or connection-identity edits
clear that source's samples. Schema, plugin and web API versions are unchanged; no
new event type, capability, attention kind, setting or route is introduced.

### Machine/node identity (0.7, additive)

Node rows may carry `host_addresses: string[]`, explicit IP addresses reported by
the scheduler, and `host_names: string[]`, scheduler-reported hostnames in addition
to the optional node `name`. SSH-source and hand-added probe rows may carry
`ssh_endpoint: {host: string, port: int} | null`, the server endpoint read from the
existing SSH session, and `host_name: string | null`, its probed hostname.
Matching requires both a unique IP and a case-insensitive short-hostname match;
IP-valued names are not corroboration. Missing evidence means no match.
Only hand-added machines and sources with driver `ssh` participate in matching.
SSH sources must retain `last_success`; connection edits invalidate the old link.
Nodes without a display name use their id in the resulting `same_node.name`.

节点可附带 `host_addresses: string[]` 和 `host_names: string[]`（调度器报告的 IP 与
主机名）；SSH 机器可附带 `ssh_endpoint` 和 `host_name: string | null`（探测主机名）。
匹配必须同时满足唯一 IP 与忽略大小写的短主机名一致，IP 形式的名称不算佐证。
缺少证据时不匹配；SSH 数据源必须保留 `last_success`，修改连接会使旧匹配失效。
节点没有显示名称时，`same_node.name` 使用节点 id。

Dashboard instance rows may gain
`same_node: {id, name, cluster_id, cluster_name}` when exactly one collected node
matches. It is derived on dashboard reads, not stored as a durable link; absent
means unmatched. All GPU/utilization summary scopes and new history exclude the
machine's duplicate measurement. Scheduler job allocations keep their existing
meaning; hourly spend is unchanged. Hardware checks still work. API versions,
route ids and SCHEMA_VERSION are unchanged; no table or remote query is added.
See [machine/node accounting](metrics.md#machines-that-are-also-scheduler-nodes)
for matching limits and outage behaviour.

## Styling contract, WEB_API 1

The 0.8 theme keeps the public component DOM and every 0.7 route. `Chips` still uses
`role="tab"` and is drawn as underline tabs. The interface is monochrome: primary buttons,
links, active navigation and tabs, and the focus ring are ink (near-black in light themes,
near-white in dark themes); warning and error text retain their severity colours. Links are
text-coloured and underlined. Primary buttons use `--accent` with `--fg-on-accent` text, which
flips with the theme; buttons, inputs and selects are 32 px rounded rectangles (8 px radius),
and only small filter chips are pills. The legacy names below
still work and resolve to these ink values.

The supported aliases are in `web/src/theme/tokens-compat.css`; the machine-readable
old-to-new map is `web/src/theme/compat-map.json` (also shipped at `/tokens-compat.json`):

| Existing token | Semantic token / value |
| --- | --- |
| `--text` | `--fg-default` |
| `--text-2`, `--text-muted` | `--fg-muted` |
| `--text-3`, `--text-4` | `--fg-subtle` |
| `--surface` | `--bg-surface` |
| `--surface-2` | `--bg-sunken` |
| `--border` | `--border-muted` |
| `--accent` | `--accent-fill` |
| `--accent-soft` | `--accent-bg` |
| `--accent-text` | `--accent-fg` |
| `--accent-hover` | `color-mix(in oklch, var(--accent-fill) 88%, black)` |
| `--gray-soft` | `--status-unknown-bg` |
| `--green`, `--green-soft` | `--status-ok-fg`, `--status-ok-bg` |
| `--amber`, `--amber-soft` | `--status-warn-fg`, `--status-warn-bg` |
| `--red` | `--status-error-fg` |
| `--radius`, `--radius-sm` | 8 px, 6 px (unchanged) |
| `--mono` | System monospace stack, now with CJK fallbacks |

All 19 original names remain supported, plus `--accent-hover` and the previously missing
`--text-muted`. The core Vite dev server warns about legacy colour names in CSS/TSX/JSX
modules outside `web/src`, such as build-time plugins loaded through
`COMPUTEDECK_WEB_PLUGINS`. Core source is excluded. Runtime plugin bundles built with their
own Vite config do not pass through this warning, and production builds do not warn.
Prefer semantic tokens in new code.

`web/src/theme/compat.css` keeps these classes: `panel`, `panel-header`, `panel-note`,
`button`, `primary-button`, `secondary-button`, `primary` (with `button`), `form-error`,
`num`, `spin`, `status green|amber|red`, `table-wrap`, `table`, `compact`, `sub`, `muted`,
`red-text`, `red`, `amber`, `link`, and `banner amber`. The `status green|amber|red`
pills gain a CSS mask only when they contain neither an `<i>` nor an `<svg>` icon.
Uncoloured and `.wait` pills gain no shape; an existing icon keeps its meaning. A `panel`
still owns its heading and padding.
Each host slot is a bare `div.plugin-slot`; empty slots are hidden and have no host
heading, border or padding. A plugin returning its own `Panel` gets exactly one heading.

The root's optional `data-theme="light"` or `data-theme="dark"` forces the theme. Absence
means follow the system; plugins should inherit it. The generated CSS includes an older
WebKit fallback, contrast-more and forced-colours rules. No webfont is loaded. Chinese uses
the same one-line heights as English, no synthesized weight or tracking, and a 1.7 prose
line height (English 1.5). New controls are 32 px tall; Compact makes **table** controls
30 px and rows 36 px, leaving forms alone. Row sizes include the hairline: single/two-line
text rows are 44/64 px in Comfortable, 36/52 px in Compact, and 44/60 px with a coarse pointer.
`table.compact` also selects 36/52 px rows in Comfortable; device Compact and coarse-pointer
minimums still apply. Tables retain collapsed borders, including plugin borders on rows.
The final row keeps a transparent 1 px bottom border for consistent collapsed row heights
in Chromium and WebKit. Table cells inherit the 13 px default but preserve font sizes set
by cell classes, including the `.mono` family and 12 px size; `.num` remains tabular inside
tables. Page and plugin cell-padding rules take precedence over the shared two-line rule.
Padding sets the text-row size, so longer content and stacked cells grow instead of clipping.
Under `@media (pointer: coarse)`, `button`, `input:not([type='checkbox'])`, `select`,
`.button`, `.primary-button`, `.secondary-button`, `.link` and `.switch` receive
`min-height: 44px !important` and `min-width: 44px !important`. These minimums override
ordinary plugin CSS and inline styles, including compact toolbars and `.link` controls
within text; allow room for them in plugin layouts. The basic
button reset still has no border/background/padding; the documented control classes
supply these. Links now have an underline by default, including ordinary `<a>` elements.

`computedeck plugin new hello-example --web` generates the bilingual styling example:
page, overview `Panel`, settings `Panel`, and a banner toggled between null and `banner amber`.
It exercises all eight exported components, the frozen classes, and ordinary links, inputs
and selects. Its example-mode page makes no greeting request. The core UI gate builds this
actual template with the server-plugin requirement removed **only in the test build**, plus
an empty-overview fixture and a page-only fixture. The test-only build flag
`COMPUTEDECK_TEST_PLUGIN_SLOTS=1` shows slots in example mode; regular builds still hide them.

中文：0.8 保留 WEB_API 1 的组件 DOM、旧路由、上表中的 19 个变量和全部公共类，
并补齐 `--accent-hover`、`--text-muted`。界面为单色：主按钮、链接、
当前导航和标签页以及焦点框均为墨色（浅色主题近黑、深色主题近白）；主按钮使用 `--accent` 与
`--fg-on-accent`，文字颜色随主题翻转；按钮、输入框和下拉框为 32 px 圆角矩形（圆角 8 px），
只有小型筛选标签为胶囊形。
旧变量名仍可用，并解析为这些墨色值。普通链接为文字颜色并带下划线。
核心 Vite 开发服务器只对 `web/src` 之外的 CSS/TSX/JSX 模块提示旧颜色变量，
例如通过 `COMPUTEDECK_WEB_PLUGINS` 加载的构建时插件；核心源码不提示。
使用独立 Vite 配置构建的运行时插件包不会经过该检查，生产构建也不提示。
新代码应采用语义变量。
插槽使用无标题、无边框、无内边距的 `div.plugin-slot`，空插槽隐藏，插件的 Panel
自行提供标题。`status green|amber|red` 仅在没有 `<i>` 或 `<svg>` 图标时添加 CSS
掩码形状；无颜色及 `.wait` 标签不添加形状，已有图标保留原意。
根元素的 `data-theme="light|dark"` 强制主题，缺省跟随系统。
兼容 CSS 覆盖旧版 WebKit、增强对比度和强制颜色模式。中文与英文的单行高度相同，
不合成字重、不增加字距，说明文字行高为 1.7；不下载字体。
控件默认 32 像素；紧凑模式只把表格行和控件改为 36/30 像素，表单不受影响，
行高包含分隔线：舒适模式单行/双行为 44/64 像素，紧凑为 36/52 像素，粗指针为
44/60 像素。`table.compact` 在舒适模式下也使用 36/52 像素，设备紧凑模式和粗指针
最小尺寸仍然生效。表格保留折叠边框（包括插件的行边框），末行保留透明的 1 像素底边框，
使 Chromium 和 WebKit 的折叠行高一致。单元格继承 13 像素默认字号，但保留单元格类指定的
字号，包括 `.mono` 的字体及 12 像素字号；表格中的 `.num` 仍使用等宽数字；
页面及插件的单元格内边距优先于通用双行规则。以内边距确定文字行高；更长的内容和
堆叠单元格会自然增高，不裁剪内容。在 `@media (pointer: coarse)` 下，`button`、
`input:not([type='checkbox'])`、`select`、`.button`、`.primary-button`、`.secondary-button`、
`.link` 和 `.switch` 强制使用 `min-height: 44px !important` 与
`min-width: 44px !important`。这些最小尺寸优先于插件的普通 CSS 及内联样式，
包括紧凑工具栏和文字内的 `.link` 控件；插件布局应预留空间。
基础 button reset 不变，尺寸由控件类提供。
`plugin new --web` 生成的双语示例覆盖所有组件、公共类和插槽，横幅可显示或隐藏。
UI 测试构建会启用示例模式插槽并移除示例插件的服务端依赖；正式构建不启用该标志。

### Display primitives and identity (0.8)

The eight `window.ComputeDeck.components` and their DOM remain unchanged. New core
components in `web/src/ui/` are internal; they are not additions to WEB_API 1.
Icon-less green/amber/red compat pills use masks generated from the same SVG definitions
as core `StatusShape`; `compat.css` imports those masks. Their ok/warn/error outlines
changed slightly in 0.8. No frozen class or token is removed.
The dashboard's additive `identity_slots` map uses 1-based slots (1–6), keyed by `cluster_id`
for all source-backed groups (including clouds), or normalized `platform:<name>` for manual
machines; see [configuration](configuration.md#display-identity-and-clock).
Consumers must not infer a status from an identity colour or recompute slots from list order.
The legacy host `format.dateTime` now respects the device's 12/24-hour clock choice;
`format.relativeTime` keeps its existing output contract.

中文：八个插件导出组件及其 DOM 不变，新显示组件仅供核心内部使用。
无图标的兼容状态标签与核心组件共用 SVG 蒙版定义，正常、警告和错误轮廓在 0.8 中略有调整，
没有移除已有类名或令牌。数据源组（含云平台）使用 `cluster_id`，手动机器使用规范化平台键。
仪表盘新增 `identity_slots`，色位为 1–6；不要用颜色推断状态，也不要按列表顺序重新分配。
`format.dateTime` 遵循设备的 12/24 小时设置，`format.relativeTime` 保持原有输出约定。

### The 1.0 look

Plugin pages inherit the 1.0 styling through the same public classes; no class, token or
component is removed and the exported components' DOM is unchanged. What looks different:
`.table` headers are a tinted band with bold dark labels; `.button` is 13 px medium on a
6 px radius and `.button.primary` is a pill; `.chips` inside `.page-tabs` or `.toolbar`
are pill filters; `.panel-header` headings are 20 px and start at the content edge;
`.stats` lays its `.stat` cells out as separate cards; every `details > summary` opens
with the same chevron. The dark palette is lighter (canvas near `#212121`, a darker
sidebar). Version 1.0 preferred Inter and IBM Plex Mono when installed. The window
receives a `computedeck:theme` event after the theme changes.

中文：1.0 的样式通过原有公共类名生效，没有移除任何类名、令牌或组件，导出组件的 DOM 不变。
表头变为带底色的粗体标签，按钮为 13 px、6 px 圆角，主按钮为胶囊形，`.page-tabs` 与
`.toolbar` 中的 `.chips` 为胶囊筛选项，面板标题为 20 px 并与内容左缘对齐，`.stats`
中的各项为独立卡片，所有 `details > summary` 使用同一种箭头。深色主题整体更亮。
主题变化后 `window` 会收到 `computedeck:theme` 事件。

### The card look

Plugin pages inherit the next look through the same public classes; no class, token or
component is removed and the exported components' DOM is unchanged. What looks different:
inside a `.panel`, a `.table-wrap`, `.rows`, `.activity` or `.ranked-bars` block is a card
(surface colour, hairline border, 12 px radius) on a canvas one step away from it, and
`.stat` cells are cards with a 34 px figure under a quieter label. `.table` text is 14 px;
header labels are 13 px, medium and muted. Cells use the muted text colour except the
first column, `.num`, `.key` and anything in `<strong>`, so a row leads with its name and
figures. `.panel-header` headings are 16 px semibold. On macOS, the 3.0 preview prefers
the system fonts for both interface text and code. `--bg-canvas` and `--bg-surface` differ in both themes.
Use `--bg-surface` to group related content.

In the 3.0 preview, primary buttons use `--accent-fill` with `--fg-on-accent`.
Links, focus rings and single-series meters use blue through `--accent-fg`,
`--focus-ring` and `--chart-line`. Selected navigation, filters and table rows
use the neutral `--bg-selected` surface. Buttons have a thin border and a raised
surface. Inputs and selects keep a stronger border. In a `Chips` row, Left, Right, Home and End move to
another tab and choose it; its DOM and roles are unchanged. Row hover applies only where
the pointer can hover.

中文：新外观同样通过原有公共类名生效，没有移除任何类名、令牌或组件，导出组件的 DOM 不变。
`.panel` 内的 `.table-wrap`、`.rows`、`.activity`、`.ranked-bars` 显示为卡片（表面色、细边框、
12 px 圆角），`.stat` 为卡片且数字为 34 px、标签更淡。表格正文为 14 px，表头为 13 px 中等
字重的次要颜色。除首列、`.num`、`.key` 与 `<strong>` 外，单元格使用次要文字颜色。面板标题为
16 px 半粗体。3.0 预览版在 macOS 上优先使用系统界面字体和等宽字体。两种主题下 `--bg-canvas` 与 `--bg-surface`
不再相同。使用 `--bg-surface` 将相关内容归为一组。

3.0 预览版的主按钮使用 `--accent-fill` 和 `--fg-on-accent`。链接、焦点框和单系列用量条分别使用
`--accent-fg`、`--focus-ring` 和 `--chart-line` 对应的蓝色。选中的导航项、筛选项和表格行使用中性灰
`--bg-selected`。按钮使用细边框和浮起的表面色，输入框和下拉框保留较深的边框。在 `Chips` 中，左、
右、Home、End 键会移到另一个标签并选中它；DOM 与角色不变。行的悬停样式只在指针可悬停时生效。

### Text size and touch in 4.0

Sizes of text, rows and controls are now in `rem`, so the shared classes follow the
browser's text size. The pixel sizes on this page hold at its default. On a touch screen
the root size is 8/7 of the browser's, which makes body text 16 px and a `rem` there about
18.3 px. A plugin that sizes its text in `rem` follows both; one that uses pixels keeps the
size it had. Media queries for the width are best written in `em`: the frame changes at
37.5em (phone tabs), 54em (sidebar with names) and 64em (details beside the list).
`--accent-fill` is a blue in both themes, and so is `.button.primary`; `--fg-on-accent`
stays readable on it. The panel headings, classes, tokens and exported components are the
same.

中文：文字、行高和控件尺寸改用 `rem`，公共样式类会跟随浏览器字号；本页的像素尺寸为默认字号下的
数值。触屏上根字号为浏览器字号的 8/7，正文为 16 px，此时 1 rem 约为 18.3 px。插件用 `rem`
设置字号会一同变化，用像素则保持原样。宽度媒体查询建议使用 `em`：框架在 37.5em（手机标签栏）、
54em（带名称的侧栏）和 64em（详情与列表并排）处变化。两种主题下 `--accent-fill` 与主按钮均为蓝色，
文字使用 `--fg-on-accent`。样式类、令牌和导出组件不变。

### Core layers in 0.8

Core uses native modal dialogs for sheets, forms and confirmations, and a
non-modal beside panel from 1024 px (1200 px before 4.0). Installed tool panels use
`#/toolbox?plugin=<tool-id>`; marketplace panels use
`#/toolbox?tab=market&plugin=<name>@<marketplace>` (URL-encode the value).
Back closes an opened panel; a cold link closes to the filtered list.
`layers/*` remains internal: WEB_API 1, exported component DOM, token aliases and
frozen compatibility classes are unchanged. Core notifications now share one
polite region and appear inside the active modal. No default network call or
plugin permission was added.

中文：核心浮层在 1024 px 起（4.0 之前为 1200 px）使用非模态旁侧面板，较窄时以及表单/确认使用原生模态框。
工具与市场插件面板使用上面的 `plugin` 地址，返回关闭面板，直接链接关闭到筛选列表。
`layers/*` 为内部实现；WEB_API 1、导出组件 DOM、令牌别名和兼容样式类均保持不变。
通知共用一个礼貌播报区域并移入活动模态框，未增加默认网络请求或插件权限。

### Chart history and History windows (0.8)

The internal `chart/` kit replaces the core trend chart; it is not added to
`window.ComputeDeck.components`. WEB_API, PLUGIN_API, SCHEMA_VERSION, exported
component DOM, compat tokens/classes and existing route values are unchanged.
`/api/history?chart=1` adds server bucket series and localized summary message codes;
`end` pages only that chart, leaving the legacy points and rollups unchanged.
See [metrics](metrics.md#observed-chart-buckets) for the fields and coverage rules.
New recorded history has `chart_coverage` (allocation/utilisation source counts and
collection intervals). Older records remain readable with unknown coverage.

`/api/events` accepts an optional `until` timestamp (exclusive), alongside the existing
inclusive `since`. Both bounds apply before grouping and pagination, including in
example mode. `#/activity?from=<ISO>&to=<ISO>` uses these bounds; ordinary History
range links retain their meaning.

内部 `chart/` 替代核心趋势图，不扩展 `window.ComputeDeck.components`。各 API 版本、
导出组件 DOM、兼容样式及旧 URL 含义不变。`/api/history?chart=1` 增加服务端分桶和摘要，
`end` 只翻阅图表，不改变旧 `points`、`rollups`。新历史记录保存 `chart_coverage`
（覆盖源数和周期），旧记录缺失部分按未知处理。`/api/events` 新增 `until`（不含），
与原有 `since`（含）均在分组分页前应用，示例模式相同。历史链接的 `from`/`to` 映射
到这两个边界；普通范围链接不变。

Checkpoint compatibility checks pin all eight public component trees to 0.7 markup.
The hello scaffold demonstrates `.spin` on its own fixed-size SVG, as loader icons use
it; a grid-stretched wrapper should not carry the rotation. `--accent-hover` uses the
plain accent when `color-mix()` is unavailable and mixes only inside a feature query. Reserved core
or route-alias page ids are omitted with a console warning naming the plugin; its other
pages and slots still load.
