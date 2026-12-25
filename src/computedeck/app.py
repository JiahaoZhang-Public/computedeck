"""Loopback API, background collection and optional plugins on one service."""

import asyncio
import errno
import fcntl
import hashlib
import json
import logging
import os
import platform
import re
import secrets
import socket
import sqlite3
import sys
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from contextlib import aclosing, asynccontextmanager, closing, nullcontext, suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import parse_qs

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.utils import is_body_allowed_for_status_code
from pydantic import BaseModel, Field, StrictBool, ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import (
    auth,
    backups,
    credentials,
    demo,
    discovery,
    drivers,
    evidence,
    marketplace,
    nodes,
    paths,
    routes,
    ssh_hosts,
    toolbox,
)
from . import plugins as plugin_host
from .collector import NODE_KEYS, Collector, ProbeConflict
from .demo import delivery_status as demo_delivery_status
from .demo import demo_chart_history
from .demo import now as demo_now
from .errors import SourceError, message
from .events import (
    CHANGE_TYPES,
    GAP_TYPES,
    STANDING_TYPES,
    TYPES,
    filter_events,
    group_events,
)
from .history import BREAKDOWNS, add_unread, breakdown_history, chart_history, rollup_history
from .records import (
    InstanceInput,
    SettingsInput,
    SourceInput,
    SourceUpdate,
    instance_id,
    instance_record,
    keep_instance_probe,
    name_digest,
    slug,
    source_record,
    unused_id,
    wide_letters,
)
from .ssh_config import (
    install_config,
    quote_path,
    render_config,
    validate_alias,
    write_config,
)
from .store import Store, now
from .tools.notify import delivery_status
from .versions import core_version

logger = logging.getLogger("computedeck")
# How long stopping waits for requests in flight, then for background work to end.
SHUTDOWN_SECONDS = 10


class RefreshInput(BaseModel):
    source_id: str | None = None


class AttentionInput(BaseModel):
    action: Literal["acknowledge", "snooze", "clear"]
    fingerprint: str | None = None
    until: Literal["1h", "tomorrow"] | None = None


class ConfirmInput(BaseModel):
    confirm: bool


class AccessTokenInput(BaseModel):
    required: StrictBool


class DiscoverInput(BaseModel):
    aliases: list[str] = Field(min_length=1, max_length=discovery.MAX_ALIASES)


class BulkInput(BaseModel):
    # Validated one by one, so that one bad entry does not refuse the others.
    sources: list[dict[str, Any]] = Field(min_length=1, max_length=discovery.MAX_ALIASES)


class EncodableJSON(JSONResponse):
    """JSON that can always be sent: text UTF-8 cannot encode (a lone surrogate) is escaped."""

    def render(self, content: Any) -> bytes:
        try:
            return super().render(content)
        except UnicodeEncodeError:
            return json.dumps(content, allow_nan=False, separators=(",", ":")).encode()


# The encoder alone, without a response around each row.
_render = EncodableJSON(None).render


def encoded(content: Any) -> bytes:
    """The bytes to send. Stored rows are JSON already; converting is only for other values,
    and costs many times the encoding."""
    try:
        return _render(content)
    except TypeError:
        return _render(jsonable_encoder(content))


def revised_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Content revisions let the browser keep unchanged rows across full replies."""
    return [{**row, "rev": hashlib.sha256(encoded(row)).hexdigest()[:16]} for row in rows]


def poll_response(result: dict[str, Any] | list[dict[str, Any]], since: str | None) -> Response:
    # Include time-derived state, not just database writes. Reuse the serialized bytes.
    body = encoded(result)
    token = hashlib.sha256(body).hexdigest()[:16]
    headers = {"X-ComputeDeck-Since": token}
    if since == token:
        return EncodableJSON({"unchanged": True, "token": token}, headers=headers)
    if isinstance(result, dict):
        body = body[:-1] + f',"token":"{token}"}}'.encode()
    # Array endpoints keep their 0.7 JSON shape; their token travels in the header.
    return Response(content=body, media_type="application/json", headers=headers)


def dashboard_response(result: dict[str, Any], since: str | None) -> Response:
    result["attention_count"] = sum(item["muted"] is None for item in result["attention"])
    for key in (
        "sources",
        "jobs",
        "instances",
        "nodes",
        "recent_failures",
        "attention",
        "history",
    ):
        if key in result:
            result[key] = revised_rows(result[key])
    return poll_response(result, since)


def encodable(body: bytes) -> bool:
    """False when a JSON body holds text UTF-8 cannot encode, which nothing could store or send."""
    try:
        json.dumps(json.loads(body), ensure_ascii=False).encode("utf-8")
    except UnicodeEncodeError:
        return False
    except (ValueError, RecursionError):
        # Not JSON at all: the route itself rejects it.
        pass
    return True


def validate_source(source: dict[str, Any], node: dict[str, Any] | None = None) -> None:
    try:
        driver = drivers.get(source["driver"])
        if source.get("credential"):
            if source.get("node") and routes.mode(node) == "collect":
                # Resolved on the node, which may have schemes this machine lacks. A jump
                # host only carries SSH: its sources' credentials resolve here.
                if not re.fullmatch(r"[a-z][a-z0-9-]*:[^\s]{1,250}", source["credential"]):
                    raise SourceError(
                        "invalid_credential_reference", reference=source["credential"]
                    )
            else:
                credentials.validate_reference(source["credential"])
        if source["enabled"]:
            driver.validate(source)
    except SourceError as error:
        raise HTTPException(422, error.message()) from None


async def open_store(data_dir: Path) -> Store:
    """The database of this data directory, copied first if another version wrote it."""
    path, copies, version = data_dir / backups.DATABASE, data_dir / "backups", core_version()
    try:
        await asyncio.to_thread(backups.before_upgrade, path, copies, version)
    except (backups.Damaged, OSError, sqlite3.Error) as error:
        logger.warning("The database was not copied before this upgrade: %s", error)
    store = Store(path)
    if not store.sources() and backups.copies(copies):
        logger.warning("The database is empty, but there are backups: computedeck restore")
    store.record_version(version)
    return store


def check_node(store: Store, source: dict[str, Any]) -> dict[str, Any] | None:
    """The node a source names, if any; 422 when it is missing or cannot carry it."""
    if not source.get("node"):
        return None
    node = store.node(source["node"])
    if node is None:
        raise HTTPException(422, message("node_not_found", node=source["node"]))
    if routes.mode(node) == "jump" and not routes.applies(source):
        # A jump host carries SSH connections; this source makes none.
        raise HTTPException(422, message("route_not_applicable", node=node["name"]))
    return node


def has_login(sources: list[dict[str, Any]], cluster_id: str, login: str) -> bool:
    return any(s["cluster_id"] == cluster_id and s.get("username") == login for s in sources)


def create_source(store: Store, body: SourceInput) -> dict[str, Any]:
    """Save a new source and record it; its first collection is due at once."""
    try:
        source = source_record(body)
    except ValueError as error:
        raise HTTPException(422, message(str(error))) from None
    cluster_id = source["cluster_id"]
    sources = store.sources()
    same = {other["name"] for other in sources if other["cluster_id"] == cluster_id}
    if not body.cluster_id and same and wide_letters(body.name) not in map(wide_letters, same):
        # Two names alike only in their digits: another cluster, not a login of that one.
        cluster_id = f"{cluster_id[:30]}-{name_digest(body.name)}"
        source = source_record(body.model_copy(update={"cluster_id": cluster_id}))
    taken = {other["id"] for other in sources}
    login = source["username"]
    if login:
        if has_login(sources, cluster_id, login):
            raise HTTPException(409, message("source_exists"))
        # A source keeps its id when its login is corrected; the old login can be added again.
        base, number = source["id"], 2
        while source["id"] in taken:
            source["id"], number = f"{base}-{number}", number + 1
    elif source["id"] in taken:
        raise HTTPException(409, message("source_exists"))
    if any(
        other["cluster_id"] == cluster_id and other["driver"] != body.driver for other in sources
    ):
        raise HTTPException(409, message("cluster_driver_mismatch"))
    validate_source(source, check_node(store, source))
    if source["enabled"]:
        source["next_due_at"] = now()
    store.save_source(source)
    store.add_change(
        "change.source",
        source["id"],
        source["name"],
        "added",
        list(body.model_dump(exclude_unset=True, exclude_none=True)),
        source["id"],
    )
    return store.source(source["id"]) or source


def create_app(
    data_dir: Path | None = None,
    *,
    polling: bool = True,
    plugins: Iterable[plugin_host.Plugin] | None = None,
) -> FastAPI:
    data_dir = data_dir or paths.data_dir()
    paths.secure_data_dir(data_dir)
    drivers._policy_dir = data_dir
    runtime = plugin_host.Runtime(data_dir)
    contexts = plugin_host.load(
        plugin_host.discover(data_dir) if plugins is None else plugins, runtime
    )
    collector = Collector(runtime, contexts=contexts)
    # The data directory's token, once it has been asked for.
    token: str | None = None
    browser_token = secrets.token_urlsafe(32)
    session_nonce = secrets.token_hex(32)
    started = now()
    background: list[asyncio.Task[Any]] = []

    def required_token() -> str | None:
        """The token requests must carry now; None while none is asked for."""
        nonlocal token
        if not auth.required(data_dir):
            return None
        token = token or auth.ensure_token(data_dir)
        return token

    def refused(request: Request) -> bool:
        # The path that is routed: request.url is rebuilt from the Host header.
        path = request.scope["path"]
        if not path.startswith("/api/") or path in ("/api/ping", auth.SESSION_PATH):
            return False
        asked = required_token()
        return asked is not None and not any(
            auth.matches(secret, request.headers.get(auth.HEADER))
            for secret in (asked, browser_token)
        )

    # At the start, so that a misspelt setting stops it and the token is there to be read.
    required_token()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        descriptor = os.open(data_dir / "server.lock", os.O_WRONLY | os.O_CREAT, 0o600)
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "w") as lock_file:
            try:
                try:
                    fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError as error:
                    raise RuntimeError(
                        "Another ComputeDeck service is using this data directory"
                    ) from error
                store = await open_store(data_dir)
                runtime.store = store
                plugin_host.track(contexts, store)
                collector.recover()
                write_config(store.dashboard()["instances"], data_dir)
            except sqlite3.DatabaseError as error:
                app.state.startup_error = str(error)
                # Its subclasses are about access: a locked or read-only file is not damaged.
                if type(error) is not sqlite3.DatabaseError:
                    raise
                advice = await asyncio.to_thread(backups.advice, data_dir / "backups")
                app.state.startup_error = f"The database is damaged: {error}. {advice}"
                raise backups.Damaged(app.state.startup_error) from error
            except Exception as error:
                app.state.startup_error = str(error)
                raise
            # A plugin that is off starts when it is switched on.
            for context in contexts:
                context.start()
            if polling:
                background.append(
                    asyncio.create_task(
                        plugin_host.supervise("backup", lambda: backups.keep(runtime), runtime)
                    )
                )
                background.append(
                    asyncio.create_task(plugin_host.supervise("collector", collector.run, runtime))
                )
                # Each plugin's loops and events run only while it is switched on.
                background.extend(
                    asyncio.create_task(plugin_host.run(context, runtime)) for context in contexts
                )
            try:
                yield
            finally:
                for task in background:
                    task.cancel()
                if background:
                    # A loop slow to stop must not keep the service running.
                    await asyncio.wait(background, timeout=SHUTDOWN_SECONDS)
                await collector.close(SHUTDOWN_SECONDS)
                for context in contexts:
                    if context.started:
                        for callback in context.shutdown:
                            callback()
                store.close()

    app = FastAPI(
        title="ComputeDeck",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        default_response_class=EncodableJSON,
    )
    # Lets `serve --open` tell this process from anything else answering on its port.
    app.state.session_nonce = session_nonce
    # Why the service could not start, for the terminal that started it.
    app.state.startup_error = None
    app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=6)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    # Rejections echo the request, and their details may quote stored text.
    @app.exception_handler(RequestValidationError)
    async def invalid_request(_: Request, error: RequestValidationError) -> Response:
        return EncodableJSON({"detail": jsonable_encoder(error.errors())}, 422)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, error: StarletteHTTPException) -> Response:
        headers = getattr(error, "headers", None)
        if not is_body_allowed_for_status_code(error.status_code):
            return Response(status_code=error.status_code, headers=headers)
        return EncodableJSON({"detail": error.detail}, error.status_code, headers=headers)

    @app.middleware("http")
    async def local_requests(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        path = request.scope["path"]
        if refused(request):
            return JSONResponse({"detail": message("token_required")}, 401)
        # The session endpoint checks its own callers: it must accept the launcher's form.
        if request.method not in ("GET", "HEAD", "OPTIONS") and path != auth.SESSION_PATH:
            port = str(paths.port())
            allowed = {
                f"http://{host}:{p}" for host in ("localhost", "127.0.0.1") for p in ("5173", port)
            }
            # An SSH tunnel may expose this loopback service at a different
            # client port; the browser origin must match its exact host header.
            if request.url.hostname in ("127.0.0.1", "localhost"):
                allowed.add(f"http://{request.headers['host']}")
            # Custom headers force a CORS preflight, so other sites cannot send these.
            # Uploads (team message files) send raw bytes instead of JSON.
            kind = request.headers.get("content-type", "").split(";")[0]
            if (
                request.headers.get("origin") not in allowed
                or request.headers.get("x-computedeck") != "1"
                or kind not in ("application/json", "application/octet-stream")
            ):
                return JSONResponse({"detail": message("local_app_required")}, 403)
            # Checked once here rather than in every input model, plugins' included.
            if kind == "application/json" and not encodable(await request.body()):
                return JSONResponse({"detail": message("text_invalid")}, 422)
            # A body can be held back for as long as its sender likes: ask again, in case
            # the token became required while it was on its way.
            if refused(request):
                return JSONResponse({"detail": message("token_required")}, 401)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        elif request.url.path.startswith("/assets/"):
            # Vite names assets by content hash.
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            # index.html must be revalidated so a new build reaches open browsers.
            response.headers["Cache-Control"] = "no-cache"
        return response

    def store() -> Store:
        return runtime.store

    @app.post(auth.SESSION_PATH)
    async def session(request: Request) -> Response:
        """Check a token and hand it to the page origin; never set a cookie.

        Cookies for 127.0.0.1 reach every port, so the token is kept in localStorage,
        which belongs to this origin (scheme, host and port) only.
        """
        kind = request.headers.get("content-type", "").split(";")[0].strip()
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > 4096:
                return JSONResponse({"detail": message("token_invalid")}, 413)
            body.extend(chunk)
        # Asked only now that the whole body is here.
        asked = required_token()
        form = kind == "application/x-www-form-urlencoded"
        supplied: str | None = None
        proved = False
        if form:
            # A top-level form POST from the private launcher page (origin "null").
            try:
                fields = parse_qs(body.decode("utf-8", "replace"), max_num_fields=4)
            except ValueError:
                return JSONResponse({"detail": message("token_invalid")}, 400)
            supplied = next(iter(fields.get("token", [])), None)
            next_path = auth.safe_next(next(iter(fields.get("next", [])), "/"))
        elif kind == "application/json" and request.headers.get("x-computedeck") == "1":
            # The token form in the page checks a pasted token before storing it.
            try:
                data = json.loads(body)
            except ValueError:
                data = None
            value = data.get("token") if isinstance(data, dict) else None
            supplied = value if isinstance(value, str) else None
            challenge = data.get("challenge") if isinstance(data, dict) else None
            if (
                asked is not None
                and isinstance(challenge, str)
                and 0 < len(challenge) <= 128
                and data.get("nonce") == session_nonce
            ):
                proved = auth.matches(
                    auth.session_proof(asked, f"{session_nonce}:{challenge}"), data.get("proof")
                )
            next_path = "/"
        else:
            return JSONResponse({"detail": message("token_invalid")}, 400)
        if (
            asked is not None
            and not proved
            and not any(auth.matches(secret, supplied) for secret in (asked, browser_token))
        ):
            return JSONResponse({"detail": message("token_invalid")}, 401)
        if not form:
            return JSONResponse({"token": browser_token})
        if asked is None:
            return RedirectResponse(next_path, 303)
        page = HTMLResponse(auth.handoff_page(browser_token, next_path))
        page.headers["Cache-Control"] = "no-store"
        return page

    @app.get("/api/ping")
    async def ping(
        challenge: str = Query(default="", max_length=128),
        session_challenge: str = Query(default="", max_length=128),
    ) -> dict[str, Any]:
        """Liveness; with a challenge, this process's nonce and a proof for a launcher that
        knows the persistent token. With a session challenge, a proof for a page that holds
        this process's browser session token, before it sends that token."""
        asked = required_token()
        reply: dict[str, Any] = {"status": "ok", "token_required": asked is not None}
        if challenge:
            reply["nonce"] = session_nonce
            # Without the token switched on, the data directory's token (read by `connect`)
            # still proves this is the service a launcher means to open.
            secret = asked if asked is not None else auth.existing_token(data_dir)
            if secret is not None:
                reply["proof"] = auth.server_proof(secret, f"{session_nonce}:{challenge}")
        if session_challenge and asked is not None:
            reply["session_proof"] = auth.browser_proof(browser_token, session_challenge)
        return reply

    @app.get("/api/dashboard")
    async def dashboard(demo: bool = False, since: str | None = None) -> Response:
        if demo:
            return dashboard_response(demo_dashboard(), since)
        # What the running service knows now, when the thread's snapshot is taken.
        pending = sorted(collector.pending)
        service = collector.service_state()

        def build(data: Store) -> Response:
            result = data.dashboard()
            result["refreshing"] = bool(pending)
            result["collecting"] = pending
            result["attention"] = collector.attention_items(result, store=data, service=service)
            return dashboard_response(result, since)

        return await store().read(build)

    @app.put("/api/attention/{key}")
    async def update_attention(key: str, body: AttentionInput) -> dict[str, str]:
        collector.clear_resolved_attention()
        item = next((item for item in collector.attention_items() if item["key"] == key), None)
        if item is None:
            raise HTTPException(404, message("attention_not_found"))
        if not item["mutable"]:
            raise HTTPException(422, message("attention_not_mutable"))
        if body.action == "clear":
            store().delete_attention_state([key])
        else:
            if body.fingerprint is not None and body.fingerprint != item["fingerprint"]:
                raise HTTPException(409, message("attention_changed"))
            current = datetime.now(UTC)
            until = None
            if body.action == "snooze":
                if body.until is None:
                    raise HTTPException(422, message("attention_snooze_required"))
                until = (
                    current + timedelta(hours=1)
                    if body.until == "1h"
                    else datetime.combine(
                        current.astimezone().date() + timedelta(days=1), datetime.min.time()
                    ).astimezone(UTC)
                ).isoformat()
            store().set_attention_state(
                key,
                {
                    "fingerprint": item["fingerprint"],
                    "acknowledged_at": current.isoformat(),
                    "snooze_until": until,
                },
            )
        return {"status": "ok"}

    @app.get("/api/history")
    async def history(
        # Up to two months: a calendar month and the one before it.
        hours: int = Query(default=24, ge=1, le=1512),
        demo: bool = False,
        rollup: bool = False,
        chart: bool = False,
        breakdown: bool = False,
        end: datetime | None = None,
    ) -> dict[str, Any]:
        """Chart points, with optional raw-observation rollups."""

        def build(data: Store) -> dict[str, Any]:
            points = demo_history(hours) if demo else data.history(hours)
            result = {
                "hours": hours,
                "points": [
                    {k: v for k, v in point.items() if k not in BREAKDOWNS} for point in points
                ],
            }
            if end is not None and end.tzinfo is None:
                raise HTTPException(422, message("chart_end_invalid"))
            if chart:
                current = demo_now() if demo else datetime.now(UTC)
                try:
                    right = min(end.astimezone(UTC), current) if end else current
                    # Validate the whole window before either backend subtracts it.
                    right - timedelta(hours=hours)
                except OverflowError:
                    raise HTTPException(422, message("chart_end_invalid")) from None
                result["chart"] = (
                    chart_history(
                        demo_chart_history(hours, right), hours, end=right, current=current
                    )
                    if demo
                    else data.history_chart(hours, right, current)
                )
            # One end for both, so a breakdown's periods are exactly the rollups' periods.
            observed = datetime.fromisoformat(points[-1]["at"]) if demo else datetime.now(UTC)
            if rollup:
                result["rollups"] = (
                    add_unread(rollup_history(points, hours, end=observed), demo_dashboard())
                    if demo
                    else data.history_rollups(hours, observed)
                )
            if breakdown:
                result["breakdowns"] = (
                    breakdown_history(points, hours, demo_dashboard(), end=observed)
                    if demo
                    else data.history_breakdowns(hours, observed)
                )
            return result

        return build(store()) if demo else await store().read(build)

    @app.post("/api/refresh", status_code=202)
    async def refresh(body: RefreshInput) -> dict[str, str]:
        sources = [source for source in store().sources() if source["enabled"]]
        if body.source_id:
            if not store().source(body.source_id):
                raise HTTPException(404, message("source_not_found"))
            sources = [source for source in sources if source["id"] == body.source_id]
        queued = False
        for source in sources:
            queued = collector.enqueue(source["id"]) or queued
        # A refresh of everything reads the machines entered by hand as well.
        if not body.source_id:
            queued = collector.probe_monitored(due=False) or queued
        busy = collector.pending or collector.probes
        return {"status": "queued" if queued else "running" if busy else "idle"}

    @app.get("/api/drivers")
    async def driver_list() -> list[dict[str, Any]]:
        return [drivers.describe(name) for name in drivers.names()]

    @app.post("/api/jobs/inspect")
    async def inspect_job(body: evidence.InspectInput) -> dict[str, Any]:
        source = store().source(body.source_id)
        if source is None:
            raise HTTPException(404, message("source_not_found"))
        job_id = evidence.scheduler_id(body.job_id)
        # Only Slurm ids go into a command; other sources are answered without one.
        if source["driver"] == "slurm" and body.job_id != f"{source['cluster_id']}:{job_id}":
            raise HTTPException(422, message("job_id_invalid"))
        if not evidence.reported(store(), source["id"], body.job_id):
            raise HTTPException(404, message("job_not_found"))
        return await evidence.read(
            store(),
            source,
            job_id or "",
            runtime.semaphore,
            runtime.cluster_lock(source["cluster_id"]),
        )

    @app.get("/api/jobs/inspect")
    async def example_evidence(source_id: str, job_id: str, demo: bool = False) -> dict[str, Any]:
        """Fictional output for the example jobs; live evidence is read only by POST."""
        result = demo_evidence(source_id, job_id) if demo else None
        if result is None:
            raise HTTPException(404, message("job_not_found"))
        return result

    @app.post("/api/sources/{source_id}/check", response_model=None)
    async def check_source_now(source_id: str, request: Request) -> Any:
        from .doctor import check, source_checks

        source = store().source(source_id)
        if source is None:
            raise HTTPException(404, message("source_not_found"))
        node = store().node(source.get("node", ""))
        if "application/x-ndjson" not in request.headers.get("accept", ""):
            async with runtime.semaphore:
                return await source_checks(source, node)

        async def stream() -> AsyncIterator[str]:
            events: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
            rows: dict[str, dict[str, Any]] = {}

            async def run_checks() -> None:
                try:
                    async with runtime.semaphore:
                        result = await source_checks(source, node, report=events.put_nowait)
                    for row in result:
                        events.put_nowait(row)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    # Remote exceptions can include credentials; expose only a fixed message.
                    events.put_nowait(
                        check(
                            "diagnostics",
                            False,
                            "Connection check interrupted",
                            "连接检查中断",
                            "Retry the check; no successful collection has been confirmed.",
                            "请重试检查；尚未确认采集成功。",
                        )
                    )
                finally:
                    events.put_nowait(None)

            task = asyncio.create_task(run_checks())
            try:
                while (row := await events.get()) is not None:
                    rows[row["id"]] = row
                    yield json.dumps({"rows": list(rows.values())}) + "\n"
                for row in rows.values():
                    if row["state"] == "checking":
                        row["state"] = "failed"
                        row["detail"] = {
                            "en": "This step did not finish. Retry the check.",
                            "zh-CN": "此步骤未完成，请重试检查。",
                        }
                yield json.dumps({"rows": list(rows.values()), "done": True}) + "\n"
            finally:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

        return StreamingResponse(
            stream(), media_type="application/x-ndjson", headers={"Content-Encoding": "identity"}
        )

    @app.post("/api/sources", status_code=201)
    async def add_source(body: SourceInput) -> dict[str, Any]:
        return create_source(store(), body)

    @app.post("/api/sources/bulk")
    async def add_sources(body: BulkInput) -> dict[str, list[dict[str, Any]]]:
        created: list[dict[str, Any]] = []
        failed: list[dict[str, Any]] = []
        for index, entry in enumerate(body.sources):
            try:
                created.append(create_source(store(), SourceInput.model_validate(entry)))
                continue
            except ValidationError as error:
                fields = ", ".join(
                    sorted({".".join(map(str, item["loc"])) for item in error.errors()})
                )
                reason: Any = message("invalid_source", fields=fields)
            except HTTPException as error:
                reason = error.detail
            failed.append({"index": index, "name": str(entry.get("name", "")), "error": reason})
        return {"created": created, "failed": failed}

    @app.get("/api/discover")
    async def discover_choices(demo: bool = False) -> dict[str, Any]:
        """What can be looked for: configured hosts and set cloud keys. Connects nowhere."""
        if demo:
            listed = [{**host, "code_host": False} for host in demo_ssh_hosts()]
            return {"hosts": listed, "cloud": []}
        return {
            "hosts": await asyncio.to_thread(discovery.hosts, Path.home() / ".ssh"),
            "cloud": discovery.cloud_credentials(store().sources()),
        }

    @app.post("/api/discover")
    async def discover_hosts(body: DiscoverInput) -> StreamingResponse:
        """Look at each host once and stream what it is, one line a host. Saves nothing."""
        try:
            aliases = [validate_alias(alias) for alias in body.aliases]
        except ValueError:
            raise HTTPException(422, message("invalid_ssh_alias")) from None
        sources = store().sources()
        # Its own few places: a long list must not hold up collection.
        places = asyncio.Semaphore(3)

        @asynccontextmanager
        async def slot(alias: str) -> AsyncIterator[None]:
            cluster = next((s["cluster_id"] for s in sources if s.get("ssh_alias") == alias), None)
            async with runtime.cluster_lock(cluster) if cluster else nullcontext():
                async with places:
                    yield

        async def stream() -> AsyncIterator[str]:
            rows: list[dict[str, Any]] = []
            async with aclosing(discovery.discover(aliases, sources, slot)) as found:
                async for row in found:
                    rows.append(row)
                    yield json.dumps({"rows": rows}) + "\n"
            yield json.dumps({"rows": rows, "done": True}) + "\n"

        return StreamingResponse(
            stream(), media_type="application/x-ndjson", headers={"Content-Encoding": "identity"}
        )

    @app.put("/api/sources/{source_id}")
    async def update_source(source_id: str, body: SourceUpdate) -> dict[str, Any]:
        source = store().source(source_id)
        if not source:
            raise HTTPException(404, message("source_not_found"))
        changes = body.model_dump(exclude_none=True)
        # Sources saved before options existed have none; an empty dict is the same.
        source.setdefault("options", {})
        source.setdefault("node", "")
        fields = [key for key, value in changes.items() if value != source.get(key)]
        connection_changed = any(
            key in changes and changes[key] != source.get(key)
            for key in ("ssh_alias", "credential", "username", "options", "node")
        )
        enabled_changed = "enabled" in changes and changes["enabled"] != source["enabled"]
        name, cluster_id = source["name"], source["cluster_id"]
        if "username" in fields and has_login(store().sources(), cluster_id, changes["username"]):
            raise HTTPException(409, message("source_exists"))
        # Two connections of one name could not be told apart, in a list or in a question.
        if "name" in fields and any(
            other["name"].casefold() == changes["name"].casefold()
            for other in store().sources()
            if other["id"] != source_id and other["cluster_id"] != cluster_id
        ):
            raise HTTPException(409, message("name_taken", setting="name"))
        source.update(changes)
        validate_source(source, check_node(store(), source))
        source["next_due_at"] = now()
        if "username" in fields:
            # The scheduler's account and QOS access belong to a login.
            source.update(account=None, qos=[])
        if connection_changed or enabled_changed:
            source.update(
                status="ready" if source["enabled"] else "unconfigured",
                error=None,
                failures=0,
                last_success=None,
            )
        if connection_changed:
            source.update(
                last_success=None,
                capabilities=[],
                capabilities_seen=[],
                history_window_seconds=None,
                warnings=[],
                cluster_state="unknown",
            )
        store().save_source(source)
        # A cluster is named once: its other logins take the new name.
        for other in store().sources():
            if "name" in fields and other["cluster_id"] == cluster_id and other["name"] == name:
                store().save_source({**other, "name": source["name"]})
        action = ("enabled" if source["enabled"] else "disabled") if enabled_changed else "edited"
        if fields:
            store().add_change(
                "change.source", source_id, source["name"], action, fields, source_id
            )
        collector.clear_inactive_commit_errors()
        collector.try_clear_resolved_attention()
        return store().source(source_id) or source

    @app.get("/api/nodes")
    async def node_list(demo: bool = False, since: str | None = None) -> Response:
        return poll_response(revised_rows(demo_nodes() if demo else store().nodes()), since)

    @app.post("/api/nodes", status_code=201)
    async def add_node(body: nodes.NodeInput) -> dict[str, Any]:
        try:
            node = nodes.node_record(body, slug(body.name))
        except ValueError as error:
            raise HTTPException(422, message(str(error))) from None
        if store().node(node["id"]):
            raise HTTPException(409, message("node_exists"))
        store().save_node(node)
        store().add_change(
            "change.node",
            node["id"],
            node["name"],
            "added",
            list(body.model_dump(exclude_unset=True, exclude_none=True)),
        )
        return node

    @app.put("/api/nodes/{node_id}")
    async def update_node(node_id: str, body: nodes.NodeInput) -> dict[str, Any]:
        current = store().node(node_id)
        if current is None:
            raise HTTPException(404, message("node_not_found", node=node_id))
        # An edit that does not name the kind keeps it.
        body = body.model_copy(update={"mode": body.mode or current["mode"]})
        try:
            node = {**current, **nodes.node_record(body, node_id)}
        except ValueError as error:
            raise HTTPException(422, message(str(error))) from None
        if node["mode"] != current["mode"] and any(
            source.get("node") == node_id for source in store().sources()
        ):
            # Where a source is collected and its credentials resolve would change under it.
            raise HTTPException(409, message("node_mode_in_use"))
        store().save_node(node)
        fields = [key for key in body.model_dump() if node.get(key) != current.get(key)]
        if fields:
            store().add_change("change.node", node_id, node["name"], "edited", fields)
        for source in store().sources():
            if source.get("node") == node_id:
                # A different machine or command is a different connection.
                store().save_source({**source, "next_due_at": now()})
        return node

    @app.delete("/api/nodes/{node_id}")
    async def delete_node(node_id: str) -> dict[str, bool]:
        if any(source.get("node") == node_id for source in store().sources()):
            raise HTTPException(409, message("node_in_use"))
        node = store().node(node_id)
        if not store().delete_node(node_id):
            raise HTTPException(404, message("node_not_found", node=node_id))
        store().add_change("change.node", node_id, (node or {}).get("name", node_id), "removed", [])
        return {"deleted": True}

    @app.post("/api/nodes/{node_id}/check")
    async def check_node_now(node_id: str) -> dict[str, Any]:
        node = store().node(node_id)
        if node is None:
            raise HTTPException(404, message("node_not_found", node=node_id))
        try:
            if routes.mode(node) == "jump":
                # Nothing runs on a jump host: this machine reaching it is the check.
                await routes.reach(node)
                result: dict[str, Any] = {"status": "ok", "error": None}
            else:
                result = {**await nodes.info(node), "status": "ok", "error": None}
        except SourceError as error:
            result = {"status": "error", "error": error.message()}
        # Read again: the node may have been deleted or edited while it was checked.
        current = store().node(node_id)
        if current is None:
            raise HTTPException(404, message("node_not_found", node=node_id))
        if any(current.get(key) != node.get(key) for key in NODE_KEYS):
            # The answer describes the old connection.
            raise HTTPException(409, message("node_changed", node=current["name"]))
        current.update(result, checked_at=now())
        store().save_node(current)
        return current

    async def forget_key(source: dict[str, Any]) -> None:
        """Only an entry that ComputeDeck made here and that nothing else names."""
        reference = source.get("credential") or ""
        node = store().node(source["node"]) if source.get("node") else None
        if (
            not reference.startswith(credentials.KEPT)
            or (node and routes.mode(node) == "collect")
            or store().credential_shared(reference, source["id"])
        ):
            raise HTTPException(409, message("key_not_deleted"))
        try:
            await asyncio.to_thread(credentials.forget, reference)
        except SourceError as error:
            raise HTTPException(503, error.message()) from None

    @app.delete("/api/sources/{source_id}")
    async def delete_source(source_id: str, delete_key: bool = False) -> dict[str, bool]:
        source = store().source(source_id)
        # The key goes first: where it cannot, the connection stays, to be tried again.
        if source and delete_key:
            await forget_key(source)
        if not store().delete_source(source_id):
            raise HTTPException(404, message("source_not_found"))
        store().add_change(
            "change.source",
            source_id,
            (source or {}).get("name", source_id),
            "removed",
            [],
            source_id,
        )
        collector.clear_inactive_commit_errors()
        collector.try_clear_resolved_attention()
        write_config(store().dashboard()["instances"], data_dir)
        return {"deleted": True}

    def save_manual(body: InstanceInput, existing: dict[str, Any] | None = None) -> dict[str, Any]:
        try:
            instance = instance_record(body)
            keep_instance_probe(instance, existing)
        except ValueError as error:
            raise HTTPException(422, message(str(error))) from None
        if existing and existing["id"] != instance["id"]:
            raise HTTPException(400, message("instance_identity_fixed"))
        # A key path the SSH config cannot hold is said at the key's own field.
        if instance.get("identity_file") and not instance.get("existing_alias"):
            try:
                quote_path(instance["identity_file"])
            except ValueError as error:
                detail = message("invalid_field", field="identity_file", problem="value_error")
                raise HTTPException(422, detail) from error
        try:
            render_config([instance])
        except ValueError as error:
            raise HTTPException(422, message("invalid_endpoint", detail=str(error))) from error
        rows = [row for row in store().dashboard()["instances"] if row["id"] != instance["id"]]
        write_config([*rows, instance], data_dir)
        store().save_instance(instance)
        return instance

    def manual(instance_id: str) -> dict[str, Any]:
        instance = next((r for r in store().manual_instances() if r["id"] == instance_id), None)
        if not instance:
            raise HTTPException(404, message("instance_not_found"))
        return instance

    @app.post("/api/instances", status_code=201)
    async def add_instance(body: InstanceInput) -> dict[str, Any]:
        taken = {row["id"] for row in store().manual_instances()}
        try:
            if not body.external_id:
                body = body.model_copy(update={"external_id": unused_id(body, taken)})
            key = instance_id(body)
        except ValueError as error:
            raise HTTPException(422, message(str(error))) from None
        if key in taken:
            raise HTTPException(409, message("instance_exists"))
        instance = save_manual(body)
        store().add_change(
            "change.instance",
            instance["id"],
            instance["name"],
            "added",
            list(body.model_dump(exclude_unset=True, exclude_none=True)),
        )
        return instance

    @app.put("/api/instances/{instance_id}")
    async def update_instance(instance_id: str, body: InstanceInput) -> dict[str, Any]:
        current = manual(instance_id)
        if not body.external_id:
            body = body.model_copy(update={"external_id": current["external_id"]})
        instance = save_manual(body, current)
        fields = [key for key in body.model_dump() if instance.get(key) != current.get(key)]
        if fields:
            store().add_change("change.instance", instance_id, instance["name"], "edited", fields)
        collector.try_clear_resolved_attention()
        return instance

    @app.delete("/api/instances/{instance_id}")
    async def delete_instance(instance_id: str) -> dict[str, bool]:
        instance = manual(instance_id)
        store().delete_instance(instance_id)
        store().add_change("change.instance", instance_id, instance["name"], "removed", [])
        collector.try_clear_resolved_attention()
        write_config(store().dashboard()["instances"], data_dir)
        return {"deleted": True}

    @app.post("/api/instances/{instance_id}/probe")
    async def probe(instance_id: str) -> dict[str, Any]:
        try:
            return await collector.probe(instance_id)
        except LookupError:
            raise HTTPException(404, message("instance_not_found")) from None
        except ProbeConflict as conflict:
            raise HTTPException(409, message(str(conflict))) from None
        except SourceError as error:
            raise HTTPException(502, error.message()) from None
        except Exception as error:
            raise HTTPException(
                502, message("probe_failed", detail=str(error)[:300] or type(error).__name__)
            ) from None

    def ssh_installed() -> bool:
        path = data_dir / "computedeck.conf"
        user_config = Path.home() / ".ssh/config"
        prefix = f"# ComputeDeck managed endpoints\nInclude {quote_path(path.resolve())}\n\n"
        try:
            return user_config.read_text(encoding="utf-8").startswith(prefix)
        except (OSError, UnicodeError):
            return False

    def ssh_state() -> dict[str, Any]:
        return {
            "config": render_config(store().dashboard()["instances"], strict=False),
            "path": str(data_dir / "computedeck.conf"),
            "installed": ssh_installed(),
        }

    @app.get("/api/ssh/config")
    async def ssh_config() -> dict[str, Any]:
        return ssh_state()

    @app.get("/api/ssh/hosts")
    async def ssh_host_list(demo: bool = False) -> dict[str, Any]:
        """Host aliases of this service user's ~/.ssh/config, offered when adding a source."""
        if demo:
            return {"hosts": demo_ssh_hosts(), "readable": True}
        return await asyncio.to_thread(ssh_hosts.discover, Path.home() / ".ssh")

    @app.post("/api/ssh/install")
    async def ssh_install(body: ConfirmInput) -> dict[str, Any]:
        if not body.confirm:
            raise HTTPException(400, message("confirm_required"))
        path = write_config(store().dashboard()["instances"], data_dir)
        try:
            install_config(path, Path.home() / ".ssh")
        except (ValueError, OSError) as error:
            raise HTTPException(422, message("ssh_install_failed", detail=str(error))) from error
        return ssh_state()

    @app.post("/api/credentials", status_code=201)
    async def keep_credential(request: Request) -> dict[str, str]:
        """Write-only: a pasted secret goes to the OS keychain, and its reference comes back."""
        # Read by hand, because a validation error would send the secret back.
        try:
            body = await request.json()
            secret, name = body["value"].strip(), str(body["name"])
            kind = body.get("kind", "key")
        except (ValueError, KeyError, TypeError, AttributeError):
            raise HTTPException(422, message("secret_invalid")) from None
        # A password may hold spaces; a key or a web address never does.
        if kind != "password" and (" " in secret or not secret.isprintable()):
            raise HTTPException(
                422, message("address_spaced" if kind == "address" else "key_spaced")
            )
        if not 0 < len(secret) <= 4096 or not secret.isprintable():
            raise HTTPException(422, message("secret_invalid"))
        try:
            label = slug(name)
        except ValueError:
            label = "secret"
        try:
            reference = await asyncio.to_thread(credentials.keep, secret, label)
        except SourceError as error:
            raise HTTPException(503, error.message()) from None
        return {"reference": reference}

    @app.get("/api/settings")
    async def settings() -> dict[str, Any]:
        return {**store().settings(), "language_set": store().language_set()}

    @app.put("/api/settings")
    async def save_settings(body: SettingsInput) -> dict[str, Any]:
        return store().save_settings(body.model_dump(exclude_unset=True))

    @app.put("/api/access-token")
    async def set_access_token(body: AccessTokenInput, request: Request) -> dict[str, Any]:
        """The switch in Settings. The answer that turns the requirement on carries this
        page's new session, so that the page that asked for it is not locked out."""
        nonlocal token, browser_token
        # Nothing is awaited below: the check, the change and the answer are one step.
        if refused(request):
            raise HTTPException(401, message("token_required"))
        if auth.from_environment() is not None:
            raise HTTPException(409, message("token_fixed"))
        was = auth.required(data_dir)
        if body.required and not was:
            # Read again: the file may have been replaced since it was last asked for.
            token = auth.ensure_token(data_dir)
            auth.require(data_dir, True)
            # Every earlier session ends: while the token was off, anyone could get one.
            browser_token = secrets.token_urlsafe(32)
        elif was and not body.required:
            auth.require(data_dir, False)
        if body.required != was:
            action = "on" if body.required else "off"
            store().add_change("change.token", "token", "token", action, [])
        if body.required:
            return {"required": True, "token": browser_token}
        return {"required": False}

    @app.get("/api/health")
    async def health(since: str | None = None) -> Response:
        sources = store().sources()
        enabled = {source["id"] for source in sources if source["enabled"]}
        result = {
            "status": "ok",
            "application": "ComputeDeck",
            "server_host": platform.node(),
            "server_name": store().settings()["server_name"],
            "started_at": started,
            "database_path": str(store().path),
            "access_token": auth.required(data_dir),
            # Set where the service starts: the switch shows it and cannot change it.
            "access_token_fixed": auth.from_environment() is not None,
            "polling": polling,
            "ssh_installed": ssh_installed(),
            "source_count": len(sources),
            "plugins": {
                context.id: {**context.status(), "enabled": context.enabled} for context in contexts
            },
            "background_errors": {
                key: error
                for key, error in runtime.loop_errors.items()
                if not key.startswith("collector:commit:")
                or key.removeprefix("collector:commit:") in enabled
            },
            "unreadable_rows": store().unreadable_rows(),
        }
        return poll_response(result, since)

    def plugin_context(plugin_id: str) -> plugin_host.PluginContext:
        context = next((item for item in contexts if item.id == plugin_id), None)
        if context is None:
            raise HTTPException(404, message("plugin_not_found", plugin=plugin_id))
        return context

    @app.get("/api/toolbox")
    async def toolbox_list(since: str | None = None) -> Response:
        return poll_response(
            revised_rows([toolbox.entry(context, runtime) for context in contexts]), since
        )

    @app.put("/api/toolbox/{plugin_id}")
    async def toolbox_update(plugin_id: str, body: toolbox.ToolboxUpdate) -> dict[str, Any]:
        context = plugin_context(plugin_id)
        was_enabled = context.enabled
        previous_settings = context.settings()
        try:
            toolbox.update(context, body)
        except toolbox.SettingsError as error:
            raise HTTPException(422, message(str(error), **error.params)) from None
        action = None
        if body.enabled is not None and body.enabled != was_enabled:
            action = "on" if body.enabled else "off"
        elif body.settings is not None and context.settings() != previous_settings:
            action = "settings"
        if action:
            store().add_change(
                "change.tool",
                plugin_id,
                (context.plugin.name or {}).get("en", plugin_id),
                action,
                [],
            )
        collector.try_clear_resolved_attention()
        return toolbox.entry(context, runtime)

    @app.get("/api/marketplace")
    async def marketplaces() -> dict[str, Any]:
        """What the added marketplaces offer. Installing happens on the command line."""
        try:
            plugins = marketplace.listing(data_dir)
            records = marketplace.registry(data_dir)
            problems = marketplace.problems(data_dir)
            policy_error = None
        except marketplace.MarketplaceError as error:
            plugins, records, problems, policy_error = [], {}, {}, str(error)
        return {
            "marketplaces": [
                {key: record.get(key) for key in ("name", "kind", "tier", "updated_at")}
                | {
                    "source": marketplace.display_source(record["source"]),
                    # A catalog saved by an older version that this one rejects.
                    "plugins": (
                        0 if record["name"] in problems else len(record["catalog"]["plugins"])
                    ),
                    "error": problems.get(record["name"]),
                }
                for record in records.values()
            ],
            "plugins": plugins,
            "policy_error": policy_error,
        }

    @app.get("/api/events")
    async def recent_events(
        limit: int = Query(default=50, ge=1, le=200),
        demo: bool = False,
        group: bool = False,
        delivery: bool = False,
        include: str | None = None,
        id: int | None = Query(default=None, ge=1, le=2**63 - 1),
        before_id: int | None = Query(default=None, ge=1, le=2**63 - 1),
        after_id: int | None = Query(default=None, ge=0, le=2**63 - 1),
        type: Annotated[list[str] | None, Query()] = None,
        category: Literal["failed", "jobs", "sources", "gaps", "changes", "plugins"] | None = None,
        outcome: Literal["failed", "completed", "started"] | None = None,
        source_id: str | None = None,
        cluster_id: str | None = None,
        job: str | None = None,
        range: Literal["24h", "7d", "30d"] | None = None,
        since: datetime | None = None,
        until: datetime | None = None,
        overlap: bool = False,
        q: str | None = Query(default=None, max_length=64),
    ) -> list[dict[str, Any]]:
        def with_delivery(
            rows: list[dict[str, Any]], data: Store | None = None
        ) -> list[dict[str, Any]]:
            if not delivery:
                return rows
            return demo_delivery_status(rows) if data is None else delivery_status(data, rows)

        include_changes = include == "changes"
        known = (*TYPES, *GAP_TYPES, *CHANGE_TYPES, *STANDING_TYPES)
        if type and any(kind not in known for kind in type):
            raise HTTPException(422, message("event_type_unknown"))
        if id is not None:
            rows = demo_events() if demo else store().events(id - 1, 1)
            return with_delivery(
                [
                    row
                    for row in rows
                    if row["id"] == id
                    and not row.get("silent")
                    and (include_changes or not row["type"].startswith("change."))
                ],
                None if demo else store(),
            )
        if since is not None:
            try:
                since = since.replace(tzinfo=since.tzinfo or UTC).astimezone(UTC)
            except OverflowError:
                raise HTTPException(422, message("event_since_invalid")) from None
        if until is not None:
            try:
                until = until.replace(tzinfo=until.tzinfo or UTC).astimezone(UTC)
            except OverflowError:
                raise HTTPException(422, message("event_until_invalid")) from None
        if range:
            current = demo_now() if demo else datetime.now(UTC)
            cutoff = current - timedelta(days={"24h": 1, "7d": 7, "30d": 30}[range])
            since = max(since, cutoff) if since else cutoff
        filters: dict[str, Any] = dict(
            types=type,
            category=category,
            outcome=outcome,
            source_id=source_id,
            cluster_id=cluster_id,
            job=job,
            since=since.isoformat() if since else None,
            until=until.isoformat() if until else None,
            q=q,
            include_changes=include_changes,
            overlap=overlap,
        )
        if demo:
            rows = filter_events(
                demo_events(), **filters, dashboard=demo_dashboard() if cluster_id else None
            )
            rows = group_events(rows) if group else rows
            return with_delivery(
                [
                    row
                    for row in rows
                    if (before_id is None or row["id"] < before_id)
                    and (after_id is None or row["id"] > after_id)
                ][:limit]
            )

        def build(data: Store) -> list[dict[str, Any]]:
            if not any(
                (
                    before_id is not None,
                    after_id is not None,
                    type,
                    category,
                    outcome,
                    source_id is not None,
                    cluster_id is not None,
                    job is not None,
                    since,
                    until,
                    q,
                )
            ):
                if group:
                    rows = data.recent_event_collections(limit, include_changes=include_changes)
                    return with_delivery(group_events(rows)[:limit], data)
                return with_delivery(
                    data.recent_events(limit, include_changes=include_changes), data
                )
            rows = data.query_events(
                limit, before_id=before_id, after_id=after_id, group=group, **filters
            )
            return with_delivery(rows, data)

        return await store().read(build)

    @app.post("/api/backup")
    async def backup() -> dict[str, str]:
        def write() -> Path:
            # Its own connection: a large copy must not hold up other requests.
            with closing(Store(store().path, readonly=True).db) as source:
                return backups.write(
                    source, data_dir / "backups", backups.MANUAL, paths.backups_kept()
                )

        try:
            return {"path": str(await asyncio.to_thread(write))}
        except backups.Damaged as error:
            raise HTTPException(500, message("backup_damaged", detail=str(error))) from None

    for context in contexts:
        if context.rejected is None:
            app.include_router(context.router)
        web = plugin_host.web_bundle(context.plugin)
        if context.rejected is None and web is not None and context.plugin.package:
            # One bundle per package, shared by the package's plugins.
            path = f"/plugin-web/{context.plugin.package}"
            if not any(getattr(route, "path", None) == path for route in app.routes):
                app.mount(path, StaticFiles(directory=web), name=f"web:{context.plugin.package}")

    web_dir = paths.web_dir()
    if web_dir is not None:
        app.mount("/", StaticFiles(directory=web_dir, html=True), name="web")
    return app


def demo_dashboard() -> dict[str, Any]:
    return demo.dashboard()


def demo_nodes() -> list[dict[str, Any]]:
    return demo.nodes()


def demo_ssh_hosts() -> list[dict[str, Any]]:
    return demo.ssh_hosts()


def demo_evidence(source_id: str, job_id: str) -> dict[str, Any] | None:
    return demo.evidence(source_id, job_id)


def demo_events() -> list[dict[str, Any]]:
    return demo.events()


def demo_history(hours: int) -> list[dict[str, Any]]:
    return demo.demo_history(hours)


def port_taken(host: str, port: int) -> str | None:
    with socket.socket() as probe:
        # As the server binds it: a port left by a service that just stopped is free.
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((host, port))
            return None
        except OSError as error:
            if error.errno != errno.EADDRINUSE:
                return f"cannot listen on {host}:{port}: {error.strerror}"
    if auth.service_nonce(port):
        return (
            f"ComputeDeck already runs at http://{host}:{port}. "
            "Stop it first, or choose another --port and --data-dir."
        )
    return f"another program uses port {port}. Choose another: computedeck serve --port {port + 1}"


def serve(
    host: str = "127.0.0.1",
    port: int | None = None,
    *,
    ready: Callable[[str], None] | None = None,
) -> bool:
    """Run the service until it stops; False when it could not start, with the reason on
    stderr.

    ``ready`` is called with this process's session nonce once it listens.
    """
    import threading

    import uvicorn

    from .logging_setup import configure

    port = port or paths.port()
    if reason := paths.unusable(paths.data_dir()) or port_taken(host, port):
        print(f"computedeck: {reason}", file=sys.stderr)
        return False
    configure(paths.data_dir())
    app = create_app()
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host=host,
            port=port,
            workers=1,
            access_log=False,
            log_config=None,
            # A hanging request (a browse of an unreachable host) must not delay stopping.
            timeout_graceful_shutdown=SHUTDOWN_SECONDS,
            log_level=os.environ.get("COMPUTEDECK_LOG_LEVEL", "info"),
        )
    )
    stopped = threading.Event()

    def when_listening(ready: Callable[[str], None]) -> None:
        while not server.started:
            if stopped.wait(0.1):
                return
        ready(app.state.session_nonce)

    if ready is not None:
        threading.Thread(target=when_listening, args=(ready,), daemon=True).start()
    try:
        server.run()
    except KeyboardInterrupt:
        pass
    except SystemExit:
        # uvicorn exits when the port is taken or startup fails; it has logged why.
        return False
    finally:
        stopped.set()
        if app.state.startup_error:
            print(f"computedeck: {app.state.startup_error}", file=sys.stderr)
    return server.started
