"""Fictional example data. Never persisted or passed to collectors."""

import json
import math
import os
from datetime import UTC, datetime, timedelta
from typing import Any

from . import attention, drivers
from .drivers.aws_ec2 import parse_instances as parse_ec2_instances
from .drivers.base import cluster_state, node_health_fields, requires_partition
from .drivers.runpod import parse_pods
from .drivers.ssh_host import parse_machine
from .history import (
    BREAKDOWNS,
    account_history,
    chart_observation,
    group_history,
    login_history,
    machine_history,
)
from .identity import assign_slots, group_keys
from .low_use import low_use
from .summary import fresh, freshness, summarize
from .wait_history import summarize_waits, wait_sample

_SOURCES = [
    # id, label, driver, cluster_id, username
    ("example:cluster-a-alice", "Cluster A", "slurm", "example:cluster-a", "alice"),
    ("example:cluster-a-bob", "Cluster A", "slurm", "example:cluster-a", "bob"),
    ("example:cluster-b-alice", "Cluster B", "slurm", "example:cluster-b", "alice"),
    ("example:runpod-runpod", "RunPod", "runpod", "example:runpod", ""),
    ("example:cluster-a-carol", "Cluster A", "slurm", "example:cluster-a", "carol"),
    ("example:cluster-c-alice", "Cluster C", "pbs", "example:cluster-c", "alice"),
    ("example:runpod-secondary", "RunPod secondary", "runpod", "example:runpod", ""),
    ("example:cluster-d-alice", "Cluster D", "slurm", "example:cluster-d", "alice"),
]
_GPU = {"example:cluster-a": "A100 80GB", "example:cluster-b": "H100"}
# Scheduler accounts by project (the first word of a job's name); the rest use the lab's own.
_ACCOUNTS = {"speech-asr": "speech-lab", "vit-pretrain": "vision-lab"}
_JOBS = [
    # source, name, state, gpus, elapsed
    ("example:cluster-a-alice", "llm-sft / lr sweep", "RUNNING", 4, "12:42:18"),
    ("example:cluster-b-alice", "vit-pretrain / stage 2", "RUNNING", 8, "1-06:12:04"),
    ("example:cluster-a-bob", "speech-asr / eval", "RUNNING", 2, "03:28:51"),
    ("example:cluster-b-alice", "diffusion / fid eval", "RUNNING", 4, "08:14:32"),
    ("example:cluster-a-alice", "llm-sft / ablation", "PENDING", 1, "00:00:00"),
    ("example:cluster-b-alice", "rl-agent / rollout", "PENDING", 16, "00:00:00"),
]


def now() -> datetime:
    """Minute-aligned example clock; never used by collectors or live data."""
    value = os.environ.get("COMPUTEDECK_DEMO_NOW")
    current = datetime.fromisoformat(value) if value else datetime.now(UTC)
    if current.tzinfo is None:
        raise ValueError("COMPUTEDECK_DEMO_NOW must include a timezone")
    return current.astimezone(UTC).replace(second=0, microsecond=0)


# How long one telling of the example lasts. Longer than it is looked at, and over before the
# waiting job's expected start, three and a half hours on, is past.
_TELLING = timedelta(hours=3)
_telling: datetime | None = None


def anchor() -> datetime:
    """The moment the example's past is counted back from. It holds while the clock runs on, so
    that starts, ends and finished days stay put; readings and running jobs go on from it."""
    global _telling
    current = now()
    if os.environ.get("COMPUTEDECK_DEMO_NOW"):
        return current
    if _telling is None or not timedelta() <= current - _telling <= _TELLING:
        _telling = current
    return _telling


def _source(row: tuple[str, str, str, str, str], observed: str) -> dict[str, Any]:
    source_id, name, driver, cluster_id, username = row
    cluster = driver in {"slurm", "pbs"}
    # Each login has its own SSH alias; the reader's own is the plain name of the cluster.
    alias = cluster_id.removeprefix("example:") + ("" if username == "alice" else f"-{username}")
    return {
        "id": source_id,
        "name": name,
        "driver": driver,
        "kind": "cluster" if cluster else "cloud",
        "cluster_id": cluster_id,
        "username": username,
        "ssh_alias": alias if cluster else "",
        "credential": ""
        if cluster
        else (
            "env:RUNPOD_SECONDARY_API_KEY"
            if source_id == "example:runpod-secondary"
            else "env:RUNPOD_API_KEY"
        ),
        "options": {},
        # Cluster B is reachable only from the lab gateway, which collects it.
        "node": "example:lab-gateway" if cluster_id == "example:cluster-b" else "",
        "enabled": True,
        "status": "ready",
        "last_success": observed,
        "last_attempt": observed,
        "next_due_at": (datetime.fromisoformat(observed) + timedelta(minutes=10)).isoformat(),
        "failures": 0,
        "error": None,
        "stale": False,
        "interval_minutes": 10,
        "capabilities": ["jobs", "nodes", "qos_limits", "qos_access", "history"]
        if cluster
        else ["instances", "ssh_discovery"],
        "warnings": [],
        "qos": [
            {
                "name": name,
                "access": "verified",
                "limits": {"MaxTRESPU": f"gres/gpu={gpus}", "MaxWallPJ": wall},
                "origin": "demo",
            }
            for name, gpus, wall in (
                ("normal", 8, "1440"),
                ("long", 16, "10080"),
                ("debug", 2, "120"),
            )
        ]
        if cluster
        else [],
    }


def _clock(span: timedelta) -> str:
    """A span as Slurm writes elapsed time: [days-]hours:minutes:seconds."""
    hours, rest = divmod(span.seconds, 3600)
    text = f"{hours:02}:{rest // 60:02}:{rest % 60:02}"
    return f"{span.days}-{text}" if span.days else text


def _ran(elapsed: str) -> timedelta:
    """Slurm's "1-06:00:00"."""
    days, _, clock = elapsed.rpartition("-")
    hours, minutes, seconds = map(int, clock.split(":"))
    return timedelta(days=int(days or 0), hours=hours, minutes=minutes, seconds=seconds)


def _job(
    index: int, spec: tuple[Any, ...], observed: str, held: timedelta = timedelta()
) -> dict[str, Any]:
    """A job as read at ``observed``, ``held`` after the moment its story is told from: its start
    stays where it was, and if running it has run that much longer."""
    source_id, name, state, gpus, elapsed = spec
    cluster_id = source_id.rsplit("-", 1)[0]
    observed_at = datetime.fromisoformat(observed)
    run = _ran(elapsed)
    started = observed_at - held - run
    if state == "RUNNING":
        elapsed = _clock(run + held)
    job = {
        "id": f"{cluster_id}:{48210 + index}",
        "source_id": source_id,
        "cluster_id": cluster_id,
        "name": name,
        "user": source_id.rsplit("-", 1)[1],
        "account": _ACCOUNTS.get(name.split(" ", 1)[0], "demo-lab"),
        "partition": "gpu",
        "qos": "long" if gpus >= 8 else "normal",
        "state": state,
        "gpu_count": gpus,
        "gpu_type": _GPU[cluster_id],
        "cpu_count": gpus * 8,
        "node": f"{cluster_id[-1]}-gpu-{index + 1:02}" if state == "RUNNING" else None,
        "elapsed": elapsed,
        "time_limit": "7-00:00:00" if gpus >= 8 else "1-00:00:00",
        "submitted_at": (started - timedelta(hours=2)).isoformat(),
        "started_at": started.isoformat() if state == "RUNNING" else None,
        "reason": "Priority" if state == "PENDING" else None,
        # No scheduler says how much of its share a job uses.
        "gpu_utilization": None,
        "cpu_utilization": None,
        "memory_utilization": None,
        "observed_at": observed,
    }
    if state == "PENDING":
        job["expected_start_at"] = (observed_at - held + timedelta(hours=3, minutes=30)).isoformat()
    return job


def _shares(total: int, weights: list[int]) -> list[int]:
    """Whole GPUs in proportion to the weights; cumulative rounding keeps their sum."""
    shares, cumulative, previous = [], 0, 0
    for weight in weights:
        cumulative += weight
        scaled = round(cumulative * total / sum(weights)) if sum(weights) else 0
        shares.append(scaled - previous)
        previous = scaled
    return shares


# The example's rented pods: id, name, RTX 4090s, dollars an hour, and the hours ago between
# which each ran. The first two run now; the others have ended and left RunPod's list.
_PODS = (
    ("example:runpod:demo-pod", "sd-inference", 2, 0.69, 76, 0),
    ("example:runpod:observed-pod", "batch-inference", 1, 0.35, 2, 0),
    ("example:runpod:ended-1", "sdxl-lora", 4, 1.38, 150, 80),
    ("example:runpod:ended-2", "whisper-eval", 1, 0.35, 340, 130),
    ("example:runpod:ended-3", "vit-finetune", 2, 0.69, 300, 190),
    ("example:runpod:ended-4", "llm-distill", 4, 1.38, 480, 330),
)


def _pods(ago: float) -> dict[str, dict[str, Any]]:
    """The pods that ran so many hours ago, as the usage history records them."""
    return {
        key: {
            "name": name,
            "group": "example:runpod",
            "gpu_type": "RTX 4090",
            "gpu_count": gpus,
            "gpus": gpus,
            "rate": rate,
            "currency": "USD",
        }
        for key, name, gpus, rate, start, end in _PODS
        if end <= ago <= start
    }


def _set_clouds(groups: dict[str, Any], ago: float, at: datetime, data: dict[str, Any]) -> None:
    """Give the cloud groups of a past time what their machines held then: the pods of that
    time, and on EC2 nothing before its one machine was launched."""
    pods = _pods(ago).values()
    groups["example:runpod"].update(
        known_allocated=sum(pod["gpus"] for pod in pods),
        spend={"USD": round(sum(pod["rate"] for pod in pods), 2)},
    )
    launched = [
        datetime.fromisoformat(item["started_at"])
        for item in data["instances"]
        if item["source_id"] == "example:ec2"
    ]
    if at < min(launched):
        groups["example:ec2"].update(known_allocated=0, spend_unknown=0)


_NEVER = datetime.max.replace(tzinfo=UTC)


def _runs(data: dict[str, Any], told: datetime) -> list[tuple[dict[str, Any], datetime, datetime]]:
    """Every job the example shows as running or finished, with when it began and ended."""
    runs = [
        (job, datetime.fromisoformat(job["started_at"]), _NEVER)
        for job in data["jobs"]
        if job["state"] == "RUNNING"
    ]
    # The step before the long training job, which History lists.
    training = next(job for job in data["jobs"] if job["id"] == "example:cluster-b:48211")
    done = [*data["recent_failures"], *(extra["job"] for *_, extra in _ended(told))]
    done.append(
        {
            **training,
            "elapsed": "00:42:00",
            "ended_at": (told - timedelta(minutes=210)).isoformat(),
        }
    )
    for job in done:
        ended = datetime.fromisoformat(job.get("ended_at") or job["end"])
        runs.append((job, ended - _ran(job["elapsed"]), ended))
    return runs


def _held(runs: list[dict[str, Any]], field: str) -> dict[str, int]:
    """The GPUs these jobs hold, by one of their fields."""
    held: dict[str, int] = {}
    for job in runs:
        held[job[field]] = held.get(job[field], 0) + job["gpu_count"]
    return held


def _split(total: int, held: dict[str, int], weights: dict[str, int]) -> dict[str, int]:
    """What each is known to hold, and of the rest a share by its weight."""
    rest = _shares(total - sum(held.values()), list(weights.values()))
    return {name: held.get(name, 0) + share for name, share in zip(weights, rest, strict=True)}


def demo_history(hours: int, data: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """A smooth fictional trace, one point per 30 minutes, up to the two months that are kept."""
    current, told = now(), anchor()
    held = current - told
    data = dashboard() if data is None else data
    summary = data["summary"]
    gaps = [s for s in data["sources"] if s.get("stale") or s.get("error")]
    unprobed = [
        i
        for i in data["instances"]
        if i.get("manual") and i.get("monitoring") and not i.get("observed_at")
    ]
    unknown_machines = [
        i for i in data["instances"] if i.get("gpus") and i.get("gpu_allocated") is None
    ]
    step = timedelta(minutes=30)
    # The past stays on its own half hours, so that a finished day keeps its sum; readings
    # made after the telling began are added to them.
    times = [told - step * age for age in range(min(hours, 1512) * 2, -1, -1)]
    times += [told + step * n for n in range(1, held // step + 1)]
    if times[-1] != current:
        times.append(current)
    points: list[dict[str, Any]] = []
    for at in times:
        age = max(0, (told - at) // step)
        i = 1440 - age  # Keep periodic terms independent of the requested range.
        allocated = 14 + (4 if age % 48 < 32 else 0) + (4 if i % 96 > 60 else 0)
        # Unprobed machines create a gap only after being added. Source gaps start
        # at their last successful collection; the latest point uses the live summary.
        unknown = sum(at >= datetime.fromisoformat(i["added_at"]) for i in unprobed)
        unknown += sum(at >= datetime.fromisoformat(s["last_success"]) for s in gaps)
        # A GPU that cannot be read has been so from before the telling, not since the last reading.
        unknown += sum(
            at >= datetime.fromisoformat(i["gpus_observed_at"]) - held for i in unknown_machines
        )
        points.append(
            {
                "at": at.isoformat(),
                "allocated_gpus": None if unknown else allocated,
                "known_allocated_gpus": allocated,
                "unknown_allocation_sources": unknown,
                "gpu_utilization": round(64 + 12 * math.sin(i / 6) + 5 * math.cos(i / 2), 1),
                "coverage_count": 12 if age % 48 > 16 else 18,
            }
        )
    points[-1].update(
        allocated_gpus=summary["allocated"],
        known_allocated_gpus=summary["known_allocated"],
        unknown_allocation_sources=len(summary["unmeasured"]),
    )
    # A fictional upgrade twenty days ago, and two gaps of two hours (_unread).
    # Derive breakdowns from each point without changing the fleet trace: groups
    # become unknown at the same gap onsets, and newly added machines appear then.
    source_groups = {source["id"]: source["cluster_id"] for source in data["sources"]}
    logins = login_history(data)
    accounts = account_history(data)
    # The pods have a past of their own; the other machines are there since they were added,
    # and the EC2 one since it was launched.
    others = {
        key: machine
        for key, machine in machine_history(data).items()
        if machine["group"] != "example:runpod"
    }
    since = {
        item["id"]: datetime.fromisoformat(began)
        for item in data["instances"]
        if (
            began := item.get("added_at")
            or (item["started_at"] if item["source_id"] == "example:ec2" else None)
        )
    }
    # A login's share of its cluster: what it holds now, or held when last collected.
    weights = {
        source["id"]: sum(
            job["gpu_count"] or 0
            for job in data["jobs"]
            if job["source_id"] == source["id"] and job["state"] == "RUNNING"
        )
        if logins[source["id"]]["known_allocated"] is None
        else logins[source["id"]]["known_allocated"]
        for source in data["sources"]
        if source["id"] in logins
    }
    runs = _runs(data, told)
    last_read = {source["id"]: datetime.fromisoformat(source["last_success"]) for source in gaps}
    for point in points:
        at = datetime.fromisoformat(point["at"])
        # What the lists show as running then, of the logins that were being read.
        working = [
            job
            for job, began, ended in runs
            if began <= at < ended and at < last_read.get(job["source_id"], _NEVER)
        ]
        age_hours = max(0, (told - at).total_seconds() / 3600)
        if age_hours <= 480:
            # A platform of its own appears with its first machine.
            there = [
                item
                for item in data["instances"]
                if item["id"] not in since or at >= since[item["id"]]
            ]
            groups = group_history({**data, "instances": there})
            for group in groups.values():
                group["unknown_allocation_sources"] = 0
            _set_clouds(groups, age_hours, at, data)
            for source in gaps:
                if at >= datetime.fromisoformat(source["last_success"]):
                    groups[source["cluster_id"]]["unknown_allocation_sources"] += 1
            for items, field, moved in (
                (unprobed, "added_at", timedelta()),
                (unknown_machines, "gpus_observed_at", held),
            ):
                for item in items:
                    if at >= datetime.fromisoformat(item[field]) - moved:
                        key = source_groups.get(
                            item["source_id"], f"platform:{item['platform'].strip().lower()}"
                        )
                        groups[key]["unknown_allocation_sources"] += 1
            # The clusters absorb the variation of the fleet trace; the machines hold what they
            # hold. Cumulative rounding preserves integer counts and the fleet total.
            varied = {
                key: group
                for key, group in groups.items()
                if key in accounts and (group["known_allocated"] or 0) > 1
            }
            known_total = sum(group["known_allocated"] for group in varied.values())
            spare = point["known_allocated_gpus"] - (
                sum(group["known_allocated"] or 0 for group in groups.values()) - known_total
            )
            cumulative = previous = 0
            by_cluster = _held(working, "cluster_id")
            for key, group in varied.items():
                cumulative += group["known_allocated"]
                scaled = round(cumulative * spare / known_total)
                # Never less than the jobs that ran then.
                group["known_allocated"] = max(scaled - previous, by_cluster.get(key, 0))
                previous = scaled
            point["known_allocated_gpus"] = sum(
                group["known_allocated"] or 0 for group in groups.values()
            )
            if point["allocated_gpus"] is not None:
                point["allocated_gpus"] = point["known_allocated_gpus"]
            for group in groups.values():
                if not group["unknown_allocation_sources"] and group["known_allocated"] is None:
                    group["known_allocated"] = 0
                group["allocated"] = (
                    None if group["unknown_allocation_sources"] else group["known_allocated"]
                )
            point["by_group"] = groups
            # Logins and accounts share out their group's GPUs, so every breakdown adds up
            # to the same total; a login is unknown from its own last collection.
            point["by_login"] = {}
            for key, group in groups.items():
                members = [s for s in data["sources"] if s["cluster_id"] == key and s["enabled"]]
                if len(members) < 2:
                    point["by_login"][members[0]["id"] if members else key] = dict(group)
                    continue
                current_members = [
                    s
                    for s in members
                    if s not in gaps or at < datetime.fromisoformat(s["last_success"])
                ]
                shares = _split(
                    group["known_allocated"] or 0,
                    _held([job for job in working if job["cluster_id"] == key], "source_id"),
                    {s["id"]: weights[s["id"]] for s in current_members},
                )
                for source in members:
                    known = shares.get(source["id"])
                    point["by_login"][source["id"]] = {
                        **logins[source["id"]],
                        **({"spend": group["spend"]} if logins[source["id"]]["spend"] else {}),
                        "allocated": known,
                        "known_allocated": known,
                        "unknown_allocation_sources": int(known is None),
                    }
            point["by_machine"] = _pods(age_hours) | {
                key: machine
                for key, machine in others.items()
                if key not in since or at >= since[key]
            }
            point["by_account"] = {
                key: {
                    name: share
                    for name, share in _split(
                        groups[key]["known_allocated"] or 0,
                        _held([job for job in working if job["cluster_id"] == key], "account"),
                        names,
                    ).items()
                    if share
                }
                for key, names in accounts.items()
                if key in groups
            }
    return [point for point in points if not _unread(told - datetime.fromisoformat(point["at"]))]


def _unread(ago: timedelta) -> bool:
    """Whether nothing was read so long ago: twice, for two hours, ComputeDeck was not running."""
    return any(start < ago < start + timedelta(hours=2) for start in _GAPS)


_GAPS = (timedelta(hours=10), timedelta(hours=26))


def dashboard() -> dict[str, Any]:
    # Keep example polls stable within a minute, as if these were collected samples. What
    # happened is counted back from ``told``; the sources go on being read.
    told, current = anchor(), now()
    held = current - told
    observed = (current - timedelta(minutes=3)).isoformat()
    probed = (current - timedelta(minutes=2)).isoformat()
    sources = [_source(row, observed) for row in _SOURCES]
    # Read a little earlier than the others, and due again in a moment.
    sources[1].update(
        last_success=(current - timedelta(minutes=8)).isoformat(),
        last_attempt=(current - timedelta(minutes=8)).isoformat(),
        next_due_at=(current + timedelta(minutes=2)).isoformat(),
    )
    # A missing optional command has never worked here: a gap, not a regression.
    sources[1]["capabilities"].remove("history")
    sources[1]["warnings"] = [{"code": "history_unavailable", "detail": "sacct: command not found"}]
    # The planner explains a missing run-time limit as unknown, not unlimited.
    next(qos for qos in sources[1]["qos"] if qos["name"] == "debug")["limits"].pop("MaxWallPJ")
    sources[4].update(
        stale=True,
        last_success=(told - timedelta(minutes=47)).isoformat(),
        last_attempt=(told - timedelta(minutes=47)).isoformat(),
        next_due_at=(told - timedelta(minutes=37)).isoformat(),
    )
    sources[5].update(
        status="error",
        stale=True,
        last_success=(told - timedelta(hours=2, minutes=40)).isoformat(),
        # Attempts at 150, 140, 130, 120, 104, 74, 44 and 14 minutes ago.
        last_attempt=(current - timedelta(minutes=14)).isoformat(),
        next_due_at=(current + timedelta(minutes=16)).isoformat(),
        failures=8,
        error={"code": "ssh_failed", "detail": "Permission denied (publickey)."},
        capabilities=["jobs", "nodes", "qos_limits", "history"],
        capabilities_seen=["history", "jobs", "nodes", "qos_limits"],
        qos=[],
    )
    # RunPod raises a failed listing on HTTP 429; it cannot report fresh instances.
    sources[6].update(
        status="error",
        stale=True,
        last_success=(told - timedelta(minutes=25)).isoformat(),
        last_attempt=(current - timedelta(minutes=5)).isoformat(),
        next_due_at=(current + timedelta(minutes=5)).isoformat(),
        failures=2,
        error={"code": "http_status", "status": 429},
        capabilities=["instances", "ssh_discovery", "ssh_probe"],
        capabilities_seen=["instances", "ssh_discovery", "ssh_probe"],
    )
    bob_read = sources[1]["last_success"]
    jobs = [
        _job(index, spec, bob_read if spec[0] == sources[1]["id"] else observed, held)
        for index, spec in enumerate(_JOBS)
    ]
    for job in jobs:
        # Cluster A waits on an uncollected association cap despite its GPU room.
        # Slurm plans no start for a job that its owner's own limits hold back.
        if job["name"] == "llm-sft / ablation":
            job.update(reason="AssocMaxJobsLimit", expected_start_at=None)
        # Cluster B's 16-GPU wait does not fit its GPU room.
        if job["name"] == "rl-agent / rollout":
            job.update(reason="QOSMaxGRESPerUser", expected_start_at=None)
    jobs.append(
        _job(
            len(_JOBS) + 2,
            ("example:cluster-a-carol", "text-encoder / eval", "RUNNING", 2, "00:42:00"),
            sources[4]["last_success"],
        )
    )
    jobs[-1]["node"] = "a-gpu-02"
    # One mixed-state sweep occupies one list row, while counts still include every element.
    for index in range(1, 31):
        state = "RUNNING" if index <= 4 else "PENDING" if index < 30 else "SUSPENDED"
        element = _job(
            index,
            (
                "example:cluster-a-alice",
                "vision / parameter sweep",
                state,
                1,
                {"RUNNING": "00:24:00", "SUSPENDED": "00:10:00"}.get(state, "00:00:00"),
            ),
            observed,
            held,
        )
        element.update(
            id=f"example:cluster-a:48300_{index}",
            array_id="48300",
            array_index=str(index),
            node=f"a-gpu-{4 + (index - 1) // 2:02}" if state == "RUNNING" else None,
            qos="long",
            # Submitted to run four at a time: free GPUs alone do not start the others.
            reason="JobArrayTaskLimit" if state == "PENDING" else None,
        )
        if state == "PENDING":
            element["expected_start_at"] = None
        jobs.append(element)
    # Four whole nodes, and three are free: the GPUs left over do not start it.
    jobs.append(
        _job(
            20,
            (
                "example:cluster-a-bob",
                "speech-asr / pretrain",
                "PENDING",
                16,
                "00:00:00",
            ),
            bob_read,
            held,
        )
    )
    jobs[-1].update(
        reason="Resources",
        queue=[{"partition": "gpu", "ahead": 0, "ties": 1}],
        fairshare=0.12,
        queue_unknown=None,
    )
    local_told = told.astimezone().replace(tzinfo=None)
    failure = {
        **_job(
            len(_JOBS),
            (
                "example:cluster-a-alice",
                "llm-sft / long context",
                "FAILED",
                4,
                "02:11:40",
            ),
            observed,
        ),
        "state": "OUT_OF_MEMORY",
        "end": (local_told - timedelta(hours=5)).strftime("%Y-%m-%dT%H:%M:%S"),
        "exit_code": "0:125",
        "exit_status": 0,
        "exit_signal": 125,
        "submitted_at": (told - timedelta(hours=8)).isoformat(),
        "ended_at": (told - timedelta(hours=5)).isoformat(),
        "node": "a-gpu-06",
        "time_limit": "08:00:00",
    }
    timeout = {
        **_job(
            len(_JOBS) + 1,
            ("example:cluster-a-alice", "vision / baseline", "TIMEOUT", 2, "02:00:00"),
            observed,
        ),
        "end": (local_told - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%S"),
        "exit_code": "0:0",
        "exit_status": 0,
        "exit_signal": 0,
        "submitted_at": (told - timedelta(hours=5)).isoformat(),
        "ended_at": (told - timedelta(hours=2)).isoformat(),
        "node": "a-gpu-03",
        "time_limit": "02:00:00",
        "log_path": "/work/vision/logs/train.log",
    }
    instances = [
        {
            "id": "example:runpod:demo-pod",
            "source_id": "example:runpod-runpod",
            "platform": "RunPod",
            "name": "sd-inference",
            "state": "reported_running",
            "gpu_count": 2,
            "gpu_type": "RTX 4090",
            "gpu_utilization": None,
            "cpu_utilization": None,
            "memory_utilization": None,
            "host": "192.0.2.10",
            "port": 22010,
            "username": "root",
            "ssh_alias": "computedeck-runpod-demo-pod",
            "identity_file": None,
            "hourly_cost": 0.69,
            "started_at": (told - timedelta(hours=76)).isoformat(),
            "seen_running_since": (told - timedelta(hours=4)).isoformat(),
            "currency": "USD",
            "observed_at": observed,
            # A failed check survives provider listings without changing held GPUs.
            "ssh_status": "error",
            "ssh_error": {
                "code": "ssh_authentication",
                "detail": "Permission denied (publickey).",
            },
            "last_probe_attempt": probed,
        },
        {
            "id": "example:manual:lab-workstation-devbox",
            "source_id": "manual",
            "platform": "Lab workstation",
            "external_id": "devbox",
            "name": "dev-box",
            # Running while a recent SSH check reached it; GPU use was measured by that check.
            "state": "running",
            "gpu_count": 1,
            "gpu_allocated": 1,
            "gpu_type": "RTX 4090",
            "gpu_utilization": 4,
            "gpu_observed_count": 1,
            "gpus": [
                {
                    "index": 0,
                    "name": "NVIDIA GeForce RTX 4090",
                    "utilization": 4,
                    "memory_used_mb": 18000,
                    "memory_total_mb": 24564,
                    "processes": None,
                    "in_use": True,
                    "processes_omitted": 0,
                }
            ],
            "gpus_observed_at": observed,
            "cpu_utilization": 12,
            "memory_utilization": 31,
            "metrics_scope": "host_visible",
            "host": "192.0.2.20",
            "port": 22,
            "username": "alice",
            "ssh_alias": "cd-lab-workstation-devbox",
            "identity_file": None,
            "existing_alias": False,
            "hourly_cost": None,
            "currency": "USD",
            "observed_at": observed,
            "ssh_status": "reachable",
            "last_probe_attempt": observed,
            "probe_warnings": [],
            "monitoring": True,
            "manual": True,
        },
    ]
    instances.append(
        {
            **instances[1],
            "id": "example:manual:lab-workstation-buildbox",
            "external_id": "buildbox",
            "name": "build-box",
            "added_at": (told - timedelta(minutes=45)).isoformat(),
            "state": "unknown",
            "gpu_allocated": None,
            "gpus": None,
            "gpus_observed_at": None,
            "observed_at": None,
            "last_probe_attempt": None,
            "ssh_status": "unverified",
            "gpu_utilization": None,
            "cpu_utilization": None,
            "memory_utilization": None,
            "host": "192.0.2.21",
            "ssh_alias": "cd-lab-workstation-buildbox",
        }
    )
    instances.append(
        {
            **instances[-1],
            "id": "example:manual:lab-workstation-shortcut",
            "external_id": "shortcut",
            "name": "ssh-shortcut",
            "monitoring": False,
            "host": "192.0.2.22",
            "ssh_alias": "cd-lab-workstation-shortcut",
        }
    )
    machine_source = _source(
        ("example:lab-server", "Lab server", "ssh", "example:lab-server", "alice"), observed
    )
    # The lab server is reachable only through the campus bastion, which this machine
    # connects through: a route with nothing installed on the jump host.
    machine_source.update(
        ssh_alias="lab-server",
        credential="",
        capabilities=["instances"],
        node="example:campus-bastion",
    )
    sources.append(machine_source)
    machine = parse_machine(
        json.dumps(
            {
                "gpu_tool": "nvidia-smi",
                "gpu": "0, GPU-demo-0, NVIDIA L4, 0, 64, 24576\n"
                "1, GPU-demo-1, NVIDIA L4, 80, 16000, 24576\n"
                "2, GPU-demo-2, NVIDIA L4, 25, 8000, 24576\n"
                "3, GPU-demo-3, NVIDIA L4, N/A, N/A, 24576\n",
                "apps": "GPU-demo-1, 4242, 16000\n",
                "owners": "4242 alice\n",
                "user": "alice",
                "cpu_utilization": 20,
                "memory_utilization": 30,
            }
        ),
        machine_source,
        "lab-server",
    )
    machine_source["capabilities"] = machine.capabilities
    assert machine.instances is not None
    machine.instances[0].update(
        observed_at=observed,
        gpus_observed_at=observed,
        last_probe_attempt=observed,
        seen_running_since=(told - timedelta(hours=2)).isoformat(),
    )
    instances.extend(machine.instances)
    runpod_source = next(s for s in sources if s["id"] == "example:runpod-runpod")
    observed_pod = parse_pods(
        [
            {
                "id": "observed-pod",
                "name": "batch-inference",
                "desiredStatus": "RUNNING",
                "gpu": {"count": 1, "displayName": "RTX 4090"},
                "costPerHr": 0.35,
                # lastStartedAt is not reported: only the store's observation window is known.
            }
        ],
        runpod_source,
    )[0]
    observed_pod.update(
        observed_at=observed,
        seen_running_since=(told - timedelta(hours=2)).isoformat(),
        ssh_alias="computedeck-runpod-observed-pod",
    )
    instances.append(observed_pod)
    ec2_source = _source(("example:ec2", "Example EC2", "aws-ec2", "example:ec2", ""), observed)
    ec2_source.update(credential="", options={"region": "us-east-1"})
    sources.append(ec2_source)
    ec2_instance = parse_ec2_instances(
        [
            {
                "Instances": [
                    {
                        "InstanceId": "i-00000000000000001",
                        "InstanceType": "g5.xlarge",
                        "State": {"Name": "running"},
                        "LaunchTime": (told - timedelta(hours=6)).isoformat(),
                        "Tags": [{"Key": "Name", "Value": "gpu-eval"}],
                    }
                ]
            }
        ],
        {"g5.xlarge": (1, "A10G")},
        ec2_source,
    )[0]
    ec2_instance.update(
        observed_at=observed,
        seen_running_since=(told - timedelta(hours=6)).isoformat(),
        ssh_alias="computedeck-ec2-gpu-eval",
    )
    instances.append(ec2_instance)
    nodes: list[dict[str, Any]] = [
        {
            "id": f"{cluster_id}:{cluster_id[-1]}-gpu-{i:02}",
            "source_id": source_id,
            "cluster_id": cluster_id,
            "name": f"{cluster_id[-1]}-gpu-{i:02}",
            "state": "allocated" if used == gpus else "mixed" if used else "idle",
            "gpu_count": gpus,
            "gpu_allocated": used,
            "gpu_type": _GPU[cluster_id],
            "cpu_count": 128,
            "cpu_allocated": 12 * used,
            # Jobs take three quarters of the memory that stands beside each GPU they hold.
            "memory_mb": gpus * per_gpu * 1024,
            "memory_allocated_mb": used * per_gpu * 768,
            "partitions": ["gpu"],
            "observed_at": observed,
        }
        # Every running example job above fits on its node; others hold the rest.
        for cluster_id, source_id, gpus, per_gpu, in_use in [
            ("example:cluster-a", "example:cluster-a-alice", 4, 128, (4, 2, 2, 2, 2, 0, 0, 0)),
            ("example:cluster-b", "example:cluster-b-alice", 8, 256, (4, 8, 0, 4, 4, 0, 0, 0)),
        ]
        for i, used in enumerate(in_use, 1)
    ]
    nodes.extend(
        {
            **nodes[0],
            "id": f"example:cluster-d:d-gpu-{i:02}",
            "name": f"d-gpu-{i:02}",
            "cluster_id": "example:cluster-d",
            "source_id": "example:cluster-d-alice",
            "state": state,
            "gpu_count": 1,
            "gpu_allocated": 0,
            "cpu_allocated": 0,
            "memory_allocated_mb": 0,
        }
        for i, state in enumerate(("down*", "drained"), 1)
    )
    nodes.extend(
        {
            **nodes[0],
            "id": f"example:cluster-a:{name}",
            "name": name,
            "state": state,
            "partitions": partitions,
            "gpu_allocated": 0,
            "cpu_allocated": 0,
            "memory_allocated_mb": 0,
        }
        for name, state, partitions in [
            ("a-cloud-01", "IDLE+CLOUD+POWERED_DOWN", ["gpu"]),
            ("a-spare-01", "IDLE", []),
            ("a-future-01", "FUTURE", ["gpu"]),
        ]
    )
    # A separate SSH view of a scheduler node: hardware stays inspectable, GPUs count once.
    nodes[0]["host_addresses"] = ["192.0.2.31"]
    instances.append(
        {
            **instances[1],
            "id": "example:manual:lab-workstation-node-console",
            "external_id": "node-console",
            "name": "node-console",
            "host": "192.0.2.31",
            "ssh_alias": "cd-lab-workstation-node-console",
            "ssh_endpoint": {"host": "192.0.2.31", "port": 22},
            "host_name": "a-gpu-01",
            "gpu_count": 4,
            "gpu_allocated": 4,
            "gpu_type": nodes[0]["gpu_type"],
            "gpu_observed_count": 4,
            "gpu_utilization": 86,
            "gpus": [
                {
                    "index": index,
                    "name": "NVIDIA A100-SXM4-80GB",
                    "utilization": utilization,
                    "memory_used_mb": memory,
                    "memory_total_mb": 81920,
                    "processes": None,
                    "in_use": True,
                    "processes_omitted": 0,
                }
                for index, (utilization, memory) in enumerate(
                    ((84, 71200), (91, 71350), (88, 71180), (81, 70940))
                )
            ],
            "cpu_utilization": 38,
            "memory_utilization": 44,
        }
    )
    source_by_id = {source["id"]: source for source in sources}
    # Why the nodes that are out were taken out, as ``scontrol show nodes`` says it.
    reasons = {
        "b-gpu-07": ("Not responding", timedelta(minutes=45)),
        "b-gpu-08": ("GPU 3 fell off the bus", timedelta(hours=5)),
        "d-gpu-01": ("Not responding", timedelta(days=2)),
        "d-gpu-02": ("Kernel update", timedelta(hours=20)),
    }
    for node in nodes:
        if node["name"] in {"b-gpu-07", "b-gpu-08"}:
            node["state"] = "down*" if node["name"] == "b-gpu-07" else "drained"
        if node["name"] in reasons:
            reason, ago = reasons[node["name"]]
            node.update(reason=reason, reason_at=(told - ago).isoformat())
        node.update(node_health_fields(node, source_by_id[node["source_id"]]))
    for source in sources:
        if source["kind"] == "cluster":
            source["cluster_state"] = cluster_state(
                [n for n in nodes if n["cluster_id"] == source["cluster_id"]],
                require_partition=requires_partition(source),
            )
    array_failures = []
    for index in range(60):
        ended = (told - timedelta(minutes=45 + index)).isoformat()
        array_failures.append(
            {
                **_job(
                    index,
                    ("example:cluster-b-alice", "train-sweep", "FAILED", 1, "00:10:00"),
                    observed,
                    held,
                ),
                "id": f"example:cluster-b:48200_{index}",
                "array_id": "48200",
                "array_index": str(index),
                "end": ended,
                "ended_at": ended,
                "exit_code": "0:9" if index == 0 else "1:0",
                "exit_status": 0 if index == 0 else 1,
                "exit_signal": 9 if index == 0 else 0,
                # One element lost its node, which is still down; the others failed by themselves.
                "node": "b-gpu-07" if index == 0 else "b-gpu-05",
                **({"state": "NODE_FAIL"} if index == 0 else {}),
            }
        )
    data = {
        "mode": "demo",
        # As far back as the example's past goes.
        "record_since": (told - timedelta(days=28)).isoformat(),
        "sources": sources,
        "jobs": jobs,
        "instances": instances,
        "nodes": nodes,
        "history": [],
        "updated_at": observed,
        "refreshing": False,
        "collecting": [],
        **freshness(sources),
        "recent_failures": [timeout, failure, *array_failures],
        "failure_history_sources": [source["id"] for source in sources if fresh(source, "history")],
        "failure_history_observed_at": min(
            source["last_success"] for source in sources if fresh(source, "history")
        ),
    }

    # A typed rental price demonstrates a second currency without mixing totals.
    next(i for i in instances if i["name"] == "dev-box").update(hourly_cost=0.4, currency="EUR")
    data["low_use_settings"] = {"threshold": 10, "window_minutes": 60}
    # More than the example's machines can spend in a day.
    data["cost_limits"] = {"USD": 50, "EUR": 15}
    for item in instances:
        # The monitored, priced workstation has seven real-shaped probe readings from the hour
        # before the telling, and one more for every ten minutes after.
        first = told - timedelta(minutes=63)
        readings = (
            [
                {
                    "at": (first + timedelta(minutes=10 * n)).isoformat(),
                    "gpu_util": 4,
                    "gpu_util_max": 4,
                    "origin": "probe",
                }
                for n in range(7 + held // timedelta(minutes=10))
            ]
            if item["name"] == "dev-box"
            else []
        )
        item["low_use"] = low_use(
            item, readings, now=current, interval_minutes=10, threshold=10, window_minutes=60
        )
        item["console_url"] = "https://console.runpod.io" if item["platform"] == "RunPod" else None
    data["identity_slots"] = assign_slots(group_keys(sources, data["instances"]), {})
    # Fictional names for the component gallery.
    data["layer_example"] = {"names": ["build-small", "train-small"]}
    data["summary"] = summarize(data, now=current)
    # Own accounting demonstrates ranges, small samples and missing GPU counts.
    wait_samples = []
    for source, count, gpus in (
        (sources[0], 12, 1),
        (sources[2], 3, 16),
        (sources[7], 8, 0),
        (sources[7], 4, None),
    ):
        for index in range(count):
            wait_ended = told - timedelta(days=index + 1)
            wait_started = wait_ended - timedelta(hours=1)
            sample = wait_sample(
                {
                    "id": f"{source['cluster_id']}:wait-{gpus}-{index}",
                    "cluster_id": source["cluster_id"],
                    "user": source["username"],
                    "qos": "long" if gpus == 16 else "normal",
                    "partition": "gpu",
                    "gpu_count": gpus,
                    "submitted_at": (
                        wait_started - timedelta(minutes=10 * (index + 1))
                    ).isoformat(),
                    "started_at": wait_started.isoformat(),
                    "ended_at": wait_ended.isoformat(),
                },
                source,
            )
            assert sample is not None
            wait_samples.append(sample)
    data["wait_history"] = summarize_waits(sources, wait_samples, now=current)
    data["history"] = [
        {k: v for k, v in p.items() if k not in BREAKDOWNS} for p in demo_history(24, data)
    ]
    data["attention"] = attention.derive(
        data,
        [drivers.describe(name) for name in drivers.names()],
        now=current,
        plugin_status={
            "notify": {
                "enabled": True,
                "delivery_failures": [
                    {
                        "channel": "example:team",
                        "channel_name": "Team alerts",
                        "error_code": "send_timeout",
                        "error": {"code": "send_timeout", "seconds": 30},
                        "at": (told - timedelta(minutes=3)).isoformat(),
                    }
                ],
            }
        },
    )
    # Example acknowledgement is isolated from the service's saved state.
    muted = {"source_stale:example:cluster-a-carol": timedelta(hours=4)}
    for item in data["attention"]:
        if item["kind"] == "notification_failed":
            item["subject"]["id"] = "example:notify"
            item["key"] = "notification_failed:example:notify:team"
        if item["key"] not in muted:
            continue
        duration = muted[item["key"]]
        item["muted"] = {
            "state": "snoozed",
            "at": (told - timedelta(minutes=10)).isoformat(),
            "until": (told + duration).isoformat(),
        }
    data["attention_count"] = sum(item["muted"] is None for item in data["attention"])
    return data


# The end of each example job's output, by its name and state: its own script, steps and
# figures. A line naming what went wrong is the one the panel marks.
_LOGS = {
    ("llm-sft / lr sweep", "RUNNING"): """\
python /work/llm-sft/sweep_lr.py --grid 1e-5,3e-5,1e-4
trial 2/3 | step 14600/24000 | loss 1.204 | lr 3.0e-05 | 0.84 it/s
trial 2/3 | step 14650/24000 | loss 1.198 | lr 3.0e-05 | 0.84 it/s
trial 2/3 | step 14700/24000 | loss 1.196 | lr 3.0e-05 | 0.83 it/s
""",
    ("vit-pretrain / stage 2", "RUNNING"): """\
python /work/vit-pretrain/pretrain.py --stage 2 --from stage1/last
epoch 112/300 | step 2000/5004 | loss 1.842 | 3120 img/s
epoch 112/300 | step 2100/5004 | loss 1.837 | 3095 img/s
epoch 112/300 | step 2200/5004 | loss 1.839 | 3108 img/s
""",
    ("speech-asr / eval", "RUNNING"): """\
python /work/speech-asr/eval.py --split test --beam 8
utterances 41200/60000 | WER 7.42% | 3.3 utt/s
utterances 41300/60000 | WER 7.41% | 3.3 utt/s
utterances 41400/60000 | WER 7.43% | 3.2 utt/s
""",
    ("diffusion / fid eval", "RUNNING"): """\
python /work/diffusion/fid.py --samples 50000 --steps 250
sampled 37888/50000 images | 1.28 img/s
sampled 38144/50000 images | 1.28 img/s
sampled 38400/50000 images | 1.29 img/s
""",
    ("text-encoder / eval", "RUNNING"): """\
python /work/text-encoder/eval.py --suite retrieval
task 7/12 sts-b | spearman 0.861 | 5 min 52 s
task 8/12 sick-r | spearman 0.803 | 4 min 09 s
task 9/12 nfcorpus | ndcg@10 0.338 | 6 min 31 s
""",
    ("llm-sft / long context", "OUT_OF_MEMORY"): """\
python /work/llm-sft/train.py --context-length 65536 --batch-size 8
step 13900/20000 | loss 1.318 | 1.81 it/s
step 14000/20000 | loss 1.309 | 1.79 it/s
step 14100/20000 | loss 1.302 | 1.80 it/s
Traceback (most recent call last):
  File "/work/llm-sft/train.py", line 212, in <module>
    main()
  File "/work/llm-sft/train.py", line 187, in main
    for batch in loader:
  File "/work/llm-sft/data.py", line 74, in __iter__
    tokens = np.concatenate([tokens, self.tokenize(sample)])
numpy.core._exceptions._ArrayMemoryError: Unable to allocate 11.4 GiB for an array
slurmstepd: error: Detected 1 oom_kill event in StepId={job}.batch. \
Some of the step tasks have been OOM Killed.
""",
    ("vision / baseline", "TIMEOUT"): """\
epoch 17/30 | loss 0.412 | val acc 0.871 | 6 min 58 s
epoch 18/30 | loss 0.398 | val acc 0.874 | 7 min 01 s
checkpoint saved to /work/vision/checkpoints/epoch-18.pt
epoch 19/30 |  41%|####      | 512/1250 [02:51<04:07,  2.98it/s]
slurmstepd: error: *** JOB CANCELLED DUE TO TIME LIMIT ***
""",
    ("vision / baseline", "FAILED"): """\
python /work/vision/train.py --config configs/baseline.yaml
step {step}/37500 | loss 7.902 | lr 1.0e-01
Traceback (most recent call last):
  File "/work/vision/train.py", line 96, in <module>
    main()
  File "/work/vision/train.py", line 71, in main
    raise ValueError(f"loss is nan at step {{step}}")
ValueError: loss is nan at step {step}
""",
    ("rl-agent / rollout", "TIMEOUT"): """\
python /work/rl-agent/rollout.py --envs 512
iteration 1843/2500 | return 212.4 | 46.7 s
iteration 1844/2500 | return 213.1 | 46.9 s
iteration 1845/2500 | return 212.8 | 46.8 s
slurmstepd: error: *** JOB {job} CANCELLED DUE TO TIME LIMIT ***
""",
    # Every task of the sweep reads its own configuration and lacks the same key in it.
    ("train-sweep", "FAILED"): """\
python /work/sweep/train.py --config configs/run-{task}.yaml
reading /work/sweep/configs/run-{task}.yaml
Traceback (most recent call last):
  File "/work/sweep/train.py", line 41, in <module>
    config = load_config(args.config)
  File "/work/sweep/config.py", line 12, in load_config
    raise KeyError(f"missing key: {{key}}")
KeyError: 'missing key: optimizer.lr'
""",
}
# The learning rates the parameter sweep tries, in turn.
_SWEEP_RATES = ("3e-04", "1e-03", "3e-03", "1e-02")


def _sweep_log(task: int, state: str) -> str:
    """One task of the running parameter sweep: its own learning rate, step and figures."""
    rate = _SWEEP_RATES[(task - 1) % len(_SWEEP_RATES)]
    worse = task % 5
    step = (900 if state == "SUSPENDED" else 2300) - 40 * worse
    lines = [f"python /work/vision/sweep.py --task {task} --lr {rate}"]
    lines += [
        f"step {step - back}/5000 | loss {1.2 + 0.09 * worse + back / 2000:.3f}"
        f" | val acc {0.61 - 0.02 * worse - back / 4000:.3f}"
        for back in (200, 100, 0)
    ]
    return "\n".join(lines) + "\n"


def _output(job: dict[str, Any]) -> str | None:
    """What an example job printed, or None where the example keeps none of it."""
    name, state = job["name"], job["state"]
    if name == "vision / parameter sweep" and state in ("RUNNING", "SUSPENDED"):
        return _sweep_log(int(job["array_index"]), state)
    template = _LOGS.get((name, state))
    if template is None:
        return None
    number = job["id"].rsplit(":", 1)[-1]
    step = 400 + int(number.partition("_")[0]) % 97
    return template.format(job=number, task=job.get("array_index"), step=step)


# Where two of the failed example jobs were submitted from, each with its script. Of the others
# nothing is told, so the command with the placeholder stays to be seen.
_SUBMITTED = {
    "llm-sft / long context": ("/home/alice/llm-sft", "/home/alice/llm-sft/train.sh"),
    "train-sweep": ("/home/alice/sweep", "/home/alice/sweep/sweep.sh"),
}


def evidence(source_id: str, job_id: str) -> dict[str, Any] | None:
    """Fictional output and memory use of an example job, shaped like a live reading."""
    data = dashboard()
    # An event's job is asked for under the event's login, as the live service looks it up.
    reported = [
        {"source_id": row["source_id"], **row["data"]["job"]}
        for row in events()
        if "job" in row["data"]
    ]
    jobs = [*data["recent_failures"], *data["jobs"], *reported]
    job = next((j for j in jobs if j["id"] == job_id and j["source_id"] == source_id), None)
    if job is None:
        return None
    number = job_id.rsplit(":", 1)[-1]
    path = job.get("log_path") or f"/work/logs/slurm-{number}.out"
    requested = 32768 * max(1, job.get("gpu_count") or 1)
    peaks = {"OUT_OF_MEMORY": requested - 420, "TIMEOUT": 22600, "FAILED": 6200}
    text = _output(job)
    peak = None if text is None else peaks.get(job["state"])
    # As the live reading says of a file that was cleaned up, or lost with its node.
    reason = "file_gone" if text is None else None
    # A paused job is still in the queue, so it is still running as far as accounting goes.
    memory_reason = "still_running" if job["state"] in ("RUNNING", "SUSPENDED") else "not_sampled"
    slurm = next(s for s in data["sources"] if s["id"] == source_id)["driver"] == "slurm"
    if not slurm:
        reason = memory_reason = "not_slurm"
        text = peak = None
    return {
        "log": None if text is None else {"text": text, "path": path, "truncated": True},
        "log_reason": reason,
        "memory": {"requested_mb": requested, "peak_mb": peak, "basis": "job"} if slurm else None,
        "memory_reason": None if peak else memory_reason,
        "observed_at": now().isoformat(),
        **(
            dict(zip(("folder", "script"), _SUBMITTED[job["name"]], strict=True))
            if slurm and job["name"] in _SUBMITTED
            else {}
        ),
        **({"cpus": job["cpu_count"]} if slurm and job.get("cpu_count") else {}),
    }


# What ended in the weeks before: a job every half day or so, most of them as planned.
_ENDED = [
    ("cluster-a-alice", "llm-sft / warm-up", "completed", 4, "07:12:00"),
    ("cluster-b-alice", "vit-pretrain / stage 1", "completed", 8, "18:40:00"),
    ("cluster-a-alice", "vision / baseline", "failed", 4, "00:06:00"),
    ("cluster-a-bob", "speech-asr / features", "completed", 2, "03:25:00"),
    ("cluster-a-alice", "vision / baseline", "completed", 4, "09:48:00"),
    ("cluster-b-alice", "rl-agent / rollout", "timeout", 8, "24:00:00"),
    ("cluster-a-alice", "data / tokenize", "completed", 1, "01:15:00"),
]


def _ended(at: datetime) -> list[tuple[str, str | None, int, dict[str, Any]]]:
    rows: list[tuple[str, str | None, int, dict[str, Any]]] = []
    for index in range(50):
        login, name, outcome, gpus, elapsed = _ENDED[index % len(_ENDED)]
        minutes = 1500 + index * 790
        cluster = login.rsplit("-", 1)[0]
        ended = (at - timedelta(minutes=minutes)).isoformat()
        spec = (f"example:{login}", name, outcome.upper(), gpus, elapsed)
        job = {
            **_job(index, spec, ended),
            "id": f"example:{cluster}:{47990 - index * 3}",
            "qos": "normal",
            "node": f"{cluster[-1]}-gpu-{index % 5 + 1:02}",
            "time_limit": "1-00:00:00",
            "exit_code": "1:0" if outcome == "failed" else "0:0",
            "exit_status": int(outcome == "failed"),
            "end": ended,
        }
        observed = (at - timedelta(minutes=minutes - 5)).isoformat()
        extra = {"job": job, "outcome": outcome, "ended_at": ended, "observed_at": observed}
        rows.append(("job.finished", f"example:{login}", minutes, extra))
    return rows


def events() -> list[dict[str, Any]]:
    """Recent example events, newest first."""
    data = dashboard()
    sources = {source["id"]: source for source in data["sources"]}
    jobs = {job["id"]: job for job in data["jobs"]}
    timeout, oom = data["recent_failures"][:2]
    at = anchor()

    def context(source_id: str | None) -> dict[str, Any]:
        if source_id is None:
            return {}
        source = sources[source_id]
        return {
            "source_name": source["name"],
            "cluster_id": source["cluster_id"],
            "username": source["username"],
            "driver": source["driver"],
        }

    rows: list[tuple[str, str | None, float, dict[str, Any]]] = [
        (
            "change.tool",
            None,
            360,
            {"subject_id": "notify", "name": "Notifications", "action": "on", "fields": []},
        ),
        (
            "change.source",
            "example:cluster-b-alice",
            8,
            {
                "subject_id": "example:cluster-b-alice",
                "name": "Cluster B",
                "action": "edited",
                "fields": ["interval_minutes"],
            },
        ),
        (
            "change.instance",
            None,
            45,
            {
                "subject_id": "example:manual:lab-workstation-buildbox",
                "name": "build-box",
                "action": "added",
                "fields": ["external_id", "host", "name", "platform"],
            },
        ),
        ("source.recovered", "example:cluster-d-alice", 10, {}),
        (
            "source.gap",
            "example:cluster-d-alice",
            10,
            {
                "unobserved_from": (at - timedelta(hours=48)).isoformat(),
                "unobserved_to": (at - timedelta(minutes=10)).isoformat(),
                "failures_checked_from": (at - timedelta(hours=24, minutes=10)).isoformat(),
            },
        ),
        (
            "service.gap",
            None,
            450,
            {
                "from": (at - timedelta(hours=8)).isoformat(),
                "to": (at - timedelta(minutes=450)).isoformat(),
            },
        ),
        (
            "source.failed",
            "example:runpod-secondary",
            15,
            {"error": sources["example:runpod-secondary"]["error"]},
        ),
        # As long before now as each job, seen by a login that still answers, has been running.
        *(
            (
                "job.started",
                job["source_id"],
                (at - datetime.fromisoformat(job["started_at"])).total_seconds() / 60,
                {"job": job},
            )
            for job in data["jobs"]
            if job["state"] == "RUNNING" and job["source_id"] != "example:cluster-a-carol"
        ),
        (
            "source.failed",
            "example:cluster-c-alice",
            150,
            {"error": sources["example:cluster-c-alice"]["error"]},
        ),
        ("job.finished", timeout["source_id"], 120, {"job": timeout, "outcome": "timeout"}),
        ("job.finished", oom["source_id"], 300, {"job": oom, "outcome": "out_of_memory"}),
        (
            "job.finished",
            "example:cluster-b-alice",
            210,
            {
                "job": {
                    **jobs["example:cluster-b:48211"],
                    "id": "example:cluster-b:48001",
                    "name": "vit-pretrain / prepare",
                    "state": "COMPLETED",
                    # A short step before the long training job, not a copy of its hours.
                    "elapsed": "00:42:00",
                    "submitted_at": None,
                    "started_at": None,
                },
                "outcome": "completed",
            },
        ),
        (
            "job.finished",
            "example:cluster-a-bob",
            90,
            {
                "job": {
                    "id": "example:cluster-a:48000",
                    "name": "data / prepare",
                    "state": "UNKNOWN",
                    "observed_at": (at - timedelta(minutes=120)).isoformat(),
                },
                "outcome": "unknown",
                "outcome_reason": "outcomes_unavailable",
            },
        ),
        ("source.recovered", "example:cluster-b-alice", 390, {}),
        ("source.failed", "example:cluster-b-alice", 420, {"error": {"code": "timeout"}}),
    ]
    for kind, _, minutes, extra in rows:
        if kind == "job.started":
            started = (at - timedelta(minutes=minutes)).isoformat()
            extra.update(
                started_at=started,
                observed_at=(at - timedelta(minutes=minutes - 5)).isoformat(),
            )
            extra["job"]["started_at"] = started
        if kind == "job.finished":
            ended = (at - timedelta(minutes=minutes)).isoformat()
            extra.update(
                ended_at=None if extra["outcome"] == "unknown" else ended,
                observed_at=ended
                if extra["outcome"] == "unknown"
                else (at - timedelta(minutes=minutes - 5)).isoformat(),
            )
            extra["job"].update(
                end=extra["ended_at"],
                exit_code="0:0"
                if extra["outcome"] == "completed"
                else extra["job"].get("exit_code"),
            )
    for index, job in enumerate(data["recent_failures"][2:]):
        rows.append(
            (
                "job.finished",
                job["source_id"],
                45 + index,
                {
                    "job": job,
                    "outcome": job["state"].lower(),
                    "state": job["state"],
                    "exit_code": job["exit_code"],
                    "ended_at": job["ended_at"],
                    "observed_at": (at - timedelta(minutes=40)).isoformat(),
                    "since": (at - timedelta(hours=3)).isoformat(),
                },
            )
        )
    rows += _ended(at)
    for day in range(6, 29, 7):
        rows.append(("source.recovered", "example:cluster-b-alice", day * 1440, {}))
        rows.append(
            (
                "source.failed",
                "example:cluster-b-alice",
                day * 1440 + 10,
                {"error": {"code": "timeout"}},
            )
        )
    # As a scheduler's accounting does, each finished run says when it began.
    for kind, _, _, extra in rows:
        ran = kind == "job.finished" and extra.get("ended_at") and extra["job"].get("elapsed")
        if ran and extra.get("started_at") is None:
            began = datetime.fromisoformat(extra["ended_at"]) - _ran(ran)
            extra["started_at"] = began.isoformat()
    rows.sort(key=lambda row: row[2])
    return [
        {
            "id": len(rows) - index,
            "key": f"example:{index}",
            "type": kind,
            "at": (at - timedelta(minutes=minutes)).isoformat(),
            "source_id": source_id,
            "silent": False,
            "data": extra if kind.startswith("change.") else {**context(source_id), **extra},
        }
        for index, (kind, source_id, minutes, extra) in enumerate(rows)
    ]


def nodes() -> list[dict[str, Any]]:
    """An example collection machine and an example SSH jump host."""
    observed = (now() - timedelta(minutes=3)).isoformat()
    return [
        {
            "id": "example:lab-gateway",
            "name": "Lab gateway",
            "ssh_alias": "lab-gateway",
            "command": "~/.local/bin/computedeck",
            "mode": "collect",
            "status": "ok",
            "version": "4.0.0rc1",
            "drivers": ["slurm", "kubernetes", "ssh"],
            "checked_at": observed,
            "last_collected_at": observed,
            "error": None,
        },
        {
            "id": "example:campus-bastion",
            "name": "Campus bastion",
            "ssh_alias": "campus-bastion",
            "command": "computedeck",
            "mode": "jump",
            "status": "ok",
            "version": None,
            "drivers": [],
            "checked_at": observed,
            "last_collected_at": observed,
            "error": None,
        },
    ]


def ssh_hosts() -> list[dict[str, Any]]:
    """Example Host aliases, as if read from ~/.ssh/config."""
    return [
        {
            "alias": "campus-bastion",
            "hostname": "bastion.example.org",
            "user": "alice",
            "proxy_jump": None,
        },
        {
            "alias": "cluster-a",
            "hostname": "login.cluster-a.example.org",
            "user": "alice",
            "proxy_jump": None,
        },
        {
            "alias": "gpu-box",
            "hostname": "192.0.2.40",
            "user": "alice",
            "proxy_jump": "campus-bastion",
        },
        {"alias": "lab-gateway", "hostname": "192.0.2.5", "user": "alice", "proxy_jump": None},
        {
            "alias": "lab-server",
            "hostname": "192.0.2.30",
            "user": "alice",
            "proxy_jump": "campus-bastion",
        },
    ]


def delivery_status(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Fictional notification outcomes, isolated from the live delivery log."""
    result = []
    for row in rows:
        group = row.get("group")
        if group:
            children = delivery_status(group["events"])
            statuses = sorted({status for child in children for status in child["delivery"]})
            result.append({**row, "delivery": statuses, "group": {**group, "events": children}})
            continue
        statuses = []
        if row["type"] == "job.finished":
            if row["data"].get("job", {}).get("array_id"):
                statuses = (
                    ["failed", "grouped"]
                    if row["data"]["job"].get("array_index") == "0"
                    else ["grouped"]
                )
            elif row["data"].get("outcome") == "unknown":
                statuses = ["suppressed"]
            else:
                statuses = ["sent"]
        result.append({**row, "delivery": statuses})
    return result


def demo_chart_history(hours: int, end: datetime) -> list[dict[str, Any]]:
    """Chart examples at the demo sources' cadence, including missing/partial data."""
    current, told = now(), anchor()
    data = dashboard()
    coverage = chart_observation(data, current=current)
    groups = group_history(data)
    cadence = int(min(coverage["intervals"]))
    summary = data["summary"]
    points = []
    for age in range(hours * 3600 // cadence, -1, -1):
        at = end - timedelta(seconds=age * cadence)
        ago = max(0, (told - at).total_seconds() / 3600)
        if _unread(told - at) or ago > 480:
            continue
        partial = ago < 2
        then = {key: dict(group) for key, group in groups.items()}
        _set_clouds(then, ago, at, data)
        # A daily rhythm with a slower drift; both curves end at the figures shown for now.
        wave = 0.7 * math.sin(ago * math.pi / 12) + 0.3 * math.sin(ago / 17)
        value = round(summary["known_allocated"] + 4 * wave, 1)
        busy = round(summary["utilization"] + 15 * wave, 1)
        points.append(
            {
                "at": at.isoformat(),
                "allocated_gpus": None if partial else value,
                "known_allocated_gpus": value,
                "unknown_allocation_sources": 1 if partial else 0,
                "gpu_utilization": busy,
                "by_group": {
                    key: {
                        **group,
                        "allocated": None if partial else group["known_allocated"],
                        "known_allocated": group["known_allocated"],
                        "unknown_allocation_sources": int(partial),
                        "spend": group["spend"],
                        "spend_unknown": int(partial) + group["spend_unknown"],
                    }
                    for key, group in then.items()
                },
                "chart_coverage": {
                    "allocation": {
                        "known": coverage["allocation"]["total"] - int(partial),
                        "total": coverage["allocation"]["total"],
                    },
                    # The same machines never report theirs.
                    "utilization": {
                        "known": coverage["utilization"]["known"],
                        "total": coverage["utilization"]["total"],
                    },
                    "intervals": coverage["intervals"],
                },
            }
        )
    return points


def notifications() -> dict[str, Any]:
    """Example channels, rules, followed jobs and sent messages of the notifications tool."""
    data = dashboard()
    running = next(job for job in data["jobs"] if job["state"] == "RUNNING")
    timeout, oom, sweep = data["recent_failures"][:3]
    names = {source["id"]: source["name"] for source in data["sources"]}
    channels = [
        {"id": "desktop", "name": "This computer", "kind": "desktop", "config": {}},
        {
            "id": "team",
            "name": "Team alerts",
            "kind": "webhook",
            "config": {"format": "slack", "url": "keychain:computedeck/team-alerts"},
        },
    ]
    rule = {
        "id": "failed",
        "name": "Failed jobs",
        "enabled": True,
        "events": ["job.finished"],
        "outcomes": ["failed", "timeout", "out_of_memory", "node_fail"],
        "clusters": [],
        "users": [],
        "name_pattern": "",
        "channels": ["desktop", "team"],
        "subject": "",
        "body": "",
        "include_log": False,
        "agent": False,
        "instructions": "",
    }
    # The example has a paid machine sitting idle, so this one is on.
    idle = {
        **rule,
        "id": "idle",
        "name": "Idle machines",
        "events": ["machine.idle"],
        "outcomes": [],
        "channels": ["desktop"],
    }
    # Its limit is not passed today.
    cost = {**idle, "id": "cost", "name": "Costly days", "events": ["cost.limit"]}
    at = anchor()
    failed_tasks: dict[str, Any] = {"outcome": "failed", "tasks": 60}
    timed_out: dict[str, Any] = {"outcome": "timeout"}
    out_of_memory: dict[str, Any] = {"outcome": "out_of_memory"}
    log = [
        {
            "id": number,
            "at": (at - timedelta(minutes=minutes)).isoformat(),
            "status": "sent",
            "rule": rule["id"],
            "rule_name": rule["name"],
            "channel": channel["id"],
            "channel_name": channel["name"],
            "subject": f"{job['name']}: {outcome}",
            "about": {
                "type": "job.finished",
                "job": job["name"],
                "cluster": names[job["source_id"]],
                **about,
            },
        }
        for number, (job, outcome, about, minutes, channel) in enumerate(
            [
                (sweep, "60 tasks failed", failed_tasks, 45, channels[0]),
                (timeout, "time limit reached", timed_out, 120, channels[0]),
                (timeout, "time limit reached", timed_out, 120, channels[1]),
                (oom, "out of memory", out_of_memory, 300, channels[0]),
            ],
            start=1,
        )
    ]
    # The delivery the Overview reports as failed.
    log.insert(
        0,
        {
            **log[0],
            "id": len(log) + 1,
            "at": (at - timedelta(minutes=3)).isoformat(),
            "status": "failed",
            "channel": channels[1]["id"],
            "channel_name": channels[1]["name"],
            "error": {"code": "send_timeout", "seconds": 30},
        },
    )
    # What the idle rule sent when the workstation had stayed low for its hour.
    log.insert(
        1,
        {
            "id": len(log) + 1,
            "at": (at - timedelta(minutes=3)).isoformat(),
            "status": "sent",
            "rule": idle["id"],
            "rule_name": idle["name"],
            "channel": channels[0]["id"],
            "channel_name": channels[0]["name"],
            "subject": "dev-box has been idle for 1 h at €0.40 an hour",
            "about": {"type": "machine.idle", "machine": "dev-box"},
        },
    )
    # And when a paid machine whose GPU use nobody can read had run for its first day.
    log.append(
        {
            **log[1],
            "id": len(log) + 1,
            "at": (at - timedelta(days=2, hours=4)).isoformat(),
            "subject": "sd-inference ran for a day",
            "about": {"type": "machine.running", "machine": "sd-inference"},
        }
    )
    watch = {
        "id": "example",
        "name": running["name"],
        "job": running["id"],
        "channels": ["desktop"],
        "starts": False,
    }
    return {"channels": channels, "rules": [rule, idle, cost], "watches": [watch], "log": log}
