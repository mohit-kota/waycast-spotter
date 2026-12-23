import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import type { FeatureCollection, Feature, LineString, Point } from "geojson";
import { LocateFixed } from "lucide-react";
import { colors, type Checkpoint, type Heatmap, type Plan } from "./types";
import "maplibre-gl/dist/maplibre-gl.css";

const empty: FeatureCollection = { type: "FeatureCollection", features: [] };
export function TripMap({
  plan,
  selected,
  heatmap,
  hour,
  showHeatmap,
  onSelectRoute,
  onSelectCheckpoint,
}: {
  plan: Plan | null;
  selected: string;
  heatmap: Heatmap | null;
  hour: number;
  showHeatmap: boolean;
  onSelectRoute: (id: string) => void;
  onSelectCheckpoint: (cp: Checkpoint) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState("");
  const callbacks = useRef({ plan, onSelectRoute, onSelectCheckpoint });
  callbacks.current = { plan, onSelectRoute, onSelectCheckpoint };
  useEffect(() => {
    const map = new maplibregl.Map({
      container: container.current!,
      style: "https://tiles.openfreemap.org/styles/positron",
      center: [-99.8, 36.7],
      zoom: 4.6,
      minZoom: 2,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "top-right",
    );
    map.on("error", (e) => {
      if (e.error?.message.includes("style"))
        setMapError(
          "Map tiles are unavailable. Route details remain available in the sidebar.",
        );
    });
    map.on("load", () => {
      map.addSource("weather", { type: "geojson", data: empty });
      map.addLayer({
        id: "weather-heat",
        type: "heatmap",
        source: "weather",
        paint: {
          "heatmap-weight": [
            "interpolate",
            ["linear"],
            ["get", "score"],
            0,
            0.06,
            1,
            0.25,
            2,
            0.55,
            3,
            0.8,
            4,
            1,
          ],
          "heatmap-intensity": 1.1,
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            3,
            24,
            6,
            48,
            10,
            90,
          ],
          "heatmap-opacity": 0.65,
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0,
            "rgba(40,155,126,0)",
            0.12,
            "rgba(91,181,150,0.35)",
            0.3,
            "#dfcb70",
            0.5,
            "#ec9a53",
            0.75,
            "#dd6951",
            1,
            "#922d4b",
          ],
        },
      });
      map.addSource("routes", { type: "geojson", data: empty });
      map.addLayer({
        id: "route-outline",
        type: "line",
        source: "routes",
        layout: {
          "line-join": "round",
          "line-cap": "round",
          "line-sort-key": ["get", "selected"],
        },
        paint: {
          "line-color": "#ffffff",
          "line-width": ["case", ["==", ["get", "selected"], 1], 9, 6],
          "line-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "route-lines",
        type: "line",
        source: "routes",
        layout: {
          "line-join": "round",
          "line-cap": "round",
          "line-sort-key": ["get", "selected"],
        },
        paint: {
          "line-color": [
            "case",
            ["==", ["get", "selected"], 1],
            "#12645e",
            "#8f9da5",
          ],
          "line-width": ["case", ["==", ["get", "selected"], 1], 4.5, 3],
          "line-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "route-hit",
        type: "line",
        source: "routes",
        paint: { "line-width": 20, "line-opacity": 0 },
      });
      map.addSource("checkpoints", { type: "geojson", data: empty });
      map.addLayer({
        id: "checkpoint-dots",
        type: "circle",
        source: "checkpoints",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 3.5, 8, 6],
          "circle-color": [
            "match",
            ["get", "score"],
            0,
            colors[0],
            1,
            colors[1],
            2,
            colors[2],
            3,
            colors[3],
            4,
            colors[4],
            "#7b8996",
          ],
          "circle-stroke-color": "white",
          "circle-stroke-width": 1.5,
        },
      });
      map.addSource("endpoints", { type: "geojson", data: empty });
      map.addLayer({
        id: "endpoint-dots",
        type: "circle",
        source: "endpoints",
        paint: {
          "circle-radius": 9,
          "circle-color": "#133f40",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 3,
        },
      });
      map.on("click", "route-hit", (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (id) callbacks.current.onSelectRoute(id);
      });
      map.on("click", "checkpoint-dots", (e) => {
        const props = e.features?.[0]?.properties;
        const route = callbacks.current.plan?.routes.find(
          (r) => r.id === props?.route,
        );
        const cp = route?.checkpoints.find((c) => c.id === props?.id);
        if (cp) callbacks.current.onSelectCheckpoint(cp);
      });
      for (const layer of ["route-hit", "checkpoint-dots"]) {
        map.on("mouseenter", layer, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", layer, () => {
          map.getCanvas().style.cursor = "";
        });
      }
      setReady(true);
    });
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(container.current!);
    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);
  function fit() {
    const map = mapRef.current;
    if (!map || !plan) return;
    const bounds = new maplibregl.LngLatBounds();
    plan.routes.forEach((r) => r.coordinates.forEach((p) => bounds.extend(p)));
    map.fitBounds(bounds, {
      padding: {
        top: 95,
        bottom: window.innerWidth < 800 ? 190 : 170,
        left: 65,
        right: 65,
      },
      duration: 900,
      maxZoom: 10,
    });
  }
  useEffect(() => {
    if (ready) fit();
  }, [plan?.id, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const features: Feature<LineString>[] = (plan?.routes || []).map((r) => ({
      type: "Feature",
      properties: { id: r.id, selected: r.id === selected ? 1 : 0 },
      geometry: { type: "LineString", coordinates: r.coordinates },
    }));
    features.sort((a, b) => a.properties!.selected - b.properties!.selected);
    (map.getSource("routes") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features,
    });
    const route = plan?.routes.find((r) => r.id === selected);
    const points: Feature<Point>[] = (route?.checkpoints || []).map((cp) => ({
      type: "Feature",
      properties: { id: cp.id, route: selected, score: cp.risk.score ?? -1 },
      geometry: { type: "Point", coordinates: cp.coordinates },
    }));
    (map.getSource("checkpoints") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: points,
    });
    (map.getSource("endpoints") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: plan
        ? [plan.origin, plan.destination].map((p) => ({
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: p.coordinates },
          }))
        : [],
    });
  }, [plan, selected, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const features: Feature<Point>[] = showHeatmap
      ? (heatmap?.cells || [])
          .filter((c) => c.scores[hour] !== null)
          .map((c) => ({
            type: "Feature",
            properties: { score: c.scores[hour] },
            geometry: { type: "Point", coordinates: c.coordinates },
          }))
      : [];
    (map.getSource("weather") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features,
    });
  }, [heatmap, hour, showHeatmap, ready]);
  return (
    <>
      <div
        className="map"
        ref={container}
        aria-label="Truck routes and weather corridor map"
        aria-busy={!ready}
      />
      <button
        className="fit-map"
        title="Fit all routes"
        aria-label="Fit all routes"
        onClick={fit}
      >
        <LocateFixed size={19} />
      </button>
      {mapError && (
        <div className="map-error" role="status">
          {mapError}
        </div>
      )}
    </>
  );
}
