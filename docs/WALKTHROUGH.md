# Suggested 5–10 minute Loom walkthrough

1. **0:00–0:45 — Problem and stack.** Explain the driver inputs and the React/TypeScript frontend with Django API. State that routes and forecasts come from real APIs; the app does not implement a routing engine.
2. **0:45–2:00 — Plan Dallas → Denver.** Enter departure, 35,000 lb and 25-mile spacing. Compare routes. Show provider loading and the recommendation explanation.
3. **2:00–3:15 — Map and route alternatives.** Select each route; compare distance, driving time, exposure bars and Severe miles. Click a checkpoint and show its ETA, wind, rain, snow and explanation. Scroll to the checkpoint table.
4. **3:15–4:15 — Corridor weather.** Drag the slider from departure to +24h and +48h. Play/pause. Explain that the slider changes corridor weather, while route scores use each checkpoint's actual ETA. Open the browser Network panel to show no extra requests while dragging.
5. **4:15–5:30 — Correctness.** Open the risk-rules dialog. Explain exact wind/load boundaries, rain/snow unit conversion, the worse-of-three rule and why a No Travel/unknown route cannot be recommended. Explain Severe → High → average → time ordering.
6. **5:30–6:45 — Code and tests.** Show pure domain rules, provider boundary, the API request validation, and test results. Point out that a checkpoint at mile 25 can have a different ETA from a constant-speed assumption because maneuver times are used.
7. **6:45–7:30 — Mobile and limits.** Show the mobile layout. State that truck dimensions use provider defaults, cargo is used for weather rules, and driving ETAs exclude legal rest schedules. Explain why some city pairs may return fewer than three unique routes.
8. **7:30–8:00 — Delivery.** Show the new repository README and hosted URL after publishing. Mention that the public APIs have quotas and no production SLA.

Before recording, refresh the departure time, choose a trip with complete forecasts, verify the hosted app loads, and run the automated checks. Do not present recorded test fixtures as live weather. Loom itself must be recorded and shared from the user's account.
