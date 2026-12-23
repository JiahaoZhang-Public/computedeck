"""Checked copies, restore, and a service that says what is wrong with its database."""

import asyncio
import os
import socket
import sqlite3
import stat
from collections.abc import Callable, Iterator
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from computedeck import app as api
from computedeck import backups, cli, paths
from computedeck.collector import Collector
from computedeck.plugins import Runtime
from computedeck.store import SCHEMA_VERSION, DatabaseVersionError, Store

from .conftest import make_source

Run = Callable[..., tuple[int, str, str]]


@pytest.fixture
def data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "data"
    monkeypatch.setenv("COMPUTEDECK_DATA_DIR", str(directory))
    return directory


@pytest.fixture
def folder(data: Path) -> Path:
    return data / "backups"


@pytest.fixture
def store(data: Path) -> Iterator[Store]:
    """A database with one source and enough rows to fill many pages."""
    value = Store(data / backups.DATABASE)
    make_source(value)
    value.add_events(
        [{"key": f"event:{n}", "type": "x", "data": {"text": "x" * 900}} for n in range(200)]
    )
    yield value
    value.db.close()


@pytest.fixture
def run(data: Path, capsys: pytest.CaptureFixture[str]) -> Run:
    def call(*args: str) -> tuple[int, str, str]:
        code = cli.main(list(args))
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return call


def damage(path: Path, page: int = 5) -> None:
    """Overwrite whole pages, as a failing disk does."""
    with path.open("r+b") as stream:
        stream.seek(4096 * page)
        stream.write(b"\xa5" * 4096 * 6)


def damaged(store: Store) -> Path:
    store.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    store.db.close()
    damage(store.path)
    return store.path


def aged(path: Path, days: float) -> Path:
    """The same copy, written some days ago."""
    at = datetime.now(UTC) - timedelta(days=days)
    return path.rename(path.with_name(f"{path.name.split('-')[0]}-{at:%Y%m%d-%H%M%S-%f}.sqlite"))


# ---- Copies ----


def test_a_damaged_database_does_not_push_out_good_copies(store: Store, folder: Path) -> None:
    good = [store.backup(folder, keep=2) for _ in range(2)]
    path = damaged(store)
    with closing(sqlite3.connect(path)) as db:
        for _ in range(3):
            with pytest.raises((backups.Damaged, sqlite3.DatabaseError)):
                backups.write(db, folder, backups.MANUAL, 2)
    assert sorted(folder.iterdir()) == sorted(good)


def test_a_copy_that_stops_halfway_leaves_nothing(
    store: Store, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    good = store.backup(folder)

    def full(db: sqlite3.Connection) -> str | None:
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(backups, "_check", full)
    with pytest.raises(sqlite3.OperationalError):
        store.backup(folder)
    assert list(folder.iterdir()) == [good]


def test_leftovers_of_a_killed_copy_are_removed_later(store: Store, folder: Path) -> None:
    folder.mkdir()
    old, fresh = folder / "computedeck-1.sqlite.partial", folder / "automatic-1.sqlite.partial"
    for path in (old, fresh):
        path.write_text("half")
    os.utime(old, (0, 0))
    store.backup(folder)
    # The recent one may belong to a copy that is being written now.
    assert not old.exists()
    assert fresh.exists()


def test_a_copy_is_private_and_one_file(store: Store, folder: Path) -> None:
    path = store.backup(folder)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert backups.problem(path) is None
    assert list(folder.iterdir()) == [path]


def test_one_automatic_copy_a_day_apart_from_manual_ones(store: Store, folder: Path) -> None:
    manual = store.backup(folder)
    first = backups.daily(store.path, folder)
    assert first is not None
    assert backups.daily(store.path, folder) is None
    kept = []
    for days in (4, 3, 2):
        first = aged(first, days)
        first = backups.daily(store.path, folder)
        assert first is not None
        kept.append(first)
    automatic = [copy.path for copy in backups.copies(folder) if copy.kind == backups.AUTOMATIC]
    assert len(automatic) <= backups.KEEP_AUTOMATIC
    assert manual.exists()


def test_an_empty_database_is_never_copied_over_real_ones(data: Path, folder: Path) -> None:
    empty = Store(data / backups.DATABASE)
    empty.db.close()
    assert backups.daily(empty.path, folder) is None
    assert backups.before_upgrade(empty.path, folder, "4.0.0") is None
    assert backups.copies(folder) == []


def test_another_version_copies_the_database_before_it_writes(store: Store, folder: Path) -> None:
    store.record_version("3.0.0")
    assert backups.before_upgrade(store.path, folder, "3.0.0") is None
    copy = backups.before_upgrade(store.path, folder, "4.0.0")
    assert copy is not None
    assert copy.name.startswith("upgrade-")
    with TestClient(api.create_app(folder.parent, polling=False, plugins=[])):
        pass
    # Started once by this version: it does not copy again.
    count = len(backups.copies(folder))
    with TestClient(api.create_app(folder.parent, polling=False, plugins=[])):
        pass
    assert len(backups.copies(folder)) == count


async def test_the_running_service_reports_damage_with_the_way_out(
    store: Store, data: Path, folder: Path
) -> None:
    store.backup(folder)
    damaged(store)
    runtime = Runtime(data)
    await asyncio.wait_for(backups.keep(runtime), 10)
    report = runtime.loop_errors["database"]["error"]
    assert "computedeck restore latest" in report


async def test_a_failed_daily_copy_is_reported_and_tried_again(
    store: Store, data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = Runtime(data)
    attempts = 0

    def daily(path: Path, directory: Path) -> None:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise OSError(28, "No space left on device")

    async def sleep(seconds: float) -> None:
        if attempts == 1:
            assert "No space left" in runtime.loop_errors["backup"]["error"]
        else:
            assert "backup" not in runtime.loop_errors
            raise asyncio.CancelledError

    monkeypatch.setattr(backups, "daily", daily)
    monkeypatch.setattr(backups.asyncio, "sleep", sleep)
    with pytest.raises(asyncio.CancelledError):
        await backups.keep(runtime)


async def test_attention_names_a_damaged_database_and_a_failed_backup(
    store: Store, data: Path
) -> None:
    runtime = Runtime(data)
    runtime.store = store
    runtime.report("database", backups.Damaged("page 5"))
    runtime.report("backup", OSError("full"))
    items = {item["kind"]: item for item in Collector(runtime).attention_items()}
    assert items["database_damaged"]["severity"] == "error"
    assert items["database_damaged"]["details"] == ["Damaged: page 5"]
    assert items["backup_failed"]["severity"] == "warn"


# ---- Restore ----


def sources(path: Path) -> int:
    return backups.source_count(path)


def test_restore_lists_then_puts_back_the_newest_sound_copy(
    store: Store, folder: Path, run: Run
) -> None:
    older = store.backup(folder)
    newer = store.backup(folder)
    path = damaged(store)
    damage(newer)
    code, out, _ = run("restore")
    assert code == 0
    assert [line.split()[-1] for line in out.splitlines()[1:3]] == ["damaged", "ok"]

    code, out, err = run("restore", "latest")
    assert (code, err) == (0, "")
    assert f"Restored {older.name}." in out
    assert backups.problem(path) is None
    assert sources(path) == 1
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    # The damaged one is kept, and is not offered as a copy.
    (replaced,) = folder.glob("replaced-*.sqlite")
    assert str(replaced) in out
    assert replaced not in [copy.path for copy in backups.copies(folder)]


def test_restore_keeps_the_log_of_the_replaced_database_with_it(
    store: Store, data: Path, folder: Path
) -> None:
    copy = store.backup(folder)
    make_source(store, "Cluster B")
    log = Path(f"{store.path}-wal")
    # A crash leaves the latest writes in the log; next to a restored file they would be
    # played into the wrong database.
    crashed = log.read_bytes()
    store.db.close()
    log.write_bytes(crashed)
    kept = backups.restore(data, copy, SCHEMA_VERSION)
    assert kept is not None
    assert Path(f"{kept}-wal").read_bytes() == crashed
    assert not log.exists()
    assert sources(store.path) == 1


def test_restore_into_a_directory_without_a_database(
    store: Store, data: Path, folder: Path, run: Run
) -> None:
    copy = store.backup(folder)
    store.db.close()
    for path in data.glob("computedeck.sqlite*"):
        path.unlink()
    assert run("restore", copy.name)[0] == 0
    assert sources(data / backups.DATABASE) == 1
    assert not list(folder.glob("replaced-*"))


def test_restore_waits_for_the_service_to_stop(store: Store, folder: Path, run: Run) -> None:
    store.backup(folder)
    before = store.path.stat().st_ino
    with TestClient(api.create_app(folder.parent, polling=False, plugins=[])):
        code, _, err = run("restore", "latest")
    assert code == 1
    assert "Stop it" in err
    assert store.path.stat().st_ino == before


def test_restore_refuses_what_is_not_a_usable_copy(
    store: Store, data: Path, folder: Path, run: Run, tmp_path: Path
) -> None:
    assert run("restore")[0] == 1
    assert "no usable backup" in run("restore", "latest")[2]
    assert "no backup nothing.sqlite" in run("restore", "nothing.sqlite")[2]

    other = tmp_path / "other.sqlite"
    with closing(sqlite3.connect(other)) as db:
        db.execute("CREATE TABLE notes (text)")
        db.commit()
    assert "not a ComputeDeck database" in run("restore", str(other))[2]

    newer = store.backup(folder)
    with closing(sqlite3.connect(newer)) as db:
        db.execute("UPDATE meta SET value='99' WHERE key='schema_version'")
        db.commit()
    assert "needs a newer ComputeDeck" in run("restore", newer.name)[2]
    assert sources(data / backups.DATABASE) == 1
    assert not list(folder.glob("replaced-*"))


def killed(store: Store) -> Path:
    """The database as a killed service leaves it: the latest writes only in the log."""
    make_source(store, "Cluster B")
    files = [store.path, Path(f"{store.path}-wal")]
    left = [path.read_bytes() for path in files]
    store.db.close()
    for path, content in zip(files, left, strict=True):
        path.write_bytes(content)
    return store.path


def test_restore_reads_the_log_beside_a_copy(store: Store, data: Path, folder: Path) -> None:
    copy = store.backup(folder)
    killed(store)
    replaced = backups.restore(data, copy, SCHEMA_VERSION)
    assert replaced is not None
    assert sources(store.path) == 1
    backups.restore(data, backups.choose(folder, replaced.name), SCHEMA_VERSION)
    assert sources(store.path) == 2
    assert not Path(f"{store.path}-wal").exists()


def test_restore_creates_the_data_directory(store: Store, tmp_path: Path, folder: Path) -> None:
    copy = store.backup(folder)
    directory = tmp_path / "new" / "data"
    assert backups.restore(directory, copy, SCHEMA_VERSION) is None
    assert stat.S_IMODE(directory.stat().st_mode) == 0o700
    assert sources(directory / backups.DATABASE) == 1


def test_restore_announces_nothing_twice(store: Store, data: Path, folder: Path) -> None:
    store.db.execute("CREATE TABLE notify_queue (rule TEXT)")
    store.db.execute("INSERT INTO notify_queue VALUES ('sent since the copy')")
    store.db.commit()
    copy = store.backup(folder)
    store.db.close()
    backups.restore(data, copy, SCHEMA_VERSION)
    with closing(sqlite3.connect(store.path)) as db:
        assert db.execute("SELECT COUNT(*) FROM notify_queue").fetchone()[0] == 0
        assert '"restored": true' in db.execute("SELECT data FROM sources").fetchone()[0]


# ---- A clock that was ahead ----


def test_copies_stamped_in_the_future_never_push_out_the_new_one(
    store: Store, data: Path, folder: Path, run: Run
) -> None:
    for kind in (backups.MANUAL, backups.AUTOMATIC, backups.UPGRADE):
        for _ in range(3):
            aged(backups.write(store.db, folder, kind, 99), -200)
    manual = store.backup(folder, keep=3)
    automatic = backups.daily(store.path, folder)
    upgrade = backups.before_upgrade(store.path, folder, "9.0.0")
    for path in (manual, automatic, upgrade):
        assert path is not None and path.exists()
    assert backups.daily(store.path, folder) is None
    assert backups.choose(folder, "latest") == upgrade
    assert "clock was ahead" in run("restore")[1]


def test_a_newer_database_gets_no_upgrade_copy(store: Store, folder: Path) -> None:
    store.record_version("3.0.0")
    good = backups.before_upgrade(store.path, folder, "4.0.0")
    store._set_meta("schema_version", SCHEMA_VERSION + 1)
    store.record_version("4.0.0")
    for _ in range(3):
        assert backups.before_upgrade(store.path, folder, "3.0.0") is None
    assert [copy.path for copy in backups.copies(folder)] == [good]


async def test_a_locked_database_does_not_stop_the_daily_copies(
    store: Store, data: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.db.close()
    holder = sqlite3.connect(store.path)
    holder.execute("PRAGMA locking_mode=EXCLUSIVE")
    holder.execute("BEGIN IMMEDIATE")
    runtime = Runtime(data)
    rounds = 0

    async def sleep(seconds: float) -> None:
        nonlocal rounds
        rounds += 1
        if rounds == 2:
            raise asyncio.CancelledError
        assert "locked" in runtime.loop_errors["backup"]["error"]
        holder.close()

    monkeypatch.setattr(backups.asyncio, "sleep", sleep)
    with pytest.raises(asyncio.CancelledError):
        await backups.keep(runtime)
    assert runtime.loop_errors == {}
    assert [copy.kind for copy in backups.copies(folder)] == [backups.AUTOMATIC]


# ---- Starting ----


def test_a_newer_database_is_refused_untouched(data: Path) -> None:
    data.mkdir()
    path = data / backups.DATABASE
    with closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execute("INSERT INTO meta VALUES ('schema_version', '99')")
        db.commit()
    before = path.read_bytes()
    with pytest.raises(DatabaseVersionError, match="schema 99"):
        Store(path)
    assert path.read_bytes() == before


def test_a_database_that_cannot_be_read_names_the_backup_and_the_command(
    store: Store, data: Path, folder: Path, run: Run
) -> None:
    store.backup(folder)
    damaged(store)
    with store.path.open("r+b") as stream:
        stream.write(b"\xa5" * 4096)
    code, _, err = run("serve", "--port", str(free_port()))
    assert code == 1
    assert "The database is damaged: file is not a database." in err
    assert "computedeck restore latest" in err


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def test_serve_names_the_program_or_directory_in_its_way(
    data: Path, run: Run, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        port = other.getsockname()[1]
        monkeypatch.setattr(api.auth, "service_nonce", lambda port: None)
        assert f"another program uses port {port}" in run("serve", "--port", str(port))[2]
        monkeypatch.setattr(api.auth, "service_nonce", lambda port: "n" * 64)
        assert "ComputeDeck already runs at" in run("serve", "--port", str(port))[2]
    with TestClient(api.create_app(data, polling=False, plugins=[])):
        assert (
            "Another ComputeDeck service is using this data directory"
            in (run("serve", "--port", str(free_port()))[2])
        )


@pytest.mark.skipif(os.geteuid() == 0, reason="root can write anywhere")
def test_a_directory_that_cannot_be_written_is_named_in_one_line(tmp_path: Path, run: Run) -> None:
    locked = tmp_path / "locked"
    locked.mkdir(mode=0o500)
    for directory in (locked, locked / "data"):
        code, _, err = run("--data-dir", str(directory), "serve", "--port", str(free_port()))
        assert code == 1
        assert f"cannot write to {locked}" in err
        assert "Traceback" not in err
    assert paths.unusable(tmp_path / "new" / "deeper") is None
