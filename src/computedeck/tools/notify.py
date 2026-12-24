"""Notifications: send matching events to email, webhooks or channels other plugins add.

A rule picks events (for example ``job.failed`` on one cluster) and channels. Its message
comes from a template, or an AI model writes it from the event's facts and the owner's
instructions. A rule can attach the last lines of the job's log, read over SSH.

Three events are made here and not by a collection, because they are about how things stand:
a paid machine that has begun to sit idle, a cluster that has gone down and a day that has
cost more than the limit.

Each (rule, channel) delivery is stored before its first attempt. A failure that may pass
is retried from that queue later, so a slow or failing channel holds up no other rule,
channel or event, and a restart loses nothing.
"""

import asyncio
import fnmatch
import json
import logging
import math
import re
import secrets
import time
from collections import deque
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote, urlsplit

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .. import attention
from ..demo import dashboard as example_dashboard
from ..demo import notifications as example_notifications
from ..drivers.cloud import instance_lifecycle
from ..errors import SourceError, message
from ..events import FAILURE_OUTCOMES, OUTCOMES, STANDING_TYPES
from ..evidence import job_log
from ..history import day_spend, machine_history
from ..plugins import Plugin, PluginContext, SettingField
from ..store import Store, now, timestamp
from ..summary import fresh, instance_group
from ..toolbox import SettingsError, _coerce
from . import channels, watches
from .channels import Message

NOTIFY_TYPES = ("job.started", "job.finished", "source.failed", "source.recovered", *STANDING_TYPES)

logger = logging.getLogger("computedeck")

DEFAULT_MODEL = "claude-opus-5-5"
DEFAULT_AI_BASE_URL = "https://api.anthropic.com"
DEFAULT_MAX_PER_HOUR = 20
# The AI request, from connecting to the end of the answer; when it runs out the
# template text is sent.
AI_TIMEOUT = 90
# One attempt at sending, likewise.
SEND_TIMEOUT = 30
# Waits before the second and the third attempt at a delivery that failed.
RETRY_DELAYS = (20, 90)
RETRY_POLL = 5
# How often to look for machines gone idle, clusters gone down and a day's cost.
STANDING_POLL = 60
# A paid machine whose GPU use cannot be read is told of once it has run this long.
LONG_RUN = timedelta(hours=24)
# How long handling an event waits for its first attempts. They go on after that,
# so a slow channel holds up the following events this long at most.
FIRST_WAIT = 5
# A delivery still queued after a day (the tool was off, or the service stopped) is
# dropped rather than sent that late.
QUEUE_EXPIRY = 86400
# A missing secret, a bad address or an unknown kind will not fix itself by waiting.
PERMANENT_ERRORS = (
    "credential_unavailable",
    "webhook_url_invalid",
    "channel_kind_unknown",
    "desktop_unavailable",
)

# ---- Messages ----

DEFAULTS: dict[str, dict[str, tuple[str, str]]] = {
    "en": {
        "job.finished": (
            "{job}: {outcome} on {cluster}",
            "{job} ({job_id}): {outcome} on {cluster}.\nState: {state}\n"
            "Exit code: {exit_code}\nEnded: {end}",
        ),
        "job.failed": (
            "{job} failed on {cluster}",
            "{job} ({job_id}) failed on {cluster}.\n\nState: {state}\nExit code: {exit_code}\n"
            "User: {user}\nPartition / QoS: {partition} / {qos}\nGPUs: {gpus}\nNode: {node}\n"
            "Ended: {end}",
        ),
        "job.started": (
            "{job} started on {cluster}",
            "{job} ({job_id}) is running on {node}.\n\nGPUs: {gpus}\nPartition / QoS: "
            "{partition} / {qos}",
        ),
        "job.ended": (
            "{job} left the queue on {cluster}",
            "{job} ({job_id}) is no longer in the queue of {cluster}. Last seen as {state} "
            "after {elapsed}.",
        ),
        "source.failed": ("{source} could not be read", "{source}: {error}"),
        "source.recovered": ("{source} is read again", "{source} is read again."),
        "machine.idle": (
            "{machine} has been idle for {idle} at {price} an hour",
            "GPU use on {machine} has stayed low for {idle}. It still costs {price} an hour.",
        ),
        "machine.idle.unread": (
            "{machine} has been running for {running}",
            "{machine} costs {price} an hour, and ComputeDeck cannot read how busy its GPUs are. "
            "Check that you still need it.",
        ),
        "machine.idle.unpriced": (
            "{machine} has been running for {running}",
            "ComputeDeck cannot read how busy the GPUs of {machine} are, nor what it costs. "
            "Check that you still need it.",
        ),
        "cluster.down": (
            "{cluster} is down",
            "None of the GPU nodes of {cluster} can take work, though its login still answers. "
            "Only its administrator can fix it.",
        ),
        "cost.limit": (
            "Today's cost is over {limit}",
            "About {amount} so far today, over your limit of {limit}; {machine} costs the most "
            "now, at {price} an hour.",
        ),
        "cost.limit.quiet": (
            "Today's cost is over {limit}",
            "About {amount} so far today, over your limit of {limit}; nothing with a price is "
            "running now.",
        ),
    },
    "zh-CN": {
        "job.finished": (
            "{job}：{outcome}（{cluster}）",
            "{job}（{job_id}）：{outcome}（{cluster}）。\n状态：{state}\n退出码：{exit_code}\n结束时间：{end}",
        ),
        "job.failed": (
            "{job} 在 {cluster} 上失败",
            "{job}（{job_id}）在 {cluster} 上失败。\n\n状态：{state}\n退出码：{exit_code}\n"
            "用户：{user}\n分区 / QoS：{partition} / {qos}\nGPU：{gpus}\n节点：{node}\n"
            "结束时间：{end}",
        ),
        "job.started": (
            "{job} 已在 {cluster} 上开始运行",
            "{job}（{job_id}）正在 {node} 上运行。\n\nGPU：{gpus}\n分区 / QoS：{partition} / {qos}",
        ),
        "job.ended": (
            "{job} 已离开 {cluster} 的队列",
            "{job}（{job_id}）已不在 {cluster} 的队列中。最后状态 {state}，运行了 {elapsed}。",
        ),
        "source.failed": ("{source} 读取失败", "{source}：{error}"),
        "source.recovered": ("{source} 已恢复读取", "{source} 已恢复读取。"),
        "machine.idle": (
            "{machine} 已闲置 {idle}，仍按每小时 {price} 计费",
            "{machine} 的 GPU 利用率已持续 {idle} 偏低，仍按每小时 {price} 计费。",
        ),
        "machine.idle.unread": (
            "{machine} 已运行 {running}",
            "{machine} 每小时 {price}，ComputeDeck 读不到它的 GPU 利用率。请确认是否还需要它。",
        ),
        "machine.idle.unpriced": (
            "{machine} 已运行 {running}",
            "ComputeDeck 读不到 {machine} 的 GPU 利用率和价格。请确认是否还需要它。",
        ),
        "cluster.down": (
            "{cluster} 停机",
            "{cluster} 的 GPU 节点都无法运行任务，登录账号仍能连上。需要集群管理员处理。",
        ),
        "cost.limit": (
            "今天的费用超过 {limit}",
            "今天至今约 {amount}，超过了上限 {limit}；目前最花钱的是 {machine}，每小时 {price}。",
        ),
        "cost.limit.quiet": (
            "今天的费用超过 {limit}",
            "今天至今约 {amount}，超过了上限 {limit}；现在没有正在计费的机器。",
        ),
    },
}
OUTCOME_TEXT = {
    "en": {
        "completed": "completed",
        "cancelled": "cancelled",
        "failed": "failed",
        "timeout": "time limit reached",
        "out_of_memory": "out of memory",
        "node_fail": "node failure",
        "boot_fail": "boot failure",
        "deadline": "deadline reached",
        "preempted": "preempted",
        "unknown": "outcome unknown",
    },
    "zh-CN": {
        "completed": "已完成",
        "cancelled": "已取消",
        "failed": "失败",
        "timeout": "达到时间限制",
        "out_of_memory": "内存不足",
        "node_fail": "节点故障",
        "boot_fail": "启动失败",
        "deadline": "达到截止时间",
        "preempted": "被抢占",
        "unknown": "结果未知",
    },
}
PLACEHOLDERS = (
    "event",
    "outcome",
    "source",
    "cluster",
    "user",
    "job",
    "job_id",
    "state",
    "exit_code",
    "reason",
    "node",
    "partition",
    "qos",
    "gpus",
    "elapsed",
    "end",
    "error",
    "machine",
    "idle",
    "running",
    "price",
    "amount",
    "limit",
    "time",
)
# An hourly price as the web app writes it: "€0.40", or "CHF 0.40" for the others.
SYMBOLS = {"USD": "$", "EUR": "€", "GBP": "£", "CNY": "¥"}


def price(cost: float | None, currency: str | None) -> str | None:
    if cost is None:
        return None
    amount = f"{cost:.2f}"
    symbol = SYMBOLS.get(currency or "")
    return f"{symbol}{amount}" if symbol else f"{currency or ''} {amount}".lstrip()


def span(minutes: int | None, language: str) -> str | None:
    """How long, as the web app writes it: "1 h", "1 h 30 min" or "2 d 3 h"."""
    if minutes is None:
        return None
    units = ("天", "小时", "分钟") if language == "zh-CN" else ("d", "h", "min")
    days, hours = minutes // 1440, minutes // 60 % 24
    counts = [days, hours, 0 if days else minutes % 60]
    parts = [f"{count} {unit}" for count, unit in zip(counts, units, strict=True) if count]
    return " ".join(parts) or f"0 {units[2]}"


def moment(value: Any) -> Any:
    """A time as a person reads it, on this computer's clock; a cluster's own words stay."""
    try:
        at = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return value
    return (at.astimezone() if at.tzinfo else at).strftime("%Y-%m-%d %H:%M")


def facts(event: dict[str, Any], language: str = "en") -> dict[str, str]:
    """The flat values templates may use. Missing values read as "—"."""
    data = event.get("data") or {}
    job = data.get("job") or {}
    error = data.get("error")
    if isinstance(error, dict):
        error = ": ".join(str(part) for part in (error.get("code"), error.get("detail")) if part)
    values = {
        "event": event.get("type"),
        "outcome": data.get("outcome"),
        "source": data.get("source_name"),
        "cluster": data.get("source_name") or data.get("cluster_id"),
        "user": job.get("user") or data.get("username"),
        "job": job.get("name") or job.get("id"),
        "job_id": job.get("id"),
        "state": job.get("state"),
        "exit_code": job.get("exit_code"),
        "reason": job.get("reason"),
        "node": job.get("node"),
        "partition": job.get("partition"),
        "qos": job.get("qos"),
        "gpus": job.get("gpu_count"),
        "elapsed": job.get("elapsed"),
        "end": moment(job.get("end")),
        "error": error,
        "machine": data.get("name"),
        "idle": span(data.get("idle_minutes"), language),
        "running": span(data.get("running_minutes"), language),
        "price": price(data.get("hourly_cost"), data.get("currency")),
        "amount": price(data.get("amount"), data.get("currency")),
        "limit": price(data.get("limit"), data.get("currency")),
        "time": moment(event.get("at")),
    }
    if event.get("type") == "job.finished":
        values.update(
            state=data.get("state"),
            exit_code=data.get("exit_code"),
            end=moment(
                data.get("ended_at")
                or (job.get("end") if data.get("outcome") != "unknown" else None)
            ),
        )
    return {key: "—" if value in (None, "") else str(value) for key, value in values.items()}


def render(template: str, values: dict[str, str]) -> str:
    """Replace known ``{name}`` placeholders; anything else stays as written."""
    return re.sub(r"\{(\w+)\}", lambda match: values.get(match[1], match[0]), template)


# ---- Rules and channels ----


class ChannelInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    kind: str = Field(pattern=r"^[a-z][a-z0-9-]*$")
    config: dict[str, Any] = Field(default_factory=dict)


class RuleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    enabled: bool = True
    events: list[str] = Field(default_factory=lambda: ["job.finished"], min_length=1)
    outcomes: list[str] = Field(default_factory=lambda: list(FAILURE_OUTCOMES))
    clusters: list[str] = Field(default_factory=list, max_length=50)
    users: list[str] = Field(default_factory=list, max_length=50)
    name_pattern: str = Field(default="", max_length=200)
    channels: list[str] = Field(min_length=1, max_length=10)
    subject: str = Field(default="", max_length=300)
    body: str = Field(default="", max_length=5000)
    include_log: bool = False
    agent: bool = False
    instructions: str = Field(default="", max_length=2000)


def _prepare(store: Store) -> None:
    with store.db:
        store.db.executescript("""
            CREATE TABLE IF NOT EXISTS notify_channels (id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS notify_rules (id TEXT PRIMARY KEY, data TEXT NOT NULL);
            -- Whether each machine sat idle and each cluster was down at the last look, so
            -- that each beginning is told once, also across a restart.
            CREATE TABLE IF NOT EXISTS notify_standing (
                subject TEXT PRIMARY KEY,
                holds INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS notify_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                at TEXT NOT NULL,
                data TEXT NOT NULL
            );
            -- What each limit on a day's cost has seen of its day (see passed()).
            CREATE TABLE IF NOT EXISTS notify_spend (
                currency TEXT NOT NULL,
                day TEXT NOT NULL,
                told REAL,
                seen REAL NOT NULL
            );
            -- Deliveries not yet sent or given up: the composed message for one channel.
            -- "due" and "created" are Unix times.
            CREATE TABLE IF NOT EXISTS notify_queue (
                rule TEXT NOT NULL,
                event INTEGER NOT NULL,
                channel TEXT NOT NULL,
                attempts INTEGER NOT NULL,
                due REAL NOT NULL,
                created REAL NOT NULL,
                data TEXT NOT NULL,
                PRIMARY KEY (rule, event, channel)
            );
        """)


def migrate_rule(rule: dict[str, Any]) -> dict[str, Any]:
    kinds = rule.get("events", [])
    if not {"job.failed", "job.ended"}.intersection(kinds):
        return rule
    outcomes = [] if "job.ended" in kinds else list(FAILURE_OUTCOMES)
    if "job.finished" in kinds:
        outcomes = rule.get("outcomes", [])
    return {
        **rule,
        "events": list(
            dict.fromkeys(
                "job.finished" if kind in {"job.failed", "job.ended"} else kind for kind in kinds
            )
        ),
        "outcomes": outcomes,
    }


def _rows(store: Store, table: str) -> list[dict[str, Any]]:
    rows = store.db.execute(f"SELECT rowid, data FROM {table} ORDER BY rowid")
    records = [store.record(table, key, data, {"id": str}) for key, data in rows]
    return [record for record in records if record is not None]


def _save(store: Store, table: str, row: dict[str, Any]) -> None:
    with store.db:
        store.db.execute(
            f"INSERT INTO {table} VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            (row["id"], json.dumps(row)),
        )


def _delete(store: Store, table: str, row_id: str) -> bool:
    with store.db:
        return store.db.execute(f"DELETE FROM {table} WHERE id=?", (row_id,)).rowcount == 1


def _write_log(store: Store, entry: dict[str, Any]) -> None:
    # The caller owns the transaction, including when reserving a whole digest.
    store.db.execute("INSERT INTO notify_log (at, data) VALUES (?, ?)", (now(), json.dumps(entry)))
    store.db.execute("DELETE FROM notify_log WHERE id <= (SELECT MAX(id) - 500 FROM notify_log)")


def _log(store: Store, entry: dict[str, Any]) -> None:
    with store.db:
        _write_log(store, entry)


def _recent_log(store: Store, limit: int = 50) -> list[dict[str, Any]]:
    rows = store.db.execute(
        "SELECT id, at, data FROM notify_log ORDER BY id DESC LIMIT ?", (limit,)
    )
    entries = ((row[0], row[1], store.record("notify_log", row[0], row[2], {})) for row in rows)
    return [{"id": key, "at": at, **entry} for key, at, entry in entries if entry is not None]


def _error_code(error: Any) -> str:
    # Only the machine-readable code belongs on health/Activity, never error details.
    code = error.get("code") if isinstance(error, dict) else None
    return (
        code
        if isinstance(code, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,63}", code)
        else "send_failed"
    )


def _delivery_error(error: Any) -> dict[str, Any]:
    """Public delivery context: retain timeout duration, never remote error details."""
    result: dict[str, Any] = {"code": _error_code(error)}
    if isinstance(error, dict) and result["code"] == "send_timeout":
        seconds = error.get("seconds")
        if isinstance(seconds, int | float) and not isinstance(seconds, bool) and seconds >= 0:
            result["seconds"] = seconds
    return result


def delivery_status(store: Store, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Annotate API copies using the retained log; absence is not a delivery verdict."""
    if (
        not rows
        or not store.db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='notify_log'"
        ).fetchone()
    ):
        return rows
    wanted = {key for row in rows for key in row.get("group", {}).get("ids", [row["id"]])}
    by_event: dict[int, set[str]] = {}
    seen: set[tuple[Any, ...]] = set()
    for entry in _recent_log(store, 500):
        status = entry.get("status")
        if entry.get("test") or status not in {
            "sent",
            "failed",
            "suppressed",
            "grouped",
            "dropped",
        }:
            continue
        ids = [entry.get("event")]
        if status in {"grouped", "suppressed"}:
            ids.extend(entry.get("events") or [])
        for event_id in ids:
            if not isinstance(event_id, int) or event_id <= 0 or event_id not in wanted:
                continue
            # Group reservations and channel outcomes are separate facts. A later
            # success replaces an earlier failure only for this rule and channel.
            key = (event_id, entry.get("rule"), entry.get("channel"), status == "grouped")
            if key in seen:
                continue
            seen.add(key)
            by_event.setdefault(event_id, set()).add(status)

    def annotate(row: dict[str, Any]) -> dict[str, Any]:
        group = row.get("group")
        ids = group["ids"] if group else [row["id"]]
        statuses = set().union(*(by_event.get(key, set()) for key in ids))
        result = {**row, "delivery": sorted(statuses)}
        if group:
            result["group"] = {**group, "events": [annotate(child) for child in group["events"]]}
        return result

    return [annotate(row) for row in rows]


def _new_id(name: str) -> str:
    stem = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:30] or "item"
    return f"{stem}-{secrets.token_hex(3)}"


def check_channel(body: ChannelInput) -> dict[str, Any]:
    """Validate a channel's settings against its kind; secrets must be references."""
    try:
        kind = channels.get(body.kind)
    except SourceError as error:
        raise ValueError(error.code) from None
    config: dict[str, Any] = {}
    for field in kind.fields:
        value = _coerce(field, body.config.get(field.key, field.default))
        if field.required and value in (None, ""):
            raise SettingsError("setting_required", setting=field.key)
        config[field.key] = value
    unknown = set(body.config) - {field.key for field in kind.fields}
    if unknown:
        raise SettingsError("setting_unknown", setting=min(unknown))
    if body.kind == "email":
        config["port"] = channels.email_port(config)
    if kind.validate:
        kind.validate(config)
    return config


def check_rule(body: RuleInput, known_channels: set[str]) -> None:
    if any(event not in (*NOTIFY_TYPES, "job.failed", "job.ended") for event in body.events):
        raise ValueError("event_type_unknown")
    if any(outcome not in OUTCOMES for outcome in body.outcomes):
        raise ValueError("setting_invalid")
    if any(channel not in known_channels for channel in body.channels):
        raise ValueError("channel_not_found")
    for value in [*body.clusters, *body.users]:
        if not re.fullmatch(r"[A-Za-z0-9_.@-]{1,80}", value):
            raise ValueError("setting_invalid")


def matches(rule: dict[str, Any], event: dict[str, Any]) -> bool:
    rule = migrate_rule(rule)
    # Pre-upgrade events can still be waiting behind the plugin cursor.
    if event["type"] in {"job.failed", "job.ended"} and "job.finished" in rule.get("events", []):
        data = event.get("data") or {}
        state = str((data.get("job") or {}).get("state", "")).lower()
        outcome = (
            state
            if state in FAILURE_OUTCOMES
            else "failed"
            if event["type"] == "job.failed"
            else "unknown"
        )
        event = {**event, "type": "job.finished", "data": {**data, "outcome": outcome}}
    if not rule.get("enabled", True) or event["type"] not in rule.get("events", []):
        return False
    if rule.get("job") and not watches.covers(rule, event):
        return False
    data = event.get("data") or {}
    job = data.get("job") or {}
    if (
        event["type"] == "job.finished"
        and rule.get("outcomes")
        and (data.get("failure_announced") or data.get("outcome") not in rule["outcomes"])
    ):
        return False
    if rule.get("clusters") and data.get("cluster_id") not in rule["clusters"]:
        return False
    if rule.get("users") and not {job.get("user"), data.get("username")} & set(rule["users"]):
        return False
    pattern = rule.get("name_pattern") or ""
    if pattern and not fnmatch.fnmatch(str(job.get("name") or "").lower(), pattern.lower()):
        return False
    return True


# ---- What is so: paid machines sitting idle, clusters that are down ----

# By subject, whether it is so and the event that says it has begun. True: it is so. False:
# it is not, or no longer. None: too few readings to call a machine idle, which ends nothing.
# A subject that nothing current is known about is left out, so that a login that stopped
# answering neither takes a cluster down nor brings it back.
Standing = dict[str, tuple[bool | None, dict[str, Any]]]


def _begun(kind: str, subject: str, at: str, source_id: str | None, data: dict) -> dict:
    return {
        "key": f"{kind}:{subject}:{at}",
        "type": kind,
        "at": at,
        "source_id": source_id,
        "data": {**data, "observed_at": at},
    }


def machines_idle(dashboard: dict[str, Any], now: datetime) -> Standing:
    """Machines that cost money, measured as the Overview measures them (low_use.py)."""
    sources = {source["id"]: source for source in dashboard["sources"]}
    groups = {key: source["cluster_id"] for key, source in sources.items()}
    result: Standing = {}
    for item in dashboard["instances"]:
        source = sources.get(item.get("source_id"), {})
        if (
            item.get("same_node")
            or not source.get("enabled", True)
            or (item.get("manual") and not item.get("monitoring"))
        ):
            continue
        usage = item.get("low_use") or {}
        paid = (item.get("hourly_cost") or 0) > 0
        holds: bool | None
        # Only a stop that was seen ends it: a check that failed leaves the state unknown.
        if usage.get("state") == "busy" or instance_lifecycle(item.get("state")) == "not_held":
            holds = False
        elif paid and usage.get("state") == "low":
            holds = True
        elif paid and usage.get("reason") == "coverage":
            holds = None
        else:
            continue
        idle = int(usage.get("covered_minutes") or 0)
        event = machine_event(item, source, groups, now, idle_minutes=idle)
        result[f"machine:{item['id']}"] = (holds, event)
    return result


def machine_event(
    item: dict[str, Any],
    source: dict[str, Any],
    groups: dict[str, str],
    now: datetime,
    **minutes: int | None,
) -> dict[str, Any]:
    data = {
        "subject_id": item["id"],
        "name": item["name"],
        "source_name": source.get("name") or item.get("platform"),
        "cluster_id": instance_group(item, groups),
        "username": source.get("username"),
        "hourly_cost": item.get("hourly_cost"),
        "currency": item.get("currency"),
        **minutes,
    }
    source_id = None if item.get("manual") else item.get("source_id")
    return _begun("machine.idle", item["id"], now.isoformat(), source_id, data)


def unwatched_machines(dashboard: dict[str, Any], now: datetime) -> list[dict[str, Any]]:
    """Running machines that cost money and of which machines_idle can tell nothing: their GPU
    use is not known. A cloud machine without a price costs something too."""

    def paid(item: dict[str, Any]) -> bool:
        price = item.get("hourly_cost")
        rented = not item.get("manual") and item.get("metrics_scope") != "host_visible"
        return rented if price is None else price > 0

    sources = {source["id"]: source for source in dashboard["sources"]}
    watched = machines_idle(dashboard, now)
    return [
        item
        for item in dashboard["instances"]
        if paid(item)
        and instance_lifecycle(item.get("state")) == "held"
        and item.get("gpu_count") != 0
        and item.get("gpu_utilization") is None
        and not item.get("same_node")
        and sources.get(item.get("source_id"), {}).get("enabled", True)
        and f"machine:{item['id']}" not in watched
    ]


def machines_long(dashboard: dict[str, Any], now: datetime) -> Standing:
    """The machines of which nobody can say that they sit idle, once they have run for a day."""
    sources = {source["id"]: source for source in dashboard["sources"]}
    groups = {key: source["cluster_id"] for key, source in sources.items()}
    result: Standing = {}
    for item in unwatched_machines(dashboard, now):
        source = sources.get(item.get("source_id"), {})
        since = timestamp(item.get("started_at")) or timestamp(item.get("seen_running_since"))
        # An old list does not say that the machine still runs.
        if not since or (not item.get("manual") and not fresh(source, "instances")):
            continue
        ran = now - datetime.fromisoformat(since)
        minutes = int(ran.total_seconds() // 60)
        event = machine_event(item, source, groups, now, idle_minutes=None, running_minutes=minutes)
        result[f"run:{item['id']}"] = (ran >= LONG_RUN, event)
    return result


def clusters_down(dashboard: dict[str, Any], now: datetime) -> Standing:
    """The fact behind the Overview's "Cluster D is down" (attention.py): no GPU node can
    take work, as read by a login that answers now."""
    sources = {source["id"]: source for source in dashboard["sources"]}
    names: dict[str, str] = {}
    for source in sources.values():
        names.setdefault(source["cluster_id"], source["name"])
    up = {
        source["cluster_id"]: source
        for source in sources.values()
        if source["enabled"]
        and not (source.get("error") or source.get("status") == "error" or source.get("stale"))
        and source.get("last_success")
        and "nodes" in source.get("capabilities", [])
        and source.get("cluster_state") in ("available", "degraded")
    }
    down = {
        sources[item["subject"]["id"]]["cluster_id"]: sources[item["subject"]["id"]]
        for item in attention.derive(dashboard, [], now=now)
        if item["kind"] == "cluster_unavailable"
    }
    result: Standing = {}
    for cluster, source in {**up, **down}.items():
        data = {
            "source_name": names[cluster],
            "cluster_id": cluster,
            "username": source.get("username"),
            "driver": source.get("driver"),
        }
        event = _begun("cluster.down", cluster, source["last_success"], source["id"], data)
        result[f"cluster:{cluster}"] = (cluster in down, event)
    return result


def began(
    told: dict[str, bool], standing: Standing
) -> tuple[list[dict[str, Any]], dict[str, bool]]:
    """The events for what has begun since it was told, and what to remember now.

    A subject seen for the first time is remembered as it is and not announced: what was
    already so when the tool was switched on is not news.
    """
    events, changed = [], {}
    for subject, (holds, event) in standing.items():
        was = told.get(subject)
        holds = bool(was) if holds is None else holds
        if holds and was is False:
            events.append(event)
        if holds != was:
            changed[subject] = holds
    return events, changed


# ---- What is so: a day that has cost more than a limit ----

# The currency of a limit, the day, the limit that day has been told of or had already
# passed when the watch began, and the day's amount at the last look.
Watched = tuple[str, str, float | None, float]


def passed(
    before: Watched | None, currency: str, day: str, amount: float, limit: float
) -> tuple[bool, Watched]:
    """Whether the day has now passed the limit, and what to remember. Once a day, and again
    only when a higher limit is passed too."""
    if before is None:
        # Already over when the watch began is not news.
        return False, (currency, day, limit if amount > limit else None, amount)
    told, seen = before[2:] if before[1] == day else (None, 0.0)
    send = amount > limit and (told is None or (limit > told and seen <= limit))
    return send, (currency, day, limit if send else told, amount)


def cost_events(
    store: Store,
    dashboard: dict[str, Any],
    limits: dict[str, float],
    before: dict[str, Watched],
    now: datetime,
) -> tuple[list[dict[str, Any]], dict[str, Watched]]:
    """The day's amounts as the Cost page has them for Today, and an event for each that passes
    its limit."""
    day = now.astimezone().date()
    midnight = datetime.combine(day, datetime.min.time()).astimezone()
    # As far back as the page reads for Today, so that both find the same.
    hours = max(24, math.ceil((now - midnight).total_seconds() / 3600) + 1)
    spend, partial = day_spend(store.history_rollups(hours, now, dashboard), midnight)
    events, watched = [], {}
    for currency, limit in limits.items():
        amount = round(spend.get(currency, 0), 2)
        send, watched[currency] = passed(
            before.get(currency), currency, day.isoformat(), amount, limit
        )
        if not send:
            continue
        running = [
            machine
            for machine in machine_history(dashboard).values()
            if machine["currency"] == currency
        ]
        most = max(running, key=lambda machine: machine["rate"], default={})
        data = {
            "name": most.get("name"),
            "hourly_cost": most.get("rate"),
            "currency": currency,
            "amount": amount,
            "limit": limit,
            "partial": partial,
        }
        events.append(_begun("cost.limit", currency, now.isoformat(), None, data))
    return events, watched


# ---- Settings ----


def _whole(value: Any, low: int, high: int) -> bool:
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
        and low <= value <= high
        and int(value) == value
    )


def check_ai_base_url(value: Any) -> str:
    """An https address of the AI API without query or fragment; raises ValueError."""
    try:
        url = httpx.URL(value)
        port = url.port
    except (httpx.InvalidURL, TypeError):
        raise ValueError("setting_invalid") from None
    if (
        url.scheme != "https"
        or not re.fullmatch(r"[\w.:-]+", url.host)
        or not (port is None or 0 < port < 65536)
        or url.query
        or url.fragment
    ):
        raise ValueError("setting_invalid")
    return str(value).rstrip("/")


def check_web_address(value: Any) -> None:
    """An http(s) address of the web app, without anything that belongs to a page or login."""
    parsed = urlsplit(str(value))
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.query
        or parsed.fragment
        or any(char.isspace() for char in str(value))
    ):
        raise ValueError("setting_invalid")


def check_settings(saved: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """The settings as used, and the stored values that are not valid.

    Settings saved by an older build were not always checked. An empty rate limit means
    the default and an invalid one falls back to it. An invalid AI address stays unused:
    AI-written rules then send the template text instead of using another provider.
    """
    values, invalid = dict(saved), {}
    limit = saved.get("max_per_hour")
    if limit is None:
        values["max_per_hour"] = DEFAULT_MAX_PER_HOUR
    elif _whole(limit, 0, 100000):
        values["max_per_hour"] = int(limit)
    else:
        values["max_per_hour"] = DEFAULT_MAX_PER_HOUR
        invalid["max_per_hour"] = limit
    base = saved.get("ai_base_url")
    if base in (None, ""):
        values["ai_base_url"] = DEFAULT_AI_BASE_URL
    else:
        try:
            values["ai_base_url"] = check_ai_base_url(base)
        except ValueError:
            invalid["ai_base_url"] = base
    if not isinstance(saved.get("ai_model"), str) or not saved["ai_model"]:
        values["ai_model"] = DEFAULT_MODEL
    if not isinstance(saved.get("ai_key"), str):
        values["ai_key"] = ""
    return values, invalid


# ---- AI summaries ----


async def agent_text(
    settings: dict[str, Any],
    rule: dict[str, Any],
    event: dict[str, Any],
    log: str | None,
    language: str,
) -> str:
    """Ask the configured model for the message body. Raises SourceError on failure."""
    try:
        base = check_ai_base_url(settings.get("ai_base_url") or DEFAULT_AI_BASE_URL)
    except ValueError:
        raise SourceError("webhook_url_invalid") from None
    system = (
        "You write short notifications about compute jobs and data sources for the person "
        "who owns them. Use only the facts and log lines given; say plainly when something "
        "is unknown. Plain text, no Markdown headings. Write in "
        + ("Simplified Chinese." if language == "zh-CN" else "English.")
    )
    parts = [
        "Event facts (JSON):",
        json.dumps(
            {**facts(event, language), "job": (event.get("data") or {}).get("job")},
            ensure_ascii=False,
        ),
    ]
    if event.get("digest"):
        parts += [
            "Other events in this digest (JSON):",
            json.dumps(
                {
                    "count": len(event["digest"]) + 1,
                    "summary": digest_tail(event, language),
                    "sample": [facts(sibling, language) for sibling in event["digest"][:20]],
                },
                ensure_ascii=False,
            ),
        ]
    if log:
        parts += ["Last lines of the job log:", log]
    if rule.get("instructions"):
        parts += ["Instructions from the owner:", str(rule["instructions"])]
    try:
        # One bound for the key, which a keychain may read only after the user answers a
        # prompt, and the whole request; httpx's timeout bounds each read only.
        async with asyncio.timeout(AI_TIMEOUT):
            key = await channels.secret(settings.get("ai_key") or "")
            async with httpx.AsyncClient(timeout=60) as client:
                response = await client.post(
                    f"{base}/v1/messages",
                    headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
                    json={
                        "model": settings.get("ai_model") or DEFAULT_MODEL,
                        # The model's thinking counts too: a low limit leaves no text.
                        "max_tokens": 16000,
                        "system": system,
                        "messages": [{"role": "user", "content": "\n\n".join(parts)}],
                    },
                )
    except TimeoutError:
        raise SourceError("timeout") from None
    except (httpx.HTTPError, httpx.InvalidURL) as error:
        raise SourceError("request_failed", type(error).__name__) from None
    if response.status_code != 200:
        raise SourceError("http_status", status=response.status_code)
    try:
        reply = response.json()
        blocks = reply["content"]
        # A declined or cut-off reply can still hold some text; the template says more.
        if not isinstance(blocks, list) or reply.get("stop_reason") in {"refusal", "max_tokens"}:
            raise ValueError
        text = "".join(block["text"] for block in blocks if block.get("type") == "text")
    except (ValueError, KeyError, TypeError, AttributeError):
        raise SourceError("unexpected_output", command="POST /v1/messages") from None
    if not text.strip():
        raise SourceError("unexpected_output", command="POST /v1/messages")
    return text.strip()


def digest_scope(event: dict[str, Any]) -> str | None:
    """Normal standalone jobs keep their own message, even alongside an array burst."""
    if not event["type"].startswith("job."):
        return None
    data = event.get("data") or {}
    if (data.get("job") or {}).get("array_id"):
        return "arrays"
    return "catchup" if data.get("since") else None


def digest_tail(event: dict[str, Any], language: str) -> str:
    siblings = event.get("digest") or []
    if not siblings:
        return ""
    groups: dict[tuple[str, str, str], list[str]] = {}
    for sibling in siblings:
        data = sibling["data"]
        job = data.get("job") or {}
        key = (
            str(job.get("array_id") or ""),
            str(job.get("name") or job.get("id") or "—"),
            str(data.get("outcome") or ""),
        )
        groups.setdefault(key, []).append(str(job.get("id") or "—").rsplit(":", 1)[-1])
    parts = []
    remaining = 10
    comma, semicolon, left, right = (
        ("，", "；", "（", "）") if language == "zh-CN" else (", ", "; ", " (", ")")
    )
    for (array, name, outcome), ids in list(groups.items())[:10]:
        label = OUTCOME_TEXT.get(language, OUTCOME_TEXT["en"]).get(outcome, outcome)
        shown = ids[:remaining]
        remaining -= len(shown)
        detail = comma.join(shown) + (f"{comma}…" if len(shown) < len(ids) else "")
        detail = semicolon.join(part for part in (label, detail if shown else "") if part)
        parts.append(
            f"{name}"
            + (f" [{array}]" if array else "")
            + f" ×{len(ids)}"
            + (f"{left}{detail}{right}" if detail else "")
        )
    cluster = facts(event)["cluster"]
    omitted = sum(len(ids) for ids in list(groups.values())[10:])
    if omitted:
        parts.append(
            f"另有 {omitted} 个事件" if language == "zh-CN" else f"and {omitted} more events"
        )
    summary = semicolon.join(parts)
    return (
        f"另有 {len(siblings)} 个事件（{cluster}）：{summary}"
        if language == "zh-CN"
        else f"and {len(siblings)} more on {cluster}: {summary}"
    )


def array_text(
    store: Store, event: dict[str, Any], values: dict[str, str], language: str
) -> tuple[str, str]:
    """What became of a whole array, for the watch that followed it."""
    words = OUTCOME_TEXT.get(language, OUTCOME_TEXT["en"])
    counts = watches.array_outcomes(store, event).most_common()
    comma = "，" if language == "zh-CN" else ", "
    result = comma.join(f"{count} {words.get(outcome, outcome)}" for outcome, count in counts)
    name, array, cluster = values["job"], event["data"]["job"]["array_id"], values["cluster"]
    # Elements that ended before ComputeDeck listed them are not counted, so say what is.
    if language == "zh-CN":
        return f"{name}：数组已结束（{cluster}）", f"{name}（{array}）。已观测到的结果：{result}。"
    return f"{name}: array ended on {cluster}", f"{name} ({array}). Seen to end: {result}."


def about(rule: dict[str, Any], event: dict[str, Any]) -> dict[str, Any]:
    """What a message is about, so that the web app can name it in the reader's language."""
    data = event.get("data") or {}
    if event["type"].startswith("source."):
        return {"type": event["type"], "source": str(data.get("source_name") or "—")}
    if event["type"] == "machine.idle":
        kind = "machine.running" if data.get("idle_minutes") is None else event["type"]
        return {"type": kind, "machine": str(data.get("name") or "—")}
    if event["type"] == "cluster.down":
        return {"type": event["type"], "cluster": str(data.get("source_name") or "—")}
    if event["type"] == "cost.limit":
        return {"type": event["type"], "limit": data.get("limit"), "currency": data.get("currency")}
    job = data.get("job") or {}
    result: dict[str, Any] = {
        "type": "array" if rule.get("job") and job.get("array_id") else event["type"],
        "job": str(job.get("name") or job.get("id") or "—"),
        "cluster": str(data.get("source_name") or data.get("cluster_id") or "—"),
    }
    if data.get("outcome"):
        result["outcome"] = data["outcome"]
    # A digest of one array that all ended alike is one thing to say.
    rows = [event, *(event.get("digest") or [])]
    kinds = {
        ((row["data"].get("job") or {}).get("array_id"), row["data"].get("outcome")) for row in rows
    }
    if len(rows) > 1 and len(kinds) == 1 and job.get("array_id"):
        result["tasks"] = len(rows)
    return result


def event_link(settings: dict[str, Any], event: dict[str, Any]) -> str | None:
    """The event in the web app, when the owner has said where they open it."""
    address = str(settings.get("web_address") or "").rstrip("/")
    if not address or not event.get("id"):
        return None
    # History has no panel for what is not a job, so these open the thing itself.
    data = event.get("data") or {}
    if event["type"].startswith("source.") and event.get("source_id"):
        return f"{address}/#/sources?source={quote(event['source_id'], safe='')}"
    if event["type"] == "machine.idle":
        return f"{address}/#/cloud?instance={quote(str(data.get('subject_id')), safe='')}"
    if event["type"] == "cluster.down":
        return f"{address}/#/resources?group={quote(str(data.get('cluster_id')), safe='')}"
    if event["type"] == "cost.limit":
        return f"{address}/#/usage?range=24h"
    return f"{address}/#/activity?event={event['id']}"


async def compose(
    store: Store,
    settings: dict[str, Any],
    rule: dict[str, Any],
    event: dict[str, Any],
    *,
    limit_reached: bool = False,
) -> tuple[Message, list[str]]:
    """The message for one event under one rule, and notes about anything left out."""
    language = store.settings().get("language") or "en"
    kind = event["type"]
    if kind == "cost.limit" and not (event.get("data") or {}).get("name"):
        kind = "cost.limit.quiet"
    if kind == "machine.idle" and event["data"].get("idle_minutes") is None:
        priced = event["data"].get("hourly_cost") is not None
        kind = f"machine.idle.{'unread' if priced else 'unpriced'}"
    defaults = DEFAULTS.get(language, DEFAULTS["en"]).get(kind, ("{event}", "{event}"))
    values = facts(event, language)
    outcome = (event.get("data") or {}).get("outcome")
    if outcome:
        values["outcome"] = OUTCOME_TEXT.get(language, OUTCOME_TEXT["en"]).get(outcome, outcome)
        if outcome == "unknown":
            reasons = {
                "outcomes_unavailable": (
                    "this connection cannot read job accounting",
                    "此连接无法读取任务记账信息",
                ),
                "outside_lookback": (
                    "accounting could not cover the full unobserved period",
                    "记账历史无法覆盖完整的未观测区间",
                ),
            }
            words = reasons.get(
                str((event.get("data") or {}).get("outcome_reason")),
                ("no outcome was reported by this observation", "截至此次观测，调度器尚未报告结果"),
            )
            reason = words[1 if language == "zh-CN" else 0]
            values["outcome"] += f" ({reason})"
    subject = render(rule.get("subject") or defaults[0], values)
    body = render(rule.get("body") or defaults[1], values)
    if rule.get("job") and event["data"]["job"].get("array_id"):
        subject, body = array_text(store, event, values, language)
    notes: list[str] = []
    log = await job_log(store, event) if rule.get("include_log") else None
    if rule.get("include_log") and log is None:
        notes.append("log_unavailable")
    if rule.get("agent"):
        try:
            body = await agent_text(settings, rule, event, log, language)
        except SourceError as error:
            notes.append(f"agent_failed:{error.code}")
    since = (event.get("data") or {}).get("since")
    if since:
        since = moment(since)
        observed = moment(event["data"].get("observed_at") or event["at"])
        window = (
            f"发生在 {since} 至 {observed} 之间，这段时间 ComputeDeck 没有刷新。"
            if language == "zh-CN"
            else f"Happened between {since} and {observed}; ComputeDeck did not read in that time."
        )
        body += f"\n\n{window}"
    if event["type"] == "cost.limit" and event["data"].get("partial"):
        missing = (
            "有些价格或读数缺失，实际金额可能更高。"
            if language == "zh-CN"
            else "Some prices or readings are missing, so the real amount may be higher."
        )
        body += f"\n\n{missing}"
    # The message about a watched array already counts all of its elements.
    tail = "" if rule.get("job") else digest_tail(event, language)
    if tail:
        body += f"\n\n{tail}"
    if link := event_link(settings, event):
        body += f"\n\n{link}"
    if limit_reached:
        notice = (
            "已达到通知上限；后续事件列在动态中。"
            if language == "zh-CN"
            else "Limit reached; further events are listed in Activity."
        )
        body += f"\n\n{notice}"
    if log:
        heading = "任务日志最后几行" if language == "zh-CN" else "Last lines of the job log"
        body = f"{body}\n\n--- {heading} ---\n{log}"
    # Siblings are only needed while composing. Keep queue rows and JSON webhooks lean.
    message_event = {key: value for key, value in event.items() if key != "digest"}
    return Message(subject=subject, body=body, event=message_event), notes


# ---- Plugin ----


Key = tuple[str, int, str]  # rule, event, channel


class Notifier:
    def __init__(self, ctx: PluginContext) -> None:
        self.ctx = ctx
        self.sent: dict[str, deque[float]] = {}
        # Current collection only; share one read across its array and catch-up digests.
        self.digests: dict[
            tuple[str, str | None, str, str],
            tuple[dict[str, Any], dict[str, dict[str, Any]]],
        ] = {}
        # Deliveries being attempted right now, each in its own task.
        self.sending: dict[Key, asyncio.Task[None]] = {}
        # Channels whose last attempt failed but may work later, and until when (Unix
        # time) their new messages wait in the queue instead of being tried at once.
        self.resting: dict[str, float] = {}

    @property
    def store(self) -> Store:
        return self.ctx.store

    def settings(self) -> dict[str, Any]:
        return check_settings(self.ctx.settings())[0]

    def channels(self) -> dict[str, dict[str, Any]]:
        return {row["id"]: row for row in _rows(self.store, "notify_channels")}

    def delivery_failures(self) -> list[dict[str, Any]]:
        """Channels whose latest recorded attempt in the last day failed."""
        latest: dict[str, dict[str, Any]] = {}
        cutoff = (datetime.now(UTC) - timedelta(days=1)).isoformat()
        for entry in _recent_log(self.store, 500):
            channel = entry.get("channel")
            if channel and entry.get("status") in {"sent", "failed"}:
                latest.setdefault(channel, entry)
        for rule_id, event_id, channel_id, raw in self.store.db.execute(
            "SELECT rule, event, channel, data FROM notify_queue"
        ):
            key = (rule_id, event_id, channel_id)
            row = self.store.record("notify_queue", key, raw, {"entry": dict})
            if not row or not row.get("last_attempt_at"):
                continue
            channel = row["entry"].get("channel")
            at = row["last_attempt_at"]
            if channel and at > latest.get(channel, {}).get("at", ""):
                latest[channel] = {"at": at, "status": "failed", "error": row["last_error"]}
        return [
            {
                "channel": channel_id,
                "channel_name": channel["name"],
                "error_code": _error_code(latest[channel_id].get("error")),
                "error": _delivery_error(latest[channel_id].get("error")),
                "at": latest[channel_id]["at"],
            }
            for channel_id, channel in self.channels().items()
            if channel_id in latest
            and latest[channel_id]["status"] == "failed"
            and latest[channel_id]["at"] >= cutoff
        ]

    def rules(self) -> list[dict[str, Any]]:
        return [rule for rule in self.all_rules() if not rule.get("job")]

    def watches(self) -> list[dict[str, Any]]:
        """Rules that follow one job (see watches.py)."""
        return [rule for rule in self.all_rules() if rule.get("job")]

    def all_rules(self) -> list[dict[str, Any]]:
        return [migrate_rule(rule) for rule in _rows(self.store, "notify_rules")]

    def queued(self) -> int:
        return int(self.store.db.execute("SELECT COUNT(*) FROM notify_queue").fetchone()[0])

    async def on_event(self, event: dict[str, Any]) -> None:
        # The runtime advances its persistent event cursor after this returns; by then each
        # delivery is stored, and sent, being sent or waiting for its retry. Cancellation
        # leaves the event pending for delivery after restart. Rules run side by side.
        source = event.get("source_id")
        observed = (event.get("data") or {}).get("observed_at") or event["at"]
        self.digests = {
            key: value
            for key, value in self.digests.items()
            if key[1] == source and key[3] == observed
        }
        await asyncio.gather(
            *(
                self.watch(rule, event) if rule.get("job") else self.deliver(rule, event)
                for rule in self.all_rules()
                if matches(rule, event)
            )
        )

    async def watch(self, rule: dict[str, Any], event: dict[str, Any]) -> None:
        """One message at the end of the job, or of the last element of an array.

        A job that was still queued when it was asked for gets one at its start, too.
        """
        if event["type"] == "job.started":
            await self.deliver(rule, event)
            _save(self.store, "notify_rules", {**rule, "events": ["job.finished"]})
            return
        if watches.live(self.store, event.get("source_id") or "", rule["job"]):
            return
        await self.deliver(rule, event)
        _delete(self.store, "notify_rules", rule["id"])

    def _allowed(self, rule: dict[str, Any]) -> bool:
        limit = self.settings()["max_per_hour"]
        window = self.sent.setdefault(rule["id"], deque())
        cutoff = time.monotonic() - 3600
        while window and window[0] < cutoff:
            window.popleft()
        if len(window) >= limit:
            return False
        window.append(time.monotonic())
        return True

    def _handled(self, rule: dict[str, Any], event: dict[str, Any]) -> bool:
        rows = self.store.db.execute(
            "SELECT data FROM notify_log WHERE CASE WHEN json_valid(data) THEN "
            "json_extract(data, '$.rule')=? AND json_extract(data, '$.event')=? END",
            (rule["id"], event["id"]),
        )
        entries = [json.loads(row[0]) for row in rows]
        if any(
            row.get("status") in {"grouped", "suppressed"}
            or (row.get("status") == "failed" and not row.get("channel"))
            for row in entries
        ):
            return True
        finished = {
            row.get("channel")
            for row in entries
            if row.get("status") in {"sent", "failed", "dropped"}
        }
        queued = {
            row[0]
            for row in self.store.db.execute(
                "SELECT channel FROM notify_queue WHERE rule=? AND event=?",
                (rule["id"], event["id"]),
            )
        }
        return bool(rule.get("channels")) and set(rule["channels"]) <= finished | queued

    def _digest(self, rule: dict[str, Any], event: dict[str, Any]) -> dict[str, Any]:
        scope = digest_scope(event)
        if scope is None:
            return event
        key = (
            rule["id"],
            event.get("source_id"),
            event["type"],
            event["data"].get("observed_at") or event["at"],
        )
        cached = self.digests.get(key)
        if cached is None or cached[0] != rule:
            groups: dict[str, list[dict[str, Any]]] = {}
            for row in self.store.events_in_collection(key[1], key[3], key[2]):
                row_scope = digest_scope(row)
                if row_scope and matches(rule, row):
                    groups.setdefault(row_scope, []).append(row)
            for rows in groups.values():
                rows.sort(
                    key=lambda row: (row["data"].get("outcome") not in FAILURE_OUTCOMES, row["id"])
                )
            digests = {
                name: {**rows[0], **({"digest": rows[1:]} if len(rows) > 1 else {})}
                for name, rows in groups.items()
            }
            self.digests[key] = (dict(rule), digests)
        return self.digests[key][1].get(scope, event)

    async def deliver(self, rule: dict[str, Any], event: dict[str, Any]) -> None:
        """Send one event under one rule to each of the rule's channels.

        Every delivery is queued first, then attempted at once, all channels together. A
        channel whose last attempt failed is not tried again before its retry is due.
        """
        event = self._digest(rule, event)
        if self._handled(rule, event):
            keys = self.store.db.execute(
                "SELECT rule, event, channel FROM notify_queue WHERE rule=? AND event=? AND due<=?",
                (rule["id"], event["id"], time.time()),
            ).fetchall()
            await self._first_attempts([tuple(key) for key in keys])
            return
        entry: dict[str, Any] = {
            "rule": rule["id"],
            "rule_name": rule.get("name"),
            "event": event.get("id"),
            "event_type": event.get("type"),
        }
        siblings = event.get("digest") or []
        if siblings:
            entry.update(
                count=len(siblings) + 1,
                digest=event["id"],
                events=[sibling["id"] for sibling in siblings],
            )
        if not self._allowed(rule):
            _log(self.store, {**entry, "status": "suppressed"})
            return
        reservation = self.sent[rule["id"]][-1]
        try:
            # Put the notice in the last allowed message: never exceed the user's cap.
            mail, notes = await compose(
                self.store,
                self.settings(),
                rule,
                event,
                limit_reached=len(self.sent[rule["id"]]) == self.settings()["max_per_hour"],
            )
            entry["subject"] = mail.subject
            summary = about(rule, event)
            # A rule's own subject is shown as written; an array watch always uses ours.
            if not rule.get("subject") or summary["type"] == "array":
                entry["about"] = summary
            await self._first_attempts(self._queue(rule, event, mail, notes, entry))
        except asyncio.CancelledError:
            # Re-enabling keeps this Notifier. An interrupted event must still be
            # eligible when the runtime retries it with the unchanged cursor.
            self.sent[rule["id"]].remove(reservation)
            raise
        except Exception as error:
            # Unexpected, for example a value an older build saved. Other rules go on, and
            # the log says why this one sent nothing.
            logger.exception("Notification rule %s failed on event %s", rule["id"], event.get("id"))
            detail = f"{type(error).__name__}: {str(error)[:200]}".rstrip(": ")
            _log(
                self.store,
                {**entry, "status": "failed", "error": message("rule_failed", detail=detail)},
            )

    def _queue(
        self,
        rule: dict[str, Any],
        event: dict[str, Any],
        mail: Message,
        notes: list[str],
        entry: dict[str, Any],
    ) -> list[Key]:
        """Store the message for each of the rule's channels, once per channel."""
        clock = time.time()
        keys = []
        with self.store.db:
            for channel_id in dict.fromkeys(rule.get("channels") or []):
                key = (str(rule["id"]), int(event["id"]), str(channel_id))
                # A replayed event: a channel that already has it is not sent it again.
                if self.store.db.execute(
                    "SELECT 1 FROM notify_log WHERE json_valid(data) AND "
                    "CASE WHEN json_valid(data) THEN json_extract(data, '$.rule')=? "
                    "AND json_extract(data, '$.event')=? AND json_extract(data, '$.channel')=? "
                    "AND json_extract(data, '$.status') IN ('sent', 'failed', 'dropped') "
                    "END LIMIT 1",
                    key,
                ).fetchone():
                    continue
                data = {
                    "entry": {**entry, "channel": channel_id},
                    "subject": mail.subject,
                    "body": mail.body,
                    "event": mail.event,
                    "notes": notes,
                }
                self.store.db.execute(
                    "INSERT OR IGNORE INTO notify_queue VALUES (?, ?, ?, 0, ?, ?, ?)",
                    (*key, max(clock, self.resting.get(key[2], 0)), clock, json.dumps(data)),
                )
                keys.append(key)
            if event.get("digest"):
                _write_log(self.store, {**entry, "status": "grouped"})
        return keys

    async def _first_attempts(self, keys: list[Key]) -> None:
        """Start the first attempts and wait for them, for FIRST_WAIT at most.

        The deliveries are stored, so an attempt may go on after this returns: a slow
        channel holds up the following events by FIRST_WAIT at most. A channel that is
        resting after a failure, or still busy with an earlier message, is not waited for.
        """
        clock = time.time()
        busy = {key[2] for key in self.sending}
        started, waited = [], []
        for key in keys:
            if self.resting.get(key[2], 0) > clock:
                continue  # it waits in the queue for the channel's retry
            task = self._start(key)
            if task is not None:
                started.append(task)
                if key[2] not in busy:
                    waited.append(task)
        try:
            if waited:
                await asyncio.wait(waited, timeout=FIRST_WAIT)
        except asyncio.CancelledError:
            # Stopping: these attempts end as well; their deliveries stay queued.
            for task in started:
                task.cancel()
            await asyncio.gather(*started, return_exceptions=True)
            raise

    def _start(self, key: Key) -> asyncio.Task[None] | None:
        """Start an attempt at a queued delivery, unless one is running already."""
        if key in self.sending:
            return None
        task = asyncio.create_task(self._attempt(key))
        self.sending[key] = task
        task.add_done_callback(lambda _: self.sending.pop(key, None))
        return task

    async def _attempt(self, key: Key) -> None:
        """Try a queued delivery once; it is then sent, failed, or due again later."""
        row = self.store.db.execute(
            "SELECT attempts, data FROM notify_queue WHERE rule=? AND event=? AND channel=?", key
        ).fetchone()
        if row is None:  # sent or given up meanwhile
            return
        attempts = row[0] + 1
        data = self.store.record("notify_queue", key, row[1], {"subject": str, "body": str})
        if data is None:
            self._forget(key)
            return
        channel = self.channels().get(key[2])
        error: dict[str, Any] | None
        if channel is None:
            error, retry = message("channel_not_found"), False
        else:
            mail = Message(subject=data["subject"], body=data["body"], event=data["event"])
            error, retry = await send_once(channel, mail)
        if error is None:
            self.resting.pop(key[2], None)
        elif retry:
            self.resting[key[2]] = time.time() + RETRY_DELAYS[0]
            if attempts <= len(RETRY_DELAYS):
                data["last_error"] = _delivery_error(error)
                data["last_attempt_at"] = now()
                with self.store.db:
                    self.store.db.execute(
                        "UPDATE notify_queue SET attempts=?, due=?, data=? "
                        "WHERE rule=? AND event=? AND channel=?",
                        (
                            attempts,
                            time.time() + RETRY_DELAYS[attempts - 1],
                            json.dumps(data),
                            *key,
                        ),
                    )
                return
        self._finish(
            key,
            {
                **data["entry"],
                "channel_name": channel.get("name") if channel else None,
                "status": "failed" if error else "sent",
                "error": error,
                "notes": data["notes"],
            },
        )

    def _forget(self, key: Key) -> None:
        """Drop a queued delivery whose stored message cannot be read (counted in health)."""
        with self.store.db:
            self.store.db.execute(
                "DELETE FROM notify_queue WHERE rule=? AND event=? AND channel=?", key
            )

    def _finish(self, key: Key, entry: dict[str, Any]) -> None:
        with self.store.db:
            self.store.db.execute(
                "DELETE FROM notify_queue WHERE rule=? AND event=? AND channel=?", key
            )
            _log(self.store, entry)

    def start_due(self) -> list[asyncio.Task[None]]:
        """Start an attempt at each queued delivery that is due, and return them; drop
        the deliveries queued for too long."""
        clock = time.time()
        rows = self.store.db.execute(
            "SELECT rule, event, channel, created, data FROM notify_queue WHERE due <= ? "
            "ORDER BY due",
            (clock,),
        ).fetchall()
        started = []
        for rule_id, event_id, channel_id, created, data in rows:
            key = (rule_id, event_id, channel_id)
            if key in self.sending:
                continue
            if created < clock - QUEUE_EXPIRY:
                record = self.store.record("notify_queue", key, data, {"entry": dict})
                if record is None:
                    self._forget(key)
                    continue
                entry = {**record["entry"], "status": "dropped"}
                self._finish(key, {**entry, "error": message("delivery_expired")})
            elif task := self._start(key):
                started.append(task)
        return started

    def close_lost_watches(self) -> None:
        """End each watch whose job's ending can no longer arrive: it was not delivered
        (see the silent events in events.py) or its source is gone."""
        # An ending that is stored and not yet handled is still on its way.
        if (self.store.plugin_cursor(self.ctx.id) or 0) < self.store.last_event_id():
            return
        language = self.store.settings().get("language") or "en"
        for rule in self.watches():
            source_id = rule.get("source_id")
            if not source_id:
                continue
            source = self.store.source(source_id)
            entry = {"rule": rule["id"], "rule_name": rule.get("name")}
            if source is None:
                if source_id in self.store.unreadable.get("sources", ()):
                    continue
                error = message("source_not_found")
                _log(self.store, {**entry, "status": "dropped", "error": error})
            elif source["enabled"] and watches.gone(self.store, rule):
                subject, body = watches.lost_text(rule, str(source.get("name")), language)
                entry.update(event=0, event_type="job.finished", subject=subject)
                entry["about"] = {
                    "type": "lost",
                    "job": str(rule.get("name")),
                    "cluster": str(source.get("name")),
                }
                self._queue(rule, {"id": 0}, Message(subject=subject, body=body), [], entry)
            else:
                continue
            _delete(self.store, "notify_rules", rule["id"])

    async def retry_loop(self) -> None:
        """Retry queued deliveries when due, including those a stop or restart left."""
        try:
            while True:
                self.close_lost_watches()
                self.start_due()
                await asyncio.sleep(RETRY_POLL)
        except asyncio.CancelledError:
            await self.stop()
            raise

    def note_standing(self, current: datetime | None = None) -> None:
        """Record an event for each machine newly idle or running for a day, cluster newly down
        and day newly over its limit; rules hear of it as of any other event."""
        rows = self.store.db.execute("SELECT subject, holds FROM notify_standing")
        told = {subject: bool(holds) for subject, holds in rows}
        dashboard, current = self.store.dashboard(), current or datetime.now(UTC)
        events, changed = began(
            told,
            {
                **machines_idle(dashboard, current),
                **machines_long(dashboard, current),
                **clusters_down(dashboard, current),
            },
        )
        # The cost is watched while there is a limit and a rule that asks to hear of it.
        limits = self.store.settings()["cost_limits"]
        asked = any(
            rule.get("enabled", True) and "cost.limit" in rule.get("events", [])
            for rule in self.rules()
        )
        before = {row[0]: tuple(row) for row in self.store.db.execute("SELECT * FROM notify_spend")}
        cost, watched = (
            cost_events(self.store, dashboard, limits, before, current)
            if limits and asked
            else ([], {})
        )
        if not changed and watched == before:
            return
        # Together or not at all: an event recorded twice would be sent twice.
        with self.store.transaction():
            self.store.add_events([*events, *cost])
            self.store.db.executemany(
                "INSERT OR REPLACE INTO notify_standing VALUES (?, ?)", changed.items()
            )
            self.store.db.execute("DELETE FROM notify_spend")
            self.store.db.executemany(
                "INSERT INTO notify_spend VALUES (?, ?, ?, ?)", watched.values()
            )

    async def standing_loop(self) -> None:
        try:
            while True:
                self.note_standing()
                await asyncio.sleep(STANDING_POLL)
        except asyncio.CancelledError:
            # Switched off: what is so by the time it is on again is not news.
            if not self.ctx.enabled:
                with self.store.db:
                    self.store.db.execute("DELETE FROM notify_standing")
                    self.store.db.execute("DELETE FROM notify_spend")
            raise

    async def stop(self) -> None:
        """End the attempts still running (the tool is switched off or the service stops);
        their deliveries stay queued for later."""
        tasks = list(self.sending.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def send_once(channel: dict[str, Any], mail: Message) -> tuple[dict[str, Any] | None, bool]:
    """One attempt, cut off after SEND_TIMEOUT.

    Returns the error as a message (None when sent) and whether trying again later may help.
    """
    try:
        kind = channels.get(channel["kind"])
        async with asyncio.timeout(SEND_TIMEOUT):
            await kind.send(channel.get("config") or {}, mail)
    except TimeoutError:
        return message("send_timeout", seconds=SEND_TIMEOUT), True
    except SourceError as error:
        return error.message(), error.code not in PERMANENT_ERRORS
    except Exception as error:
        return message("send_failed", detail=type(error).__name__), False
    return None, False


def sample_event(kind: str = "job.finished", outcome: str = "failed") -> dict[str, Any]:
    """An example used by "Send test" and previews when no real event matches."""
    if kind in STANDING_TYPES:
        machine = {"name": "gpu-box", "hourly_cost": 0.4, "currency": "USD"}
        samples: dict[str, dict[str, Any]] = {
            "machine.idle": {**machine, "idle_minutes": 60},
            "cluster.down": {"source_name": "Cluster A", "cluster_id": "cluster-a"},
            "cost.limit": {**machine, "amount": 31.2, "limit": 30},
        }
        return {"id": 0, "type": kind, "at": now(), "source_id": None, "data": samples[kind]}
    return {
        "id": 0,
        "type": kind,
        "at": now(),
        "source_id": None,
        "data": {
            "outcome": outcome,
            "state": outcome.upper() if outcome != "unknown" else None,
            "exit_code": None
            if outcome == "unknown"
            else "0:0"
            if outcome == "completed"
            else "1:0",
            "observed_at": now(),
            "ended_at": now(),
            "source_name": "Cluster A",
            "cluster_id": "cluster-a",
            "username": "alice",
            "job": {
                "id": "cluster-a:12345",
                "name": "example / test notification",
                "user": "alice",
                "state": outcome.upper(),
                "exit_code": "0:0" if outcome == "completed" else "1:0",
                "partition": "gpu",
                "qos": "normal",
                "gpu_count": 4,
                "node": "node001",
                "elapsed": "01:02:03",
                "end": now(),
            },
        },
    }


def setup(ctx: PluginContext) -> None:
    notifier = Notifier(ctx)
    ctx.on_startup(lambda: _prepare(ctx.store))
    ctx.on_event(notifier.on_event, types=(*NOTIFY_TYPES, "job.failed", "job.ended"))
    ctx.background(notifier.retry_loop)
    ctx.background(notifier.standing_loop)

    def validate_settings(values: dict[str, Any]) -> dict[str, Any]:
        if not _whole(values.get("max_per_hour", DEFAULT_MAX_PER_HOUR), 0, 100000):
            raise ValueError("setting_invalid")
        if values.get("ai_base_url"):
            check_ai_base_url(values["ai_base_url"])
        if values.get("web_address"):
            check_web_address(values["web_address"])
        return values

    ctx.validator = validate_settings

    def health() -> dict[str, Any]:
        log = _recent_log(ctx.store, 1)
        channels, rules = len(notifier.channels()), len(notifier.rules())
        queued = notifier.queued()
        invalid = check_settings(ctx.settings())[1]
        en = f"{channels} channel{'s' * (channels != 1)} · {rules} rule{'s' * (rules != 1)}"
        zh = f"{channels} 个渠道 · {rules} 条规则"
        if queued:
            en += f" · {queued} waiting to be sent"
            zh += f" · {queued} 条待发送"
        labels = {field.key: field.label for field in ctx.plugin.settings}
        # What is used in place of a saved value that is not valid.
        instead = {
            "max_per_hour": {
                "en": f"using {DEFAULT_MAX_PER_HOUR}",
                "zh-CN": f"改用 {DEFAULT_MAX_PER_HOUR}",
            },
            "ai_base_url": {
                "en": "AI-written rules send the template text",
                "zh-CN": "AI 撰写的规则改发模板内容",
            },
        }
        for key, value in invalid.items():
            label, shown = labels[key], str(value)[:80]
            en += f" · saved “{label['en']}” {shown} is not valid; {instead[key]['en']}"
            zh += f" · 保存的“{label['zh-CN']}” {shown} 无效，{instead[key]['zh-CN']}"
        return {
            "channels": channels,
            "rules": rules,
            "queued": queued,
            "invalid_settings": {key: str(value)[:80] for key, value in invalid.items()},
            "last": log[0] if log else None,
            "delivery_failures": notifier.delivery_failures(),
            "summary": {"en": en, "zh-CN": zh},
        }

    ctx.health = health

    def public(watch: dict[str, Any]) -> dict[str, Any]:
        shown = {key: watch.get(key) for key in ("id", "name", "job", "channels")}
        return {**shown, "starts": "job.started" in watch["events"]}

    def bad_request(error: ValueError) -> HTTPException:
        # The parameters say which field the form marks.
        params = getattr(error, "params", {})
        return HTTPException(422, message(str(error) or "setting_invalid", **params))

    @ctx.router.get("")
    async def overview(demo: bool = False) -> dict[str, Any]:
        # Example data never shows the real rules, whose buttons would change them.
        shown = (
            example_notifications()
            if demo
            else {
                "channels": list(notifier.channels().values()),
                "rules": notifier.rules(),
                "watches": [public(rule) for rule in notifier.watches()],
                "log": _recent_log(ctx.store),
            }
        )
        dashboard = example_dashboard() if demo else ctx.store.dashboard()
        return {
            **shown,
            "unwatched": [
                item["name"] for item in unwatched_machines(dashboard, datetime.now(UTC))
            ],
            "kinds": [
                {
                    "kind": kind.kind,
                    "label": kind.label,
                    "fields": [field.model_dump() for field in kind.fields],
                }
                for kind in channels.kinds()
                if kind.available()
            ],
            "event_types": list(NOTIFY_TYPES),
            "placeholders": list(PLACEHOLDERS),
            "ai_ready": bool(ctx.settings().get("ai_key")),
        }

    @ctx.router.post("/channels", status_code=201)
    async def add_channel(body: ChannelInput) -> dict[str, Any]:
        try:
            config = check_channel(body)
        except ValueError as error:
            raise bad_request(error) from None
        # "This computer" keeps the one name that rules and watches look for.
        first = body.kind == "desktop" and "desktop" not in notifier.channels()
        channel_id = "desktop" if first else _new_id(body.name)
        row = {"id": channel_id, "name": body.name, "kind": body.kind, "config": config}
        _save(ctx.store, "notify_channels", row)
        return row

    @ctx.router.put("/channels/{channel_id}")
    async def update_channel(channel_id: str, body: ChannelInput) -> dict[str, Any]:
        if channel_id not in notifier.channels():
            raise HTTPException(404, message("channel_not_found"))
        try:
            config = check_channel(body)
        except ValueError as error:
            raise bad_request(error) from None
        row = {"id": channel_id, "name": body.name, "kind": body.kind, "config": config}
        _save(ctx.store, "notify_channels", row)
        return row

    @ctx.router.delete("/channels/{channel_id}")
    async def delete_channel(channel_id: str, detach: bool = False) -> dict[str, bool]:
        """Remove a channel. With ``detach`` also take it out of the rules and watches that
        use it; one that sent only there is removed with it."""
        using = [rule for rule in notifier.all_rules() if channel_id in rule.get("channels", [])]
        if using and not detach:
            raise HTTPException(409, message("channel_in_use"))
        if not _delete(ctx.store, "notify_channels", channel_id):
            raise HTTPException(404, message("channel_not_found"))
        for rule in using:
            rest = [item for item in rule["channels"] if item != channel_id]
            if rest:
                _save(ctx.store, "notify_rules", {**rule, "channels": rest})
            else:
                _delete(ctx.store, "notify_rules", rule["id"])
        with ctx.store.db:
            ctx.store.db.execute("DELETE FROM notify_queue WHERE channel=?", (channel_id,))
        return {"deleted": True}

    @ctx.router.post("/channels/{channel_id}/test")
    async def test_channel(channel_id: str) -> dict[str, Any]:
        channel = notifier.channels().get(channel_id)
        if channel is None:
            raise HTTPException(404, message("channel_not_found"))
        await send_test(channel)
        return {"sent": True}

    async def send_test(channel: dict[str, Any]) -> None:
        language = ctx.store.settings().get("language") or "en"
        mail = Message(
            subject="ComputeDeck test" if language != "zh-CN" else "ComputeDeck 测试消息",
            body=(
                "This channel works. Rules that use it will send messages like this one."
                if language != "zh-CN"
                else "这个渠道可以正常发送。使用它的规则会发送类似的消息。"
            ),
        )
        error, _ = await send_once(channel, mail)
        _log(
            ctx.store,
            {
                "channel": channel["id"],
                "channel_name": channel.get("name"),
                "status": "failed" if error else "sent",
                "error": error,
                "subject": mail.subject,
                "test": True,
            },
        )
        if error:
            raise HTTPException(502, error)

    def rule_row(rule_id: str, body: RuleInput) -> dict[str, Any]:
        try:
            check_rule(body, set(notifier.channels()))
        except ValueError as error:
            raise bad_request(error) from None
        row = {"id": rule_id, **body.model_dump()}
        # A channel listed twice still gets one message.
        row["channels"] = list(dict.fromkeys(row["channels"]))
        return migrate_rule(row)

    @ctx.router.post("/rules", status_code=201)
    async def add_rule(body: RuleInput) -> dict[str, Any]:
        if "desktop" in body.channels:
            await add_desktop()
        row = rule_row(_new_id(body.name), body)
        _save(ctx.store, "notify_rules", row)
        return row

    @ctx.router.put("/rules/{rule_id}")
    async def update_rule(rule_id: str, body: RuleInput) -> dict[str, Any]:
        if not any(rule["id"] == rule_id for rule in notifier.rules()):
            raise HTTPException(404, message("rule_not_found"))
        if "desktop" in body.channels:
            await add_desktop()
        row = rule_row(rule_id, body)
        _save(ctx.store, "notify_rules", row)
        return row

    @ctx.router.delete("/rules/{rule_id}")
    @ctx.router.delete("/watches/{rule_id}")
    async def delete_rule(rule_id: str) -> dict[str, bool]:
        if not _delete(ctx.store, "notify_rules", rule_id):
            raise HTTPException(404, message("rule_not_found"))
        return {"deleted": True}

    @ctx.router.get("/watches")
    async def list_watches() -> dict[str, Any]:
        """The jobs being followed, and where a message about another one can go."""
        return {
            "watches": [public(rule) for rule in notifier.watches()],
            "channels": [
                {key: channel.get(key) for key in ("id", "name", "kind")}
                for channel in notifier.channels().values()
            ],
            "desktop": channels.get("desktop").available(),
            "failing": [row["channel"] for row in notifier.delivery_failures()],
        }

    @ctx.router.post("/watches", status_code=201)
    async def add_watch(body: watches.WatchInput) -> dict[str, Any]:
        """Follow one job or array until it ends; a job that still waits, from its start."""
        followed = watches.live(ctx.store, body.source_id, body.job)
        if not followed:
            raise HTTPException(409, message("job_not_listed"))
        if not body.channels:
            await add_desktop()
        name = str(followed[0].get("name") or body.job)[:80]
        starts = ["job.started"] if watches.waits(followed, body.job) else []
        rule = RuleInput(
            name=name,
            events=[*starts, "job.finished"],
            outcomes=[],
            channels=body.channels or ["desktop"],
        )
        same = next((row["id"] for row in notifier.watches() if row["job"] == body.job), None)
        row = {**rule_row(same or _new_id(name), rule), "job": body.job}
        row["source_id"] = body.source_id
        _save(ctx.store, "notify_rules", row)
        return public(row)

    async def add_desktop() -> None:
        if "desktop" in notifier.channels():
            return
        if not channels.get("desktop").available():
            raise HTTPException(409, message("desktop_unavailable"))
        chinese = ctx.store.settings().get("language") == "zh-CN"
        name = "这台电脑" if chinese else "This computer"
        row = {"id": "desktop", "name": name, "kind": "desktop", "config": {}}
        # Nothing is sent here: a test goes out only when the user asks for one.
        _save(ctx.store, "notify_channels", row)

    @ctx.router.post("/rules/preview")
    async def preview(body: RuleInput) -> dict[str, Any]:
        """Render a rule's message for its latest matching event, or an example, without sending.

        The AI step is skipped here so a preview never sends event data anywhere.
        """
        rule = migrate_rule({"id": "preview", **body.model_dump(), "agent": False})
        event = next(
            (
                row
                for row in ctx.store.recent_events(200, listed_only=False)
                if matches({**rule, "enabled": True}, row)
            ),
            None,
        )
        mail, notes = await compose(
            ctx.store,
            notifier.settings(),
            rule,
            event or sample_event(rule["events"][0], next(iter(rule["outcomes"]), "failed")),
        )
        return {
            "subject": mail.subject,
            "body": mail.body,
            "example": event is None,
            "notes": notes,
        }


plugin = Plugin(
    id="notify",
    setup=setup,
    name={"en": "Notifications", "zh-CN": "提醒"},
    description={
        "en": "A desktop notification, email or webhook message when jobs fail, start or end, "
        "a connection stops working, a machine sits idle, a cluster goes down or a day costs "
        "more than you set. Rules choose the events; an AI model can write the message.",
        "zh-CN": "任务失败、开始或结束，读取连接出错，机器闲置，集群停机或一天花费超过上限时，"
        "发桌面通知、邮件或 Webhook 消息。规则决定哪些事件要提醒；也可以让 AI 模型撰写提醒内容。",
    },
    default_enabled=False,
    page="notify",
    icon="bell",
    permissions=(
        {
            "en": "shows notifications on the computer that runs ComputeDeck",
            "zh-CN": "在运行 ComputeDeck 的电脑上显示通知",
        },
        {
            "en": "sends email through the SMTP server you set, and posts to the webhooks you set",
            "zh-CN": "通过你设置的 SMTP 服务器发邮件，并向你设置的 Webhook 发送消息",
        },
        {
            "en": "reads the last lines of a job's log over SSH, when a rule asks for it",
            "zh-CN": "在规则要求时，通过 SSH 读取任务日志的最后几行",
        },
        {
            "en": "sends the event, and the log lines if included, to the AI provider when a "
            "rule uses an AI-written message",
            "zh-CN": "规则使用 AI 撰写时，把事件信息（以及附带的日志）发送给 AI 服务商",
        },
    ),
    settings=(
        SettingField(
            key="max_per_hour",
            label={"en": "Messages per rule per hour", "zh-CN": "每条规则每小时最多发送"},
            kind="number",
            default=20,
            hint={
                "en": "More are skipped and listed as suppressed, so a wave of failures "
                "does not flood the inbox.",
                "zh-CN": "超出的会被跳过并记为“已抑制”，避免大批失败时刷屏。",
            },
        ),
        SettingField(
            key="web_address",
            label={"en": "Address of this page", "zh-CN": "本页面的地址"},
            placeholder="http://127.0.0.1:8710",
            hint={
                "en": "Adds a link to the job to each message. Use the address that works "
                "where you read them.",
                "zh-CN": "在每条消息中附上指向任务的链接。请填写你阅读消息时能打开的地址。",
            },
        ),
        SettingField(
            key="ai_key",
            label={"en": "AI API key", "zh-CN": "AI API 密钥"},
            kind="credential",
            placeholder="env:ANTHROPIC_API_KEY",
            hint={
                "en": "Only needed for rules with an AI-written message.",
                "zh-CN": "只有使用 AI 撰写提醒的规则需要。",
            },
        ),
        SettingField(
            key="ai_model",
            label={"en": "AI model", "zh-CN": "AI 模型"},
            default=DEFAULT_MODEL,
        ),
        SettingField(
            key="ai_base_url",
            label={"en": "AI API address", "zh-CN": "AI API 地址"},
            default="https://api.anthropic.com",
            hint={
                "en": "An Anthropic Messages API endpoint; must use https.",
                "zh-CN": "Anthropic Messages API 地址，必须使用 https。",
            },
        ),
    ),
)
