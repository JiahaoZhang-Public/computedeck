"""Activity's groups: of many events that came together, the unusual ones are seen first."""

from computedeck import events


def test_a_group_lists_the_rarer_outcome_first() -> None:
    # The odd ones are the oldest, so listed by age alone they would come last, or not at all.
    outcomes = ["timeout", "cancelled"] + ["failed"] * 30 + ["completed"] * 30
    rows = [
        {
            "id": index,
            "type": "job.finished",
            "source_id": "cluster-a",
            "at": "2026-01-01T12:00:00Z",
            "data": {"outcome": outcome},
        }
        for index, outcome in enumerate(outcomes, start=1)
    ]
    [group] = events.group_events(rows)
    shown = [event["data"]["outcome"] for event in group["group"]["events"]]
    # Failures before the rest, and among each the rarer before the common.
    assert shown == ["timeout"] + ["failed"] * 30 + ["cancelled"] + ["completed"] * 18
