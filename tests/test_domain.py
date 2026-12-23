import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from routing.domain import normalize_trip, rank_routes, risk, sample_route, summarize
from routing.providers import weather_at


@pytest.mark.parametrize(
    ("wind", "expected"),
    [
        (0, 0),
        (24.999, 0),
        (25, 1),
        (34.999, 1),
        (35, 2),
        (44.999, 2),
        (45, 3),
        (54.999, 3),
        (55, 4),
    ],
)
def test_wind_boundaries(wind, expected):
    assert risk(wind, 0, 0, 0)["score"] == expected


@pytest.mark.parametrize(
    ("rain", "expected"),
    [(0.099, 0), (0.10, 1), (0.249, 1), (0.25, 2), (0.499, 2), (0.50, 3), (1.0, 3), (1.001, 4)],
)
def test_rain_boundaries(rain, expected):
    assert risk(0, rain, 0, 0)["score"] == expected


@pytest.mark.parametrize(
    ("snow", "expected"),
    [(0.499, 0), (0.5, 1), (0.999, 1), (1, 2), (1.999, 2), (2, 3), (3, 3), (3.001, 4)],
)
def test_snow_boundaries(snow, expected):
    assert risk(0, 0, snow, 0)["score"] == expected


@pytest.mark.parametrize(
    ("wind", "load", "expected"),
    [
        (45, 30000, 3),
        (45, 30001, 4),
        (54.9, 30001, 4),
        (35, 40000, 2),
        (35, 40001, 3),
        (44.9, 40001, 3),
        (55, 0, 4),
        (34.99, 80000, 1),
    ],
)
def test_load_rules(wind, load, expected):
    assert risk(wind, 0, 0, load)["score"] == expected


def test_highest_condition_wins():
    assert risk(25, 1.1, 0, 0)["score"] == 4
    assert risk(0, 0, 2.5, 0)["score"] == 3


def test_real_geometry_timing_and_endpoint():
    trip = json.loads((Path(__file__).parent / "fixtures/valhalla-trip.json").read_text())
    route = normalize_trip(trip)
    assert route["coordinates"][0] == pytest.approx([-96.795622, 32.775568], abs=0.003)
    assert route["times"] == sorted(route["times"])
    assert route["times"][-1] == pytest.approx(trip["summary"]["time"])
    assert route["miles"][-1] == pytest.approx(trip["summary"]["length"])
    departure = datetime(2026, 12, 15, tzinfo=timezone.utc)
    checkpoints = sample_route(route, 25, departure)
    assert checkpoints[0]["mile"] == 0
    assert checkpoints[-1]["mile"] == route["distance_miles"]
    assert sum(c["coverage_miles"] for c in checkpoints) == pytest.approx(route["distance_miles"])
    assert datetime.fromisoformat(checkpoints[-1]["eta"]) == departure + timedelta(
        seconds=route["duration_seconds"]
    )


def test_checkpoint_uses_segment_time_not_uniform_speed():
    route = {
        "coordinates": [[0, 0], [0.5, 0], [1, 0]],
        "miles": [0, 25, 50],
        "times": [0, 900, 7200],
        "distance_miles": 50,
    }
    departure = datetime(2026, 12, 15, tzinfo=timezone.utc)
    cps = sample_route(route, 25, departure)
    assert [c["mile"] for c in cps] == [0, 25, 50]
    assert datetime.fromisoformat(cps[1]["eta"]) == departure + timedelta(minutes=15)
    assert [c["coverage_miles"] for c in cps] == [12.5, 25, 12.5]


def make_route(name, scores, miles, seconds=3600):
    cps = [
        {
            "risk": {
                "score": s,
                "label": "Unknown"
                if s is None
                else ["Low", "Moderate", "High", "Severe", "No Travel"][s],
            },
            "coverage_miles": m,
        }
        for s, m in zip(scores, miles)
    ]
    return {"id": name, "summary": summarize(cps), "duration_seconds": seconds}


def test_distance_weighted_average_and_exposure():
    summary = make_route("a", [0, 3], [90, 10])["summary"]
    assert summary["average_risk"] == 0.3
    assert summary["risk_miles"]["Severe"] == 10


@pytest.mark.parametrize(
    ("a", "b", "winner"),
    [
        (make_route("a", [3], [1], 10000), make_route("b", [3], [2], 10), "a"),
        (make_route("a", [2], [1], 10000), make_route("b", [2], [2], 10), "a"),
        (make_route("a", [1], [100], 10000), make_route("b", [0], [100], 10), "b"),
        (make_route("a", [0], [100], 100), make_route("b", [0], [100], 99), "b"),
        (make_route("a", [4], [1], 10), make_route("b", [3], [100], 10000), "b"),
        (make_route("a", [None], [1], 10), make_route("b", [3], [100], 10000), "b"),
    ],
)
def test_ranking_order_and_eligibility(a, b, winner):
    assert rank_routes([a, b])[0] == winner


def test_all_blocked_or_unknown_has_no_recommendation():
    assert rank_routes([make_route("a", [4], [100]), make_route("b", [None], [100])])[0] is None


def hourly():
    return {
        "time": [0, 3600, 7200],
        "wind_speed_10m": [0, 35, 55],
        "rain": [0, 2.54, 0],
        "showers": [0, 2.54, 0],
        "snowfall": [0, 2.54, 0],
        "temperature_2m": [50, 40, 30],
    }


def test_arrival_hour_and_units():
    result = weather_at(hourly(), 3601, 35000)
    assert result["risk"]["score"] == 4
    result = weather_at(hourly(), 1800, 0)
    assert result["weather"]["rain_in_hr"] == pytest.approx(0.2)
    assert result["weather"]["snow_in_hr"] == pytest.approx(1)
    assert result["risk"]["score"] == 2


def test_missing_weather_never_becomes_low_risk():
    assert weather_at(hourly(), 10800, 0)["risk"]["score"] is None
    data = hourly()
    data["snowfall"][1] = None
    assert weather_at(data, 3600, 0)["risk"]["score"] is None
