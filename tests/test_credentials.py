"""Credential references: resolved on demand, validated strictly, never stored as values."""

import re
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from computedeck import app as api
from computedeck import credentials
from computedeck.errors import SourceError
from computedeck.store import Store

from .conftest import make_source

HEADERS = {"Origin": "http://127.0.0.1:8710", "X-ComputeDeck": "1"}


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(api.create_app(tmp_path / "data", polling=False, plugins=[])) as value:
        yield value


def test_env_reference_reads_the_service_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("EXAMPLE_API_KEY", "example-value")
    assert credentials.validate_reference("env:EXAMPLE_API_KEY") == "env:EXAMPLE_API_KEY"
    assert credentials.resolve("env:EXAMPLE_API_KEY") == "example-value"
    monkeypatch.setenv("EXAMPLE_API_KEY", "")
    assert credentials.resolve("env:EXAMPLE_API_KEY") is None
    monkeypatch.delenv("EXAMPLE_API_KEY")
    assert credentials.resolve("env:EXAMPLE_API_KEY") is None


@pytest.mark.parametrize(
    "reference",
    [
        "",
        "EXAMPLE_API_KEY",
        "env:",
        "env:1STARTS_WITH_DIGIT",
        "env:NAME;touch /tmp/x",
        "env:NAME\n",
        "env:$(whoami)",
        "ENV:EXAMPLE_API_KEY",
        "file:relative/key",
        "file:/etc/key;rm",
        "keychain:",
        "keychain:no-account",
        "keychain:service/account/extra",
        "keychain:/account",
        "keychain:service/",
    ],
)
def test_invalid_reference_is_rejected(reference: str) -> None:
    with pytest.raises(SourceError) as error:
        credentials.validate_reference(reference)
    assert error.value.message() == {
        "code": "invalid_credential_reference",
        "reference": reference,
    }
    with pytest.raises(SourceError, match="invalid_credential_reference"):
        credentials.resolve(reference)


def test_registered_scheme_resolves_through_its_resolver() -> None:
    seen: list[str] = []

    def resolver(name: str) -> str | None:
        seen.append(name)
        return f"value-for-{name}"

    assert "vault" not in credentials.schemes()
    with pytest.raises(SourceError):
        credentials.validate_reference("vault:team/runpod")
    credentials.register("vault", resolver)
    assert "vault" in credentials.schemes()
    assert credentials.resolve("vault:team/runpod") == "value-for-team/runpod"
    assert seen == ["team/runpod"]
    # The default pattern still rejects spaces and control characters.
    with pytest.raises(SourceError):
        credentials.validate_reference("vault:team runpod")


def test_registered_scheme_pattern_is_enforced() -> None:
    credentials.register("item", lambda name: name, r"[0-9]{4}")
    assert credentials.resolve("item:1234") == "1234"
    for reference in ("item:12345", "item:abcd", "item:12"):
        with pytest.raises(SourceError):
            credentials.validate_reference(reference)


@pytest.mark.parametrize("scheme", ["env", "file", "keychain", "Vault", "1vault", "va:ult", ""])
def test_built_in_or_malformed_schemes_cannot_be_registered(scheme: str) -> None:
    with pytest.raises(ValueError):
        credentials.register(scheme, lambda name: "hijacked")
    assert credentials.schemes() == ["env", "file", "keychain"]


def test_keychain_reference_reads_service_and_account(monkeypatch: pytest.MonkeyPatch) -> None:
    import keyring

    calls: list[tuple[str, str]] = []

    def get_password(service: str, account: str) -> str | None:
        calls.append((service, account))
        return "keychain-value" if account == "runpod" else None

    monkeypatch.setattr(keyring, "get_password", get_password)
    assert credentials.resolve("keychain:computedeck/runpod") == "keychain-value"
    assert credentials.resolve("keychain:computedeck/absent") is None
    assert calls == [("computedeck", "runpod"), ("computedeck", "absent")]


def test_keychain_backend_failure_is_a_source_error(monkeypatch: pytest.MonkeyPatch) -> None:
    import keyring
    from keyring.errors import NoKeyringError

    def get_password(service: str, account: str) -> str | None:
        raise NoKeyringError("No recommended backend was available.")

    monkeypatch.setattr(keyring, "get_password", get_password)
    with pytest.raises(SourceError) as error:
        credentials.resolve("keychain:computedeck/runpod")
    assert error.value.message() == {"code": "keychain_unavailable", "detail": "NoKeyringError"}


def test_missing_keychain_package_is_a_source_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "keyring", None)
    with pytest.raises(SourceError) as error:
        credentials.resolve("keychain:computedeck/runpod")
    assert error.value.message() == {"code": "keychain_unavailable"}


def test_file_reference_reads_only_private_files(tmp_path: Path) -> None:
    key = tmp_path / "key"
    key.write_text("s3cret\n")
    key.chmod(0o600)
    assert credentials.resolve(f"file:{key}") == "s3cret"
    key.chmod(0o640)
    with pytest.raises(SourceError) as error:
        credentials.resolve(f"file:{key}")
    assert error.value.code == "credential_file_open"
    assert credentials.resolve(f"file:{tmp_path}/absent") is None
    with pytest.raises(SourceError):
        credentials.resolve(f"file:{tmp_path}/../key")


def test_a_pasted_secret_goes_to_the_keychain_and_only_its_reference_comes_back(
    keychain: dict[tuple[str, str], str], client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    body = {"name": "Team hook", "value": " https://hooks.example.org/s3cret\n"}
    first = client.post("/api/credentials", json=body, headers=HEADERS)
    second = client.post("/api/credentials", json=body, headers=HEADERS)
    assert first.status_code == 201
    reference = first.json()["reference"]
    assert re.fullmatch(r"keychain:computedeck/team-hook-[0-9a-f]{6}", reference)
    assert credentials.resolve(reference) == "https://hooks.example.org/s3cret"
    # An entry that exists is never replaced.
    assert second.json()["reference"] != reference
    assert len(keychain) == 2
    assert "s3cret" not in first.text + caplog.text


@pytest.mark.parametrize(
    "body",
    ["s3cret", ["s3cret"], {"value": "s3cret"}, {"name": "Hook", "value": "  "}]
    + [{"name": "Hook", "value": value} for value in ("s3cret" * 1000, 7)]
    + [{"name": "Mail", "value": "s3cret\nb", "kind": "password"}],
)
def test_a_refused_secret_is_not_sent_back(
    keychain: dict[tuple[str, str], str], client: TestClient, body: object
) -> None:
    answer = client.post("/api/credentials", json=body, headers=HEADERS)
    assert answer.status_code == 422
    assert answer.json() == {"detail": {"code": "secret_invalid"}}
    assert not keychain


@pytest.mark.parametrize(
    ("kind", "value", "code"),
    [
        (None, "s3cret b", "key_spaced"),
        ("key", "s3cret\nb", "key_spaced"),
        ("address", "https://hooks.example.org/s3cret b", "address_spaced"),
        ("address", "https://hooks.example.org/s3cret\x00", "address_spaced"),
    ],
)
def test_a_key_or_address_with_a_break_in_it_is_refused(
    keychain: dict[tuple[str, str], str],
    client: TestClient,
    kind: str | None,
    value: str,
    code: str,
) -> None:
    body = {"name": "Hook", "value": value} | ({"kind": kind} if kind else {})
    answer = client.post("/api/credentials", json=body, headers=HEADERS)
    assert answer.status_code == 422
    assert answer.json() == {"detail": {"code": code}}
    assert not keychain


def test_a_password_may_hold_spaces(
    keychain: dict[tuple[str, str], str], client: TestClient
) -> None:
    body = {"name": "Mail", "value": "s3cret phrase", "kind": "password"}
    reference = client.post("/api/credentials", json=body, headers=HEADERS).json()["reference"]
    assert credentials.resolve(reference) == "s3cret phrase"


def test_a_chinese_name_gets_a_reference_that_reads_back(
    keychain: dict[tuple[str, str], str], client: TestClient
) -> None:
    """A keychain account takes no Chinese, so a digest of the name stands for it."""
    accounts = []
    for name in ("通知", "告警"):
        body = {"name": name, "value": "s3cret"}
        reference = client.post("/api/credentials", json=body, headers=HEADERS).json()["reference"]
        assert re.fullmatch(r"keychain:computedeck/n[0-9a-f]{8}-[0-9a-f]{6}", reference)
        assert credentials.resolve(reference) == "s3cret"
        accounts.append(reference.rpartition("-")[0])
    # Two names, two digests: the entries can be told apart.
    assert accounts[0] != accounts[1]


def test_a_name_without_letters_still_gets_a_reference(
    keychain: dict[tuple[str, str], str], client: TestClient
) -> None:
    body = {"name": "——！", "value": "s3cret"}
    reference = client.post("/api/credentials", json=body, headers=HEADERS).json()["reference"]
    assert re.fullmatch(r"keychain:computedeck/secret-[0-9a-f]{6}", reference)
    assert credentials.resolve(reference) == "s3cret"


@pytest.mark.parametrize("known", [True, False])
def test_a_keychain_that_refuses_never_quotes_the_secret(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    known: bool,
) -> None:
    import keyring
    from keyring.errors import PasswordSetError

    def set_password(service: str, account: str, secret: str) -> None:
        raise (PasswordSetError if known else RuntimeError)(f"cannot store {secret}")

    monkeypatch.setattr(keyring, "set_password", set_password)
    body = {"name": "Hook", "value": "s3cret"}
    answer = client.post("/api/credentials", json=body, headers=HEADERS)
    assert answer.status_code == 503
    assert answer.json()["detail"]["code"] == "keychain_unavailable"
    assert "s3cret" not in answer.text + caplog.text


def test_only_the_page_itself_can_store_a_secret(
    keychain: dict[tuple[str, str], str], client: TestClient
) -> None:
    body = {"name": "Hook", "value": "s3cret"}
    assert client.post("/api/credentials", json=body).status_code == 403
    assert not keychain


@pytest.fixture
def database(tmp_path: Path, client: TestClient) -> Iterator[Store]:
    """The database the service of ``client`` reads."""
    value = Store(tmp_path / "data" / "computedeck.sqlite")
    yield value
    value.db.close()


def account(database: Store, name: str, reference: str) -> str:
    """A RunPod connection with this credential; its id."""
    return make_source(database, name, driver="runpod", fresh=False, credential=reference)["id"]


def remove(client: TestClient, source_id: str) -> Response:
    return client.request(
        "DELETE", f"/api/sources/{source_id}?delete_key=true", headers=HEADERS, json={}
    )


def test_a_key_kept_here_goes_with_its_connection_only_when_asked(
    keychain: dict[tuple[str, str], str], client: TestClient, database: Store
) -> None:
    body = {"name": "RunPod", "value": "s3cret"}
    kept, gone = (
        account(
            database,
            name,
            client.post("/api/credentials", json=body, headers=HEADERS).json()["reference"],
        )
        for name in ("Kept", "Gone")
    )
    answer = client.request("DELETE", f"/api/sources/{kept}", headers=HEADERS, json={})
    assert answer.status_code == 200
    assert len(keychain) == 2
    assert remove(client, gone).status_code == 200
    assert len(keychain) == 1


def test_a_key_something_else_names_stays(
    keychain: dict[tuple[str, str], str], client: TestClient, database: Store
) -> None:
    body = {"name": "RunPod", "value": "s3cret"}
    reference = client.post("/api/credentials", json=body, headers=HEADERS).json()["reference"]
    one, two = account(database, "One", reference), account(database, "Two", reference)
    keychain["other-app", "alice"] = "s3cret"
    foreign = account(database, "Three", "keychain:other-app/alice")
    for source_id in (one, foreign):
        answer = remove(client, source_id)
        assert answer.status_code == 409
        assert answer.json()["detail"]["code"] == "key_not_deleted"
    assert len(keychain) == 2
    assert {source["id"] for source in database.sources()} == {one, two, foreign}
    database.delete_source(two)
    database.save_plugin_settings("webhook", {"url": reference})
    assert remove(client, one).status_code == 409
    database.save_plugin_settings("webhook", {})
    assert remove(client, one).status_code == 200
    assert list(keychain) == [("other-app", "alice")]


def test_a_keychain_that_cannot_delete_keeps_the_connection(
    keychain: dict[tuple[str, str], str],
    client: TestClient,
    database: Store,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import keyring
    from keyring.errors import PasswordDeleteError

    def delete_password(service: str, account: str) -> None:
        raise PasswordDeleteError("refused")

    monkeypatch.setattr(keyring, "delete_password", delete_password)
    body = {"name": "RunPod", "value": "s3cret"}
    reference = client.post("/api/credentials", json=body, headers=HEADERS).json()["reference"]
    stays = account(database, "Stays", reference)
    answer = remove(client, stays)
    assert answer.status_code == 503
    assert answer.json()["detail"]["code"] == "keychain_unavailable"
    assert database.source(stays)
