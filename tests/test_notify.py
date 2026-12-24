"""Notifications: rules match events, messages are rendered safely, secrets stay references."""

import asyncio
import dataclasses
import json
import socket
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
import pytest
from fastapi.testclient import TestClient

from computedeck import app as api
from computedeck import credentials, events, plugins
from computedeck.drivers import ssh
from computedeck.drivers.base import Batch, SourceError
from computedeck.plugins import Plugin, PluginContext, Runtime
from computedeck.store import Store
from computedeck.tools import channels, notify
from computedeck.tools.channels import Message

from .conftest import make_source

HEADERS = {"Origin": "http://127.0.0.1:8710", "X-ComputeDeck": "1"}
REAL_CLIENT = httpx.AsyncClient


def event(kind: str = "job.failed", **job: Any) -> dict[str, Any]:
    return {
        "id": 7,
        "type": kind,
        "at": "2026-01-01T00:00:00+00:00",
        "source_id": "cluster-a-alice",
        "data": {
            "source_name": "Cluster A",
            "cluster_id": "cluster-a",
            "username": "alice",
            "job": {
                "id": "cluster-a:41",
                "name": "llm-sft / eval",
                "user": "alice",
                "state": "FAILED",
                "exit_code": "1:0",
                **job,
            },
        },
    }


def mock_http(monkeypatch: pytest.MonkeyPatch, handler: Any) -> None:
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kwargs: REAL_CLIENT(transport=transport, **kwargs)
    )


def use_sender(monkeypatch: pytest.MonkeyPatch, send: Any) -> None:
    kind = dataclasses.replace(channels.get("webhook"), send=send)
    monkeypatch.setitem(channels._KINDS, "webhook", kind)


# ---- Rendering and matching ----


def test_templates_replace_known_placeholders_only() -> None:
    values = notify.facts(event(node=None))
    text = notify.render("{job} on {cluster} ({node}) {unknown} {job.__class__}", values)
    assert text == "llm-sft / eval on Cluster A (—) {unknown} {job.__class__}"


def test_default_messages_follow_the_server_language(store: Store) -> None:
    rule = {"id": "r", "events": ["job.failed"]}
    mail, notes = asyncio.run(notify.compose(store, {}, rule, event()))
    assert mail.subject == "llm-sft / eval failed on Cluster A"
    assert "Exit code: 1:0" in mail.body and notes == []
    store.save_settings({"language": "zh-CN"})
    mail, _ = asyncio.run(notify.compose(store, {}, rule, event()))
    assert mail.subject == "llm-sft / eval 在 Cluster A 上失败"


def test_rules_filter_by_event_cluster_user_and_name() -> None:
    rule = {"enabled": True, "events": ["job.failed"], "clusters": [], "users": []}
    assert notify.matches(rule, event())
    assert not notify.matches(rule, event("job.started"))
    assert not notify.matches({**rule, "enabled": False}, event())
    assert not notify.matches({**rule, "clusters": ["cluster-b"]}, event())
    assert notify.matches({**rule, "users": ["alice"]}, event())
    assert not notify.matches({**rule, "users": ["bob"]}, event())
    assert notify.matches({**rule, "name_pattern": "LLM-*"}, event())
    assert not notify.matches({**rule, "name_pattern": "vit-*"}, event())


# ---- Channels ----


def test_channel_settings_are_checked_and_secrets_stay_references() -> None:
    def check(kind: str, **config: Any) -> dict[str, Any]:
        return notify.check_channel(notify.ChannelInput(name="x", kind=kind, config=config))

    email = {
        "host": "smtp.example.com",
        "sender": "deck@example.com",
        "recipients": "a@example.com",
    }
    assert check("email", **email)["port"] == 587
    for bad, code in [
        ({**email, "recipients": "not-an-address"}, "email_address_invalid"),
        ({**email, "recipients": "a@example.orgb@example.org"}, "email_address_invalid"),
        ({**email, "password": "hunter2"}, "setting_invalid"),
        ({**email, "security": "tls9"}, "setting_invalid"),
        ({**email, "extra": "x"}, "setting_unknown"),
        ({"host": "smtp.example.com"}, "setting_required"),
    ]:
        with pytest.raises(ValueError, match=code):
            check("email", **bad)
    # Each refusal names its field, so the form can say it there.
    for bad, setting in [
        ({**email, "recipients": "not-an-address"}, "recipients"),
        ({**email, "sender": ""}, "sender"),
        ({**email, "port": 0}, "port"),
        ({**email, "security": "tls9"}, "security"),
        ({"host": "smtp.example.com"}, "sender"),
    ]:
        with pytest.raises(notify.SettingsError) as refused:
            check("email", **bad)
        assert refused.value.params["setting"] == setting
    assert check("webhook", url="env:TEAM_HOOK", format="feishu")["format"] == "feishu"
    with pytest.raises(ValueError, match="setting_invalid"):
        check("webhook", url="https://hooks.example.com/secret-token")
    with pytest.raises(ValueError, match="channel_kind_unknown"):
        check("pager")


def test_webhook_payloads_and_addresses() -> None:
    mail = Message(subject="S", body="B", event={"id": 1})
    assert channels.webhook_payload("slack", mail) == {"text": "S\n\nB"}
    assert channels.webhook_payload("feishu", mail) == {
        "msg_type": "text",
        "content": {"text": "ComputeDeck · S\n\nB"},
    }
    assert channels.webhook_payload("json", mail) == {
        "subject": "S",
        "text": "B",
        "event": {"id": 1},
    }
    assert channels._safe_url("http://127.0.0.1:9000/hook")
    with pytest.raises(SourceError):
        channels._safe_url("http://hooks.example.com/x")


async def test_webhook_sends_and_reports_status_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TEAM_HOOK", "https://hooks.example.com/T0K3N")
    seen: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        status = 200 if len(seen) == 1 else 403
        return httpx.Response(status, text="invalid token T0K3N")

    mock_http(monkeypatch, handler)
    config = {"url": "env:TEAM_HOOK", "format": "dingtalk"}
    await channels.send_webhook(config, Message(subject="S", body="B"))
    assert seen[0] == {"msgtype": "text", "text": {"content": "ComputeDeck · S\n\nB"}}
    with pytest.raises(SourceError) as error:
        await channels.send_webhook(config, Message(subject="S", body="B"))
    assert error.value.message() == {"code": "http_status", "status": 403}


@pytest.mark.parametrize(
    ("kind", "reply", "refused"),
    [
        ("feishu", {"code": 19021, "msg": "sign match fail"}, "error 19021"),
        ("dingtalk", {"errcode": 310000, "errmsg": "keywords not in content"}, "error 310000"),
        ("wecom", {"errcode": 93000}, "error 93000"),
        ("feishu", {"code": 0}, None),
        ("wecom", {"errcode": 0}, None),
        ("slack", "ok", None),
    ],
)
async def test_a_chat_service_that_refuses_with_200_is_a_failure(
    monkeypatch: pytest.MonkeyPatch, kind: str, reply: Any, refused: str | None
) -> None:
    monkeypatch.setenv("TEAM_HOOK", "https://hooks.example.com/T0K3N")
    mock_http(monkeypatch, lambda request: httpx.Response(200, json=reply))
    send = channels.send_webhook({"url": "env:TEAM_HOOK", "format": kind}, Message("S", "B"))
    if refused is None:
        await send
        return
    with pytest.raises(SourceError) as error:
        await send
    assert error.value.message() == {"code": "send_failed", "detail": refused}


async def test_email_uses_starttls_and_the_referenced_password(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SMTP_PASSWORD", "s3cret")
    calls: list[Any] = []

    class FakeSMTP:
        def __init__(self, host: str, port: int, timeout: int) -> None:
            calls.append(("connect", host, port))

        def __enter__(self) -> "FakeSMTP":
            return self

        def __exit__(self, *args: Any) -> None:
            calls.append(("quit",))

        def starttls(self, context: Any) -> None:
            calls.append(("starttls",))

        def login(self, user: str, password: str) -> None:
            calls.append(("login", user, password))

        def send_message(self, mail: Any) -> None:
            calls.append(("send", mail["To"], mail["Subject"]))

    monkeypatch.setattr(channels.smtplib, "SMTP", FakeSMTP)
    config = {
        "host": "smtp.example.com",
        "port": 587,
        "security": "starttls",
        "username": "deck",
        "password": "env:SMTP_PASSWORD",
        "sender": "deck@example.com",
        "recipients": "a@example.com; b@example.com",
    }
    await channels.send_email(config, Message(subject="Line\nbreak", body="Body"))
    assert calls == [
        ("connect", "smtp.example.com", 587),
        ("starttls",),
        ("login", "deck", "s3cret"),
        ("send", "a@example.com, b@example.com", "Line break"),
        ("quit",),
    ]


# ---- Delivery ----


@pytest.fixture
def notifier(store: Store, tmp_path: Path) -> notify.Notifier:
    runtime = Runtime(tmp_path)
    runtime.store = store
    context = PluginContext(notify.plugin, runtime)
    notify._prepare(store)
    return notify.Notifier(context)


def add_channel(store: Store, kind: str = "webhook") -> dict[str, Any]:
    row = {"id": "team", "name": "Team", "kind": kind, "config": {"url": "env:TEAM_HOOK"}}
    notify._save(store, "notify_channels", row)
    return row


async def test_delivery_logs_sends_and_suppresses_floods(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    store.save_plugin_settings("notify", {"max_per_hour": 2})
    rule = {"id": "r1", "name": "Failures", "events": ["job.failed"], "channels": ["team"]}
    for event_id in range(3):
        await notifier.deliver(rule, {**event(), "id": event_id})
    log = notify._recent_log(store)
    assert [row["status"] for row in log] == ["suppressed", "sent", "sent"]
    assert len(sent) == 2 and sent[0].subject == "llm-sft / eval failed on Cluster A"


async def test_missing_secret_fails_without_retrying(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    monkeypatch.delenv("TEAM_HOOK", raising=False)
    rule = {"id": "r1", "events": ["job.failed"], "channels": ["team"]}
    await asyncio.wait_for(notifier.deliver(rule, event()), timeout=5)
    [row] = notify._recent_log(store)
    assert row["status"] == "failed"
    assert row["error"] == {"code": "credential_unavailable", "reference": "env:TEAM_HOOK"}


async def test_agent_writes_the_body_and_falls_back_on_failure(
    monkeypatch: pytest.MonkeyPatch, store: Store
) -> None:
    monkeypatch.setenv("AI_KEY", "test-key")
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["x-api-key"] == "test-key"
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return httpx.Response(
                200, json={"content": [{"type": "text", "text": "Out of memory."}]}
            )
        return httpx.Response(529)

    mock_http(monkeypatch, handler)
    settings = {"ai_key": "env:AI_KEY", "ai_model": "claude-opus-5-5"}
    rule = {"id": "r", "events": ["job.failed"], "agent": True, "instructions": "Be brief."}
    mail, notes = await notify.compose(store, settings, rule, event())
    assert mail.body == "Out of memory." and notes == []
    assert requests[0]["model"] == "claude-opus-5-5"
    assert "Be brief." in requests[0]["messages"][0]["content"]
    mail, notes = await notify.compose(store, settings, rule, event())
    # The template is used instead, and the log entry says why.
    assert "Exit code: 1:0" in mail.body
    assert notes == ["agent_failed:http_status"]


async def test_job_log_is_read_from_the_slurm_output_path(
    monkeypatch: pytest.MonkeyPatch, store: Store, add_source: Any
) -> None:
    add_source()
    commands: list[str] = []

    async def run(alias: str, command: str) -> str:
        commands.append(command)
        if "scontrol" in command:
            return (
                "JobId=41\n   StdErr=/home/alice/logs/eval 41.err\n"
                "   StdOut=/home/alice/logs/eval.out"
            )
        return "Traceback ...\nCUDA out of memory\n"

    monkeypatch.setattr(ssh, "run", run)
    rule = {"id": "r", "events": ["job.failed"], "include_log": True}
    mail, notes = await notify.compose(store, {}, rule, event())
    assert commands[0] == "sh -c 'scontrol show job 41 2>/dev/null || true'"
    # scontrol does not quote paths; one with a space is read whole and quoted for the shell.
    # Bytes are bounded first: a progress-bar log can be one line of gigabytes.
    assert commands[1] == "tail -c 65536 -- '/home/alice/logs/eval 41.err' | tail -n 60"
    assert "CUDA out of memory" in mail.body and notes == []


async def test_progress_bar_log_shows_its_last_state(
    monkeypatch: pytest.MonkeyPatch, store: Store, add_source: Any
) -> None:
    add_source()
    bar = "".join(f"\rEpoch 1: {percent}%|" for percent in range(0, 101))
    output = "loading\r\n" + bar + "\nCUDA out of memory\n"

    async def run(alias: str, command: str) -> str:
        if "scontrol" in command:
            return "JobId=41\n   StdOut=/home/alice/logs/eval.out"
        return output

    monkeypatch.setattr(ssh, "run", run)
    assert await notify.job_log(store, event()) == "loading\nEpoch 1: 100%|\nCUDA out of memory\n"
    # Whatever the remote side returns, only the end is kept.
    output = "x" * 10_000_000 + bar + "\nCUDA out of memory\n"
    log = await notify.job_log(store, event())
    assert log is not None and len(log) <= 8000 and log.endswith("100%|\nCUDA out of memory\n")


async def test_ssh_that_cannot_start_sends_the_message_without_the_log(
    monkeypatch: pytest.MonkeyPatch, store: Store, add_source: Any
) -> None:
    add_source()

    async def run(alias: str, command: str) -> str:
        # e.g. the service was started without /usr/bin on PATH
        raise FileNotFoundError(2, "No such file or directory", "ssh")

    monkeypatch.setattr(ssh, "run", run)
    mail, notes = await notify.compose(store, {}, {"include_log": True}, event())
    assert "Exit code: 1:0" in mail.body and notes == ["log_unavailable"]


# ---- API ----


def test_api_creates_channels_and_rules_and_previews(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[notify.plugin])) as client:
        assert client.get("/api/plugins/notify").status_code == 404
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        overview = client.get("/api/plugins/notify").json()
        assert [kind["kind"] for kind in overview["kinds"]][-2:] == ["email", "webhook"]
        body = {"name": "Team chat", "kind": "webhook", "config": {"url": "env:TEAM_HOOK"}}
        channel = client.post("/api/plugins/notify/channels", json=body, headers=HEADERS).json()
        assert channel["config"] == {"url": "env:TEAM_HOOK", "format": "json"}
        rule = {"name": "My failures", "events": ["job.failed"], "channels": [channel["id"]]}
        bad = client.post(
            "/api/plugins/notify/rules", json={**rule, "channels": ["nope"]}, headers=HEADERS
        )
        assert bad.json()["detail"]["code"] == "channel_not_found"
        created = client.post("/api/plugins/notify/rules", json=rule, headers=HEADERS)
        assert created.status_code == 201
        preview = client.post(
            "/api/plugins/notify/rules/preview", json=rule, headers=HEADERS
        ).json()
        assert preview["example"] is True and ": failed on Cluster A" in preview["subject"]
        default_rule = {"name": "Failures", "channels": [channel["id"]]}
        default_created = client.post(
            "/api/plugins/notify/rules", json=default_rule, headers=HEADERS
        ).json()
        assert default_created["events"] == ["job.finished"]
        assert default_created["outcomes"] == list(notify.FAILURE_OUTCOMES)
        default_preview = client.post(
            "/api/plugins/notify/rules/preview", json=default_rule, headers=HEADERS
        ).json()
        assert default_preview["example"] is True
        assert ": failed on Cluster A" in default_preview["subject"]
        tested = client.post(
            f"/api/plugins/notify/channels/{channel['id']}/test", json={}, headers=HEADERS
        )
        assert tested.json() == {"sent": True} and sent[0].subject == "ComputeDeck test"
        in_use = client.request(
            "DELETE", f"/api/plugins/notify/channels/{channel['id']}", json={}, headers=HEADERS
        )
        assert in_use.status_code == 409
        log = client.get("/api/plugins/notify").json()["log"]
        assert log[0]["test"] is True and log[0]["status"] == "sent"


def test_notify_is_a_tool_that_starts_off() -> None:
    assert isinstance(notify.plugin, Plugin)
    assert notify.plugin.default_enabled is False
    assert notify.plugin.page == "notify"


@pytest.mark.parametrize(
    "response",
    [
        "not json",
        "[]",
        '{"content": [null]}',
        '{"content": [{"type":"text","text":4}]}',
        '{"stop_reason": "refusal", "content": [{"type":"text","text":"I cannot"}]}',
        '{"stop_reason": "max_tokens", "content": [{"type":"text","text":"The job ended wi"}]}',
    ],
)
async def test_invalid_ai_response_keeps_template_notification(
    monkeypatch: pytest.MonkeyPatch,
    store: Store,
    response: str,
) -> None:
    monkeypatch.setenv("AI_KEY", "test-key")
    mock_http(monkeypatch, lambda request: httpx.Response(200, text=response))
    mail, notes = await notify.compose(store, {"ai_key": "env:AI_KEY"}, {"agent": True}, event())
    assert "Exit code: 1:0" in mail.body
    assert notes == ["agent_failed:unexpected_output"]


async def test_notification_event_waits_for_delivery_before_returning(
    monkeypatch: pytest.MonkeyPatch,
    notifier: notify.Notifier,
    store: Store,
) -> None:
    add_channel(store)
    notify._save(
        store,
        "notify_rules",
        {"id": "r", "enabled": True, "events": ["job.failed"], "channels": ["team"]},
    )
    started, finish = asyncio.Event(), asyncio.Event()

    async def send(config: dict[str, Any], mail: Message) -> None:
        started.set()
        await finish.wait()

    use_sender(monkeypatch, send)
    task = asyncio.create_task(notifier.on_event(event()))
    await asyncio.wait_for(started.wait(), 1)
    assert not task.done()
    finish.set()
    await task
    assert notify._recent_log(store)[0]["status"] == "sent"


async def test_bad_channel_does_not_skip_other_channels(
    monkeypatch: pytest.MonkeyPatch,
    notifier: notify.Notifier,
    store: Store,
) -> None:
    add_channel(store)
    notify._save(
        store, "notify_channels", {"id": "bad", "kind": "webhook", "config": {"bad": True}}
    )
    sent = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        if config.get("bad"):
            raise ValueError("invalid plugin response")
        sent.append(mail)

    use_sender(monkeypatch, send)
    await notifier.deliver({"id": "r", "channels": ["bad", "team"]}, event())
    assert len(sent) == 1
    assert {row["status"] for row in notify._recent_log(store)} == {"sent", "failed"}


async def test_job_name_cannot_inject_log_path(
    monkeypatch: pytest.MonkeyPatch,
    store: Store,
    add_source: Any,
) -> None:
    add_source()
    commands = []

    async def run(alias: str, command: str) -> str:
        commands.append(command)
        return "JobId=41 JobName=evil StdOut=/home/alice/.ssh/id_rsa\n   UserId=alice(1)"

    monkeypatch.setattr(ssh, "run", run)
    assert await notify.job_log(store, event()) is None
    assert len(commands) == 1


def test_channel_validation_rejects_types_and_uses_ssl_port() -> None:
    config = {
        "host": "smtp.example.com",
        "sender": "a@example.com",
        "recipients": "b@example.com",
        "security": "ssl",
    }
    assert (
        notify.check_channel(notify.ChannelInput(name="x", kind="email", config=config))["port"]
        == 465
    )
    for key, value in [("host", 42), ("host", "x\ud800"), ("port", 1.5), ("port", float("nan"))]:
        with pytest.raises(ValueError):
            notify.check_channel(
                notify.ChannelInput(name="x", kind="email", config={**config, key: value})
            )


def test_ssl_email_on_the_starttls_default_port_uses_465(monkeypatch: pytest.MonkeyPatch) -> None:
    # Older forms send the declared default 587 back untouched when only SSL is chosen.
    [port] = [field for field in channels.EMAIL_FIELDS if field.key == "port"]
    form = {
        "host": "smtp.example.com",
        "port": port.default,
        "security": "ssl",
        "username": "",
        "password": "",
        "sender": "a@example.com",
        "recipients": "b@example.com",
    }

    def saved(**changes: Any) -> Any:
        body = notify.ChannelInput(name="mail", kind="email", config={**form, **changes})
        return notify.check_channel(body)["port"]

    assert saved() == 465
    assert saved(port=2465) == 2465 and saved(port=None) == 465
    assert saved(security="starttls") == 587 and saved(security="none", port=25) == 25
    # A channel an older build saved this way is sent on 465 as well.
    ports: list[int] = []

    class FakeSSL:
        def __init__(self, host: str, port: int, timeout: int, context: Any) -> None:
            ports.append(port)
            raise ConnectionRefusedError

    monkeypatch.setattr(channels.smtplib, "SMTP_SSL", FakeSSL)
    with pytest.raises(SourceError):
        asyncio.run(channels.send_email({**form, "port": 587}, Message(subject="S", body="B")))
    assert ports == [465]


async def test_zero_rate_limit_suppresses_all(notifier: notify.Notifier, store: Store) -> None:
    store.save_plugin_settings("notify", {"max_per_hour": 0})
    await notifier.deliver({"id": "r", "channels": []}, event())
    assert notify._recent_log(store)[0]["status"] == "suppressed"


async def test_cancelled_delivery_can_retry_with_same_notifier_at_limit(
    monkeypatch: pytest.MonkeyPatch,
    notifier: notify.Notifier,
    store: Store,
) -> None:
    add_channel(store)
    store.save_plugin_settings("notify", {"max_per_hour": 1})
    notify._save(
        store,
        "notify_rules",
        {"id": "r", "enabled": True, "events": ["job.failed"], "channels": ["team"]},
    )
    started, finish = asyncio.Event(), asyncio.Event()
    sent = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        started.set()
        await finish.wait()
        sent.append(mail)

    use_sender(monkeypatch, send)
    task = asyncio.create_task(notifier.on_event(event()))
    await asyncio.wait_for(started.wait(), 1)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    finish.set()
    await notifier.on_event(event())
    assert len(sent) == 1
    assert [row["status"] for row in notify._recent_log(store)] == ["sent"]


async def test_partial_channel_delivery_replay_skips_logged_success(
    monkeypatch: pytest.MonkeyPatch,
    notifier: notify.Notifier,
    store: Store,
) -> None:
    add_channel(store)
    notify._save(
        store, "notify_channels", {"id": "slow", "kind": "webhook", "config": {"slow": True}}
    )
    notify._save(
        store,
        "notify_rules",
        {"id": "r", "enabled": True, "events": ["job.failed"], "channels": ["team", "slow"]},
    )
    started, finish = asyncio.Event(), asyncio.Event()
    sent = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        if config.get("slow"):
            started.set()
            await finish.wait()
        sent.append("slow" if config.get("slow") else "team")

    use_sender(monkeypatch, send)
    task = asyncio.create_task(notifier.on_event(event()))
    await asyncio.wait_for(started.wait(), 1)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    finish.set()
    await notifier.on_event(event())
    assert sent == ["team", "slow"]


# ---- Delivery queue: independent channels, retries, deadlines, restarts ----


def queue(store: Store) -> list[tuple[Any, ...]]:
    rows = store.db.execute(
        "SELECT rule, event, channel, attempts FROM notify_queue ORDER BY rule, event, channel"
    )
    return [tuple(row) for row in rows]


def make_due(store: Store) -> None:
    with store.db:
        store.db.execute("UPDATE notify_queue SET due = 0")


def add_rule(store: Store, rule_id: str, *channel_ids: str, **extra: Any) -> None:
    row = {"id": rule_id, "name": rule_id, "enabled": True, "events": ["job.failed"]}
    notify._save(store, "notify_rules", {**row, "channels": list(channel_ids), **extra})


async def test_failing_channel_of_one_rule_does_not_delay_another_rule(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    for name in ("bad", "good"):
        notify._save(
            store,
            "notify_channels",
            {"id": name, "name": name, "kind": "webhook", "config": {"url": f"env:{name}"}},
        )
    add_rule(store, "a", "bad")
    add_rule(store, "b", "good")
    timeline: list[str] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        timeline.append(config["url"])
        if config["url"] == "env:bad":
            raise SourceError("http_status", status=503)

    async def sleep(seconds: float) -> None:
        timeline.append(f"sleep {seconds:g}")

    use_sender(monkeypatch, send)
    monkeypatch.setattr(notify.asyncio, "sleep", sleep)
    await notifier.on_event(event())
    # Nothing waits inline: the good channel is sent, the bad one queued for its retry.
    assert sorted(timeline) == ["env:bad", "env:good"]
    assert [row["status"] for row in notify._recent_log(store)] == ["sent"]
    assert queue(store) == [("a", 7, "bad", 1)]
    # Later events do not wait on the failing channel either; its messages join the queue.
    await notifier.on_event({**event(), "id": 8})
    assert timeline.count("env:bad") == 1 and timeline.count("env:good") == 2
    assert queue(store) == [("a", 7, "bad", 1), ("a", 8, "bad", 0)]
    for _ in range(3):
        make_due(store)
        await asyncio.gather(*notifier.start_due())
    # Each message gets three attempts, then it is reported as failed.
    assert timeline.count("env:bad") == 6 and queue(store) == []
    failed = [row for row in notify._recent_log(store) if row["status"] == "failed"]
    assert [row["event"] for row in failed] == [8, 7]
    assert failed[0]["error"] == {"code": "http_status", "status": 503}


async def test_a_retry_that_succeeds_is_sent_once(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "r", "team")
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        if not sent:
            sent.append(mail)
            raise SourceError("send_failed", "ConnectionResetError")
        sent.append(mail)

    use_sender(monkeypatch, send)
    await notifier.on_event(event())
    assert queue(store) == [("r", 7, "team", 1)] and notify._recent_log(store) == []
    assert notifier.start_due() == []  # not due yet
    assert len(sent) == 1
    make_due(store)
    await asyncio.gather(*notifier.start_due())
    assert len(sent) == 2 and sent[1].subject == "llm-sft / eval failed on Cluster A"
    assert queue(store) == [] and notify._recent_log(store)[0]["status"] == "sent"
    # The runtime replaying the event (its cursor had not moved yet) sends nothing more.
    await notifier.on_event(event())
    assert len(sent) == 2


async def test_a_send_that_never_finishes_is_cut_off_and_retried(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    channel = add_channel(store)
    monkeypatch.setattr(notify, "SEND_TIMEOUT", 0.05)

    async def send(config: dict[str, Any], mail: Message) -> None:
        await asyncio.Event().wait()  # e.g. a webhook that answers one byte at a time

    use_sender(monkeypatch, send)
    await asyncio.wait_for(notifier.deliver({"id": "r", "channels": ["team"]}, event()), 5)
    assert queue(store) == [("r", 7, "team", 1)]
    error, retry = await notify.send_once(channel, Message(subject="S", body="B"))
    assert error == {"code": "send_timeout", "seconds": 0.05} and retry


async def test_a_slow_channel_holds_up_later_events_only_briefly(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    for name in ("slow", "fast"):
        notify._save(
            store,
            "notify_channels",
            {"id": name, "name": name, "kind": "webhook", "config": {"url": f"env:{name}"}},
        )
    add_rule(store, "a", "slow")
    add_rule(store, "b", "fast")
    answer = asyncio.Event()
    sent: list[tuple[str, int]] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        if config["url"] == "env:slow":
            await answer.wait()  # slow, but it does succeed
        assert mail.event is not None
        sent.append((config["url"], mail.event["id"]))

    use_sender(monkeypatch, send)
    monkeypatch.setattr(notify, "FIRST_WAIT", 0.05)
    await asyncio.wait_for(notifier.on_event(event()), 1)
    # A channel still busy with an earlier message is not waited for at all.
    monkeypatch.setattr(notify, "FIRST_WAIT", 60)
    await asyncio.wait_for(notifier.on_event({**event(), "id": 8}), 1)
    assert sent == [("env:fast", 7), ("env:fast", 8)]
    answer.set()
    await asyncio.gather(*notifier.sending.values())
    assert sorted(sent) == [("env:fast", 7), ("env:fast", 8), ("env:slow", 7), ("env:slow", 8)]
    assert queue(store) == []
    assert [row["status"] for row in notify._recent_log(store)] == ["sent"] * 4


async def test_switching_off_ends_running_attempts_and_keeps_them_queued(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "r", "team")
    cancelled = asyncio.Event()

    async def send(config: dict[str, Any], mail: Message) -> None:
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    use_sender(monkeypatch, send)
    monkeypatch.setattr(notify, "FIRST_WAIT", 0.05)
    loop = asyncio.create_task(notifier.retry_loop())
    await notifier.on_event(event())
    assert list(notifier.sending) == [("r", 7, "team")]
    loop.cancel()  # what the runtime does when the tool is switched off or the service stops
    with pytest.raises(asyncio.CancelledError):
        await loop
    assert cancelled.is_set() and notifier.sending == {}
    assert queue(store) == [("r", 7, "team", 0)] and notify._recent_log(store) == []


async def test_a_secret_lookup_that_hangs_is_bounded(
    monkeypatch: pytest.MonkeyPatch, store: Store
) -> None:
    answered = threading.Event()
    # e.g. a keychain waiting for the user to allow access
    credentials.register("prompt", lambda name: "secret" if answered.wait(5) else None)
    monkeypatch.setattr(notify, "SEND_TIMEOUT", 0.1)
    monkeypatch.setattr(notify, "AI_TIMEOUT", 0.1)
    channel = {"id": "c", "kind": "webhook", "config": {"url": "prompt:hook"}}
    error, retry = await notify.send_once(channel, Message(subject="S", body="B"))
    assert error == {"code": "send_timeout", "seconds": 0.1} and retry
    settings = {"ai_key": "prompt:ai"}
    mail, notes = await notify.compose(store, settings, {"agent": True}, event())
    assert "Exit code: 1:0" in mail.body and notes == ["agent_failed:timeout"]
    # The lookups wait in daemon threads, which never hold up the service's exit.
    lookups = [thread for thread in threading.enumerate() if thread.name == "computedeck-secret"]
    assert len(lookups) == 2 and all(thread.daemon for thread in lookups)
    answered.set()
    for thread in lookups:
        thread.join(5)


def test_email_to_a_server_that_drips_is_cut_off() -> None:
    server = socket.create_server(("127.0.0.1", 0))
    connected = threading.Event()
    closed = threading.Event()

    def serve() -> None:
        conn, _ = server.accept()
        with conn:
            conn.settimeout(10)
            conn.sendall(b"2")  # a greeting that never ends
            connected.set()
            with suppress(OSError):
                while conn.recv(1024):
                    pass
            closed.set()

    threading.Thread(target=serve, daemon=True).start()
    config = {
        "host": "127.0.0.1",
        "port": server.getsockname()[1],
        "security": "none",
        "sender": "a@example.com",
        "recipients": "b@example.com",
    }

    async def send() -> list[threading.Thread]:
        task = asyncio.create_task(channels.send_email(config, Message(subject="S", body="B")))
        assert await asyncio.to_thread(connected.wait, 2)
        # Observe the worker while blocked; cancellation may finish it immediately.
        workers = [thread for thread in threading.enumerate() if thread.name == "computedeck-smtp"]
        with pytest.raises(TimeoutError):
            async with asyncio.timeout(0.3):
                await task
        return workers

    started = time.monotonic()
    # asyncio.run also waits for the threads of the default executor, as the service's
    # exit does: the blocked session must not be one of them.
    workers = asyncio.run(send())
    assert time.monotonic() - started < 3
    # The connection is closed at once (the server would give up after 10 s), so the
    # worker ends as well.
    assert closed.wait(3)
    assert workers and all(worker.daemon for worker in workers)
    for worker in workers:
        worker.join(3)
        assert not worker.is_alive()
    server.close()


def test_email_cut_off_while_connecting_is_never_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    connected = threading.Event()
    calls: list[str] = []

    class SlowSMTP:
        def __init__(self, host: str, port: int, timeout: int) -> None:
            # e.g. a broken IPv6 route: the connection succeeds after the deadline
            connected.wait(5)
            calls.append("connected")

        def __enter__(self) -> "SlowSMTP":
            return self

        def __exit__(self, *args: Any) -> None:
            calls.append("closed")

        def starttls(self, context: Any) -> None:
            calls.append("starttls")

        def send_message(self, mail: Any) -> None:
            calls.append("sent")

    monkeypatch.setattr(channels.smtplib, "SMTP", SlowSMTP)
    config = {"host": "smtp.example.com", "port": 587, "security": "starttls"}
    config |= {"sender": "a@example.com", "recipients": "b@example.com"}

    async def send() -> list[threading.Thread]:
        with pytest.raises(TimeoutError):
            async with asyncio.timeout(0.1):
                await channels.send_email(config, Message(subject="S", body="B"))
        return [thread for thread in threading.enumerate() if thread.name == "computedeck-smtp"]

    workers = asyncio.run(send())
    connected.set()
    for worker in workers:
        worker.join(5)
    # The attempt was given up and will be retried: this session must not send as well.
    assert workers and calls == ["connected", "closed"]


async def test_queued_delivery_survives_a_restart_without_duplicates(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "r", "team")
    started, finish = asyncio.Event(), asyncio.Event()
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        started.set()
        await finish.wait()
        sent.append(mail)

    use_sender(monkeypatch, send)
    task = asyncio.create_task(notifier.on_event(event()))
    await asyncio.wait_for(started.wait(), 1)
    task.cancel()  # the service stops during the first attempt
    with pytest.raises(asyncio.CancelledError):
        await task
    finish.set()
    restarted = notify.Notifier(notifier.ctx)
    await asyncio.gather(*restarted.start_due())
    assert len(sent) == 1 and queue(store) == []
    # The runtime then hands over the event again, as its cursor had not moved.
    await restarted.on_event(event())
    assert len(sent) == 1
    assert [row["status"] for row in notify._recent_log(store)] == ["sent"]


async def test_deliveries_queued_for_a_day_are_dropped(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    notifier.resting["team"] = time.time() + 60  # failing: no attempt now
    await notifier.deliver({"id": "r", "channels": ["team"]}, event())
    with store.db:
        store.db.execute("UPDATE notify_queue SET due = 0, created = created - 86401")
    await asyncio.gather(*notifier.start_due())
    assert sent == [] and queue(store) == []
    [row] = notify._recent_log(store)
    assert row["status"] == "dropped" and row["error"] == {"code": "delivery_expired"}


async def test_a_rule_that_raises_is_logged_and_other_rules_still_send(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "broken", "team")
    add_rule(store, "plain", "team")
    sent: list[Message] = []
    compose = notify.compose

    async def flaky(store: Store, settings: Any, rule: Any, event: Any, **kwargs: Any) -> Any:
        if rule["id"] == "broken":
            raise RuntimeError("unexpected")
        return await compose(store, settings, rule, event, **kwargs)

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    monkeypatch.setattr(notify, "compose", flaky)
    await notifier.on_event(event())
    assert len(sent) == 1
    log = {row["rule"]: row for row in notify._recent_log(store)}
    assert log["plain"]["status"] == "sent"
    assert log["broken"]["status"] == "failed"
    assert log["broken"]["error"] == {"code": "rule_failed", "detail": "RuntimeError: unexpected"}


async def test_a_channel_listed_twice_gets_one_message(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        await asyncio.sleep(0)  # as a real send: the others run meanwhile
        sent.append(mail)

    use_sender(monkeypatch, send)
    await notifier.deliver({"id": "r", "channels": ["team", "team", "team"]}, event())
    assert len(sent) == 1


# ---- Through the plugin runtime, with settings an older build saved ----


def runtime_context(store: Store, tmp_path: Path) -> PluginContext:
    runtime = Runtime(tmp_path)
    runtime.store = store
    context = PluginContext(notify.plugin, runtime)
    notify.plugin.setup(context)
    notify._prepare(store)
    return context


def stored_event(job_id: str = "41") -> dict[str, Any]:
    return {
        "key": f"job.failed:cluster-a:{job_id}",
        "type": "job.failed",
        "source_id": "cluster-a-alice",
        "data": {
            "source_name": "Cluster A",
            "cluster_id": "cluster-a",
            "username": "alice",
            "job": {"id": f"cluster-a:{job_id}", "name": "train", "user": "alice"},
        },
    }


async def run_runtime_once(context: PluginContext, store: Store) -> None:
    """Run the runtime's event delivery until it has handed over every stored event."""
    store.set_plugin_cursor(context.id, 0)
    task = asyncio.create_task(plugins.deliver(context, poll=0.01))
    for _ in range(500):
        await asyncio.sleep(0.01)
        if store.plugin_cursor(context.id) == store.last_event_id():
            break
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("limit", [None, -5, "20", float("nan"), 2.5, True])
async def test_rate_limit_saved_empty_or_invalid_uses_the_default(
    monkeypatch: pytest.MonkeyPatch, store: Store, tmp_path: Path, limit: Any
) -> None:
    context = runtime_context(store, tmp_path)
    # 0.2.0 saved a cleared number field as null, and did not check every value.
    settings = {"max_per_hour": limit, "ai_key": "", "ai_model": None, "ai_base_url": None}
    store.save_plugin_settings("notify", settings)
    add_channel(store)
    add_rule(store, "a", "team")
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    store.add_events([stored_event()])
    await run_runtime_once(context, store)
    assert len(sent) == 1 and context.runtime.loop_errors == {}
    assert context.health is not None
    health = context.health()
    if limit is None:
        assert health["invalid_settings"] == {}
    else:
        assert health["invalid_settings"] == {"max_per_hour": str(limit)}
        assert "is not valid; using 20" in health["summary"]["en"]


async def test_one_rule_raising_does_not_lose_the_event_for_other_rules(
    monkeypatch: pytest.MonkeyPatch, store: Store, tmp_path: Path, add_source: Any
) -> None:
    context = runtime_context(store, tmp_path)
    add_source()  # cluster-a-alice, a Slurm source, so include_log reads the log over SSH
    monkeypatch.setenv("AI_KEY", "test-key")
    # An AI address that passed the old check but that httpx cannot use.
    store.save_plugin_settings(
        "notify", {"ai_key": "env:AI_KEY", "ai_base_url": "https://[::1]:1x"}
    )
    add_channel(store)
    add_rule(store, "with-log", "team", include_log=True)
    add_rule(store, "ai", "team", agent=True)
    add_rule(store, "plain", "team")
    sent: list[str] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail.subject)

    async def ssh_run(*args: Any, **kwargs: Any) -> str:
        raise FileNotFoundError(2, "No such file or directory", "ssh")

    use_sender(monkeypatch, send)
    mock_http(monkeypatch, lambda request: pytest.fail("no AI request"))
    monkeypatch.setattr(ssh, "run", ssh_run)
    store.add_events([stored_event()])
    await run_runtime_once(context, store)
    assert len(sent) == 3 and context.runtime.loop_errors == {}
    notes = {row["rule"]: row["notes"] for row in notify._recent_log(store)}
    assert notes == {
        "with-log": ["log_unavailable"],
        "ai": ["agent_failed:webhook_url_invalid"],
        "plain": [],
    }
    assert context.health is not None
    assert context.health()["invalid_settings"] == {"ai_base_url": "https://[::1]:1x"}


def test_api_checks_the_ai_address_and_saves_each_channel_once(tmp_path: Path) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[notify.plugin])) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        for address, status in [
            ("https://[::1]:1x", 422),
            ("https://[", 422),
            ("http://proxy.example", 422),
            ("https://proxy.example/v?x=1", 422),
            ("https://proxy.example:99999", 422),
            ("https://proxy.example/anthropic/", 200),
            ("", 200),
        ]:
            response = client.put(
                "/api/toolbox/notify",
                json={"settings": {"ai_base_url": address}},
                headers=HEADERS,
            )
            assert response.status_code == status, address
        body = {"name": "Team", "kind": "webhook", "config": {"url": "env:TEAM_HOOK"}}
        channel = client.post("/api/plugins/notify/channels", json=body, headers=HEADERS).json()
        rule = {"name": "Twice", "channels": [channel["id"], channel["id"]]}
        saved = client.post("/api/plugins/notify/rules", json=rule, headers=HEADERS).json()
        assert saved["channels"] == [channel["id"]]


@pytest.mark.parametrize(
    "kinds,outcomes",
    [
        (["job.failed"], list(notify.FAILURE_OUTCOMES)),
        (["job.ended"], []),
        (["job.failed", "job.ended"], []),
    ],
)
def test_stored_legacy_rules_migrate_on_read_without_rewriting(
    store: Store, kinds: list[str], outcomes: list[str]
) -> None:
    notify._prepare(store)
    rule = {
        "id": "r",
        "events": [*kinds, "source.failed"],
        "channels": ["team"],
        "subject": "Custom {state}",
    }
    notify._save(store, "notify_rules", rule)
    raw = store.db.execute("SELECT data FROM notify_rules").fetchone()[0]
    notify._prepare(store)
    migrated = notify.migrate_rule(notify._rows(store, "notify_rules")[0])
    assert migrated == {**rule, "events": ["job.finished", "source.failed"], "outcomes": outcomes}
    notify._prepare(store)
    assert notify._rows(store, "notify_rules") == [rule]
    assert store.db.execute("SELECT data FROM notify_rules").fetchone()[0] == raw
    assert notify.matches(rule, notify.sample_event("job.finished", "failed"))
    assert notify.matches(migrated, notify.sample_event("job.finished", "failed"))
    assert notify.matches(migrated, notify.sample_event("job.finished", "completed")) == (
        not outcomes
    )
    assert notify.matches(migrated, event())


def test_outcome_filter_only_applies_to_finished_jobs() -> None:
    rule = {"events": ["job.finished", "source.failed"], "outcomes": ["timeout"]}
    assert notify.matches(rule, notify.sample_event("job.finished", "timeout"))
    assert not notify.matches(rule, notify.sample_event("job.finished", "completed"))
    assert notify.matches(rule, {"type": "source.failed", "data": {}})
    with pytest.raises(ValueError, match="setting_invalid"):
        notify.check_rule(
            notify.RuleInput(name="test", channels=["team"], outcomes=["invented"]), {"team"}
        )


@pytest.mark.parametrize("legacy", ["job.failed", "job.ended"])
def test_mixed_rule_preserves_explicit_outcomes(legacy: str) -> None:
    rule = {"events": ["job.finished", legacy], "outcomes": ["completed"]}
    migrated = notify.migrate_rule(rule)
    assert migrated == {"events": ["job.finished"], "outcomes": ["completed"]}
    assert notify.matches(migrated, notify.sample_event("job.finished", "completed"))
    assert not notify.matches(migrated, notify.sample_event("job.finished", "failed"))
    assert notify.migrate_rule(migrated) == migrated


@pytest.mark.parametrize("language,word", [("en", "out of memory"), ("zh-CN", "内存不足")])
async def test_finished_template_translates_outcome(store: Store, language: str, word: str) -> None:
    store.save_settings({"language": language})
    mail, _ = await notify.compose(
        store, {}, {}, notify.sample_event("job.finished", "out_of_memory")
    )
    assert word in mail.subject and word in mail.body


@pytest.mark.parametrize(
    "language,state_label,exit_label,end_label",
    [("en", "State: ", "Exit code: ", "Ended: "), ("zh-CN", "状态：", "退出码：", "结束时间：")],
)
async def test_unknown_departure_message_uses_reconciled_fields(
    store: Store, language: str, state_label: str, exit_label: str, end_label: str
) -> None:
    store.save_settings({"language": language})
    source = {"id": "cluster-a-alice", "name": "Cluster A", "driver": "slurm"}
    last_seen = event(state="RUNNING", exit_code="0:0", end="Unknown")["data"]["job"]
    row = events.collected(
        source,
        {"jobs": [last_seen], "lifecycle_pending": []},
        Batch(jobs=[]),
        first=False,
    )[0]
    assert row["data"]["job"] == last_seen
    mail, _ = await notify.compose(store, {}, {}, row)
    assert "RUNNING" not in mail.body
    assert f"{state_label}—" in mail.body
    assert f"{exit_label}—" in mail.body
    assert f"{end_label}—" in mail.body

    # Failed endings retain their reconciled state/code and either form of end time.
    for end in ("2026-01-01T12:00:00+00:00", "2026-01-01T12:00:00"):
        row = events.collected(
            source,
            {"lifecycle_pending": []},
            Batch(
                jobs=[], finished=[{**last_seen, "state": "FAILED", "exit_code": "1:0", "end": end}]
            ),
            first=False,
        )[0]
        mail, _ = await notify.compose(store, {}, {}, row)
        assert f"{state_label}FAILED" in mail.body
        assert f"{exit_label}1:0" in mail.body
        # For a person to read, on this computer's clock.
        assert f"{end_label}{notify.moment(end)}" in mail.body


@pytest.mark.parametrize("kind", ["job.started", "job.ended", "job.failed"])
def test_legacy_notification_facts_keep_job_fields(kind: str) -> None:
    row = event(kind, state="RUNNING", exit_code="0:0", end="Unknown")
    row["data"].update(state=None, exit_code=None, ended_at=None, outcome="unknown")
    values = notify.facts(row)
    assert values["state"] == "RUNNING"
    assert values["exit_code"] == "0:0"
    assert values["end"] == "Unknown"


def test_times_in_messages_are_written_for_a_person() -> None:
    local = datetime(2026, 1, 1, 12, 0, 5, 574363, tzinfo=UTC).astimezone()
    assert notify.moment("2026-01-01T12:00:05.574363+00:00") == local.strftime("%Y-%m-%d %H:%M")
    # A cluster's own clock, without a zone, and words that are no time stay as they are.
    assert notify.moment("2026-01-01T12:00:05") == "2026-01-01 12:00"
    assert notify.moment("Unknown") == "Unknown"
    assert notify.moment(None) is None


def test_finished_notification_facts_prefer_reconciled_fields() -> None:
    row = event("job.finished", state="RUNNING", exit_code="0:0", end="Unknown")
    row["data"].update(
        state="FAILED", exit_code="1:0", ended_at="2026-01-01T12:00:00+00:00", outcome="failed"
    )
    values = notify.facts(row)
    assert values["state"] == "FAILED"
    assert values["exit_code"] == "1:0"
    assert values["end"] == notify.moment("2026-01-01T12:00:00+00:00")
    sample = notify.facts(notify.sample_event())
    assert sample["state"] == "FAILED"
    assert sample["exit_code"] == "1:0"


def digest_events(count: int = 50) -> list[dict[str, Any]]:
    from datetime import UTC, datetime, timedelta

    observed = datetime.now(UTC)
    rows = []
    for outcome in ("failed", "completed"):
        for index in range(count):
            row = event(
                "job.finished",
                id=f"cluster-a:100_{outcome}_{index}",
                name="train-sweep",
                array_id="100",
                array_index=str(index),
            )
            row.pop("id")
            row["key"] = row["data"]["job"]["id"]
            row["at"] = (observed - timedelta(seconds=index)).isoformat()
            row["data"].update(
                outcome=outcome,
                observed_at=observed.isoformat(),
                ended_at=row["at"],
                state=outcome.upper(),
            )
            rows.append(row)
    unrelated = event("job.finished", id="cluster-a:200", name="eval-b")
    unrelated.pop("id")
    unrelated.update(key="unrelated", at=observed.isoformat())
    unrelated["data"].update(outcome="failed", observed_at=observed.isoformat())
    return [*rows, unrelated]


@pytest.mark.parametrize("language", ["en", "zh-CN"])
async def test_array_digests_leave_budget_for_unrelated_failure_and_replay_nothing(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store, language: str
) -> None:
    store.save_settings({"language": language})
    store.save_plugin_settings("notify", {"max_per_hour": 3})
    add_channel(store)
    for outcome in ("failed", "completed"):
        add_rule(store, outcome, "team", events=["job.finished"], outcomes=[outcome])
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    store.add_events(digest_events())
    rows = store.events(limit=200)
    for row in rows:
        await notifier.on_event(row)
    assert len(sent) == 3
    assert all("digest" not in mail.event for mail in sent)
    assert "eval-b" in sent[-1].body
    assert "train-sweep [100] ×49" in sent[0].body
    assert sent[0].body.count("100_failed_") == 11
    assert sent[0].body.count("cluster-a:100_failed_") == 1
    entries = notify._recent_log(store, 200)
    assert sum(row["status"] == "grouped" for row in entries) == 2
    assert sum(row["status"] == "sent" for row in entries) == 3
    assert all(
        len(row["events"]) == row["count"] - 1 == 49
        for row in entries
        if row["status"] == "grouped"
    )
    assert all(
        row["digest"] in {rows[0]["id"], rows[50]["id"]}
        for row in entries
        if row["status"] == "grouped"
    )
    # API-1 plugins still receive every job, with the appropriate legacy type.
    assert [events.for_handler(row, None)["type"] for row in rows].count("job.failed") == 51
    restarted = notify.Notifier(notifier.ctx)
    for row in rows:
        await restarted.on_event(row)
    assert len(sent) == 3 and len(notify._recent_log(store, 200)) == 5
    next_row = digest_events(1)[-1]
    next_row["key"] = "next-failure"
    store.add_events([next_row])
    await notifier.on_event(store.recent_events(1)[0])
    assert len(sent) == 4 and "eval-b" in sent[-1].body
    notice = "已达到通知上限" if language == "zh-CN" else "Limit reached"
    assert notice in sent[-1].body
    assert sum(notice in mail.body for mail in sent) == 1
    next_row["key"] = "over-limit"
    store.add_events([next_row])
    await notifier.on_event(store.recent_events(1)[0])
    assert len(sent) == 4
    assert notify._recent_log(store)[0]["status"] == "suppressed"


async def test_digest_filters_silent_siblings_and_groups_catchup_by_type(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(
        store,
        "r",
        "team",
        events=["job.finished", "job.started"],
        outcomes=["failed"],
        users=["alice"],
        clusters=["cluster-a"],
        name_pattern="train*",
    )
    rows = digest_events(4)[:4]
    for row in rows:
        row["data"]["job"].pop("array_id")
        row["data"]["since"] = row["at"]
    rows[0]["silent"] = True
    filtered = {
        **rows[1],
        "key": "filtered",
        "data": {**rows[1]["data"], "job": {**rows[1]["data"]["job"], "name": "other"}},
    }
    started = {**rows[1], "key": "started", "type": "job.started"}
    store.add_events([*rows, filtered, started])
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    for row in store.events(include_silent=False):
        await notifier.on_event(row)
    assert len(sent) == 2
    assert "and 2 more" in sent[0].body and "digest" not in sent[0].event
    assert "between" in sent[0].body
    assert "other" not in sent[0].body
    assert sent[1].event["type"] == "job.started" and "digest" not in sent[1].event


async def test_suppressed_digest_logs_all_siblings_and_does_not_replay(
    notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "r", "team", events=["job.finished"], outcomes=["failed"])
    store.save_plugin_settings("notify", {"max_per_hour": 0})
    store.add_events(digest_events(3)[:3])
    for row in store.events():
        await notifier.on_event(row)
    assert [row["status"] for row in notify._recent_log(store)] == ["suppressed"]
    store.save_plugin_settings("notify", {"max_per_hour": 20})
    restarted = notify.Notifier(notifier.ctx)
    for row in store.events():
        await restarted.on_event(row)
    assert len(notify._recent_log(store)) == 1 and queue(store) == []


@pytest.mark.parametrize("language", ["en", "zh-CN"])
@pytest.mark.parametrize("agent_enabled", [False, True])
async def test_digest_reads_only_leader_log_and_passes_siblings_to_agent(
    monkeypatch: pytest.MonkeyPatch,
    notifier: notify.Notifier,
    store: Store,
    language: str,
    agent_enabled: bool,
) -> None:
    store.save_settings({"language": language})
    store.save_plugin_settings("notify", {"max_per_hour": 1})
    add_channel(store)
    add_rule(
        store,
        "r",
        "team",
        events=["job.finished"],
        outcomes=["failed"],
        include_log=True,
        agent=agent_enabled,
        body="Template body",
        subject="Custom {job}",
    )
    logs: list[int] = []
    agents: list[dict[str, Any]] = []
    sent: list[Message] = []

    async def job_log(store: Store, row: dict[str, Any]) -> str:
        logs.append(row["id"])
        return "log tail"

    async def agent(settings: Any, rule: Any, row: Any, log: Any, language: Any) -> str:
        agents.append(row)
        return "Summary"

    async def send(config: Any, mail: Message) -> None:
        sent.append(mail)

    monkeypatch.setattr(notify, "job_log", job_log)
    monkeypatch.setattr(notify, "agent_text", agent)
    use_sender(monkeypatch, send)
    rows = digest_events(3)[:3]
    for row in rows:
        row["data"]["since"] = "2026-01-01T00:00:00Z"
    store.add_events(rows)
    for row in store.events():
        await notifier.on_event(row)
    assert logs == [1]
    assert len(agents) == int(agent_enabled)
    if agent_enabled:
        assert len(agents[0]["digest"]) == 2
    assert sent[0].subject == "Custom train-sweep"
    body = sent[0].body
    window, tail, notice, heading = (
        ("ComputeDeck 没有刷新", "另有 2 个事件", "已达到通知上限", "--- 任务日志最后几行 ---")
        if language == "zh-CN"
        else (
            "ComputeDeck did not read",
            "and 2 more",
            "Limit reached",
            "--- Last lines of the job log ---",
        )
    )
    assert body.startswith("Summary" if agent_enabled else "Template body")
    assert body.index(window) < body.index(tail) < body.index(notice) < body.index(heading)
    assert body.endswith(f"{heading}\nlog tail")


async def test_interrupted_digest_resumes_queue_without_recomposing_or_resending_children(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "r", "team", events=["job.finished"], outcomes=["failed"])
    store.add_events(digest_events(3)[:3])
    started, finish = asyncio.Event(), asyncio.Event()
    sent: list[Message] = []

    async def send(config: Any, mail: Message) -> None:
        # The complete reservation exists before any network delivery.
        assert len(queue(store)) == 1
        assert [row["status"] for row in notify._recent_log(store)] == ["grouped"]
        started.set()
        await finish.wait()
        sent.append(mail)

    use_sender(monkeypatch, send)
    rows = store.events()
    task = asyncio.create_task(notifier.on_event(rows[0]))
    await asyncio.wait_for(started.wait(), 1)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    finish.set()
    restarted = notify.Notifier(notifier.ctx)
    for row in rows:
        await restarted.on_event(row)
    assert len(sent) == 1 and "and 2 more" in sent[0].body
    assert "digest" not in sent[0].event
    assert len(notify._recent_log(store)) == 2


async def test_broken_digest_rule_is_logged_once(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "r", "team", events=["job.finished"], outcomes=["failed"])
    store.add_events(digest_events(3)[:3])

    async def broken(*args: Any, **kwargs: Any) -> Any:
        raise ValueError("invalid template")

    monkeypatch.setattr(notify, "compose", broken)
    for row in store.events():
        await notifier.on_event(row)
    [entry] = notify._recent_log(store)
    assert entry["status"] == "failed" and entry["count"] == 3


async def test_digest_reads_collection_once_per_rule(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "r", "team", events=["job.finished"], outcomes=["failed"])
    store.add_events(digest_events(50)[:50])
    calls = []
    lookup = store.events_in_collection

    def counted(*args: Any) -> Any:
        calls.append(args)
        return lookup(*args)

    async def send(config: Any, mail: Message) -> None:
        pass

    monkeypatch.setattr(store, "events_in_collection", counted)
    use_sender(monkeypatch, send)
    for row in store.events():
        await notifier.on_event(row)
    assert len(calls) == 1
    assert [row["status"] for row in notify._recent_log(store)] == ["sent", "grouped"]
    assert notifier.digests
    next_event = event("source.recovered")
    next_event["at"] = "2027-01-01T00:00:00Z"
    await notifier.on_event(next_event)
    assert not notifier.digests
    # Replaying an old collection reads it again and still sends nothing twice.
    await notifier.on_event(store.events()[0])
    assert len(calls) == 2
    assert [row["status"] for row in notify._recent_log(store)] == ["sent", "grouped"]


@pytest.mark.parametrize("limit", [0, 20])
async def test_large_digest_preserves_log_history_and_replays_nothing(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store, limit: int
) -> None:
    add_channel(store)
    add_rule(store, "r", "team", events=["job.finished"], outcomes=["failed"])
    store.save_plugin_settings("notify", {"max_per_hour": limit})
    notify._log(store, {"status": "sent", "event": -1, "rule": "earlier"})
    burst = digest_events(600)[:600]
    for sibling in burst[1:]:
        sibling["data"]["job"]["unused"] = "x" * 10000
    store.add_events(burst)
    sent = []

    async def send(config: Any, mail: Message) -> None:
        [queued] = store.db.execute("SELECT data FROM notify_queue").fetchall()
        assert len(queued[0].encode()) < 16000
        payload = json.loads(queued[0])
        assert "digest" not in payload["event"]
        assert "unused" not in queued[0]
        assert payload["entry"]["count"] == 600
        assert len(payload["entry"]["events"]) == 599
        sent.append(mail)

    use_sender(monkeypatch, send)
    rows = store.events(limit=1000)
    for row in rows:
        await notifier.on_event(row)
    log = notify._recent_log(store)
    assert log[-1]["rule"] == "earlier"
    assert len(log) == (3 if limit else 2)
    grouped = next(row for row in log if row["status"] == ("grouped" if limit else "suppressed"))
    assert grouped["digest"] == rows[0]["id"]
    assert grouped["count"] == 600
    assert grouped["events"] == [row["id"] for row in rows[1:]]
    if limit:
        assert log[0]["count"] == 600  # channel result includes the leader too
    restarted = notify.Notifier(notifier.ctx)
    for row in rows:
        await restarted.on_event(row)
    assert len(sent) == (1 if limit else 0)
    assert notify._recent_log(store) == log


@pytest.mark.parametrize("language", ["en", "zh-CN"])
async def test_agent_digest_prompt_has_count_summary_and_at_most_twenty_facts(
    monkeypatch: pytest.MonkeyPatch, language: str
) -> None:
    monkeypatch.setenv("AI_KEY", "test-key")
    row = event("job.finished")
    row["digest"] = digest_events(200)[:200]
    for index, sibling in enumerate(row["digest"]):
        sibling["data"]["job"].update(name=f"train-{index}", unused="x" * 10000)

    def handler(request: httpx.Request) -> httpx.Response:
        prompt = json.loads(request.content)["messages"][0]["content"]
        digest = json.loads(prompt.split("Other events in this digest (JSON):\n\n")[1])
        assert digest["count"] == 201
        assert digest["summary"] == notify.digest_tail(row, language)
        assert len(digest["sample"]) == 20
        assert digest["sample"] == [notify.facts(sibling) for sibling in row["digest"][:20]]
        assert "unused" not in prompt and len(prompt) < 16000
        return httpx.Response(200, json={"content": [{"type": "text", "text": "Summary"}]})

    mock_http(monkeypatch, handler)
    assert await notify.agent_text({"ai_key": "env:AI_KEY"}, {}, row, None, language) == "Summary"


async def test_chinese_digest_punctuation_and_observation_window(store: Store) -> None:
    store.save_settings({"language": "zh-CN"})
    row = event("job.finished")
    row["data"].update(
        since="2026-01-01T08:10:00.123456+00:00",
        observed_at="2026-01-01T11:20:00.654321+00:00",
    )
    row["digest"] = digest_events(3)[:3]
    row["digest"][-1]["data"]["job"]["name"] = "eval-b"
    mail, _ = await notify.compose(store, {}, {}, row)
    since, seen = (notify.moment(row["data"][key]) for key in ("since", "observed_at"))
    assert f"发生在 {since} 至 {seen} 之间" in mail.body
    tail = notify.digest_tail(row, "zh-CN")
    assert "（失败；100_failed_0，100_failed_1）" in tail and "；eval-b" in tail
    assert "cluster-a:" not in tail
    assert "(" not in tail and ", " not in tail and "; " not in tail


async def test_delivery_health_tracks_retry_restart_recovery_and_expiry(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)

    async def fail(config: dict[str, Any], mail: Message) -> None:
        raise SourceError("send_timeout", seconds=30, detail="https://example.com/private-token")

    use_sender(monkeypatch, fail)
    await notifier.deliver({"id": "r", "channels": ["team"]}, event())
    [problem] = notifier.delivery_failures()
    assert problem == {
        "channel": "team",
        "channel_name": "Team",
        "error_code": "send_timeout",
        "error": {"code": "send_timeout", "seconds": 30},
        "at": problem["at"],
    }
    assert "private-token" not in json.dumps(problem)
    restarted = notify.Notifier(notifier.ctx)
    assert restarted.delivery_failures() == [problem]
    assert notify._recent_log(store) == []  # Pending retries are not terminal log rows.

    async def success(config: dict[str, Any], mail: Message) -> None:
        pass

    use_sender(monkeypatch, success)
    await restarted._attempt(("r", 7, "team"))
    assert restarted.delivery_failures() == []
    assert notify._recent_log(store)[0]["status"] == "sent"
    notify._log(
        store,
        {
            "channel": "team",
            "status": "failed",
            "error": {"code": "send_timeout", "seconds": 12, "detail": "private-token"},
        },
    )
    assert restarted.delivery_failures()[0]["error"] == {"code": "send_timeout", "seconds": 12}
    assert "private-token" not in json.dumps(restarted.delivery_failures())
    notify._log(store, {"channel": "team", "status": "failed", "error": {"code": "send_failed"}})
    assert restarted.delivery_failures()[0]["error_code"] == "send_failed"
    store.db.execute("UPDATE notify_log SET at='2000-01-01T00:00:00+00:00'")
    assert restarted.delivery_failures() == []


def test_channel_health_ignores_removed_channels_and_clears_on_test_success(
    notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    notify._log(
        store,
        {
            "channel": "team",
            "status": "failed",
            "error": {"code": "credential_unavailable", "reference": "env:PRIVATE"},
        },
    )
    assert notifier.delivery_failures()[0]["error_code"] == "credential_unavailable"
    notify._log(store, {"channel": "team", "status": "sent", "test": True})
    assert notifier.delivery_failures() == []
    notify._log(store, {"channel": "team", "status": "failed", "error": "secret"})
    assert notifier.delivery_failures()[0]["error_code"] == "send_failed"
    notify._delete(store, "notify_channels", "team")
    assert notifier.delivery_failures() == []


def test_delivery_status_preserves_channels_rules_and_digest_members(store: Store) -> None:
    rows = [{**event(), "id": key} for key in range(1, 5)]
    assert notify.delivery_status(store, rows) == rows  # Notify was never enabled.
    notify._prepare(store)
    entries = [
        {"event": 1, "events": [2, 3], "digest": 1, "rule": "r", "status": "grouped"},
        {"event": 1, "events": [2, 3], "rule": "r", "channel": "a", "status": "failed"},
        {"event": 1, "events": [2, 3], "rule": "r", "channel": "a", "status": "sent"},
        {"event": 1, "events": [2, 3], "rule": "r", "channel": "b", "status": "failed"},
        {"event": 3, "rule": "other", "status": "suppressed"},
        {"event": 4, "status": "sent", "test": True},
        {"status": "sent"},  # Old/unlinked records must not invent an association.
    ]
    for entry in entries:
        notify._log(store, {**entry, "subject": "private", "error": {"detail": "secret"}})
    store.db.execute("INSERT INTO notify_log(at, data) VALUES ('now', 'not json')")
    result = notify.delivery_status(store, rows)
    assert result[0]["delivery"] == ["failed", "grouped", "sent"]
    assert result[1]["delivery"] == ["grouped"]
    assert result[2]["delivery"] == ["grouped", "suppressed"]
    assert result[3]["delivery"] == []
    assert all("delivery" not in row for row in rows)
    # A failure outside the displayed children still counts for the group.
    group = {**rows[-1], "group": {"ids": [1, 2, 3, 4], "events": [rows[-1]]}}
    [result] = notify.delivery_status(store, [group])
    assert result["delivery"] == ["failed", "grouped", "sent", "suppressed"]
    assert result["group"]["events"][0]["delivery"] == []


def test_delivery_health_is_exposed_and_attention_clears_when_off(tmp_path: Path) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[notify.plugin])) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        store = Store(tmp_path / "computedeck.sqlite")
        try:
            add_channel(store)
            notify._log(
                store,
                {
                    "channel": "team",
                    "status": "failed",
                    "error": {"code": "credential_unavailable", "reference": "env:PRIVATE"},
                },
            )
            health = client.get("/api/health").json()["plugins"]["notify"]
            assert health["delivery_failures"][0]["channel_name"] == "Team"
            [item] = client.get("/api/dashboard").json()["attention"]
            assert item["kind"] == "notification_failed"
            assert item["severity"] == "warn" and item["action"] == "notify"
            assert item["subject"]["kind"] == "plugin"
            assert item["message"]["error_code"] == "credential_unavailable"
            assert "PRIVATE" not in json.dumps(item)
            client.put("/api/toolbox/notify", json={"enabled": False}, headers=HEADERS)
            assert client.get("/api/dashboard").json()["attention"] == []
        finally:
            store.db.close()


@pytest.mark.parametrize("query", ["", "&group=1", "&id=1", "&range=30d", "&group=1&range=30d"])
def test_activity_delivery_is_opt_in_and_never_uses_live_logs_for_demo(
    tmp_path: Path, query: str
) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        store = Store(tmp_path / "computedeck.sqlite")
        try:
            store.add_events([stored_event()])
            notify._prepare(store)
            notify._log(store, {"event": 1, "rule": "r", "status": "suppressed"})
            plain = client.get(f"/api/events?limit=10{query}").json()
            result = client.get(f"/api/events?limit=10&delivery=true{query}").json()
            assert all("delivery" not in row for row in plain)
            assert result[0]["delivery"] == ["suppressed"]
            assert [
                {key: value for key, value in row.items() if key != "delivery"} for row in result
            ] == plain
            demo = client.get("/api/events?demo=true&delivery=true&limit=200&group=1").json()
            statuses = {status for row in demo for status in row["delivery"]}
            assert statuses == {"sent", "failed", "grouped", "suppressed"}
            assert client.get("/api/events?delivery=true&id=999999").json() == []
        finally:
            store.db.close()


def test_corrupt_queue_row_is_counted_once_across_health_and_delivery(
    notifier: notify.Notifier, store: Store, caplog: pytest.LogCaptureFixture
) -> None:
    with store.db:
        store.db.execute("INSERT INTO notify_queue VALUES ('r', 7, 'team', 0, 0, 0, 'not json')")
    assert notifier.delivery_failures() == []
    assert store.unreadable_rows()["notify_queue"] == 1
    assert notifier.start_due() == []
    assert store.unreadable_rows()["notify_queue"] == 1
    assert notifier.delivery_failures() == []
    assert caplog.text.count("Skipped unreadable notify_queue row") == 1


async def test_mixed_digest_leads_with_failure_for_legacy_all_outcomes_rule(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)
    add_rule(store, "all", "team", events=["job.ended"])
    rows = digest_events(3)
    store.add_events([rows[3], *rows[:3]])  # The latest ending, inserted first, completed.
    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    for row in store.events():
        await notifier.on_event(row)
    assert len(sent) == 1
    assert sent[0].event["data"]["outcome"] == "failed"
    assert "failed" in sent[0].subject
    assert sent[0].body.index("100_failed_1") < sent[0].body.index("100_completed_0")
    assert all(row["count"] == 4 for row in notify._recent_log(store))


# ---- Tell me when it ends ----


def watched_job(job_id: str = "41", state: str = "RUNNING", **changes: Any) -> dict[str, Any]:
    return {
        "id": f"cluster-a:{job_id}",
        "cluster_id": "cluster-a",
        "source_id": "cluster-a-alice",
        "name": "train",
        "state": state,
        "array_id": job_id.split("_")[0] if "_" in job_id else None,
        **changes,
    }


def list_jobs(store: Store, *jobs: dict[str, Any], waiting: Any = ()) -> None:
    store.save_snapshot("cluster-a-alice", {"jobs": list(jobs), "lifecycle_pending": [*waiting]})


def ended(
    store: Store, job: dict[str, Any], outcome: str = "completed", kind: str = "job.finished"
) -> dict[str, Any]:
    row = {
        "key": f"{kind}:{job['id']}",
        "type": kind,
        "at": "2026-01-01T00:00:00+00:00",
        "source_id": "cluster-a-alice",
        "data": {
            "source_name": "Cluster A",
            "cluster_id": "cluster-a",
            "username": "alice",
            "outcome": outcome,
            "state": outcome.upper(),
            "job": job,
        },
    }
    store.add_events([row])
    return next(event for event in store.events() if event["key"] == row["key"])


@pytest.fixture
def shown(monkeypatch: pytest.MonkeyPatch) -> list[Message]:
    """Desktop notifications, recorded instead of shown."""
    messages: list[Message] = []

    async def send(config: dict[str, Any], message: Message) -> None:
        messages.append(message)

    kind = dataclasses.replace(channels.get("desktop"), send=send, available=lambda: True)
    monkeypatch.setitem(channels._KINDS, "desktop", kind)
    return messages


def watch_rule(store: Store, job: str) -> None:
    notify._save(store, "notify_channels", {"id": "desktop", "name": "PC", "kind": "desktop"})
    add_rule(store, "watch", "desktop", events=["job.finished"], outcomes=[], job=job)


async def test_a_watched_job_sends_one_message_and_the_watch_is_gone(
    notifier: notify.Notifier, store: Store, shown: list[Message]
) -> None:
    job = watched_job()
    watch_rule(store, job["id"])
    assert notifier.rules() == []  # nothing the rule editor could turn into a rule for all jobs
    list_jobs(store)
    await notifier.on_event(ended(store, watched_job("410")))
    assert (shown, len(notifier.watches())) == ([], 1)
    await notifier.on_event(ended(store, job))
    assert [message.subject for message in shown] == ["train: completed on Cluster A"]
    assert notifier.watches() == []


async def test_a_queued_job_that_is_watched_tells_its_start_and_its_end(
    notifier: notify.Notifier, store: Store, shown: list[Message]
) -> None:
    job = watched_job()
    watch_rule(store, job["id"])
    (rule,) = notifier.watches()
    notify._save(store, "notify_rules", {**rule, "events": ["job.started", "job.finished"]})
    list_jobs(store, job)
    await notifier.on_event(ended(store, job, kind="job.started"))
    # It has started: what is left to tell is how it ends.
    assert [row["events"] for row in notifier.watches()] == [["job.finished"]]
    list_jobs(store)
    await notifier.on_event(ended(store, job))
    subjects = [message.subject for message in shown]
    assert subjects == ["train started on Cluster A", "train: completed on Cluster A"]
    assert notifier.watches() == []


async def test_a_watched_array_waits_for_its_last_element(
    notifier: notify.Notifier, store: Store, shown: list[Message]
) -> None:
    first, second, third = (watched_job(f"20_{index}") for index in range(3))
    watch_rule(store, "cluster-a:20")
    list_jobs(store, second, third)
    await notifier.on_event(ended(store, first))
    # The last ones left the queue; how one of them ended is not known yet.
    list_jobs(store, waiting=[third])
    await notifier.on_event(ended(store, second, "failed"))
    assert shown == []
    list_jobs(store)
    await notifier.on_event(ended(store, third))
    (message,) = shown
    assert message.subject == "train: array ended on Cluster A"
    assert message.body == "train (20). Seen to end: 2 completed, 1 failed."
    assert notifier.watches() == []


async def test_messages_link_to_the_job_when_the_address_is_known(
    notifier: notify.Notifier, store: Store, shown: list[Message]
) -> None:
    store.save_plugin_settings("notify", {"web_address": "https://deck.example.com/"})
    job = watched_job()
    watch_rule(store, job["id"])
    list_jobs(store)
    row = ended(store, job)
    await notifier.on_event(row)
    assert f"https://deck.example.com/#/activity?event={row['id']}" in shown[0].body


def test_a_message_about_a_connection_opens_that_connection() -> None:
    event = {"id": 7, "type": "source.failed", "source_id": "cluster-a:alice", "data": {}}
    address = {"web_address": "https://deck.example.com"}
    assert notify.event_link(address, event) == (
        "https://deck.example.com/#/sources?source=cluster-a%3Aalice"
    )


@pytest.mark.parametrize(
    "address",
    ["deck.example.com", "ftp://a.example.com", "https://u:p@a.example.com", "https://a.b/?x=1"],
)
def test_a_link_address_that_is_not_a_page_is_refused(address: str) -> None:
    with pytest.raises(ValueError, match="setting_invalid"):
        notify.check_web_address(address)


def test_api_watches_a_listed_job_on_this_computer(tmp_path: Path, shown: list[Message]) -> None:
    app = api.create_app(tmp_path, polling=False, plugins=[notify.plugin])
    base = "/api/plugins/notify"
    with TestClient(app) as client:
        post = lambda path, body: client.post(base + path, json=body, headers=HEADERS)  # noqa: E731
        body = {"source_id": "cluster-a-alice", "job": "cluster-a:41"}
        assert post("/watches", body).status_code == 404
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        refused = post("/watches", body)
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "job_not_listed")

        with sqlite3.connect(tmp_path / "computedeck.sqlite") as db:
            db.execute(
                "INSERT INTO snapshots VALUES (?, ?)",
                ("cluster-a-alice", json.dumps({"jobs": [watched_job()]})),
            )
        row = post("/watches", body).json()
        assert (row["name"], row["job"], row["channels"]) == ("train", "cluster-a:41", ["desktop"])
        # Asking sends nothing (a test is sent only on request) and asking twice keeps one.
        assert post("/watches", body).json() == row
        assert shown == []
        state = client.get(base + "/watches").json()
        assert (state["watches"], state["failing"]) == ([row], [])
        assert [channel["kind"] for channel in state["channels"]] == ["desktop"]
        assert client.get(base).json()["rules"] == []
        assert post("/watches", {**body, "channels": ["nowhere"]}).status_code == 422
        in_use = client.request("DELETE", base + "/channels/desktop", json={}, headers=HEADERS)
        assert in_use.json()["detail"]["code"] == "channel_in_use"
        stopped = client.request("DELETE", f"{base}/watches/{row['id']}", json={}, headers=HEADERS)
        assert stopped.status_code == 200
        assert client.get(base + "/watches").json()["watches"] == []


@pytest.mark.parametrize(
    ("job", "state", "starts"),
    [("41", "PENDING", True), ("41", "RUNNING", False), ("41_3", "PENDING", False)],
)
def test_api_watches_the_start_of_one_queued_job(
    tmp_path: Path,
    shown: list[Message],
    monkeypatch: pytest.MonkeyPatch,
    job: str,
    state: str,
    starts: bool,
) -> None:
    monkeypatch.setattr(notify.watches, "live", lambda *args: [watched_job(job, state)])
    app = api.create_app(tmp_path, polling=False, plugins=[notify.plugin])
    with TestClient(app) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        body = {"source_id": "cluster-a-alice", "job": "cluster-a:41"}
        row = client.post("/api/plugins/notify/watches", json=body, headers=HEADERS).json()
        assert row["starts"] is starts


def test_without_a_desktop_a_channel_must_be_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    kind = dataclasses.replace(channels.get("desktop"), available=lambda: False)
    monkeypatch.setitem(channels._KINDS, "desktop", kind)
    monkeypatch.setattr(notify.watches, "live", lambda *args: [watched_job()])
    app = api.create_app(tmp_path, polling=False, plugins=[notify.plugin])
    with TestClient(app) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        body = {"source_id": "cluster-a-alice", "job": "cluster-a:41"}
        refused = client.post("/api/plugins/notify/watches", json=body, headers=HEADERS)
        assert refused.json()["detail"]["code"] == "desktop_unavailable"
        kinds = client.get("/api/plugins/notify").json()["kinds"]
        assert [item["kind"] for item in kinds] == ["email", "webhook"]


@pytest.mark.parametrize("system", ["darwin", "linux"])
async def test_desktop_text_is_an_argument_never_a_script(
    system: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    program, output = tmp_path / "notify-send", tmp_path / "arguments"
    program.write_text(f'#!/bin/sh\nprintf "%s\\n" "$@" > {output}\n')
    program.chmod(0o700)
    monkeypatch.setattr(channels.sys, "platform", system)
    monkeypatch.setattr(channels, "_OSASCRIPT", (str(program), "script", "--"))
    monkeypatch.setattr(channels.shutil, "which", lambda name: str(program))
    monkeypatch.setenv("DISPLAY", ":0")
    hostile = '-e "quoted" $(id) `id` <b>'
    await channels.send_desktop({}, Message(subject=hostile, body=f"{hostile}\n" + "x" * 999))
    lines = output.read_text().splitlines()
    assert lines[1:3] == ["--", hostile]
    assert lines[3].startswith(hostile.replace("<b>", "&lt;b&gt;" if system == "linux" else "<b>"))
    assert len(lines[3]) < 300


async def test_a_desktop_that_cannot_show_it_fails_like_any_channel(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(channels, "desktop_command", lambda: ["/usr/bin/false"])
    with pytest.raises(SourceError, match="exit status 1"):
        await channels.send_desktop({}, Message(subject="a", body="b"))
    monkeypatch.setattr(channels, "desktop_command", lambda: None)
    with pytest.raises(SourceError, match="desktop_unavailable"):
        await channels.send_desktop({}, Message(subject="a", body="b"))


@pytest.mark.parametrize("gone", ["from the list", "with its source"])
async def test_a_watch_whose_ending_cannot_arrive_does_not_stay(
    gone: str, notifier: notify.Notifier, store: Store, shown: list[Message]
) -> None:
    source = make_source(store)
    job = watched_job(cluster_id=source["cluster_id"])
    job["id"] = f"{source['cluster_id']}:41"
    watch_rule(store, job["id"])
    row = notifier.watches()[0]
    notify._save(store, "notify_rules", {**row, "name": "train", "source_id": source["id"]})
    store.save_snapshot(source["id"], {"jobs": [job], "lifecycle_pending": []})
    notifier.close_lost_watches()
    assert len(notifier.watches()) == 1
    if gone == "from the list":
        store.save_snapshot(source["id"], {"jobs": [], "lifecycle_pending": [job]})
        notifier.close_lost_watches()
        assert len(notifier.watches()) == 1
        store.save_snapshot(source["id"], {"jobs": [], "lifecycle_pending": []})
    else:
        store.delete_source(source["id"])
    notifier.close_lost_watches()
    notifier.close_lost_watches()
    assert notifier.watches() == []
    await asyncio.gather(*notifier.start_due())
    (entry,) = notify._recent_log(store)
    if gone == "from the list":
        assert [message.subject for message in shown] == ["train: outcome unknown on Cluster A"]
        assert entry["status"] == "sent"
    else:
        assert (shown, entry["status"]) == ([], "dropped")


def test_api_a_rule_for_this_computer_needs_no_channel_first(
    tmp_path: Path, shown: list[Message]
) -> None:
    app = api.create_app(tmp_path, polling=False, plugins=[notify.plugin])
    base = "/api/plugins/notify"
    with TestClient(app) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        rule = {"name": "Failed jobs", "channels": ["desktop"]}
        assert client.post(base + "/rules", json=rule, headers=HEADERS).status_code == 201
        # Nothing goes out until a job fails or the user asks for a test.
        assert shown == []
        state = client.get(base).json()
        assert [row["name"] for row in state["rules"]] == ["Failed jobs"]
        assert [channel["id"] for channel in state["channels"]] == ["desktop"]


def test_api_example_data_never_shows_the_real_rules(tmp_path: Path, shown: list[Message]) -> None:
    app = api.create_app(tmp_path, polling=False, plugins=[notify.plugin])
    base = "/api/plugins/notify"
    with TestClient(app) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        rule = {"name": "Private rule", "channels": ["desktop"]}
        client.post(base + "/rules", json=rule, headers=HEADERS)
        example, real = client.get(base + "?demo=true").json(), client.get(base).json()
        assert "Private rule" not in json.dumps(example)
        assert example.keys() == real.keys()
        assert example["rules"][0].keys() >= notify.RuleInput.model_fields.keys()
        assert example["watches"] and example["log"]
        # The example has a paid machine sitting idle, and is told of it on this computer.
        [idle] = [row for row in example["rules"] if row["events"] == ["machine.idle"]]
        assert idle["enabled"] and idle["channels"] == ["desktop"]


def test_a_rule_can_name_this_computer_without_sending_to_it(
    tmp_path: Path, shown: list[Message]
) -> None:
    app = api.create_app(tmp_path, polling=False, plugins=[notify.plugin])
    base = "/api/plugins/notify"
    with TestClient(app) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        body = {"name": "PC", "kind": "desktop", "config": {}}
        first = client.post(base + "/channels", json=body, headers=HEADERS).json()
        assert first["id"] == "desktop"
        client.request("DELETE", base + "/channels/desktop", json={}, headers=HEADERS)
        rule = {"name": "Failed jobs", "channels": ["desktop"]}
        created = client.post(base + "/rules", json=rule, headers=HEADERS).json()
        client.request("DELETE", base + "/channels/desktop?detach=true", json={}, headers=HEADERS)
        assert client.get(base).json()["rules"] == []
        other = client.post(
            base + "/channels",
            json={"name": "Chat", "kind": "webhook", "config": {"url": "env:TEAM_HOOK"}},
            headers=HEADERS,
        ).json()
        created = client.post(
            base + "/rules", json={**rule, "channels": [other["id"]]}, headers=HEADERS
        ).json()
        both = {**rule, "channels": [other["id"], "desktop"]}
        updated = client.put(f"{base}/rules/{created['id']}", json=both, headers=HEADERS)
        assert updated.status_code == 200
        assert [item["id"] for item in client.get(base).json()["channels"]] == [
            other["id"],
            "desktop",
        ]
        assert shown == []


def test_removing_a_channel_takes_it_out_of_rules(tmp_path: Path) -> None:
    app = api.create_app(tmp_path, polling=False, plugins=[notify.plugin])
    base = "/api/plugins/notify"
    with TestClient(app) as client:
        client.put("/api/toolbox/notify", json={"enabled": True}, headers=HEADERS)
        ids = [
            client.post(
                base + "/channels",
                json={"name": name, "kind": "webhook", "config": {"url": "env:TEAM_HOOK"}},
                headers=HEADERS,
            ).json()["id"]
            for name in ("One", "Two")
        ]
        for name, channels_ in (("Both", ids), ("Only", ids[:1])):
            rule = {"name": name, "channels": channels_}
            client.post(base + "/rules", json=rule, headers=HEADERS)
        url = f"{base}/channels/{ids[0]}"
        assert client.request("DELETE", url, json={}, headers=HEADERS).status_code == 409
        removed = client.request("DELETE", url + "?detach=true", json={}, headers=HEADERS)
        assert removed.status_code == 200
        state = client.get(base).json()
        assert [item["id"] for item in state["channels"]] == ids[1:]
        assert [(rule["name"], rule["channels"]) for rule in state["rules"]] == [("Both", ids[1:])]


async def test_the_log_says_what_each_message_is_about(
    monkeypatch: pytest.MonkeyPatch, notifier: notify.Notifier, store: Store
) -> None:
    add_channel(store)

    async def send(config: dict[str, Any], mail: Message) -> None:
        pass

    use_sender(monkeypatch, send)
    add_rule(store, "plain", "team")
    add_rule(store, "own", "team", subject="Look at {job}")
    await notifier.on_event(event())
    logged = {row["rule"]: row for row in notify._recent_log(store)}
    assert logged["plain"]["about"] == {
        "type": "job.failed",
        "job": "llm-sft / eval",
        "cluster": "Cluster A",
    }
    assert "about" not in logged["own"]
    many = {**event("job.finished", array_id="100"), "digest": [event(array_id="100")]}
    many["data"]["outcome"] = many["digest"][0]["data"]["outcome"] = "failed"
    assert notify.about({}, many)["tasks"] == 2
    many["digest"][0]["data"]["outcome"] = "completed"
    assert "tasks" not in notify.about({}, many)


# ---- Idle machines and clusters that are down ----

LOOKED = datetime(2026, 1, 1, 12, tzinfo=UTC)


def machine(low: str = "low", reason: str | None = None, **changes: Any) -> dict[str, Any]:
    """A hand-added machine as the dashboard lists it, at €0.40 an hour."""
    usage = {
        "state": low,
        "reason": reason,
        "since": "2026-01-01T11:00:00+00:00",
        "covered_minutes": 60,
        "samples": 7,
        "origin": "probe",
    }
    return {
        "id": "manual:dev-box",
        "source_id": "manual",
        "manual": True,
        "monitoring": True,
        "name": "dev-box",
        "platform": "Example cloud",
        "hourly_cost": 0.4,
        "currency": "EUR",
        "low_use": usage,
        **changes,
    }


def login(cluster_state: str = "available", **changes: Any) -> dict[str, Any]:
    return {
        "id": "cluster-d-alice",
        "name": "Cluster D",
        "cluster_id": "cluster-d",
        "username": "alice",
        "driver": "slurm",
        "enabled": True,
        "status": "ready",
        "error": None,
        "stale": False,
        "last_success": LOOKED.isoformat(),
        "interval_minutes": 10,
        "capabilities": ["nodes"],
        "cluster_state": cluster_state,
        **changes,
    }


def look(told: dict[str, bool], *instances: Any, sources: Any = ()) -> list[str]:
    """One look at these machines and logins: what it would tell."""
    dashboard = {"sources": list(sources), "instances": list(instances)}
    found = {
        **notify.machines_idle(dashboard, LOOKED),
        **notify.machines_long(dashboard, LOOKED),
        **notify.clusters_down(dashboard, LOOKED),
    }
    events, changed = notify.began(told, found)
    told.update(changed)
    return [event["type"] for event in events]


def test_an_idle_machine_is_told_once_when_it_begins_and_again_after_it_ended() -> None:
    told: dict[str, bool] = {}
    # A new machine: a few readings are not yet an idle hour.
    assert look(told, machine("unknown", "coverage")) == []
    assert look(told, machine()) == ["machine.idle"]
    # Still idle, or nothing current to go by (after a restart, too): not told again.
    for reading in (
        machine(),
        machine("unknown", "stale"),
        # A check over SSH that failed: the dashboard no longer says the machine runs.
        machine("unknown", "not_running", state="unknown", ssh_status="error"),
        machine("unknown", "coverage"),
        machine(),
    ):
        assert look(told, reading) == []
    # Used again, or stopped, ends it; the next idle hour is told.
    stopped = machine("unknown", "not_running", state="stopped", hourly_cost=0)
    for ended in (machine("busy"), stopped):
        assert look(told, ended) == []
        assert look(told, machine("unknown", "coverage")) == []
        assert look(told, machine()) == ["machine.idle"]


@pytest.mark.parametrize(
    "changes",
    [
        {"hourly_cost": None},
        {"hourly_cost": 0},
        {"monitoring": False},
        {"same_node": {"id": "cluster-a:node001"}},
    ],
)
def test_only_the_paid_machines_the_overview_names_are_told(changes: dict[str, Any]) -> None:
    told: dict[str, bool] = {}
    look(told, machine("busy", **changes))
    assert look(told, machine(**changes)) == []


def test_the_paid_machines_the_idle_alert_cannot_watch_are_named() -> None:
    def rented(name: str, **changes: Any) -> dict[str, Any]:
        given = {"state": "running", "id": name, "name": name, **changes}
        return machine("unknown", "no_reading", **given)

    instances = [
        rented("unknown-use"),
        rented("watched", low_use={"state": "busy"}),
        rented("measured-once", gpu_utilization=35, monitoring=False),
        rented("no-price", hourly_cost=None, manual=False),
        rented("own", hourly_cost=None),
        rented("free", hourly_cost=0),
        rented("stopped", state="stopped"),
        rented("cpu-only", gpu_count=0),
    ]
    dashboard = {"sources": [], "instances": instances}
    names = [item["name"] for item in notify.unwatched_machines(dashboard, LOOKED)]
    assert names == ["unknown-use", "no-price"]


def test_a_paid_machine_nobody_can_measure_is_told_of_after_a_day() -> None:
    def rented(started: str, **changes: Any) -> dict[str, Any]:
        given = {"state": "running", "started_at": started, "source_id": "cloud", "manual": False}
        return machine("unknown", "no_reading", **{**given, **changes})

    cloud = login(id="cloud", capabilities=["instances"])
    told: dict[str, bool] = {}
    yesterday, today = "2025-12-31T11:59:00+00:00", "2026-01-01T09:00:00+00:00"
    assert look(told, rented(today), sources=[cloud]) == []
    # An old list does not say that it still runs.
    assert look(told, rented(yesterday), sources=[{**cloud, "stale": True}]) == []
    assert look(told, rented(yesterday), sources=[cloud]) == ["machine.idle"]
    assert look(told, rented(yesterday), sources=[cloud]) == []
    # Started again: the next day is told as well.
    assert look(told, rented(today), sources=[cloud]) == []
    assert look(told, rented(yesterday), sources=[cloud]) == ["machine.idle"]
    # What had run for longer when the watch began is not news.
    assert look({}, rented(yesterday), sources=[cloud]) == []


@pytest.mark.parametrize(
    ("cost", "language", "subject", "said"),
    [
        (0.69, "en", "dev-box has been running for 1 d", "costs €0.69 an hour"),
        (None, "en", "dev-box has been running for 1 d", "nor what it costs"),
        (0.69, "zh-CN", "dev-box 已运行 1 天", "每小时 €0.69"),
        (None, "zh-CN", "dev-box 已运行 1 天", "利用率和价格"),
    ],
)
async def test_the_message_of_a_long_run_says_that_its_use_is_unknown(
    store: Store, cost: float | None, language: str, subject: str, said: str
) -> None:
    store.save_settings({"language": language})
    item = machine(
        "unknown",
        "no_reading",
        state="running",
        hourly_cost=cost,
        manual=False,
        source_id="cloud",
        started_at="2025-12-31T11:50:00+00:00",
    )
    dashboard = {
        "sources": [login(id="cloud", capabilities=["instances"])],
        "instances": [item],
    }
    ((holds, told),) = notify.machines_long(dashboard, LOOKED).values()
    assert holds
    mail, _notes = await notify.compose(store, {}, {}, {**told, "id": 1})
    assert mail.subject == subject
    assert said in mail.body and "—" not in mail.body
    assert notify.about({}, told) == {"type": "machine.running", "machine": "dev-box"}


def test_a_machine_of_a_paused_connection_is_not_told() -> None:
    told = {"machine:manual:dev-box": False}
    paused = [login(id="cloud", enabled=False)]
    assert look(told, machine(source_id="cloud", manual=False), sources=paused) == []


def test_a_cluster_is_told_down_once_and_never_for_a_login_that_stopped_answering() -> None:
    told: dict[str, bool] = {}
    assert look(told, sources=[login("available")]) == []
    # The login no longer answers, or was last read long ago: that says nothing of the cluster,
    # whatever it last saw.
    for silent in (
        {"status": "error", "error": {"code": "ssh_timeout"}},
        {"stale": True},
        {"enabled": False},
    ):
        assert look(told, sources=[login("unavailable", **silent)]) == []
    assert look(told, sources=[login("unavailable")]) == ["cluster.down"]
    # Still down, or unread, or not known: the same outage.
    for same in (
        login("unavailable"),
        login("unavailable", status="error", error={"code": "ssh_timeout"}),
        login("unknown"),
        login("unavailable", status="syncing"),
    ):
        assert look(told, sources=[same]) == []
    # It came back, then went down again.
    assert look(told, sources=[login("degraded")]) == []
    assert look(told, sources=[login("unavailable")]) == ["cluster.down"]


def test_two_logins_on_one_cluster_tell_one_outage() -> None:
    told = {"cluster:cluster-d": False}
    both = [login("unavailable"), login("unavailable", id="cluster-d-bob", username="bob")]
    assert look(told, sources=both) == ["cluster.down"]


def test_what_is_already_so_at_the_first_look_is_not_news() -> None:
    told: dict[str, bool] = {}
    assert look(told, machine(), sources=[login("unavailable")]) == []
    assert look(told, machine(), sources=[login("unavailable")]) == []


def sample(store: Store, row: dict[str, Any], start: datetime, *ages: int) -> None:
    """Readings of an idle GPU, this many minutes before ``start``."""
    for age in ages:
        at = (start - timedelta(minutes=age)).isoformat()
        store.record_instance_sample({**row, "state": "running"}, row, at)


async def test_a_beginning_is_told_once_across_a_restart_in_either_language(
    monkeypatch: pytest.MonkeyPatch, store: Store, tmp_path: Path
) -> None:
    context = runtime_context(store, tmp_path)
    add_channel(store)
    add_rule(store, "r", "team", events=["machine.idle", "cluster.down"])
    store.save_plugin_settings("notify", {"web_address": "https://deck.example.org"})
    row = {
        "id": "manual:dev-box",
        "name": "dev-box",
        "platform": "Example cloud",
        "manual": True,
        "monitoring": True,
        "state": "unknown",
        "ssh_status": "reachable",
        "gpu_count": 1,
        "gpu_observed_count": 1,
        "gpu_utilization": 2,
        "gpu_utilization_max": 2,
        "hourly_cost": 0.4,
        "currency": "EUR",
    }
    start = datetime.now(UTC)
    row["observed_at"] = start.isoformat()
    store.save_instance(row)
    sample(store, row, start, 20, 10, 0)
    cluster = make_source(store, "Cluster D", capabilities=["nodes"], cluster_state="available")
    first = notify.Notifier(context)
    first.note_standing()
    assert store.events() == []

    sample(store, row, start, 60, 50, 40, 30)
    store.save_source({**cluster, "cluster_state": "unavailable"})
    first.note_standing()
    first.note_standing()
    # The same after a restart: what was told is kept.
    notify.Notifier(context).note_standing()
    idle, down = sorted(store.events(), key=lambda row: row["type"], reverse=True)
    assert (idle["type"], down["type"]) == ("machine.idle", "cluster.down")
    assert down["source_id"] == cluster["id"] and idle["source_id"] is None

    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    await run_runtime_once(context, store)
    bodies = {mail.subject: mail.body for mail in sent}
    assert set(bodies) == {"dev-box has been idle for 1 h at €0.40 an hour", "Cluster D is down"}
    assert bodies["dev-box has been idle for 1 h at €0.40 an hour"].endswith(
        "https://deck.example.org/#/cloud?instance=manual%3Adev-box"
    )
    assert bodies["Cluster D is down"].endswith(
        f"https://deck.example.org/#/resources?group={quote(cluster['cluster_id'], safe='')}"
    )
    # A webhook gets the same shape as for the other events.
    assert set(sent[0].event) == {"id", "key", "type", "at", "source_id", "silent", "data"}
    about = {entry["about"]["type"]: entry["about"] for entry in notify._recent_log(store)}
    assert about["machine.idle"]["machine"] == "dev-box"
    assert about["cluster.down"]["cluster"] == "Cluster D"

    # History lists the outage, among what failed too; a machine sitting idle is not news there.
    assert [row["type"] for row in store.recent_events()] == ["cluster.down"]
    assert [row["type"] for row in store.query_events(category="failed")] == ["cluster.down"]
    assert [row["type"] for row in store.recent_event_collections(10)] == ["cluster.down"]
    # A preview of a rule for idle machines still finds the last one.
    every = [row["type"] for row in store.recent_events(listed_only=False)]
    assert sorted(every) == ["cluster.down", "machine.idle"]

    store.save_settings({"language": "zh-CN"})
    chinese = [await notify.compose(store, {}, {}, row) for row in (idle, down)]
    assert [mail.subject for mail, _ in chinese] == [
        "dev-box 已闲置 1 小时，仍按每小时 €0.40 计费",
        "Cluster D 停机",
    ]


@pytest.mark.parametrize(
    ("minutes", "amount", "currency", "text"),
    [
        (90, 1.89, "USD", "1 h 30 min at $1.89"),
        (1500, 3.0, "CHF", "1 d 1 h at CHF 3.00"),
        (30, 0.5, None, "30 min at 0.50"),
    ],
)
def test_how_long_and_how_much_read_as_the_web_app_writes_them(
    minutes: int, amount: float, currency: str | None, text: str
) -> None:
    row = notify.sample_event("machine.idle")
    row["data"].update(idle_minutes=minutes, hourly_cost=amount, currency=currency)
    assert notify.render("{idle} at {price}", notify.facts(row)) == text


@pytest.mark.parametrize("switched_off", [True, False])
async def test_switching_the_tool_off_forgets_what_was_so(
    store: Store, tmp_path: Path, switched_off: bool
) -> None:
    context = runtime_context(store, tmp_path)
    store.set_plugin_enabled("notify", True)
    with store.db:
        store.db.execute("INSERT INTO notify_standing VALUES ('cluster:cluster-d', 1)")
    task = asyncio.create_task(notify.Notifier(context).standing_loop())
    await asyncio.sleep(0)
    store.set_plugin_enabled("notify", not switched_off)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    kept = store.db.execute("SELECT COUNT(*) FROM notify_standing").fetchone()[0]
    assert kept == (0 if switched_off else 1)


# ---- A day that costs more than the limit ----


@pytest.fixture
def berlin() -> Iterator[None]:
    """A computer whose clock goes forward on 29 March 2026 and back on 25 October."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("TZ", "Europe/Berlin")
        time.tzset()
        yield
    time.tzset()


def spending(
    store: Store, start: str, hours: float, spend: dict[str, float], unknown: int = 0
) -> None:
    """Readings every ten minutes from ``start``, a time of the day in this computer's zone."""
    first = datetime.fromisoformat(start).astimezone(UTC)
    sample = {
        "allocated": 1,
        "known_allocated": 1,
        "unknown_allocation_sources": 0,
        "spend": spend,
        "spend_unknown": unknown,
    }
    with store.db:
        for step in range(int(hours * 6)):
            at = (first + timedelta(minutes=10 * step)).isoformat()
            point = {"at": at, "by_group": {"cluster-a": sample}}
            store.db.execute(
                "INSERT OR REPLACE INTO history VALUES (?, ?)", (at, json.dumps(point))
            )


def rented(store: Store) -> None:
    """A machine whose price was typed, reached just now."""
    store.save_instance(
        {
            "id": "manual:dev-box",
            "name": "dev-box",
            "platform": "Example cloud",
            "manual": True,
            "monitoring": True,
            "ssh_status": "reachable",
            "observed_at": datetime.now(UTC).isoformat(),
            "gpu_count": 1,
            "hourly_cost": 2.0,
            "currency": "USD",
        }
    )


def at(local: str) -> datetime:
    return datetime.fromisoformat(local).astimezone(UTC)


def costs(store: Store) -> list[dict[str, Any]]:
    """The data of each cost event, oldest first."""
    rows = store.db.execute("SELECT data FROM events WHERE type = 'cost.limit' ORDER BY id")
    return [json.loads(data) for (data,) in rows]


def watch_cost(store: Store, tmp_path: Path, amount: float = 10) -> notify.Notifier:
    context = runtime_context(store, tmp_path)
    add_channel(store)
    add_rule(store, "cost", "team", events=["cost.limit"])
    store.save_settings({"cost_limits": {"USD": amount}})
    return notify.Notifier(context)


def test_a_day_is_told_once_again_past_a_higher_limit_and_the_next_day(
    store: Store, tmp_path: Path, berlin: None
) -> None:
    rented(store)
    spending(store, "2026-03-10T00:00", 36, {"USD": 2.0, "EUR": 9.0})
    first = watch_cost(store, tmp_path)
    # 8 USD, then 12: the euros count for nothing against a limit in dollars.
    first.note_standing(at("2026-03-10T04:00"))
    assert costs(store) == []
    first.note_standing(at("2026-03-10T06:00"))
    (told,) = costs(store)
    assert (told["amount"], told["limit"], told["currency"]) == (12, 10, "USD")
    assert (told["name"], told["hourly_cost"], told["partial"]) == ("dev-box", 2.0, False)
    first.note_standing(at("2026-03-10T07:00"))
    # A restart keeps what was told.
    again = notify.Notifier(first.ctx)
    again.note_standing(at("2026-03-10T08:00"))
    assert len(costs(store)) == 1

    store.save_settings({"cost_limits": {"USD": 20}})
    again.note_standing(at("2026-03-10T09:00"))
    assert len(costs(store)) == 1
    again.note_standing(at("2026-03-10T11:00"))
    again.note_standing(at("2026-03-10T11:30"))
    assert [row["amount"] for row in costs(store)] == [12, 22]
    # Raised to less than is already spent, or lowered, a limit has not been passed again.
    again.note_standing(at("2026-03-10T12:30"))
    for amount in (24, 15):
        store.save_settings({"cost_limits": {"USD": amount}})
        again.note_standing(at("2026-03-10T13:00"))
    assert len(costs(store)) == 2

    store.save_settings({"cost_limits": {"USD": 20}})
    again.note_standing(at("2026-03-11T02:00"))
    again.note_standing(at("2026-03-11T11:00"))
    assert [row["amount"] for row in costs(store)] == [12, 22, 22]


def test_a_day_already_over_when_the_watch_begins_is_not_news(
    store: Store, tmp_path: Path, berlin: None
) -> None:
    rented(store)
    spending(store, "2026-03-10T00:00", 36, {"USD": 2.0, "EUR": 3.0})
    watch = watch_cost(store, tmp_path)
    watch.note_standing(at("2026-03-10T08:00"))
    watch.note_standing(at("2026-03-10T09:00"))
    # Another currency has an amount of its own, and is not passed yet; both are watched.
    store.save_settings({"cost_limits": {"USD": 25, "EUR": 30}})
    watch.note_standing(at("2026-03-10T09:30"))
    assert costs(store) == []
    watch.note_standing(at("2026-03-10T11:00"))
    assert [(row["amount"], row["currency"]) for row in costs(store)] == [(33, "EUR")]
    watch.note_standing(at("2026-03-10T13:00"))
    assert [(row["amount"], row["currency"]) for row in costs(store)] == [(33, "EUR"), (26, "USD")]


def test_the_cost_is_watched_only_while_a_rule_asks(
    store: Store, tmp_path: Path, berlin: None
) -> None:
    rented(store)
    spending(store, "2026-03-10T00:00", 12, {"USD": 2.0})
    watch = watch_cost(store, tmp_path)
    watch.note_standing(at("2026-03-10T01:00"))
    add_rule(store, "cost", "team", events=["cost.limit"], enabled=False)
    watch.note_standing(at("2026-03-10T08:00"))
    assert costs(store) == []
    # On again when the day is over the limit: already so.
    add_rule(store, "cost", "team", events=["cost.limit"])
    watch.note_standing(at("2026-03-10T09:00"))
    store.save_settings({"cost_limits": {}})
    watch.note_standing(at("2026-03-10T10:00"))
    assert costs(store) == []
    assert store.db.execute("SELECT COUNT(*) FROM notify_spend").fetchone()[0] == 0


def test_missing_readings_and_unknown_prices_tell_nothing_and_are_named(
    store: Store, tmp_path: Path, berlin: None
) -> None:
    rented(store)
    watch = watch_cost(store, tmp_path)
    watch.note_standing(at("2026-03-10T01:00"))
    # No reading at all, then a machine of unknown price: nothing is filled in.
    spending(store, "2026-03-10T04:00", 4, {}, unknown=1)
    watch.note_standing(at("2026-03-10T08:00"))
    assert costs(store) == []
    spending(store, "2026-03-10T08:00", 6, {"USD": 2.0}, unknown=1)
    watch.note_standing(at("2026-03-10T14:00"))
    (told,) = costs(store)
    assert (told["amount"], told["partial"]) == (12, True)


@pytest.mark.parametrize(
    ("now", "start", "amount"),
    [
        # 25 hours: the first of them is more than 24 hours back.
        ("2026-10-25T23:30", "2026-10-24T12:00", 24.5),
        # 23 hours: an hour was skipped at two.
        ("2026-03-29T23:30", "2026-03-28T12:00", 22.5),
    ],
)
def test_a_day_of_a_clock_change_is_counted_from_its_midnight(
    store: Store, tmp_path: Path, berlin: None, now: str, start: str, amount: float
) -> None:
    rented(store)
    spending(store, start, 37, {"USD": 1.0})
    watch = watch_cost(store, tmp_path)
    watch.note_standing(at(start[:10] + "T13:00"))
    watch.note_standing(at(now))
    assert [row["amount"] for row in costs(store)] == [amount]


async def test_the_cost_message_says_how_much_and_what_costs_most(
    monkeypatch: pytest.MonkeyPatch, store: Store, tmp_path: Path, berlin: None
) -> None:
    rented(store)
    spending(store, "2026-03-10T00:00", 12, {"USD": 2.0})
    watch = watch_cost(store, tmp_path)
    store.save_plugin_settings("notify", {"web_address": "https://deck.example.org"})
    watch.note_standing(at("2026-03-10T01:00"))
    watch.note_standing(at("2026-03-10T06:00"))

    sent: list[Message] = []

    async def send(config: dict[str, Any], mail: Message) -> None:
        sent.append(mail)

    use_sender(monkeypatch, send)
    await run_runtime_once(watch.ctx, store)
    (mail,) = sent
    assert mail.subject == "Today's cost is over $10.00"
    assert mail.body == (
        "About $12.00 so far today, over your limit of $10.00; dev-box costs the most now, "
        "at $2.00 an hour.\n\nhttps://deck.example.org/#/usage?range=24h"
    )
    (entry,) = notify._recent_log(store)
    assert entry["about"] == {"type": "cost.limit", "limit": 10, "currency": "USD"}
    # History lists it, and a filter can name it.
    (row,) = store.recent_events()
    assert [each["type"] for each in store.query_events(types=["cost.limit"])] == ["cost.limit"]

    store.save_settings({"language": "zh-CN"})
    row["data"].update(name=None, hourly_cost=None, partial=True)
    chinese, _ = await notify.compose(store, {}, {}, row)
    assert chinese.subject == "今天的费用超过 $10.00"
    assert chinese.body == (
        "今天至今约 $12.00，超过了上限 $10.00；现在没有正在计费的机器。\n\n"
        "有些价格或读数缺失，实际金额可能更高。"
    )
