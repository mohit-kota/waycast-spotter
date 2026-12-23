"""Pure risk, geometry, checkpoint and recommendation rules; no provider calls."""

import bisect
import math
from datetime import datetime, timedelta

MILES_PER_METER = 1 / 1609.344
LABELS = ["Low", "Moderate", "High", "Severe", "No Travel"]


def risk(wind: float, rain: float, snow: float, load: float) -> dict:
    wind_score = sum(wind >= threshold for threshold in (25, 35, 45, 55))
    rain_score = 4 if rain > 1 else sum(rain >= t for t in (0.10, 0.25, 0.50))
    snow_score = 4 if snow > 3 else sum(snow >= t for t in (0.5, 1, 2))
    reasons = []
    if wind >= 55:
        wind_score = 4
        reasons.append("Wind at or above 55 mph: no travel for any load")
    elif wind >= 45 and load > 30_000:
        wind_score = 4
        reasons.append("Wind 45–54 mph with a load above 30,000 lb: no travel")
    elif wind >= 35 and load > 40_000:
        wind_score = 3
        reasons.append("Wind 35–44 mph with a load above 40,000 lb: severe")
    scores = {"Wind": wind_score, "Rain": rain_score, "Snow": snow_score}
    score = max(scores.values())
    if not reasons:
        reasons = [f"{name}: {LABELS[value]}" for name, value in scores.items() if value == score]
    return {"score": score, "label": LABELS[score], "reasons": reasons}


def distance(a, b):
    """Great-circle meters for [longitude, latitude] coordinates."""
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    h = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    )
    return 6_371_008.8 * 2 * math.asin(min(1, math.sqrt(h)))


def decode_polyline(encoded):
    coordinates, index, lat, lon = [], 0, 0, 0
    while index < len(encoded):
        values = []
        for _ in range(2):
            result, shift = 0, 0
            while True:
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 31) << shift
                shift += 5
                if byte < 32:
                    break
            values.append(~(result >> 1) if result & 1 else result >> 1)
        lat += values[0]
        lon += values[1]
        coordinates.append([lon / 1e6, lat / 1e6])
    return coordinates


def normalize_trip(trip):
    """Use maneuver times; interpolate within each maneuver by geometric distance."""
    coordinates, cumulative_times = [], []
    elapsed = 0.0
    for leg in trip["legs"]:
        points = decode_polyline(leg["shape"])
        times = [None] * len(points)
        for maneuver in leg["maneuvers"]:
            start, end = maneuver["begin_shape_index"], maneuver["end_shape_index"]
            lengths = [0.0]
            for i in range(start + 1, end + 1):
                lengths.append(lengths[-1] + distance(points[i - 1], points[i]))
            total = lengths[-1]
            for offset, length in enumerate(lengths):
                times[start + offset] = elapsed + maneuver["time"] * (
                    length / total if total else 0
                )
            elapsed += maneuver["time"]
        previous = cumulative_times[-1] if cumulative_times else 0.0
        for i, point in enumerate(points):
            previous = times[i] if times[i] is not None else previous
            if coordinates and i == 0:
                continue
            coordinates.append(point)
            cumulative_times.append(previous)
    duration = trip["summary"]["time"]
    # Provider maneuver rounding can differ from its total; keep the final ETA exact.
    if cumulative_times[-1] > 0:
        cumulative_times = [t * duration / cumulative_times[-1] for t in cumulative_times]
    cumulative_distances = [0.0]
    for a, b in zip(coordinates, coordinates[1:]):
        cumulative_distances.append(cumulative_distances[-1] + distance(a, b))
    miles = trip["summary"]["length"]  # requests explicitly specify miles
    if not cumulative_distances[-1] or not miles:
        raise ValueError("Origin and destination must be different places.")
    cumulative_miles = [d / cumulative_distances[-1] * miles for d in cumulative_distances]
    names = []
    for leg in trip["legs"]:
        for maneuver in leg["maneuvers"]:
            for name in maneuver.get("street_names", []):
                if (
                    "Interstate" in name or name.startswith(("I ", "US ", "US-", "I-"))
                ) and name not in names:
                    names.append(name)
    return {
        "coordinates": coordinates,
        "times": cumulative_times,
        "miles": cumulative_miles,
        "distance_miles": miles,
        "duration_seconds": duration,
        "via": " · ".join(names[:3]) or "Truck-accessible roads",
    }


def sample_route(route, spacing, departure: datetime):
    total = route["distance_miles"]
    targets = [float(i * spacing) for i in range(math.ceil(total / spacing))] + [total]
    checkpoints = []
    for index, target in enumerate(targets):
        right = min(max(1, bisect.bisect_left(route["miles"], target)), len(route["miles"]) - 1)
        left = right - 1
        span = route["miles"][right] - route["miles"][left]
        ratio = (target - route["miles"][left]) / span if span else 0
        position = [
            a + (b - a) * ratio
            for a, b in zip(route["coordinates"][left], route["coordinates"][right])
        ]
        elapsed = route["times"][left] + (route["times"][right] - route["times"][left]) * ratio
        start = (targets[index - 1] + target) / 2 if index else 0
        end = (target + targets[index + 1]) / 2 if index < len(targets) - 1 else total
        checkpoints.append(
            {
                "id": index,
                "coordinates": position,
                "mile": target,
                "coverage_miles": end - start,
                "eta": (departure + timedelta(seconds=elapsed)).isoformat(),
            }
        )
    return checkpoints


def summarize(checkpoints):
    exposure = dict.fromkeys([*LABELS, "Unknown"], 0.0)
    weighted, known = 0.0, 0.0
    for cp in checkpoints:
        score, miles = cp["risk"]["score"], cp["coverage_miles"]
        exposure[cp["risk"]["label"]] += miles
        if score is not None:
            weighted += score * miles
            known += miles
    complete = all(cp["risk"]["score"] is not None for cp in checkpoints)
    blocked = any(cp["risk"]["score"] == 4 for cp in checkpoints)
    return {
        "risk_miles": exposure,
        "average_risk": weighted / known if known else None,
        "complete": complete,
        "blocked": blocked,
        "max_risk": max(
            (cp["risk"]["score"] for cp in checkpoints if cp["risk"]["score"] is not None),
            default=None,
        ),
    }


def rank_routes(routes):
    eligible = [r for r in routes if not r["summary"]["blocked"] and r["summary"]["complete"]]

    def key(route):
        s = route["summary"]
        return (
            s["risk_miles"]["Severe"],
            s["risk_miles"]["High"],
            s["average_risk"],
            route["duration_seconds"],
        )

    eligible.sort(key=key)
    if not eligible:
        return (
            None,
            "No route can be recommended: each has a No Travel checkpoint or incomplete weather.",
        )
    winner = eligible[0]
    if len(eligible) == 1:
        reason = "The only route with complete weather and no No Travel checkpoints."
    else:
        runner = eligible[1]
        names = [
            "fewest Severe miles",
            "fewest High miles",
            "lowest distance-weighted average risk",
            "shortest driving time",
        ]
        reason = "All risk and time criteria tie; provider order breaks the tie."
        for a, b, name in zip(key(winner), key(runner), names):
            if a < b:
                reason = f"Chosen for the {name}."
                break
    return winner["id"], reason
