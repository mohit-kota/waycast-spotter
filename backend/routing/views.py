import json
import logging
import math
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path

from django.conf import settings
from django.core import signing
from django.core.cache import cache
from django.http import FileResponse, JsonResponse

from . import providers
from .domain import distance, rank_routes, sample_route, summarize

logger = logging.getLogger(__name__)


def endpoint(method):
    def decorate(fn):
        @wraps(fn)
        def wrapped(request, *args, **kwargs):
            if request.method != method:
                return JsonResponse({"error": f"Use {method} for this endpoint."}, status=405)
            try:
                return fn(request, *args, **kwargs)
            except providers.ProviderError as exc:
                return JsonResponse({"error": str(exc)}, status=exc.status)
            except (ValueError, KeyError, TypeError, OverflowError) as exc:
                return JsonResponse({"error": str(exc) or "Invalid request."}, status=400)
            except Exception:
                logger.exception("Unexpected planning error")
                return JsonResponse(
                    {"error": "Planning failed unexpectedly. Please try again."}, status=500
                )

        return wrapped

    return decorate


@endpoint("GET")
def health(request):
    return JsonResponse({"status": "ok", "now": datetime.now(timezone.utc).isoformat()})


@endpoint("GET")
def places(request):
    query = request.GET.get("q", "").strip()
    if not 2 <= len(query) <= 120:
        raise ValueError("Search with 2–120 characters.")
    return JsonResponse({"places": providers.geocode(query)})


def parse_location(value, name):
    if not isinstance(value, dict) or not isinstance(value.get("label"), str):
        raise ValueError(f"Select a valid {name} from the place suggestions.")
    coordinates = value.get("coordinates")
    if not isinstance(coordinates, list) or len(coordinates) != 2:
        raise ValueError(f"Invalid {name} coordinates.")
    if any(
        isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x)
        for x in coordinates
    ):
        raise ValueError(f"Invalid {name} coordinates.")
    if not (-180 <= coordinates[0] <= 180 and -85 <= coordinates[1] <= 85):
        raise ValueError(f"{name.title()} is outside supported map bounds.")
    return {"label": value["label"][:160], "coordinates": coordinates}


@endpoint("POST")
def plan(request):
    if request.content_type != "application/json":
        raise ValueError("Send an application/json request.")
    data = json.loads(request.body)
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object.")
    origin = parse_location(data.get("origin"), "origin")
    destination = parse_location(data.get("destination"), "destination")
    if distance(origin["coordinates"], destination["coordinates"]) < 1000:
        raise ValueError("Choose locations at least one kilometer apart.")
    load = data.get("load_weight")
    if (
        isinstance(load, bool)
        or not isinstance(load, (int, float))
        or not math.isfinite(load)
        or not 0 <= load <= 80_000
    ):
        raise ValueError("Load weight must be between 0 and 80,000 lb.")
    spacing = data.get("spacing_miles", 25)
    if isinstance(spacing, bool) or spacing not in (10, 25, 50):
        raise ValueError("Checkpoint spacing must be 10, 25 or 50 miles.")
    if not isinstance(data.get("departure"), str):
        raise ValueError("Departure must be an ISO date and time with a time zone.")
    departure = datetime.fromisoformat(data["departure"].replace("Z", "+00:00"))
    now = datetime.now(timezone.utc)
    if departure.tzinfo is None or departure.utcoffset() is None:
        raise ValueError("Departure must include a time zone.")
    departure = departure.astimezone(timezone.utc)
    if departure < now - timedelta(minutes=5) or departure > now + timedelta(days=7):
        raise ValueError("Choose a departure between now and seven days from now.")
    route_list = providers.routes(origin["coordinates"], destination["coordinates"])
    if any(r["distance_miles"] > 1800 or r["duration_seconds"] > 72 * 3600 for r in route_list):
        raise ValueError("This demo supports routes up to 1,800 miles and 72 driving hours.")
    for i, route in enumerate(route_list):
        route["id"] = f"route-{i + 1}"
        route["checkpoints"] = sample_route(route, spacing, departure)
    positions = [cp["coordinates"] for r in route_list for cp in r["checkpoints"]]
    if len(positions) > 450:
        raise ValueError("Too many weather checkpoints. Choose 25- or 50-mile spacing.")
    end_time = departure + timedelta(
        seconds=max(48 * 3600, max(r["duration_seconds"] for r in route_list)) + 3600
    )
    start, end = departure.strftime("%Y-%m-%dT%H:00"), end_time.strftime("%Y-%m-%dT%H:00")
    weather = providers.forecasts(positions, start, end)
    for route in route_list:
        for cp in route["checkpoints"]:
            cp.update(
                providers.weather_at(
                    weather[providers.cell_key(cp["coordinates"])],
                    datetime.fromisoformat(cp["eta"]).timestamp(),
                    load,
                )
            )
        route["summary"] = summarize(route["checkpoints"])
    recommended, reason = rank_routes(route_list)
    plan_id = str(uuid.uuid4())
    corridor = {
        "id": plan_id,
        "points": providers.corridor_points(route_list),
        "departure": departure.isoformat(),
        "load": load,
        "start": start,
        "end": end,
    }
    cache.set("plan:" + plan_id, corridor, 3600)
    # A signed snapshot lets a different cloud instance serve the follow-up request.
    heatmap_token = signing.dumps(corridor, salt="waycast.heatmap", compress=True)
    output = []
    for r in route_list:
        # Keep exact vertices for road-following geometry; internal timing arrays stay server-side.
        output.append({k: v for k, v in r.items() if k not in ("times", "miles")})
    warnings = []
    if len(route_list) < 3:
        warnings.append(
            f"The routing engine found {len(route_list)} distinct route(s). "
            "No duplicates were added."
        )
    if any(r["duration_seconds"] > 11 * 3600 for r in route_list):
        warnings.append(
            "ETAs are continuous driving estimates. Rest, fuel stops and "
            "hours-of-service scheduling are not included."
        )
    return JsonResponse(
        {
            "id": plan_id,
            "heatmap_token": heatmap_token,
            "origin": origin,
            "destination": destination,
            "departure": departure.isoformat(),
            "load_weight": load,
            "spacing_miles": spacing,
            "routes": output,
            "recommended_id": recommended,
            "recommendation_reason": reason,
            "warnings": warnings,
            "generated_at": now.isoformat(),
            "providers": {"routing": "Valhalla · truck profile", "weather": "Open-Meteo"},
        }
    )


@endpoint("GET")
def heatmap(request, plan_id):
    key = "heatmap:" + str(plan_id)
    cached = cache.get(key)
    if cached:
        return JsonResponse(cached)
    stored = cache.get("plan:" + str(plan_id))
    token = request.GET.get("token")
    if not stored and token:
        try:
            stored = signing.loads(token, salt="waycast.heatmap", max_age=3600)
            if stored["id"] != str(plan_id):
                stored = None
        except signing.BadSignature:
            stored = None
    if not stored:
        return JsonResponse(
            {"error": "This plan expired. Plan the trip again to reload corridor weather."},
            status=410,
        )
    points = stored["points"]
    weather = providers.forecasts(points, stored["start"], stored["end"])
    departure = datetime.fromisoformat(stored["departure"])
    hours = [(departure + timedelta(hours=h)).isoformat() for h in range(49)]
    cells = []
    for p in points:
        hourly = weather[providers.cell_key(p)]
        scores = [
            providers.weather_at(hourly, datetime.fromisoformat(h).timestamp(), stored["load"])[
                "risk"
            ]["score"]
            for h in hours
        ]
        cells.append({"coordinates": p, "scores": scores})
    result = {
        "hours": hours,
        "cells": cells,
        "corridor_width_miles": 36,
        "description": (
            "Forecast samples along and approximately 18 miles either side of every "
            "route. Spatially smoothed for visualization."
        ),
    }
    cache.set(key, result, 900)
    return JsonResponse(result)


def index(request):
    file = Path(settings.BASE_DIR) / "frontend/dist/index.html"
    if not file.exists():
        return JsonResponse(
            {"message": ("Start React on http://localhost:5173 or run npm run build in frontend/.")}
        )
    return FileResponse(file.open("rb"), content_type="text/html")
