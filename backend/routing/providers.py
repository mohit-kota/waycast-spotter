"""External services with bounded calls, cache reuse and explicit failures."""

import hashlib
import json
import math
import os
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import httpx
from django.core.cache import cache

from .domain import normalize_trip, risk


class ProviderError(Exception):
    def __init__(self, message, status=503):
        self.status = status
        super().__init__(message)


_client = httpx.Client(
    timeout=httpx.Timeout(35, connect=10), headers={"User-Agent": "Waycast-Assessment/1.0"}
)
_route_lock = threading.Lock()
_last_route = 0.0
_weather_lock = threading.Lock()
_weather_calls = deque()


def get_json(url, params, service):
    try:
        response = _client.get(url, params=params)
        if response.status_code == 429:
            raise ProviderError(
                f"{service} rate limit reached. Please wait a minute and try again.", 429
            )
        if response.status_code >= 400:
            raise ProviderError(
                f"{service} could not serve this request. Try another trip or retry later."
            )
        return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise ProviderError(f"{service} is temporarily unavailable. Please try again.") from exc


def geocode(query):
    key = "place:" + hashlib.sha256(query.casefold().encode()).hexdigest()
    cached = cache.get(key)
    if cached is not None:
        return cached
    data = get_json(
        "https://geocoding-api.open-meteo.com/v1/search",
        {"name": query, "count": 6, "language": "en", "format": "json"},
        "Place search",
    )
    results = [
        {
            "name": r["name"],
            "label": ", ".join(
                dict.fromkeys(filter(None, [r["name"], r.get("admin1"), r.get("country")]))
            ),
            "coordinates": [r["longitude"], r["latitude"]],
        }
        for r in data.get("results", [])
    ]
    cache.set(key, results, 86400)
    return results


def _route(locations, alternates=0):
    global _last_route
    payload = {
        "locations": [{"lon": p[0], "lat": p[1]} for p in locations],
        "costing": "truck",
        "alternates": alternates,
        "units": "miles",
        "costing_options": {"truck": {"top_speed": 105, "exclude_unpaved": True}},
    }
    encoded = json.dumps(payload, separators=(",", ":"))
    key = "route:" + hashlib.sha256(encoded.encode()).hexdigest()
    cached = cache.get(key)
    if cached:
        return cached
    # Public Valhalla endpoint: serialize requests and stay below one per second.
    with _route_lock:
        delay = 1.05 - (time.monotonic() - _last_route)
        if delay > 0:
            time.sleep(delay)
        _last_route = time.monotonic()
        data = get_json(
            os.environ.get("VALHALLA_URL", "https://valhalla1.openstreetmap.de/route"),
            {"json": encoded},
            "Truck routing",
        )
    if "trip" not in data:
        raise ProviderError("No connected truck route was found for these locations.", 422)
    trips = [data["trip"], *[r["trip"] for r in data.get("alternates", [])]]
    routes = [normalize_trip(trip) for trip in trips]
    cache.set(key, routes, 3600)
    return routes


def distinct(candidate, chosen):
    # Compare coarse corridor signatures, rather than geometry IDs or route lengths.
    def signature(route):
        return {(round(p[0], 1), round(p[1], 1)) for p in route["coordinates"]}

    new = signature(candidate)
    return all(len(new & signature(r)) / max(1, len(new | signature(r))) < 0.90 for r in chosen)


def routes(origin, destination):
    initial = _route([origin, destination], 2)
    chosen = []
    for route in initial:
        if distinct(route, chosen):
            chosen.append(route)
    if len(chosen) < 3:
        # Ask the engine for real waypoint alternatives when native alternatives are scarce.
        dx = (destination[0] - origin[0]) * math.cos(math.radians((origin[1] + destination[1]) / 2))
        dy = destination[1] - origin[1]
        for side in (-1, 1):
            via = [
                (origin[0] + destination[0]) / 2 - side * dy * 0.16,
                (origin[1] + destination[1]) / 2 + side * dx * 0.16,
            ]
            if not (-180 <= via[0] <= 180 and -85 <= via[1] <= 85):
                continue
            try:
                for candidate in _route([origin, via, destination]):
                    if candidate["distance_miles"] <= initial[0][
                        "distance_miles"
                    ] * 1.5 and distinct(candidate, chosen):
                        chosen.append(candidate)
            except ProviderError:
                continue
            if len(chosen) >= 3:
                break
    return chosen[:3]


def cell_key(position):
    return (round(position[0], 3), round(position[1], 3))


def forecasts(positions, start, end):
    """Batch multiple forecast locations; cache per coordinate and time window."""
    locations = list(dict.fromkeys(cell_key(p) for p in positions))
    prefix = f"weather:{start}:{end}:"
    keys = {p: prefix + f"{p[0]},{p[1]}" for p in locations}
    cached = cache.get_many(list(keys.values()))
    result = {p: cached[key] for p, key in keys.items() if key in cached}
    missing = [p for p in locations if p not in result]
    with _weather_lock:
        now = time.monotonic()
        while _weather_calls and _weather_calls[0][0] < now - 60:
            _weather_calls.popleft()
        if sum(c for _, c in _weather_calls) + len(missing) > 500:
            raise ProviderError(
                "Weather lookup budget reached. Wait a minute before planning another trip.", 429
            )
        _weather_calls.append((now, len(missing)))

    def fetch(chunk):
        data = get_json(
            "https://api.open-meteo.com/v1/forecast",
            {
                "latitude": ",".join(str(p[1]) for p in chunk),
                "longitude": ",".join(str(p[0]) for p in chunk),
                "hourly": "wind_speed_10m,rain,showers,snowfall,temperature_2m",
                "wind_speed_unit": "mph",
                "temperature_unit": "fahrenheit",
                "timeformat": "unixtime",
                "timezone": "GMT",
                "start_hour": start,
                "end_hour": end,
            },
            "Weather forecast",
        )
        data = data if isinstance(data, list) else [data]
        if len(data) != len(chunk):
            raise ProviderError("Weather provider returned an incomplete location batch.")
        batch = {}
        for p, record in zip(chunk, data):
            hourly = record.get("hourly", {})
            if "time" not in hourly:
                raise ProviderError("Weather provider returned no hourly forecast.")
            batch[p] = hourly
            cache.set(keys[p], hourly, 900)
        return batch

    chunks = [missing[i : i + 60] for i in range(0, len(missing), 60)]
    with ThreadPoolExecutor(max_workers=2) as pool:
        for batch in pool.map(fetch, chunks):
            result.update(batch)
    return result


def weather_at(hourly, timestamp, load):
    # Rain/snow are preceding-hour totals: ceil selects the hour containing the ETA.
    target = math.ceil(timestamp / 3600) * 3600
    times = hourly.get("time", [])
    try:
        index = times.index(target)
        wind, rain, showers, snow, temperature = [
            hourly[key][index]
            for key in ("wind_speed_10m", "rain", "showers", "snowfall", "temperature_2m")
        ]
        if any(v is None or not math.isfinite(v) for v in (wind, rain, showers, snow, temperature)):
            raise ValueError("missing forecast")
    except (ValueError, IndexError, KeyError):
        return {
            "weather": None,
            "risk": {
                "score": None,
                "label": "Unknown",
                "reasons": ["No forecast for this arrival time"],
            },
        }
    weather = {
        "wind_mph": wind,
        "rain_in_hr": (rain + showers) / 25.4,
        "snow_in_hr": snow / 2.54,
        "temperature_f": temperature,
        "forecast_time": datetime.fromtimestamp(target, timezone.utc).isoformat(),
    }
    return {
        "weather": weather,
        "risk": risk(wind, weather["rain_in_hr"], weather["snow_in_hr"], load),
    }


def corridor_points(route_list, maximum=150):
    """Three strips along every route, including off-route samples ~18 miles either side."""
    points = set()
    # Increase spacing until the entire corridor fits the provider location budget.
    spacing = 40.0
    while True:
        points.clear()
        for route in route_list:
            last = -spacing
            coords = route["coordinates"]
            for i, (point, mile) in enumerate(zip(coords, route["miles"])):
                if mile - last < spacing and i != len(coords) - 1:
                    continue
                last = mile
                before, after = coords[max(0, i - 2)], coords[min(len(coords) - 1, i + 2)]
                dx = (after[0] - before[0]) * math.cos(math.radians(point[1]))
                dy = after[1] - before[1]
                magnitude = math.hypot(dx, dy) or 1
                for side in (-1, 0, 1):
                    lat = point[1] + side * dx / magnitude * 0.26
                    lon = point[0] - side * dy / magnitude * 0.26 / max(
                        0.1, math.cos(math.radians(point[1]))
                    )
                    if -85 <= lat <= 85 and -180 <= lon <= 180:
                        points.add((round(lon, 3), round(lat, 3)))
        if len(points) <= maximum:
            return sorted(points)
        spacing *= 1.3
