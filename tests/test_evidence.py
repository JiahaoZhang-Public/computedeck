"""Job output and memory read on request. SSH is faked; all data is fictional."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from computedeck import app as api
from computedeck import evidence
from computedeck.drivers import ssh
from computedeck.store import Store

HEADERS = {
    "Origin": "http://127.0.0.1:8710",
    "X-ComputeDeck": "1",
    "Content-Type": "application/json",
}
CLUSTER = {"name": "Cluster A", "driver": "slurm", "username": "alice", "ssh_alias": "cluster-a"}
DETAILS = "JobId=41 JobName=train\n   StdErr=/home/alice/o.log\n   StdOut=/home/alice/o.log\n"
ACCOUNTING = (
    "41|OUT_OF_MEMORY|0:125|00:10:00|01:00:00|64000M||billing=8,cpu=8,mem=64000M,node=1|1|1\n"
    "41.batch|OUT_OF_MEMORY|0:125|00:10:00|||63990.50M||1|1\n"
    "41.extern|COMPLETED|0:0|00:10:00|||0.50M||1|1\n"
)


class Cluster:
    """A fake login node: answers by command and remembers what it was asked."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.details = DETAILS
        self.tail = "step 1\nCUDA out of memory\n"
        self.head = ""
        self.accounting = ACCOUNTING
        self.fail: dict[str, Exception] = {}
        self.commands: list[str] = []
        self.options: list[list[str] | None] = []
        monkeypatch.setattr(ssh, "run", self.run)

    async def run(self, alias: str, command: str, options: list[str] | None = None) -> str:
        self.commands.append(command)
        self.options.append(options)
        # A redirection goes through sh, so that a csh login reads it the same way.
        assert "2>" not in command or command.startswith("sh -c ")
        command = command.removeprefix("sh -c ").lstrip("'")
        for word, error in self.fail.items():
            if command.startswith(word):
                raise error
        if command.startswith("scontrol"):
            return self.details
        if command.startswith("tail"):
            return self.tail
        if command.startswith("sacct"):
            return self.accounting
        return self.head


@pytest.fixture
def cluster(monkeypatch: pytest.MonkeyPatch) -> Cluster:
    return Cluster(monkeypatch)


@pytest.fixture
def source(add_source: Any) -> dict[str, Any]:
    return add_source()


async def inspect(store: Store, source: dict[str, Any]) -> dict[str, Any]:
    return await evidence.inspect(store, source, "41")


async def test_output_and_memory_of_a_job(
    store: Store, source: dict[str, Any], cluster: Cluster
) -> None:
    result = await inspect(store, source)
    assert result["log"] == {
        "text": "step 1\nCUDA out of memory",
        "path": "/home/alice/o.log",
        "truncated": False,
    }
    assert result["memory"] == {"requested_mb": 64000, "peak_mb": 63990, "basis": "job"}
    assert result["log_reason"] is None and result["memory_reason"] is None
    assert cluster.options[0] == ["-l", "alice"]


async def test_hostile_output_paths_and_text(
    store: Store, source: dict[str, Any], cluster: Cluster
) -> None:
    cluster.details = (
        "JobId=41 JobName=evil StdOut=/etc/passwd\n"
        "   StdOut=/work/it's a; $(touch x)/o.log\n   StdErr=relative/path\n"
    )
    cluster.tail = (
        "\x1b[31mred\x1b[0m\x1b]0;title\x07\x00\x08 done\n"
        + "10%\r100%\n"
        + "x" * 20_000
        + "\x9b\n"
    )
    log = (await inspect(store, source))["log"]
    assert cluster.commands[1] == (
        "tail -c 65536 -- '/work/it'\"'\"'s a; $(touch x)/o.log' | tail -n 61"
    )
    assert len([c for c in cluster.commands if c.startswith("tail")]) == 1
    assert log["truncated"] is True and len(log["text"]) == evidence.LOG_CHARS
    assert set(log["text"]) == {"x"}
    cluster.tail = "\x1b[31mred\x1b[0m\x1b]0;title\x07\x00\x08 done\r\n10%\r100%\n"
    assert (await inspect(store, source))["log"]["text"] == "red done\n100%"


async def test_only_the_last_lines_are_shown_and_said_to_be(
    store: Store, source: dict[str, Any], cluster: Cluster
) -> None:
    cluster.tail = "".join(f"line {n}\n" for n in range(61))
    log = (await inspect(store, source))["log"]
    assert log["text"].splitlines()[0] == "line 1" and log["truncated"] is True
    cluster.tail = "".join(f"line {n}\n" for n in range(60))
    assert (await inspect(store, source))["log"]["truncated"] is False


@pytest.mark.parametrize(
    ("details", "head", "reason"),
    [
        ("", "", "job_forgotten"),
        ("JobId=41 JobName=x\n", "", "no_output_file"),
        (DETAILS, "", "empty"),
        (DETAILS, "head: cannot open '/o': No such file or directory\n", "file_gone"),
        (DETAILS, "head: cannot open '/o': Permission denied\n", "permission_denied"),
        (DETAILS, "head: error reading '/o': Is a directory\n", "unreadable"),
    ],
)
async def test_missing_output_says_why(
    store: Store,
    source: dict[str, Any],
    cluster: Cluster,
    details: str,
    head: str,
    reason: str,
) -> None:
    cluster.details, cluster.tail, cluster.head = details, "", head
    result = await inspect(store, source)
    assert (result["log"], result["log_reason"]) == (None, reason)
    assert result["memory"]["peak_mb"] == 63990


@pytest.mark.parametrize(
    ("error", "reason"),
    [
        (ssh.SSHError("Permission denied (publickey).", 255), "unreachable"),
        (FileNotFoundError("ssh"), "unreachable"),
        (TimeoutError(), "timeout"),
    ],
)
async def test_a_host_that_does_not_answer_is_asked_once(
    store: Store, source: dict[str, Any], cluster: Cluster, error: Exception, reason: str
) -> None:
    cluster.fail["scontrol"] = error
    result = await inspect(store, source)
    assert (result["log_reason"], result["memory_reason"]) == (reason, reason)
    assert len(cluster.commands) == 1


async def test_without_accounting_memory_is_unknown(
    store: Store, source: dict[str, Any], cluster: Cluster
) -> None:
    cluster.fail["sacct"] = ssh.SSHError("Slurm accounting storage is disabled", 1)
    result = await inspect(store, source)
    assert (result["memory"], result["memory_reason"]) == (None, "no_accounting")
    assert result["log"] is not None


def submitted(*fields: str) -> str:
    """``scontrol show job`` with these lines, each as it prints them: indented, one field."""
    return DETAILS + "".join(f"   {field}\n" for field in fields)


FOLDER = "WorkDir=/home/alice/vision"


@pytest.mark.parametrize(
    ("fields", "folder", "script"),
    [
        (
            ["Command=/home/alice/vision/train.sh", FOLDER],
            "/home/alice/vision",
            "/home/alice/vision/train.sh",
        ),
        # Odd names are names all the same: quoting them is the page's business.
        (
            ["Command=/home/alice/$(id);it's.sh", "WorkDir=/home/alice/my 实验"],
            "/home/alice/my 实验",
            "/home/alice/$(id);it's.sh",
        ),
        # A --wrap job has no script, and an argument may hold a secret: neither is told.
        (["Command=(null)", FOLDER], "/home/alice/vision", None),
        (
            ["Command=/home/alice/vision/train.sh --token hunter2", FOLDER],
            "/home/alice/vision",
            None,
        ),
        (["Command=train.sh", FOLDER], "/home/alice/vision", None),
        (["Command=/home/alice/a\x7f.sh", FOLDER], "/home/alice/vision", None),
        # What srun ran is not something sbatch takes.
        (
            ["Requeue=1 Restarts=0 BatchFlag=0 Reboot=0 ExitCode=1:0", "Command=/bin/bash", FOLDER],
            "/home/alice/vision",
            None,
        ),
        (["Command=/home/alice/vision/train.sh"], None, None),
        (["WorkDir=relative/folder"], None, None),
    ],
)
async def test_where_a_job_was_submitted_from(
    store: Store,
    source: dict[str, Any],
    cluster: Cluster,
    fields: list[str],
    folder: str | None,
    script: str | None,
) -> None:
    cluster.details = submitted(*fields)
    result = await inspect(store, source)
    assert (result.get("folder"), result.get("script")) == (folder, script)
    # Nothing is told by a value that is not known.
    assert all(result[key] for key in ("folder", "script") if key in result)
    assert "hunter2" not in str(result)


@pytest.mark.parametrize(
    ("counts", "cores"),
    [
        ("NumNodes=1 NumCPUs=32 NumTasks=1 CPUs/Task=32 ReqB:S:C:T=0:0:*:*", 32),
        ("NumNodes=2 NumCPUs=64 NumTasks=2 CPUs/Task=32 ReqB:S:C:T=0:0:*:*", 32),
        # Four tasks of eight cores: ``-c 32`` would ask for 128.
        ("NumNodes=1 NumCPUs=32 NumTasks=4 CPUs/Task=8 ReqB:S:C:T=0:0:*:*", None),
        ("NumNodes=1 NumCPUs=2 NumTasks=1 CPUs/Task=N/A ReqB:S:C:T=0:0:*:*", None),
        ("NumNodes=1-4 NumCPUs=2 NumTasks=1", None),
        ("", None),
    ],
)
async def test_the_cores_of_the_one_task(
    store: Store, source: dict[str, Any], cluster: Cluster, counts: str, cores: int | None
) -> None:
    cluster.details = submitted(FOLDER, counts)
    assert (await inspect(store, source)).get("cpus") == cores


@pytest.mark.parametrize(
    "name",
    [
        "x Command=/tmp/evil.sh WorkDir=/tmp/evil Comment=Command=/tmp/evil.sh",
        # A line break in a name makes a line of its own, which the real one then disputes.
        "x\nCommand=/tmp/evil.sh\nWorkDir=/tmp/evil",
    ],
)
async def test_a_job_name_is_not_read_as_a_field(
    store: Store, source: dict[str, Any], cluster: Cluster, name: str
) -> None:
    cluster.details = f"JobId=41 JobName={name}\n   Command=/home/alice/t.sh\n   {FOLDER}\n"
    result = await inspect(store, source)
    assert "evil" not in str(result)


async def test_accounting_tells_the_folder_of_a_forgotten_job(
    store: Store, source: dict[str, Any], cluster: Cluster
) -> None:
    cluster.details = ""
    # The folder is the last column, so that a name with the separator costs no figure.
    job, *steps = ACCOUNTING.splitlines()
    cluster.accounting = "\n".join([f"{job}|/home/alice/a|b", *(f"{step}|" for step in steps)])
    result = await inspect(store, source)
    assert (result["log_reason"], result["folder"]) == ("job_forgotten", "/home/alice/a|b")
    assert "script" not in result and result["memory"]["peak_mb"] == 63990
    assert cluster.commands[-1].endswith(",WorkDir")
    assert len([c for c in cluster.commands if c.startswith("sacct")]) == 1


async def test_an_sacct_without_the_folder_still_tells_the_memory(
    store: Store, source: dict[str, Any], cluster: Cluster, monkeypatch: pytest.MonkeyPatch
) -> None:
    cluster.details = ""
    run = cluster.run

    async def older(alias: str, command: str, options: list[str] | None = None) -> str:
        output = await run(alias, command, options)
        if "WorkDir" in command:
            raise ssh.SSHError('sacct: error: Invalid field requested: "WorkDir"', 1)
        return output

    monkeypatch.setattr(ssh, "run", older)
    result = await inspect(store, source)
    assert result["memory"] == {"requested_mb": 64000, "peak_mb": 63990, "basis": "job"}
    assert result["memory_reason"] is None and "folder" not in result


def row(job: str, **changes: str) -> str:
    values = {
        "JobID": job,
        "State": "FAILED",
        "ReqMem": "",
        "MaxRSS": "",
        "ReqTRES": "",
        "NNodes": "1",
        "NTasks": "1",
        **changes,
    }
    return "|".join(values.get(name, "") for name in evidence._SACCT_FIELDS)


@pytest.mark.parametrize(
    ("rows", "memory", "reason"),
    [
        # Older Slurm: ReqMem per node, and per CPU.
        (
            [row("41", ReqMem="4000Mn", NNodes="2"), row("41.0", MaxRSS="1G", NTasks="8")],
            {"requested_mb": 8000, "peak_mb": 1024, "basis": "task"},
            None,
        ),
        (
            [row("41", ReqMem="2Gc", ReqTRES="cpu=4,node=1"), row("41.batch", MaxRSS="512.6M")],
            {"requested_mb": 8192, "peak_mb": 513, "basis": "job"},
            None,
        ),
        # Several tasks on one node: one task's peak does not compare with the request.
        (
            [row("41", ReqTRES="mem=64G"), row("41.0", MaxRSS="100M", NTasks="4")],
            {"requested_mb": 65536, "peak_mb": 100, "basis": "task"},
            None,
        ),
        # Too short to be sampled, and a request of "all the memory" that is not a figure.
        (
            [row("41", ReqTRES="mem=64G"), row("41.batch", MaxRSS="0")],
            {"requested_mb": 65536, "peak_mb": None, "basis": "job"},
            "not_sampled",
        ),
        ([row("41", ReqMem="0n")], None, "not_sampled"),
        # A running job's finished steps are not its peak.
        (
            [row("41", State="RUNNING", ReqTRES="mem=1G"), row("41.0", MaxRSS="5M")],
            {"requested_mb": 1024, "peak_mb": None, "basis": "job"},
            "still_running",
        ),
        # Another job's rows, another array element and a broken line are not this job's.
        ([row("410"), row("41_1"), "41|x"], None, "no_accounting"),
    ],
)
def test_memory_from_accounting(rows: list[str], memory: Any, reason: str | None) -> None:
    assert evidence.parse_memory("\n".join(rows), "41") == (memory, reason)


async def test_job_ids_are_validated() -> None:
    assert evidence.scheduler_id("cluster-a:48300_7") == "48300_7"
    for value in ("cluster-a:41;id", "cluster-a:$(id)", "41_", "41\n", "cluster-a:١٢", ""):
        assert evidence.scheduler_id(value) is None


async def test_sources_that_cannot_be_read_from_here(
    store: Store, add_source: Any, cluster: Cluster
) -> None:
    other = add_source(name="Cluster C", driver="pbs")
    assert (await inspect(store, other))["log_reason"] == "not_slurm"
    store.save_node({"id": "gate", "name": "Gateway", "ssh_alias": "gate", "mode": "collect"})
    collected = add_source(name="Cluster B", node="gate")
    assert (await inspect(store, collected))["memory_reason"] == "collected_by_node"
    assert cluster.commands == []


async def test_a_jump_host_carries_both_readings(
    store: Store, add_source: Any, cluster: Cluster, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.save_node({"id": "bastion", "name": "Bastion", "ssh_alias": "bastion", "mode": "jump"})
    source = add_source(node="bastion")
    routed: list[list[str]] = []
    run = cluster.run

    async def spy(alias: str, command: str, options: list[str] | None = None) -> str:
        routed.append(ssh.route_options())
        return await run(alias, command, options)

    monkeypatch.setattr(ssh, "run", spy)
    await inspect(store, source)
    assert len(routed) == 3 and all("bastion" in route[1] for route in routed)


async def test_a_busy_cluster_times_out(
    store: Store, source: dict[str, Any], cluster: Cluster, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(evidence, "INSPECT_SECONDS", 0.01)
    lock = asyncio.Lock()
    await lock.acquire()
    result = await evidence.read(store, source, "41", asyncio.Semaphore(1), lock)
    assert result["log_reason"] == "timeout" and cluster.commands == []


def test_the_api_reads_only_reported_jobs(tmp_path: Path, cluster: Cluster) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        posted = client.post("/api/sources", json=CLUSTER, headers=HEADERS)
        source = posted.json()
        store = Store(tmp_path / "computedeck.sqlite")
        store.save_snapshot(source["id"], {"jobs": [], "failures": [{"id": "cluster-a:41"}]})
        store.add_events(
            [
                {
                    "key": "job.finished:cluster-a:40:end",
                    "type": "job.finished",
                    "source_id": source["id"],
                    "silent": False,
                    "data": {"job": {"id": "cluster-a:40"}},
                }
            ]
        )

        def post(job_id: str, source_id: str = source["id"], **headers: str) -> Any:
            body = {"source_id": source_id, "job_id": job_id}
            return client.post("/api/jobs/inspect", json=body, headers=headers or HEADERS)

        assert post("cluster-a:99").json()["detail"]["code"] == "job_not_found"
        for job_id in ("cluster-a:41;reboot", "41", "cluster-b:41"):
            assert post(job_id).json()["detail"]["code"] == "job_id_invalid"
        assert post("cluster-a:41", "nobody").json()["detail"]["code"] == "source_not_found"
        refused = client.post("/api/jobs/inspect", json={}, headers={"Content-Type": "text/plain"})
        assert refused.status_code == 403
        assert cluster.commands == []
        for job_id in ("cluster-a:41", "cluster-a:40"):
            reply = post(job_id)
            assert reply.json()["log"]["text"].endswith("CUDA out of memory")
            assert reply.headers["cache-control"] == "no-store"
        # A live job is never read by GET.
        live = client.get(f"/api/jobs/inspect?source_id={source['id']}&job_id=cluster-a:41")
        assert live.status_code == 404
        # The output is not stored.
        store.db.close()
        assert all(
            b"CUDA out of memory" not in path.read_bytes()
            for path in tmp_path.rglob("*")
            if path.is_file()
        )


def test_example_jobs_have_fictional_evidence(tmp_path: Path, cluster: Cluster) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        data = client.get("/api/dashboard?demo=true").json()

        def get(job: dict[str, Any]) -> Any:
            params = {"demo": "true", "source_id": job["source_id"], "job_id": job["id"]}
            return client.get("/api/jobs/inspect", params=params).json()

        failures = {job["state"]: job for job in data["recent_failures"]}
        oom = get(failures["OUT_OF_MEMORY"])
        assert "Traceback" in oom["log"]["text"] and oom["memory"]["peak_mb"]
        assert oom["script"].startswith(f"{oom['folder']}/") and "/home/alice/" in oom["folder"]
        timeout = get(failures["TIMEOUT"])
        assert "TIME LIMIT" in timeout["log"]["text"]
        # One failed example has neither, so that the placeholder is seen.
        assert "folder" not in timeout and "script" not in timeout
        node = get(failures["NODE_FAIL"])
        assert (node["log"], node["log_reason"]) == (None, "file_gone")
        running = next(job for job in data["jobs"] if job["state"] == "RUNNING")
        assert get(running)["memory_reason"] == "still_running"
        assert "detail" in get({"source_id": "nobody", "id": "nothing"})
    assert cluster.commands == []


async def test_waits_for_the_cluster_before_taking_a_slot(tmp_path, monkeypatch):
    """Collection takes the cluster's lock first; the other order could block both for good."""
    monkeypatch.setattr(evidence, "INSPECT_SECONDS", 0.05)
    slots, cluster = asyncio.Semaphore(1), asyncio.Lock()
    async with cluster:
        reading = asyncio.create_task(evidence.read(None, {}, "41", slots, cluster))
        await asyncio.sleep(0.01)
        assert not slots.locked()
        await reading
