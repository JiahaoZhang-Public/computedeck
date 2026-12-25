"""The API token keeps other local users out; the page shell stays public."""

import json
import os
import stat
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from computedeck import app as api
from computedeck import auth, backups, cli
from computedeck.store import SCHEMA_VERSION

HEADERS = {"Origin": "http://127.0.0.1:8710", "X-ComputeDeck": "1"}
SWITCH = "/api/access-token"


@pytest.fixture
def secured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COMPUTEDECK_AUTH", "token")


def test_token_is_created_once_and_private(tmp_path: Path) -> None:
    first = auth.ensure_token(tmp_path)
    assert len(first) >= 40
    assert auth.ensure_token(tmp_path) == first
    mode = stat.S_IMODE((tmp_path / auth.FILE_NAME).stat().st_mode)
    assert mode == 0o600


@pytest.mark.parametrize(
    "content", [b"", b"  \n", b"\xff\xfe\x00garbage", b"short", b"has spaces in the token text"]
)
def test_a_file_without_a_token_is_replaced(
    tmp_path: Path,
    content: bytes,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    path = tmp_path / auth.FILE_NAME
    path.write_bytes(content)
    path.chmod(0o644)
    assert cli.main(["--data-dir", str(tmp_path), "token"]) == 0
    printed = capsys.readouterr().out.strip()
    assert auth.TOKEN.fullmatch(printed) and len(printed) >= 40
    assert path.read_text().strip() == printed
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert "holds no usable access token" in caplog.text
    assert auth.ensure_token(tmp_path) == printed
    assert not list(tmp_path.glob(f".{auth.FILE_NAME}*"))


def test_loose_permissions_are_tightened(tmp_path: Path) -> None:
    value = auth.ensure_token(tmp_path)
    path = tmp_path / auth.FILE_NAME
    path.chmod(0o644)
    assert auth.ensure_token(tmp_path) == value
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_requests_without_the_token_are_refused(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        value = auth.ensure_token(tmp_path)
        refused = client.get("/api/dashboard")
        assert refused.status_code == 401
        assert refused.json()["detail"]["code"] == "token_required"
        assert client.get("/api/dashboard", headers={auth.HEADER: "wrong"}).status_code == 401
        assert client.post("/api/backup", json={}, headers=HEADERS).status_code == 401
        allowed = client.get("/api/dashboard", headers={auth.HEADER: value})
        assert allowed.status_code == 200
        backup = client.post("/api/backup", json={}, headers={**HEADERS, auth.HEADER: value})
        assert backup.status_code == 200


def test_the_token_does_not_replace_the_origin_check(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        value = auth.ensure_token(tmp_path)
        foreign = {"Origin": "https://evil.example", "X-ComputeDeck": "1", auth.HEADER: value}
        assert client.post("/api/backup", json={}, headers=foreign).status_code == 403


def test_ping_reports_only_that_a_token_is_needed(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        assert client.get("/api/ping").json() == {"status": "ok", "token_required": True}


def test_auth_can_be_turned_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COMPUTEDECK_AUTH", "off")
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        assert client.get("/api/dashboard").status_code == 200
        assert client.get("/api/ping").json()["token_required"] is False
    assert not (tmp_path / auth.FILE_NAME).exists()


@pytest.mark.parametrize(
    ("value", "says"),
    [(None, None), ("off", False), ("", False), ("token", True), ("ON", True)],
)
def test_the_variable_decides_only_when_set(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: str | None, says: bool | None
) -> None:
    if value is None:
        monkeypatch.delenv("COMPUTEDECK_AUTH", raising=False)
    else:
        monkeypatch.setenv("COMPUTEDECK_AUTH", value)
    assert auth.from_environment() is says
    assert auth.required(tmp_path) is bool(says)


def test_a_misspelt_setting_is_refused_not_read_as_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("COMPUTEDECK_AUTH", "tokne")
    with pytest.raises(ValueError, match="off or token"):
        auth.required(tmp_path)
    assert cli.main(["--data-dir", str(tmp_path), "token"]) == 2
    assert "COMPUTEDECK_AUTH must be off or token" in capsys.readouterr().err


def listen(monkeypatch: pytest.MonkeyPatch, client: TestClient) -> list[str]:
    """Let the command line's connections reach this app; returns what they sent."""
    sent: list[str] = []

    class Connection:
        sock = object()

        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        def request(self, method: str, path: str, body: str | None = None, headers=None):  # type: ignore[no-untyped-def]
            sent.append(f"{method} {path} {body or ''}")
            self.response = client.request(method, path, content=body, headers=headers)

        def getresponse(self):  # type: ignore[no-untyped-def]
            response = self.response

            class Response:
                status = response.status_code

                def read(self, limit: int) -> bytes:
                    return response.content[:limit]

            return Response()

        def close(self) -> None:
            pass

    monkeypatch.setattr(auth.http.client, "HTTPConnection", Connection)
    return sent


def test_a_service_without_a_token_opens_directly_and_is_sent_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # `connect` reads a token from the server even when that service asks for none.
    opened: list[str] = []
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        sent = listen(monkeypatch, client)
        monkeypatch.setattr(cli.webbrowser, "open", opened.append)
        # A wrong token: the listener cannot prove it is that service, so nothing opens.
        assert not cli._open_page(9999, "someone-elses-token", name="c.html")
        assert opened == []
        remote = auth.ensure_token(tmp_path)
        sent.clear()
        assert cli._open_page(9999, remote, next_path="/?remote=1", name="c.html")
    assert opened == ["http://127.0.0.1:9999/?remote=1"]
    assert [request.split("?")[0] for request in sent] == ["GET /api/ping"]
    assert not any(remote in request for request in sent)


def test_a_listener_saying_it_needs_no_token_must_still_prove_itself(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Squatter:
        sock = object()

        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        def request(self, *args: object, **kwargs: object) -> None:
            pass

        def getresponse(self):  # type: ignore[no-untyped-def]
            class Response:
                status = 200

                def read(self, limit: int) -> bytes:
                    return json.dumps(
                        {"status": "ok", "token_required": False, "nonce": "a" * 64}
                    ).encode()

            return Response()

        def close(self) -> None:
            pass

    opened: list[str] = []
    monkeypatch.setattr(auth.http.client, "HTTPConnection", Squatter)
    monkeypatch.setattr(cli.webbrowser, "open", opened.append)
    assert not cli._open_page(9999, "the-real-token", name="c.html")
    assert opened == []


def test_token_command_prints_only_the_token(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main(["--data-dir", str(tmp_path), "token"]) == 0
    assert capsys.readouterr().out.strip() == (tmp_path / auth.FILE_NAME).read_text().strip()


def test_launcher_form_hands_the_token_to_this_origin_only(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        value = auth.ensure_token(tmp_path)
        response = client.post(
            auth.SESSION_PATH,
            data={"token": value, "next": "/?remote=1"},
            headers={"Origin": "null"},
            follow_redirects=False,
        )
        assert response.status_code == 200
        # No cookie: cookies for 127.0.0.1 would also be sent to other users' ports.
        assert "set-cookie" not in response.headers
        assert response.headers["Cache-Control"] == "no-store"
        page = response.text
        assert f'localStorage.setItem("{auth.STORAGE_KEY}",' in page
        assert value not in page
        assert 'location.replace("/?remote=1")' in page


def test_a_cookie_never_authorizes(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        value = auth.ensure_token(tmp_path)
        client.cookies.set("computedeck_token", value)
        assert client.get("/api/dashboard").status_code == 401
        assert client.get("/api/dashboard", headers={auth.HEADER: value}).status_code == 200


def test_session_rejects_wrong_tokens_and_unsafe_redirects(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        value = auth.ensure_token(tmp_path)
        wrong = client.post(auth.SESSION_PATH, data={"token": "nope"}, follow_redirects=False)
        assert wrong.status_code == 401
        assert "nope" not in wrong.text
        for target in ("https://evil.example/", "//evil.example", "/\\evil"):
            response = client.post(
                auth.SESSION_PATH,
                data={"token": value, "next": target},
                follow_redirects=False,
            )
            assert 'location.replace("/")' in response.text
        breakout = client.post(
            auth.SESSION_PATH,
            data={"token": value, "next": "/</script><script>alert(1)//"},
            follow_redirects=False,
        )
        assert "</script><script>" not in breakout.text


def test_json_session_checks_a_pasted_token(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        value = auth.ensure_token(tmp_path)
        assert client.post(auth.SESSION_PATH, json={"token": value}).status_code == 400
        page = client.post(auth.SESSION_PATH, json={"token": value}, headers=HEADERS)
        assert page.status_code == 200
        assert page.json()["token"] != value
        assert (
            client.get("/api/dashboard", headers={auth.HEADER: page.json()["token"]}).status_code
            == 200
        )
        assert "set-cookie" not in page.headers
        wrong = client.post(auth.SESSION_PATH, json={"token": "nope"}, headers=HEADERS)
        assert wrong.status_code == 401


def test_ping_proves_this_service_issued_the_browser_session(tmp_path: Path, secured: None) -> None:
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        value = auth.ensure_token(tmp_path)
        session = client.post(auth.SESSION_PATH, json={"token": value}, headers=HEADERS)
        token = session.json()["token"]
        reply = client.get("/api/ping?session_challenge=c1").json()
        assert reply["session_proof"] == auth.browser_proof(token, "c1")
        # The proof neither reveals nor stands in for the session token.
        assert token not in json.dumps(reply)
        proof = {auth.HEADER: reply["session_proof"]}
        assert client.get("/api/dashboard", headers=proof).status_code == 401
    with TestClient(api.create_app(tmp_path, polling=False, plugins=[])) as client:
        # A restarted service holds a new session token and cannot prove the old one.
        reply = client.get("/api/ping?session_challenge=c1").json()
        assert reply["session_proof"] != auth.browser_proof(token, "c1")
    # The same vector is checked by the web app in token.test.ts.
    assert auth.browser_proof("session-token", "challenge-1") == (
        "f4e9265b9c298830b23757d96b55463df0b259499a9ece26785c3d0f44ccebfc"
    )


def test_the_web_app_reads_the_key_the_service_writes() -> None:
    source = Path(__file__).parents[1] / "web" / "src" / "token.ts"
    assert f"const KEY = '{auth.STORAGE_KEY}';" in source.read_text()


def test_remote_token_is_read_without_prompts(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    class Done:
        returncode = 0
        stdout = "abc123\n"

    def run(args: list[str], **_: object) -> Done:
        calls.append(args)
        return Done()

    monkeypatch.setattr(cli.subprocess, "run", run)
    assert cli._remote_token("lab-server", "computedeck token") == "abc123"
    assert calls == [["ssh", "-T", "-o", "BatchMode=yes", "--", "lab-server", "computedeck token"]]


def test_unreadable_remote_token_is_none(monkeypatch: pytest.MonkeyPatch) -> None:
    class Failed:
        returncode = 127
        stdout = ""

    monkeypatch.setattr(cli.subprocess, "run", lambda *a, **k: Failed())
    assert cli._remote_token("lab-server", "computedeck token") is None


def test_launcher_page_is_private_and_posts_the_token(tmp_path: Path) -> None:
    stale = tmp_path / "open.html"
    stale.write_text("old")
    stale.chmod(0o644)
    path = auth.launcher(tmp_path, 8710, "abc-123_x", next_path="/?remote=1", name="open.html")
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    content = path.read_text()
    assert 'action="http://127.0.0.1:8710/api/session"' in content
    assert 'method="post"' in content
    assert 'name="token" value="abc-123_x"' in content
    assert 'name="next" value="/?remote=1"' in content
    assert "?token=" not in content
    assert "old" not in content


# ---- The switch in Settings ----


@pytest.fixture
def unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("COMPUTEDECK_AUTH")


@contextmanager
def service(data_dir: Path) -> Iterator[TestClient]:
    with TestClient(api.create_app(data_dir, polling=False, plugins=[])) as client:
        yield client


def switch(client: TestClient, on: bool, token: str | None = None) -> httpx.Response:
    carried = {auth.HEADER: token} if token else {}
    return client.put(SWITCH, json={"required": on}, headers={**HEADERS, **carried})


def status(client: TestClient, token: str | None = None) -> int:
    return client.get("/api/dashboard", headers={auth.HEADER: token} if token else {}).status_code


def session(client: TestClient, value: str) -> httpx.Response:
    return client.post(auth.SESSION_PATH, json={"token": value}, headers=HEADERS)


def test_the_switch_is_off_until_it_is_turned_on(tmp_path: Path, unset: None) -> None:
    with service(tmp_path) as client:
        assert status(client) == 200
        health = client.get("/api/health").json()
        assert (health["access_token"], health["access_token_fixed"]) == (False, False)
    assert not (tmp_path / auth.FILE_NAME).exists()
    assert not (tmp_path / auth.SWITCH_FILE).exists()


def test_turning_it_on_refuses_the_next_request_but_not_the_page(
    tmp_path: Path, unset: None
) -> None:
    with service(tmp_path) as client:
        answer = switch(client, True)
        assert answer.status_code == 200
        assert answer.headers["Cache-Control"] == "no-store"
        assert "set-cookie" not in answer.headers
        page = answer.json()["token"]
        assert status(client) == 401
        assert status(client, page) == 200
        assert client.get("/api/health", headers={auth.HEADER: page}).json()["access_token"]
        # What the page checks before it sends the session, and what `computedeck token` prints.
        reply = client.get("/api/ping?session_challenge=c1").json()
        assert reply["token_required"] is True
        assert reply["session_proof"] == auth.browser_proof(page, "c1")
        assert status(client, auth.existing_token(tmp_path)) == 200
        assert page != auth.existing_token(tmp_path)
        for name in (auth.FILE_NAME, auth.SWITCH_FILE):
            assert stat.S_IMODE((tmp_path / name).stat().st_mode) == 0o600
        # Said twice, it is on once, and the page keeps its session.
        assert switch(client, True, page).json()["token"] == page


def test_the_choice_survives_a_restart_and_the_session_does_not(
    tmp_path: Path, unset: None
) -> None:
    with service(tmp_path) as client:
        page = switch(client, True).json()["token"]
    with service(tmp_path) as client:
        assert client.get("/api/ping").json()["token_required"] is True
        assert status(client) == 401
        assert status(client, page) == 401
        assert status(client, auth.existing_token(tmp_path)) == 200


def test_turning_it_off_needs_the_token(tmp_path: Path, unset: None) -> None:
    with service(tmp_path) as client:
        page = switch(client, True).json()["token"]
        refused = switch(client, False)
        assert refused.status_code == 401
        assert refused.json()["detail"]["code"] == "token_required"
        assert switch(client, False, "a-wrong-session-token").status_code == 401
        assert status(client) == 401
        answer = switch(client, False, page)
        assert answer.json() == {"required": False}
        assert status(client) == 200
        assert not (tmp_path / auth.SWITCH_FILE).exists()
    with service(tmp_path) as client:
        assert status(client) == 200


@pytest.mark.parametrize("on", [False, True])
def test_the_switch_is_a_write_like_the_others(tmp_path: Path, unset: None, on: bool) -> None:
    with service(tmp_path) as client:
        page = switch(client, True).json()["token"] if on else None
        carried = {auth.HEADER: page} if page else {}
        body = {"required": not on}
        foreign = {"Origin": "https://evil.example", "X-ComputeDeck": "1", **carried}
        assert client.put(SWITCH, json=body, headers=foreign).status_code == 403
        headless = {"Origin": HEADERS["Origin"], **carried}
        assert client.put(SWITCH, json=body, headers=headless).status_code == 403
        form = client.put(SWITCH, data={"required": "false"}, headers={**HEADERS, **carried})
        assert form.status_code == 403
        vague = client.put(SWITCH, json={"required": "false"}, headers={**HEADERS, **carried})
        assert vague.status_code == 422
        assert auth.required(tmp_path) is on


def test_a_session_from_before_it_was_on_is_worth_nothing(tmp_path: Path, unset: None) -> None:
    # While the token is off, anyone on the computer can ask for the page's session.
    with service(tmp_path) as client:
        early = session(client, "anything").json()["token"]
        switch(client, True)
        assert status(client, early) == 401
        assert session(client, early).status_code == 401
    # The same for one taken between turning it off and on again.
    with service(tmp_path) as client:
        kept = auth.existing_token(tmp_path)
        switch(client, False, kept)
        early = session(client, "anything").json()["token"]
        again = switch(client, True).json()["token"]
        assert again != early
        assert status(client, early) == 401
        assert status(client, again) == 200


def held_back(
    client: TestClient, method: str, path: str, body: bytes, meanwhile: Callable[[], None]
) -> httpx.Response:
    """A request whose body arrives only after something else has happened."""

    async def late() -> AsyncIterator[bytes]:
        meanwhile()
        yield body

    async def send() -> httpx.Response:
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as slow:
            headers = {**HEADERS, "Content-Type": "application/json"}
            return await slow.request(method, path, content=late(), headers=headers)

    assert client.portal is not None
    return client.portal.call(send)


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("PUT", SWITCH, b'{"required": false}'),
        ("POST", "/api/backup", b"{}"),
        ("POST", auth.SESSION_PATH, b'{"token": "anything"}'),
    ],
)
def test_a_body_held_back_until_the_token_is_on_gets_nothing(
    tmp_path: Path, unset: None, method: str, path: str, body: bytes
) -> None:
    with service(tmp_path) as client:
        answer = held_back(client, method, path, body, lambda: auth.require(tmp_path, True))
        assert answer.status_code == 401
        assert "token" not in answer.json()
        assert auth.required(tmp_path)


def test_the_switch_asks_again_at_the_moment_it_changes(
    tmp_path: Path, unset: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Turned on after the middleware's two checks passed this request, before its handler ran.
    auth.require(tmp_path, True)
    with service(tmp_path) as client:
        before = iter([False, False])
        monkeypatch.setattr(auth, "required", lambda data_dir: next(before, True))
        assert switch(client, False).status_code == 401
    assert (tmp_path / auth.SWITCH_FILE).exists()


@pytest.mark.parametrize("value", ["off", "", "token", "on"])
def test_the_variable_wins_over_the_switch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    on = value in ("token", "on")
    # The switch says the opposite.
    if not on:
        auth.require(tmp_path, True)
    monkeypatch.setenv("COMPUTEDECK_AUTH", value)
    with service(tmp_path) as client:
        token = auth.existing_token(tmp_path)
        assert status(client) == (401 if on else 200)
        health = client.get("/api/health", headers={auth.HEADER: token} if token else {}).json()
        assert (health["access_token"], health["access_token_fixed"]) == (on, True)
        answer = switch(client, not on, token)
        assert answer.status_code == 409
        assert answer.json()["detail"]["code"] == "token_fixed"
        assert status(client) == (401 if on else 200)
    assert (tmp_path / auth.SWITCH_FILE).exists() is not on


@pytest.mark.parametrize("content", [b"", b"off\n", b"\xff\xfe\x00"])
def test_whatever_the_switch_file_holds_it_means_required(
    tmp_path: Path, unset: None, content: bytes
) -> None:
    path = tmp_path / auth.SWITCH_FILE
    path.write_bytes(content)
    path.chmod(0o000)
    with service(tmp_path) as client:
        assert status(client) == 401


@pytest.mark.parametrize("kind", ["folder", "dangling link"])
def test_something_else_in_its_place_means_required(tmp_path: Path, unset: None, kind: str) -> None:
    path = tmp_path / auth.SWITCH_FILE
    if kind == "folder":
        path.mkdir()
    else:
        path.symlink_to(tmp_path / "nowhere")
    with service(tmp_path) as client:
        assert status(client) == 401


def test_a_switch_file_that_cannot_be_looked_at_means_required(
    tmp_path: Path, unset: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(path: Any) -> os.stat_result:
        raise PermissionError(path)

    monkeypatch.setattr(auth.os, "lstat", refuse)
    assert auth.required(tmp_path)


def test_history_records_the_switch_without_a_secret(tmp_path: Path, unset: None) -> None:
    with service(tmp_path) as client:
        page = switch(client, True).json()["token"]
        switch(client, True, page)
        switch(client, False, page)
        switch(client, False)
        events = client.get("/api/events?type=change.token&include=changes").json()
        assert [event["data"]["action"] for event in events] == ["off", "on"]
        assert page not in json.dumps(events)
        assert str(auth.existing_token(tmp_path)) not in json.dumps(events)


def test_a_restored_backup_does_not_bring_the_choice(tmp_path: Path, unset: None) -> None:
    here, there = tmp_path / "here", tmp_path / "there"
    with service(here) as client:
        page = switch(client, True).json()["token"]
        written = client.post("/api/backup", json={}, headers={**HEADERS, auth.HEADER: page})
        copy = Path(written.json()["path"])
    backups.restore(there, copy, SCHEMA_VERSION)
    assert not auth.required(there)
    # Nor does restoring here take it away.
    backups.restore(here, copy, SCHEMA_VERSION)
    assert auth.required(here)


@pytest.mark.parametrize("on", [False, True])
def test_open_signs_in_to_the_running_service(
    tmp_path: Path, unset: None, monkeypatch: pytest.MonkeyPatch, on: bool
) -> None:
    opened: list[str] = []
    pages: list[str] = []

    def browse(url: str) -> None:
        opened.append(url)
        if url.startswith("file:"):
            pages.append((tmp_path / "open.html").read_text())

    with service(tmp_path) as client:
        page = switch(client, True).json()["token"] if on else None
        listen(monkeypatch, client)
        monkeypatch.setattr(cli.webbrowser, "open", browse)
        monkeypatch.setattr(cli.time, "sleep", lambda _: None)
        assert cli.main(["--data-dir", str(tmp_path), "open", "--port", "9999"]) == 0
    if on:
        assert opened == [(tmp_path / "open.html").as_uri()]
        # The page's session travels, never the data directory's token, and the file goes.
        assert f'value="{page}"' in pages[0]
        assert str(auth.existing_token(tmp_path)) not in pages[0]
        assert not (tmp_path / "open.html").exists()
    else:
        assert opened == ["http://127.0.0.1:9999/"]


def test_open_says_how_to_start_a_service_that_is_not_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(auth, "service_nonce", lambda port: None)
    assert cli.main(["--data-dir", str(tmp_path), "open"]) == 1
    assert "computedeck serve --open" in capsys.readouterr().err
