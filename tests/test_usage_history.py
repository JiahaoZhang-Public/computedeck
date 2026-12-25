"""Observed integrals use raw samples and preserve missing time and currencies."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from computedeck.app import create_app
from computedeck.demo import dashboard, demo_history
from computedeck.history import (
    HOLD_SECONDS,
    account_history,
    account_points,
    add_unread,
    breakdown_history,
    day_spend,
    group_history,
    login_history,
    machine_history,
    rollup_history,
)
from computedeck.store import Store, now

from .conftest import AddSource, settle_clock

END = datetime(2026, 1, 2, tzinfo=UTC)
NOTHING: dict[str, Any] = {"sources": [], "instances": [], "summary": {"unmeasured": []}}


def point(
    minutes: float, allocated: int | None = 4, known: int | None = 4, **extra: Any
) -> dict[str, Any]:
    return {
        "at": (END - timedelta(minutes=minutes)).isoformat(),
        "by_group": {
            "cluster-a": {
                "allocated": allocated,
                "known_allocated": known,
                "unknown_allocation_sources": int(allocated is None),
                "spend": {"USD": 2, "EUR": 3},
                "spend_unknown": 0,
                **extra,
            }
        },
    }


def test_integrates_changes_across_hours_without_mixing_currencies() -> None:
    result = rollup_history([point(75), point(60, 8), point(30, 2)], 2, end=END)
    first, second = [b["groups"]["cluster-a"] for b in result["buckets"]]
    assert first["gpu_hours"] == 1
    assert first["observed_seconds"] == 900
    assert first["gpu_partial"]
    assert second["gpu_hours"] == 5
    assert second["spend"] == {"USD": 2, "EUR": 3}
    assert second["observed_seconds"] == 3600
    assert not second["gpu_partial"]


def test_gap_preupgrade_and_unknown_are_not_zero_filled() -> None:
    old = {"at": (END - timedelta(hours=4)).isoformat(), "allocated_gpus": 99}
    result = rollup_history(
        [old, point(120), point(30, None, None, spend={}, spend_unknown=1)], 4, end=END
    )
    buckets = result["buckets"]
    assert buckets[0]["groups"] == buckets[1]["groups"] == {}
    assert buckets[0]["observed_seconds"] == 0
    partial = buckets[2]["groups"]["cluster-a"]
    assert partial["gpu_hours"] == 2  # Only 30 minutes held through the gap.
    assert partial["observed_seconds"] == 1800
    unknown = buckets[3]["groups"]["cluster-a"]
    assert unknown["gpu_hours"] is None
    assert unknown["spend"] == {}
    assert unknown["gpu_partial"] and unknown["spend_partial"]
    assert not unknown["spend_known"]


def test_lower_bounds_and_range_boundary_carry() -> None:
    result = rollup_history(
        [point(65, None, 3, spend_unknown=1), point(40, 4), point(10, 4)], 1, end=END
    )
    group = result["buckets"][0]["groups"]["cluster-a"]
    assert group["gpu_hours"] == pytest.approx(3 * 20 / 60 + 4 * 40 / 60)
    assert group["observed_seconds"] == 3600
    assert group["gpu_partial"] and group["spend_partial"]
    assert HOLD_SECONDS == 1800


def test_store_rollups_use_unthinned_samples_and_history_omits_groups(store: Store) -> None:
    current = datetime.now(UTC)
    rows = []
    for index in range(1201):
        row = point(0, 1 if index % 2 else 9)
        row["at"] = (current - timedelta(seconds=1200 - index)).isoformat()
        rows.append((row["at"], json.dumps(row)))
    with store.db:
        store.db.executemany("INSERT INTO history VALUES (?, ?)", rows)
    assert len(store.history(1)) <= 600
    assert all("by_group" not in p for p in store.history(1))
    result = store.history_rollups(1)
    gpu_hours = sum(b["groups"].get("cluster-a", {}).get("gpu_hours", 0) for b in result["buckets"])
    assert gpu_hours == pytest.approx(6000 / 3600, abs=0.01)
    assert all("by_group" not in p for p in store.dashboard()["history"])


def test_records_group_summary_and_keeps_two_months(store: Store) -> None:
    current = datetime.now(UTC)
    # The start of a ten-minute step forty days ago: past the longest period.
    step = int((current - timedelta(days=40)).timestamp()) // 600 * 600
    older = [datetime.fromtimestamp(step + seconds, UTC) for seconds in (1, 2, 601)]
    recent = [current - timedelta(days=31, seconds=seconds) for seconds in (2, 1)]
    with store.db:
        for moment in (current - timedelta(days=64), *older, *recent):
            at = moment.isoformat()
            store.db.execute("INSERT INTO history VALUES (?, ?)", (at, json.dumps({"at": at})))
    settle_clock(store)
    store.record_history()
    raw = [json.loads(row[0]) for row in store.db.execute("SELECT data FROM history ORDER BY at")]
    assert raw[-1]["by_group"] == group_history(store.dashboard())
    # Gone past two months; one point in ten minutes before the last 32 days; all of those.
    kept = [older[0], older[2], *recent]
    assert [row["at"] for row in raw[: len(kept)]] == [moment.isoformat() for moment in kept]
    assert len(raw) == len(kept) + 2


def test_demo_exercises_missing_days() -> None:
    assert "by_group" not in dashboard()["history"][-1]
    trace = demo_history(720)
    assert "by_group" not in trace[0]
    assert trace[-1]["by_group"] == group_history(dashboard())


def test_demo_history_agrees_across_ranges(monkeypatch: pytest.MonkeyPatch) -> None:
    class Clock(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return END

    monkeypatch.setattr("computedeck.demo.datetime", Clock)
    data = dashboard()
    [launch] = [item["started_at"] for item in data["instances"] if item["name"] == "gpu-eval"]
    traces = [demo_history(hours, data) for hours in (24, 168, 720)]
    shared = {point["at"]: point for point in traces[0]}
    for trace in traces:
        for sample in trace:
            if sample["at"] in shared:
                assert sample == shared[sample["at"]]
            if "by_group" in sample:
                # It used a GPU only since its one machine was launched.
                ec2 = sample["by_group"]["example:ec2"]
                assert ec2["known_allocated"] == (sample["at"] >= launch)
                # Its price is unknown from then on, and nothing is before.
                assert ec2["spend_unknown"] == (sample["at"] >= launch)
                assert ("example:ec2:i-00000000000000001" in sample["by_machine"]) == (
                    sample["at"] >= launch
                )
                # Where machines make up a group, they account for each of its GPUs.
                for key in ("example:runpod", "example:ec2", "platform:lab workstation"):
                    machines = [m for m in sample["by_machine"].values() if m["group"] == key]
                    assert (
                        sum(m["gpus"] or 0 for m in machines)
                        == (sample["by_group"][key]["known_allocated"])
                    )
        shared.update((sample["at"], sample) for sample in trace)
        assert rollup_history(trace, 24, end=END) == rollup_history(traces[0], 24, end=END)
    for hours, trace in zip((168, 720), traces[1:], strict=True):
        assert (
            rollup_history(trace, hours, end=END)["buckets"][-24:]
            == rollup_history(traces[0], 24, end=END)["buckets"]
        )


def test_hold_cap_is_identical_across_ranges() -> None:
    # Successive gaps of 40 minutes and two hours must never gain coverage on zoom-out.
    points = [point(200), point(160, 8), point(40, None, 2, spend_unknown=1), point(10)]
    results = [rollup_history(points, hours, end=END) for hours in (24, 168, 720)]
    overlap = results[0]["buckets"]
    assert results[1]["buckets"][-24:] == overlap
    assert results[2]["buckets"][-24:] == overlap
    assert sum(bucket["observed_seconds"] for bucket in overlap) == 100 * 60
    groups = [bucket["groups"]["cluster-a"] for bucket in overlap if bucket["groups"]]
    assert sum(group["gpu_hours"] for group in groups) == pytest.approx(23 / 3)
    assert sum(group["spend"]["USD"] for group in groups) == pytest.approx(10 / 3)
    assert any(group["gpu_partial"] and group["spend_partial"] for group in groups)


def test_failed_group_has_no_gpu_coverage_for_a_whole_day() -> None:
    points = [point(minutes, None, None) for minutes in range(1440, 0, -30)]
    result = rollup_history(points, 24, end=END)
    for bucket in result["buckets"]:
        group = bucket["groups"]["cluster-a"]
        assert bucket["observed_seconds"] == group["observed_seconds"] == 3600
        assert group["gpu_observed_seconds"] == 0
        assert group["gpu_hours"] is None
        assert group["gpu_partial"]


def test_gpu_coverage_counts_known_zero_and_lower_bounds_but_not_failed_time() -> None:
    result = rollup_history(
        [point(90, 0, 0), point(60, None, 2), point(30, None, None)], 2, end=END
    )
    groups = [b["groups"]["cluster-a"] for b in result["buckets"]]
    assert sum(g["gpu_observed_seconds"] for g in groups) == 3600
    assert sum(g["observed_seconds"] for g in groups) == 5400
    assert sum(g["gpu_hours"] for g in groups) == 1


def test_group_history_omits_paused_groups_even_with_retained_instances() -> None:
    data = dashboard()
    for source in data["sources"]:
        source["enabled"] = False
    groups = group_history(data)
    assert "example:cluster-a" not in groups
    assert "example:cluster-c" not in groups
    assert "example:runpod" not in groups
    assert any(key.startswith("platform:") for key in groups)
    resumed = next(source for source in data["sources"] if source["cluster_id"] == "example:runpod")
    resumed["enabled"] = True
    assert "example:runpod" in group_history(data)


def job(source: dict[str, Any], number: int, gpus: int | None, account: str = "lab") -> dict:
    return {
        "id": f"{source['cluster_id']}:{number}",
        "source_id": source["id"],
        "cluster_id": source["cluster_id"],
        "state": "RUNNING",
        "gpu_count": gpus,
        "account": account,
        "observed_at": now(),
    }


def test_logins_add_up_to_their_group_and_twins_count_once(
    store: Store, add_source: AddSource
) -> None:
    alice = add_source()
    bob = add_source(username="bob")
    twin = add_source(username="alice-via-gateway")
    twin["username"] = "alice"
    store.save_source(twin)
    paused = add_source(username="carol", enabled=False)
    cloud = add_source(name="Cloud A", driver="runpod")
    store.save_snapshot(alice["id"], {"jobs": [job(alice, 1, 4), job(alice, 2, 1, "vision")]})
    store.save_snapshot(twin["id"], {"jobs": [job(twin, 1, 4), job(twin, 2, 1, "vision")]})
    store.save_snapshot(bob["id"], {"jobs": [job(bob, 3, 2)]})
    store.save_snapshot(paused["id"], {"jobs": [job(paused, 4, 16)]})
    pod = {"id": "cloud-a:pod", "state": "running", "gpu_count": 2, "observed_at": now()}
    store.save_snapshot(cloud["id"], {"instances": [{**pod, "hourly_cost": 3, "currency": "USD"}]})
    store.save_instance(
        {
            "id": "manual:dev-box",
            "source_id": "manual",
            "manual": True,
            "name": "dev-box",
            "platform": "Workstations",
            "monitoring": True,
            "state": "running",
            "ssh_status": "reachable",
            "observed_at": now(),
            "gpu_count": 2,
            "gpu_allocated": 1,
        }
    )
    data = store.dashboard()
    logins = login_history(data)
    groups = group_history(data)
    # One entry per enabled login, the twin under the first; the machine keeps its platform.
    assert set(logins) == {alice["id"], bob["id"], cloud["id"], "platform:workstations"}
    assert logins[alice["id"]]["allocated"] == 5
    assert logins[bob["id"]]["allocated"] == 2
    assert logins[cloud["id"]] == {**groups["cloud-a"]}
    assert logins[cloud["id"]]["spend"] == {"USD": 3}
    assert logins["platform:workstations"] == groups["platform:workstations"]
    assert sum(sample["known_allocated"] for sample in logins.values()) == sum(
        group["known_allocated"] for group in groups.values()
    )
    assert account_history(data) == {"cluster-a": {"lab": 6, "vision": 1}}


def test_a_stale_twin_does_not_hide_the_current_one_and_unknowns_stay_unknown(
    store: Store, add_source: AddSource
) -> None:
    stale = add_source(stale=True)
    stale["last_success"] = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
    store.save_source(stale)
    twin = add_source(username="alice-via-gateway")
    twin["username"] = "alice"
    store.save_source(twin)
    bob = add_source(username="bob")
    store.save_snapshot(stale["id"], {"jobs": [job(stale, 1, 8)]})
    store.save_snapshot(twin["id"], {"jobs": [job(twin, 1, 4)]})
    store.save_snapshot(bob["id"], {"jobs": [job(bob, 2, None), job(bob, 3, 2, "")]})
    data = store.dashboard()
    logins = login_history(data)
    assert logins[stale["id"]]["allocated"] == 4
    # A job without a GPU count leaves its login a lower bound, never zero.
    assert logins[bob["id"]]["allocated"] is None
    assert logins[bob["id"]]["known_allocated"] == 2
    assert logins[bob["id"]]["unknown_allocation_sources"] == 1
    # Neither that job nor the job without an account is assigned to an account.
    assert account_history(data) == {"cluster-a": {"lab": 4}}
    bob["last_success"] = stale["last_success"]
    store.save_source(bob)
    assert login_history(store.dashboard())[bob["id"]]["known_allocated"] is None


def account_point(
    minutes: float, accounts: dict[str, int] | None, allocated: int | None, known: int | None
) -> dict[str, Any]:
    result = point(minutes, allocated, known)
    if accounts is not None:
        result["by_account"] = {"cluster-a": accounts}
    return result


def test_accounts_are_zero_while_absent_and_no_more_certain_than_their_cluster() -> None:
    points = [
        account_point(240, None, 99, 99),  # Recorded before accounts were.
        account_point(210, None, 99, 99),
        account_point(180, {"lab": 4, "vision": 2}, 6, 6),
        account_point(150, {"lab": 4, "vision": 2}, 6, 6),
        account_point(120, {"lab": 4}, 4, 4),
        account_point(90, {"lab": 4}, 4, 4),
        account_point(60, {"lab": 2}, None, 2),
        account_point(30, {}, None, None),
    ]
    filled = account_points(points)
    assert "by_account" not in filled[0]
    assert filled[4]["by_account"]["cluster-a/vision"]["allocated"] == 0
    result = breakdown_history(points, 4, NOTHING, end=END)["account"]
    first, second, third, fourth = [bucket["groups"] for bucket in result["buckets"]]
    assert first == {}
    assert second["cluster-a/vision"]["gpu_hours"] == 2
    # Listed without the account: a known zero, fully observed.
    assert third["cluster-a/vision"]["gpu_hours"] == 0
    assert third["cluster-a/vision"]["gpu_observed_seconds"] == 3600
    assert not third["cluster-a/vision"]["gpu_partial"]
    # The cluster was a lower bound, then unknown: so are its accounts.
    lab = fourth["cluster-a/lab"]
    assert lab["gpu_hours"] == 1
    assert lab["gpu_partial"]
    assert lab["gpu_observed_seconds"] == 1800
    assert lab["observed_seconds"] == 3600
    assert fourth["cluster-a/vision"]["gpu_hours"] == 0
    assert fourth["cluster-a/vision"]["gpu_partial"]


def test_login_breakdown_integrates_like_groups_and_is_not_recorded_before_upgrade() -> None:
    sample = {
        "allocated": 2,
        "known_allocated": 2,
        "unknown_allocation_sources": 0,
        "spend": {"USD": 1},
        "spend_unknown": 0,
    }
    points = [point(120), point(60) | {"by_login": {"cluster-a-alice": sample}}]
    result = breakdown_history(points, 2, NOTHING, end=END)
    first, second = result["login"]["buckets"]
    assert first["groups"] == {} and first["observed_seconds"] == 0
    assert second["observed_seconds"] == 1800
    login = second["groups"]["cluster-a-alice"]
    assert login["gpu_hours"] == 1 and login["spend"] == {"USD": 0.5}
    assert login["gpu_partial"] and login["spend_partial"]
    assert all(bucket["groups"] == {} for bucket in result["account"]["buckets"])
    # The group rollup does not change with the breakdowns beside it.
    plain = [{key: value for key, value in p.items() if key != "by_login"} for p in points]
    assert rollup_history(points, 2, end=END) == rollup_history(plain, 2, end=END)


def test_records_logins_and_accounts_without_changing_stored_or_served_history(
    store: Store, add_source: AddSource
) -> None:
    alice = add_source()
    store.save_snapshot(alice["id"], {"jobs": [job(alice, 1, 4)]})
    old = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    with store.db:
        store.db.execute(
            "INSERT INTO history VALUES (?, ?)",
            (old, json.dumps({"at": old, "by_group": point(0)["by_group"]})),
        )
    store.record_history()
    raw = json.loads(store.db.execute("SELECT data FROM history ORDER BY at DESC").fetchone()[0])
    assert raw["by_login"] == login_history(store.dashboard())
    assert raw["by_account"] == {"cluster-a": {"lab": 4}}
    served = store.history(24)
    assert len(served) == 2
    assert all(not key.startswith("by_") for row in served for key in row)
    assert store.dashboard()["history"] == served
    # The older row has groups only: read as before, and not recorded for logins.
    end = datetime.now(UTC)
    result = store.history_breakdowns(2, end)
    grouped = [bool(bucket["groups"]) for bucket in store.history_rollups(2, end)["buckets"]]
    by_login = [bool(bucket["groups"]) for bucket in result["login"]["buckets"]]
    assert sum(grouped) > sum(by_login) == 1
    assert result["login"]["buckets"][-1]["groups"][alice["id"]]["gpu_hours"] is not None
    assert list(result["account"]["buckets"][-1]["groups"]) == ["cluster-a/lab"]
    assert result["login"]["end"] == result["account"]["end"] == end.isoformat()


def test_breakdown_api_is_opt_in_and_leaves_the_other_responses_as_they_were(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("COMPUTEDECK_DEMO_NOW", "2026-01-15T14:00:00Z")
    with TestClient(create_app(tmp_path, polling=False, plugins=[])) as client:
        assert "breakdowns" not in client.get("/api/history?rollup=1").json()
        assert client.get("/api/history?breakdown=1").json()["breakdowns"]["login"]["buckets"]
        old = client.get("/api/history?hours=168&demo=true&rollup=1").json()
        new = client.get("/api/history?hours=168&demo=true&rollup=1&breakdown=1").json()
    assert {key: value for key, value in new.items() if key != "breakdowns"} == old
    assert all(not key.startswith("by_") for row in new["points"] for key in row)
    login, account = new["breakdowns"]["login"], new["breakdowns"]["account"]
    assert login["start"] == account["start"] == old["rollups"]["start"]
    assert login["end"] == account["end"] == old["rollups"]["end"]

    def hours(buckets: list[dict[str, Any]], prefix: str = "") -> float:
        return sum(
            group["gpu_hours"] or 0
            for bucket in buckets
            for key, group in bucket["groups"].items()
            if key.startswith(prefix)
        )

    # Every breakdown shares out the same observed GPU time.
    assert hours(login["buckets"]) == pytest.approx(hours(old["rollups"]["buckets"]))
    assert hours(account["buckets"], "example:cluster-a/") == pytest.approx(
        hours(old["rollups"]["buckets"], "example:cluster-a")
    )
    names = {key for bucket in login["buckets"] for key in bucket["groups"]}
    assert {f"example:cluster-a-{name}" for name in ("alice", "bob", "carol")} <= names
    assert "platform:lab workstation" in names
    accounts = {key for bucket in account["buckets"] for key in bucket["groups"]}
    assert len(accounts) >= 3 and all("/" in key for key in accounts)


def test_demo_logins_and_accounts_follow_each_group() -> None:
    data = dashboard()
    carol = next(s for s in data["sources"] if s["id"] == "example:cluster-a-carol")
    for sample in demo_history(720, data):
        if "by_group" not in sample:
            assert "by_login" not in sample and "by_account" not in sample
            continue
        groups, logins = sample["by_group"], sample["by_login"]
        owner = {s["id"]: s["cluster_id"] for s in data["sources"]}
        for key, group in groups.items():
            members = [v for k, v in logins.items() if owner.get(k, k) == key]
            assert sum(v["known_allocated"] or 0 for v in members) == (
                group["known_allocated"] or 0
            )
            assert (
                sum(v["unknown_allocation_sources"] for v in members)
                == (group["unknown_allocation_sources"])
            )
            if key in sample["by_account"]:
                assert sum(sample["by_account"][key].values()) == (group["known_allocated"] or 0)
        # A login is unknown from its own last collection, and counted before it.
        known = logins[carol["id"]]["known_allocated"]
        assert (known is None) == (sample["at"] >= carol["last_success"])


def test_machines_cost_what_their_groups_do() -> None:
    data = dashboard()
    machines = machine_history(data)
    for key, group in group_history(data).items():
        spend: dict[str, float] = {}
        for machine in machines.values():
            if machine["group"] == key and machine["rate"] is not None:
                currency = machine["currency"]
                spend[currency] = spend.get(currency, 0) + machine["rate"]
        assert spend == pytest.approx(group["spend"] or {})
    # One without a price is there for its GPU-hours, and is no machine that costs nothing.
    unpriced = {item["id"] for item in data["instances"] if item.get("hourly_cost") is None}
    assert unpriced & machines.keys()
    assert all(machines[key]["rate"] is None for key in unpriced & machines.keys())
    # Where machines make up a whole group, their GPUs are the group's GPUs.
    for key in ("example:runpod", "example:ec2", "platform:lab workstation"):
        held = [machine["gpus"] or 0 for machine in machines.values() if machine["group"] == key]
        assert held and sum(held) == group_history(data)[key]["known_allocated"]


def test_each_machine_has_its_gpu_hours_priced_or_not() -> None:
    def machine(gpus: int | None, rate: float | None) -> dict[str, Any]:
        name = {"name": "gpu", "group": "ec2", "gpu_type": "A10G", "gpu_count": gpus}
        return name | {"gpus": gpus, "rate": rate, "currency": None if rate is None else "USD"}

    # A record from before GPUs were kept names the machine and what it cost.
    before = {"name": "gpu", "group": "ec2", "gpu_type": "A10G", "gpu_count": 2, "rate": 1.5}
    points = [
        point(90) | {"by_machine": {"old": before | {"currency": "USD"}}},
        point(60) | {"by_machine": {"new": machine(2, None)}},
        point(30) | {"by_machine": {"new": machine(2, None)}},
    ]
    hours = breakdown_history(points, 2, NOTHING, end=END)["machine"]["buckets"]
    groups = [bucket["groups"] for bucket in hours]
    assert [(g["old"]["gpu_hours"], g["old"]["spend"]) for g in groups if "old" in g] == [
        (None, {"USD": 0.75})
    ]
    assert sum(g["new"]["gpu_hours"] for g in groups if "new" in g) == 2
    assert all(g["new"]["spend"] == {} and g["new"]["spend_partial"] for g in groups if "new" in g)


def test_an_ended_machine_keeps_its_name_and_what_it_cost() -> None:
    def machine(name: str, rate: float) -> dict[str, Any]:
        gpu = {"gpu_type": "A100", "gpu_count": 1}
        return {"name": name, "group": "runpod", **gpu, "rate": rate, "currency": "USD"}

    ended, kept = machine("old-pod", 2), machine("pod", 1)
    points: list[dict[str, Any]] = [
        point(240),  # Recorded before machines were.
        point(120) | {"by_machine": {"a": ended, "b": kept}},
        point(90) | {"by_machine": {"a": ended, "b": kept}},
        point(60) | {"by_machine": {"b": kept}},
        point(30) | {"by_machine": {"b": kept}},
    ]
    result = breakdown_history(points, 4, NOTHING, end=END)["machine"]
    assert [
        {key: group["spend"].get("USD", 0) for key, group in bucket["groups"].items()}
        for bucket in result["buckets"]
    ][2:] == [{"a": 2, "b": 1}, {"b": 1}]
    assert result["machines"]["a"]["name"] == "old-pod"
    assert result["machines"]["a"]["last"] == points[2]["at"]
    assert result["machines"]["b"]["last"] == points[4]["at"]


def test_a_running_machine_costs_while_nothing_was_read_inside_the_record() -> None:
    def at(hours: float) -> str:
        return (END - timedelta(hours=hours)).isoformat()

    source = {
        "id": "example-pods",
        "cluster_id": "pods",
        "enabled": True,
        "status": "ready",
        "last_success": at(0),
        "capabilities": ["instances"],
    }
    pod = {
        "id": "example-pod",
        "source_id": "example-pods",
        "state": "running",
        "started_at": at(8),
        "gpu_count": 1,
        "hourly_cost": 0.5,
        "currency": "USD",
    }

    sample = {
        "allocated": 1,
        "known_allocated": 1,
        "unknown_allocation_sources": 0,
        "spend": {"USD": 0.5},
        "spend_unknown": 0,
    }

    def read() -> dict[str, Any]:
        """Buckets of the last ten hours: readings over nine of them, but for two."""
        points = [
            {"at": at(age - step / 2), "by_group": {"pods": sample}}
            for age in range(9, 0, -1)
            for step in range(2)
            if age not in (3, 4)
        ]
        return rollup_history(points, 10, end=END)

    def listing(source: dict[str, Any] = source, pod: dict[str, Any] = pod) -> dict[str, Any]:
        return {"sources": [source], "instances": [pod], "summary": {"unmeasured": []}}

    def hours(rollups: dict[str, Any]) -> float:
        return sum(b["groups"].get("pods", {}).get("gpu_hours") or 0 for b in rollups["buckets"])

    def added(source: dict[str, Any] = source, pod: dict[str, Any] = pod) -> float:
        since = END - timedelta(hours=10)
        rollups = add_unread(read(), listing(source, pod))
        cost = day_spend(rollups, since)[0]["USD"] - day_spend(read(), since)[0]["USD"]
        # Its GPUs were held for as long as it was billed.
        assert hours(rollups) - hours(read()) == pytest.approx(cost / 0.5)
        return cost

    # Nothing is added before the record began; the two hours missing in it are.
    assert added() == pytest.approx(1)
    assert day_spend(read(), END - timedelta(hours=10))[1]
    # A listing that stopped answering vouches for nothing after its last answer.
    assert added({**source, "status": "error", "last_success": at(3)}) == pytest.approx(0.5)
    assert added(pod={**pod, "state": "stopped"}) == 0
    assert added({**source, "enabled": False}) == 0
    # Without a price its hours are known all the same; a host's use was seen or it was not.
    unpriced = add_unread(read(), listing(pod={**pod, "hourly_cost": None}))
    assert hours(unpriced) - hours(read()) == pytest.approx(2)
    host = add_unread(read(), listing(pod={**pod, "metrics_scope": "host_visible"}))
    assert hours(host) == hours(read())


@pytest.mark.parametrize(
    ("read_at", "last_answer", "expected"),
    [
        # Read from the minute it began: nothing of its hour was missed.
        ((40, 10), None, 40),
        # Found ten minutes late: only those are added, not the time before it began.
        ((30, 0), None, 40),
        # A listing that stopped answering vouches for the run up to that answer.
        ((40,), 10, 30),
    ],
)
def test_a_run_that_began_within_an_hour_is_not_counted_from_the_hour(
    read_at: tuple[int, ...], last_answer: int | None, expected: int
) -> None:
    def at(minutes: float) -> str:
        return (END - timedelta(minutes=minutes)).isoformat()

    sample = {
        "allocated": 1,
        "known_allocated": 1,
        "unknown_allocation_sources": 0,
        "spend": {"USD": 0.5},
        "spend_unknown": 0,
    }
    # Another machine's group is read all the hour.
    points = [{"at": at(age), "by_group": {}} for age in (60, 50)]
    points += [{"at": at(age), "by_group": {"pods": sample}} for age in read_at]
    source = {
        "id": "example-pods",
        "cluster_id": "pods",
        "enabled": True,
        "status": "ready" if last_answer is None else "error",
        "last_success": at(last_answer or 0),
        "capabilities": ["instances"],
    }
    pod = {
        "id": "example-pod",
        "source_id": "example-pods",
        "state": "running",
        "started_at": at(40),
        "gpu_count": 1,
        "hourly_cost": 0.5,
        "currency": "USD",
    }
    rollups = add_unread(
        rollup_history(points, 1, end=END),
        {"sources": [source], "instances": [pod], "summary": {"unmeasured": []}},
    )
    group = rollups["buckets"][-1]["groups"]["pods"]
    assert group["gpu_hours"] * 60 == pytest.approx(expected)
    assert group["spend"]["USD"] == pytest.approx(0.5 * expected / 60)
