"""Following one job: "tell me when it ends".

A watch is a rule for one job or one job array. It sends one message when the job, or the
last element of the array, has ended, and is then removed. When that ending can no longer
arrive, the message says that the outcome is unknown. A job that still waits in the queue
gets a message when it starts as well.
"""

from collections import Counter
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..events import OUTCOMES
from ..store import Store
from ..summary import PENDING


class WatchInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: str = Field(min_length=1, max_length=200)
    # The id the dashboard lists: of a job, or of an array with its cluster in front.
    job: str = Field(min_length=1, max_length=300)
    # Left out: a notification on this computer.
    channels: list[str] = Field(default_factory=list, max_length=10)


def _names(job: dict[str, Any], cluster_id: Any) -> tuple[Any, str]:
    return job.get("id"), f"{cluster_id}:{job.get('array_id')}"


def covers(rule: dict[str, Any], event: dict[str, Any]) -> bool:
    data = event.get("data") or {}
    return rule["job"] in _names(data.get("job") or {}, data.get("cluster_id"))


def live(store: Store, source_id: str, job: str) -> list[dict[str, Any]]:
    """The jobs a watch covers that have not ended, as far as the last collection knows."""
    snapshot = store.snapshot(source_id) or {}
    active = [
        row
        for row in snapshot.get("jobs") or []
        if str(row.get("state") or "").lower() not in OUTCOMES
    ]
    # These left the queue, and accounting has not said yet how they ended.
    return [
        row
        for row in [*active, *(snapshot.get("lifecycle_pending") or [])]
        if job in _names(row, row.get("cluster_id"))
    ]


def waits(jobs: list[dict[str, Any]], job: str) -> bool:
    """Whether a watch on ``job`` should also tell when it starts: one job, still queued."""
    return any(
        row.get("id") == job and str(row.get("state") or "").upper() in PENDING for row in jobs
    )


def gone(store: Store, rule: dict[str, Any]) -> bool:
    """Whether the last successful collection has nothing of the watched job, in any state."""
    snapshot = store.snapshot(rule["source_id"]) or {}
    # No job list: not collected since the source's connection changed.
    if "jobs" not in snapshot:
        return False
    rows = [*snapshot["jobs"], *(snapshot.get("lifecycle_pending") or [])]
    return not any(rule["job"] in _names(row, row.get("cluster_id")) for row in rows)


def lost_text(rule: dict[str, Any], cluster: str, language: str) -> tuple[str, str]:
    name, job = " ".join(str(rule.get("name")).split()), rule["job"].rsplit(":", 1)[-1]
    if language == "zh-CN":
        body = f"{name}（{job}）已不在任务列表中。ComputeDeck 没有记录到它是如何结束的。"
        return f"{name}：结果未知（{cluster}）", body
    body = f"{name} ({job}) is no longer listed. ComputeDeck did not record how it ended."
    return f"{name}: outcome unknown on {cluster}", body


def array_outcomes(store: Store, event: dict[str, Any]) -> Counter[str]:
    """How the elements of the event's array ended, by outcome; the latest attempt counts."""
    data = event["data"]
    array = data["job"]["array_id"]
    outcomes: dict[str, str] = {}
    for row in store.query_events(5000, types=["job.finished"], q=str(array)):
        job = row["data"].get("job") or {}
        if job.get("array_id") == array and row["data"].get("cluster_id") == data.get("cluster_id"):
            outcomes.setdefault(str(job.get("id")), str(row["data"].get("outcome") or "unknown"))
    return Counter(outcomes.values())
