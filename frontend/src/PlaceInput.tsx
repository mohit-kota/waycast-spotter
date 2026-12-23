import { useEffect, useRef, useState } from "react";
import { MapPin, LoaderCircle } from "lucide-react";
import { api, type Place } from "./types";

type Props = {
  label: string;
  value: Place | null;
  initial: string;
  onChange: (place: Place | null) => void;
};
export function PlaceInput({ label, value, initial, onChange }: Props) {
  const [query, setQuery] = useState(value?.label || initial);
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [active, setActive] = useState(-1);
  const wrapper = useRef<HTMLDivElement>(null);
  const id = label.toLowerCase();
  useEffect(() => {
    if (value) setQuery(value.label);
  }, [value]);
  useEffect(() => {
    if (!open || query.length < 2 || value) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      api<{ places: Place[] }>(`/api/places?q=${encodeURIComponent(query)}`, {
        signal: controller.signal,
      })
        .then((data) => {
          setResults(data.places);
          setActive(-1);
          setError("");
        })
        .catch((e) => {
          if (e.name !== "AbortError") setError(e.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open, value]);
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  function choose(place: Place) {
    onChange(place);
    setQuery(place.label);
    setOpen(false);
    setResults([]);
  }
  return (
    <div className="place-field" ref={wrapper}>
      <label htmlFor={id}>{label}</label>
      <div className="place-input">
        <MapPin size={16} />
        <input
          id={id}
          value={query}
          required
          autoComplete="off"
          role="combobox"
          aria-expanded={open && !value}
          aria-controls={`${id}-results`}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
            onChange(null);
            setOpen(true);
            setResults([]);
            setError("");
          }}
          onFocus={() => {
            if (!value) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, results.length - 1));
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            }
            if (e.key === "Enter" && open && !value) {
              e.preventDefault();
              if (active >= 0 && results[active]) choose(results[active]);
            }
          }}
        />
        {loading && <LoaderCircle className="spin" size={14} />}
      </div>
      {open && !value && query.length >= 2 && (
        <div
          className="suggestions"
          id={`${id}-results`}
          role="listbox"
          aria-label={`${label} suggestions`}
        >
          {results.map((p, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === active}
              id={`${id}-${i}`}
              key={p.label + p.coordinates}
              onClick={() => choose(p)}
            >
              <MapPin size={14} />
              <span>{p.label}</span>
            </button>
          ))}
          {!results.length && (
            <p>
              {loading
                ? "Searching places…"
                : error || "No places found. Try a nearby city."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
