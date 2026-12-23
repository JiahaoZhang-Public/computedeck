"""Reads kept between requests and made on worker threads never serve an older state."""

import asyncio
import json
import random
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from computedeck.app import create_app
from computedeck.events import group_events
from computedeck.records import SourceInput, source_record
from computedeck.store import Store, now


def make_source(store: Store, name: str = "Cluster A") -> dict[str, Any]:
    body = SourceInput(name=name, driver="slurm", username="alice", ssh_alias="cluster-a")
    source = source_record(body)
    source.update(last_success=now(), status="ready", capabilities=["jobs", "history"])
    store.save_source(source)
    return source


def job(source: dict[str, Any], number: int) -> dict[str, Any]:
    return {
        "id": f"{source['cluster_id']}:{number}",
        "cluster_id": source["cluster_id"],
        "name": "train",
        "user": "alice",
        "state": "RUNNING",
        "gpu_count": 1,
    }


def finished(source: dict[str, Any], number: int, ended: datetime) -> dict[str, Any]:
    return {
        **job(source, number),
        "submitted_at": (ended - timedelta(minutes=20)).isoformat(),
        "started_at": (ended - timedelta(minutes=10)).isoformat(),
        "ended_at": ended.isoformat(),
    }


def wait_samples(dashboard: dict[str, Any], source: dict[str, Any]) -> int:
    return sum(b["samples"] for b in dashboard["wait_history"][source["id"]]["buckets"])


def test_each_kind_of_write_shows_in_the_next_dashboard(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    store = Store(data_dir / "computedeck.sqlite")
    source = make_source(store)
    with TestClient(create_app(data_dir, polling=False)) as client:

        def get() -> dict[str, Any]:
            return client.get("/api/dashboard").json()

        assert get()["jobs"] == []
        store.save_snapshot(source["id"], {"jobs": [job(source, 1)]})
        assert [row["id"] for row in get()["jobs"]] == [job(source, 1)["id"]]
        # The same snapshot again is served from what was kept, with nothing added to it twice.
        assert get()["jobs"] == get()["jobs"]
        store.save_snapshot(source["id"], {"jobs": [job(source, 2)]})
        assert [row["id"] for row in get()["jobs"]] == [job(source, 2)["id"]]

        assert wait_samples(get(), source) == 0
        store.record_job_waits(source, [finished(source, 3, datetime.now(UTC))])
        assert wait_samples(get(), source) == 1
        # A write through another connection counts too.
        other = Store(data_dir / "computedeck.sqlite")
        other.record_job_waits(source, [finished(other.sources()[0], 4, datetime.now(UTC))])
        other.db.close()
        assert wait_samples(get(), source) == 2
        # Reconnecting a login drops its samples.
        store.save_source({**source, "ssh_alias": "cluster-b"})
        assert wait_samples(get(), source) == 0

        store.delete_source(source["id"])
        assert get()["jobs"] == [] and get()["wait_history"] == {}
    store.db.close()


def test_kept_wait_summary_follows_the_clock(store: Store) -> None:
    source = make_source(store)
    current = datetime.now(UTC)
    store.record_job_waits(source, [finished(source, 1, current - timedelta(days=30, hours=-1))])
    later = finished(source, 2, current + timedelta(hours=1))
    with store.db:
        store.db.execute(
            "INSERT INTO job_wait_samples VALUES (?, ?, ?, ?, ?)",
            (
                source["id"],
                later["id"],
                later["started_at"],
                later["ended_at"],
                json.dumps({**later, "qos": None, "partition": None}),
            ),
        )
    sources = store.sources()

    def samples(at: datetime) -> int:
        return wait_samples({"wait_history": store._wait_history(sources, at)}, source)

    assert samples(current) == 1
    assert samples(current + timedelta(minutes=30)) == 1
    # The second one has ended by now, and the first is more than 30 days old.
    assert samples(current + timedelta(hours=2)) == 1
    assert samples(current + timedelta(days=31)) == 0
    # A clock set back does not keep what was summarized later.
    assert samples(current) == 1


def test_since_returns_the_full_reply_after_a_change(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    store = Store(data_dir / "computedeck.sqlite")
    source = make_source(store)
    with TestClient(create_app(data_dir, polling=False)) as client:
        token = client.get("/api/dashboard").json()["token"]
        assert client.get(f"/api/dashboard?since={token}").json() == {
            "unchanged": True,
            "token": token,
        }
        store.save_snapshot(source["id"], {"jobs": [job(source, 1)]})
        changed = client.get(f"/api/dashboard?since={token}").json()
        assert changed["token"] != token and len(changed["jobs"]) == 1
    store.db.close()


async def test_threaded_read_keeps_one_state_and_reports_what_it_skipped(store: Store) -> None:
    source = make_source(store)
    with store.db:
        store.db.execute("INSERT INTO sources VALUES ('broken', 'not JSON')")
    started, proceed = threading.Event(), threading.Event()

    def work(data: Store) -> list[str]:
        started.set()
        assert proceed.wait(10)
        return [row["id"] for row in data.sources()]

    read = asyncio.create_task(store.read(work))
    await asyncio.to_thread(started.wait, 10)
    # A write that does not read the sources itself, so only the threaded read sees the bad row.
    added = {**source, "id": "added"}
    with store.db:
        store.db.execute("INSERT INTO sources VALUES ('added', ?)", (json.dumps(added),))
    proceed.set()
    assert await read == [source["id"]]
    # A write came in between, so the skipped row may have been repaired: not reported yet.
    assert store.unreadable_rows() == {}
    ids = await store.read(lambda data: [row["id"] for row in data.sources()])
    assert ids == [source["id"], "added"]
    assert store.unreadable_rows() == {"sources": 1}
    store.close()


async def test_a_slow_read_does_not_hold_up_other_requests(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(tmp_path / "data", polling=False)
    release = threading.Event()
    dashboard = Store.dashboard

    def slow(self: Store) -> dict[str, Any]:
        if self.readonly:
            assert release.wait(10), "the other request never got through"
        return dashboard(self)

    monkeypatch.setattr(Store, "dashboard", slow)
    transport = httpx.ASGITransport(app=app)
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client,
    ):
        waiting = asyncio.create_task(client.get("/api/dashboard"))
        assert (await client.get("/api/ping")).status_code == 200
        assert not waiting.done()
        release.set()
        assert (await waiting).status_code == 200


@pytest.mark.parametrize("include_changes", [False, True])
def test_grouped_pages_match_grouping_the_whole_log(store: Store, include_changes: bool) -> None:
    rng = random.Random(1)
    start = datetime.now(UTC) - timedelta(days=2)
    events = []
    for collection in range(60):
        kind = rng.choice(["job.finished", "job.started", "change.source"])
        observed = (start + timedelta(minutes=collection)).isoformat()
        source = rng.choice(["a", "b", None])
        for row in range(rng.choice([1, 2, 3, 6])):
            events.append(
                {
                    "key": f"{collection}-{row}",
                    "type": kind,
                    "source_id": source,
                    "at": observed,
                    "data": {"observed_at": observed, "name": f"n{collection % 4}"},
                }
            )
    # Collections interleave, as when two sources report at once.
    for index in range(0, len(events) - 5, 3):
        events[index : index + 5] = rng.sample(events[index : index + 5], 5)
    store.add_events(events)
    visible = [
        row for row in store.events(0, 1000, include_changes=include_changes) if not row["silent"]
    ]
    for q in (None, "n1"):
        matching = [row for row in visible if q is None or row["data"]["name"] == q]
        whole = group_events(matching)
        for limit, before, after in [(1, None, None), (7, None, None), (200, None, None)] + [
            (rng.randrange(1, 9), rng.randrange(1, 200), rng.choice([None, rng.randrange(150)]))
            for _ in range(60)
        ]:
            expected = [
                row
                for row in whole
                if (before is None or row["id"] < before) and (after is None or row["id"] > after)
            ][:limit]
            assert (
                store.query_events(
                    limit,
                    before_id=before,
                    after_id=after,
                    q=q,
                    group=True,
                    include_changes=include_changes,
                )
                == expected
            ), (q, limit, before, after)
