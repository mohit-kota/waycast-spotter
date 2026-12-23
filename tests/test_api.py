import copy
import json
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from django.core.cache import cache
from routing import providers
from routing.domain import normalize_trip


@pytest.fixture(autouse=True)
def clear_cache():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def payload():
    return {
        "origin": {"label": "Dallas", "coordinates": [-96.797, 32.7767]},
        "destination": {"label": "Denver", "coordinates": [-104.9903, 39.7392]},
        "departure": (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat(),
        "load_weight": 35000,
        "spacing_miles": 25,
    }


@pytest.fixture
def fake_providers(monkeypatch):
    trip = json.loads((Path(__file__).parent / "fixtures/valhalla-trip.json").read_text())
    route = normalize_trip(trip)
    monkeypatch.setattr(providers, "routes", lambda *args: [copy.deepcopy(route)])

    def forecast(positions, start, end):
        first = datetime.fromisoformat(start).replace(tzinfo=timezone.utc).timestamp()
        last = datetime.fromisoformat(end).replace(tzinfo=timezone.utc).timestamp()
        times = list(range(int(first), int(last) + 1, 3600))
        return {
            providers.cell_key(p): {
                "time": times,
                "wind_speed_10m": [10] * len(times),
                "rain": [0] * len(times),
                "showers": [0] * len(times),
                "snowfall": [0] * len(times),
                "temperature_2m": [50] * len(times),
            }
            for p in positions
        }

    monkeypatch.setattr(providers, "forecasts", forecast)


def test_full_plan_and_corridor(client, payload, fake_providers):
    result = client.post("/api/plan", data=json.dumps(payload), content_type="application/json")
    assert result.status_code == 200
    data = result.json()
    assert data["recommended_id"] == "route-1"
    assert len(data["routes"]) == 1
    assert "1 distinct route" in data["warnings"][0]
    heat = client.get("/api/heatmap/" + data["id"])
    assert heat.status_code == 200
    assert 0 < len(heat.json()["cells"]) <= 150
    assert len(heat.json()["hours"]) == 49
    assert all(c["scores"] == [0] * 49 for c in heat.json()["cells"])


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("load_weight", -1),
        ("load_weight", True),
        ("load_weight", 80001),
        ("load_weight", float("nan")),
        ("spacing_miles", 20),
        ("departure", "2020-01-01T00:00:00Z"),
        ("departure", "2030-01-01T00:00:00Z"),
        ("departure", "2026-12-15T09:00:00"),
        ("departure", 3),
        ("origin", {"label": "bad", "coordinates": [float("nan"), 20]}),
        ("origin", {"label": "bad", "coordinates": [181, 20]}),
        ("origin", None),
    ],
)
def test_invalid_input_never_calls_providers(client, payload, monkeypatch, field, value):
    def fail(*args):
        pytest.fail("Invalid input reached a paid/external provider")

    monkeypatch.setattr(providers, "routes", fail)
    payload[field] = value
    result = client.post("/api/plan", data=json.dumps(payload), content_type="application/json")
    assert result.status_code == 400


def test_bad_json_and_method(client):
    assert client.post("/api/plan", data="{", content_type="application/json").status_code == 400
    assert client.get("/api/plan").status_code == 405
    assert client.post("/api/plan", data="[]", content_type="application/json").status_code == 400


def test_expired_plan_and_health(client):
    assert client.get("/api/heatmap/" + str(uuid.uuid4())).status_code == 410
    assert client.get("/api/health").json()["status"] == "ok"


def test_provider_timeout_and_rate_limit(monkeypatch):
    def timeout(*args, **kwargs):
        raise httpx.ReadTimeout("internal details")

    monkeypatch.setattr(providers._client, "get", timeout)
    with pytest.raises(providers.ProviderError, match="temporarily unavailable"):
        providers.get_json("https://test.invalid", {}, "Weather")
    monkeypatch.setattr(providers._client, "get", lambda *args, **kwargs: httpx.Response(429))
    with pytest.raises(providers.ProviderError) as error:
        providers.get_json("https://test.invalid", {}, "Weather")
    assert error.value.status == 429


def test_valhalla_json_query_is_compact_and_result_cached(monkeypatch):
    trip = json.loads((Path(__file__).parent / "fixtures/valhalla-trip.json").read_text())
    calls = []

    def get_json(url, params, service):
        calls.append(params)
        assert " " not in params["json"]
        assert json.loads(params["json"])["costing"] == "truck"
        return {"trip": trip}

    monkeypatch.setattr(providers, "get_json", get_json)
    monkeypatch.setattr(providers, "_last_route", 0)
    first = providers._route([[-96.797, 32.7767], [-104.9903, 39.7392]])
    second = providers._route([[-96.797, 32.7767], [-104.9903, 39.7392]])
    assert first == second
    assert len(calls) == 1


@pytest.mark.filterwarnings("error::django.core.cache.backends.base.CacheKeyWarning")
def test_weather_and_mult_word_place_cache_keys_are_valid(monkeypatch):
    calls = []

    def get_json(url, params, service):
        calls.append(service)
        if service == "Place search":
            return {"results": []}
        return {
            "hourly": {
                "time": [0],
                "wind_speed_10m": [10],
                "rain": [0],
                "showers": [0],
                "snowfall": [0],
                "temperature_2m": [50],
            }
        }

    monkeypatch.setattr(providers, "get_json", get_json)
    positions = [[-96.797, 32.7767]]
    for _ in range(2):
        providers.forecasts(positions, "2026-12-15T00:00", "2026-12-17T00:00")
        providers.geocode("New York")
    assert calls == ["Weather forecast", "Place search"]


def test_corridor_token_survives_another_instance(client, payload, fake_providers):
    data = client.post(
        "/api/plan", data=json.dumps(payload), content_type="application/json"
    ).json()
    cache.clear()  # The follow-up request lands on an instance with no cached plan.
    response = client.get("/api/heatmap/" + data["id"], {"token": data["heatmap_token"]})
    assert response.status_code == 200
    assert len(response.json()["hours"]) == 49
    assert response.json()["cells"]


@pytest.mark.parametrize("mode", ["modified", "expired", "wrong_plan"])
def test_corridor_token_rejects_invalid_snapshot(
    client, payload, fake_providers, mode, monkeypatch
):
    from django.core import signing

    data = client.post(
        "/api/plan", data=json.dumps(payload), content_type="application/json"
    ).json()
    cache.clear()
    token = data["heatmap_token"]
    plan_id = data["id"]
    if mode == "modified":
        token += "x"
    elif mode == "expired":
        now = signing.time.time()
        monkeypatch.setattr(signing.time, "time", lambda: now + 3601)
    else:
        plan_id = str(uuid.uuid4())
    response = client.get("/api/heatmap/" + plan_id, {"token": token})
    assert response.status_code == 410


def test_wsgi_entrypoint_starts_from_repository_root():
    import os
    import subprocess
    import sys

    root = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from backend.config.wsgi import application; "
            "from django.test import Client; "
            "assert Client().get('/api/health').status_code == 200",
        ],
        cwd=root,
        env={**os.environ, "PYTHONPATH": ""},
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
