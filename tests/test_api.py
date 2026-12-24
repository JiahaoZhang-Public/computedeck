"""Loopback HTTP API: local-only writes, sources, manual instances, probes and settings."""

import asyncio
import json
import re
import sqlite3
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event
from typing import Any

import pytest
from fastapi.testclient import TestClient

from computedeck import app as api
from computedeck import collector as collector_module
from computedeck import events
from computedeck.drivers import ssh, ssh_host
from computedeck.drivers.base import Batch, SourceError
from computedeck.drivers.slurm import SlurmDriver
from computedeck.store import DatabaseVersionError, Store

HEADERS = {
    "Origin": "http://127.0.0.1:8710",
    "X-ComputeDeck": "1",
    "Content-Type": "application/json",
}
CLUSTER = {"name": "Cluster A", "driver": "slurm", "username": "alice", "ssh_alias": "cluster-a"}
INSTANCE = {
    "platform": "Lab box",
    "name": "Training box",
    "external_id": "box1",
    "host": "192.0.2.1",
    "port": 2222,
    "username": "root",
    "identity_file": "~/.ssh/id_ed25519",
    "gpu_count": 1,
}


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    return tmp_path / "data"


@pytest.fixture
def client(data_dir: Path) -> Iterator[TestClient]:
    with TestClient(api.create_app(data_dir, polling=False, plugins=[])) as value:
        yield value


def post(client: TestClient, path: str, body: Any = None) -> Any:
    return client.post(path, json={} if body is None else body, headers=HEADERS)


def wait_until_idle(client: TestClient) -> dict[str, Any]:
    for _ in range(200):
        data: dict[str, Any] = client.get("/api/dashboard").json()
        if not data["refreshing"]:
            return data
        time.sleep(0.02)
    pytest.fail("Refresh did not finish")


def test_live_starts_empty_and_demo_is_isolated(client: TestClient) -> None:
    live = client.get("/api/dashboard").json()
    assert live["mode"] == "live"
    assert live["sources"] == []
    assert live["jobs"] == []
    assert live["instances"] == []
    assert live["history"] == []
    assert live["refreshing"] is False
    demo = client.get("/api/dashboard?demo=true").json()
    assert demo["mode"] == "demo"
    assert demo["jobs"] and demo["sources"] and demo["recent_failures"]
    assert all("known_allocated_gpus" in point for point in demo["history"])
    after = client.get("/api/dashboard").json()
    assert after["sources"] == [] and after["jobs"] == []


def test_cross_origin_writes_and_dns_rebinding_are_rejected(client: TestClient) -> None:
    denied = {"detail": {"code": "local_app_required"}}
    response = client.post("/api/backup", json={})
    assert response.status_code == 403
    assert response.json() == denied
    for headers in (
        {**HEADERS, "Origin": "https://evil.example"},
        {**HEADERS, "Origin": "http://127.0.0.1:9999"},
        {key: value for key, value in HEADERS.items() if key != "X-ComputeDeck"},
        {key: value for key, value in HEADERS.items() if key != "Origin"},
        {**HEADERS, "Content-Type": "text/plain"},
        {**HEADERS, "Content-Type": "application/x-www-form-urlencoded"},
    ):
        assert client.post("/api/backup", content="{}", headers=headers).status_code == 403
    assert client.delete("/api/sources/cluster-a-alice").status_code == 403
    assert client.put("/api/settings", json={"language": "en"}).status_code == 403
    assert client.get("/api/dashboard", headers={"Host": "evil.example"}).status_code == 400
    assert (
        client.post(
            "/api/backup", json={}, headers={**HEADERS, "Origin": "http://localhost:5173"}
        ).status_code
        == 200
    )


def test_loopback_tunnel_origin_matches_forwarded_host(client: TestClient) -> None:
    headers = {**HEADERS, "Host": "127.0.0.1:8711", "Origin": "http://127.0.0.1:8711"}
    assert client.post("/api/backup", json={}, headers=headers).status_code == 200
    mismatched = {**headers, "Origin": "http://localhost:9999"}
    assert client.post("/api/backup", json={}, headers=mismatched).status_code == 403


def test_security_headers(client: TestClient) -> None:
    response = client.get("/api/dashboard")
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert response.headers["Cache-Control"] == "no-store"


def test_web_app_shell_is_revalidated_and_hashed_assets_are_cached(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>t</title>")
    (web / "assets" / "index-abc123.js").write_text("console.log(1)")
    monkeypatch.setenv("COMPUTEDECK_WEB_DIR", str(web))
    with TestClient(api.create_app(tmp_path / "data", polling=False, plugins=[])) as client:
        assert client.get("/").headers["Cache-Control"] == "no-cache"
        asset = client.get("/assets/index-abc123.js")
        assert asset.status_code == 200
        assert "immutable" in asset.headers["Cache-Control"]


def test_drivers_are_listed_with_their_kind(client: TestClient) -> None:
    listed = {row["name"]: row for row in client.get("/api/drivers").json()}
    assert {name: row["kind"] for name, row in listed.items()} == {
        "aws-ec2": "cloud",
        "gpuhub": "cloud",
        "kubernetes": "cluster",
        "lambda": "cloud",
        "lsf": "cluster",
        "pbs": "cluster",
        "runpod": "cloud",
        "slurm": "cluster",
        "ssh": "cloud",
        "vastai": "cloud",
    }
    slurm = listed["slurm"]
    assert slurm["label"] == {"en": "Slurm cluster", "zh-CN": "Slurm 集群"}
    assert [field["key"] for field in slurm["fields"]] == ["username", "ssh_alias"]
    assert slurm["fields"][0]["identity"] is True
    assert [check["command"] for check in slurm["checks"]] == [
        "squeue",
        "scontrol",
        "assoc_mgr",
        "sacctmgr",
        "sacct",
    ]
    assert listed["runpod"]["fields"][0]["default"] == "env:RUNPOD_API_KEY"


def test_source_options_are_validated_and_reset_collection(
    client: TestClient, data_dir: Path
) -> None:
    bad = {**CLUSTER, "options": {"Bad-Key": "x"}}
    assert post(client, "/api/sources", bad).status_code == 422
    control = {**CLUSTER, "options": {"partition": "gpu\n"}}
    assert post(client, "/api/sources", control).status_code == 422
    body = {**CLUSTER, "options": {"partition": " gpu ", "empty": " "}}
    source = post(client, "/api/sources", body).json()
    # Values are trimmed and empty values are dropped.
    assert source["options"] == {"partition": "gpu"}
    store = Store(data_dir / "computedeck.sqlite")
    stored = store.source(source["id"])
    assert stored
    store.save_source({**stored, "last_success": "2026-01-01T00:00:00+00:00"})
    changed = client.put(
        f"/api/sources/{source['id']}", json={"options": {"partition": "a100"}}, headers=HEADERS
    ).json()
    assert changed["options"] == {"partition": "a100"}
    # Different options are a different connection; old results no longer apply.
    assert changed["last_success"] is None
    # A source saved before options existed keeps its results when saved with none.
    legacy = {key: value for key, value in store.source(source["id"]).items() if key != "options"}  # type: ignore[union-attr]
    store.save_source({**legacy, "last_success": "2026-01-01T00:00:00+00:00"})
    kept = client.put(f"/api/sources/{source['id']}", json={"options": {}}, headers=HEADERS)
    assert kept.json()["last_success"] == "2026-01-01T00:00:00+00:00"


def test_source_lifecycle(client: TestClient) -> None:
    response = post(client, "/api/sources", CLUSTER)
    assert response.status_code == 201, response.text
    source = response.json()
    assert source["id"] == "cluster-a-alice"
    assert source["cluster_id"] == "cluster-a"
    assert source["name"] == "Cluster A"
    assert source["kind"] == "cluster"
    assert source["status"] == "ready"
    assert source["enabled"] is True
    assert source["next_due_at"]
    assert post(client, "/api/sources", CLUSTER).status_code == 409
    bob = post(client, "/api/sources", {**CLUSTER, "username": "bob"}).json()
    assert bob["id"] == "cluster-a-bob" and bob["cluster_id"] == "cluster-a"
    sources = client.get("/api/dashboard").json()["sources"]
    assert [row["id"] for row in sources] == ["cluster-a-alice", "cluster-a-bob"]

    updated = client.put(
        "/api/sources/cluster-a-alice", json={"interval_minutes": 30}, headers=HEADERS
    )
    assert updated.status_code == 200
    assert updated.json()["interval_minutes"] == 30
    assert (
        client.put(
            "/api/sources/cluster-a-nobody", json={"enabled": False}, headers=HEADERS
        ).status_code
        == 404
    )
    assert (
        client.put(
            "/api/sources/cluster-a-alice", json={"driver": "runpod"}, headers=HEADERS
        ).status_code
        == 422
    )

    deleted = client.delete("/api/sources/cluster-a-alice", headers=HEADERS)
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted": True}
    missing = client.delete("/api/sources/cluster-a-alice", headers=HEADERS)
    assert missing.status_code == 404
    assert missing.json() == {"detail": {"code": "source_not_found"}}
    assert [row["id"] for row in client.get("/api/dashboard").json()["sources"]] == [
        "cluster-a-bob"
    ]


def test_a_name_and_a_login_can_be_corrected(client: TestClient, data_dir: Path) -> None:
    post(client, "/api/sources", CLUSTER)
    post(client, "/api/sources", {**CLUSTER, "username": "bob"})
    store = Store(data_dir / "computedeck.sqlite")
    stored = store.source("cluster-a-alice")
    assert stored
    store.save_source({**stored, "last_success": "2026-01-01T00:00:00+00:00"})

    renamed = client.put(
        "/api/sources/cluster-a-alice", json={"name": "Cluster One"}, headers=HEADERS
    ).json()
    # The id and what was read stay; the cluster's other login is renamed with it.
    assert (renamed["id"], renamed["last_success"]) == (
        "cluster-a-alice",
        "2026-01-01T00:00:00+00:00",
    )
    assert [row["name"] for row in store.sources()] == ["Cluster One", "Cluster One"]

    taken = client.put("/api/sources/cluster-a-alice", json={"username": "bob"}, headers=HEADERS)
    assert taken.status_code == 409
    assert taken.json() == {"detail": {"code": "source_exists"}}
    corrected = client.put(
        "/api/sources/cluster-a-alice", json={"username": "alicia"}, headers=HEADERS
    ).json()
    assert (corrected["id"], corrected["username"]) == ("cluster-a-alice", "alicia")
    # A different login is a different connection: it is read again.
    assert corrected["last_success"] is None

    # The login that was typed by mistake can still be added, under an id of its own.
    again = post(client, "/api/sources", {**CLUSTER, "name": "Cluster A"})
    assert again.status_code == 201, again.text
    assert again.json()["id"] == "cluster-a-alice-2"


def test_a_corrected_login_keeps_nothing_read_as_the_old_one(
    client: TestClient, data_dir: Path
) -> None:
    post(client, "/api/sources", CLUSTER)
    store = Store(data_dir / "computedeck.sqlite")
    key = "cluster-a-alice"
    stored = store.source(key)
    assert stored
    read_at = datetime.now(UTC).isoformat()
    store.save_source(
        {
            **stored,
            "status": "ready",
            "last_success": read_at,
            "capabilities": ["jobs", "history"],
            "account": {"name": "lab-a"},
            "qos": [{"name": "normal", "access": "yes"}],
        }
    )

    def job(number: str, state: str) -> dict[str, Any]:
        return {
            "id": f"cluster-a:{number}",
            "name": "train",
            "user": "alice",
            "cluster_id": "cluster-a",
            "state": state,
            "submit": read_at,
            "start": read_at,
            "end": read_at if state == "FAILED" else None,
            "observed_at": read_at,
        }

    store.save_snapshot(
        key,
        {
            "jobs": [job("1", "RUNNING")],
            "failures": [job("2", "FAILED")],
            "nodes": [{"id": "cluster-a:node1", "name": "node1", "cluster_id": "cluster-a"}],
            "lifecycle_pending": [job("3", "COMPLETING")],
            "lifecycle_ended": [],
        },
    )
    store.record_job_waits({**stored, "username": "alice"}, [job("2", "FAILED")])
    store.db.execute(
        "INSERT OR REPLACE INTO job_wait_samples VALUES (?, ?, ?, ?, ?)",
        (key, "cluster-a:2", read_at, read_at, json.dumps({"user": "alice"})),
    )
    point = {"at": read_at, "by_login": {key: {"allocated": 4}, "other": {"allocated": 1}}}
    store.db.execute("INSERT INTO history VALUES (?, ?)", (read_at, json.dumps(point)))
    store.db.commit()
    store.add_events(
        [
            {
                "key": "job.finished:cluster-a:2",
                "type": "job.finished",
                "at": read_at,
                "source_id": key,
                "data": {"username": "alice", "outcome": "failed", "job": job("2", "FAILED")},
            }
        ]
    )

    assert client.put(f"/api/sources/{key}", json={"username": "bob"}, headers=HEADERS).is_success

    board = client.get("/api/dashboard").json()
    assert (board["jobs"], board["recent_failures"]) == ([], [])
    # The cluster's nodes are the same for every login.
    assert [row["name"] for row in board["nodes"]] == ["node1"]
    saved = store.source(key)
    assert saved
    assert (saved["account"], saved["qos"]) == (None, [])
    assert not list(store.db.execute("SELECT 1 FROM job_wait_samples"))
    kept = [json.loads(row[0]) for row in store.db.execute("SELECT data FROM history")]
    assert [row["by_login"] for row in kept] == [{"other": {"allocated": 1}}]
    # The next reading is bob's first: none of alice's jobs is seen to end in it.
    reading = Batch(jobs=[], capabilities=["jobs"])
    assert events.collected(saved, store.snapshot(key), reading, first=True) == []
    assert not events.collected(saved, store.snapshot(key), reading, first=False)
    # What happened stays in History under the login it happened to.
    finished = store.query_events(10, types=["job.finished"])
    assert [row["data"]["username"] for row in finished] == ["alice"]


def test_renaming_a_cluster_leaves_a_login_named_otherwise(
    client: TestClient, data_dir: Path
) -> None:
    post(client, "/api/sources", CLUSTER)
    post(client, "/api/sources", {**CLUSTER, "username": "bob"})
    post(client, "/api/sources", {**CLUSTER, "username": "carol"})
    store = Store(data_dir / "computedeck.sqlite")
    carol = store.source("cluster-a-carol")
    assert carol
    store.save_source({**carol, "name": "Carol's share"})
    before = store.last_event_id()

    client.put("/api/sources/cluster-a-alice", json={"name": "Cluster One"}, headers=HEADERS)

    assert [row["name"] for row in store.sources()] == [
        "Cluster One",
        "Cluster One",
        "Carol's share",
    ]
    changes = [row for row in store.events(before) if row["type"] == "change.source"]
    assert [(row["data"]["subject_id"], row["data"]["fields"]) for row in changes] == [
        ("cluster-a-alice", ["name"])
    ]


def test_a_machine_without_an_id_of_its_own_is_named(client: TestClient) -> None:
    body = {key: value for key, value in INSTANCE.items() if key != "external_id"}
    first = post(client, "/api/instances", {**body, "name": "GPU box"}).json()
    assert first["external_id"] == "gpu-box"
    second = post(client, "/api/instances", {**body, "name": "GPU box"}).json()
    assert second["external_id"] == "gpu-box-2"
    # A name with nothing an id can be made of still gets one.
    assert post(client, "/api/instances", {**body, "name": "实验室"}).json()["external_id"] == (
        "machine"
    )
    # Editing without saying the id keeps it.
    edited = client.put(
        f"/api/instances/{first['id']}", json={**body, "name": "GPU box"}, headers=HEADERS
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["id"] == first["id"]


@pytest.mark.parametrize(
    ("username", "alias", "source_id"),
    [
        ("alice", "cluster-a", "cluster-a-alice"),
        ("alice@example.org", "login.cluster-a", "cluster-a-alice-example-org"),
        ("alice.smith", "cluster_a", "cluster-a-alice-smith"),
    ],
)
def test_cluster_source_uses_ssh_configuration(
    client: TestClient, username: str, alias: str, source_id: str
) -> None:
    body = {**CLUSTER, "username": username, "ssh_alias": alias}
    response = post(client, "/api/sources", body)
    assert response.status_code == 201, response.text
    source = response.json()
    assert source["id"] == source_id
    assert source["ssh_alias"] == alias
    assert source["username"] == username
    assert source["driver"] == "slurm"


@pytest.mark.parametrize(
    "changes",
    [
        {"username": "alice\nProxyCommand true"},
        {"username": "-oProxyCommand=true"},
        {"username": "alice;id"},
        {"ssh_alias": "cluster-a;id"},
        {"ssh_alias": "cluster-a\nHost *"},
        {"ssh_alias": "-oProxyCommand"},
        {"ssh_alias": ""},
        {"username": ""},
        {"interval_minutes": 1},
        {"provider": "slurm"},
        {"name": "!!!"},
        {"cluster_id": "Cluster A"},
        {"driver": "no-such-scheduler"},
    ],
)
def test_invalid_sources_are_rejected(client: TestClient, changes: dict[str, Any]) -> None:
    response = post(client, "/api/sources", {**CLUSTER, **changes})
    assert response.status_code == 422, response.text
    assert client.get("/api/dashboard").json()["sources"] == []


def test_rejections_use_message_codes(client: TestClient) -> None:
    missing = post(client, "/api/sources", {**CLUSTER, "ssh_alias": ""})
    assert missing.json() == {"detail": {"code": "cluster_connection_required"}}
    driver = post(client, "/api/sources", {**CLUSTER, "driver": "no-such-scheduler"})
    assert driver.json() == {"detail": {"code": "unknown_driver", "driver": "no-such-scheduler"}}
    name = post(client, "/api/sources", {**CLUSTER, "name": "!!!"})
    assert name.json() == {"detail": {"code": "name_required"}}


def test_connection_is_required_only_when_enabled(client: TestClient) -> None:
    body = {"name": "Cluster A", "driver": "slurm", "enabled": False}
    response = post(client, "/api/sources", body)
    assert response.status_code == 201, response.text
    source = response.json()
    assert source["status"] == "unconfigured"
    assert source["id"] == "cluster-a-slurm"
    assert "next_due_at" not in source
    enable = client.put(f"/api/sources/{source['id']}", json={"enabled": True}, headers=HEADERS)
    assert enable.status_code == 422
    assert enable.json() == {"detail": {"code": "cluster_connection_required"}}
    enable = client.put(
        f"/api/sources/{source['id']}",
        json={"enabled": True, "username": "alice", "ssh_alias": "cluster-a"},
        headers=HEADERS,
    )
    assert enable.status_code == 200
    assert enable.json()["status"] == "ready"


def test_cloud_source_takes_only_a_credential_reference(client: TestClient, data_dir: Path) -> None:
    body = {"name": "RunPod", "driver": "runpod", "credential": "env:RUNPOD_API_KEY"}
    response = post(client, "/api/sources", body)
    assert response.status_code == 201, response.text
    source = response.json()
    assert source["id"] == "runpod-runpod"
    assert source["kind"] == "cloud"
    assert source["credential"] == "env:RUNPOD_API_KEY"
    no_credential = post(client, "/api/sources", {"name": "RunPod B", "driver": "runpod"})
    assert no_credential.status_code == 422
    assert no_credential.json() == {"detail": {"code": "credential_required"}}
    # A pasted API key is not a reference and is never stored.
    pasted = "rp_PASTEDSECRET0123456789"
    response = post(
        client, "/api/sources", {"name": "RunPod B", "driver": "runpod", "credential": pasted}
    )
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_credential_reference"
    disabled = {"name": "RunPod C", "driver": "runpod", "credential": pasted, "enabled": False}
    assert post(client, "/api/sources", disabled).status_code == 422
    update = client.put("/api/sources/runpod-runpod", json={"credential": pasted}, headers=HEADERS)
    assert update.status_code == 422
    assert client.get("/api/dashboard").json()["sources"][0]["credential"] == ("env:RUNPOD_API_KEY")
    with sqlite3.connect(data_dir / "computedeck.sqlite") as db:
        rows = [row[0] for row in db.execute("SELECT data FROM sources")]
    db.close()
    assert len(rows) == 1 and pasted not in rows[0]


def test_cluster_cannot_mix_drivers(client: TestClient) -> None:
    assert post(client, "/api/sources", CLUSTER).status_code == 201
    response = post(
        client,
        "/api/sources",
        {
            "name": "Cluster A cloud",
            "driver": "runpod",
            "cluster_id": "cluster-a",
            "credential": "env:RUNPOD_API_KEY",
        },
    )
    assert response.status_code == 409
    assert response.json() == {"detail": {"code": "cluster_driver_mismatch"}}
    shared = post(
        client, "/api/sources", {**CLUSTER, "name": "Shared login", "cluster_id": "cluster-a"}
    )
    assert shared.status_code == 409  # Same identity on the same cluster already exists.
    other = post(client, "/api/sources", {**CLUSTER, "username": "bob", "cluster_id": "cluster-a"})
    assert other.status_code == 201


def test_refresh_coalesces_and_failure_preserves_previous_snapshot(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    fail = False

    async def collect(self: SlurmDriver, source: dict[str, Any]) -> Batch:
        calls.append(source["id"])
        await asyncio.sleep(0.2)
        if fail:
            raise RuntimeError("network unavailable")
        job = {
            "id": "cluster-a:1",
            "source_id": source["id"],
            "cluster_id": source["cluster_id"],
            "state": "RUNNING",
            "gpu_count": 4,
        }
        return Batch(jobs=[job], capabilities=["jobs"])

    monkeypatch.setattr(SlurmDriver, "collect", collect)
    assert post(client, "/api/refresh").json() == {"status": "idle"}
    assert post(client, "/api/sources", CLUSTER).status_code == 201

    def refresh_and_wait() -> dict[str, Any]:
        statuses = [post(client, "/api/refresh").json()["status"] for _ in range(2)]
        assert statuses == ["queued", "running"]
        return wait_until_idle(client)

    data = refresh_and_wait()
    assert calls == ["cluster-a-alice"]
    assert len(data["jobs"]) == 1
    success = data["sources"][0]["last_success"]
    assert success
    assert data["history"][-1]["allocated_gpus"] == 4
    fail = True
    data = refresh_and_wait()
    assert len(calls) == 2
    assert len(data["jobs"]) == 1
    source = data["sources"][0]
    assert source["last_success"] == success
    assert source["status"] == "error"
    assert source["error"] == {
        "code": "collection_failed",
        "detail": "RuntimeError: network unavailable",
    }
    one = post(client, "/api/refresh", {"source_id": "cluster-a-alice"})
    assert one.json() == {"status": "queued"}
    wait_until_idle(client)
    unknown = post(client, "/api/refresh", {"source_id": "cluster-z-nobody"})
    assert unknown.status_code == 404


def test_deleting_a_source_removes_its_data(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def collect(self: SlurmDriver, source: dict[str, Any]) -> Batch:
        job = {"id": "cluster-a:1", "source_id": source["id"], "state": "RUNNING"}
        return Batch(jobs=[job], capabilities=["jobs"])

    monkeypatch.setattr(SlurmDriver, "collect", collect)
    post(client, "/api/sources", CLUSTER)
    post(client, "/api/refresh")
    assert len(wait_until_idle(client)["jobs"]) == 1
    assert client.delete("/api/sources/cluster-a-alice", headers=HEADERS).status_code == 200
    data = client.get("/api/dashboard").json()
    assert data["sources"] == [] and data["jobs"] == []


def test_manual_endpoint_persists_and_updates_stable_alias(
    client: TestClient, data_dir: Path
) -> None:
    response = post(client, "/api/instances", INSTANCE)
    assert response.status_code == 201, response.text
    instance = response.json()
    assert instance["id"] == "manual:lab-box-box1"
    assert instance["ssh_alias"] == "cd-lab-box-box1"
    assert instance["source_id"] == "manual"
    assert instance["state"] == "unknown"
    assert instance["ssh_status"] == "unverified"
    assert instance["gpu_utilization"] is None
    assert instance["existing_alias"] is False
    duplicate = post(client, "/api/instances", INSTANCE)
    assert duplicate.status_code == 409
    assert duplicate.json() == {"detail": {"code": "instance_exists"}}
    config = client.get("/api/ssh/config").json()
    assert config["installed"] is False
    assert "Host cd-lab-box-box1" in config["config"]
    assert "HostName 192.0.2.1" in config["config"]
    response = client.put(
        f"/api/instances/{instance['id']}", json={**INSTANCE, "port": 3333}, headers=HEADERS
    )
    assert response.status_code == 200
    assert response.json()["ssh_alias"] == instance["ssh_alias"]
    assert "Port 3333" in client.get("/api/ssh/config").json()["config"]
    assert "Port 3333" in (data_dir / "computedeck.conf").read_text()
    moved = client.put(
        f"/api/instances/{instance['id']}",
        json={**INSTANCE, "external_id": "box2"},
        headers=HEADERS,
    )
    assert moved.status_code == 400
    assert moved.json() == {"detail": {"code": "instance_identity_fixed"}}
    absent = client.put("/api/instances/manual:lab-box-none", json=INSTANCE, headers=HEADERS)
    assert absent.status_code == 404
    assert post(client, "/api/ssh/install", {"confirm": False}).status_code == 400


def test_a_refresh_of_everything_reads_the_machines_that_are_read_automatically(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    started, release = Event(), Event()
    read: list[str] = []

    async def probe(instance: dict[str, Any]) -> dict[str, Any]:
        read.append(instance["host"])
        started.set()
        await asyncio.to_thread(release.wait, 2)
        return {"ssh_status": "reachable"}

    monkeypatch.setattr(collector_module, "probe_instance", probe)
    post(client, "/api/instances", {**INSTANCE, "monitoring": True})
    post(client, "/api/instances", {**INSTANCE, "external_id": "off", "host": "192.0.2.2"})
    assert post(client, "/api/refresh").json() == {"status": "queued"}
    assert started.wait(2)
    # Pressed again while it is being read: under way, not nothing to collect.
    assert post(client, "/api/refresh").json() == {"status": "running"}
    release.set()
    assert read == ["192.0.2.1"]


def test_delete_instance_removes_it_from_ssh_config(client: TestClient, data_dir: Path) -> None:
    instance = post(client, "/api/instances", INSTANCE).json()
    assert client.delete(f"/api/instances/{instance['id']}", headers=HEADERS).json() == {
        "deleted": True
    }
    assert client.get("/api/dashboard").json()["instances"] == []
    assert "192.0.2.1" not in (data_dir / "computedeck.conf").read_text()
    assert client.delete(f"/api/instances/{instance['id']}", headers=HEADERS).status_code == 404


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("host", "example.com\nProxyCommand touch /tmp/oops"),
        ("host", "-oProxyCommand=evil"),
        ("host", "example.com extra"),
        ("username", "root\nHost *"),
        ("username", "-oProxyCommand=x"),
        ("external_id", "a\nHost *"),
        ("external_id", "-a"),
        ("port", 0),
        ("port", 70000),
        ("identity_file", "/keys/id\nProxyCommand x"),
        ("identity_file", "relative/key"),
        ("identity_file", "/keys/${HOME}"),
        ("platform", "!!!"),
        ("currency", "usd"),
        ("hourly_cost", -1),
    ],
)
def test_bad_ssh_fields_are_rejected(client: TestClient, field: str, value: Any) -> None:
    response = post(client, "/api/instances", {**INSTANCE, field: value})
    assert response.status_code == 422, response.text
    assert client.get("/api/dashboard").json()["instances"] == []


@pytest.mark.parametrize("path", ["relative/key", "~/.ssh/*", "/keys/${HOME}"])
def test_an_unusable_key_path_names_the_key_field(client: TestClient, path: str) -> None:
    response = post(client, "/api/instances", {**INSTANCE, "identity_file": path})
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert (detail["code"], detail["field"]) == ("invalid_field", "identity_file")


def test_existing_alias_instance_probes_alias_without_cluster_source(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, list[str] | None]] = []

    async def run(destination: str, command: str, options: list[str] | None = None) -> str:
        calls.append((destination, options))
        gpus = "".join(f"{index}, GPU-{index}, NVIDIA L4, 24, 0, 1\n" for index in range(8))
        output = {
            "cpu_utilization": 10,
            "gpu_tool": "nvidia-smi",
            "gpu": gpus,
            "apps": "GPU-3, 4242, 90\n",
        }
        return ssh_host.MARKER + json.dumps(output)

    monkeypatch.setattr(ssh, "run", run)
    body = {
        "platform": "Lab box",
        "name": "gpu-box",
        "external_id": "node1",
        "host": "gpu-box",
        "existing_alias": True,
        "monitoring": True,
    }
    response = post(client, "/api/instances", body)
    assert response.status_code == 201, response.text
    instance = response.json()
    assert instance["ssh_alias"] == "gpu-box"
    result = post(client, f"/api/instances/{instance['id']}/probe")
    assert result.status_code == 200, result.text
    assert calls == [("gpu-box", [])]
    assert result.json()["gpu_count"] == 8
    # All eight readings are busy, including GPUs whose processes are invisible.
    assert result.json()["gpu_allocated"] == 8
    assert result.json()["gpu_utilization"] == 24
    # It answered just now; there is no provider lifecycle behind a machine added by hand.
    assert result.json()["state"] == "running"
    dashboard = client.get("/api/dashboard").json()
    assert dashboard["sources"] == []
    assert dashboard["instances"][0]["state"] == "running"
    config = client.get("/api/ssh/config").json()["config"]
    assert "Host gpu-box" not in config
    assert "HostName gpu-box" not in config


def test_editing_endpoint_during_probe_does_not_restore_old_connection(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    started = Event()
    release = Event()

    async def slow_probe(instance: dict[str, Any]) -> dict[str, Any]:
        started.set()
        await asyncio.to_thread(release.wait, 2)
        return {"ssh_status": "reachable", "gpu_utilization": 80}

    monkeypatch.setattr(collector_module, "probe_instance", slow_probe)
    body = {"platform": "Lab box", "name": "box", "external_id": "box1", "host": "192.0.2.1"}
    instance = post(client, "/api/instances", body).json()
    with ThreadPoolExecutor() as executor:
        future = executor.submit(post, client, f"/api/instances/{instance['id']}/probe")
        assert started.wait(2)
        busy = post(client, f"/api/instances/{instance['id']}/probe")
        assert busy.status_code == 409
        assert busy.json() == {"detail": {"code": "probe_in_progress"}}
        update = client.put(
            f"/api/instances/{instance['id']}", json={**body, "host": "192.0.2.2"}, headers=HEADERS
        )
        assert update.status_code == 200
        release.set()
        result = future.result(timeout=3)
        assert result.status_code == 409
        assert result.json() == {"detail": {"code": "endpoint_changed"}}
    [saved] = client.get("/api/dashboard").json()["instances"]
    assert saved["host"] == "192.0.2.2"
    assert saved["ssh_status"] == "unverified"
    assert saved["gpu_utilization"] is None


@pytest.mark.parametrize(
    ("failure", "response", "recorded"),
    [
        (
            SourceError("ssh_failed", "Connection refused"),
            {"code": "ssh_failed", "detail": "Connection refused"},
            {"code": "ssh_failed", "detail": "Connection refused"},
        ),
        (
            ssh.SSHError("Host key verification failed."),
            {"code": "probe_failed", "detail": "Host key verification failed."},
            {"code": "collection_failed", "detail": "SSHError: Host key verification failed."},
        ),
    ],
)
def test_probe_failure_is_reported_and_recorded(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    failure: Exception,
    response: dict[str, str],
    recorded: dict[str, str],
) -> None:
    async def probe(instance: dict[str, Any]) -> dict[str, Any]:
        raise failure

    monkeypatch.setattr(collector_module, "probe_instance", probe)
    instance = post(client, "/api/instances", INSTANCE).json()
    result = post(client, f"/api/instances/{instance['id']}/probe")
    assert result.status_code == 502
    assert result.json() == {"detail": response}
    [saved] = client.get("/api/dashboard").json()["instances"]
    assert saved["ssh_status"] == "error"
    assert saved["ssh_error"] == recorded
    assert saved["last_probe_attempt"]
    absent = post(client, "/api/instances/manual:lab-box-none/probe")
    assert absent.status_code == 404
    assert absent.json() == {"detail": {"code": "instance_not_found"}}


def test_settings_api(client: TestClient) -> None:
    # Until somebody chooses a language, each browser uses its own.
    assert client.get("/api/settings").json() == {
        "language": "en",
        "language_set": False,
        "server_name": None,
        "low_use_threshold": 10,
        "low_use_window_minutes": 60,
        "cost_limits": {},
    }
    response = client.put(
        "/api/settings",
        json={
            "language": "zh-CN",
            "server_name": "Lab server",
            "low_use_threshold": 10,
            "low_use_window_minutes": 60,
        },
        headers=HEADERS,
    )
    assert response.status_code == 200
    assert response.json() == {
        "language": "zh-CN",
        "server_name": "Lab server",
        "low_use_threshold": 10,
        "low_use_window_minutes": 60,
        "cost_limits": {},
    }
    partial = client.put("/api/settings", json={"server_name": "GPU box"}, headers=HEADERS)
    assert partial.json() == {
        "language": "zh-CN",
        "server_name": "GPU box",
        "low_use_threshold": 10,
        "low_use_window_minutes": 60,
        "cost_limits": {},
    }
    for invalid in ({"language": "xx"}, {"theme": "dark"}, {"server_name": "x" * 81}):
        assert client.put("/api/settings", json=invalid, headers=HEADERS).status_code == 422
    assert client.get("/api/settings").json() == {
        "language": "zh-CN",
        "language_set": True,
        "server_name": "GPU box",
        "low_use_threshold": 10,
        "low_use_window_minutes": 60,
        "cost_limits": {},
    }
    assert client.get("/api/health").json()["server_name"] == "GPU box"


def test_health(client: TestClient, data_dir: Path) -> None:
    health = client.get("/api/health").json()
    assert health["status"] == "ok"
    assert health["application"] == "ComputeDeck"
    assert health["polling"] is False
    assert health["plugins"] == {}
    assert health["source_count"] == 0
    assert health["ssh_installed"] is False
    assert health["database_path"] == str(data_dir / "computedeck.sqlite")
    post(client, "/api/sources", CLUSTER)
    assert client.get("/api/health").json()["source_count"] == 1


def test_ssh_install_requires_confirmation_and_prepends_include(
    client: TestClient, isolated: Path, data_dir: Path
) -> None:
    post(client, "/api/instances", INSTANCE)
    user_config = isolated / ".ssh" / "config"
    user_config.parent.mkdir()
    user_config.write_text("Host example\n  HostName example.org\n")
    assert post(client, "/api/ssh/install", {"confirm": False}).status_code == 400
    assert user_config.read_text() == "Host example\n  HostName example.org\n"
    response = post(client, "/api/ssh/install", {"confirm": True})
    assert response.status_code == 200, response.text
    assert response.json()["installed"] is True
    content = user_config.read_text()
    assert content.startswith("# ComputeDeck managed endpoints\nInclude ")
    assert str((data_dir / "computedeck.conf").resolve()) in content
    assert content.endswith("Host example\n  HostName example.org\n")
    assert client.get("/api/health").json()["ssh_installed"] is True


def test_backup_endpoint(client: TestClient, data_dir: Path) -> None:
    response = post(client, "/api/backup")
    assert response.status_code == 200
    path = Path(response.json()["path"])
    assert path.parent == data_dir / "backups"
    assert path.suffix == ".sqlite"
    assert path.is_file()


def test_backups_beyond_the_configured_number_are_removed(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("COMPUTEDECK_BACKUPS", "2")
    paths = [post(client, "/api/backup").json()["path"] for _ in range(4)]
    assert sorted((data_dir / "backups").iterdir()) == [Path(path) for path in paths[-2:]]
    monkeypatch.setenv("COMPUTEDECK_BACKUPS", "many")
    for _ in range(11):
        post(client, "/api/backup")
    assert len(list((data_dir / "backups").iterdir())) == 10


def test_one_service_per_data_directory(client: TestClient, data_dir: Path) -> None:
    with (
        pytest.raises(RuntimeError, match="Another ComputeDeck service"),
        TestClient(api.create_app(data_dir, polling=False, plugins=[])),
    ):
        pass


def test_legacy_database_is_refused_at_startup(data_dir: Path) -> None:
    data_dir.mkdir()
    with sqlite3.connect(data_dir / "computedeck.sqlite") as db:
        db.execute("CREATE TABLE sources (id TEXT PRIMARY KEY, data TEXT NOT NULL)")
        db.execute(
            "INSERT INTO sources VALUES (?, ?)",
            ("cluster-a-alice", json.dumps({"id": "cluster-a-alice", "provider": "cluster-a"})),
        )
    db.close()
    with (
        pytest.raises(DatabaseVersionError),
        TestClient(api.create_app(data_dir, polling=False, plugins=[])),
    ):
        pass


def test_a_bad_stored_endpoint_does_not_stop_the_service(tmp_path: Path) -> None:
    store = Store(tmp_path / "computedeck.sqlite")
    store.save_instance(
        {
            "id": "manual:lab-box",
            "source_id": "manual",
            "platform": "Lab",
            "name": "box",
            "state": "unknown",
            "host": "192.0.2.9",
            "port": 22,
            "username": "alice",
            "identity_file": "keys/relative",
            "ssh_alias": "cd-lab-box",
            "ssh_status": "unverified",
            "manual": True,
        }
    )
    store.db.close()
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        assert client.get("/api/health").status_code == 200
        assert "cd-lab-box" not in client.get("/api/ssh/config").json()["config"]


def test_unreadable_rows_do_not_stop_the_service_or_any_page(data_dir: Path) -> None:
    store = Store(data_dir / "computedeck.sqlite")
    with store.db:
        for statement in (
            "INSERT INTO sources VALUES ('a', 'not json')",
            """INSERT INTO sources VALUES ('b', '{"id": "b"}')""",
            "INSERT INTO snapshots VALUES ('a', 'garbage')",
            "INSERT INTO history VALUES ('2099-01-01T00:00:00+00:00', 'zz')",
            "INSERT INTO meta VALUES ('setting:language', '{bad')",
            """INSERT INTO nodes VALUES ('n', '{"id": "n"}')""",
            "INSERT INTO events (key, type, at, source_id, silent, data) "
            "VALUES ('k', 'job.failed', '2099-01-01T00:00:00+00:00', NULL, 0, 'nope')",
        ):
            store.db.execute(statement)
    store.db.close()
    with TestClient(api.create_app(data_dir, polling=False, plugins=[])) as client:
        for path in (
            "/api/dashboard",
            "/api/history",
            "/api/events",
            "/api/nodes",
            "/api/settings",
            "/api/toolbox",
            "/api/ssh/config",
        ):
            assert client.get(path).status_code == 200, path
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["unreadable_rows"] == {
            "events": 1,
            "history": 1,
            "meta": 1,
            "nodes": 1,
            "snapshots": 1,
            "sources": 2,
        }
        assert post(client, "/api/sources", CLUSTER).status_code == 201


def test_history_endpoint_bounds_and_demo(client: TestClient) -> None:
    assert client.get("/api/history?hours=0").status_code == 422
    assert client.get("/api/history?hours=1513").status_code == 422
    assert client.get("/api/history").json() == {"hours": 24, "points": []}
    week = client.get("/api/history?hours=168&demo=true").json()
    assert week["hours"] == 168
    assert len(week["points"]) == 331  # Two example gaps of two hours.
    data = client.get("/api/dashboard?demo=true").json()
    summary = data["summary"]
    early = week["points"][0]
    assert early["unknown_allocation_sources"] == 0
    assert early["allocated_gpus"] == early["known_allocated_gpus"]
    for source in data["sources"]:
        if source["stale"] or source["error"]:
            assert all(
                point["unknown_allocation_sources"] > 0 and point["allocated_gpus"] is None
                for point in week["points"]
                if point["at"] >= source["last_success"]
            )
    latest = week["points"][-1]
    assert latest["allocated_gpus"] == summary["allocated"]
    assert latest["known_allocated_gpus"] == summary["known_allocated"]
    assert latest["unknown_allocation_sources"] == len(summary["unmeasured"])
    assert all(
        point["allocated_gpus"] is None
        for point in week["points"]
        if point["unknown_allocation_sources"]
    )


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", "/api/sources", '{"name": "Lab", "driver": "slurm", "options": {"k": "\\ud800"}}'),
        ("POST", "/api/sources", '{"name": "x\\udfff", "driver": "slurm"}'),
        ("PUT", "/api/sources/cluster-a-alice", '{"options": {"partition": "\\ud83d"}}'),
        ("POST", "/api/nodes", '{"name": "n\\ud800", "ssh_alias": "gateway"}'),
        ("PUT", "/api/settings", '{"server_name": "box\\ud800"}'),
        ("POST", "/api/instances", '{"platform": "Lab", "name": "\\ud800", "external_id": "b"}'),
        ("POST", "/api/refresh", '{"source_id": "\\ud800"}'),
        ("POST", "/api/sources", b'{"name": "raw \xed\xa0\x80", "driver": "slurm"}'),
    ],
)
def test_text_utf8_cannot_encode_is_rejected_before_anything_is_saved(
    client: TestClient, method: str, path: str, body: str | bytes
) -> None:
    post(client, "/api/sources", CLUSTER)
    before = client.get("/api/dashboard").json()["sources"]
    response = client.request(method, path, content=body, headers=HEADERS)
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": {"code": "text_invalid"}}
    assert client.get("/api/dashboard").json()["sources"] == before
    assert client.get("/api/settings").json()["server_name"] is None
    assert client.get("/api/nodes").json() == []


def test_stored_text_utf8_cannot_encode_is_escaped_not_a_failure(
    client: TestClient, data_dir: Path
) -> None:
    source = post(client, "/api/sources", CLUSTER).json()
    store = Store(data_dir / "computedeck.sqlite")
    # Written by an earlier version that did not check request text.
    store.save_source({**source, "options": {"partition": "gpu\ud800"}, "credential": "x\ud800"})
    store.db.close()
    dashboard = client.get("/api/dashboard")
    assert dashboard.status_code == 200
    assert "\\ud800" in dashboard.text
    assert dashboard.json()["sources"][0]["options"] == {"partition": "gpu\ud800"}
    # A rejection that quotes the stored value is sent as well.
    response = client.put("/api/sources/cluster-a-alice", json={"enabled": True}, headers=HEADERS)
    assert response.status_code == 422
    assert response.json()["detail"] == {
        "code": "invalid_credential_reference",
        "reference": "x\ud800",
    }


def test_unreadable_rows_of_the_tools_do_not_break_their_pages(data_dir: Path) -> None:
    from computedeck.tools import chat, notify

    tools = [chat.plugin, notify.plugin]
    with TestClient(api.create_app(data_dir, polling=False, plugins=tools)) as client:
        for name in ("chat", "notify"):
            client.put(f"/api/toolbox/{name}", json={"enabled": True}, headers=HEADERS)
    store = Store(data_dir / "computedeck.sqlite")
    with store.db:
        for statement in (
            "INSERT INTO chat_messages (channel, at, data) VALUES ('general', '2099-01-01', 'x')",
            "INSERT INTO notify_rules VALUES ('r', 'not json')",
            "INSERT INTO notify_channels VALUES ('c', '[]')",
            "INSERT INTO notify_log (at, data) VALUES ('2099-01-01', '{bad')",
            "INSERT INTO notify_queue VALUES ('r', 1, 'c', 0, 0, 0, 'zz')",
        ):
            store.db.execute(statement)
    store.db.close()
    # Startup expires queued deliveries over these rows.
    with TestClient(api.create_app(data_dir, polling=False, plugins=tools)) as client:
        for path in (
            "/api/plugins/chat",
            "/api/plugins/chat/messages?channel=general",
            "/api/plugins/notify",
            "/api/toolbox",
        ):
            assert client.get(path).status_code == 200, path
        unreadable = client.get("/api/health").json()["unreadable_rows"]
        assert {"chat_messages", "notify_rules", "notify_channels", "notify_log"} <= set(unreadable)


def test_pending_collections_are_exposed_and_refresh_can_queue_other_sources(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    started = Event()
    release = Event()

    async def collect(self: SlurmDriver, source: dict[str, Any]) -> Batch:
        started.set()
        await asyncio.to_thread(release.wait, 5)
        return Batch(jobs=[], capabilities=["jobs"])

    monkeypatch.setattr(SlurmDriver, "collect", collect)
    first = post(client, "/api/sources", CLUSTER).json()
    second = post(client, "/api/sources", {**CLUSTER, "name": "Cluster B"}).json()
    try:
        post(client, "/api/refresh", {"source_id": first["id"]})
        assert started.wait(2)
        data = client.get("/api/dashboard").json()
        assert data["collecting"] == [first["id"]]
        assert data["refreshing"] is True
        assert data["as_of"] is None
        post(client, "/api/refresh")
        assert client.get("/api/dashboard").json()["collecting"] == sorted(
            [first["id"], second["id"]]
        )
    finally:
        release.set()
    assert wait_until_idle(client)["collecting"] == []


@pytest.mark.parametrize("fails", [False, True])
def test_disabling_source_during_collection_resets_run_state(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, fails: bool
) -> None:
    started = Event()
    release = Event()

    async def collect(self: SlurmDriver, source: dict[str, Any]) -> Batch:
        started.set()
        await asyncio.to_thread(release.wait, 5)
        if fails:
            raise SourceError("ssh_timeout")
        return Batch(jobs=[], capabilities=["jobs"])

    monkeypatch.setattr(SlurmDriver, "collect", collect)
    source = post(client, "/api/sources", CLUSTER).json()
    try:
        post(client, "/api/refresh", {"source_id": source["id"]})
        assert started.wait(2)
        assert client.get("/api/dashboard").json()["sources"][0]["status"] == "syncing"
        response = client.put(
            f"/api/sources/{source['id']}", json={"enabled": False}, headers=HEADERS
        )
        assert response.status_code == 200
        assert response.json()["status"] == "unconfigured"
    finally:
        release.set()
    data = wait_until_idle(client)
    [saved] = data["sources"]
    assert saved["enabled"] is False
    assert saved["status"] == "unconfigured"
    assert saved["error"] is None
    assert saved["failures"] == 0
    assert saved["last_success"] is None
    assert data["attention"] == []
    assert data["collecting"] == []


@pytest.mark.parametrize("previous_failure", [False, True])
def test_enabling_configured_source_starts_ready_without_old_failures(
    client: TestClient, data_dir: Path, previous_failure: bool
) -> None:
    source = post(client, "/api/sources", {**CLUSTER, "enabled": False}).json()
    assert source["status"] == "unconfigured"
    if previous_failure:
        store = Store(data_dir / "computedeck.sqlite")
        try:
            store.save_source(
                {**source, "status": "error", "error": {"code": "ssh_timeout"}, "failures": 5}
            )
        finally:
            store.db.close()
    response = client.put(f"/api/sources/{source['id']}", json={"enabled": True}, headers=HEADERS)
    assert response.status_code == 200
    saved = response.json()
    assert saved["status"] == "ready"
    assert saved["error"] is None
    assert saved["failures"] == 0
    assert saved["next_due_at"] is not None
    assert client.get("/api/dashboard").json()["attention"] == []


def test_collector_commit_fault_reaches_health_and_recovers(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = post(client, "/api/sources", CLUSTER).json()

    async def fail(self: collector_module.Collector, source_id: str) -> None:
        raise OSError("database write failed")

    monkeypatch.setattr(collector_module.Collector, "_collect", fail)
    post(client, "/api/refresh")
    wait_until_idle(client)
    key = f"collector:commit:{source['id']}"
    assert client.get("/api/health").json()["background_errors"][key]["error"] == (
        "OSError: database write failed"
    )

    items = client.get("/api/dashboard").json()["attention"]
    assert any(
        item["kind"] == "service_loop_failed" and item["subject"]["id"] == key for item in items
    )
    assert not any(
        item["kind"] == "service_loop_failed"
        for item in client.get("/api/dashboard?demo=true").json()["attention"]
    )

    async def succeed(self: collector_module.Collector, source_id: str) -> None:
        pass

    monkeypatch.setattr(collector_module.Collector, "_collect", succeed)
    post(client, "/api/refresh")
    wait_until_idle(client)
    assert key not in client.get("/api/health").json()["background_errors"]
    assert client.get("/api/dashboard").json()["attention"] == []


@pytest.mark.parametrize("action", ["delete", "disable"])
def test_commit_fault_clears_when_source_is_removed_from_collection(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    source = post(client, "/api/sources", CLUSTER).json()
    other = post(client, "/api/sources", {**CLUSTER, "name": "Cluster B"}).json()

    async def fail(self: collector_module.Collector, source_id: str) -> None:
        raise OSError("database write failed")

    monkeypatch.setattr(collector_module.Collector, "_collect", fail)
    post(client, "/api/refresh")
    wait_until_idle(client)
    key = f"collector:commit:{source['id']}"
    other_key = f"collector:commit:{other['id']}"
    assert {key, other_key} <= client.get("/api/health").json()["background_errors"].keys()
    path = f"/api/sources/{source['id']}"
    response = (
        client.delete(path, headers=HEADERS)
        if action == "delete"
        else client.put(path, json={"enabled": False}, headers=HEADERS)
    )
    assert response.status_code == 200
    errors = client.get("/api/health").json()["background_errors"]
    assert key not in errors
    assert other_key in errors


def test_health_filters_inactive_commit_faults_without_mutating_runtime(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = post(client, "/api/sources", CLUSTER).json()
    other = post(client, "/api/sources", {**CLUSTER, "name": "Cluster B"}).json()
    runtimes = []

    async def fail(self: collector_module.Collector, source_id: str) -> None:
        runtimes.append(self.runtime)
        raise OSError("database write failed")

    monkeypatch.setattr(collector_module.Collector, "_collect", fail)
    post(client, "/api/refresh")
    wait_until_idle(client)
    runtime = runtimes[0]
    recorded = dict(runtime.loop_errors)
    # A CLI edit can disable a source without going through the service's write routes.
    store = Store(data_dir / "computedeck.sqlite")
    try:
        store.save_source({**source, "enabled": False})
    finally:
        store.db.close()
    errors = client.get("/api/health").json()["background_errors"]
    assert f"collector:commit:{source['id']}" not in errors
    assert f"collector:commit:{other['id']}" in errors
    assert runtime.loop_errors == recorded


def test_attention_reads_live_staleness_and_keeps_demo_isolated(
    client: TestClient, data_dir: Path
) -> None:
    from datetime import UTC, datetime, timedelta

    source = post(client, "/api/sources", CLUSTER).json()
    store = Store(data_dir / "computedeck.sqlite")
    try:
        source.update(last_success=(datetime.now(UTC) - timedelta(minutes=31)).isoformat())
        store.save_source(source)
    finally:
        store.db.close()
    data = client.get("/api/dashboard").json()
    assert [(item["kind"], item["severity"]) for item in data["attention"]] == [
        ("source_stale", "error")
    ]
    example = client.get("/api/dashboard?demo=true").json()
    assert [item["kind"] for item in example["attention"]] == [
        "source_stale",
        "source_failed",
        "source_failed",
        "cluster_unavailable",
        "instance_ssh_failed",
        "instance_low_use",
        "notification_failed",
    ]
    assert all(item["subject"]["id"].startswith("example:") for item in example["attention"])
    assert source["id"] not in {item["id"] for item in example["sources"]}
    assert client.get("/api/dashboard").json()["attention"] == data["attention"]


@pytest.mark.parametrize(
    "changes",
    [
        {"ssh_alias": "cluster-b"},
        {"interval_minutes": 20},
        {"name": "Renamed cluster"},
        {"enabled": False},
    ],
)
def test_connection_edits_reset_capability_history_but_other_edits_keep_it(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, changes: dict[str, Any]
) -> None:
    source = post(client, "/api/sources", CLUSTER).json()
    capabilities = ["jobs", "nodes", "history"]
    store = Store(data_dir / "computedeck.sqlite")
    try:
        store.save_source(
            {
                **source,
                "capabilities": capabilities,
                "capabilities_seen": capabilities,
                "history_window_seconds": 86400,
                "warnings": [{"code": "partitions_unavailable"}],
                "cluster_state": "degraded",
            }
        )
    finally:
        store.db.close()

    response = client.put(f"/api/sources/{source['id']}", json=changes, headers=HEADERS)
    assert response.status_code == 200
    changed_connection = "ssh_alias" in changes
    expected = [] if changed_connection else capabilities
    assert response.json()["capabilities"] == expected
    assert response.json()["capabilities_seen"] == expected
    expected_window = None if changed_connection else 86400
    assert response.json()["history_window_seconds"] == expected_window
    assert client.get("/api/dashboard").json()["sources"][0]["history_window_seconds"] == (
        expected_window
    )
    assert response.json()["warnings"] == (
        [] if changed_connection else [{"code": "partitions_unavailable"}]
    )
    assert response.json()["cluster_state"] == ("unknown" if changed_connection else "degraded")
    if changes.get("enabled") is False:
        assert client.get("/api/dashboard").json()["attention"] == []
        response = client.put(
            f"/api/sources/{source['id']}", json={"enabled": True}, headers=HEADERS
        )
        assert response.status_code == 200
        assert response.json()["capabilities_seen"] == capabilities

    async def collect(self: SlurmDriver, source: dict[str, Any]) -> Batch:
        return Batch(jobs=[], capabilities=["jobs"], warnings=[{"code": "history_unavailable"}])

    monkeypatch.setattr(SlurmDriver, "collect", collect)
    post(client, "/api/refresh", {"source_id": source["id"]})
    data = wait_until_idle(client)
    assert data["sources"][0]["capabilities_seen"] == (
        ["jobs"] if changed_connection else sorted(capabilities)
    )
    assert [item["kind"] for item in data["attention"]] == (
        [] if changed_connection else ["capability_regressed"]
    )


@pytest.mark.parametrize("outcome", ["jobs_ended", "ongoing_failure"])
def test_reenable_starts_a_silent_event_baseline(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, outcome: str
) -> None:
    stage = "initial"

    async def collect(self: SlurmDriver, source: dict[str, Any]) -> Batch:
        if stage == "failure":
            raise SourceError("ssh_timeout")
        job = {
            "id": "cluster-a:1",
            "source_id": source["id"],
            "cluster_id": "cluster-a",
            "state": "RUNNING",
            "gpu_count": 1,
        }
        if stage == "ended":
            return Batch(
                jobs=[],
                failures=[{**job, "state": "FAILED", "end": "2026-01-01T12:00:00"}],
                capabilities=["jobs", "history"],
            )
        return Batch(jobs=[job], capabilities=["jobs", "history"])

    monkeypatch.setattr(SlurmDriver, "collect", collect)
    source = post(client, "/api/sources", CLUSTER).json()

    def refresh() -> None:
        post(client, "/api/refresh", {"source_id": source["id"]})
        wait_until_idle(client)

    refresh()
    if outcome == "ongoing_failure":
        stage = "failure"
        refresh()
    for enabled in (False, True):
        response = client.put(
            f"/api/sources/{source['id']}", json={"enabled": enabled}, headers=HEADERS
        )
        assert response.status_code == 200
        assert response.json()["last_success"] is None
        assert response.json()["capabilities_seen"] == ["history", "jobs"]
    stage = "ended" if outcome == "jobs_ended" else "failure"
    refresh()
    store = Store(data_dir / "computedeck.sqlite")
    try:
        rows = store.events()
    finally:
        store.db.close()
    assert [row["data"]["action"] for row in rows if row["type"] == "change.source"] == [
        "added",
        "disabled",
        "enabled",
    ]
    rows = [row for row in rows if row["type"] != "change.source"]
    if outcome == "jobs_ended":
        assert [(row["type"], row["silent"]) for row in rows] == [
            ("job.started", True),
            ("job.finished", True),
        ]
    else:
        assert [(row["type"], row["silent"]) for row in rows] == [
            ("job.started", True),
            ("source.failed", False),
        ]


def test_event_grouping_is_opt_in_and_limits_groups_not_children(client: TestClient) -> None:
    plain = client.get("/api/events?demo=true&limit=200").json()
    assert all("group" not in row for row in plain)
    grouped = client.get("/api/events?demo=true&group=1&limit=200").json()
    digest, started = sorted(
        (row for row in grouped if "group" in row), key=lambda row: -row["group"]["count"]
    )
    # The tasks of the running array that started, as well.
    assert started["type"] == "job.started" and started["group"]["count"] == 4
    assert digest["group"]["count"] == 60
    assert digest["group"]["names"] == [{"name": "train-sweep", "count": 60}]
    assert len(digest["group"]["ids"]) == 60
    assert [row["id"] for row in digest["group"]["events"]] == digest["group"]["ids"][:50]
    assert len(grouped) == len(plain) - 59 - 3
    assert digest["group"]["first_at"] < digest["group"]["last_at"]
    assert digest["at"] == digest["group"]["last_at"]


def test_live_event_grouping_caps_children_but_retains_totals_and_ids(
    client: TestClient, data_dir: Path
) -> None:
    from computedeck.store import now

    store = Store(data_dir / "computedeck.sqlite")
    at = now()
    rows = [
        {
            "key": str(i),
            "type": "job.finished",
            "at": at,
            "source_id": "cluster-a",
            "data": {
                "observed_at": at,
                "ended_at": at if i else None,
                "since": None if i else "2026-01-01T00:00:00Z",
                "outcome": "completed" if i else "failed",
                "job": {"name": "sweep"},
            },
        }
        for i in range(250)
    ]
    store.add_events(rows)
    store.db.close()
    result = client.get("/api/events?group=1&limit=1").json()
    assert len(result) == 1 and result[0]["group"]["count"] == 250
    group = result[0]["group"]
    assert group["ids"] == list(range(250, 0, -1))
    assert [row["id"] for row in group["events"]] == [1, *group["ids"][:49]]
    assert group["observed_time"] is True
    assert group["since"] == "2026-01-01T00:00:00Z"
    assert group["outcomes"] == {"completed": 249, "failed": 1}
    assert len(client.get("/api/events?limit=1").json()) == 1


def test_grouped_events_keep_interleaved_sources_types_and_collections(
    client: TestClient, data_dir: Path
) -> None:
    from datetime import UTC, datetime, timedelta

    clock = datetime.now(UTC)
    at = clock.isoformat()
    earlier = (clock - timedelta(minutes=10)).isoformat()
    keys = [
        ("a", "job.finished", earlier),
        ("b", "job.finished", at),
        ("a", "job.started", at),
        ("a", "job.finished", at),
        (None, "source.failed", at),
    ]
    rows = []
    for index in range(3):
        for source, kind, observed in keys:
            rows.append(
                {
                    "key": str(len(rows)),
                    "type": kind,
                    "source_id": source,
                    "at": at,
                    "data": {
                        "observed_at": observed,
                        "outcome": "completed" if index else "failed",
                    },
                }
            )
    store = Store(data_dir / "computedeck.sqlite")
    store.add_events([*rows, {**rows[-1], "key": "silent", "silent": True}])
    statements: list[str] = []
    store.db.set_trace_callback(statements.append)
    assert len(store.recent_event_collections(3)) == 9
    # One walk from the newest event, then one indexed lookup for each collection asked for.
    assert len(statements) == 4
    store.db.close()
    result = client.get("/api/events?group=1&limit=3").json()
    assert [(row["source_id"], row["type"], row["data"]["observed_at"]) for row in result] == keys[
        :1:-1
    ]
    assert all(row["group"]["count"] == 3 for row in result)
    assert result[0]["group"]["ids"] == [15, 10, 5]
    assert result[1]["group"]["outcomes"] == {"completed": 2, "failed": 1}
    assert result[2]["group"]["outcomes"] == {}


def test_event_id_lookup_is_exact_and_excludes_silent_rows(
    client: TestClient, data_dir: Path
) -> None:
    from computedeck.store import now

    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(
        [
            {
                "key": str(i),
                "type": "job.failed",
                "at": now(),
                "silent": i == 2,
                "data": {"job": {"id": f"cluster-a:{i}"}},
            }
            for i in range(1, 4)
        ]
    )
    store.db.close()
    [row] = client.get("/api/events?id=1").json()
    assert row["id"] == 1 and row["data"]["job"]["id"] == "cluster-a:1"
    assert client.get("/api/events?id=2").json() == []
    assert client.get("/api/events?id=999").json() == []
    assert client.get("/api/events?id=0").status_code == 422
    assert client.get("/api/events?id=invalid").status_code == 422
    assert client.get(f"/api/events?id={2**63 - 1}").json() == []
    for event_id in [2**63, 100000000000000000000]:
        assert client.get(f"/api/events?id={event_id}").status_code == 422
    demo = client.get("/api/events?demo=true").json()[0]
    [row] = client.get(f"/api/events?demo=true&id={demo['id']}").json()
    assert row["id"] == demo["id"] and row["type"] == demo["type"]


def test_gap_events_are_visible_in_plain_grouped_and_id_reads(
    client: TestClient, data_dir: Path
) -> None:
    from computedeck.demo import events

    rows = [row for row in events() if row["type"] in {"source.gap", "service.gap"}]
    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(rows)
    stored = store.recent_events()
    store.db.close()
    for query in ("", "?group=1"):
        assert client.get(f"/api/events{query}").json() == stored
    for row in stored:
        assert client.get(f"/api/events?id={row['id']}").json() == [row]
    demo = client.get("/api/events?demo=true&group=1").json()
    assert {row["type"] for row in demo} >= {"source.gap", "service.gap"}


@pytest.mark.parametrize(
    "query",
    [
        "type=job.started",
        "type=job.started&type=source.failed",
        "category=failed",
        "category=jobs",
        "category=sources",
        "category=gaps",
        "category=changes",
        "category=plugins",
        "outcome=failed",
        "outcome=completed&group=1",
        "outcome=started",
        "source_id=example:cluster-b-alice",
        "cluster_id=example:cluster-b",
        "cluster_id=platform:lab%20workstation",
        "job=example:cluster-b:48211",
        "q=train-sweep",
        "q=CLUSTER",
        "q=%25",
        "q=_",
        "q=build-box",
        "q=alice%20Failed-is-no-field",
        "q=alice",
        "q=train%20alice%20b-gpu",
        "q=48200_3",
        "q=48200_&group=1",
        "range=7d",
        "range=30d",
        "since=2026-01-01T00:00:00%2B04:00",
        "before_id=30",
        "after_id=30",
        "after_id=10&before_id=30",
        "category=failed&range=7d&group=1",
        "group=1&before_id=30",
        "group=1&after_id=30",
    ],
)
def test_activity_filters_match_example_mode(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, query: str
) -> None:
    from computedeck import demo

    # Identical windows need identical clocks: demo time is rounded to the minute.
    fixed = demo.now()

    class FixedClock(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return fixed

    monkeypatch.setattr(api, "datetime", FixedClock)
    monkeypatch.setattr(api, "demo_now", lambda: fixed)
    monkeypatch.setattr(demo, "now", lambda: fixed)
    rows = demo.events()
    # The failure of a pod that was still listed, then its ending with the same failure.
    failed = next(row for row in rows if row["type"] == "job.finished")
    ending = {**failed["data"], "outcome": "failed", "failure_announced": True}
    newest = {"id": rows[0]["id"] + 1, "key": "announced", "data": ending}
    rows = [{**failed, **newest}, *rows]
    data = demo.dashboard()
    monkeypatch.setattr(api, "demo_events", lambda: rows)
    monkeypatch.setattr(api, "demo_dashboard", lambda: data)
    store = Store(data_dir / "computedeck.sqlite")
    for source in data["sources"]:
        store.save_source(source)
    for instance in data["instances"]:
        if instance["source_id"] == "manual":
            store.save_instance(instance)
    store.add_events(list(reversed(rows)))
    store.add_events([{**rows[0], "key": "silent", "silent": True}])
    store.db.close()
    url = f"/api/events?include=changes&limit=200&{query}"
    live = client.get(url)
    example = client.get(url + "&demo=true")
    assert live.status_code == example.status_code == 200
    assert live.json() == example.json()
    if query.startswith("outcome="):
        kinds = {
            (row["type"], row["data"].get("outcome")) for row in live.json() if not row.get("group")
        }
        assert kinds and all(kind.startswith("job.") for kind, _ in kinds)
        assert not any(row["data"].get("failure_announced") for row in live.json())


def test_activity_scope_skips_corrupt_sources_and_instances(
    client: TestClient, data_dir: Path
) -> None:
    from computedeck.store import now

    store = Store(data_dir / "computedeck.sqlite")
    store.save_source({"id": "source-a", "cluster_id": "cluster-a"})
    store.save_instance({"id": "machine-a", "platform": "  AWS  "})
    with store.db:
        store.db.execute("INSERT INTO sources VALUES ('bad', 'not json')")
        store.db.execute("INSERT INTO instances VALUES ('bad', 'not json')")
    store.add_events(
        [
            {
                "key": "source-change",
                "type": "change.source",
                "source_id": "source-a",
                "at": now(),
                "data": {"subject_id": "source-a", "action": "edited"},
            },
            {
                "key": "machine-change",
                "type": "change.instance",
                "at": now(),
                "data": {"subject_id": "machine-a", "action": "edited"},
            },
        ]
    )
    store.db.close()
    for scope, kind, subject in (
        ("cluster-a", "change.source", "source-a"),
        ("platform:aws", "change.instance", "machine-a"),
    ):
        response = client.get("/api/events", params={"cluster_id": scope, "include": "changes"})
        assert response.status_code == 200
        [row] = response.json()
        assert row["type"] == kind
        assert row["data"]["subject_id"] == subject


@pytest.mark.parametrize("group", [False, True])
def test_activity_paging_never_loses_interleaved_rows(
    client: TestClient, data_dir: Path, group: bool
) -> None:
    from computedeck.store import now

    store = Store(data_dir / "computedeck.sqlite")
    at = now()
    # A group of three interleaved with a pair (which must remain two display rows).
    rows = [
        {
            "key": str(i),
            "type": "job.finished",
            "source_id": source,
            "at": at,
            "data": {"observed_at": at, "outcome": "failed" if i % 2 else "completed"},
        }
        for i, source in enumerate(["a", "b", "a", "b", "a"])
    ]
    store.add_events(rows)
    store.db.close()
    base = f"/api/events?group={str(group).lower()}&range=30d"
    expected = client.get(base).json()
    paged = []
    cursor = ""
    while page := client.get(base + "&limit=1" + cursor).json():
        paged.extend(page)
        cursor = f"&before_id={page[-1]['id']}"
        assert len(paged) <= 5
    assert paged == expected
    assert sorted(i for row in paged for i in row.get("group", {}).get("ids", [row["id"]])) == [
        1,
        2,
        3,
        4,
        5,
    ]
    fresh = client.get(base + "&after_id=4").json()
    assert [row["id"] for row in fresh] == [5]
    if group:
        assert fresh[0]["group"]["ids"] == [5, 3, 1]


@pytest.mark.parametrize(
    "query",
    [
        "limit=201",
        "limit=0",
        "before_id=0",
        "after_id=-1",
        f"after_id={2**63}",
        "type=not.real",
        "category=invalid",
        "outcome=invalid",
        "range=3d",
        "since=not-a-date",
        "since=0001-01-01T00:00:00%2B05:00",
        "since=9999-12-31T23:59:59-05:00",
        "q=" + "x" * 65,
    ],
)
@pytest.mark.parametrize("demo", [False, True])
def test_activity_rejects_invalid_filters(client: TestClient, query: str, demo: bool) -> None:
    assert client.get(f"/api/events?demo={str(demo).lower()}&{query}").status_code == 422


def test_activity_search_takes_words_from_different_fields(client: TestClient) -> None:
    def names(q: str) -> set[str]:
        params = {"q": q, "demo": "true", "range": "30d"}
        rows = client.get("/api/events", params=params).json()
        return {row["data"]["job"]["name"] for row in rows if "job" in row["data"]}

    assert names("train-sweep")
    # A name, whose it is and where it ran, in any order.
    assert names("alice train-sweep") == names("train-sweep alice") == {"train-sweep"}
    assert names("train-sweep bob") == set()


@pytest.mark.parametrize("demo", [False, True])
def test_activity_search_finds_a_number_from_its_start(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, demo: bool
) -> None:
    from computedeck.store import now

    jobs = {"48211": "stage 1", "48212": "stage 2", "48213": "stage10", "48214": "eval v1"}
    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(
        [
            {
                "key": number,
                "type": "job.started",
                "at": now(),
                "source_id": "a",
                "data": {"job": {"id": f"cluster-a:{number}", "name": name, "node": "gpu-07"}},
            }
            for number, name in jobs.items()
        ]
    )
    rows = store.recent_events()
    store.db.close()
    monkeypatch.setattr(api, "demo_events", lambda: rows)

    def found(q: str) -> set[str]:
        params = {"q": q, "demo": str(demo).lower()}
        rows = client.get("/api/events", params=params).json()
        return {row["data"]["job"]["name"] for row in rows}

    # The "1" inside 48212 is not on the row as a number of its own.
    assert found("stage 1") == {"stage 1", "stage10"}
    assert found("482") == set(jobs.values())
    assert found("8212") == set()
    # Leading zeros are passed over; a lone letter and its number are one name.
    assert found("7") == set(jobs.values())
    assert found("eval 1") == set()
    assert found("v1") == {"eval v1"}


@pytest.mark.parametrize("demo", [False, True])
def test_activity_search_finds_an_ending_by_what_the_pages_call_it(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, demo: bool
) -> None:
    from computedeck.store import OUTCOME_WORDS, now

    assert set(OUTCOME_WORDS) == {*events.OUTCOMES} - {"unknown"}
    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(
        [
            {
                "key": outcome,
                "type": "job.finished",
                "at": now(),
                "source_id": "a",
                "data": {"job": {"id": f"a:{number}", "name": f"run-{number}"}, "outcome": outcome},
            }
            for number, outcome in enumerate(OUTCOME_WORDS)
        ]
    )
    rows = store.recent_events()
    store.db.close()
    monkeypatch.setattr(api, "demo_events", lambda: rows)

    def found(q: str) -> set[str]:
        params = {"q": q, "demo": str(demo).lower()}
        return {row["data"]["outcome"] for row in client.get("/api/events", params=params).json()}

    assert found("Failed") == found("失败") == {*events.FAILURE_OUTCOMES}
    assert found("oom") == {"out_of_memory"}
    assert found("run-2 stopped") == {"failed"}
    # The sentences and labels of the web pages, in both languages.
    locales = Path(__file__).parents[1] / "web/src/locales"
    text = "".join(
        (locales / f"{name}.ts").read_text(encoding="utf-8")
        for name in ("en", "en.pages", "zh-CN", "zh-CN.pages")
    )
    for outcome in OUTCOME_WORDS:
        labels = re.findall(rf"'event\.outcome\.{outcome}':\s*'([^']+)'", text)
        assert len(labels) == 2
        assert all(outcome in found(label) for label in labels), labels
    for cause, outcome in {
        "error": "failed",
        "timeout": "timeout",
        "memory": "out_of_memory",
        "node": "node_fail",
        "preempted": "preempted",
    }.items():
        labels = re.findall(rf"'cause\.{cause}':\s*'([^']+)'", text)
        assert len(labels) == 2
        assert all(outcome in found(label) for label in labels), labels


def test_the_dashboard_says_when_the_record_starts(client: TestClient, data_dir: Path) -> None:
    assert client.get("/api/dashboard").json()["record_since"] is None
    store = Store(data_dir / "computedeck.sqlite")
    store.record_history()
    first = store.dashboard()["record_since"]
    store.record_history()
    store.db.close()
    assert first and client.get("/api/dashboard").json()["record_since"] == first
    example = client.get("/api/dashboard?demo=true").json()["record_since"]
    events = client.get("/api/events?demo=true&range=30d&limit=200").json()
    assert all(row["at"] >= example for row in events if row["type"] == "job.finished")


@pytest.mark.parametrize(
    "query, matches", [("É", True), ("é", False), ("POCH", True), ("训练", True)]
)
def test_activity_search_matches_sqlite_case_rules(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, query: str, matches: bool
) -> None:
    from computedeck.store import now

    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(
        [
            {
                "key": "unicode-name",
                "type": "job.started",
                "at": now(),
                "source_id": "source-a",
                "data": {"job": {"id": "source-a:1", "name": "Époch 训练"}},
            }
        ]
    )
    rows = store.recent_events()
    store.db.close()
    monkeypatch.setattr(api, "demo_events", lambda: rows)
    live = client.get("/api/events", params={"q": query})
    example = client.get("/api/events", params={"q": query, "demo": "true"})
    assert live.status_code == example.status_code == 200
    assert live.json() == example.json() == (rows if matches else [])


@pytest.mark.parametrize("demo", [False, True])
def test_activity_takes_a_whole_job_id_for_that_job_alone(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, demo: bool
) -> None:
    from computedeck.store import now

    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(
        [
            {
                "key": f"task-{task}",
                "type": "job.started",
                "at": now(),
                "source_id": "a",
                "data": {"job": {"id": f"cluster-a:48200_{task}", "name": "sweep"}},
            }
            for task in ("3", "30", "31")
        ]
    )
    rows = store.recent_events()
    store.db.close()
    monkeypatch.setattr(api, "demo_events", lambda: rows)

    def found(q: str) -> list[str]:
        response = client.get("/api/events", params={"q": q, "demo": str(demo).lower()})
        return sorted(row["data"]["job"]["id"].split("_")[1] for row in response.json())

    assert found("48200_3") == found("48200_3 sweep") == ["3"]
    # Part of an id that no job has in full finds all it begins, and nothing from its middle.
    assert found("48200_") == ["3", "30", "31"]
    assert found("200_3") == []


@pytest.mark.parametrize("demo", [False, True])
def test_activity_lists_a_period_by_the_runs_that_were_going_in_it(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, demo: bool
) -> None:
    def event(key: str, kind: str, at: str, job: str, started: str) -> dict[str, Any]:
        data = {"job": {"id": job, "name": key}, "started_at": started, "outcome": "completed"}
        return {"key": key, "type": kind, "at": at, "source_id": "a", "data": data}

    store = Store(data_dir / "computedeck.sqlite")
    evening, next_day = "2026-10-20T22:34:00+00:00", "2026-10-21T03:00:00+00:00"
    store.add_events(
        [
            event("began", "job.started", evening, "a:1", evening),
            event("ran on", "job.finished", next_day, "a:1", evening),
            event("still going", "job.started", evening, "a:2", evening),
            event("after", "job.finished", next_day, "a:3", next_day),
        ]
    )
    rows = store.recent_events()
    store.db.executemany(
        "UPDATE events SET at = ? WHERE id = ?", [(row["at"], row["id"]) for row in rows]
    )
    store.db.commit()
    store.db.close()
    monkeypatch.setattr(api, "demo_events", lambda: rows)
    day = {"since": "2026-10-20T00:00:00Z", "until": "2026-10-21T00:00:00Z"}

    def listed(**extra: str) -> set[str]:
        params = {**day, **extra, "demo": str(demo).lower()}
        response = client.get("/api/events", params=params)
        return {row["data"]["job"]["name"] for row in response.json()}

    assert listed() == {"began", "still going"}
    # The run that ended later is told once, by its end; one that began later is not the day's.
    assert listed(overlap="1") == {"ran on", "still going"}


def test_activity_example_only_builds_scope_dashboard_when_needed(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from computedeck import demo

    calls = []

    def dashboard() -> dict[str, Any]:
        calls.append(True)
        return demo.dashboard()

    monkeypatch.setattr(api, "demo_dashboard", dashboard)
    assert client.get("/api/events?demo=true").status_code == 200
    assert calls == []
    response = client.get("/api/events?demo=true&cluster_id=example:cluster-b")
    assert response.status_code == 200
    assert response.json()
    assert calls == [True]


def test_activity_since_compares_instants_and_search_is_literal(
    client: TestClient, data_dir: Path
) -> None:
    from computedeck.store import now

    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(
        [
            {
                "key": "a",
                "type": "job.finished",
                "at": now(),
                "source_id": "a",
                "data": {"outcome": "failed", "job": {"id": "a:1", "name": "50%_done"}},
            },
        ]
    )
    # Fixed offset-bearing instants avoid lexical timestamp comparison.
    store.db.execute("UPDATE events SET at = '2026-10-21T10:00:00+04:00'")
    store.db.commit()
    store.db.close()
    assert len(client.get("/api/events?since=2026-10-21T05:59:00Z&q=%25_").json()) == 1
    assert client.get("/api/events?since=2026-10-21T06:01:00Z").json() == []
    assert client.get("/api/events?category=changes").json() == []


def test_activity_categories_keep_changes_opt_in_and_filter_before_limit(
    client: TestClient,
) -> None:
    for category in ("changes", "plugins"):
        assert client.get(f"/api/events?demo=true&category={category}").json() == []
    assert client.get("/api/events?demo=true&type=change.tool").json() == []
    [tool] = client.get("/api/events?demo=true&include=changes&category=plugins&limit=1").json()
    assert tool["type"] == "change.tool"
    [failed] = client.get("/api/events?demo=true&category=failed&limit=1").json()
    assert failed["type"] == "source.failed"
    recent = client.get("/api/events?demo=true&range=24h&group=1").json()
    older = client.get("/api/events?demo=true&range=30d&group=1").json()
    assert len(older) > 30 > len(recent)


@pytest.mark.parametrize(("window", "days"), [("24h", 1), ("7d", 7), ("30d", 30)])
@pytest.mark.parametrize("group", [False, True])
@pytest.mark.parametrize("since_hours", [None, 12])
def test_demo_event_ranges_use_fixed_clock(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    window: str,
    days: int,
    group: bool,
    since_hours: int | None,
) -> None:
    fixed = datetime(2026, 1, 15, 14, tzinfo=UTC)
    monkeypatch.setenv("COMPUTEDECK_DEMO_NOW", fixed.isoformat())
    cutoff = fixed - timedelta(days=days)
    params = {
        "demo": "true",
        "range": window,
        "group": str(group).lower(),
        "include": "changes",
        "limit": "200",
    }
    if since_hours is not None:
        cutoff = max(cutoff, fixed - timedelta(hours=since_hours))
        params["since"] = cutoff.isoformat()
    expected = [row for row in api.demo_events() if datetime.fromisoformat(row["at"]) >= cutoff]
    assert expected
    assert len(expected) < 200  # Compare the entire window, without pagination truncation.
    if group:
        expected = api.group_events(expected)
    response = client.get("/api/events", params=params)
    assert response.status_code == 200
    assert response.json() == expected


@pytest.mark.parametrize("window", ["24h", "7d", "30d"])
def test_live_event_ranges_ignore_fixed_demo_clock(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch, window: str
) -> None:
    fixed = "2026-01-15T14:00:00+00:00"
    monkeypatch.setenv("COMPUTEDECK_DEMO_NOW", fixed)
    store = Store(data_dir / "computedeck.sqlite")
    store.add_events(
        [
            {"key": key, "type": "source.recovered", "at": at, "source_id": "cluster-a", "data": {}}
            for key, at in [("old", fixed), ("recent", datetime.now(UTC).isoformat())]
        ]
    )
    store.db.close()
    response = client.get("/api/events", params={"range": window})
    assert response.status_code == 200
    assert [row["key"] for row in response.json()] == ["recent"]


def attention_fault(client: TestClient, data_dir: Path) -> dict[str, Any]:
    source = post(client, "/api/sources", CLUSTER).json()
    store = Store(data_dir / "computedeck.sqlite")
    source.update(error={"code": "ssh_timeout"}, status="error", failures=2)
    store.save_source(source)
    store.db.close()
    return client.get("/api/dashboard").json()["attention"][0]


@pytest.mark.parametrize("mutation", ["connection", "disable", "delete"])
@pytest.mark.parametrize("action", ["acknowledge", "snooze"])
def test_source_mutation_clears_attention_before_same_failure_returns(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, mutation: str, action: str
) -> None:
    async def fail(self: SlurmDriver, source: dict[str, Any]) -> Batch:
        raise SourceError("ssh_failed")

    monkeypatch.setattr(SlurmDriver, "collect", fail)
    source = post(client, "/api/sources", CLUSTER).json()
    path = f"/api/sources/{source['id']}"
    assert post(client, "/api/refresh").status_code == 202
    [item] = wait_until_idle(client)["attention"]
    assert (
        client.put(
            f"/api/attention/{item['key']}",
            json={"action": action, "until": "1h"},
            headers=HEADERS,
        ).status_code
        == 200
    )
    assert client.get("/api/dashboard").json()["attention_count"] == 0

    if mutation == "delete":
        assert client.delete(path, headers=HEADERS).status_code == 200
    else:
        body = {"ssh_alias": "cluster-a-new"} if mutation == "connection" else {"enabled": False}
        assert client.put(path, json=body, headers=HEADERS).status_code == 200
    assert client.get("/api/dashboard").json()["attention"] == []
    if mutation == "delete":
        assert post(client, "/api/sources", CLUSTER).json()["id"] == source["id"]
    elif mutation == "disable":
        assert client.put(path, json={"enabled": True}, headers=HEADERS).status_code == 200

    assert post(client, "/api/refresh").status_code == 202
    data = wait_until_idle(client)
    [returned] = data["attention"]
    assert returned["fingerprint"] == item["fingerprint"]
    assert returned["muted"] is None
    assert data["attention_count"] == 1


@pytest.mark.parametrize("mutation", ["edit", "delete"])
@pytest.mark.parametrize("action", ["acknowledge", "snooze"])
def test_machine_mutation_clears_attention_before_same_probe_failure_returns(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, mutation: str, action: str
) -> None:
    async def fail(instance: dict[str, Any]) -> dict[str, Any]:
        raise SourceError("ssh_failed")

    monkeypatch.setattr(collector_module, "probe_instance", fail)
    body = {**INSTANCE, "monitoring": True}
    instance = post(client, "/api/instances", body).json()
    path = f"/api/instances/{instance['id']}"
    assert post(client, f"{path}/probe").status_code == 502
    [item] = client.get("/api/dashboard").json()["attention"]
    assert (
        client.put(
            f"/api/attention/{item['key']}",
            json={"action": action, "until": "1h"},
            headers=HEADERS,
        ).status_code
        == 200
    )
    assert client.get("/api/dashboard").json()["attention_count"] == 0

    if mutation == "delete":
        assert client.delete(path, headers=HEADERS).status_code == 200
    else:
        assert (
            client.put(path, json={**body, "host": "192.0.2.2"}, headers=HEADERS).status_code == 200
        )
    assert client.get("/api/dashboard").json()["attention"] == []
    if mutation == "delete":
        assert post(client, "/api/instances", body).json()["id"] == instance["id"]
    assert post(client, f"{path}/probe").status_code == 502
    data = client.get("/api/dashboard").json()
    [returned] = data["attention"]
    assert returned["fingerprint"] == item["fingerprint"]
    assert returned["muted"] is None
    assert data["attention_count"] == 1


def test_attention_acknowledge_snooze_clear_and_unknown(client: TestClient, data_dir: Path) -> None:
    from datetime import UTC, datetime, timedelta

    item = attention_fault(client, data_dir)
    path = f"/api/attention/{item['key']}"
    before = client.get("/api/dashboard").json()
    for body in (
        {"action": "acknowledge"},
        {"action": "snooze", "until": "1h"},
        {"action": "snooze", "until": "tomorrow"},
    ):
        assert client.put(path, json=body, headers=HEADERS).status_code == 200
        data = client.get("/api/dashboard").json()
        [muted] = data["attention"]
        assert data["attention_count"] == 0
        assert muted["fingerprint"] == item["fingerprint"]
        assert data["token"] != before["token"]
        state = muted["muted"]
        if body["action"] == "acknowledge":
            assert state["state"] == "acknowledged" and state["until"] is None
        elif body["until"] == "1h":
            assert datetime.fromisoformat(state["until"]) - datetime.fromisoformat(
                state["at"]
            ) == timedelta(hours=1)
        else:
            until = datetime.fromisoformat(state["until"]).astimezone()
            assert until.date() == datetime.now(UTC).astimezone().date() + timedelta(days=1)
            assert (until.hour, until.minute, until.second) == (0, 0, 0)
    assert client.put(path, json={"action": "clear"}, headers=HEADERS).status_code == 200
    assert client.get("/api/dashboard").json()["attention_count"] == 1
    assert client.put(path, json={"action": "snooze"}, headers=HEADERS).status_code == 422
    assert (
        client.put(path, json={"action": "snooze", "until": "forever"}, headers=HEADERS).status_code
        == 422
    )
    for key in ("missing", "source_failed:example:cluster-a"):
        assert (
            client.put(
                f"/api/attention/{key}", json={"action": "acknowledge"}, headers=HEADERS
            ).status_code
            == 404
        )


def test_attention_write_requires_origin_and_header(client: TestClient, data_dir: Path) -> None:
    item = attention_fault(client, data_dir)
    for headers in (
        {},
        {k: v for k, v in HEADERS.items() if k != "Origin"},
        {k: v for k, v in HEADERS.items() if k != "X-ComputeDeck"},
        {**HEADERS, "Origin": "https://evil.example"},
    ):
        assert (
            client.put(
                f"/api/attention/{item['key']}", json={"action": "acknowledge"}, headers=headers
            ).status_code
            == 403
        )
    assert client.get("/api/dashboard").json()["attention_count"] == 1


@pytest.mark.parametrize("action", ["acknowledge", "snooze", "clear"])
def test_service_attention_cannot_be_muted(client: TestClient, data_dir: Path, action: str) -> None:
    store = Store(data_dir / "computedeck.sqlite")
    with store.db:
        store.db.execute("INSERT INTO sources VALUES ('broken', 'bad JSON')")
    store.db.close()
    item = client.get("/api/dashboard").json()["attention"][0]
    assert item["kind"] == "unreadable_rows"
    response = client.put(
        f"/api/attention/{item['key']}", json={"action": action, "until": "1h"}, headers=HEADERS
    )
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "attention_not_mutable"


def test_resolved_attention_is_pruned_on_put_but_never_get(
    client: TestClient, data_dir: Path
) -> None:
    item = attention_fault(client, data_dir)
    path = f"/api/attention/{item['key']}"
    assert client.put(path, json={"action": "acknowledge"}, headers=HEADERS).status_code == 200
    store = Store(data_dir / "computedeck.sqlite")
    source = store.sources()[0]
    source.update(error=None, status="ready", failures=0)
    store.save_source(source)
    assert client.get("/api/dashboard").json()["attention"] == []
    assert item["key"] in store.attention_state()
    assert client.put(path, json={"action": "clear"}, headers=HEADERS).status_code == 404
    assert store.attention_state() == {}
    store.db.close()


@pytest.mark.parametrize("action", ["acknowledge", "snooze"])
@pytest.mark.parametrize("fingerprint", ["matching", "stale", "omitted"])
def test_attention_checks_the_viewers_fingerprint(
    client: TestClient, data_dir: Path, action: str, fingerprint: str
) -> None:
    item = attention_fault(client, data_dir)
    body = {"action": action, "until": "1h"}
    if fingerprint != "omitted":
        body["fingerprint"] = item["fingerprint"]
    store = Store(data_dir / "computedeck.sqlite")
    try:
        if fingerprint == "stale":
            source = store.sources()[0]
            source["error"] = {"code": "ssh_failed"}
            store.save_source(source)
        response = client.put(f"/api/attention/{item['key']}", json=body, headers=HEADERS)
        if fingerprint == "stale":
            assert response.status_code == 409
            assert response.json() == {"detail": {"code": "attention_changed"}}
            assert store.attention_state() == {}
            assert client.get("/api/dashboard").json()["attention_count"] == 1
        else:
            assert response.status_code == 200
            assert store.attention_state()[item["key"]]["fingerprint"] == item["fingerprint"]
            assert client.get("/api/dashboard").json()["attention_count"] == 0
            assert (
                client.put(
                    f"/api/attention/{item['key']}",
                    json={"action": "clear", "fingerprint": "outdated"},
                    headers=HEADERS,
                ).status_code
                == 200
            )
            assert store.attention_state() == {}
    finally:
        store.db.close()


@pytest.mark.parametrize(
    "change,kept",
    [
        ({"name": "Renamed box"}, True),
        ({"hourly_cost": 0.5}, True),
        ({"monitoring": True}, True),
        ({"monitoring": False}, True),
        ({"host": "192.0.2.99"}, False),
        ({"port": 3333}, False),
        ({"username": "bob"}, False),
        ({"identity_file": "~/.ssh/other"}, False),
        ({"existing_alias": True}, False),
    ],
)
def test_manual_edits_keep_checks_only_for_the_same_connection(client, data_dir, change, kept):
    from computedeck.store import now

    instance = post(client, "/api/instances", INSTANCE).json()
    readings = {
        "ssh_status": "error",
        "ssh_error": {"code": "ssh_authentication"},
        "observed_at": now(),
        "last_probe_attempt": now(),
        "gpu_allocated": 1,
        "gpu_observed_count": 2,
        "metrics_scope": "host_visible",
        "gpu_utilization": 25,
        "cpu_utilization": 30,
        "memory_utilization": 40,
        "probe_warnings": [{"code": "gpu_processes_unavailable"}],
    }
    store = Store(data_dir / "computedeck.sqlite")
    store.save_instance({**instance, **readings})
    response = client.put(
        f"/api/instances/{instance['id']}", json={**INSTANCE, **change}, headers=HEADERS
    )
    assert response.status_code == 200
    saved = response.json()
    for key, value in change.items():
        assert saved[key] == value
    if kept:
        assert {key: saved[key] for key in readings} == readings
    else:
        assert saved["ssh_status"] == "unverified"
        assert saved["observed_at"] is None
        assert saved["gpu_utilization"] is None
        assert "ssh_error" not in saved
        assert "last_probe_attempt" not in saved
        assert "gpu_allocated" not in saved


def test_catchup_completion_is_visible_and_keeps_legacy_delivery(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from datetime import UTC, datetime, timedelta

    from computedeck import events, sdk

    at = datetime.now(UTC)
    monkeypatch.setattr(events, "now", lambda: at.isoformat())
    source = {"id": "cluster-a-alice", "last_success": (at - timedelta(hours=3)).isoformat()}
    [ending] = events.collected(
        source,
        {"lifecycle_pending": []},
        Batch(
            jobs=[], finished=[{"id": "cluster-a:1", "state": "COMPLETED", "end": at.isoformat()}]
        ),
        first=False,
    )
    store = Store(data_dir / "computedeck.sqlite")
    store.add_events([ending])
    store.db.close()
    rows = client.get("/api/events").json()
    assert len(rows) == 1 and rows[0]["data"]["since"] == source["last_success"]
    assert rows[0]["type"] == "job.finished"
    assert events.for_handler(rows[0], frozenset(sdk.EVENT_TYPES))["type"] == "job.ended"


def test_rollup_api_is_opt_in_and_demo_exercises_missing_days(client: TestClient) -> None:
    assert "rollups" not in client.get("/api/history").json()
    result = client.get("/api/history?hours=720&demo=true&rollup=1").json()
    assert result["hours"] == 720
    assert all("by_group" not in p for p in result["points"])
    assert any(not b["observed_seconds"] for b in result["rollups"]["buckets"])
    assert any(b["observed_seconds"] for b in result["rollups"]["buckets"])


def test_low_use_settings_api(client: TestClient) -> None:
    response = client.put(
        "/api/settings",
        json={"low_use_threshold": 5, "low_use_window_minutes": 120},
        headers=HEADERS,
    )
    assert response.status_code == 200
    assert response.json()["low_use_threshold"] == 5
    assert client.get("/api/dashboard").json()["low_use_settings"] == {
        "threshold": 5,
        "window_minutes": 120,
    }
    for values in (
        {"low_use_threshold": 0},
        {"low_use_threshold": 51},
        {"low_use_threshold": True},
        {"low_use_window_minutes": 29},
        {"low_use_window_minutes": 361},
        {"low_use_window_minutes": None},
    ):
        assert client.put("/api/settings", json=values, headers=HEADERS).status_code == 422
    assert client.get("/api/settings").json()["low_use_window_minutes"] == 120


def test_cost_limits_settings_api(client: TestClient) -> None:
    limits = {"USD": 50, "EUR": 20.5}
    response = client.put("/api/settings", json={"cost_limits": limits}, headers=HEADERS)
    assert response.json()["cost_limits"] == limits
    assert client.get("/api/dashboard").json()["cost_limits"] == limits
    for invalid in ({"USD": 0}, {"USD": "50"}, {"USD": 1e10}, {"dollars": 50}, 50, None):
        response = client.put("/api/settings", json={"cost_limits": invalid}, headers=HEADERS)
        assert response.status_code == 422
    assert client.get("/api/settings").json()["cost_limits"] == limits
    client.put("/api/settings", json={"cost_limits": {}}, headers=HEADERS)
    assert client.get("/api/settings").json()["cost_limits"] == {}


def test_demo_layer_examples_are_fictional_and_live_dashboard_omits_them(
    client: TestClient,
) -> None:
    demo = client.get("/api/dashboard?demo=true").json()
    assert demo["layer_example"] == {"names": ["build-small", "train-small"]}
    assert "layer_example" not in client.get("/api/dashboard").json()


def test_chart_is_opt_in_and_does_not_replace_legacy_history(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("COMPUTEDECK_DEMO_NOW", "2026-01-15T14:00:00Z")
    old = client.get("/api/history?hours=24&demo=true&rollup=1").json()
    new = client.get("/api/history?hours=24&demo=true&rollup=1&chart=1").json()
    assert {k: v for k, v in new.items() if k != "chart"} == old
    assert new["chart"]["bucket_seconds"] == 300
    assert len(new["chart"]["series"][0]["buckets"]) == 288
    assert client.get("/api/history?chart=1&end=2026-01-01T12:00:00").status_code == 422
    historical = client.get(
        "/api/history?hours=168&chart=1&demo=true&end=2026-01-14T14:00:00Z"
    ).json()["chart"]
    assert historical["end"] == "2026-01-14T14:00:00+00:00"
    assert not any(b["so_far"] for s in historical["series"] for b in s["buckets"])


@pytest.mark.parametrize("group", [False, True])
def test_chart_activity_window_precedes_grouping(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, group: bool
) -> None:
    monkeypatch.setenv("COMPUTEDECK_DEMO_NOW", "2026-01-15T14:00:00Z")
    events = api.demo_events()
    left = sorted(events, key=lambda e: e["at"])[len(events) // 3]["at"]
    right = sorted(events, key=lambda e: e["at"])[2 * len(events) // 3]["at"]
    params = {
        "demo": "true",
        "include": "changes",
        "since": left,
        "until": right,
        "group": str(group).lower(),
        "limit": 200,
    }
    rows = client.get("/api/events", params=params).json()
    expected = api.filter_events(events, since=left, until=right, include_changes=True)
    assert rows == (api.group_events(expected) if group else expected)[:200]


def test_chart_live_raw_samples_and_activity_bounds(client: TestClient, data_dir: Path) -> None:
    end = datetime.now(UTC)
    store = Store(data_dir / "computedeck.sqlite")
    try:
        for i in range(650):
            at = (end - timedelta(seconds=650 - i)).isoformat()
            point = {"at": at, "allocated_gpus": i, "gpu_utilization": None}
            store.db.execute("INSERT INTO history VALUES (?, ?)", (at, json.dumps(point)))
        store.db.commit()
        chart = store.history_chart(24, end, end)
        assert sum(b["samples"] for b in chart["series"][1]["buckets"]) == 650
        assert max(b["max"] or 0 for b in chart["series"][1]["buckets"]) == 649
        store.add_events(
            [
                {
                    "key": f"chart-event-{i}",
                    "type": "source.failed",
                    "at": (end - timedelta(minutes=i)).isoformat(),
                    "source_id": "example",
                    "data": {},
                }
                for i in range(5)
            ]
        )
    finally:
        store.db.close()
    result = client.get(
        "/api/events",
        params={
            "since": (end - timedelta(minutes=3)).isoformat(),
            "until": (end - timedelta(minutes=1)).isoformat(),
        },
    ).json()
    assert sorted((datetime.fromisoformat(r["at"]) for r in result), reverse=True) == [
        end - timedelta(minutes=2),
        end - timedelta(minutes=3),
    ]


@pytest.mark.parametrize("until", ["0001-01-01T00:00:00+05:00", "9999-12-31T23:59:59-05:00"])
def test_activity_until_outside_utc_range_names_end_time(client: TestClient, until: str) -> None:
    response = client.get("/api/events", params={"until": until})
    assert response.status_code == 422
    assert response.json()["detail"] == {"code": "event_until_invalid"}


@pytest.mark.parametrize("demo", [False, True])
@pytest.mark.parametrize(
    "end",
    [
        "0001-01-01T00:30:00Z",
        "0001-01-01T00:00:00+05:00",
        "9999-12-31T23:59:59-05:00",
    ],
)
def test_chart_end_outside_utc_range_names_end_time(
    client: TestClient, demo: bool, end: str
) -> None:
    response = client.get(
        "/api/history", params={"chart": "1", "demo": str(demo).lower(), "end": end}
    )
    assert response.status_code == 422
    assert response.json()["detail"] == {"code": "chart_end_invalid"}
