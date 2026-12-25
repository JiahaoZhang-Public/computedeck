"""Finding what the hosts of ~/.ssh/config are, and adding them. No real ssh ever runs."""

import json
import logging
import subprocess
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from computedeck import discovery, setup_cli
from computedeck.app import create_app
from computedeck.cli import main
from computedeck.drivers import ssh
from computedeck.store import Store

HEADERS = {"Origin": "http://127.0.0.1:8710", "X-ComputeDeck": "1"}
SLURM = (
    "Welcome to the login node\n"
    "computedeck:slurm \n"
    "computedeck:conf ClusterName             = orion\n"
    "computedeck:conf SlurmctldHost[0]        = ctl1(192.0.2.1)\n"
    "computedeck:done \n"
)


def answer(*facts: str) -> str:
    return "".join(f"computedeck:{fact}\n" for fact in (*facts, "done "))


@pytest.fixture
def hosts(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Alias -> what the host prints, or the exception its connection raises."""
    answers: dict[str, Any] = {}

    async def config(alias: str, options: list[str]) -> dict[str, str]:
        return {"user": "alice"}

    async def run(alias: str, command: str, options: list[str] | None = None) -> str:
        assert command == discovery.COMMAND
        result = answers[alias]
        if isinstance(result, BaseException):
            raise result
        return str(result)

    monkeypatch.setattr(discovery, "ssh_config", config)
    monkeypatch.setattr(ssh, "run", run)
    return answers


def configure(*aliases: str) -> None:
    ssh_dir = Path.home() / ".ssh"
    ssh_dir.mkdir(exist_ok=True)
    (ssh_dir / "config").write_text("".join(f"Host {alias}\n" for alias in aliases))


def look(client: TestClient, *aliases: str) -> dict[str, dict[str, Any]]:
    reply = client.post("/api/discover", json={"aliases": list(aliases)}, headers=HEADERS)
    assert reply.status_code == 200, reply.text
    lines = [json.loads(line) for line in reply.text.splitlines()]
    assert lines[-1]["done"] is True
    # One line a host, then the closing one.
    assert [len(line["rows"]) for line in lines] == [*range(1, len(lines)), len(lines) - 1]
    return {row["alias"]: row for row in lines[-1]["rows"]}


@pytest.mark.parametrize(
    ("output", "expected"),
    [
        (SLURM, {"driver": "slurm", "name": "orion", "username": "alice"}),
        (answer("pbs "), {"driver": "pbs", "name": "box"}),
        (answer("lsf ", "cluster vega"), {"driver": "lsf", "name": "vega"}),
        (
            answer("nvidia ", "gpu NVIDIA RTX 4090", "gpu NVIDIA RTX 4090", "python "),
            {"driver": "ssh", "username": "", "gpus": [{"name": "NVIDIA RTX 4090", "count": 2}]},
        ),
        (answer("rocm ", "gpu Instinct MI250X", "python "), {"driver": "ssh"}),
        (answer("nvidia ", "gpu A100"), {"driver": None, "needs_python": True}),
        (
            answer("python ", "context lab/dev", "namespace ml"),
            {"driver": "kubernetes", "username": "ml", "options": {"context": "lab/dev"}},
        ),
        (answer("context lab"), {"driver": "kubernetes", "username": "default"}),
        (answer("python "), {"driver": None, "status": "nothing"}),
    ],
)
def test_each_kind_of_host(output: str, expected: dict[str, Any]) -> None:
    proposal = discovery.parse("box", "alice", output)
    assert {key: proposal[key] for key in expected} == expected


@pytest.mark.parametrize(
    "cluster", ['orion" rm -rf', "x" * 10_000, "\x1b[31mred", "-leading", "cluster", ""]
)
def test_an_unusable_cluster_name_falls_back_to_the_alias(cluster: str) -> None:
    output = answer("slurm ", f"conf ClusterName = {cluster}")
    assert discovery.parse("box", "alice", output)["name"] == "box"


def test_hostile_output_keeps_only_narrow_values() -> None:
    proposal = discovery.parse(
        "box",
        "alice",
        answer(
            "nvidia ",
            "gpu \x1b]0;title\x07",
            "gpu " + "y" * 10_000,
            "gpu <img src=x>",
            "python ",
            "context $(reboot)",
        ),
    )
    assert proposal["gpus"] == []
    assert discovery.parse("box", "alice", answer("context a b;c"))["driver"] is None
    # A banner or a forced command that never runs the script is not a finding.
    assert discovery.parse("box", "alice", "Hi there!\n")["status"] == "failed"


@pytest.mark.parametrize(
    ("error", "cause"),
    [
        (ssh.SSHError("alice@box: Permission denied (publickey).", 255), "authentication"),
        (TimeoutError(), "timeout"),
        (ssh.SSHError("ssh: Could not resolve hostname box", 255), "network"),
        (ssh.SSHError("Host key verification failed.", 255), "host_key"),
        (ssh.SSHError("Invalid command: \x1b[2J", 1), "unknown"),
    ],
)
async def test_a_failed_connection_is_classified(
    hosts: dict[str, Any], error: Exception, cause: str
) -> None:
    hosts["box"] = error
    proposal = await discovery.probe("box")
    assert (proposal["status"], proposal["cause"], proposal["driver"]) == ("failed", cause, None)
    assert proposal["advice"]["en"] and proposal["advice"]["zh-CN"]
    assert proposal["detail"].isprintable()


@pytest.mark.parametrize(
    ("commands", "expected"),
    [
        (
            {
                "squeue": "",
                "scontrol": 'echo "ClusterName             = orion"; echo "Other = 1"',
            },
            {"driver": "slurm", "cluster_name": "orion"},
        ),
        ({"qstat": "", "pbsnodes": ""}, {"driver": "pbs"}),
        (
            {"bjobs": "", "bhosts": "", "lsid": 'echo "My cluster name is vega"'},
            {"driver": "lsf", "cluster_name": "vega"},
        ),
        (
            {"rocm-smi": r'printf "GPU[0]\t\t: Card series: \t\tMI250X\n"', "python3": ""},
            {"driver": "ssh", "gpus": [{"name": "MI250X", "count": 1}]},
        ),
        (
            {
                "kubectl": 'case "$2" in current-context) echo lab;; view) printf ml;; esac',
                "python3": "",
            },
            {"driver": "kubernetes", "context": "lab", "username": "ml"},
        ),
    ],
)
def test_the_remote_command_runs_in_sh(
    tmp_path: Path, commands: dict[str, str], expected: dict[str, Any]
) -> None:
    for name, body in commands.items():
        script = tmp_path / name
        script.write_text(f"#!/bin/sh\n{body}\n")
        script.chmod(0o755)
    output = subprocess.run(
        ["/bin/sh", "-c", discovery.COMMAND],
        env={"PATH": f"{tmp_path}:/usr/bin:/bin"},
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    assert "\n" not in discovery.COMMAND
    proposal = discovery.parse("box", "alice", output)
    assert {key: proposal[key] for key in expected} == expected


def test_git_servers_are_marked_and_last() -> None:
    configure("github.com", "cluster-a", "git.example.org", "digits", "work")
    (Path.home() / ".ssh/config").write_text(
        (Path.home() / ".ssh/config").read_text() + "Host code\n  User git\n"
    )
    listed = discovery.hosts(Path.home() / ".ssh")
    assert [host["alias"] for host in listed if not host["code_host"]] == [
        "cluster-a",
        "digits",
        "work",
    ]
    assert [host["code_host"] for host in listed] == [False] * 3 + [True] * 3


def test_looking_saves_nothing_and_repeats_no_credential(
    tmp_path: Path,
    hosts: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    for name in ("RUNPOD_API_KEY", "VAST_API_KEY", "LAMBDA_API_KEY", "GPUHUB_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("RUNPOD_API_KEY", "secret-value-123")
    caplog.set_level(logging.DEBUG)
    configure("cluster-a", "box")
    hosts.update({"cluster-a": SLURM, "box": answer("python ")})
    with TestClient(create_app(tmp_path / "data", polling=False, plugins=[])) as client:
        choices = client.get("/api/discover")
        assert choices.json()["cloud"] == [
            {"driver": "runpod", "name": "RunPod", "credential": "env:RUNPOD_API_KEY"}
        ]
        assert [host["alias"] for host in choices.json()["hosts"]] == ["box", "cluster-a"]
        found = look(client, "cluster-a", "box", "cluster-a")
        assert found["cluster-a"]["driver"] == "slurm"
        assert found["box"]["status"] == "nothing"
        assert client.get("/api/dashboard").json()["sources"] == []
        assert client.get("/api/events").json() == []
        assert "secret-value-123" not in choices.text + json.dumps(found) + caplog.text


@pytest.mark.parametrize("alias", ["-oProxyCommand=id", "a;id", "a b", "$(id)", "", "a\nb"])
def test_an_alias_that_is_not_one_word_is_refused(
    tmp_path: Path, hosts: dict[str, Any], alias: str
) -> None:
    with TestClient(create_app(tmp_path / "data", polling=False, plugins=[])) as client:
        reply = client.post("/api/discover", json={"aliases": [alias]}, headers=HEADERS)
        assert reply.status_code == 422


def test_looking_is_protected_like_other_writes_and_bounded(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "data", polling=False, plugins=[])) as client:
        assert client.post("/api/discover", json={"aliases": ["a"]}).status_code == 403
        assert client.post("/api/sources/bulk", json={"sources": [{}]}).status_code == 403
        many = [f"h{n}" for n in range(discovery.MAX_ALIASES + 1)]
        reply = client.post("/api/discover", json={"aliases": many}, headers=HEADERS)
        assert reply.status_code == 422
        assert client.get("/api/discover?demo=true").json()["hosts"]


def test_duplicates_and_logins_of_one_cluster(tmp_path: Path, hosts: dict[str, Any]) -> None:
    other = SLURM.replace("ctl1(192.0.2.1)", "ctl9(192.0.2.9)")
    hosts.update({"cluster-a": SLURM, "cluster-a-login": SLURM, "elsewhere": other})
    with TestClient(create_app(tmp_path / "data", polling=False, plugins=[])) as client:
        found = look(client, "cluster-a", "cluster-a-login", "elsewhere")
        one, two = found["cluster-a"], found["cluster-a-login"]
        # The same login twice is offered once; another controller is another cluster.
        assert sorted([one["same_as"] is None, two["same_as"] is None]) == [False, True]
        assert found["elsewhere"]["same_as"] is None
        client.post(
            "/api/sources",
            headers=HEADERS,
            json={"name": "Orion", "driver": "slurm", "username": "bob", "ssh_alias": "bob-orion"},
        )
        hosts["bob-orion"] = SLURM
        again = look(client, "bob-orion", "cluster-a")
        assert again["bob-orion"]["exists"] is True
        # Another login of a cluster there already is joins it under its name.
        assert again["cluster-a"]["exists"] is False
        assert (again["cluster-a"]["name"], again["cluster-a"]["cluster_id"]) == ("Orion", "orion")
        # The same user through another alias may be another cluster of that name: it is named
        # after the login it matches, never called added.
        client.post(
            "/api/sources",
            headers=HEADERS,
            json={"name": "Orion", "driver": "slurm", "username": "alice", "ssh_alias": "first"},
        )
        matched = look(client, "cluster-a")["cluster-a"]
        assert (matched["exists"], matched["same_as"]) == (False, "first")


def test_adding_many_reports_the_bad_entry(tmp_path: Path) -> None:
    def entry(username: str, **changes: Any) -> dict[str, Any]:
        return {
            "name": "orion",
            "driver": "slurm",
            "username": username,
            "ssh_alias": "cluster-a",
            **changes,
        }

    with TestClient(create_app(tmp_path / "data", polling=False, plugins=[])) as client:
        reply = client.post(
            "/api/sources/bulk",
            headers=HEADERS,
            json={
                "sources": [
                    entry("alice"),
                    entry("alice"),
                    entry("carol", ssh_alias="a;b"),
                    entry("dave", ssh_alias=""),
                    entry("bob"),
                ]
            },
        ).json()
        assert [source["id"] for source in reply["created"]] == ["orion-alice", "orion-bob"]
        assert {source["cluster_id"] for source in reply["created"]} == {"orion"}
        assert [(row["index"], row["error"]["code"]) for row in reply["failed"]] == [
            (1, "source_exists"),
            (2, "invalid_source"),
            (3, "cluster_connection_required"),
        ]
        assert reply["failed"][1]["error"]["fields"] == "ssh_alias"
        assert len(client.get("/api/dashboard").json()["sources"]) == 2
    store = Store(tmp_path / "data" / "computedeck.sqlite")
    assert [event["type"] for event in store.recent_events(include_changes=True)] == [
        "change.source"
    ] * 2
    store.db.close()


def saved(tmp_path: Path) -> list[str]:
    database = tmp_path / "cli" / "computedeck.sqlite"
    if not database.exists():
        return []
    store = Store(database)
    try:
        return [source["id"] for source in store.sources()]
    finally:
        store.db.close()


def run_setup(tmp_path: Path, *args: str) -> int:
    return main(["--data-dir", str(tmp_path / "cli"), "setup", *args])


def test_setup_prints_and_adds(
    tmp_path: Path,
    hosts: dict[str, Any],
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    configure("cluster-a", "box", "github.com", "down")
    hosts.update(
        {
            "cluster-a": SLURM,
            "box": answer("nvidia ", "gpu RTX 4090", "python "),
            "down": TimeoutError(),
        }
    )
    assert run_setup(tmp_path, "--json") == 0
    listed = json.loads(capsys.readouterr().out)
    assert [row["alias"] for row in listed] == ["box", "cluster-a", "down"]
    assert saved(tmp_path) == []
    # Without a terminal and without --yes nothing is asked and nothing is added.
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert run_setup(tmp_path) == 2
    assert run_setup(tmp_path, "cluster-a") == 1
    assert saved(tmp_path) == []
    capsys.readouterr()
    assert run_setup(tmp_path, "--yes") == 0
    out = capsys.readouterr().out
    assert "cluster-a: Slurm · orion · alice" in out
    assert "box: GPU machine · 1 x RTX 4090" in out
    assert "down: failed: The check timed out" in out
    assert saved(tmp_path) == ["box-ssh", "orion-alice"]
    assert run_setup(tmp_path, "cluster-a", "--yes") == 0
    assert "already added" in capsys.readouterr().out


def test_setup_asks_which_hosts_and_once_before_adding(
    tmp_path: Path, hosts: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    configure("box", "cluster-a")
    hosts.update({"cluster-a": SLURM, "box": answer("pbs ")})
    replies = iter(["2", "n", "all", "y"])
    monkeypatch.setattr("sys.stdin.isatty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda prompt: next(replies))
    assert run_setup(tmp_path) == 0
    assert saved(tmp_path) == []
    assert run_setup(tmp_path) == 0
    assert saved(tmp_path) == ["box-alice", "orion-alice"]


def test_setup_refuses_an_unknown_choice_and_alias(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    configure("box")
    monkeypatch.setattr("sys.stdin.isatty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda prompt: "7")
    assert run_setup(tmp_path) == 2
    assert run_setup(tmp_path, "a;b") == 2
    assert setup_cli.describe(discovery._proposal("box")) == "no scheduler or GPU found"
