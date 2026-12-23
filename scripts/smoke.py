"""Real-provider integration smoke. Run after starting Django on port 8000."""

import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

base = os.environ.get("WAYCAST_BASE_URL", "http://127.0.0.1:8000")
payload = {
    "origin": {"label": "Dallas, Texas", "coordinates": [-96.797, 32.7767]},
    "destination": {"label": "Denver, Colorado", "coordinates": [-104.9903, 39.7392]},
    "departure": (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat(),
    "load_weight": 35000,
    "spacing_miles": 25,
}
with httpx.Client(timeout=150) as client:
    response = client.post(base + "/api/plan", json=payload)
    response.raise_for_status()
    plan = response.json()
    assert 1 <= len(plan["routes"]) <= 3
    for route in plan["routes"]:
        assert route["summary"]["complete"]
        assert abs(sum(route["summary"]["risk_miles"].values()) - route["distance_miles"]) < 1e-5
        assert route["checkpoints"][0]["mile"] == 0
        assert route["checkpoints"][-1]["mile"] == route["distance_miles"]
    Path("output/live-plan.json").write_text(json.dumps(plan))
    print(
        json.dumps(
            {
                "routes": len(plan["routes"]),
                "recommended": plan["recommended_id"],
                "checkpoint_counts": [len(r["checkpoints"]) for r in plan["routes"]],
            },
            indent=2,
        ),
        flush=True,
    )
    response = client.get(
        base + "/api/heatmap/" + plan["id"], params={"token": plan.get("heatmap_token", "")}
    )
    response.raise_for_status()
    heatmap = response.json()
    assert len(heatmap["hours"]) == 49
    assert len(heatmap["cells"]) <= 150
    assert all(len(c["scores"]) == 49 for c in heatmap["cells"])
    assert all(all(s is not None for s in c["scores"]) for c in heatmap["cells"])
    Path("output/live-heatmap.json").write_text(json.dumps(heatmap))
    print("Real forecasts and corridor heatmap verified:", len(heatmap["cells"]), "cells")
