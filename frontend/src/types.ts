export type Risk = { score: number | null; label: string; reasons: string[] };
export type Place = {
  label: string;
  coordinates: [number, number];
  name?: string;
};
export type Checkpoint = {
  id: number;
  coordinates: [number, number];
  mile: number;
  coverage_miles: number;
  eta: string;
  risk: Risk;
  weather: null | {
    wind_mph: number;
    rain_in_hr: number;
    snow_in_hr: number;
    temperature_f: number;
    forecast_time: string;
  };
};
export type Route = {
  id: string;
  coordinates: [number, number][];
  distance_miles: number;
  duration_seconds: number;
  via: string;
  checkpoints: Checkpoint[];
  summary: {
    risk_miles: Record<string, number>;
    average_risk: number | null;
    max_risk: number | null;
    complete: boolean;
    blocked: boolean;
  };
};
export type Plan = {
  id: string;
  heatmap_token?: string;
  origin: Place;
  destination: Place;
  departure: string;
  load_weight: number;
  spacing_miles: number;
  routes: Route[];
  recommended_id: string | null;
  recommendation_reason: string;
  warnings: string[];
  generated_at: string;
  providers: { routing: string; weather: string };
};
export type Heatmap = {
  hours: string[];
  cells: { coordinates: [number, number]; scores: (number | null)[] }[];
  description: string;
  corridor_width_miles: number;
};
export const labels = ["Low", "Moderate", "High", "Severe", "No Travel"];
export const colors = ["#209b7e", "#b39016", "#e68a35", "#d05246", "#922d4b"];
export const color = (score: number | null) =>
  score === null ? "#7b8996" : colors[score];
export const duration = (seconds: number) =>
  `${Math.floor(seconds / 3600)}h ${Math.round((seconds % 3600) / 60)}m`;
export const clock = (value: string) =>
  new Date(value).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({
    error: "The server returned an invalid response. Please retry.",
  }));
  if (!response.ok)
    throw new Error(data.error || "Unable to complete the request.");
  return data;
}
