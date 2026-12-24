"""Observed usage integrals. Missing collection time is never filled with zero."""

import math
from bisect import bisect_left
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from .drivers.cloud import instance_lifecycle
from .summary import (
    PROBE_INTERVAL,
    RUNNING,
    fresh,
    gpu_allocation,
    instance_group,
    manual_state,
    ssh_sampled_at,
    timestamp,
)

HOLD_SECONDS = 1800


# What a history point holds beyond the fleet's own figures; never part of chart points.
BREAKDOWNS = ("by_group", "by_login", "by_account", "by_machine")


def _sample(scope: dict[str, Any]) -> dict[str, Any]:
    return {
        "allocated": scope["allocated"],
        "known_allocated": scope["known_allocated"],
        "unknown_allocation_sources": scope["unknown_allocation_sources"],
        "spend": scope["spend"]["rates"],
        "spend_unknown": len(scope["spend"]["unpriced"]),
    }


def group_history(data: dict[str, Any]) -> dict[str, Any]:
    source_ids = {source["id"] for source in data["sources"]}
    active = {source["cluster_id"] for source in data["sources"] if source["enabled"]}
    active.update(
        f"platform:{(item.get('platform') or '').strip().lower()}"
        for item in data["instances"]
        if item["source_id"] not in source_ids
    )
    return {
        key: _sample(group) for key, group in data["summary"]["groups"].items() if key in active
    }


def login_history(data: dict[str, Any]) -> dict[str, Any]:
    """The same figures for each enabled login, keyed by source id.

    Scheduler logins with one cluster and username list the same jobs, so they count once,
    under the first of them. Machines that belong to no login keep their platform's key and
    figures, so the logins add up to the groups.
    """
    result: dict[str, Any] = {}
    twins: dict[tuple[str, str], str] = {}
    for source in data["sources"]:
        if not source["enabled"]:
            continue
        key = source["id"]
        if source["kind"] == "cluster" and source["username"]:
            key = twins.setdefault((source["cluster_id"], source["username"]), key)
        sample = _sample(data["summary"]["sources"][source["id"]])
        # Of two twins, the one that knows more: a stale listing knows nothing.
        if key not in result or _known(sample) > _known(result[key]):
            result[key] = sample
    clusters = {source["cluster_id"] for source in data["sources"]}
    result.update((key, group) for key, group in group_history(data).items() if key not in clusters)
    return result


def _known(sample: dict[str, Any]) -> tuple[bool, int]:
    known = sample["known_allocated"]
    return sample["allocated"] is not None, -1 if known is None else known


def account_history(data: dict[str, Any]) -> dict[str, dict[str, int]]:
    """GPUs of current running jobs by scheduler account, for each cluster with an enabled
    login. Jobs without an account or a GPU count are left out; the cluster's own figure
    says when its job lists are incomplete."""
    kinds = {source["id"]: source["kind"] for source in data["sources"] if source["enabled"]}
    clusters = {s["id"]: s["cluster_id"] for s in data["sources"]}
    result: dict[str, dict[str, int]] = {
        clusters[source_id]: {} for source_id, kind in kinds.items() if kind == "cluster"
    }
    current = set(data["summary"]["jobs"]["current_ids"])
    counted = set()
    for job in data["jobs"]:
        if (
            job["id"] in current
            and job["id"] not in counted
            and kinds.get(job["source_id"]) == "cluster"
            and job.get("state", "").upper() in RUNNING
            and job.get("account")
            and job.get("gpu_count") is not None
        ):
            counted.add(job["id"])
            accounts = result[clusters[job["source_id"]]]
            accounts[job["account"]] = accounts.get(job["account"], 0) + job["gpu_count"]
    return result


def machine_history(data: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Each running machine that adds GPU-hours or money to its group, by id: how many GPUs
    and what price, with the name and GPU model by which it can still be told once it has ended
    and left the provider's list. ``rate`` is None where no price is known."""
    groups = {source["id"]: source["cluster_id"] for source in data["sources"]}
    paused = {source["id"] for source in data["sources"] if not source["enabled"]}
    # A machine without a known price or state, or whose login is not current, is not counted.
    unpriced = {entry["subject"]["id"] for entry in data["summary"]["spend"]["unpriced"]}
    unmeasured = {entry["subject"]["id"] for entry in data["summary"]["unmeasured"]}
    result = {}
    for item in data["instances"]:
        manual = item.get("manual")
        state = manual_state(item) if manual else item.get("state")
        if instance_lifecycle(state) != "held" or (not manual and item["source_id"] in paused):
            continue
        ids = {item["id"], item["source_id"]}
        priced = item.get("hourly_cost") is not None and item.get("currency") and not unpriced & ids
        # A machine that is also a cluster's node, or is only a shortcut, counts its GPUs
        # elsewhere or not at all.
        counted = not (
            item.get("same_node") or (manual and not item.get("monitoring")) or unmeasured & ids
        )
        gpus = gpu_allocation(item) if counted else None
        if not priced and not gpus:
            continue
        result[item["id"]] = {
            "name": item.get("name") or item["id"],
            "group": instance_group(item, groups),
            "gpu_type": item.get("gpu_type"),
            "gpu_count": item.get("gpu_count"),
            "gpus": gpus,
            "rate": item["hourly_cost"] if priced else None,
            "currency": item["currency"] if priced else None,
        }
    return result


def rollup_history(
    points: list[dict[str, Any]],
    hours: int,
    *,
    end: datetime | None = None,
    bucket_seconds: int = 3600,
    by: str = "by_group",
) -> dict[str, Any]:
    """Hourly integrals of one breakdown of the points; ``groups`` holds its keys."""
    end = end or datetime.now(UTC)
    start = end - timedelta(hours=hours)
    gap = timedelta(seconds=HOLD_SECONDS)
    buckets: dict[datetime, dict[str, Any]] = {}
    cursor = datetime.fromtimestamp(int(start.timestamp()) // bucket_seconds * bucket_seconds, UTC)
    while cursor < end:
        left, right = max(start, cursor), min(end, cursor + timedelta(seconds=bucket_seconds))
        buckets[cursor] = {
            "at": left.isoformat(),
            "end": right.isoformat(),
            "observed_seconds": 0.0,
            "groups": {},
        }
        cursor += timedelta(seconds=bucket_seconds)
    for index, point in enumerate(points):
        at = datetime.fromisoformat(point["at"])
        next_at = (
            datetime.fromisoformat(points[index + 1]["at"]) if index + 1 < len(points) else end
        )
        left, right = max(start, at), min(end, next_at, at + gap)
        if by not in point:
            continue  # Pre-upgrade points have no breakdown, including known zeroes.
        while left < right:
            hour = datetime.fromtimestamp(
                int(left.timestamp()) // bucket_seconds * bucket_seconds, UTC
            )
            stop = min(right, hour + timedelta(seconds=bucket_seconds))
            seconds = (stop - left).total_seconds()
            bucket = buckets[hour]
            bucket["observed_seconds"] += seconds
            for key, sample in point[by].items():
                group = bucket["groups"].get(key)
                if group is None:
                    group = bucket["groups"][key] = {
                        "gpu_hours": None,
                        "gpu_observed_seconds": 0.0,
                        "spend": {},
                        "observed_seconds": 0.0,
                        "gpu_partial": False,
                        "spend_partial": False,
                        "spend_known": False,
                        "observed_from": left,
                    }
                group["observed_to"] = stop
                group["observed_seconds"] += seconds
                allocated = sample["allocated"]
                known = allocated if allocated is not None else sample["known_allocated"]
                if known is not None:
                    group["gpu_observed_seconds"] += seconds
                    group["gpu_hours"] = (group["gpu_hours"] or 0) + known * seconds / 3600
                group["gpu_partial"] |= allocated is None or bool(
                    sample["unknown_allocation_sources"]
                )
                group["spend_partial"] |= bool(sample["spend_unknown"])
                group["spend_known"] |= bool(sample["spend"]) or not sample["spend_unknown"]
                for currency, rate in sample["spend"].items():
                    group["spend"][currency] = (
                        group["spend"].get(currency, 0) + rate * seconds / 3600
                    )
            left = stop
    for bucket in buckets.values():
        edges = datetime.fromisoformat(bucket["at"]), datetime.fromisoformat(bucket["end"])
        duration = (edges[1] - edges[0]).total_seconds()
        for group in bucket["groups"].values():
            # When it was first and last read, said only where that is not the whole bucket.
            for edge, name in zip(edges, ("observed_from", "observed_to"), strict=True):
                moment = group.pop(name)
                if moment != edge:
                    group[name] = moment.isoformat()
            missing = group["observed_seconds"] < duration - 0.001
            group["gpu_partial"] |= missing
            group["spend_partial"] |= missing
    return {"start": start.isoformat(), "end": end.isoformat(), "buckets": list(buckets.values())}


def add_unread(
    rollups: dict[str, Any],
    data: dict[str, Any],
    key_of: Callable[[dict[str, Any]], str] | None = None,
) -> dict[str, Any]:
    """A machine that still runs was held and billed while ComputeDeck was not reading too. Its
    GPUs and its price for the unread time are added inside the record, so that a period's sums
    hold what its run has used and cost. What was not read stays marked: other machines may have
    come and gone meanwhile. ``key_of`` names a machine's group in these rollups."""
    sources = {source["id"]: source for source in data["sources"]}
    clusters = {source["id"]: source["cluster_id"] for source in data["sources"]}
    unmeasured = {entry["subject"]["id"] for entry in data["summary"]["unmeasured"]}
    runs = []
    for item in data["instances"]:
        source = sources.get(item["source_id"])
        since = timestamp(item.get("started_at")) or timestamp(item.get("seen_running_since"))
        currency = item.get("currency")
        price = item.get("hourly_cost") if currency else None
        # Only a rented machine holds its GPUs while nobody looks; another's use was not seen.
        rented = item.get("metrics_scope") != "host_visible" and not item.get("same_node")
        gpus = item.get("gpu_count") if rented and item["id"] not in unmeasured else None
        if (
            not source
            or not source["enabled"]
            or not since
            or (price is None and not gpus)
            or instance_lifecycle(item.get("state")) != "held"
        ):
            continue
        # A listing that is no longer current vouches only for the time up to its last answer.
        current = fresh(source, "instances")
        answered = None if current else timestamp(source.get("last_success"))
        if not current and not answered:
            continue
        until = None if answered is None else datetime.fromisoformat(answered)
        home = key_of(item) if key_of else instance_group(item, clusters)
        runs.append((home, gpus, currency, price, datetime.fromisoformat(since), until))
    recording = False
    for bucket in rollups["buckets"]:
        recording = recording or bucket["observed_seconds"] > 0
        if not recording:
            continue
        left, right = (datetime.fromisoformat(bucket[edge]) for edge in ("at", "end"))
        for key, gpus, currency, price, start, until in runs:
            group = bucket["groups"].get(key) or {
                "gpu_hours": None,
                "gpu_observed_seconds": 0.0,
                "spend": {},
                "observed_seconds": 0.0,
                "gpu_partial": True,
                "spend_partial": True,
                "spend_known": True,
            }
            observed = group["observed_seconds"]
            began, ended = max(left, start), min(right, until or right)
            # Of what was read, only the part before the run or after its last answer is not
            # the run's own.
            first = datetime.fromisoformat(group.get("observed_from", bucket["at"]))
            last = datetime.fromisoformat(group.get("observed_to", bucket["end"]))
            outside = sum(max(0.0, span.total_seconds()) for span in (began - first, last - ended))
            unread = min(
                (ended - began).total_seconds() - max(0.0, observed - outside),
                (right - left).total_seconds() - observed,
            )
            if unread <= 1:
                continue
            group = bucket["groups"][key] = {**group, "gpu_partial": True, "spend_partial": True}
            if price is not None:
                spend = group["spend"].get(currency, 0) + price * unread / 3600
                group["spend"] = {**group["spend"], currency: spend}
            if gpus:
                group["gpu_hours"] = (group["gpu_hours"] or 0) + gpus * unread / 3600
    return rollups


def day_spend(rollups: dict[str, Any], since: datetime) -> tuple[dict[str, float], bool]:
    """What the Cost page shows from ``since`` on: the amount in each currency, the hour that
    ``since`` falls in prorated, and whether any time or price of it is missing."""
    end = datetime.fromisoformat(rollups["end"])
    spend: dict[str, float] = {}
    observed, partial = 0.0, False
    for bucket in rollups["buckets"]:
        left, right = (datetime.fromisoformat(bucket[edge]) for edge in ("at", "end"))
        seconds = (right - max(left, since)).total_seconds()
        if seconds <= 0:
            continue
        fraction = seconds / (right - left).total_seconds()
        observed += bucket["observed_seconds"] * fraction
        for group in bucket["groups"].values():
            partial |= group["spend_partial"]
            for currency, amount in group["spend"].items():
                spend[currency] = spend.get(currency, 0) + amount * fraction
    return spend, partial or observed < (end - since).total_seconds() - 0.001


def account_points(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Points with one ``by_account`` sample per cluster and account, keyed "cluster/account".

    An account named anywhere in the points holds no GPUs while its cluster is listed
    without it: a known zero, not a gap. What the cluster's own figure does not know (a
    login that is not current, a job without a GPU count), its accounts do not know either.
    """
    names = {
        (cluster, account)
        for point in points
        for cluster, accounts in point.get("by_account", {}).items()
        for account in accounts
    }
    accounts_of: dict[str, list[tuple[str, str]]] = {}
    for cluster, account in names:
        accounts_of.setdefault(cluster, []).append((account, f"{cluster}/{account}"))
    # Readers never change a sample, so equal ones are one object: far fewer to build.
    shared: dict[tuple[int | None, bool, int], dict[str, Any]] = {}
    result = []
    for point in points:
        if "by_account" not in point:
            result.append({"at": point["at"]})
            continue
        samples = {}
        for cluster, accounts in accounts_of.items():
            group = point.get("by_group", {}).get(cluster)
            if group is None or cluster not in point["by_account"]:
                continue
            held = point["by_account"][cluster]
            complete = group["allocated"] is not None
            unknown = group["unknown_allocation_sources"]
            for account, key in accounts:
                known = None if group["known_allocated"] is None else held.get(account, 0)
                sample = shared.get((known, complete, unknown))
                if sample is None:
                    sample = shared[(known, complete, unknown)] = {
                        "allocated": known if complete else None,
                        "known_allocated": known,
                        "unknown_allocation_sources": unknown,
                        "spend": {},
                        "spend_unknown": 0,
                    }
                samples[key] = sample
        result.append({"at": point["at"], "by_account": samples})
    return result


def machine_points(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Points with one ``by_machine`` sample per machine: its GPU-hours and what it cost.
    Older records name only paid machines and not their GPUs, so their hours stay unknown."""
    return [
        {
            "at": point["at"],
            "by_machine": {
                key: {
                    "allocated": machine.get("gpus"),
                    "known_allocated": machine.get("gpus"),
                    "unknown_allocation_sources": 0,
                    "spend": {}
                    if machine["rate"] is None
                    else {machine["currency"]: machine["rate"]},
                    "spend_unknown": int(machine["rate"] is None),
                }
                for key, machine in point["by_machine"].items()
            },
        }
        if "by_machine" in point
        else {"at": point["at"]}
        for point in points
    ]


def machine_names(points: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Every machine of the points, as it was last seen, and when that was."""
    return {
        key: {name: machine[name] for name in ("name", "group", "gpu_type", "gpu_count")}
        | {"last": point["at"]}
        for point in points
        for key, machine in point.get("by_machine", {}).items()
    }


def breakdown_history(
    points: list[dict[str, Any]], hours: int, data: dict[str, Any], *, end: datetime | None = None
) -> dict[str, Any]:
    """Usage by login, by scheduler account and by machine, each in the shape of
    ``rollup_history`` and with the unread time that ``add_unread`` adds to the groups."""
    end = end or datetime.now(UTC)
    login = rollup_history(points, hours, end=end, by="by_login")
    machine = rollup_history(machine_points(points), hours, end=end, by="by_machine")
    return {
        "login": add_unread(login, data, lambda item: item["source_id"]),
        "account": rollup_history(account_points(points), hours, end=end, by="by_account"),
        "machine": add_unread(machine, data, lambda item: item["id"])
        | {"machines": machine_names(points)},
    }


def chart_observation(data: dict[str, Any], *, current: datetime | None = None) -> dict[str, Any]:
    """Coverage at collection time, not inferred later from today's configuration."""
    sources = {s["id"]: s for s in data["sources"] if s["enabled"]}
    manuals = {i["id"]: i for i in data["instances"] if i.get("manual") and i.get("monitoring")}
    subjects = set(sources) | set(manuals)
    owners = {i["id"]: i["id"] if i.get("manual") else i["source_id"] for i in data["instances"]}
    unknown = {
        owners.get(entry["subject"]["id"], entry["subject"]["id"])
        for entry in data["summary"]["unmeasured"]
    }
    current = current or datetime.now(UTC)
    running_jobs = [
        j
        for j in data["jobs"]
        if j.get("state", "").upper() in RUNNING
        and j["source_id"] in sources
        and (j.get("gpu_count") or 0) > 0
    ]
    running_instances = [
        i
        for i in data["instances"]
        if not i.get("same_node")
        and (not i.get("manual") or i.get("monitoring"))
        and (i.get("manual") or i["source_id"] in sources)
        and instance_lifecycle(i.get("state")) == "held"
        and (i.get("gpu_count") or 0) > 0
    ]
    # Schedulers do not say how busy a job's GPUs are: a cluster counts only where jobs do.
    reporting = [j for j in running_jobs if j.get("gpu_utilization") is not None]
    utilization_subjects = {
        owners.get(i["id"], i["source_id"]) for i in reporting + running_instances
    } | {key for key in unknown if sources.get(key, {}).get("kind") != "cluster"}
    sampled = [j for j in running_jobs if fresh(sources[j["source_id"]], "jobs")] + [
        i
        for i in running_instances
        if i.get("ssh_status") == "reachable"
        and (at := ssh_sampled_at(i))
        and (current - datetime.fromisoformat(at)).total_seconds() < 720
    ]
    measured = {
        owners.get(i["id"], i["source_id"])
        for i in sampled
        if i.get("gpu_utilization") is not None
        and (i.get("gpu_observed_count", i.get("gpu_count")) or 0) > 0
    }
    return {
        "allocation": {"known": len(subjects - unknown), "total": len(subjects)},
        "utilization": {"known": len(measured), "total": len(utilization_subjects)},
        "intervals": [s["interval_minutes"] * 60 for s in sources.values()]
        + [PROBE_INTERVAL.total_seconds() for _ in manuals],
    }


def chart_history(
    points: list[dict[str, Any]], hours: int, *, end: datetime, current: datetime
) -> dict[str, Any]:
    """Aggregate raw observations; empty bins and unknown values never become zero."""
    seconds = 300 if hours <= 24 else 3600 if hours <= 168 else 86400
    start = end - timedelta(hours=hours)
    usage = usage_chart_series(points, hours, end=end, current=current, seconds=seconds)
    available = [p for p in points if datetime.fromisoformat(p["at"]) <= end]
    last_sample = max((p["at"] for p in available), default=None)
    preceding = [p for p in available if datetime.fromisoformat(p["at"]) < start]
    previous_sample = max(preceding, key=lambda p: p["at"], default=None)
    points = sorted(
        (p for p in available if start <= datetime.fromisoformat(p["at"])),
        key=lambda p: p["at"],
    )
    bins: list[tuple[datetime, datetime, list[dict[str, Any]]]] = []
    cursor = start
    index = 0
    while cursor < end:
        boundary = datetime.fromtimestamp((int(cursor.timestamp()) // seconds + 1) * seconds, UTC)
        right = min(end, boundary)
        samples = []
        while index < len(points):
            at = datetime.fromisoformat(points[index]["at"])
            if at >= right and not (right == end and at == end):
                break
            samples.append(points[index])
            index += 1
        bins.append((cursor, right, samples))
        cursor = right
    series = []
    for metric, field in (("utilization", "gpu_utilization"), ("allocation", "allocated_gpus")):
        buckets: list[dict[str, Any]] = []
        previous: dict[str, Any] | None = previous_sample
        for left, right, samples in bins:
            observation = samples[-1] if samples else previous
            intervals = (observation or {}).get("chart_coverage", {}).get("intervals", [])
            expected = (
                max(1, math.ceil(sum((right - left).total_seconds() / n for n in intervals)))
                if intervals
                else None
            )
            threshold = 2 * min(intervals) if intervals else HOLD_SECONDS
            # A reading from just before an hour says nothing of the whole hour.
            held = (
                not samples
                and previous is not None
                and (right - left).total_seconds() <= threshold
                and (left - datetime.fromisoformat(previous["at"])).total_seconds() < threshold
            )
            readings = [previous] if held and previous is not None else samples
            values = [
                p.get(field)
                if p.get(field) is not None or metric == "utilization"
                else p.get("known_allocated_gpus")
                for p in readings
            ]
            known_values = [v for v in values if v is not None]
            coverage = [p.get("chart_coverage", {}).get(metric) for p in readings]
            complete_coverage = bool(coverage) and all(c is not None for c in coverage)
            known = min(c["known"] for c in coverage) if complete_coverage else None
            total = max(c["total"] for c in coverage) if complete_coverage else None
            missing_sources = any(c is not None and c["known"] < c["total"] for c in coverage)
            lower_bound = metric == "allocation" and (
                missing_sources
                or any(
                    (p.get("allocated_gpus") is None and p.get("known_allocated_gpus") is not None)
                    or bool(p.get("unknown_allocation_sources", 0))
                    for p in readings
                )
            )
            partial = lower_bound or any(v is None for v in values) or missing_sources
            reason = None
            if not known_values:
                reason = (
                    "chart_unknown"
                    if readings
                    else "chart_not_collecting"
                    if previous is not None
                    else "chart_no_samples"
                )
            buckets.append(
                {
                    "start": left.isoformat(),
                    "end": right.isoformat(),
                    "value": sum(known_values) / len(known_values) if known_values else None,
                    "min": min(known_values) if known_values else None,
                    "max": max(known_values) if known_values else None,
                    "samples": 0 if held else len(known_values),
                    "held_from": previous["at"] if held and previous is not None else None,
                    "expected_samples": expected,
                    "known_sources": known,
                    "total_sources": total,
                    "partial": partial,
                    "lower_bound": lower_bound,
                    "gap_reason": {"code": reason} if reason else None,
                    "so_far": right == current,
                }
            )
            if samples:
                previous = samples[-1]
        bucket_values = [b["value"] for b in buckets if b["value"] is not None]
        gaps = [b for b in buckets if b["value"] is None]
        lower_bound = any(b["lower_bound"] for b in buckets if b["value"] is not None)

        def rounded(value: float, lower: bool = lower_bound) -> float:
            return math.floor(value * 10) / 10 if lower else round(value, 1)

        series.append(
            {
                "id": metric,
                "format": {"kind": "percent" if metric == "utilization" else "gpu"},
                "buckets": buckets,
                "summary": {
                    "code": "chart_summary" if bucket_values else "chart_empty_summary",
                    "mean": rounded(sum(bucket_values) / len(bucket_values))
                    if bucket_values
                    else None,
                    "min": rounded(min(b["min"] for b in buckets if b["min"] is not None))
                    if bucket_values
                    else None,
                    "max": rounded(max(b["max"] for b in buckets if b["max"] is not None))
                    if bucket_values
                    else None,
                    "lower_bound": lower_bound,
                    "gaps": sum(
                        b["value"] is None and (i == 0 or buckets[i - 1]["value"] is not None)
                        for i, b in enumerate(buckets)
                    ),
                    "minutes": round(
                        sum(
                            (
                                datetime.fromisoformat(b["end"])
                                - datetime.fromisoformat(b["start"])
                            ).total_seconds()
                            / 60
                            for b in gaps
                        )
                    ),
                    "partial": sum(b["partial"] for b in buckets),
                },
            }
        )
    return {
        "start": start.isoformat(),
        "end": end.isoformat(),
        "as_of": current.isoformat(),
        "bucket_seconds": seconds,
        "last_sample": last_sample,
        "series": series,
        "usage_series": usage,
    }


def usage_chart_series(
    points: list[dict[str, Any]], hours: int, *, end: datetime, current: datetime, seconds: int
) -> list[dict[str, Any]]:
    """Observed integrals by group and currency, with the same honest bucket contract."""
    rollup = rollup_history(points, hours, end=end, bucket_seconds=seconds)
    groups = sorted({key for b in rollup["buckets"] for key in b["groups"]})
    currencies = sorted(
        {c for b in rollup["buckets"] for g in b["groups"].values() for c in g["spend"]}
    )
    stamps = sorted(p["at"] for p in points if "by_group" in p)
    counts = [
        bisect_left(stamps, b["end"]) - bisect_left(stamps, b["at"]) for b in rollup["buckets"]
    ]
    result = []
    for kind, key in [("gpu_hours", g) for g in groups] + [("money", c) for c in currencies]:
        buckets = []
        for b, count in zip(rollup["buckets"], counts, strict=True):
            entries = (
                [b["groups"][key]]
                if kind == "gpu_hours" and key in b["groups"]
                else list(b["groups"].values())
                if kind == "money"
                else []
            )
            values = (
                [g["gpu_hours"] for g in entries if g["gpu_hours"] is not None]
                if kind == "gpu_hours"
                else [g["spend"][key] for g in entries if key in g["spend"]]
            )
            partial = any(
                g["gpu_partial" if kind == "gpu_hours" else "spend_partial"] for g in entries
            )
            if kind == "money":
                partial |= len(entries) < len(groups)
            value = sum(values) if values else None
            buckets.append(
                {
                    "start": b["at"],
                    "end": b["end"],
                    "value": value,
                    "min": value,
                    "max": value,
                    "samples": count,
                    "held_from": None,
                    "expected_samples": None,
                    "known_sources": None,
                    "total_sources": None,
                    "partial": partial,
                    "lower_bound": partial and value is not None,
                    "gap_reason": {"code": "chart_no_samples"} if value is None else None,
                    "so_far": b["end"] == current.isoformat(),
                }
            )
        known = [b["value"] for b in buckets if b["value"] is not None]
        result.append(
            {
                "id": f"{kind}:{key}",
                "label": key,
                "group_key": key if kind == "gpu_hours" else None,
                "format": {"kind": kind, **({"currency": key} if kind == "money" else {})},
                "buckets": buckets,
                "summary": {
                    "code": "chart_summary" if known else "chart_empty_summary",
                    "mean": sum(known) / len(known) if known else None,
                    "min": min(known) if known else None,
                    "max": max(known) if known else None,
                    "lower_bound": any(b["lower_bound"] for b in buckets),
                    "gaps": sum(
                        b["value"] is None and (i == 0 or buckets[i - 1]["value"] is not None)
                        for i, b in enumerate(buckets)
                    ),
                    "minutes": sum(
                        (
                            datetime.fromisoformat(b["end"]) - datetime.fromisoformat(b["start"])
                        ).total_seconds()
                        / 60
                        for b in buckets
                        if b["value"] is None
                    ),
                    "partial": sum(b["partial"] for b in buckets),
                },
            }
        )
    return result
