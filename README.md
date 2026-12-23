# Waycast — weather-aware truck routing

[Live application](https://waycast-spotter.vercel.app) · [GitHub repository](https://github.com/mohit-kota/waycast-spotter) · [CI checks](https://github.com/mohit-kota/waycast-spotter/actions)

A React + Django implementation of the Spotter full-stack assessment. Compare up to three real truck routes using forecast weather at each checkpoint's arrival time, load-specific risk rules, and a 48-hour corridor weather layer.

## Run locally

Requires Node.js 22+ and [uv](https://docs.astral.sh/uv/). No API keys or database are needed for the assessment demo.

```sh
uv sync --python 3.12
npm --prefix frontend ci
uv run python backend/manage.py runserver 127.0.0.1:8000
```

In another terminal:

```sh
npm --prefix frontend run dev
```

Open **http://127.0.0.1:5173**. Dallas → Denver is prefilled. Choose a departure in your browser's local time, enter the cargo weight, select 10/25/50-mile checkpoint spacing, then compare routes.

## What is implemented

- City/place search, origin/destination swap, timezone-aware departure, cargo weight, and checkpoint spacing.
- Valhalla's **truck** profile with two requested alternatives; bounded real waypoint detours if the engine returns fewer than three distinct paths.
- Checkpoints at the origin, every requested interval, and destination. ETA uses provider maneuver timings and distance interpolation within each maneuver.
- Batched Open-Meteo hourly forecasts for the ETA at each checkpoint, including wind, rain plus showers, snow and temperature.
- The full weather/load risk table, risk exposure in miles, distance-weighted averages, and an explained recommendation.
- Interactive MapLibre map, all route lines, selected-route risk checkpoints, click-to-inspect weather/ETA, route cards, and a complete accessible checkpoint table.
- Corridor forecasts both on route and approximately 18 miles either side. All 49 hourly frames are fetched once; dragging/playing the 0–48-hour slider only updates map data.
- Loading, validation, provider failure, rate-limit, missing-weather, expired-plan and retry states.
- Responsive desktop/mobile layouts and a keyboard-accessible risk-rules dialog.

## Risk rules and explicit decisions

Weather thresholds are applied to unrounded values. UI rounding never affects scoring. The overlapping rain/snow boundaries in the brief are interpreted as half-open intervals; the larger risk starts at the shared boundary. The final upper bound remains inclusive as explicitly written in the brief.

| Risk | Wind mph | Rain in/hr | Snow in/hr |
| --- | --- | --- | --- |
| Low | <25 | <0.10 | <0.5 |
| Moderate | 25–<35 | 0.10–<0.25 | 0.5–<1.0 |
| High | 35–<45 | 0.25–<0.50 | 1.0–<2.0 |
| Severe | 45–<55 | 0.50–1.00 | 2.0–3.0 |
| No Travel | ≥55 | >1.00 | >3.0 |

The checkpoint uses the highest of its wind, rain and snow risks. Load overrides apply before combining conditions:

- Wind ≥55 mph: No Travel at every load.
- Wind ≥45 and <55 mph with cargo **over** 30,000 lb: No Travel.
- Wind ≥35 and <45 mph with cargo **over** 40,000 lb: Severe.

Any route with a No Travel checkpoint or incomplete forecast is ineligible for recommendation. If all routes are ineligible, there is **no recommendation**. Among eligible routes, compare this tuple lexicographically:

```text
(Severe miles, High miles, distance-weighted average risk, driving seconds)
```

This follows the brief's ordering: an arbitrarily small improvement in Severe miles takes priority over time. Each checkpoint represents the road from the midpoint to the previous checkpoint to the midpoint to the next; these non-overlapping intervals sum to the route's exact distance. Average risk uses scores Low=0 through No Travel=4, weighted by represented miles. Equal tuples retain provider order.

Open-Meteo returns preceding-hour rain/snow totals. The app selects the hour ending at or after each ETA (ceiling to the next hour, exact hour unchanged); it uses the wind forecast at that hour too. Rain and showers are added and converted from mm to inches (/25.4); snowfall is converted from cm to inches (/2.54). Forecast data outside the returned horizon or with null measurements is **Unknown**, never silently Low.

The slider shows each forecast timestamp from departure through departure+48h. It does not change checkpoint arrival-time scores or the recommendation. The heatmap spatially smooths sample risks; its colors are an overview, while checkpoint values and the table are the precise scores.

## Architecture

```text
React + TypeScript + Vite
  ├─ /api/places            → Django → Open-Meteo Geocoding
  ├─ POST /api/plan         → Django → Valhalla truck routes
  │                                  → checkpoint ETA + Open-Meteo batches
  │                                  → pure risk/exposure/ranking rules
  └─ /api/heatmap/{plan_id} → Django → corridor samples + 49 forecast frames
MapLibre GL JS → OpenFreeMap / OpenStreetMap basemap
```

`backend/routing/domain.py` contains pure geometry, ETA, risk and recommendation rules. `providers.py` owns HTTP calls, caching, limits and service errors. `views.py` validates requests and assembles responses. The app stores no accounts or trip history. Django's process-local cache holds plans for one hour and weather for 15 minutes. The plan response also includes a signed, one-hour corridor snapshot, so a follow-up heatmap request works on another instance or after a cold start without a shared database.

## Checks

```sh
uv run ruff check backend tests scripts
uv run ruff format --check backend tests scripts
uv run pytest -q
npm --prefix frontend run build
npx --prefix frontend playwright install chromium
npm --prefix frontend run test:e2e
```

Backend tests cover every weather boundary, exact load thresholds, worst-condition selection, real route geometry/timing, mileage conservation, distance-weighted scoring, ranking order, blocked/unknown routes, unit conversion, invalid input and upstream failures. Browser tests use recorded live provider responses to avoid consuming public API quotas on repeated runs. They cover planning, selecting alternatives, inspecting checkpoints, slider updates without refetching, keyboard dialog dismissal, input validation, errors and mobile overflow.

Verified locally: **69 backend tests**, **six desktop/mobile browser tests** against both Vite and the production Docker app, Python lint/format checks, TypeScript and the production build. The container also passes SPA, health, JavaScript/CSS content type and missing-asset checks.

For a **real network integration check**, start Django, then run:

```sh
uv run python scripts/smoke.py
```

This calls the public providers and writes ignored local results under `output/`. It verifies route counts, complete checkpoint forecasts, exposure totals, endpoints and all 49 corridor frames. Avoid repeated runs within a minute.

## Production build and hosting

The repository includes a multi-stage `Dockerfile` and `render.yaml`. Django + Gunicorn + WhiteNoise serve the built React SPA and API together. One process with four threads deliberately shares the in-memory plan cache and provider budgets.

```sh
npm --prefix frontend run build
uv run python backend/manage.py collectstatic --noinput
uv run gunicorn --chdir backend config.wsgi:application --workers 1 --threads 4 --bind 0.0.0.0:8000 --timeout 180
```

To run the container locally:

```sh
docker build -t waycast-assessment:local .
docker run --rm -p 127.0.0.1:8001:8000 waycast-assessment:local
```

Open http://127.0.0.1:8001. To run browser checks against this production build, use `PLAYWRIGHT_BASE_URL=http://127.0.0.1:8001 npm --prefix frontend run test:e2e`. Set `WAYCAST_BASE_URL=http://127.0.0.1:8001` for the real-provider smoke script.

Set `ALLOWED_HOSTS` to the deployment hostname and `SECRET_KEY` to a generated value; `DEBUG` defaults to off. A `VALHALLA_URL` environment variable can point to a dedicated service. For multiple processes/instances, move caching and rate budgets to shared storage before scaling.

The public source repository is [mohit-kota/waycast-spotter](https://github.com/mohit-kota/waycast-spotter). The hosted app is [waycast-spotter.vercel.app](https://waycast-spotter.vercel.app). Vercel builds the React frontend and runs Django, serving static assets through its CDN. Pushes to `main` automatically deploy to production. `vercel.json` defines the build and function duration; a separate deployment secret signs one-hour corridor snapshots. Set `SECRET_KEY` on Vercel before deploying; its standard deployment hostname variables populate Django's allowed hosts. GitHub Actions runs backend checks and a production frontend build on pushes and pull requests. The walkthrough outline is in [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md).

## Provider limits and scope

- Public Valhalla and free Open-Meteo services suit an assessment demo, with no uptime guarantee. Valhalla requests are serialized at approximately one per second. Weather lookups are cached/batched and guarded by a 500-location rolling minute budget per process; daily/organization quotas still apply. See [Open-Meteo's terms](https://open-meteo.com/en/terms).
- Three genuinely distinct routes cannot be guaranteed for every origin/destination. The app requests native alternatives, tries at most two bounded detours, and clearly reports fewer options if necessary. It never duplicates or invents routes.
- Departure is limited to the next seven days; route duration is capped at 72 driving hours and length at 1,800 miles. Very dense trips exceeding 450 checkpoints require 25/50-mile spacing.
- Truck routing uses Valhalla's defaults (4.11 m height, 2.6 m width, 21.64 m length, 21.77 metric tons gross weight) and a 105 km/h top speed. Cargo weight is used **only** for the specified weather rules, since actual truck tare weight/dimensions are not provided. Vehicle-specific road clearance requires collecting actual gross weight and dimensions.
- ETAs are continuous driving estimates with no scheduled rest, refueling, live traffic, road closures, hours-of-service calculation, or weather-based speed reduction. These are stated in the interface.
- Geocoding searches cities/places; it is not street-address validation.
- The corridor uses a bounded three-strip sampling grid, not radar or a measured weather front; risk can change between checkpoints. The map attributes OpenFreeMap/OpenStreetMap; weather is credited to Open-Meteo.
- There is no login, persistent database, paid infrastructure or SMS/email integration because the assignment does not need them.

## References reviewed

These public submissions were reviewed for approaches and pitfalls; this implementation was written independently. No code or assets were copied from them.

| Repository | Useful comparison |
| --- | --- |
| [azterizm/weather-aware-routing](https://github.com/azterizm/weather-aware-routing) | React/Django structure, ETA-specific forecasts, separating corridor loading from route planning |
| [sudais-ai/stormroute](https://github.com/sudais-ai/stormroute) | Another implementation of the same assessment using Mapbox/Open-Meteo |
| [Impana-14/WeatherTruckRouting](https://github.com/Impana-14/WeatherTruckRouting) | React/Leaflet with OpenRouteService and WeatherAPI; key-based provider alternative |

Authoritative implementation references: [Valhalla truck costing/API](https://valhalla.github.io/valhalla/api/route/api-reference/), [Open-Meteo weather units and hourly semantics](https://open-meteo.com/en/docs), [Open-Meteo geocoding](https://open-meteo.com/en/docs/geocoding-api), [MapLibre examples](https://maplibre.org/maplibre-gl-js/docs/examples/).

AI assistance was used to implement the application, tests, interface, and documentation. Review the rules and limitations before submission and explain the design decisions in your own walkthrough.
