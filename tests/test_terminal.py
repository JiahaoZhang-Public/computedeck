"""``status``, ``jobs``, ``gpus`` and ``wait``: the stored collection in a terminal."""

import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from computedeck import cli, config, terminal
from computedeck.store import Store, now

AddSource = Callable[..., dict[str, Any]]
Run = Callable[..., tuple[int, str, str]]


@pytest.fixture
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    """The database of a running service, where the commands look for it."""
    monkeypatch.setenv("COMPUTEDECK_DATA_DIR", str(tmp_path / "data"))
    value = Store(tmp_path / "data" / "computedeck.sqlite")
    value.record_heartbeat(now())
    return value


@pytest.fixture
def run(capsys: pytest.CaptureFixture[str]) -> Run:
    def call(*args: str) -> tuple[int, str, str]:
        code = cli.main(list(args))
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return call


def job(source: dict[str, Any], job_id: str, state: str = "RUNNING", **changes: Any) -> Any:
    array = job_id.split("_")[0] if "_" in job_id else None
    return {
        "id": f"{source['cluster_id']}:{job_id}",
        "source_id": source["id"],
        "cluster_id": source["cluster_id"],
        "name": "train",
        "state": state,
        "user": source["username"],
        "gpu_count": 2,
        "gpu_type": "H100",
        "array_id": array,
        "observed_at": now(),
        **changes,
    }


def save_jobs(store: Store, source: dict[str, Any], *jobs: dict[str, Any], **parts: Any) -> None:
    store.save_snapshot(
        source["id"],
        {
            "jobs": list(jobs),
            "nodes": [],
            "instances": [],
            "failures": [],
            "lifecycle_pending": [],
            **parts,
        },
    )


def finish(store: Store, item: dict[str, Any], outcome: str) -> None:
    store.add_events(
        [
            {
                "key": f"job.finished:{item['id']}:{outcome}:{now()}",
                "type": "job.finished",
                "at": now(),
                "source_id": item["source_id"],
                "data": {"cluster_id": item["cluster_id"], "job": item, "outcome": outcome},
            }
        ]
    )


# ---- Reading ----


@pytest.mark.parametrize("command", ["status", "jobs", "gpus"])
def test_without_a_database_a_command_says_how_to_start(command: str, run: Run) -> None:
    code, out, err = run(command)
    assert (code, out) == (1, "")
    assert "computedeck serve --open" in err
    assert "--example" in err


@pytest.mark.parametrize("command", ["status", "jobs", "gpus"])
def test_a_command_never_writes(
    command: str, store: Store, add_source: AddSource, run: Run
) -> None:
    save_jobs(store, add_source(), job(store.sources()[0], "1"))
    before = "\n".join(store.db.iterdump())
    assert run(command)[0] == 0
    assert "\n".join(store.db.iterdump()) == before


def test_status_counts_jobs_and_names_problems(
    store: Store, add_source: AddSource, run: Run
) -> None:
    good, bad = add_source("Cluster A"), add_source("Cluster B", "bob")
    save_jobs(store, good, job(good, "1"), job(good, "2", "PENDING"))
    bad.update(status="error", error={"code": "ssh_timeout"})
    store.save_source(bad)
    code, out, err = run("status")
    assert (code, err) == (0, "")
    # Cluster B's jobs are unknown, so every total is a lower bound.
    assert out.splitlines()[0] == (
        "2+ GPUs in use   2+ GPUs queued   1+ running jobs   1+ queued jobs"
    )
    assert "Cluster B" in out
    assert "Cluster B · bob: not connected" in out

    data = json.loads(run("status", "--json")[1])
    assert data["gpus_in_use"] is None
    assert data["gpus_in_use_known"] == 2
    assert data["service_running"] is True
    assert [(item["name"], item["state"]) for item in data["clusters"]] == [
        ("Cluster A", "ok"),
        ("Cluster B", "error"),
    ]


@pytest.mark.parametrize(
    ("driver", "error", "words", "color"),
    [
        ("slurm", {"code": "ssh_timeout"}, "not connected", "red"),
        ("slurm", {"code": "collection_interrupted"}, "interrupted", "yellow"),
        ("runpod", {"code": "http_status", "status": 429}, "limiting requests", "yellow"),
        ("runpod", {"code": "http_status", "status": 503}, "failing on its side", "yellow"),
    ],
)
def test_a_failed_connection_has_the_name_and_colour_it_has_in_the_app(
    driver: str,
    error: dict[str, Any],
    words: str,
    color: str,
    add_source: AddSource,
    run: Run,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    add_source("Source A", driver=driver, status="error", error=error)
    monkeypatch.setattr(terminal, "paint", lambda text, color: f"<{color}>{text}")
    out = run("status")[1]
    assert f"<{color}>●" in out
    assert f": {words}" in out


def test_status_without_sources_says_so(store: Store, run: Run) -> None:
    assert run("status")[1] == "No sources yet. Add one: computedeck serve --open\n"


@pytest.mark.parametrize("command", ["status", "jobs", "gpus"])
def test_a_stopped_service_is_named_before_old_figures(
    command: str, store: Store, add_source: AddSource, run: Run
) -> None:
    save_jobs(store, add_source(), job(store.sources()[0], "1"))
    past = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
    store._set_meta("service:alive_at", past)
    store.db.commit()
    assert "The service is not running (last seen 2 h 0 min ago)" in run(command)[2]
    # A script gets the same fact as data, not as text mixed into its JSON.
    assert run("status", "--json")[2] == ""
    assert json.loads(run("status", "--json")[1])["service_running"] is False


def test_jobs_filter_fold_arrays_and_show_why(
    store: Store, add_source: AddSource, run: Run
) -> None:
    source = add_source()
    save_jobs(
        store,
        source,
        job(source, "10", node="gpu-01", elapsed="01:00:00"),
        job(source, "11", "PENDING", name="queued", reason="Priority"),
        *(job(source, f"20_{index}", name="sweep") for index in range(3)),
    )
    out = run("jobs")[1]
    assert "gpu-01" in out
    assert "Priority" in out
    assert "sweep (3 jobs, 3 running)" in out
    assert out.count("sweep") == 1
    assert len(json.loads(run("jobs", "--json")[1])) == 5
    assert [row["id"] for row in json.loads(run("jobs", "--state", "pending", "--json")[1])] == [
        "11"
    ]
    assert [row["id"] for row in json.loads(run("jobs", "GPU-01", "--json")[1])] == ["10"]
    assert run("jobs", "absent")[1] == "No matching jobs.\n"


def test_failed_jobs_show_the_signal_or_exit_status(
    store: Store, add_source: AddSource, run: Run
) -> None:
    source = add_source()
    ended = datetime.now(UTC).replace(tzinfo=None).isoformat()
    rows = [
        job(source, "1", "FAILED", end=ended, exit_code="0:9", exit_status=0, exit_signal=9),
        job(source, "2", "FAILED", end=ended, exit_code="3:0", exit_status=3, exit_signal=0),
        job(source, "3", "TIMEOUT", end=ended, exit_code="0:0", exit_status=0, exit_signal=0),
    ]
    source["capabilities"] = ["jobs", "history"]
    store.save_source(source)
    save_jobs(store, source, failures=rows)
    lines = {line.split()[0]: line for line in run("jobs", "--state", "failed")[1].splitlines()}
    assert "signal 9" in lines["1"]
    assert "exit 3" in lines["2"]
    assert "exit" not in lines["3"]
    assert "timeout" in lines["3"]


def test_a_login_without_a_current_list_is_named(
    store: Store, add_source: AddSource, run: Run
) -> None:
    source = add_source()
    old = (datetime.now(UTC) - timedelta(days=1)).isoformat()
    save_jobs(store, source, job(source, "1"))
    source.update(last_success=old)
    store.save_source(source)
    _, out, err = run("jobs")
    assert "running (last known)" in out
    assert "Not counted, because their job list is not current: Cluster A · alice" in err


def test_remote_text_cannot_control_the_terminal(
    store: Store, add_source: AddSource, run: Run
) -> None:
    source = add_source()
    save_jobs(store, source, job(source, "1", name="a\x1b[2Jb\rc\nd", node="\x07node"))
    out = run("jobs")[1]
    assert "a�[2Jb�c�d" in out
    assert not any(ord(character) < 32 and character != "\n" for character in out)


def test_clusters_are_chosen_by_name_and_unknown_ones_are_refused(
    store: Store, add_source: AddSource, run: Run
) -> None:
    for name in ("Cluster A", "Cluster B"):
        source = add_source(name)
        save_jobs(store, source, job(source, "1"))
    assert [row["cluster"] for row in json.loads(run("jobs", "--cluster", "b", "--json")[1])] == [
        "Cluster B"
    ]
    code, out, err = run("jobs", "--cluster", "moon")
    assert (code, out) == (2, "")
    assert err == "No cluster matches 'moon'. Known: Cluster A, Cluster B\n"


def node(source: dict[str, Any], name: str, total: Any, used: Any, **changes: Any) -> Any:
    return {
        "id": f"{source['cluster_id']}:{name}",
        "source_id": source["id"],
        "cluster_id": source["cluster_id"],
        "name": name,
        "state": "MIXED",
        "partitions": ["gpu"],
        "gpu_type": "H100",
        "gpu_count": total,
        "gpu_allocated": used,
        "observed_at": now(),
        **changes,
    }


def test_gpus_count_only_what_is_known_to_be_free(
    store: Store, add_source: AddSource, run: Run
) -> None:
    source = add_source(capabilities=["jobs", "nodes"])
    save_jobs(
        store,
        source,
        nodes=[
            node(source, "n1", 8, 2),
            node(source, "n2", 8, None),
            node(source, "n3", 8, 0, state="DOWN"),
            # More in use than exist is a reading to doubt, not a full node.
            node(source, "n4", 8, 9),
        ],
    )
    (row,) = json.loads(run("gpus", "--json")[1])
    assert (row["free"], row["free_on_one_node"], row["usable"], row["partial"]) == (6, 6, 8, True)
    assert "6+" in run("gpus")[1]
    assert run("gpus", "--count", "6", "--model", "h100")[0] == 0
    # Seven may be free, but nothing collected says so.
    code, out, _ = run("gpus", "--count", "7")
    assert (code, out) == (1, "No place with 7 free GPUs in the last collection.\n")


def test_nodes_that_two_logins_see_count_once(
    store: Store, add_source: AddSource, run: Run
) -> None:
    for username in ("alice", "bob"):
        source = add_source("Cluster A", username, capabilities=["jobs", "nodes"])
        source["cluster_id"] = "cluster-a"
        store.save_source(source)
        save_jobs(store, source, nodes=[node(source, "n1", 8, 2)])
    (row,) = json.loads(run("gpus", "--json")[1])
    assert (row["free"], row["usable"], row["partial"]) == (6, 8, False)


def test_a_cluster_whose_nodes_were_never_read_is_not_empty(
    store: Store, add_source: AddSource, run: Run
) -> None:
    save_jobs(store, add_source())
    (row,) = json.loads(run("gpus", "--json")[1])
    assert (row["partial"], row["current"], row["usable"]) == (True, False, None)
    assert "not read" in run("gpus")[1]


def test_gpus_say_why_a_hand_added_machine_is_not_current(store: Store, run: Run) -> None:
    config.apply(
        store,
        '[[instance]]\nplatform = "Lab"\nid = "a"\nname = "lab-box"\nhost = "192.0.2.5"\n'
        "gpu_count = 4\n",
    )
    [added] = store.manual_instances()
    # Checked once by hand, long enough ago that it no longer holds.
    checked = {**added, "metrics_scope": "host_visible", "state": "unknown", "gpu_allocated": 1}
    store.save_instance(checked)
    (row,) = json.loads(run("gpus", "--json")[1])
    assert (row["current"], row["automatic_reading"]) == (False, False)
    assert "not read, automatic reading off" in run("gpus")[1]
    seen = {"state": "running", "observed_at": now(), "last_probe_attempt": now()}
    store.save_instance({**checked, **seen, "ssh_status": "reachable", "monitoring": True})
    (row,) = json.loads(run("gpus", "--json")[1])
    assert (row["free"], row["current"], row["automatic_reading"]) == (3, True, True)


def test_example_data_needs_no_database(run: Run, tmp_path: Path) -> None:
    for command in ("status", "jobs", "gpus"):
        code, out, err = run(command, "--example")
        assert code == 0
        assert "Cluster B" in out
        assert err.startswith("Example data.")
    assert not (tmp_path / "default-data").exists()


@pytest.mark.parametrize("value", ["0", "-1", "x", "1.5"])
def test_a_wrong_count_is_refused(value: str, run: Run) -> None:
    with pytest.raises(SystemExit):
        run("gpus", "--count", value)


def test_wide_characters_keep_columns_aligned() -> None:
    assert terminal.table(["A", "B"], [["任务", "1"], ["ab", "2"]]).splitlines() == [
        "A     B",
        "任务  1",
        "ab    2",
    ]


# ---- wait ----


class Clock:
    """Time for ``wait``: each pause runs the next step of the story."""

    def __init__(self, *steps: Callable[[], None]) -> None:
        self.steps = list(steps)
        self.time = 0.0

    def sleep(self, seconds: float) -> None:
        self.time += seconds
        if self.steps:
            self.steps.pop(0)()
        elif self.time > 3600:
            raise AssertionError("wait did not end")


def wait(clock: Clock, *args: str) -> int:
    parsed = cli.parser().parse_args(["wait", *args])
    return terminal.wait(parsed, sleep=clock.sleep, clock=lambda: clock.time)


@pytest.mark.parametrize(
    ("outcome", "code"),
    [("completed", 0), ("failed", 1), ("out_of_memory", 1), ("cancelled", 1), ("unknown", 3)],
)
def test_wait_returns_the_outcome(
    outcome: str,
    code: int,
    store: Store,
    add_source: AddSource,
    capsys: pytest.CaptureFixture[str],
) -> None:
    source = add_source()
    item = job(source, "7")
    save_jobs(store, source, item)

    def end() -> None:
        save_jobs(store, source)
        finish(store, item, outcome)

    # It leaves the list one collection before its outcome is known.
    clock = Clock(lambda: save_jobs(store, source, lifecycle_pending=[item]), end)
    assert wait(clock, "7") == code
    captured = capsys.readouterr()
    assert captured.out == f"7: {outcome.replace('_', ' ')}\n"
    assert captured.err == "Waiting for train (7) on Cluster A.\n"


def test_wait_reports_a_job_that_already_ended(
    store: Store, add_source: AddSource, run: Run
) -> None:
    source = add_source()
    save_jobs(store, source)
    finish(store, job(source, "7"), "failed")
    # A later attempt of the same job decides.
    finish(store, job(source, "7"), "completed")
    finish(store, job(source, "77"), "failed")
    assert run("wait", "7") == (0, "7: completed\n", "")


def test_wait_ignores_an_earlier_ending_of_a_running_job(
    store: Store, add_source: AddSource
) -> None:
    source = add_source()
    item = job(source, "7")
    finish(store, item, "node_fail")
    save_jobs(store, source, item)

    def end() -> None:
        save_jobs(store, source)
        finish(store, item, "completed")

    assert wait(Clock(end), "7") == 0


def test_wait_for_an_array_needs_every_element(
    store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    first, second = job(source, "20_1"), job(source, "20_2", "PENDING")
    save_jobs(store, source, first, second)

    def first_ends() -> None:
        save_jobs(store, source, second)
        finish(store, first, "completed")

    def second_ends() -> None:
        save_jobs(store, source)
        finish(store, second, "timeout")

    assert wait(Clock(first_ends, lambda: None, second_ends), "20", "--quiet") == 1
    assert capsys.readouterr().out == "20: 1 timeout, 1 completed\n"


def test_wait_looks_once_more_for_a_job_that_was_just_submitted(
    store: Store, add_source: AddSource
) -> None:
    source = add_source()
    save_jobs(store, source)
    item = job(source, "7", "PENDING")

    def end() -> None:
        save_jobs(store, source)
        finish(store, item, "completed")

    assert wait(Clock(lambda: save_jobs(store, source, item), end), "7") == 0


def test_wait_gives_up_on_a_job_no_cluster_lists(
    store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    save_jobs(store, source)

    def collect(status: str) -> None:
        source.update(status=status, last_attempt="2026-01-01T00:00:00+00:00")
        store.save_source(source)

    clock = Clock(lambda: collect("syncing"), lambda: collect("ready"))
    assert wait(clock, "7") == 2
    assert not clock.steps
    assert "No cluster lists job 7." in capsys.readouterr().err


def test_wait_does_not_hang_while_nothing_collects(
    store: Store, add_source: AddSource, run: Run
) -> None:
    save_jobs(store, add_source())
    store._set_meta("service:alive_at", "2026-01-01T00:00:00+00:00")
    store.db.commit()
    code, out, err = run("wait", "7")
    assert (code, out) == (2, "")
    assert "The service is not running" in err
    assert "Job 7 is not in the last collection." in err


def test_wait_stops_after_its_timeout(
    store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    save_jobs(store, source, job(source, "7"))
    clock = Clock()
    assert wait(clock, "7", "--timeout", "2") == 124
    assert clock.time == 120
    assert "Still not finished after 2 min." in capsys.readouterr().err


def test_wait_says_when_the_service_stops(
    store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    save_jobs(store, source, job(source, "7"))

    def stop() -> None:
        store._set_meta("service:alive_at", "2026-01-01T00:00:00+00:00")
        store.db.commit()

    assert wait(Clock(stop), "7", "--timeout", "1") == 124
    assert capsys.readouterr().err.count("The service stopped") == 1


def test_wait_ends_when_the_source_is_removed(store: Store, add_source: AddSource) -> None:
    source = add_source()
    save_jobs(store, source, job(source, "7"))
    assert wait(Clock(lambda: bool(store.delete_source(source["id"])) and None), "7") == 3


def test_wait_asks_which_cluster_when_two_have_the_id(
    store: Store, add_source: AddSource, run: Run
) -> None:
    sources = [add_source("Cluster A"), add_source("Cluster B")]
    for source in sources:
        save_jobs(store, source, job(source, "7"))
    code, _, err = run("wait", "7")
    assert code == 2
    assert "Job 7 exists on Cluster A, Cluster B. Choose one with --cluster." in err

    def end() -> None:
        save_jobs(store, sources[1])
        finish(store, job(sources[1], "7"), "completed")

    assert wait(Clock(end), "7", "--cluster", "Cluster B") == 0


@pytest.mark.parametrize("state", ["PENDING", "RUNNING"])
def test_wait_keeps_waiting_while_accounting_is_awaited(
    state: str, store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    item = job(source, "7", state)
    save_jobs(store, source, lifecycle_pending=[item])

    def end() -> None:
        save_jobs(store, source)
        finish(store, item, "completed")

    def collect() -> None:
        source.update(status="ready", last_attempt="2026-01-01T00:00:00+00:00")
        store.save_source(source)

    assert wait(Clock(collect, end), "7") == 0
    assert capsys.readouterr().out == "7: completed\n"


def test_wait_for_a_partly_ended_array_counts_every_element(
    store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    first, second = job(source, "20_1"), job(source, "20_2")
    finish(store, first, "failed")
    save_jobs(store, source, lifecycle_pending=[second])

    def end() -> None:
        save_jobs(store, source)
        finish(store, second, "completed")

    assert wait(Clock(end), "20", "--quiet") == 1
    assert capsys.readouterr().out == "20: 1 completed, 1 failed\n"


def test_wait_cannot_tell_when_the_only_collection_fails(
    store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    save_jobs(store, source)

    def fail() -> None:
        source.update(status="error", last_attempt="2026-01-01T00:00:00+00:00")
        store.save_source(source)

    assert wait(Clock(fail), "7") == 3
    assert "No cluster lists" not in capsys.readouterr().err


def test_wait_ends_when_no_ending_will_come(
    store: Store, add_source: AddSource, capsys: pytest.CaptureFixture[str]
) -> None:
    source = add_source()
    item = job(source, "7")
    save_jobs(store, source, item)
    # Gone from the list with no event to show for it, as after a silent ending.
    assert wait(Clock(lambda: save_jobs(store, source)), "7", "--quiet") == 3
    assert capsys.readouterr().out == "7: unknown\n"


@pytest.mark.parametrize("damage", ["garbage", "newer", "missing"])
def test_wait_never_calls_an_unreadable_database_a_failed_job(
    damage: str, store: Store, run: Run
) -> None:
    if damage == "newer":
        store._set_meta("schema_version", 99)
    store.db.close()
    if damage == "garbage":
        store.path.write_bytes(b"garbage" * 2000)
    if damage == "missing":
        store.path.unlink()
    assert run("wait", "7")[0] == 3


def test_jobs_keeps_array_elements_that_differ_apart(
    store: Store, add_source: AddSource, run: Run
) -> None:
    source = add_source()
    save_jobs(
        store,
        source,
        job(source, "30_1", node="gpu-01"),
        job(source, "30_2", node="gpu-02"),
        *(job(source, f"30_{index}", "PENDING", reason="Priority") for index in range(3, 6)),
    )
    lines = [line.split() for line in run("jobs")[1].splitlines()[1:]]
    assert [line[1:4] for line in lines] == [["train", "(2", "jobs,"], ["train", "(3", "jobs)"]]
    running, queued = run("jobs")[1].splitlines()[1:]
    assert "4 H100" in running and "varies" in running
    assert "6 H100" in queued and "Priority" in queued
    ended = now()
    failed = [
        job(source, "40_1", "TIMEOUT", ended_at=ended),
        job(source, "40_2", "OUT_OF_MEMORY", ended_at=ended),
        job(source, "40_3", "FAILED", ended_at=ended, exit_status=1, gpu_count=None),
        job(source, "40_4", "FAILED", ended_at=ended, exit_status=2),
    ]
    source["capabilities"] = ["jobs", "history"]
    store.save_source(source)
    save_jobs(store, source, failures=failed)
    out = run("jobs", "--state", "failed")[1]
    assert len(out.splitlines()) == 5


def test_status_shows_what_only_the_service_knows(
    store: Store, add_source: AddSource, run: Run
) -> None:
    add_source()
    store.record_faults(
        {
            "loop_errors": {"database": {"at": now(), "error": "Damaged: page 5"}},
            "plugins": {"notify": {"enabled": True, "error": "boom"}},
        }
    )
    out = run("status")[1]
    assert "the database is damaged" in out
    assert "plugin error" in out
    assert "never" not in out.split("Needs attention")[1]


@pytest.mark.parametrize("table", ["sources", "snapshots"])
def test_wait_cannot_tell_from_rows_it_cannot_read(
    table: str, store: Store, add_source: AddSource, run: Run
) -> None:
    save_jobs(store, add_source())
    with store.db:
        store.db.execute(f"UPDATE {table} SET data='{{not json'")
    assert run("wait", "7")[0] == 3
