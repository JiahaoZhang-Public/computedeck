"""Independent, bounded background collection. API requests only read committed snapshots."""

import asyncio
import logging
import math
from collections.abc import Callable, Coroutine
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from typing import Any

from . import attention, drivers, events, nodes, routes
from .drivers import ssh
from .errors import SourceError, message
from .hardware import probe_instance
from .plugins import PluginContext, Runtime
from .ssh_config import validate_alias, write_config
from .store import PROBE_INTERVAL, Store, manual_state, now

logger = logging.getLogger("computedeck")
# Settings whose change means an in-flight result belongs to an old connection.
CONNECTION_KEYS = ("ssh_alias", "enabled", "credential", "username", "options", "node")
LONGEST_BACKOFF = 1800
PERCENTAGES = ("gpu_utilization", "gpu_utilization_max", "cpu_utilization", "memory_utilization")
# What a check may change on an instance a source lists. The source stays the authority for
# its inventory, its GPUs in use and when it was listed.
LISTED_PROBE_FIELDS = ("ssh_status", "ssh_error", "gpu_observed_count", *PERCENTAGES)
# Settings of a node whose change means an in-flight result belongs to an old connection.
NODE_KEYS = ("ssh_alias", "command", "mode")


def measured(instance_id: str, result: dict[str, Any]) -> dict[str, Any]:
    """A probe result with each impossible percentage left unknown, never stored.

    A container can report more memory available than in total: below 0 percent.
    """
    for key in PERCENTAGES:
        value = result.get(key)
        if value is not None and not (
            isinstance(value, int | float)
            and not isinstance(value, bool)
            and math.isfinite(value)
            and 0 <= value <= 100
        ):
            logger.warning("Probe of %s measured %s %r; left unknown", instance_id, key, value)
            result[key] = None
    return result


class NodeChanged(Exception):
    """The collection node was edited or deleted while its request was running."""


class ProbeConflict(Exception):
    """The instance changed or is already being checked."""


class Collector:
    def __init__(self, runtime: Runtime, *, contexts: list[PluginContext] | None = None) -> None:
        self.runtime = runtime
        self.contexts = contexts or []
        self.pending: set[str] = set()
        self.probes: set[str] = set()
        self.probe_semaphore = asyncio.Semaphore(2)
        self.tasks: set[asyncio.Task[Any]] = set()
        self._faults: dict[str, Any] | None = None

    @property
    def store(self) -> Store:
        return self.runtime.store

    def service_state(self) -> dict[str, Any]:
        """What attention needs from the running service rather than from the database."""
        return {
            "loop_errors": dict(self.runtime.loop_errors),
            "plugin_status": {
                context.id: {**context.status(), "enabled": context.enabled}
                for context in self.contexts
            },
        }

    def attention_items(
        self,
        dashboard: dict[str, Any] | None = None,
        *,
        store: Store | None = None,
        service: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """``store`` and ``service`` let a threaded read pass its own snapshot of both."""
        store = store or self.store
        state = store.attention_state()
        return attention.derive(
            store.dashboard() if dashboard is None else dashboard,
            [drivers.describe(name) for name in drivers.names()],
            now=datetime.fromisoformat(now()),
            state=state,
            unreadable_rows=store.unreadable_rows(),
            **(service or self.service_state()),
        )

    def clear_resolved_attention(self, dashboard: dict[str, Any] | None = None) -> None:
        state = self.store.attention_state()
        # Invalid acknowledgement rows are disposable, unlike collected records.
        self.store.delete_attention_state(list(self.store.unreadable.get("attention_state", ())))
        if not state:
            return
        current = {item["key"]: item["fingerprint"] for item in self.attention_items(dashboard)}
        self.store.delete_attention_state(
            [key for key, saved in state.items() if current.get(key) != saved["fingerprint"]]
        )

    def try_clear_resolved_attention(self, dashboard: dict[str, Any] | None = None) -> None:
        try:
            self.clear_resolved_attention(dashboard)
        except Exception:
            logger.exception("Attention cleanup failed")

    def spawn(self, coroutine: Coroutine[Any, Any, Any]) -> asyncio.Task[Any]:
        task = asyncio.create_task(coroutine)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    def enqueue(self, source_id: str) -> bool:
        if source_id in self.pending:
            return False
        self.pending.add(source_id)
        self.spawn(self.collect(source_id))
        return True

    def clear_inactive_commit_errors(self) -> None:
        """Deleted and disabled sources no longer have a commit to retry."""
        enabled = {source["id"] for source in self.store.sources() if source["enabled"]}
        prefix = "collector:commit:"
        for key in list(self.runtime.loop_errors):
            if key.startswith(prefix) and key.removeprefix(prefix) not in enabled:
                self.runtime.loop_errors.pop(key, None)

    async def collect(self, source_id: str) -> None:
        try:
            source = self.store.source(source_id)
            if not source or not source["enabled"]:
                self.clear_inactive_commit_errors()
                return
            # The cluster first: logins waiting for one slow cluster must not take the
            # slots that the other clusters could use.
            async with self.runtime.cluster_lock(source["cluster_id"]), self.runtime.semaphore:
                await self._collect(source_id)
                self.runtime.loop_errors.pop(f"collector:commit:{source_id}", None)
        except Exception as error:
            self.runtime.report(f"collector:commit:{source_id}", error)
            logger.exception("Collection could not be committed for %s", source_id)
        finally:
            self.pending.discard(source_id)

    async def _collect(self, source_id: str) -> None:
        source = self.store.source(source_id)
        if not source or not source["enabled"]:
            return
        status_before = source.get("status")
        if (source.get("error") or {}).get("code") == "collection_interrupted":
            status_before = "ready"
        source.update(status="syncing", last_attempt=now())
        self.store.save_source(source)
        changes: list[dict[str, Any]] = []
        batch = None
        try:
            old = self.store.snapshot(source_id)
            # An upgrade needs a full history baseline even with a recent 0.5 success.
            collection_source = (
                {**source, "last_success": None}
                if not old or "lifecycle_pending" not in old
                else source
            )
            batch = await asyncio.wait_for(self._batch(collection_source), timeout=120)
            batch.validate_rows()
            current = self.store.source(source_id)
            if not current or any(current.get(key) != source.get(key) for key in CONNECTION_KEYS):
                # The response belongs to a deleted source or an old connection. New
                # settings are collected on the next scheduler tick.
                return
            # A refresh may finish after waking, before the next scheduler tick.
            self.store.record_heartbeat(now())
            changes = events.collected(
                {**source, "status_before": status_before},
                old,
                batch,
                first=not source.get("last_success"),
                service_gap=self.store.service_gap(),
            )
            # See backups._silence: these endings and starts may have been announced already.
            if source.pop("restored", False):
                for event in changes:
                    if event["type"].startswith("job."):
                        event["silent"] = True
            source.update(
                status="ready",
                last_success=now(),
                error=None,
                failures=0,
                capabilities=batch.capabilities,
                history_window_seconds=batch.history_window_seconds,
                capabilities_seen=sorted(
                    set(source.get("capabilities_seen", []))
                    | set(source.get("capabilities", []))
                    | set(batch.capabilities)
                ),
                warnings=batch.warnings,
                cluster_state=batch.cluster_state,
            )
            if batch.qos is not None:
                source["qos"] = batch.qos
            if "qos_access" not in batch.capabilities:
                source["qos"] = [{**entry, "access": "unknown"} for entry in source.get("qos", [])]
            if batch.account is not None:
                source["account"] = {**batch.account, "observed_at": now()}
        except NodeChanged:
            current = self.store.source(source_id)
            if current and all(current.get(key) == source.get(key) for key in CONNECTION_KEYS):
                current.update(status=status_before, next_due_at=now())
                self.store.save_source(current)
            return
        except Exception as error:
            batch = None
            source.update(
                status="error", error=_error(error), failures=source.get("failures", 0) + 1
            )
            changes = events.failed({**source, "status_before": status_before}, source["error"])
        source["next_due_at"] = _next_due(source)
        current = self.store.source(source_id)
        if not current or any(current.get(key) != source.get(key) for key in CONNECTION_KEYS):
            # Deleted, or reconnected while this attempt ran: the edit already reset the
            # source, and this attempt's outcome describes the old connection.
            return
        # Keep other edits made meanwhile, and collect again under the new settings.
        if any(current.get(key) != source.get(key) for key in ("interval_minutes", "name")):
            source.update(interval_minutes=current["interval_minutes"], name=current["name"])
            source["next_due_at"] = now()
        # Together or not at all: after a lost write the next collection sees the same
        # change again, so no start or ending is missed.
        try:
            with self.store.transaction():
                # Only a successful collection replaces the last good snapshot.
                if batch is not None:
                    self.store.save_snapshot(source_id, batch.snapshot())
                self.store.save_source(source)
                if changes:
                    self.store.add_events(changes)
        except Exception as error:
            self._record_unsaved(source_id, status_before, error)
            return
        if batch is not None and batch.finished is not None and "history" in batch.capabilities:
            try:
                self.store.record_job_waits(source, batch.finished)
            except Exception as error:
                # Do not log the exception text: a storage error can contain row data.
                logger.warning("Could not record wait history (%s)", type(error).__name__)
        dashboard = None
        if source["status"] == "ready":
            dashboard = self.store.record_history()
            write_config(dashboard["instances"], self.runtime.data_dir)
        self.try_clear_resolved_attention(dashboard)

    def _record_unsaved(self, source_id: str, status_before: Any, error: Exception) -> None:
        """A result that could not be stored is a failed collection, with the same backoff."""
        # The type only: a storage error can contain row data.
        kind = type(error).__name__
        logger.warning("Could not save the collection of %s (%s)", source_id, kind)
        source = self.store.source(source_id)
        if not source:
            return
        failure = message("collection_failed", detail=f"could not be saved ({kind})")
        source.update(status="error", error=failure, failures=source.get("failures", 0) + 1)
        source["next_due_at"] = _next_due(source)
        with self.store.transaction():
            self.store.save_source(source)
            self.store.add_events(
                events.failed({**source, "status_before": status_before}, failure)
            )
        self.try_clear_resolved_attention()

    async def _batch(self, source: dict[str, Any]) -> drivers.Batch:
        """Collect here, on the node the source names, or here through its jump host."""
        node_id = source.get("node") or ""
        if not node_id:
            return await drivers.get(source["driver"]).collect(source)
        node = self.store.node(node_id)
        if node is None:
            raise SourceError("node_not_found", node=node_id)

        def current_node() -> dict[str, Any]:
            current = self.store.node(node_id)
            if current is None or any(current.get(key) != node.get(key) for key in NODE_KEYS):
                raise NodeChanged
            return current

        if routes.mode(node) == "jump":
            return await self._through(node, source, current_node)
        try:
            batch = await nodes.collect(node, source)
        except SourceError as error:
            current = current_node()
            if error.code.startswith("node_"):
                self.store.save_node({**current, "status": "error", "error": error.message()})
            raise
        current = current_node()
        self.store.save_node({**current, "status": "ok", "error": None, "last_collected_at": now()})
        return batch

    async def _through(
        self,
        node: dict[str, Any],
        source: dict[str, Any],
        current_node: Callable[[], dict[str, Any]],
    ) -> drivers.Batch:
        """Collect here with every SSH connection going through the jump host ``node``."""
        try:
            jump = validate_alias(node["ssh_alias"])
        except ValueError as error:
            raise SourceError("route_unreachable", str(error), node=node["name"]) from None
        try:
            with ssh.through(jump):
                batch = await drivers.get(source["driver"]).collect(source)
        except Exception as error:
            # The jump host is reached on its own once, to say which hop failed.
            failure = await routes.blame(node, error)
            current = current_node()
            state: dict[str, Any]
            if isinstance(failure, SourceError) and failure.code == "route_unreachable":
                state = {"status": "error", "error": failure.message()}
            else:
                state = {"status": "ok", "error": None}
            self.store.save_node({**current, **state, "checked_at": now()})
            raise failure from None
        current = current_node()
        checked = now()
        self.store.save_node(
            {
                **current,
                "status": "ok",
                "error": None,
                "checked_at": checked,
                "last_collected_at": checked,
            }
        )
        return batch

    async def probe(self, instance_id: str) -> dict[str, Any]:
        instance = self._instance(instance_id)
        if instance is None:
            raise LookupError(instance_id)
        if instance_id in self.probes:
            raise ProbeConflict("probe_in_progress")
        self.probes.add(instance_id)
        endpoint = {
            key: instance.get(key)
            for key in ("host", "port", "username", "identity_file", "existing_alias")
        }

        def persist(updates: dict[str, Any]) -> dict[str, Any]:
            current = (
                next(
                    (row for row in self.store.manual_instances() if row["id"] == instance_id), None
                )
                if instance.get("manual")
                else self._instance(instance_id)
            )
            if not current or any(current.get(key) != value for key, value in endpoint.items()):
                raise ProbeConflict("endpoint_changed")
            if instance.get("manual"):
                current.update(updates, last_probe_attempt=attempt)
                self.store.save_instance(current)
                return {
                    **current,
                    "source_id": "manual",
                    "manual": True,
                    "state": manual_state(current),
                }
            else:
                listed = {key: updates[key] for key in LISTED_PROBE_FIELDS if key in updates}
                current.update(listed, last_probe_attempt=attempt)
                self.store.update_cloud_metrics(
                    instance_id, endpoint, {**listed, "last_probe_attempt": attempt}
                )
            return current

        try:
            async with self.probe_semaphore:
                for retry in range(2):
                    attempt = now()
                    try:
                        result = measured(
                            instance_id,
                            await asyncio.wait_for(self._probe(instance), timeout=45),
                        )
                        break
                    except SourceError as error:
                        if retry or error.code not in {"ssh_timeout", "ssh_closed"}:
                            raise
                        await asyncio.sleep(2)
                        current = self._instance(instance_id)
                        if not current or any(
                            current.get(key) != value for key, value in endpoint.items()
                        ):
                            raise ProbeConflict("endpoint_changed") from None
            current = persist({**result, "ssh_error": None})
            self.store.record_instance_sample(current, result, result.get("observed_at") or attempt)
            dashboard = self.store.record_history()
        except ProbeConflict:
            raise
        except Exception as error:
            persist({"ssh_status": "error", "ssh_error": _error(error)})
            self.try_clear_resolved_attention()
            raise
        else:
            self.try_clear_resolved_attention(dashboard)
            return current
        finally:
            self.probes.discard(instance_id)

    async def _probe(self, instance: dict[str, Any]) -> dict[str, Any]:
        """Check an instance, through the jump host of the source that lists it, if any."""
        source = self.store.source(instance.get("source_id") or "")
        node = self.store.node(source.get("node") or "") if source else None
        jump = routes.jump_alias(node)
        if source and source["driver"] == "ssh":
            instance = {**instance, "login": source["username"]}
        if node is None or jump is None:
            return await probe_instance(instance)
        try:
            with ssh.through(jump):
                return await probe_instance(instance)
        except SourceError as error:
            raise await routes.blame(node, error) from None

    def _instance(self, instance_id: str) -> dict[str, Any] | None:
        return next(
            (row for row in self.store.dashboard()["instances"] if row["id"] == instance_id), None
        )

    def recover(self) -> None:
        for source in self.store.sources():
            if source.get("status") == "syncing":
                # A source that was already failing keeps its error, so the next result
                # is compared with that and not with an interrupted healthy collection.
                error = source.get("error") or message("collection_interrupted")
                source.update(status="error", error=error, next_due_at=now())
                self.store.save_source(source)

    def _record_faults(self) -> None:
        """Keep what only this process knows where the terminal commands can read it."""
        plugins: dict[str, dict[str, Any]] = {}
        for context in self.contexts:
            status = context.status()
            plugins[context.id] = {
                "enabled": context.enabled,
                **{key: status[key] for key in ("error", "delivery_failures") if key in status},
            }
        faults = {"loop_errors": dict(self.runtime.loop_errors), "plugins": plugins}
        # The first pass also writes "none", which clears what an earlier run left.
        if faults != self._faults:
            self.store.record_faults(faults)
            self._faults = faults

    async def run(self) -> None:
        while True:
            try:
                self._schedule()
                self.runtime.loop_errors.pop("collector:schedule", None)
            except Exception as error:
                self.runtime.report("collector:schedule", error)
                # One bad row must not stop collection for every other source.
                logger.exception("Scheduling pass failed")
            try:
                self._record_faults()
            except Exception:
                logger.exception("Could not record the service's faults")
            await asyncio.sleep(15)

    def _schedule(self) -> None:
        self._heartbeat()
        for source in self.store.sources():
            if source["enabled"] and _due(source):
                self.enqueue(source["id"])
        self.probe_monitored()

    def probe_monitored(self, *, due: bool = True) -> bool:
        """Start a check of each machine with automatic reading that is due one, or of every
        one when the reader asks. True if any was started."""
        started = False
        for instance in self.store.manual_instances():
            if not instance.get("monitoring") or instance["id"] in self.probes:
                continue
            attempted = instance.get("last_probe_attempt")
            # An attempt in the future was made before the clock was set back.
            if (
                due
                and attempted
                and abs(datetime.now(UTC) - datetime.fromisoformat(attempted)) < PROBE_INTERVAL
            ):
                continue
            self.spawn(self._auto_probe(instance["id"]))
            started = True
        return started

    def _heartbeat(self) -> None:
        self.store.record_heartbeat(now())

    async def _auto_probe(self, instance_id: str) -> None:
        with suppress(Exception):
            await self.probe(instance_id)

    async def close(self, seconds: float | None = None) -> None:
        """Cancel collections and probes in flight; wait for them at most ``seconds``."""
        for task in list(self.tasks):
            task.cancel()
        if self.tasks:
            await asyncio.wait(list(self.tasks), timeout=seconds)


def _next_due(source: dict[str, Any]) -> str:
    delay = source["interval_minutes"] * 60
    if source.get("failures", 0):
        delay = max(delay, min(LONGEST_BACKOFF, 60 * 2 ** min(source["failures"], 5)))
    return (datetime.now(UTC) + timedelta(seconds=delay)).isoformat()


def _due(source: dict[str, Any]) -> bool:
    due = source.get("next_due_at")
    if not due:
        return True
    ahead = (datetime.fromisoformat(due) - datetime.now(UTC)).total_seconds()
    # Further ahead than any delay this service sets: the clock was set back meanwhile.
    return ahead <= 0 or ahead > max(LONGEST_BACKOFF, source["interval_minutes"] * 60)


def _error(error: BaseException) -> dict[str, Any]:
    if isinstance(error, SourceError):
        return error.message()
    if isinstance(error, TimeoutError):
        return message("timeout")
    return message("collection_failed", detail=f"{type(error).__name__}: {str(error)[:300]}")
