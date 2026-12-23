"""Checked copies of the database, and putting one back.

A copy counts only after SQLite has checked it, so a damaged database never pushes out the
good copies. Copies made by hand, once a day and before an upgrade are counted apart.
"""

import asyncio
import fcntl
import json
import logging
import os
import re
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing, contextmanager, suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, NamedTuple

if TYPE_CHECKING:
    from .plugins import Runtime

logger = logging.getLogger("computedeck")
DATABASE = "computedeck.sqlite"
# What a file name starts with says why it was written.
MANUAL, AUTOMATIC, UPGRADE, REPLACED = "computedeck", "automatic", "upgrade", "replaced"
KEEP_AUTOMATIC, KEEP_UPGRADE = 3, 2
EVERY = timedelta(days=1)
# A stamp further ahead than this was written while the clock was wrong.
AHEAD = timedelta(minutes=5)
_STAMP = "%Y%m%d-%H%M%S-%f"
_NAME = re.compile(rf"({MANUAL}|{AUTOMATIC}|{UPGRADE})-(\d{{8}}-\d{{6}}-\d{{6}})\.sqlite")
_SIDECARS = ("-journal", "-wal", "-shm")


class Damaged(RuntimeError):
    """SQLite cannot read the database, or found a fault in it."""


class Copy(NamedTuple):
    path: Path
    kind: str
    at: datetime


def ahead(at: datetime) -> bool:
    return at - datetime.now(UTC) > AHEAD


def copies(directory: Path) -> list[Copy]:
    """The copies this module wrote, newest first; those stamped in the future rank last."""
    found = []
    for path in directory.iterdir() if directory.is_dir() else ():
        if match := _NAME.fullmatch(path.name):
            at = datetime.strptime(match[2], _STAMP).replace(tzinfo=UTC)
            found.append(Copy(path, match[1], at))
    return sorted(found, key=lambda copy: (not ahead(copy.at), copy.at), reverse=True)


def _check(db: sqlite3.Connection) -> str | None:
    try:
        result = str(db.execute("PRAGMA quick_check(1)").fetchone()[0])
    except sqlite3.OperationalError:
        # Locked or out of reach for now, which says nothing about damage.
        raise
    except sqlite3.DatabaseError as error:
        return str(error)
    return None if result == "ok" else result


def problem(path: Path) -> str | None:
    """What is wrong with a database file; None when it is sound."""
    try:
        return _inspect(path)
    except sqlite3.Error as error:
        return str(error)


def _inspect(path: Path) -> str | None:
    """Like ``problem``, but raises when the file cannot be checked right now."""
    # A finished copy has no writer: opening it as immutable leaves no files beside it.
    option = "immutable=1" if _NAME.fullmatch(path.name) else "mode=ro"
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?{option}", uri=True)) as db:
        return _check(db)


def write(source: sqlite3.Connection, directory: Path, kind: str, keep: int) -> Path:
    """Copy, check, and only then remove all but the newest ``keep`` copies of this kind."""
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    # Left by a process that was killed while it copied.
    for old in directory.glob("*.partial*"):
        if time.time() - old.stat().st_mtime > 3600:
            old.unlink(missing_ok=True)
    path = directory / f"{kind}-{datetime.now(UTC):{_STAMP}}.sqlite"
    partial = path.with_name(path.name + ".partial")
    try:
        os.close(os.open(partial, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        with closing(sqlite3.connect(partial)) as copy:
            source.backup(copy)
            # One file, without a log beside it.
            copy.execute("PRAGMA journal_mode=DELETE")
            if fault := _check(copy):
                raise Damaged(fault)
        partial.replace(path)
    finally:
        _remove(partial)
    others = [item for item in copies(directory) if item.kind == kind and item.path != path]
    for old_copy in others[max(1, keep) - 1 :]:
        old_copy.path.unlink(missing_ok=True)
    return path


@contextmanager
def _reading(path: Path) -> Iterator[sqlite3.Connection]:
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as db:
        yield db


def _value(db: sqlite3.Connection, query: str) -> Any:
    try:
        row = db.execute(query).fetchone()
    except sqlite3.OperationalError as error:
        if "no such table" in str(error):
            return None
        raise
    return row[0] if row else None


def source_count(path: Path) -> int:
    with _reading(path) as db:
        return int(_value(db, "SELECT COUNT(*) FROM sources") or 0)


def _in_use(db: sqlite3.Connection) -> bool:
    """Whether there is anything to lose. A new, empty database is never copied: after a
    lost file, its copies would push out the ones that still hold the data."""
    return bool(
        _value(db, "SELECT COUNT(*) FROM sources") or _value(db, "SELECT COUNT(*) FROM instances")
    )


def before_upgrade(path: Path, directory: Path, version: str) -> Path | None:
    """Copy a database that another version of ComputeDeck last wrote."""
    from .store import SCHEMA_VERSION

    if not path.is_file():
        return None
    with _reading(path) as db:
        written_by = _value(db, "SELECT value FROM meta WHERE key='service:version'")
        schema = _value(db, "SELECT value FROM meta WHERE key='schema_version'")
        # A newer database is refused at start, every time: copies of it would push out the
        # one that this version can restore.
        newer = schema is not None and int(schema) > SCHEMA_VERSION
        if newer or not _in_use(db) or written_by == f'"{version}"':
            return None
        return write(db, directory, UPGRADE, KEEP_UPGRADE)


def daily(path: Path, directory: Path) -> Path | None:
    """Write today's copy unless there is one."""
    newest = next((copy for copy in copies(directory) if copy.kind == AUTOMATIC), None)
    if newest and timedelta(0) <= datetime.now(UTC) - newest.at < EVERY:
        return None
    with _reading(path) as db:
        return write(db, directory, AUTOMATIC, KEEP_AUTOMATIC) if _in_use(db) else None


def advice(directory: Path) -> str:
    """How to continue with a damaged database."""
    newest = next((copy for copy in copies(directory) if problem(copy.path) is None), None)
    if newest is None:
        return "There is no backup. Move the file away to start with an empty database."
    return (
        f"Stop ComputeDeck and run: computedeck restore latest "
        f"(newest backup: {newest.at.astimezone():%Y-%m-%d %H:%M})."
    )


async def keep(runtime: "Runtime") -> None:
    """Check the database when the service starts, then copy it once a day."""
    path, directory = runtime.data_dir / DATABASE, runtime.data_dir / "backups"
    fault, checked = None, False
    while True:
        if fault is None:
            try:
                if not checked:
                    fault = await asyncio.to_thread(_inspect, path)
                    checked = True
                if fault is None:
                    await asyncio.to_thread(daily, path, directory)
                runtime.loop_errors.pop("backup", None)
            except Damaged as error:
                fault = str(error)
            except (OSError, sqlite3.Error) as error:
                runtime.report("backup", error)
                logger.warning("The daily backup failed: %s", error)
        if fault is not None:
            hint = await asyncio.to_thread(advice, directory)
            runtime.report("database", Damaged(f"{fault}. {hint}"))
            logger.error("The database is damaged: %s. %s", fault, hint)
            return
        await asyncio.sleep(3600)


# ---- Restore ----


class RestoreError(RuntimeError):
    """The restore did not begin; nothing was changed."""


def choose(directory: Path, name: str) -> Path:
    """The copy that a name, a path or ``latest`` stands for, once it is known to be sound."""
    if name == "latest":
        for copy in copies(directory):
            if problem(copy.path) is None:
                return copy.path
        raise RestoreError(f"There is no usable backup in {directory}.")
    path = next(
        (item for item in (directory / name, Path(name).expanduser()) if item.is_file()), None
    )
    if path is None:
        raise RestoreError(f"There is no backup {name} in {directory}.")
    if fault := problem(path):
        raise RestoreError(f"{path.name} is damaged: {fault}")
    return path


@contextmanager
def _stopped(data_dir: Path) -> Iterator[None]:
    """Hold the service's own lock, so it can neither run nor start meanwhile."""
    with open(data_dir / "server.lock", "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RestoreError("ComputeDeck is running. Stop it, then restore again.") from None
        yield


def _remove(path: Path) -> None:
    for suffix in ("", *_SIDECARS):
        Path(f"{path}{suffix}").unlink(missing_ok=True)


def _prepare(copy: Path, incoming: Path) -> None:
    """Write ``copy``, with whatever is still in its log, as the one file to put in place."""
    _remove(incoming)
    os.close(os.open(incoming, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    with _reading(copy) as source, closing(sqlite3.connect(incoming)) as target:
        source.backup(target)
        target.execute("PRAGMA journal_mode=DELETE")
        with target:
            _silence(target)


def _silence(db: sqlite3.Connection) -> None:
    """Nothing is announced twice: what waited in the copy was most likely sent since, and
    the first collection compares with old lists, so its job events are not delivered."""
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "notify_queue" in tables:
        db.execute("DELETE FROM notify_queue")
    if "sources" not in tables:
        return
    for key, data in db.execute("SELECT id, data FROM sources").fetchall():
        with suppress(ValueError, TypeError):
            source = json.dumps({**json.loads(data), "restored": True})
            db.execute("UPDATE sources SET data=? WHERE id=?", (source, key))


def restore(data_dir: Path, copy: Path, newest_schema: int) -> Path | None:
    """Replace the database with ``copy``; returns where the replaced one was kept."""
    with _reading(copy) as db:
        schema = _value(db, "SELECT value FROM meta WHERE key='schema_version'")
    if schema is None:
        raise RestoreError(f"{copy.name} is not a ComputeDeck database.")
    if int(schema) > newest_schema:
        raise RestoreError(f"{copy.name} needs a newer ComputeDeck (schema {schema}).")
    path, directory = data_dir / DATABASE, data_dir / "backups"
    data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    with _stopped(data_dir):
        incoming = data_dir / f"{DATABASE}.restoring"
        try:
            try:
                _prepare(copy, incoming)
            except (OSError, sqlite3.Error) as error:
                raise RestoreError(f"Could not copy {copy.name}: {error}") from None
            kept = None
            if path.exists():
                directory.mkdir(exist_ok=True, mode=0o700)
                kept = directory / f"{REPLACED}-{datetime.now(UTC):{_STAMP}}.sqlite"
                # The log belongs to the file it was written for, damaged or not.
                for suffix in _SIDECARS:
                    with suppress(FileNotFoundError):
                        Path(f"{path}{suffix}").replace(f"{kept}{suffix}")
                path.replace(kept)
            incoming.replace(path)
        finally:
            _remove(incoming)
    return kept
