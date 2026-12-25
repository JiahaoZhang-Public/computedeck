"""Small SQLite store; one local service owns all writes."""

import asyncio
import json
import logging
import os
import re
import secrets
import sqlite3
import string
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from itertools import islice
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter

from . import backups, drivers, nodes
from .drivers.base import job_time, node_health_fields, validate_row
from .drivers.cloud import instance_lifecycle, provider_console_url
from .errors import SourceError, checked
from .history import (
    BREAKDOWNS,
    HOLD_SECONDS,
    account_history,
    add_unread,
    breakdown_history,
    chart_history,
    chart_observation,
    group_history,
    login_history,
    machine_history,
    rollup_history,
)
from .low_use import low_use
from .records import CostLimits
from .summary import PROBE_INTERVAL as PROBE_INTERVAL
from .summary import fresh, freshness, summarize, timestamp
from .summary import gpu_allocation as gpu_allocation
from .summary import manual_state as manual_state
from .wait_history import summarize_waits, supports_wait_history, wait_sample

SCHEMA_VERSION = 2
DEFAULT_SETTINGS: dict[str, Any] = {
    "language": "en",
    "server_name": None,
    "low_use_threshold": 10,
    "low_use_window_minutes": 60,
    "cost_limits": {},
}
COST_LIMITS: TypeAdapter[dict[str, float]] = TypeAdapter(CostLimits)
LOW_USE_SETTINGS = {"low_use_threshold": (1, 50), "low_use_window_minutes": (30, 360)}
# What an SSH check of a provider-listed instance leaves for the next listing to keep.
PROBE_RESULT = ("ssh_status", "ssh_error", "last_probe_attempt")
logger = logging.getLogger("computedeck")
# Fields every reader of a stored record relies on; a record without them is skipped.
_SOURCE_FIELDS: dict[str, type] = {
    "id": str,
    "name": str,
    "driver": str,
    "cluster_id": str,
    "enabled": bool,
    "interval_minutes": int,
}
_NODE_FIELDS: dict[str, type] = {"id": str, "name": str}
_INSTANCE_FIELDS: dict[str, type] = {"id": str}
# What one collection's events share besides source and type. Indexed, so write it only here.
_COLLECTION = (
    "CASE WHEN json_valid(data) THEN COALESCE(json_extract(data, '$.observed_at'), at) END"
)
_EVENT_COLUMNS = "id, key, type, at, source_id, data"
# A machine sitting idle is a state its own pages show, not something that happened: it is
# stored to be sent, and left out of every list of events.
_LISTED = "type != 'machine.idle'"


class DatabaseVersionError(RuntimeError):
    """The database was written by an incompatible version of ComputeDeck."""


class Unreadable(ValueError):
    """A stored record cannot be decoded or lacks a field its readers need."""


def now() -> str:
    return datetime.now(UTC).isoformat()


def driver_kind(source: dict[str, Any]) -> str:
    try:
        return drivers.get(source.get("driver", "")).kind
    except SourceError:
        return "cluster"


def _decode(data: Any, fields: dict[str, type] | None = None) -> Any:
    try:
        value = json.loads(data)
    except (ValueError, TypeError, RecursionError) as error:
        raise Unreadable(f"not JSON ({type(error).__name__})") from None
    if fields is not None:
        if not isinstance(value, dict):
            raise Unreadable("not an object")
        for key, kind in fields.items():
            if not isinstance(value.get(key), kind):
                raise Unreadable(f"no valid {key}")
    return value


def _keep_probe(row: dict[str, Any], old: dict[str, Any] | None) -> dict[str, Any]:
    """A listed instance with the last SSH check of its unchanged endpoint. A listing cannot
    check SSH, so a failed connection stays failed until checked again or no longer held."""
    if (
        old is None
        or instance_lifecycle(row.get("state")) == "not_held"
        or instance_lifecycle(old.get("state")) == "not_held"
        or not old.get("last_probe_attempt")
        or row.get("ssh_status", "unverified") != "unverified"
        or not row.get("host")
        or any(row.get(key) != old.get(key) for key in ("host", "port", "username"))
    ):
        return row
    return {**row, **{key: old[key] for key in PROBE_RESULT if key in old}}


def _read_snapshot(encoded: str, *, lifecycle: bool = True) -> tuple[dict[str, Any], bool]:
    """Keep readable records from snapshots written before row validation existed."""
    try:
        snapshot = json.loads(encoded)
    except (ValueError, TypeError, RecursionError):
        return {}, True
    if not isinstance(snapshot, dict):
        return {}, True
    invalid = False
    result: dict[str, Any] = {}
    for key in ("jobs", "nodes", "instances", "failures", "lifecycle_pending", "lifecycle_ended"):
        if not lifecycle and key.startswith("lifecycle_"):
            continue
        if key not in snapshot:
            continue
        result[key] = []
        rows = snapshot[key]
        if not isinstance(rows, list):
            invalid = True
            continue
        for row in rows:
            try:
                if not isinstance(row, dict):
                    raise ValueError("Invalid collection row")
                validate_row(row, instance=key == "instances")
            except (ValueError, TypeError, UnicodeError):
                invalid = True
                logging.getLogger("computedeck").warning("Skipped malformed stored %s row", key)
                continue
            result[key].append(row)
    return result, invalid


# As SQLite's LIKE does: case is ignored for ASCII letters only.
ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def holds_word(text: str, word: str) -> bool:
    """Whether a searched word is in a text, both ASCII lower case. A word that begins with a
    digit begins a number there: not inside a longer one (48211), and not after a lone letter,
    which makes one name with it (h100, v2). Leading zeros are passed over (gpu-07)."""
    if word[0] not in string.digits:
        return word in text
    return re.search(rf"(?<!\d)(?<!(?<![a-z])[a-z])0*{re.escape(word)}", text) is not None


# How a job ended, by its outcome: what the pages call it, for a search in either language.
OUTCOME_WORDS = {
    "completed": "completed finished 已完成",
    "cancelled": "cancelled canceled 已取消",
    "failed": "failed stopped with an error 失败 程序报错退出",
    "timeout": "failed stopped at its time limit reached timed out 失败 超出时限，已终止 超时",
    "deadline": "failed deadline time limit reached 失败 到达截止时间 超出时限",
    "out_of_memory": "failed out_of_memory oom ran out of cpu memory 失败 cpu 内存不足 内存不够",
    "node_fail": "failed node_fail the node failed failure 失败 节点故障",
    "boot_fail": "failed boot_fail boot failure the node failed 启动失败 节点故障",
    "preempted": "failed preempted by higher-priority work 失败 被抢占 被高优先级任务抢占",
}


def outcomes_called(word: str) -> list[str]:
    """The outcomes that a searched word is a name of."""
    word = word.translate(ASCII_LOWER)
    return [outcome for outcome, words in OUTCOME_WORDS.items() if holds_word(words, word)]


def _sql_holds_word(text: Any, word: str) -> bool:
    return holds_word(str(text or "").translate(ASCII_LOWER), word.translate(ASCII_LOWER))


class Store:
    def __init__(self, path: Path, *, readonly: bool = False) -> None:
        self.readonly = readonly
        self._writing = False
        # Keys of stored rows that could not be read, by table: skipped, logged once and
        # counted in /api/health, so one bad row never stops the service or a page.
        self.unreadable: dict[str, set[str]] = {}
        # Work kept between dashboard reads, shared with this store's threaded readers:
        # each source's validated snapshot, and the wait summary.
        self._snapshots: dict[str, tuple[str, dict[str, Any], bool]] = {}
        self._waits: dict[None, tuple[Any, datetime, datetime, dict[str, Any]]] = {}
        # History rows already decoded, within one threaded read.
        self._points: dict[str, Any] | None = None
        self._pinned: tuple[int, int] | None = None
        self._readers: list[Store] = []
        if readonly:
            self.path = path
            self.db = sqlite3.connect(
                path.resolve().as_uri() + "?mode=ro", uri=True, check_same_thread=False
            )
            self.db.create_function("holds_word", 2, _sql_holds_word, deterministic=True)
            self._refuse_newer()
            self._check_version()
            return
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = path
        # SQLite derives WAL/SHM permissions from the database when opening WAL mode.
        descriptor = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
        os.close(descriptor)
        path.chmod(0o600)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.create_function("holds_word", 2, _sql_holds_word, deterministic=True)
        self._refuse_newer()
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS attention_state (key TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS snapshots (source_id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS instances (id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS history (at TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS job_wait_samples (
                source_id TEXT NOT NULL, job_id TEXT NOT NULL, started_at TEXT NOT NULL,
                ended_at TEXT NOT NULL, data TEXT NOT NULL,
                PRIMARY KEY (source_id, job_id, started_at)
            );
            CREATE TABLE IF NOT EXISTS instance_samples (
                instance_id TEXT NOT NULL, at TEXT NOT NULL,
                gpu_util REAL NOT NULL, gpu_util_max REAL, origin TEXT NOT NULL,
                PRIMARY KEY (instance_id, at)
            );
            CREATE TABLE IF NOT EXISTS nodes (id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                key TEXT NOT NULL UNIQUE,
                type TEXT NOT NULL,
                at TEXT NOT NULL,
                source_id TEXT,
                silent INTEGER NOT NULL DEFAULT 0,
                data TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS events_at ON events (at);
        """)
        self.db.execute(
            "CREATE INDEX IF NOT EXISTS events_collection "
            f"ON events (source_id, type, {_COLLECTION})"
        )
        self._check_version()
        for suffix in ("-wal", "-shm"):
            sidecar = Path(str(path) + suffix)
            if sidecar.exists():
                sidecar.chmod(0o600)

    def _check_version(self) -> None:
        row = self.db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
        if row is None:
            if any(
                isinstance(record, dict) and "driver" not in record
                for record in (
                    self._read("sources", key, data)
                    for key, data in self.db.execute("SELECT id, data FROM sources")
                )
            ):
                raise DatabaseVersionError(
                    "This database was created by a pre-release of ComputeDeck. "
                    "Migrate it or start with a new data directory."
                )
            with self.transaction():
                self.db.execute(
                    "INSERT INTO meta VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),)
                )

    def _refuse_newer(self) -> None:
        """Before anything is written: a newer version's database stays as it is."""
        if self.db.execute("SELECT 1 FROM sqlite_master WHERE name='meta'").fetchone():
            row = self.db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
            if row and int(row[0]) > SCHEMA_VERSION:
                raise DatabaseVersionError(
                    f"This database needs a newer ComputeDeck (schema {row[0]})."
                )

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """Everything written inside is stored together or not at all.

        Writes that open their own transaction join the one around them.
        """
        if self._writing:
            yield
            return
        self._writing = True
        try:
            with self.db:
                yield
        finally:
            self._writing = False

    async def read[T](self, work: Callable[["Store"], T]) -> T:
        """Run ``work`` on a worker thread, through a read-only connection of its own.

        Call it on the thread that writes: the snapshot it reads is taken here, so it is
        never one from the middle of a series of writes.
        """
        reader = self._readers.pop() if self._readers else Store(self.path, readonly=True)
        reader.db.execute("BEGIN")
        reader.db.execute("SELECT 1 FROM meta LIMIT 1").fetchall()
        reader._pinned = self._state()
        reader._snapshots, reader._waits = self._snapshots, self._waits
        reader._points = {}
        reader.unreadable = {table: set(keys) for table, keys in self.unreadable.items()}
        written = self.db.total_changes

        def run() -> tuple[T, dict[str, set[Any]]]:
            try:
                return work(reader), reader.unreadable
            finally:
                # Here, not after the await: a request given up on must not lose its reader.
                reader._points = None
                reader.db.rollback()
                self._readers.append(reader)

        result, unreadable = await asyncio.to_thread(run)
        # What could not be read then may have been saved again since.
        if self.db.total_changes == written:
            for table, keys in unreadable.items():
                self.unreadable.setdefault(table, set()).update(keys)
        return result

    def close(self) -> None:
        while self._readers:
            self._readers.pop().db.close()
        self.db.close()

    def _state(self) -> tuple[int, int]:
        """Changes after any write: another connection's, or one of this connection's."""
        version = self.db.execute("PRAGMA data_version").fetchone()[0]
        return self._pinned or (version, self.db.total_changes)

    def _skip(self, table: str, key: Any, reason: Any) -> None:
        keys = self.unreadable.setdefault(table, set())
        if str(key) not in keys:
            keys.add(str(key))
            logger.warning("Skipped unreadable %s row %s: %s", table, key, reason)

    def _repaired(self, table: str, key: Any) -> None:
        self.unreadable.get(table, set()).discard(str(key))

    def _read(self, table: str, key: Any, data: Any, fields: dict[str, type] | None = None) -> Any:
        """A stored record, or None (logged and counted) when it cannot be read."""
        try:
            return _decode(data, fields)
        except Unreadable as error:
            self._skip(table, key, error)
            return None

    def record(self, table: str, key: Any, data: Any, fields: dict[str, type] | None = None) -> Any:
        """For plugins' own tables: a stored JSON record, or None (logged and counted in
        /api/health) when it cannot be read or lacks one of ``fields``."""
        return self._read(table, key, data, fields)

    def unreadable_rows(self) -> dict[str, int]:
        return {table: len(keys) for table, keys in sorted(self.unreadable.items()) if keys}

    def attention_state(self) -> dict[str, dict[str, Any]]:
        # A read-only doctor may open a version-2 database before the service upgrades it.
        if not self.db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='attention_state'"
        ).fetchone():
            return {}
        result = {}
        for key, raw in self.db.execute("SELECT key, data FROM attention_state"):
            data = self._read(
                "attention_state", key, raw, {"fingerprint": str, "acknowledged_at": str}
            )
            if data is None:
                continue
            until = data.get("snooze_until")
            try:
                if until is not None and datetime.fromisoformat(until).tzinfo is None:
                    raise ValueError("snooze time needs an offset")
            except (ValueError, TypeError):
                self._skip("attention_state", key, "invalid snooze time")
                continue
            self._repaired("attention_state", key)
            result[key] = data
        return result

    def set_attention_state(self, key: str, data: dict[str, Any]) -> None:
        with self.transaction():
            self.db.execute(
                "INSERT OR REPLACE INTO attention_state VALUES (?, ?)", (key, json.dumps(data))
            )
        self._repaired("attention_state", key)

    def delete_attention_state(self, keys: list[str]) -> None:
        if not keys:
            return
        with self.transaction():
            self.db.executemany("DELETE FROM attention_state WHERE key=?", ((key,) for key in keys))
        for key in keys:
            self._repaired("attention_state", key)

    def identity_slot_overrides(self) -> dict[str, int]:
        return self._meta("identity_slot_overrides") or {}

    def identity_slots(self, overrides: dict[str, int] | None = None) -> dict[str, int]:
        from .identity import assign_slots, group_keys

        saved = self._meta("identity_slots") or {}
        sources = self.sources()
        instances = [{**item, "manual": True} for item in self.manual_instances()]
        keys = group_keys(sources, instances)
        explicit = {**self.identity_slot_overrides(), **(overrides or {})}
        explicit = {key: slot for key, slot in explicit.items() if key in keys}
        if explicit != self.identity_slot_overrides() and not self.readonly:
            self._set_meta("identity_slot_overrides", explicit)
        slots = assign_slots(keys, {**saved, **explicit})
        if slots != saved and not self.readonly:
            self._set_meta("identity_slots", slots)
        return slots

    def settings(self) -> dict[str, Any]:
        result = dict(DEFAULT_SETTINGS)
        for key, value in self.db.execute("SELECT key, value FROM meta WHERE key LIKE 'setting:%'"):
            setting = self._read("meta", key, value)
            name = key.removeprefix("setting:")
            if (name == "language" and setting not in ("en", "zh-CN")) or (
                name == "server_name" and not isinstance(setting, str)
            ):
                if setting is not None:
                    self._skip("meta", key, "unsupported value")
                continue
            if name in LOW_USE_SETTINGS:
                minimum, maximum = LOW_USE_SETTINGS[name]
                if type(setting) is not int or not minimum <= setting <= maximum:
                    self._skip("meta", key, "unsupported value")
                    continue
            if name == "cost_limits":
                try:
                    COST_LIMITS.validate_python(setting)
                except ValueError:
                    self._skip("meta", key, "unsupported value")
                    continue
            result[name] = setting
        return result

    def language_set(self) -> bool:
        """Whether somebody chose the server's language; otherwise browsers use their own."""
        return self._meta("setting:language") is not None

    def save_settings(self, changes: dict[str, Any]) -> dict[str, Any]:
        with self.transaction():
            for key, value in changes.items():
                if key not in DEFAULT_SETTINGS:
                    raise ValueError(f"Unknown setting: {key}")
                if key in LOW_USE_SETTINGS:
                    minimum, maximum = LOW_USE_SETTINGS[key]
                    if type(value) is not int or not minimum <= value <= maximum:
                        raise ValueError(f"Invalid setting: {key}")
                if key == "cost_limits":
                    COST_LIMITS.validate_python(value)
                self.db.execute(
                    "INSERT OR REPLACE INTO meta VALUES (?, ?)",
                    (f"setting:{key}", json.dumps(value)),
                )
                self._repaired("meta", f"setting:{key}")
        return self.settings()

    # ---- Plugins: on/off, settings and the position in the event log ----

    def _meta(self, key: str) -> Any:
        row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return None if row is None else self._read("meta", key, row[0])

    def _set_meta(self, key: str, value: Any) -> None:
        with self.transaction():
            self.db.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (key, json.dumps(value)))
        self._repaired("meta", key)

    def plugin_enabled(self, plugin_id: str, default: bool) -> bool:
        value = self._meta(f"plugin:{plugin_id}:enabled")
        return default if value is None else bool(value)

    def set_plugin_enabled(self, plugin_id: str, enabled: bool) -> None:
        self._set_meta(f"plugin:{plugin_id}:enabled", enabled)

    def plugin_settings(self, plugin_id: str) -> dict[str, Any]:
        value = self._meta(f"plugin:{plugin_id}:settings")
        return value if isinstance(value, dict) else {}

    def save_plugin_settings(self, plugin_id: str, values: dict[str, Any]) -> None:
        self._set_meta(f"plugin:{plugin_id}:settings", values)

    def credential_shared(self, reference: str, source_id: str) -> bool:
        """Whether another connection, or an add-on's settings, names this credential too."""
        if any(
            source["id"] != source_id and source.get("credential") == reference
            for source in self.sources()
        ):
            return True
        keys = self.db.execute("SELECT key FROM meta WHERE key LIKE 'plugin:%:settings'")
        return any(
            reference in self.plugin_settings(key.split(":")[1]).values()
            for (key,) in keys.fetchall()
        )

    def plugin_cursor(self, plugin_id: str) -> int | None:
        value = self._meta(f"plugin:{plugin_id}:cursor")
        return value if isinstance(value, int) else None

    def set_plugin_cursor(self, plugin_id: str, cursor: int) -> None:
        self._set_meta(f"plugin:{plugin_id}:cursor", cursor)

    def loaded_plugins(self) -> list[str] | None:
        """The plugins the last service run loaded; None before any run recorded them."""
        value = self._meta("plugins:loaded")
        return value if isinstance(value, list) else None

    def set_loaded_plugins(self, plugin_ids: list[str]) -> None:
        self._set_meta("plugins:loaded", plugin_ids)

    # ---- Events: what changed between collections ----

    def service_gap(self) -> dict[str, str] | None:
        value = self._meta("service:last_gap")
        return value if isinstance(value, dict) else None

    def service_alive_at(self) -> str | None:
        """When the service last recorded that it is running, at most a minute behind."""
        return job_time(self._meta("service:alive_at"))

    def record_faults(self, faults: dict[str, Any]) -> None:
        self._set_meta("service:faults", {"at": now(), **faults})

    def faults(self) -> dict[str, Any]:
        """The running service's own errors, as last recorded, with the time of that."""
        value = self._meta("service:faults")
        return value if isinstance(value, dict) else {}

    def record_version(self, version: str) -> None:
        """Which version last ran here, so that the next one copies the database first."""
        if self._meta("service:version") != version:
            self._set_meta("service:version", version)

    def record_heartbeat(self, at: str) -> dict[str, str] | None:
        """Record a heartbeat and any gap together; ordinary ticks write at most once a minute."""
        gap = None
        updates: dict[str, Any] = {}
        with self.transaction():
            previous = job_time(self._meta("service:alive_at"))
            elapsed = (
                (datetime.fromisoformat(at) - datetime.fromisoformat(previous)).total_seconds()
                if previous
                else None
            )
            if previous is not None and elapsed is not None and elapsed > 300:
                gap = {"from": previous, "to": at}
                self.db.execute(
                    "INSERT OR IGNORE INTO events (key, type, at, source_id, silent, data) "
                    "VALUES (?, 'service.gap', ?, NULL, 0, ?)",
                    (f"service.gap:{previous}", at, json.dumps(gap)),
                )
                self._prune_events()
                updates["service:last_gap"] = gap
            if elapsed is None or elapsed >= 60 or elapsed < 0:
                updates["service:alive_at"] = at
            if updates:
                self.db.executemany(
                    "INSERT OR REPLACE INTO meta VALUES (?, ?)",
                    [(key, json.dumps(value)) for key, value in updates.items()],
                )
        for key in updates:
            self._repaired("meta", key)
        return gap

    def add_events(self, events: list[dict[str, Any]]) -> int:
        """Store events; one whose ``key`` was seen before is ignored. Returns how many are new."""
        added = 0
        with self.transaction():
            for event in events:
                added += self.db.execute(
                    "INSERT OR IGNORE INTO events (key, type, at, source_id, silent, data) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        event["key"],
                        event["type"],
                        event.get("at") or now(),
                        event.get("source_id"),
                        int(bool(event.get("silent"))),
                        json.dumps(event.get("data") or {}),
                    ),
                ).rowcount
            self._prune_events()
        return added

    def add_change(
        self,
        type: str,
        subject_id: str,
        name: str,
        action: str,
        fields: list[str],
        source_id: str | None = None,
        *,
        counts: dict[str, int] | None = None,
    ) -> None:
        """Record a saved user action, with field names only; never pass setting values."""
        at = now()
        data: dict[str, Any] = {
            "subject_id": subject_id,
            "name": name,
            "action": action,
            "fields": sorted(fields),
        }
        if counts is not None:
            data["counts"] = counts
        self.add_events(
            [
                {
                    "key": f"change:{type}:{subject_id}:{at}:{secrets.token_hex(8)}",
                    "type": type,
                    "at": at,
                    "source_id": source_id,
                    "data": data,
                }
            ]
        )

    def _expiry(self, days: int) -> str | None:
        """The time before which rows may go, or None while the clock is in doubt.

        A clock set far ahead makes all history look old. Nothing expires until an
        observation from one to three days ago shows that this clock was already running
        then, however many were made since.
        """
        current = datetime.now(UTC)
        earlier = tuple((current - timedelta(days=ago)).isoformat() for ago in (3, 1))
        seen = self.db.execute(
            "SELECT 1 FROM history WHERE at BETWEEN ? AND ? LIMIT 1", earlier
        ).fetchone()
        return (current - timedelta(days=days)).isoformat() if seen else None

    def _prune_events(self) -> None:
        if cutoff := self._expiry(30):
            self.db.execute("DELETE FROM events WHERE at < ?", (cutoff,))

    def events(
        self,
        after: int = 0,
        limit: int = 100,
        *,
        include_silent: bool = True,
        include_changes: bool = True,
        listed_only: bool = False,
    ) -> list[dict[str, Any]]:
        rows = self.db.execute(
            "SELECT id, key, type, at, source_id, silent, data FROM events "
            "WHERE id > ? AND (? OR silent = 0) "
            f"AND (? OR type NOT LIKE 'change.%') AND (NOT ? OR {_LISTED}) ORDER BY id LIMIT ?",
            (after, int(include_silent), int(include_changes), int(listed_only), limit),
        )
        result = []
        for row in rows:
            data = self._read("events", row[0], row[6], {})
            # An unreadable event stays in the log as a silent one: nobody is shown it or
            # sent it, and every plugin's position still moves past it.
            result.append(
                {
                    "id": row[0],
                    "key": row[1],
                    "type": row[2],
                    "at": row[3],
                    "source_id": row[4],
                    "silent": bool(row[5]) or not isinstance(data, dict),
                    "data": data if isinstance(data, dict) else {},
                }
            )
        return result

    def recent_events(
        self, limit: int = 50, *, include_changes: bool = False, listed_only: bool = True
    ) -> list[dict[str, Any]]:
        """The latest events, newest first: those people see in a list, unless asked for all
        that were sent."""
        rows = self.db.execute(
            f"SELECT id FROM events WHERE silent = 0 AND (NOT ? OR {_LISTED}) "
            "AND (? OR type NOT LIKE 'change.%') ORDER BY id DESC LIMIT ?",
            (int(listed_only), int(include_changes), limit),
        ).fetchall()
        if not rows:
            return []
        oldest = rows[-1][0]
        events = self.events(
            oldest - 1,
            limit,
            include_silent=False,
            include_changes=include_changes,
            listed_only=listed_only,
        )
        return [event for event in reversed(events) if not event["silent"]]

    def query_events(
        self,
        limit: int = 50,
        *,
        before_id: int | None = None,
        after_id: int | None = None,
        types: list[str] | None = None,
        category: str | None = None,
        outcome: str | None = None,
        source_id: str | None = None,
        cluster_id: str | None = None,
        job: str | None = None,
        since: str | None = None,
        until: str | None = None,
        q: str | None = None,
        include_changes: bool = False,
        overlap: bool = False,
        group: bool = False,
    ) -> list[dict[str, Any]]:
        """Visible Activity rows. Filters precede grouping; cursors address display rows."""
        # Local import: events also uses Store's clock.
        from .events import FAILURE_OUTCOMES, group_events

        where = self._visible(include_changes)
        args: list[Any] = []
        if types:
            where.append("type IN (" + ",".join("?" for _ in types) + ")")
            args.extend(types)
        if category == "failed":
            where.append(
                "(type IN ('job.failed', 'source.failed', 'cluster.down') "
                "OR (type = 'job.finished' "
                "AND json_extract(data, '$.outcome') IN ("
                + ",".join("?" for _ in FAILURE_OUTCOMES)
                + ")))"
            )
            args.extend(FAILURE_OUTCOMES)
        elif category:
            where.append(
                {
                    "jobs": "type LIKE 'job.%'",
                    "sources": "type IN ('source.failed', 'source.recovered')",
                    "gaps": "type IN ('source.gap', 'service.gap')",
                    "changes": "type LIKE 'change.%'",
                    "plugins": "type = 'change.tool'",
                }[category]
            )
        if outcome == "failed":
            # A failure already reported on its own (`job.failed`) counts once.
            where.append(
                "(type = 'job.failed' OR (type = 'job.finished' "
                "AND json_extract(data, '$.failure_announced') IS NULL "
                "AND json_extract(data, '$.outcome') IN ("
                + ",".join("?" for _ in FAILURE_OUTCOMES)
                + ")))"
            )
            args.extend(FAILURE_OUTCOMES)
        elif outcome == "completed":
            where.append("type = 'job.finished' AND json_extract(data, '$.outcome') = 'completed'")
        elif outcome == "started":
            where.append("type = 'job.started'")
        for column, value in (("source_id", source_id), ("json_extract(data, '$.job.id')", job)):
            if value is not None:
                where.append(f"{column} = ?")
                args.append(value)
        if cluster_id is not None:
            where.append(
                "(json_extract(data, '$.cluster_id') = ? OR source_id IN "
                "(SELECT id FROM sources WHERE json_valid(data) "
                "AND json_extract(data, '$.cluster_id') = ?) OR "
                "(type = 'change.instance' AND json_extract(data, '$.subject_id') IN "
                "(SELECT id FROM instances WHERE json_valid(data) AND 'platform:' || "
                "lower(trim(json_extract(data, '$.platform'))) = ?)))"
            )
            args.extend([cluster_id] * 3)
        if since is not None:
            where.append("julianday(at) >= julianday(?)")
            args.append(since)
        if until is not None and since is not None and overlap:
            # A run that began before the period's end and ended after it belongs to the period,
            # and is told once, by its end: its start is left out.
            began = "julianday(json_extract(data, '$.started_at')) < julianday(?)"
            where.append(f"(julianday(at) < julianday(?) OR (type = 'job.finished' AND {began}))")
            run = "json_extract(data, '$.job.id'), json_extract(data, '$.started_at')"
            where.append(
                f"NOT (type = 'job.started' AND COALESCE(({run}) IN (SELECT {run} FROM events "
                "WHERE type = 'job.finished' AND silent = 0 AND json_valid(data) "
                f"AND julianday(at) >= julianday(?) AND {began}), 0))"
            )
            args.extend([until, until, since, until])
        elif until is not None:
            where.append("julianday(at) < julianday(?)")
            args.append(until)
        fields = (
            "cluster_id",
            "job.id",
            "job.name",
            "job.node",
            "job.user",
            "username",
            "source_name",
            "name",
        )
        # Every word that was typed is in one of these.
        for word in (q or "").split():
            # Treat LIKE metacharacters as literal search text.
            literal = word.replace("!", "!!").replace("%", "!%").replace("_", "!_")
            # A word that is the whole id of a job means that job alone.
            own = "json_extract(data, '$.job.id') LIKE ? ESCAPE '!'"
            visible = " AND ".join(self._visible(include_changes))
            if self.db.execute(
                f"SELECT 1 FROM events WHERE {visible} AND {own} LIMIT 1", [f"%:{literal}"]
            ).fetchone():
                where.append(own)
                args.append(f"%:{literal}")
                continue
            pattern = f"%{literal}%"
            # A number is found from its start, which LIKE cannot say: asked of what it finds.
            number = word[0] in string.digits
            terms = []
            for field in fields:
                value = f"json_extract(data, '$.{field}')"
                term = f"{value} LIKE ? ESCAPE '!'"
                terms.append(f"({term} AND holds_word({value}, ?))" if number else term)
                args.extend([pattern, word] if number else [pattern])
            if called := outcomes_called(word):
                terms.append(f"json_extract(data, '$.outcome') IN ({', '.join('?' * len(called))})")
                args.extend(called)
            where.append("(" + " OR ".join(terms) + ")")
        if group:
            rows = self._event_page(where, args, limit, before_id, after_id)
            return group_events(self._event_rows(rows))
        for operator, cursor_id in (("<", before_id), (">", after_id)):
            if cursor_id is not None:
                where.append(f"id {operator} ?")
                args.append(cursor_id)
        sql = f"SELECT {_EVENT_COLUMNS} FROM events WHERE " + " AND ".join(where)
        return self._event_rows(self.db.execute(sql + " ORDER BY id DESC LIMIT ?", [*args, limit]))

    def _visible(self, include_changes: bool) -> list[str]:
        where = ["silent = 0", "json_valid(data)", _LISTED]
        if not include_changes:
            where.append("type NOT LIKE 'change.%'")
        return where

    def _collections(
        self, where: list[str], args: list[Any], before_id: int | None = None
    ) -> Iterator[tuple[int, list[Any]]]:
        """Matching events by collection, newest first, reading only as far as asked.

        Yields the newest id (below ``before_id``) that led to a collection, and all of the
        collection's matching rows. A user's change is a collection of its own.
        """
        matching = " AND ".join(where)
        below, bound = ("", []) if before_id is None else (" AND id < ?", [before_id])
        seen: set[Any] = set()
        for event_id, source, kind, observed, change in self.db.execute(
            f"SELECT id, source_id, type, {_COLLECTION}, type LIKE 'change.%' FROM events "
            f"WHERE {matching}{below} ORDER BY id DESC",
            [*args, *bound],
        ):
            key = event_id if change else (source, kind, observed)
            if key in seen:
                continue
            seen.add(key)
            same = "id = ?" if change else f"source_id IS ? AND type = ? AND {_COLLECTION} = ?"
            members = self.db.execute(
                f"SELECT {_EVENT_COLUMNS} FROM events WHERE {matching} AND {same} ORDER BY id DESC",
                [*args, *([event_id] if change else key)],
            )
            yield event_id, members.fetchall()

    def _event_page(
        self,
        where: list[str],
        args: list[Any],
        limit: int,
        before_id: int | None,
        after_id: int | None,
    ) -> list[Any]:
        """The events of the newest ``limit`` display rows within the cursors. A collection of
        three or more is one display row, under its newest id."""
        shown: list[tuple[int, list[Any]]] = []
        for newest, members in self._collections(where, args, before_id):
            if after_id is not None and newest <= after_id:
                break
            # Nothing further on can be newer than these.
            if sum(row_id > newest for row_id, _ in shown) >= limit:
                break
            for rows in [members] if len(members) >= 3 else [[row] for row in members]:
                row_id = rows[0][0]
                if (before_id is None or row_id < before_id) and (
                    after_id is None or row_id > after_id
                ):
                    shown.append((row_id, rows))
        return sorted((row for _, rows in sorted(shown)[-limit:] for row in rows), reverse=True)

    def _event_rows(self, rows: Any) -> list[dict[str, Any]]:
        result = []
        for key, event_key, kind, at, source, raw in rows:
            data = self.record("events", key, raw, {})
            if data is not None:
                result.append(
                    {
                        "id": key,
                        "key": event_key,
                        "type": kind,
                        "at": at,
                        "source_id": source,
                        "silent": False,
                        "data": data,
                    }
                )
        return result

    def events_in_collection(
        self, source_id: str | None, observed_at: str, kind: str
    ) -> list[dict[str, Any]]:
        """Non-silent siblings, in delivery order; pre-0.6 rows use their event time."""
        return self._event_rows(
            self.db.execute(
                f"SELECT {_EVENT_COLUMNS} FROM events WHERE silent = 0 "
                f"AND source_id IS ? AND type = ? AND {_COLLECTION} = ? ORDER BY id",
                (source_id, kind, observed_at),
            )
        )

    def recent_event_collections(
        self, limit: int, *, include_changes: bool = False
    ) -> list[dict[str, Any]]:
        """Complete collections for display, so a burst does not consume the row limit."""
        collections = islice(self._collections(self._visible(include_changes), []), limit)
        return self._event_rows(
            sorted((row for _, rows in collections for row in rows), reverse=True)
        )

    def last_event_id(self) -> int:
        row = self.db.execute("SELECT MAX(id) FROM events").fetchone()
        return int(row[0] or 0)

    # ---- Collection nodes ----

    def _node(self, key: str, data: str) -> dict[str, Any] | None:
        node = self._read("nodes", key, data, _NODE_FIELDS)
        if node is not None:
            for name in ("ssh_alias", "command"):
                if not isinstance(node.get(name), str):
                    node[name] = ""
            # Nodes stored before jump hosts existed are collection machines.
            node["mode"] = "jump" if node.get("mode") == "jump" else "collect"
            node["checked_at"] = timestamp(node.get("checked_at"))
            # What a node reported before replies were checked: never shown as is.
            node["version"] = nodes.reported_version(node.get("version"))
            node["drivers"] = nodes.reported_drivers(node.get("drivers")) or []
            node["error"] = checked(node.get("error"))
        return node

    def nodes(self) -> list[dict[str, Any]]:
        rows = self.db.execute("SELECT id, data FROM nodes ORDER BY rowid")
        return [node for node in (self._node(*row) for row in rows) if node is not None]

    def node(self, node_id: str) -> dict[str, Any] | None:
        row = self.db.execute("SELECT id, data FROM nodes WHERE id=?", (node_id,)).fetchone()
        return self._node(*row) if row else None

    def save_node(self, node: dict[str, Any]) -> None:
        with self.transaction():
            self.db.execute(
                "INSERT INTO nodes VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                (node["id"], json.dumps(node)),
            )
        self._repaired("nodes", node["id"])

    def delete_node(self, node_id: str) -> bool:
        with self.transaction():
            deleted = self.db.execute("DELETE FROM nodes WHERE id=?", (node_id,)).rowcount == 1
        self._repaired("nodes", node_id)
        return deleted

    def _snapshot(
        self, source_id: str, encoded: str, *, lifecycle: bool = False
    ) -> tuple[dict[str, Any], bool]:
        snapshot, invalid = _read_snapshot(encoded, lifecycle=lifecycle)
        if invalid:
            self._skip("snapshots", source_id, "malformed snapshot")
        return snapshot, invalid

    def snapshot(self, source_id: str) -> dict[str, Any] | None:
        row = self.db.execute(
            "SELECT data FROM snapshots WHERE source_id = ?", (source_id,)
        ).fetchone()
        return self._snapshot(source_id, row[0], lifecycle=True)[0] if row else None

    def sources(self) -> list[dict[str, Any]]:
        result = []
        for source_id, data in self.db.execute("SELECT id, data FROM sources ORDER BY rowid"):
            source = self._read("sources", source_id, data, _SOURCE_FIELDS)
            if source is None:
                continue
            for key in ("last_success", "last_attempt", "next_due_at"):
                if key in source:
                    source[key] = timestamp(source[key])
            if not isinstance(source.get("options", {}), dict):
                source["options"] = {}
            for key in ("account", "qos", "warnings", "capabilities", "capabilities_seen", "error"):
                kind = (
                    list
                    if key in ("qos", "warnings", "capabilities", "capabilities_seen")
                    else dict
                )
                try:
                    if not isinstance(source.get(key), kind | None):
                        raise ValueError(f"Stored {key} is not a {kind.__name__}")
                    json.dumps(source.get(key), allow_nan=False, ensure_ascii=False).encode("utf-8")
                except (ValueError, UnicodeError):
                    source[key] = [] if kind is list else None
                    source.update(
                        status="error",
                        error={
                            "code": "collection_failed",
                            "detail": "Stored collection metadata is malformed; collect again.",
                        },
                    )
            source["kind"] = driver_kind(source)
            result.append(source)
        return result

    def source(self, source_id: str) -> dict[str, Any] | None:
        return next((item for item in self.sources() if item["id"] == source_id), None)

    def save_source(self, source: dict[str, Any]) -> None:
        stored = {key: value for key, value in source.items() if key not in {"kind", "stale"}}
        previous = self.source(source["id"])
        with self.transaction():
            if previous and any(
                (previous.get(key) or None) != (source.get(key) or None)
                for key in ("driver", "cluster_id", "username", "ssh_alias", "options", "node")
            ):
                self.db.execute("DELETE FROM job_wait_samples WHERE source_id=?", (source["id"],))
            if previous and (previous.get("username") or "") != (source.get("username") or ""):
                self._forget_login(source["id"])
            self.db.execute(
                "INSERT INTO sources VALUES (?, ?) "
                "ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                (source["id"], json.dumps(stored)),
            )
        self._repaired("sources", source["id"])
        self.identity_slots()

    def _forget_login(self, source_id: str) -> None:
        """Drop what was read as a login that has since been corrected, so that none of it
        counts as the new one's: its job lists and its share of past usage. A cluster's nodes
        and machines stay, and past events go on naming the login they happened under."""
        self.db.execute(
            "UPDATE snapshots SET data=json_remove(data, '$.jobs', '$.failures', "
            "'$.lifecycle_pending', '$.lifecycle_ended') WHERE source_id=? AND json_valid(data)",
            (source_id,),
        )
        self.db.execute(
            "UPDATE history SET data=json_remove(data, ?) WHERE json_valid(data)",
            (f'$.by_login."{source_id}"',),
        )

    def delete_source(self, source_id: str) -> bool:
        with self.transaction():
            deleted = self.db.execute("DELETE FROM sources WHERE id=?", (source_id,)).rowcount
            self.db.execute("DELETE FROM snapshots WHERE source_id=?", (source_id,))
            self.db.execute("DELETE FROM job_wait_samples WHERE source_id=?", (source_id,))
        self._repaired("sources", source_id)
        self._repaired("snapshots", source_id)
        self.identity_slots()
        return deleted == 1

    def record_job_waits(self, source: dict[str, Any], jobs: list[dict[str, Any]]) -> None:
        """Retain only usable own-accounting times from normal finished-job collection."""
        if not supports_wait_history(source):
            return
        current = datetime.now(UTC)
        cutoff = (current - timedelta(days=30)).isoformat()
        with self.transaction():
            for job in jobs:
                sample = wait_sample(job, source)
                if sample is None or not cutoff <= sample["ended_at"] <= current.isoformat():
                    continue
                self.db.execute(
                    "INSERT OR REPLACE INTO job_wait_samples VALUES (?, ?, ?, ?, ?)",
                    (
                        source["id"],
                        sample["id"],
                        sample["started_at"],
                        sample["ended_at"],
                        json.dumps(sample),
                    ),
                )
            if expired := self._expiry(30):
                self.db.execute("DELETE FROM job_wait_samples WHERE ended_at < ?", (expired,))

    def save_snapshot(self, source_id: str, snapshot: dict[str, Any]) -> None:
        for key, rows in snapshot.items():
            if not isinstance(rows, list):
                raise ValueError("Snapshot inventory must be a list")
            for row in rows:
                if not isinstance(row, dict):
                    raise ValueError("Invalid collection row")
                validate_row(row, instance=key == "instances")
        old = self.db.execute(
            "SELECT data FROM snapshots WHERE source_id = ?", (source_id,)
        ).fetchone()
        merged = _read_snapshot(old[0])[0] if old else {}
        if "instances" in snapshot:
            previous = {row["id"]: row for row in merged.get("instances", [])}
            listed = [_keep_probe(row, previous.get(row["id"])) for row in snapshot["instances"]]
            source = self.source(source_id)
            interval = timedelta(minutes=2 * source["interval_minutes"]) if source else None
            listed = [dict(row) for row in listed]
            for row in listed:
                row["seen_running_since"] = None
                if instance_lifecycle(row.get("state")) != "held":
                    continue
                at = timestamp(row.get("observed_at"))
                row["seen_running_since"] = at
                old_row = previous.get(row["id"], {})
                old_at = timestamp(old_row.get("observed_at"))
                if (
                    at
                    and old_at
                    and interval is not None
                    and instance_lifecycle(old_row.get("state")) == "held"
                    and timedelta(0)
                    <= datetime.fromisoformat(at) - datetime.fromisoformat(old_at)
                    <= interval
                    and row.get("started_at") == old_row.get("started_at")
                ):
                    row["seen_running_since"] = timestamp(old_row.get("seen_running_since")) or at
            # Keep an unexplained disappearance for one successful listing. A second
            # complete listing confirms absence; partial failures never reach here.
            seen = {row["id"] for row in listed}
            missing = [
                {**row, "state": "missing", "seen_running_since": None}
                for row in merged.get("instances", [])
                if row["id"] not in seen
                and row.get("state") not in {"missing", "terminated", "deleted"}
            ]
            snapshot = {**snapshot, "instances": [*listed, *missing]}
        merged.update(snapshot)
        with self.transaction():
            if "instances" in snapshot:
                for row in snapshot["instances"]:
                    before = previous.get(row["id"], {})
                    if any(
                        row.get(key) != before.get(key)
                        for key in ("state", "started_at", "host", "port", "username")
                    ):
                        self.db.execute(
                            "DELETE FROM instance_samples WHERE instance_id=?", (row["id"],)
                        )
                    if source and source["driver"] in {"vastai", "ssh"} and row["id"] in seen:
                        self._record_instance_sample(
                            row,
                            row,
                            "source" if source["driver"] == "ssh" else "provider",
                            row.get("observed_at"),
                        )
            self.db.execute(
                "INSERT OR REPLACE INTO snapshots VALUES (?, ?)", (source_id, json.dumps(merged))
            )
        self._repaired("snapshots", source_id)

    def _record_instance_sample(
        self, instance: dict[str, Any], reading: dict[str, Any], origin: str, at: str | None
    ) -> None:
        utilization = reading.get("gpu_utilization")
        maximum = reading.get("gpu_utilization_max")
        eligible = (
            instance_lifecycle(instance.get("state")) == "held" and instance.get("gpu_count") != 0
        )
        complete = origin == "provider" or (
            maximum is not None
            and reading.get("gpu_count") is not None
            and reading.get("gpu_observed_count") == reading["gpu_count"]
            and (instance.get("gpu_count") is None or reading["gpu_count"] >= instance["gpu_count"])
        )
        valid_util = (
            isinstance(utilization, int | float)
            and not isinstance(utilization, bool)
            and 0 <= utilization <= 100
        )
        valid_max = maximum is None or (
            isinstance(maximum, int | float)
            and not isinstance(maximum, bool)
            and 0 <= maximum <= 100
        )
        if not eligible or not complete or not valid_util or not valid_max or not timestamp(at):
            # An actual check without complete readings breaks the observation window.
            self.db.execute("DELETE FROM instance_samples WHERE instance_id=?", (instance["id"],))
            return
        self.db.execute(
            "INSERT OR REPLACE INTO instance_samples VALUES (?, ?, ?, ?, ?)",
            (instance["id"], at, utilization, maximum, origin),
        )

    def record_instance_sample(
        self, instance: dict[str, Any], reading: dict[str, Any], at: str
    ) -> None:
        with self.transaction():
            self._record_instance_sample(instance, reading, "probe", at)

    def manual_instances(self) -> list[dict[str, Any]]:
        result = []
        for key, data in self.db.execute("SELECT id, data FROM instances"):
            instance = self._read("instances", key, data, _INSTANCE_FIELDS)
            if instance is not None:
                for name in ("observed_at", "last_probe_attempt"):
                    if name in instance:
                        instance[name] = timestamp(instance[name])
                result.append(instance)
        return result

    def update_cloud_metrics(
        self, instance_id: str, endpoint: dict[str, Any], updates: dict[str, Any]
    ) -> None:
        # A hardware probe updates one endpoint, never the inventory membership. The source's own
        # reading of each GPU stays: a probe leaves out what runs on it.
        updates = {
            key: value for key, value in updates.items() if key not in ("gpus", "gpus_observed_at")
        }
        rows = list(self.db.execute("SELECT source_id, data FROM snapshots"))
        with self.transaction():
            for source_id, encoded in rows:
                snapshot = _read_snapshot(encoded)[0]
                changed = False
                for row in snapshot.get("instances", []):
                    if row["id"] == instance_id and all(
                        row.get(key) == value for key, value in endpoint.items()
                    ):
                        updated = {**row, **updates}
                        try:
                            validate_row(updated, instance=True)
                        except (ValueError, TypeError, UnicodeError) as error:
                            # Dropped for this instance: the source's listing stays readable.
                            logger.warning("Probe result for %s not saved: %s", instance_id, error)
                            continue
                        row.update(updated)
                        changed = True
                if changed:
                    self.db.execute(
                        "UPDATE snapshots SET data=? WHERE source_id=?",
                        (json.dumps(snapshot), source_id),
                    )

    def save_instance(self, instance: dict[str, Any]) -> None:
        old = next((row for row in self.manual_instances() if row["id"] == instance["id"]), {})
        with self.transaction():
            if any(
                old.get(key) != instance.get(key)
                for key in (
                    "host",
                    "port",
                    "username",
                    "identity_file",
                    "existing_alias",
                    "monitoring",
                )
            ):
                self.db.execute(
                    "DELETE FROM instance_samples WHERE instance_id=?", (instance["id"],)
                )
            self.db.execute(
                "INSERT OR REPLACE INTO instances VALUES (?, ?)",
                (instance["id"], json.dumps(instance)),
            )
        self._repaired("instances", instance["id"])
        self.identity_slots()

    def delete_instance(self, instance_id: str) -> bool:
        with self.transaction():
            deleted = self.db.execute("DELETE FROM instances WHERE id=?", (instance_id,)).rowcount
        self._repaired("instances", instance_id)
        self.identity_slots()
        return deleted == 1

    fresh = staticmethod(fresh)

    def dashboard(self) -> dict[str, Any]:
        sources = self.sources()
        for source in sources:
            age = (
                (datetime.now(UTC) - datetime.fromisoformat(source["last_success"])).total_seconds()
                if source.get("last_success")
                else None
            )
            # A disabled source is not collected, so it is never late.
            source["stale"] = (
                source["enabled"]
                and age is not None
                # A collection in the future predates a clock that was set back.
                and not -120 <= age <= source["interval_minutes"] * 66 + 120
            )
        history_sources = [s for s in sources if self.fresh(s, "history")]
        history_ids = {source["id"] for source in history_sources}
        # One job/node observed through two login identities must count only once.
        jobs: dict[str, Any] = {}
        nodes: dict[str, Any] = {}
        instances: dict[str, Any] = {}
        failures: dict[str, Any] = {}
        observations: dict[str, list[dict[str, Any]]] = {"jobs": [], "nodes": [], "instances": []}
        source_by_id = {s["id"]: s for s in sources}

        def observation_rank(item: dict[str, Any], capability: str) -> tuple[bool, bool, str]:
            source = source_by_id.get(item.get("source_id", ""), {})
            return (
                bool(source and fresh(source, capability)),
                bool(source.get("enabled")),
                item.get("observed_at") or "",
            )

        stored = dict(self.db.execute("SELECT source_id, data FROM snapshots"))
        for source_id in self._snapshots.keys() - stored.keys():
            self._snapshots.pop(source_id, None)
        for source_id, encoded in stored.items():
            snapshot, invalid = self._cached_snapshot(source_id, encoded)
            if invalid:
                for source in sources:
                    if source["id"] == source_id:
                        source.update(
                            status="error",
                            error={
                                "code": "collection_failed",
                                "detail": "Stored snapshot contains malformed rows; collect again.",
                            },
                        )
                history_ids.discard(source_id)
            for key, target in (("jobs", jobs), ("nodes", nodes), ("instances", instances)):
                rows = [{"source_id": source_id, **item} for item in snapshot.get(key, [])]
                observations[key].extend(rows)
                for item in rows:
                    previous = target.get(item["id"])
                    if not previous or observation_rank(item, key) >= observation_rank(
                        previous, key
                    ):
                        target[item["id"]] = item
            # Failures are a 24-hour window as of the last collection; only a fresh
            # collection may show them as recent.
            if source_id in history_ids:
                for item in snapshot.get("failures", []):
                    failures.setdefault(item["id"], dict(item))
        history_sources = [source for source in history_sources if source["id"] in history_ids]
        manual = [
            {"source_id": "manual", "manual": True, **item, "state": manual_state(item)}
            for item in self.manual_instances()
        ]
        instances.update({item["id"]: item for item in manual})
        observations["instances"].extend(manual)
        settings = self.settings()
        current = datetime.now(UTC)
        samples: dict[str, list[dict[str, Any]]] = {}
        for iid, at, util, maximum, origin in self.db.execute(
            "SELECT instance_id, at, gpu_util, gpu_util_max, origin FROM instance_samples "
            "WHERE at >= ? ORDER BY at",
            ((current - timedelta(days=7)).isoformat(),),
        ):
            samples.setdefault(iid, []).append(
                {"at": at, "gpu_util": util, "gpu_util_max": maximum, "origin": origin}
            )
        for item in instances.values():
            source = source_by_id.get(item.get("source_id"), {})
            item["console_url"] = None
            if source:
                try:
                    template = getattr(drivers.get(source["driver"]), "console_url", None)
                except SourceError:
                    template = None
                item["console_url"] = provider_console_url(
                    template,
                    item["id"].removeprefix(source["cluster_id"] + ":"),
                    item.get("region"),
                )
            readings = samples.get(item["id"], [])
            if (source and not source["enabled"]) or (
                item.get("manual") and not item.get("monitoring")
            ):
                readings = []
            origin = readings[-1]["origin"] if readings else None
            interval = (
                PROBE_INTERVAL.total_seconds() / 60
                if origin == "probe" and source.get("driver") != "ssh"
                else source.get("interval_minutes", 10)
            )
            item["low_use"] = low_use(
                item,
                readings,
                now=current,
                interval_minutes=interval,
                threshold=settings["low_use_threshold"],
                window_minutes=settings["low_use_window_minutes"],
            )
        history = self.history(24)
        for node in nodes.values():
            node.update(node_health_fields(node, source_by_id.get(node["source_id"], {})))
        first = self.db.execute("SELECT MIN(at) FROM history").fetchone()[0]
        data = {
            "mode": "live",
            "record_since": timestamp(first),
            "identity_slots": self.identity_slots(),
            "low_use_settings": {
                "threshold": settings["low_use_threshold"],
                "window_minutes": settings["low_use_window_minutes"],
            },
            "cost_limits": settings["cost_limits"],
            **freshness(sources),
            "collecting": [],
            "sources": sources,
            "jobs": list(jobs.values()),
            "nodes": list(nodes.values()),
            "instances": list(instances.values()),
            "history": history,
            "updated_at": max(
                [s["last_success"] for s in sources if s.get("last_success")]
                + [row["observed_at"] for row in instances.values() if row.get("observed_at")],
                default=None,
            ),
            "refreshing": False,
            "recent_failures": sorted(
                failures.values(), key=lambda job: (job.get("end") or "", job["id"]), reverse=True
            ),
            "failure_history_sources": [source["id"] for source in history_sources],
            "failure_history_observed_at": min(
                (source["last_success"] for source in history_sources), default=None
            ),
        }

        data["summary"] = summarize({**data, **observations})
        data["wait_history"] = self._wait_history(sources, current)
        return data

    def _cached_snapshot(self, source_id: str, encoded: str) -> tuple[dict[str, Any], bool]:
        """A snapshot validated once for as long as its stored text stays the same.
        It is shared between reads: copy a row before changing it."""
        cached = self._snapshots.get(source_id)
        if cached is None or cached[0] != encoded:
            cached = (encoded, *_read_snapshot(encoded, lifecycle=False))
            self._snapshots[source_id] = cached
        if cached[2]:
            self._skip("snapshots", source_id, "malformed snapshot")
        return cached[1], cached[2]

    def _wait_history(self, sources: list[dict[str, Any]], current: datetime) -> dict[str, Any]:
        """Kept until a write, or until a sample enters or leaves the 30 days."""
        state = self._state()
        cached = self._waits.get(None)
        if cached and cached[0] == state and cached[1] <= current < cached[2]:
            return cached[3]
        window = timedelta(days=30)
        samples = [
            json.loads(row[0])
            for row in self.db.execute(
                "SELECT data FROM job_wait_samples WHERE ended_at >= ?",
                ((current - window).isoformat(),),
            )
        ]
        changes = (datetime.fromisoformat(sample["ended_at"]) for sample in samples)
        until = min(
            (ended if ended > current else ended + window for ended in changes),
            default=datetime.max.replace(tzinfo=UTC),
        )
        summary = summarize_waits(sources, samples, now=current)
        self._waits[None] = (state, current, until, summary)
        return summary

    def history(self, hours: int, max_points: int = 600) -> list[dict[str, Any]]:
        """Points of the last ``hours``, thinned to at most ``max_points``.

        Thinning keeps the latest point of each time bucket rather than averaging, so a
        gap (unknown) stays a gap and is never blended into a number.
        """
        since = (datetime.now(UTC) - timedelta(hours=hours)).isoformat()
        rows = []
        for at, data in self.db.execute(
            "SELECT at, data FROM history WHERE at >= ? ORDER BY at", (since,)
        ):
            row = self._point(at, data)
            if row is not None and timestamp(row["at"]) is None:
                self._skip("history", at, "no valid at")
            elif row is not None:
                rows.append({key: value for key, value in row.items() if key not in BREAKDOWNS})
        if len(rows) <= max_points:
            return rows
        bucket = hours * 3600 / max_points
        kept: dict[int, dict[str, Any]] = {}
        for row in rows:
            index = int(datetime.fromisoformat(row["at"]).timestamp() // bucket)
            kept[index] = row
        # A sliding window can overlap an extra absolute bucket; keep the newest ones.
        return [kept[index] for index in sorted(kept)[-max_points:]]

    def _point(self, at: str, data: str) -> Any:
        """A history row, decoded once within a threaded read however many parts use it."""
        if self._points is None:
            return self._read("history", at, data, {"at": str})
        if at not in self._points:
            self._points[at] = self._read("history", at, data, {"at": str})
        return self._points[at]

    def _usage_points(self, hours: int, end: datetime) -> list[dict[str, Any]]:
        """Raw points of the range, with the one before it that may still hold across its start."""
        since = end - timedelta(hours=hours, seconds=HOLD_SECONDS)
        points = []
        for at, data in self.db.execute(
            "SELECT at, data FROM history WHERE at >= ? AND at <= ? ORDER BY at",
            (since.isoformat(), end.isoformat()),
        ):
            row = self._point(at, data)
            if row is not None and timestamp(row["at"]) is not None:
                points.append(row)
        return points

    def history_rollups(
        self, hours: int, end: datetime | None = None, dashboard: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        """Usage by group in hourly periods, as the Cost page shows it; pass the ``dashboard``
        where one is at hand."""
        end = end or datetime.now(UTC)
        rollups = rollup_history(self._usage_points(hours, end), hours, end=end)
        return add_unread(rollups, dashboard or self.dashboard())

    def history_breakdowns(self, hours: int, end: datetime | None = None) -> dict[str, Any]:
        end = end or datetime.now(UTC)
        return breakdown_history(self._usage_points(hours, end), hours, self.dashboard(), end=end)

    def history_chart(self, hours: int, end: datetime, current: datetime) -> dict[str, Any]:
        points = []
        for at, data in self.db.execute(
            "SELECT at, data FROM history WHERE julianday(at) >= julianday(?) "
            "AND julianday(at) <= julianday(?) ORDER BY at",
            ((end - timedelta(hours=hours)).isoformat(), end.isoformat()),
        ):
            row = self._point(at, data)
            if row is not None and timestamp(row["at"]) is not None:
                points.append(row)
        preceding = self.db.execute(
            "SELECT at, data FROM history WHERE julianday(at) < julianday(?) "
            "ORDER BY at DESC LIMIT 1",
            ((end - timedelta(hours=hours)).isoformat(),),
        ).fetchone()
        if preceding:
            row = self._point(*preceding)
            if row is not None and timestamp(row["at"]) is not None:
                points.insert(0, row)
        return chart_history(points, hours, end=end, current=current)

    def record_history(self) -> dict[str, Any]:
        """Add a point; return the dashboard it was taken from, so callers need not build it
        again."""
        dashboard = self.dashboard()
        summary = dashboard["summary"]
        point = {
            "at": now(),
            "allocated_gpus": summary["allocated"],
            "known_allocated_gpus": summary["known_allocated"],
            "unknown_allocation_sources": summary["unknown_allocation_sources"],
            "gpu_utilization": summary["utilization"],
            "coverage_count": summary["covered"],
            "by_group": group_history(dashboard),
            "by_login": login_history(dashboard),
            "by_account": account_history(dashboard),
            "by_machine": machine_history(dashboard),
            "chart_coverage": chart_observation(dashboard),
        }
        with self.transaction():
            self.db.execute("INSERT INTO history VALUES (?, ?)", (point["at"], json.dumps(point)))
            if cutoff := self._expiry(30):
                self.db.execute("DELETE FROM job_wait_samples WHERE ended_at < ?", (cutoff,))
                self.db.execute("DELETE FROM instance_samples WHERE at < ?", (self._expiry(7),))
                self._trim_history()
        return dashboard

    def _trim_history(self) -> None:
        """Keep two months, for a month and the one it is compared with. Past the 32 days of
        the longest period, one point in ten minutes is enough and keeps the database small."""
        self.db.execute("DELETE FROM history WHERE at < ?", (self._expiry(63),))
        older = self._expiry(32)
        self.db.execute(
            "DELETE FROM history WHERE at < ? AND at NOT IN (SELECT MIN(at) FROM history "
            "WHERE at < ? GROUP BY CAST(strftime('%s', at) AS INTEGER) / 600)",
            (older, older),
        )

    def backup(self, directory: Path, keep: int = 10) -> Path:
        """Write a consistent, checked copy; then keep the newest ``keep`` made this way."""
        return backups.write(self.db, directory, backups.MANUAL, keep)
