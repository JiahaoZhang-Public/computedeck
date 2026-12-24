"""A name in Chinese, or any script an id cannot spell, still tells its connections apart."""

import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from computedeck import app as api
from computedeck.records import slug

HEADERS = {"Origin": "http://127.0.0.1:8710", "X-ComputeDeck": "1"}


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(api.create_app(tmp_path / "data", polling=False, plugins=[])) as value:
        yield value


def add(client: TestClient, name: str, username: str) -> Any:
    body = {"name": name, "driver": "slurm", "username": username, "ssh_alias": "cluster-a"}
    return client.post("/api/sources", json=body, headers=HEADERS)


def test_an_id_comes_from_a_digest_only_where_no_letter_or_digit_can_be_spelled() -> None:
    assert re.fullmatch(r"n[0-9a-f]{8}", slug("超算中心"))
    assert slug("超算中心") == slug("超算中心") != slug("智算中心")
    # What can be spelled is, as before.
    assert slug("超算 Lab") == "lab"
    with pytest.raises(ValueError, match="name_required"):
        slug("——！")


def test_logins_under_one_chinese_name_share_a_cluster(client: TestClient) -> None:
    first = add(client, "超算中心", "alice")
    assert first.status_code == 201, first.text
    cluster = first.json()["cluster_id"]
    assert first.json()["id"] == f"{cluster}-alice"
    assert add(client, "超算中心", "bob").json()["cluster_id"] == cluster
    assert add(client, "智算中心", "alice").json()["cluster_id"] != cluster


def test_names_alike_only_in_their_digits_are_two_clusters(client: TestClient) -> None:
    first = add(client, "超算中心 1", "alice").json()
    second = add(client, "智算中心 1", "alice")
    assert second.status_code == 201, second.text
    assert first["cluster_id"] == "1"
    assert second.json()["cluster_id"] != "1"
    # Each name keeps to its own cluster when another login is added under it.
    assert add(client, "超算中心 1", "bob").json()["cluster_id"] == "1"
    assert add(client, "智算中心 1", "bob").json()["cluster_id"] == second.json()["cluster_id"]
    again = add(client, "智算中心 1", "alice")
    assert again.json() == {"detail": {"code": "source_exists"}}
