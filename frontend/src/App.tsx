import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowDownUp,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CloudSun,
  CloudRain,
  Compass,
  Layers,
  LoaderCircle,
  MapPin,
  Navigation,
  Pause,
  Play,
  Route as RouteIcon,
  ShieldCheck,
  SlidersHorizontal,
  Snowflake,
  Truck,
  Wind,
  X,
  AlertTriangle,
  Info,
} from "lucide-react";
import { PlaceInput } from "./PlaceInput";
const TripMap = lazy(() =>
  import("./TripMap").then((module) => ({ default: module.TripMap })),
);
import {
  api,
  clock,
  color,
  colors,
  duration,
  labels,
  type Checkpoint,
  type Heatmap,
  type Place,
  type Plan,
  type Route,
} from "./types";

const dallas: Place = {
  label: "Dallas, Texas, United States",
  coordinates: [-96.797, 32.7767],
};
const denver: Place = {
  label: "Denver, Colorado, United States",
  coordinates: [-104.9903, 39.7392],
};
function localDate(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
const initialDeparture = () =>
  localDate(new Date(Math.ceil((Date.now() + 3600000) / 3600000) * 3600000));
const shortPlace = (p: Place) => p.label.split(",").slice(0, 2).join(",");
function RiskBadge({ score, text }: { score: number | null; text?: string }) {
  return (
    <span
      className="risk-badge"
      style={{ color: color(score), background: color(score) + "13" }}
    >
      <i style={{ background: color(score) }} />
      {text || (score === null ? "Unknown" : labels[score])}
    </span>
  );
}
function RouteCard({
  route,
  index,
  plan,
  selected,
  onClick,
}: {
  route: Route;
  index: number;
  plan: Plan;
  selected: boolean;
  onClick: () => void;
}) {
  const recommended = plan.recommended_id === route.id;
  return (
    <button
      className={`route-card ${selected ? "selected" : ""}`}
      onClick={onClick}
      aria-pressed={selected}
    >
      <div className="route-card-head">
        <span className="route-number">0{index + 1}</span>
        <strong>
          {recommended ? "Recommended route" : `Route option ${index + 1}`}
        </strong>
        {selected ? (
          <span className="selected-check">
            <Check size={13} />
          </span>
        ) : (
          <span className="unselected-check" />
        )}
      </div>
      <div className="route-main">
        <span>{duration(route.duration_seconds)}</span>
        <span className="route-distance">
          {Math.round(route.distance_miles).toLocaleString()} mi
        </span>
      </div>
      <div className="route-via">Via {route.via}</div>
      <div className="risk-bar" aria-label="Risk exposure by distance">
        {[...labels, "Unknown"].map((label, i) => (
          <span
            key={label}
            style={{
              background: i < 5 ? colors[i] : "#7b8996",
              width: `${(100 * route.summary.risk_miles[label]) / route.distance_miles}%`,
            }}
          />
        ))}
      </div>
      <div className="route-card-bottom">
        <RiskBadge
          score={route.summary.max_risk}
          text={
            route.summary.blocked
              ? "No Travel"
              : !route.summary.complete
                ? "Weather incomplete"
                : undefined
          }
        />
        <span>{route.summary.risk_miles.Severe.toFixed(1)} severe mi</span>
      </div>
      {recommended && (
        <div className="recommended-foot">
          <ShieldCheck size={13} /> Best balance under the risk rules
        </div>
      )}
    </button>
  );
}
export default function App() {
  const [origin, setOrigin] = useState<Place | null>(dallas);
  const [destination, setDestination] = useState<Place | null>(denver);
  const [departure, setDeparture] = useState(initialDeparture);
  const [load, setLoad] = useState("35000");
  const [spacing, setSpacing] = useState(25);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [selected, setSelected] = useState("");
  const [checkpoint, setCheckpoint] = useState<Checkpoint | null>(null);
  const [heatmap, setHeatmap] = useState<Heatmap | null>(null);
  const [hour, setHour] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [busy, setBusy] = useState(false);
  const [heatBusy, setHeatBusy] = useState(false);
  const [error, setError] = useState("");
  const [heatError, setHeatError] = useState("");
  const [showRules, setShowRules] = useState(false);
  const [showForm, setShowForm] = useState(true);
  const requestId = useRef(0);
  const selectedRoute = plan?.routes.find((r) => r.id === selected);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(() => {
    if (!playing) return;
    const interval = setInterval(
      () =>
        setHour((h) => {
          if (h >= 48) {
            setPlaying(false);
            return 48;
          }
          return h + 1;
        }),
      550,
    );
    return () => clearInterval(interval);
  }, [playing]);
  async function fetchHeatmap(id: string, generation: number, token?: string) {
    setHeatBusy(true);
    setHeatError("");
    try {
      const query = token ? `?token=${encodeURIComponent(token)}` : "";
      const data = await api<Heatmap>(`/api/heatmap/${id}${query}`);
      if (generation === requestId.current) setHeatmap(data);
    } catch (e) {
      if (generation === requestId.current) setHeatError((e as Error).message);
    } finally {
      if (generation === requestId.current) setHeatBusy(false);
    }
  }
  async function compare(e: FormEvent) {
    e.preventDefault();
    if (!origin || !destination) {
      setError("Choose both places from the search suggestions.");
      return;
    }
    const generation = ++requestId.current;
    setBusy(true);
    setError("");
    setHeatError("");
    setCheckpoint(null);
    setPlaying(false);
    try {
      const data = await api<Plan>("/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origin,
          destination,
          departure: new Date(departure).toISOString(),
          load_weight: Number(load),
          spacing_miles: spacing,
        }),
      });
      setPlan(data);
      setSelected(data.recommended_id || data.routes[0].id);
      setHeatmap(null);
      setHour(0);
      setShowForm(false);
      void fetchHeatmap(data.id, generation, data.heatmap_token);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const pickRoute = (id: string) => {
    setSelected(id);
    setCheckpoint(null);
  };
  return (
    <div className="app-shell">
      <header className="app-header">
        <a className="brand" href="/" aria-label="Waycast home">
          <span className="brand-mark">
            <Navigation size={23} fill="currentColor" />
          </span>
          waycast<span className="brand-period">.</span>
        </a>
        <div className="header-divider" />
        <span className="header-caption">A clearer road ahead</span>
        <nav>
          <span className="live-status">
            <i /> Forecast-powered routing
          </span>
          <button onClick={() => setShowRules(true)}>
            <Info size={15} /> How it works <ArrowUpRight size={14} />
          </button>
          <span className="avatar">MK</span>
        </nav>
      </header>
      <main className="workspace">
        <aside className="sidebar">
          <div className="sidebar-title">
            <span className="eyebrow">
              <Compass size={13} /> TRIP PLANNER
            </span>
            <h1>Plan for what’s ahead.</h1>
            <p>Your route. Your load. The weather in between.</p>
          </div>
          <form onSubmit={compare}>
            <button
              type="button"
              className="form-toggle"
              onClick={() => setShowForm((v) => !v)}
              aria-expanded={showForm}
            >
              <span>
                <SlidersHorizontal size={15} />
                {plan && !showForm ? "Edit trip details" : "Trip details"}
              </span>
              <ChevronDown size={16} className={!showForm ? "rotated" : ""} />
            </button>
            {showForm && (
              <div className="form-body">
                <div className="location-fields">
                  <span className="location-line" />
                  <PlaceInput
                    label="Origin"
                    value={origin}
                    initial=""
                    onChange={setOrigin}
                  />
                  <button
                    className="swap"
                    type="button"
                    title="Swap origin and destination"
                    aria-label="Swap origin and destination"
                    onClick={() => {
                      setOrigin(destination);
                      setDestination(origin);
                    }}
                  >
                    <ArrowDownUp size={15} />
                  </button>
                  <PlaceInput
                    label="Destination"
                    value={destination}
                    initial=""
                    onChange={setDestination}
                  />
                </div>
                <label className="field-label" htmlFor="departure">
                  Departure date & time
                </label>
                <input
                  className="text-input"
                  id="departure"
                  type="datetime-local"
                  required
                  value={departure}
                  min={localDate(new Date())}
                  max={localDate(new Date(Date.now() + 7 * 86400000))}
                  onChange={(e) => setDeparture(e.target.value)}
                />
                <p className="field-hint">Local time · {zone}</p>
                <label className="field-label" htmlFor="load">
                  Load weight <span>lb</span>
                </label>
                <div className="weight-field">
                  <Truck size={17} />
                  <input
                    id="load"
                    type="number"
                    required
                    min="0"
                    max="80000"
                    step="1"
                    value={load}
                    onChange={(e) => setLoad(e.target.value)}
                  />
                  <span>lb</span>
                </div>
                <fieldset className="spacing-field">
                  <legend>Weather checkpoint interval</legend>
                  <div className="segmented">
                    {[10, 25, 50].map((s) => (
                      <button
                        type="button"
                        key={s}
                        className={spacing === s ? "active" : ""}
                        aria-pressed={spacing === s}
                        onClick={() => setSpacing(s)}
                      >
                        {s} miles
                      </button>
                    ))}
                  </div>
                  <p className="field-hint">
                    Closer checkpoints give a more detailed forecast.
                  </p>
                </fieldset>
              </div>
            )}
            {error && (
              <div className="error-box" role="alert">
                <AlertTriangle size={16} />
                <span>{error}</span>
              </div>
            )}
            <button className="compare-button" type="submit" disabled={busy}>
              {busy ? (
                <>
                  <LoaderCircle size={17} className="spin" /> Reading the road
                  ahead…
                </>
              ) : (
                <>
                  Compare routes <ArrowRight size={17} />
                </>
              )}
            </button>
            {busy && (
              <p className="loading-note" role="status">
                Finding truck routes and checking weather at arrival times. This
                can take 20–40 seconds.
              </p>
            )}
          </form>
          {plan ? (
            <section className="route-options" aria-label="Route options">
              <div className="section-heading">
                <h2>
                  Your route options <span>{plan.routes.length}</span>
                </h2>
                <span>Risk first, time second</span>
              </div>
              <div
                className={`recommendation ${!plan.recommended_id ? "blocked" : ""}`}
              >
                {plan.recommended_id ? (
                  <ShieldCheck size={17} />
                ) : (
                  <AlertTriangle size={17} />
                )}
                <p>{plan.recommendation_reason}</p>
              </div>
              {plan.routes.map((r, i) => (
                <RouteCard
                  key={r.id}
                  route={r}
                  index={i}
                  plan={plan}
                  selected={selected === r.id}
                  onClick={() => pickRoute(r.id)}
                />
              ))}
              {plan.warnings.map((w) => (
                <p className="trip-warning" key={w}>
                  <Info size={14} />
                  {w}
                </p>
              ))}
              <p className="snapshot-note">
                Forecast checked {clock(plan.generated_at)}. Replan to refresh.
              </p>
            </section>
          ) : (
            <div className="before-trip">
              <div className="before-trip-icon">
                <ShieldCheck size={22} />
              </div>
              <h3>A little foresight goes a long way.</h3>
              <p>
                We check wind, rain, and snow along each route for the time
                you’ll actually be there.
              </p>
              <div className="before-trip-metrics">
                <span>
                  <RouteIcon size={15} /> 3 route options
                </span>
                <span>
                  <CloudSun size={16} /> 48-hour outlook
                </span>
              </div>
            </div>
          )}
          <div className="sidebar-footer">
            <ShieldCheck size={15} />
            <span>Weather guidance for a better-informed drive.</span>
          </div>
        </aside>
        <section className="map-workspace">
          <div className="map-heading">
            <div>
              <span className="eyebrow">WEATHER-AWARE ROUTING</span>
              <h2>
                {plan ? (
                  <>
                    {shortPlace(plan.origin)} <ArrowRight size={19} />{" "}
                    {shortPlace(plan.destination)}
                  </>
                ) : (
                  "Know the weather. Choose your way."
                )}
              </h2>
            </div>
            <span className="map-heading-tag">
              <Truck size={15} /> Truck profile
            </span>
          </div>
          <div className="map-stage">
            <Suspense fallback={<div className="map" />}>
              <TripMap
                plan={plan}
                selected={selected}
                heatmap={heatmap}
                hour={hour}
                showHeatmap={showHeatmap}
                onSelectRoute={pickRoute}
                onSelectCheckpoint={setCheckpoint}
              />
            </Suspense>
            <div className="map-top-left">
              <span className="map-mode">
                <span className="mode-dot" />
                {plan
                  ? `${plan.routes.length} routes · ${plan.spacing_miles}-mile checkpoints`
                  : "U.S. route preview"}
              </span>
              <button
                className={`layer-toggle ${showHeatmap ? "enabled" : ""}`}
                onClick={() => setShowHeatmap((v) => !v)}
                aria-pressed={showHeatmap}
              >
                <Layers size={15} /> Weather layer{" "}
                <span className="toggle-track">
                  <i />
                </span>
              </button>
            </div>
            {!plan && (
              <div className="map-welcome">
                <span className="welcome-icon">
                  <CloudSun size={29} />
                </span>
                <span className="eyebrow">CONFIDENCE, MILE BY MILE</span>
                <h2>
                  There’s a better
                  <br />
                  way through.
                </h2>
                <p>
                  Compare the forecast along three truck routes.
                  <br />
                  Find the one with less weather in your way.
                </p>
                <span className="welcome-cue">
                  <span>01</span> Add your trip details to get started{" "}
                  <ArrowRight size={15} />
                </span>
              </div>
            )}
            {busy && (
              <div className="map-loading">
                <div>
                  <LoaderCircle className="spin" size={27} />
                  <h3>Looking a few miles ahead</h3>
                  <p>Truck routes → arrival times → weather risk</p>
                </div>
              </div>
            )}
            {checkpoint && (
              <div className="checkpoint-panel">
                <div className="checkpoint-title">
                  <span>
                    <MapPin size={15} /> CHECKPOINT {checkpoint.id + 1}
                  </span>
                  <button
                    onClick={() => setCheckpoint(null)}
                    aria-label="Close checkpoint details"
                  >
                    <X size={17} />
                  </button>
                </div>
                <h3>Mile {Math.round(checkpoint.mile)}</h3>
                <RiskBadge score={checkpoint.risk.score} />
                <p className="checkpoint-eta">
                  Arrival · {clock(checkpoint.eta)}
                </p>
                {checkpoint.weather && (
                  <div className="weather-readings">
                    <span>
                      <Wind size={18} />
                      <strong>
                        {checkpoint.weather.wind_mph.toFixed(1)}
                        <small> mph</small>
                      </strong>
                      <small>Wind</small>
                    </span>
                    <span>
                      <CloudRain size={18} />
                      <strong>
                        {checkpoint.weather.rain_in_hr.toFixed(2)}
                      </strong>
                      <small>Rain in/hr</small>
                    </span>
                    <span>
                      <Snowflake size={18} />
                      <strong>
                        {checkpoint.weather.snow_in_hr.toFixed(2)}
                      </strong>
                      <small>Snow in/hr</small>
                    </span>
                  </div>
                )}
                <p className="checkpoint-reason">
                  {checkpoint.risk.reasons.join(". ")}
                </p>
                <small className="checkpoint-time">
                  Forecast hour ending{" "}
                  {checkpoint.weather
                    ? clock(checkpoint.weather.forecast_time)
                    : "unavailable"}
                </small>
              </div>
            )}
            <div className="map-legend">
              <span>CHECKPOINT RISK</span>
              <div>
                {labels.map((label, i) => (
                  <span key={label}>
                    <i style={{ background: colors[i] }} />
                    {label}
                  </span>
                ))}
                <span>
                  <i style={{ background: "#7b8996" }} />
                  Unknown
                </span>
              </div>
            </div>
            <div className="forecast-panel">
              <div className="forecast-panel-head">
                <div className="forecast-label">
                  <CloudSun size={19} />
                  <div>
                    <h3>Weather, down the road</h3>
                    <p>
                      {heatBusy
                        ? "Loading corridor forecasts…"
                        : heatmap
                          ? `${heatmap.cells.length} forecast locations · smoothed corridor view`
                          : "Explore weather along your trip corridor"}
                    </p>
                  </div>
                </div>
                <span className="forecast-time">
                  {heatmap ? clock(heatmap.hours[hour]) : "48-HOUR OUTLOOK"}
                </span>
              </div>
              {heatError && (
                <div className="heat-error" role="alert">
                  {heatError}
                  <button
                    onClick={() =>
                      plan &&
                      fetchHeatmap(
                        plan.id,
                        requestId.current,
                        plan.heatmap_token,
                      )
                    }
                  >
                    Retry weather
                  </button>
                </div>
              )}
              <div className="forecast-controls">
                <button
                  className="play-button"
                  disabled={!heatmap || busy}
                  aria-label={
                    playing
                      ? "Pause forecast animation"
                      : "Play forecast animation"
                  }
                  onClick={() => {
                    if (hour === 48) setHour(0);
                    setPlaying((v) => !v);
                  }}
                >
                  {playing ? (
                    <Pause size={15} fill="currentColor" />
                  ) : (
                    <Play size={15} fill="currentColor" />
                  )}
                </button>
                <div className="slider-wrap">
                  <label className="sr-only" htmlFor="forecast-hour">
                    Forecast hours after departure
                  </label>
                  <input
                    id="forecast-hour"
                    type="range"
                    min="0"
                    max="48"
                    step="1"
                    value={hour}
                    disabled={!heatmap || busy}
                    onChange={(e) => {
                      setHour(Number(e.target.value));
                      setPlaying(false);
                    }}
                    style={{
                      background: `linear-gradient(to right, #25796c ${(hour / 48) * 100}%, #dfe7e4 ${(hour / 48) * 100}%)`,
                    }}
                  />
                  <div className="slider-ticks">
                    <span>Departure</span>
                    <span>+12h</span>
                    <span>+24h</span>
                    <span>+36h</span>
                    <span>+48h</span>
                  </div>
                </div>
                <span className="hour-label">+{hour}h</span>
              </div>
              <p className="forecast-footnote">
                The slider changes corridor weather. Route scores stay tied to
                each checkpoint’s arrival time.
              </p>
            </div>
          </div>
          <div className="bottom-status">
            <span>
              <i />{" "}
              {plan
                ? `${plan.providers.routing} · ${plan.providers.weather}`
                : "Valhalla truck routes · Open-Meteo forecasts · OpenStreetMap"}
            </span>
            <button onClick={() => setShowRules(true)}>
              Understand the risk rules <ChevronRight size={13} />
            </button>
          </div>
        </section>
        {selectedRoute && (
          <section
            className="checkpoint-strip"
            aria-label="Selected route checkpoint details"
          >
            <div className="strip-heading">
              <span className="eyebrow">ALONG YOUR SELECTED ROUTE</span>
              <h2>One forecast at every stop along the way.</h2>
              <p>
                {selectedRoute.checkpoints.length} checkpoints · arrival times
                in {zone}
              </p>
            </div>
            <div className="checkpoint-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Checkpoint</th>
                    <th>Arrival time</th>
                    <th>Wind</th>
                    <th>Rain</th>
                    <th>Snow</th>
                    <th>Weather risk</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {selectedRoute.checkpoints.map((cp) => (
                    <tr
                      key={cp.id}
                      className={checkpoint?.id === cp.id ? "active" : ""}
                    >
                      <td>
                        <span
                          className="table-dot"
                          style={{ background: color(cp.risk.score) }}
                        />{" "}
                        Mile {cp.mile.toFixed(1)}
                      </td>
                      <td>{clock(cp.eta)}</td>
                      <td>
                        {cp.weather
                          ? `${cp.weather.wind_mph.toFixed(1)} mph`
                          : "—"}
                      </td>
                      <td>
                        {cp.weather
                          ? `${cp.weather.rain_in_hr.toFixed(2)} in/hr`
                          : "—"}
                      </td>
                      <td>
                        {cp.weather
                          ? `${cp.weather.snow_in_hr.toFixed(2)} in/hr`
                          : "—"}
                      </td>
                      <td>
                        <RiskBadge score={cp.risk.score} />
                      </td>
                      <td>
                        <button
                          aria-label={`Inspect checkpoint at mile ${cp.mile.toFixed(1)}`}
                          onClick={() => {
                            setCheckpoint(cp);
                            document
                              .querySelector(".map-stage")
                              ?.scrollIntoView({
                                behavior: "smooth",
                                block: "center",
                              });
                          }}
                        >
                          <ArrowUpRight size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </main>
      {showRules && <RulesDialog onClose={() => setShowRules(false)} />}
    </div>
  );
}
function RulesDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    return () => dialog.current?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="rules-dialog"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
      aria-labelledby="rules-title"
    >
      <div className="rules-heading">
        <span className="eyebrow">
          <ShieldCheck size={14} /> HOW WAYCAST WORKS
        </span>
        <button autoFocus onClick={onClose} aria-label="Close risk rules">
          <X size={20} />
        </button>
      </div>
      <h2 id="rules-title">
        A safer route starts with
        <br />
        the right information.
      </h2>
      <p>
        We compare forecast wind, rain, and snow at each checkpoint’s estimated
        arrival time. The highest of the three risks determines the checkpoint
        level.
      </p>
      <div className="rules-table-wrap">
        <table className="rules-table">
          <thead>
            <tr>
              <th>Risk</th>
              <th>Wind mph</th>
              <th>Rain in/hr</th>
              <th>Snow in/hr</th>
            </tr>
          </thead>
          <tbody>
            {labels.map((l, i) => (
              <tr key={l}>
                <td>
                  <RiskBadge score={i} />
                </td>
                <td>{["<25", "25–<35", "35–<45", "45–<55", "≥55"][i]}</td>
                <td>
                  {
                    ["<0.10", "0.10–<0.25", "0.25–<0.50", "0.50–1.00", ">1.00"][
                      i
                    ]
                  }
                </td>
                <td>
                  {["<0.5", "0.5–<1.0", "1.0–<2.0", "2.0–3.0", ">3.0"][i]}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Load changes the wind risk</h3>
      <ul>
        <li>55 mph or more: No Travel for every load.</li>
        <li>45–54 mph and over 30,000 lb: No Travel.</li>
        <li>35–44 mph and over 40,000 lb: Severe.</li>
      </ul>
      <h3>How we recommend a route</h3>
      <p>
        Routes with any No Travel checkpoint or missing weather are excluded. We
        compare the remaining routes by Severe miles, High miles,
        distance-weighted average risk, then driving time, in that order.
      </p>
      <div className="rules-note">
        <Info size={18} />
        <p>
          ETAs exclude rest and fuel stops. Truck routing uses Valhalla’s
          standard vehicle dimensions; load weight affects weather risk only.
          Forecast samples and the heatmap support planning and cannot guarantee
          road conditions.
        </p>
      </div>
    </dialog>
  );
}
