"""The last collection in a terminal: ``status``, ``jobs``, ``gpus`` and ``wait``.

These commands read the database the service writes. They need no open page and no access
token, never connect to a cluster and never change anything. A figure means what it means in
the web app: ``4+`` is a known part of an unknown total, and ``-`` is not known.
"""

import argparse
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from typing import Any

from . import paths
from .summary import PENDING, RUNNING, fresh, gpu_allocation

Row = dict[str, Any]
# Two missed heartbeats and some slack: the service writes one each minute.
ALIVE_SECONDS = 180
POLL_SECONDS = 5.0
# `wait` results. A shell reads 0 as success, and timeout(1) uses 124.
SUCCEEDED, FAILED, NOT_FOUND, UNKNOWN, TIMED_OUT = 0, 1, 2, 3, 124
_COLORS = {"red": "31", "green": "32", "yellow": "33", "dim": "2", "bold": "1"}
# A state has the name and colour it has in the web app: red where the reader must act,
# yellow where it mends itself or warns. A failed connection's is in ``_failure``.
_ATTENTION = {
    "source_stale": "no recent update",
    "cluster_unavailable": "cluster down",
    "cluster_degraded": "partly down",
    "capability_regressed": "data missing",
    "partial_data": "some data missing",
    "instance_low_use": "idle",
    "instance_ssh_failed": "not connected",
    "service_loop_failed": "background task failed",
    "database_damaged": "the database is damaged",
    "backup_failed": "the daily backup failed",
    "unreadable_rows": "unreadable rows",
    "notification_failed": "delivery failed",
    "plugin_error": "plugin error",
}
# Worst first: a cluster shows the state of its worst login.
_STATES = (
    ("error", "not connected", "red"),
    ("unavailable", "cluster down", "red"),
    ("interrupted", "interrupted", "yellow"),
    ("stale", "no recent update", "yellow"),
    ("degraded", "partly down", "yellow"),
    ("waiting", "not read yet", "dim"),
    ("ok", "connected", "green"),
    ("disabled", "paused", "dim"),
)
_MENDING = {"interrupted", "limiting requests", "failing on its side"}


def _failure(error: Any) -> str:
    """What a failed connection is, as ``web/src/standing.ts`` has it."""
    error = error if isinstance(error, dict) else {}
    status = str(error.get("status")) if error.get("code") == "http_status" else ""
    if error.get("code") == "collection_interrupted":
        return "interrupted"
    if status == "429":
        return "limiting requests"
    return "failing on its side" if status.startswith("5") else "not connected"


# ---- Text ----


def plain(value: Any) -> str:
    """Remote text without characters that could move the cursor, recolor or hide a line."""
    return "".join(ch if ch.isprintable() else "\ufffd" for ch in str(value or ""))


def paint(text: str, color: str) -> str:
    if not sys.stdout.isatty() or os.environ.get("NO_COLOR") or os.environ.get("TERM") == "dumb":
        return text
    return f"\x1b[{_COLORS[color]}m{text}\x1b[0m"


def width(text: str) -> int:
    """Terminal columns: East Asian wide characters take two, combining marks none."""
    return sum(
        0 if unicodedata.combining(ch) else 2 if unicodedata.east_asian_width(ch) in "WF" else 1
        for ch in re.sub(r"\x1b\[\d+m", "", text)
    )


def table(header: list[str], rows: Iterable[list[str]], *, right: Iterable[int] = ()) -> str:
    """Aligned columns under a dim header; ``right`` lists the numeric columns."""
    lines = [[paint(title, "dim") for title in header], *rows]
    widths = [max(width(line[index]) for line in lines) for index in range(len(header))]
    numeric = set(right)
    result = []
    for line in lines:
        cells = []
        for index, cell in enumerate(line):
            gap = " " * (widths[index] - width(cell))
            cells.append(gap + cell if index in numeric else cell + gap)
        result.append("  ".join(cells).rstrip())
    return "\n".join(result)


def partial(total: Any, known: Any) -> str:
    """A total, or the known part of an unknown one as a lower bound; as in the web app."""
    if total is not None:
        return str(total)
    return f"{known}+" if known else "-"


def duration(seconds: float) -> str:
    minutes = max(0, int(seconds // 60))
    days, hours = minutes // 1440, minutes // 60 % 24
    if days:
        return f"{days} d {hours} h"
    return f"{hours} h {minutes % 60} min" if hours else f"{minutes} min"


def _since(value: Any, now: datetime) -> float | None:
    try:
        return (now - datetime.fromisoformat(value)).total_seconds()
    except (TypeError, ValueError):
        return None


def age(value: Any, now: datetime) -> str:
    seconds = _since(value, now)
    if seconds is None:
        return "never"
    return "just now" if seconds < 60 else f"{duration(seconds)} ago"


# ---- Data ----


class Snapshot:
    """What the service last stored, or the built-in example."""

    def __init__(
        self,
        dashboard: Row,
        attention: list[Row],
        alive_at: str | None,
        now: datetime,
        faults_at: str | None = None,
    ):
        # When the service wrote down its own errors, which only it knows.
        self.faults_at = faults_at
        self.data = dashboard
        self.attention = [item for item in attention if item["muted"] is None]
        self.now = now
        # None: the example, which no service collects.
        self.alive_at = alive_at
        self.sources = {source["id"]: source for source in dashboard["sources"]}
        self.names: dict[str, str] = {}
        for source in dashboard["sources"]:
            self.names.setdefault(source["cluster_id"], plain(source["name"]))
        self.example = dashboard.get("mode") == "demo"

    @property
    def running(self) -> bool:
        seconds = _since(self.alive_at, self.now)
        return self.example or (seconds is not None and seconds < ALIVE_SECONDS)

    def note(self) -> str | None:
        """What a reader must know before trusting any figure below."""
        if self.example:
            return "Example data."
        if self.running:
            return None
        last = f" (last seen {age(self.alive_at, self.now)})" if self.alive_at else ""
        return f"The service is not running{last}: these are old figures. Start computedeck serve."

    def cluster(self, cluster_id: str) -> str:
        return self.names.get(cluster_id, plain(cluster_id))


def load(example: bool) -> Snapshot | None:
    if example:
        from . import demo

        data = demo.dashboard()
        return Snapshot(data, data["attention"], None, demo.now())
    from . import attention, drivers
    from .store import Store

    path = paths.data_dir() / "computedeck.sqlite"
    if not path.is_file():
        print(
            f"Nothing has been collected in {paths.data_dir()} yet.\n"
            "Start ComputeDeck and add a source: computedeck serve --open\n"
            "Or look at example data: add --example to this command.",
            file=sys.stderr,
        )
        return None
    store = Store(path, readonly=True)
    try:
        now = datetime.now(UTC)
        data = store.dashboard()
        faults = store.faults()
        items = attention.derive(
            data,
            [drivers.describe(name) for name in drivers.names()],
            now=now,
            state=store.attention_state(),
            unreadable_rows=store.unreadable_rows(),
            loop_errors=faults.get("loop_errors"),
            plugin_status=faults.get("plugins"),
        )
        return Snapshot(data, items, store.service_alive_at(), now, faults.get("at"))
    finally:
        store.db.close()


def _find_clusters(snapshot: Snapshot, wanted: str | None) -> set[str] | None:
    """Cluster ids a ``--cluster`` value names: an id, or part of a name. None is all."""
    if wanted is None:
        return None
    text = wanted.lower()
    exact = {key for key, name in snapshot.names.items() if text in (key.lower(), name.lower())}
    return exact or {key for key, name in snapshot.names.items() if text in name.lower()}


def _unknown_cluster(snapshot: Snapshot, wanted: str) -> int:
    names = ", ".join(sorted(set(snapshot.names.values()))) or "none"
    print(f"No cluster matches {plain(wanted)!r}. Known: {names}", file=sys.stderr)
    return 2


def _print_note(snapshot: Snapshot) -> None:
    if note := snapshot.note():
        print(paint(note, "dim" if snapshot.example else "yellow"), file=sys.stderr)


def _dump(value: Any) -> int:
    print(json.dumps(value, ensure_ascii=False, indent=2))
    return 0


# ---- status ----


def _color(row: Row) -> str:
    if row["kind"] == "source_failed":
        return "yellow" if row["problem"] in _MENDING else "red"
    return "red" if row["severity"] == "error" and row["kind"] != "source_stale" else "yellow"


def _state(sources: list[Row]) -> str:
    states = set()
    for source in sources:
        if not source["enabled"]:
            states.add("disabled")
        elif source.get("status") == "error" or source.get("error"):
            interrupted = _failure(source.get("error")) == "interrupted"
            states.add("interrupted" if interrupted else "error")
        elif not source.get("last_success"):
            states.add("waiting")
        elif source.get("stale"):
            states.add("stale")
        elif source.get("cluster_state") in ("unavailable", "degraded"):
            states.add(source["cluster_state"])
        else:
            states.add("ok")
    return next(state for state, _, _ in _STATES if state in states)


def _attention_row(item: Row, snapshot: Snapshot) -> Row:
    message = item["message"]
    name = plain(message.get("channel") or message.get("name"))
    detail = next(
        (
            plain(entry.get("detail") or f"HTTP {entry['status']}")
            for entry in item.get("details") or []
            if isinstance(entry, dict) and (entry.get("detail") or entry.get("status"))
        ),
        None,
    )
    if item["kind"] == "source_failed":
        problem = _failure(next(iter(item.get("details") or []), None))
    else:
        problem = _ATTENTION.get(item["kind"], item["kind"].replace("_", " "))
    return {
        "kind": item["kind"],
        "severity": item["severity"],
        "name": name,
        "problem": problem,
        "detail": detail,
        # A plugin's error has no time of its own: the time it was written down.
        "since": item.get("since")
        or item.get("observed_at")
        or (snapshot.faults_at if item["kind"] == "plugin_error" else None),
    }


def status_data(snapshot: Snapshot) -> Row:
    summary = snapshot.data["summary"]
    clusters = []
    for key, name in snapshot.names.items():
        group = summary["groups"].get(key)
        if group is None:
            continue
        sources = [source for source in snapshot.sources.values() if source["cluster_id"] == key]
        nodes = group["nodes"]
        seen = [source["last_success"] for source in sources if source["enabled"]]
        clusters.append(
            {
                "id": key,
                "name": name,
                "state": _state(sources),
                "my_gpus": group["allocated"],
                "my_gpus_known": group["known_allocated"],
                "free_gpus": nodes["unallocated"],
                "allocated_gpus": nodes["allocated"],
                "usable_gpus": nodes["usable"],
                # The oldest login decides how old the row is.
                "updated_at": min(seen) if seen and all(seen) else None,
            }
        )
    return {
        "service_running": None if snapshot.example else snapshot.running,
        "gpus_in_use": summary["allocated"],
        "gpus_in_use_known": summary["known_allocated"],
        "gpus_queued": summary["requested"],
        "gpus_queued_known": summary["known_requested"],
        "running_jobs": summary["running"],
        "running_jobs_known": summary["known_running"],
        "pending_jobs": summary["pending"],
        "pending_jobs_known": summary["known_pending"],
        "clusters": clusters,
        "attention": [_attention_row(item, snapshot) for item in snapshot.attention],
    }


def status(args: argparse.Namespace) -> int:
    snapshot = load(args.example)
    if snapshot is None:
        return 1
    data = status_data(snapshot)
    if args.json:
        return _dump(data)
    _print_note(snapshot)
    if not snapshot.names and not snapshot.data["instances"]:
        print("No sources yet. Add one: computedeck serve --open")
        return 0
    figures = (
        ("GPUs in use", data["gpus_in_use"], data["gpus_in_use_known"]),
        ("GPUs queued", data["gpus_queued"], data["gpus_queued_known"]),
        ("running jobs", data["running_jobs"], data["running_jobs_known"]),
        ("queued jobs", data["pending_jobs"], data["pending_jobs_known"]),
    )
    print(
        "   ".join(
            f"{paint(partial(total, known), 'bold')} {name}" for name, total, known in figures
        )
    )
    labels = {key: (label, color) for key, label, color in _STATES}
    if data["clusters"]:
        print()
        rows = []
        for item in data["clusters"]:
            capacity = item["usable_gpus"]
            rows.append(
                [
                    item["name"],
                    partial(item["my_gpus"], item["my_gpus_known"]),
                    partial(item["free_gpus"], None),
                    f"{item['allocated_gpus']} / {capacity}"
                    if capacity is not None and item["allocated_gpus"] is not None
                    else "-",
                    paint(*labels[item["state"]]),
                    age(item["updated_at"], snapshot.now),
                ]
            )
        print(
            table(
                ["SOURCE", "MY GPUS", "FREE", "ALLOCATED", "STATE", "UPDATED"],
                rows,
                right=(1, 2, 3),
            )
        )
    if data["attention"]:
        print(f"\n{paint('Needs attention', 'bold')} ({len(data['attention'])})")
        for item in data["attention"]:
            color = _color(item)
            detail = f" ({item['detail']})" if item["detail"] else ""
            since = paint(age(item["since"], snapshot.now), "dim")
            print(f"  {paint('●', color)} {item['name']}: {item['problem']}{detail}  {since}")
    return 0


# ---- jobs ----


def local_id(job: Row) -> str:
    """The scheduler's own id, without the cluster it is stored under."""
    return str(job["id"]).rsplit(":", 1)[-1]


def _job_state(job: Row) -> str:
    state = str(job.get("state") or "").upper()
    return "running" if state in RUNNING else "pending" if state in PENDING else state.lower()


def jobs_data(snapshot: Snapshot, state: str, clusters: set[str] | None, query: str) -> list[Row]:
    summary = snapshot.data["summary"]["jobs"]
    listed, current = set(summary["listed_ids"]), set(summary["current_ids"])
    if state == "failed":
        jobs = snapshot.data["recent_failures"]
    else:
        jobs = [
            job
            for job in snapshot.data["jobs"]
            if job["id"] in listed and state in ("all", _job_state(job))
        ]
    rows = []
    for job in jobs:
        if clusters is not None and job["cluster_id"] not in clusters:
            continue
        cluster = snapshot.cluster(job["cluster_id"])
        fields = ("name", "user", "partition", "qos", "node")
        texts = [local_id(job), cluster, *(str(job.get(field) or "") for field in fields)]
        if query and not any(query.lower() in text.lower() for text in texts):
            continue
        rows.append(
            {
                "id": local_id(job),
                "name": plain(job["name"]),
                "cluster": cluster,
                "cluster_id": job["cluster_id"],
                "user": job.get("user"),
                "state": _job_state(job),
                "partition": job.get("partition"),
                "qos": job.get("qos"),
                "gpus": job.get("gpu_count"),
                "gpu_type": job.get("gpu_type"),
                "node": job.get("node"),
                "reason": job.get("reason"),
                "exit_code": job.get("exit_code"),
                "exit_status": job.get("exit_status"),
                "exit_signal": job.get("exit_signal"),
                "elapsed": job.get("elapsed"),
                "submitted_at": job.get("submitted_at"),
                "started_at": job.get("started_at"),
                "ended_at": job.get("ended_at") or job.get("end"),
                "array_id": job.get("array_id"),
                "observed_at": job.get("observed_at"),
                # Last known: its login has no current job list.
                "current": state == "failed" or job["id"] in current,
            }
        )
    rank = {"running": 0, "pending": 1}
    if state != "failed":
        rows.sort(key=lambda row: (not row["current"], rank.get(row["state"], 2)))
    return rows


def _gpus(row: Row) -> str:
    if row["gpus"] is None:
        return "-"
    model = f" {plain(row['gpu_type'])}" if row["gpu_type"] and row["gpus"] else ""
    return f"{row['gpus']}{model}"


def _exit(row: Row) -> str:
    if row["exit_signal"]:
        return f"signal {row['exit_signal']}"
    if row["exit_status"]:
        return f"exit {row['exit_status']}"
    # A job stopped by the scheduler has no code of its own; its node may be the cause.
    return plain(row["node"])


def _place_and_time(row: Row, now: datetime) -> tuple[str, str]:
    state = row["state"]
    if state == "pending":
        where, clock = plain(row["reason"]), _since(row["submitted_at"], now)
        spent = f"waited {duration(clock)}" if clock is not None else "-"
    elif state == "running":
        where, spent = plain(row["node"]), plain(row["elapsed"])
    else:
        where = _exit(row)
        spent = age(row["ended_at"], now) if row["ended_at"] else plain(row["elapsed"])
    return where or "-", spent or "-"


def _job_line(same: list[Row], now: datetime) -> list[str]:
    """One job, or the elements of an array that ``_fold_key`` puts together."""
    row, count = same[0], len(same)
    state, name = row["state"], row["name"]
    gpus = _gpus(row)
    if count > 1:
        active = count if state == "running" else 0
        name += f" ({count} jobs, {active} running)" if active else f" ({count} jobs)"
        known = [item["gpus"] for item in same if item["gpus"] is not None]
        total = sum(known) if len(known) == count else None
        models = {item["gpu_type"] for item in same}
        model = f" {plain(row['gpu_type'])}" if len(models) == 1 and row["gpu_type"] else ""
        gpus = partial(total, sum(known))
        gpus += model if gpus not in ("-", "0") else ""
    where, spent = (
        values[0] if len(set(values)) == 1 else "varies"
        for values in zip(*(_place_and_time(item, now) for item in same), strict=True)
    )
    color = "green" if state == "running" else "dim" if state == "pending" else "red"
    shown = {"pending": "queued"}.get(state, state.replace("_", " "))
    if not row["current"]:
        shown, color = f"{shown} (last known)", "yellow"
    job_id = str(row["array_id"]) if count > 1 else row["id"]
    return [
        plain(job_id),
        name,
        row["cluster"],
        gpus,
        paint(shown, color),
        where,
        spent,
    ]


def _fold_key(row: Row) -> tuple[Any, ...]:
    """What elements of an array must share to be shown as one line."""
    fields = ("cluster_id", "array_id", "state", "current", "exit_status", "exit_signal")
    return tuple(row[field] for field in fields)


def jobs(args: argparse.Namespace) -> int:
    snapshot = load(args.example)
    if snapshot is None:
        return 1
    clusters = _find_clusters(snapshot, args.cluster)
    if clusters is not None and not clusters:
        return _unknown_cluster(snapshot, args.cluster)
    rows = jobs_data(snapshot, args.state, clusters, args.query or "")
    if args.json:
        return _dump(rows)
    _print_note(snapshot)
    # Elements alike in state, age of the listing and outcome are one line, in the first's place.
    folded: dict[Any, list[Row]] = {}
    for index, row in enumerate(rows):
        key = _fold_key(row) if row["array_id"] else index
        folded.setdefault(key, []).append(row)
    if folded:
        print(
            table(
                ["JOB", "NAME", "CLUSTER", "GPUS", "STATE", "NODE OR REASON", "TIME"],
                [_job_line(same, snapshot.now) for same in folded.values()],
            )
        )
    else:
        print("No matching jobs." if args.query or args.cluster else "No jobs.")
    missing = [
        snapshot.sources[source_id]
        for source_id in snapshot.data["summary"]["jobs"]["missing_source_ids"]
        if source_id in snapshot.sources
        and (clusters is None or snapshot.sources[source_id]["cluster_id"] in clusters)
    ]
    if missing:
        names = ", ".join(
            plain(
                f"{source['name']} · {source['username']}"
                if source.get("username")
                else source["name"]
            )
            for source in missing
        )
        print(f"Not counted, because their job list is not current: {names}", file=sys.stderr)
    return 0


# ---- gpus ----


def _models(value: Any) -> list[str]:
    return [model.strip() for model in str(value or "").split(",") if model.strip()]


def gpus_data(snapshot: Snapshot, model: str, clusters: set[str] | None) -> list[Row]:
    """Free GPUs by cluster and model, then by machine. An unread node makes a figure a
    lower bound (``partial``) instead of a smaller exact number."""
    wanted = model.lower()
    groups: dict[tuple[str, str], Row] = {}
    collected = set()
    for node in snapshot.data["nodes"]:
        source = snapshot.sources.get(node["source_id"])
        cluster_id = node["cluster_id"]
        if source is None or not source["enabled"]:
            continue
        if clusters is not None and cluster_id not in clusters:
            continue
        collected.add(cluster_id)
        count, used = node.get("gpu_count"), node.get("gpu_allocated")
        kinds = _models(node.get("gpu_type"))
        if count == 0 or (wanted and not any(wanted in kind.lower() for kind in kinds)):
            continue
        row = groups.setdefault(
            (cluster_id, plain(node.get("gpu_type")) or "unknown model"),
            {
                "place": snapshot.cluster(cluster_id),
                "kind": "cluster",
                "model": plain(node.get("gpu_type")) or None,
                "free": 0,
                "free_on_one_node": 0,
                "usable": 0,
                "partial": False,
                "current": True,
                "observed_at": node.get("observed_at"),
            },
        )
        row["current"] = row["current"] and fresh(source, "nodes")
        row["observed_at"] = min(
            filter(None, (row["observed_at"], node.get("observed_at"))), default=None
        )
        if node.get("health") in ("unavailable", "on_demand"):
            continue
        # A node with several models does not say which of them are free.
        known = count is not None and used is not None and count >= used and len(kinds) < 2
        if node.get("health") != "usable" or not known:
            row["partial"] = True
            continue
        free = count - used
        row["free"] += free
        row["usable"] += count
        row["free_on_one_node"] = max(row["free_on_one_node"], free)
    rows = list(groups.values())
    for item in snapshot.data["instances"]:
        source = snapshot.sources.get(item["source_id"])
        # Rented instances are already yours; only machines read over SSH have GPUs to share.
        if item.get("metrics_scope") != "host_visible" or (source and not source["enabled"]):
            continue
        if clusters is not None and (source is None or source["cluster_id"] not in clusters):
            continue
        if wanted and wanted not in str(item.get("gpu_type") or "").lower():
            continue
        count, used = item.get("gpu_count"), gpu_allocation(item)
        known = count is not None and used is not None and count >= used
        free = count - used if known else 0
        rows.append(
            {
                "place": plain(item["name"]),
                "kind": "machine",
                "model": plain(item.get("gpu_type")) or None,
                "free": free,
                "free_on_one_node": free,
                "usable": count,
                "partial": not known,
                # A machine entered by hand has only its own last check to go by.
                "current": known
                and (
                    item.get("state") == "running" if source is None else fresh(source, "instances")
                ),
                "observed_at": item.get("observed_at"),
                **(
                    {"automatic_reading": bool(item.get("monitoring"))}
                    if item.get("manual")
                    else {}
                ),
            }
        )
    if not wanted:
        for key, name in snapshot.names.items():
            source = next(s for s in snapshot.sources.values() if s["cluster_id"] == key)
            if source["kind"] != "cluster" or key in collected:
                continue
            if clusters is None or key in clusters:
                rows.append(
                    {
                        "place": name,
                        "kind": "cluster",
                        "model": None,
                        "free": 0,
                        "free_on_one_node": 0,
                        "usable": None,
                        "partial": True,
                        "current": False,
                        "observed_at": None,
                    }
                )
    rows.sort(key=lambda row: (not row["current"], -row["free"], row["place"]))
    return rows


def _updated(row: Row, at: datetime) -> str:
    """When a place was read, and why that may not hold any more."""
    read = row["observed_at"] or row["current"]
    said = age(row["observed_at"], at) if read else "not read"
    if row.get("automatic_reading") is False:
        said += ", automatic reading off"
    elif read and not row["current"]:
        said += ", not current"
    return said if row["current"] else paint(said, "yellow")


def gpus(args: argparse.Namespace) -> int:
    snapshot = load(args.example)
    if snapshot is None:
        return 1
    clusters = _find_clusters(snapshot, args.cluster)
    if clusters is not None and not clusters:
        return _unknown_cluster(snapshot, args.cluster)
    rows = gpus_data(snapshot, args.model or "", clusters)
    # Only a current figure can say that a request fits.
    fits = [row for row in rows if row["current"] and row["free"] >= (args.count or 0)]
    if args.count:
        rows = fits
    result = 0 if fits or not args.count else 1
    if args.json:
        _dump(rows)
        return result
    _print_note(snapshot)
    if not rows:
        what = f"{args.count} free " if args.count else ""
        model = f"{plain(args.model)} " if args.model else ""
        print(f"No place with {what}{model}GPUs in the last collection.")
        return result
    lines = []
    for row in rows:
        known = row["free"] if row["partial"] else None
        lines.append(
            [
                row["place"],
                row["model"] or "-",
                paint(
                    partial(None if row["partial"] else row["free"], known),
                    "bold" if row["free"] else "dim",
                ),
                str(row["free_on_one_node"]) if row["free"] or not row["partial"] else "-",
                "-" if row["usable"] is None else str(row["usable"]),
                _updated(row, snapshot.now),
            ]
        )
    print(
        table(
            ["PLACE", "MODEL", "FREE", "ON ONE NODE", "USABLE", "UPDATED"], lines, right=(2, 3, 4)
        )
    )
    print(
        paint("Free is what the scheduler reported, not what your limits allow.", "dim"),
        file=sys.stderr,
    )
    return result


# ---- wait ----


def _matches_id(job: Row, wanted: str) -> bool:
    return wanted in (local_id(job), str(job["id"])) or str(job.get("array_id") or "") == wanted


def _live(store: Any, source_ids: Iterable[str], wanted: str) -> list[Row]:
    """Jobs not known to have ended: listed, or gone and awaiting the scheduler's accounting."""
    return [
        job
        for source_id in source_ids
        for snapshot in [store.snapshot(source_id) or {}]
        for job in [*(snapshot.get("jobs") or []), *(snapshot.get("lifecycle_pending") or [])]
        if _matches_id(job, wanted)
    ]


def _endings(store: Any, wanted: str, clusters: set[str], after_id: int | None) -> dict[str, str]:
    """The newest recorded outcome of each job that ``wanted`` names."""
    result: dict[str, str] = {}
    for event in store.query_events(5000, types=["job.finished"], q=wanted, after_id=after_id):
        job = event["data"].get("job") or {}
        if event["data"].get("cluster_id") in clusters and _matches_id(job, wanted):
            result.setdefault(job["id"], str(event["data"].get("outcome") or "unknown"))
    return result


def _ambiguous(snapshot: Snapshot, wanted: str, places: set[str]) -> int:
    names = ", ".join(sorted(snapshot.cluster(place) for place in places))
    print(f"Job {plain(wanted)} exists on {names}. Choose one with --cluster.", file=sys.stderr)
    return NOT_FOUND


def wait(
    args: argparse.Namespace,
    *,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """Block until a job ends. The service must keep collecting; this only reads."""
    from .store import Store

    path = paths.data_dir() / "computedeck.sqlite"
    if not path.is_file():
        load(False)
        return UNKNOWN
    store = Store(path, readonly=True)
    try:
        # Before the first look at the jobs, so that an ending in between is not missed.
        first_event = store.last_event_id()
        snapshot = load(False)
        assert snapshot is not None
        found = _find_clusters(snapshot, args.cluster)
        if found is not None and not found:
            return _unknown_cluster(snapshot, args.cluster)
        clusters = found if found is not None else set(snapshot.names)
        sources = {
            source["id"]: source.get("last_attempt")
            for source in snapshot.sources.values()
            if source["enabled"] and source["cluster_id"] in clusters
        }
        if _unreadable(store, sources):
            return UNKNOWN
        jobs = _live(store, sources, args.job)
        if not jobs and (ended := _endings(store, args.job, clusters, None)):
            # It ended before the command started: the recorded ending is the answer.
            places = {job_id.rsplit(":", 1)[0] for job_id in ended}
            if len(places) > 1:
                return _ambiguous(snapshot, args.job, places)
            return _report(args.job, list(ended.values()))
        _print_note(snapshot)
        if not jobs and not (sources and snapshot.running):
            if any(snapshot.sources[key].get("status") != "ready" for key in sources):
                return _unchecked(args.job)
            print(f"Job {plain(args.job)} is not in the last collection.", file=sys.stderr)
            return NOT_FOUND
        if not args.quiet and not jobs:
            print(f"Job {plain(args.job)} is not listed yet; checking again.", file=sys.stderr)
        deadline = None if args.timeout is None else clock() + args.timeout * 60
        ids: set[str] = set()
        array = told = False
        while True:
            jobs = _live(store, sources, args.job)
            if jobs and not ids:
                places = {job["cluster_id"] for job in jobs}
                if len(places) > 1:
                    return _ambiguous(snapshot, args.job, places)
                clusters = places
                sources = {job["source_id"]: None for job in jobs}
                if not args.quiet:
                    print(
                        f"Waiting for {plain(jobs[0]['name'])} ({plain(args.job)}) on "
                        f"{snapshot.cluster(jobs[0]['cluster_id'])}.",
                        file=sys.stderr,
                    )
            ids.update(job["id"] for job in jobs)
            array = array or any(str(job.get("array_id") or "") == args.job for job in jobs)
            current = {source_id: store.source(source_id) for source_id in sources}
            if not jobs:
                ended = _endings(store, args.job, clusters, first_event)
                if ids:
                    # A collection stores a job's ending together with the list that no longer
                    # has it, so an ending that is not here now will not come.
                    listed = all(store.snapshot(key) is not None for key in sources)
                    if ids <= ended.keys() or listed:
                        if _unreadable(store, sources):
                            return UNKNOWN
                        if array:
                            # Elements that ended before the command started count as well.
                            ended = _endings(store, args.job, clusters, None)
                        outcomes = {**ended, **dict.fromkeys(ids - ended.keys(), "unknown")}
                        return _report(args.job, list(outcomes.values()))
                if any(source is None or not source["enabled"] for source in current.values()):
                    print("Its source was removed or switched off.", file=sys.stderr)
                    return UNKNOWN
                # One finished attempt at every login since the start: it is not there,
                # unless one of them failed.
                if not ids and all(
                    source.get("last_attempt") != sources[key] and source.get("status") != "syncing"
                    for key, source in current.items()
                    if source
                ):
                    if any(
                        source and source.get("status") != "ready" for source in current.values()
                    ):
                        return _unchecked(args.job)
                    print(f"No cluster lists job {plain(args.job)}.", file=sys.stderr)
                    return NOT_FOUND
            seconds = _since(store.service_alive_at(), datetime.now(UTC))
            stopped = seconds is None or seconds >= ALIVE_SECONDS
            if stopped and not told and snapshot.running:
                print("The service stopped; waiting for it to start again.", file=sys.stderr)
            told = stopped
            if deadline is not None and clock() >= deadline:
                print(f"Still not finished after {args.timeout:g} min.", file=sys.stderr)
                return TIMED_OUT
            sleep(POLL_SECONDS)
    finally:
        store.db.close()


def _unchecked(job: str) -> int:
    print(f"Cannot tell about job {plain(job)}: a collection failed.", file=sys.stderr)
    return UNKNOWN


def _unreadable(store: Any, source_ids: Iterable[str]) -> bool:
    """Whether rows that say what jobs there are could not be read."""
    store.sources()
    for source_id in source_ids:
        store.snapshot(source_id)
    skipped = store.unreadable.get("snapshots", set()) & set(source_ids)
    damaged = bool(store.unreadable.get("sources") or skipped)
    if damaged:
        print("computedeck: parts of the database cannot be read.", file=sys.stderr)
    return damaged


def _report(job: str, outcomes: list[str]) -> int:
    counts = {outcome: outcomes.count(outcome) for outcome in dict.fromkeys(outcomes)}
    texts = [
        outcome.replace("_", " ") if len(outcomes) == 1 else f"{count} {outcome.replace('_', ' ')}"
        for outcome, count in counts.items()
    ]
    print(f"{plain(job)}: {', '.join(texts)}")
    if set(counts) == {"completed"}:
        return SUCCEEDED
    # Something certainly failed, whatever else is unknown.
    return FAILED if set(counts) - {"completed", "unknown"} else UNKNOWN


# ---- Arguments ----


def _positive(value: str) -> int:
    number = int(value) if value.isascii() and value.isdigit() else 0
    if number < 1:
        raise argparse.ArgumentTypeError(f"{value} is not a whole number above 0")
    return number


def _minutes(value: str) -> float:
    try:
        minutes = float(value)
    except ValueError:
        minutes = -1
    if not 0 < minutes < float("inf"):
        raise argparse.ArgumentTypeError(f"{value} is not a number of minutes above 0")
    return minutes


def add_parsers(commands: Any, with_data_dir: Callable[[argparse.Namespace], None]) -> None:
    def handler(
        run: Callable[[argparse.Namespace], int], broken: int = 1
    ) -> Callable[[argparse.Namespace], int]:
        def call(args: argparse.Namespace) -> int:
            from .store import DatabaseVersionError

            with_data_dir(args)
            try:
                return run(args)
            except KeyboardInterrupt:
                return 130
            except (sqlite3.DatabaseError, DatabaseVersionError) as error:
                print(f"computedeck: cannot read the database: {error}", file=sys.stderr)
                return broken

        return call

    def common(parser: argparse.ArgumentParser) -> None:
        parser.add_argument("--json", action="store_true", help="print JSON for scripts")
        parser.add_argument("--example", action="store_true", help="show built-in example data")

    show = commands.add_parser("status", help="show GPUs, jobs and problems at a glance")
    common(show)
    show.set_defaults(handler=handler(status))

    listing = commands.add_parser("jobs", help="list your jobs on every cluster")
    listing.add_argument("query", nargs="?", help="part of a name, id, user, partition or node")
    listing.add_argument(
        "--state",
        choices=["all", "running", "pending", "failed"],
        default="all",
        help="all lists running and queued jobs; failed lists the last 24 hours",
    )
    listing.add_argument("--cluster", help="a cluster name or part of it")
    common(listing)
    listing.set_defaults(handler=handler(jobs))

    free = commands.add_parser("gpus", help="show free GPUs by cluster and machine")
    free.add_argument("--model", help="part of a GPU model, such as h100")
    free.add_argument(
        "--count", type=_positive, help="only places with this many free; exit 1 when none has"
    )
    free.add_argument("--cluster", help="a cluster name or part of it")
    common(free)
    free.set_defaults(handler=handler(gpus))

    until = commands.add_parser(
        "wait",
        help="wait until a job ends",
        description="Wait until a job or job array ends, as the running service sees it. Exit "
        "status: 0 completed, 1 failed or cancelled, 2 not found, 3 outcome unknown or "
        "cannot tell, 124 timed out.",
    )
    until.add_argument("job", help="the scheduler's job id, or an array's id")
    until.add_argument("--cluster", help="a cluster name or part of it")
    until.add_argument("--timeout", type=_minutes, metavar="MINUTES", help="give up after this")
    until.add_argument("--quiet", action="store_true", help="print only the result")
    # 1 would say that the job failed.
    until.set_defaults(handler=handler(wait, UNKNOWN))
