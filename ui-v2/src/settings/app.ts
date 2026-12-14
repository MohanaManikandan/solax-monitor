/**
 * The settings that are not about money: the inverter and array as the person knows them,
 * dates they keep, where the site is, and how the screens look. The tariff, cycle, system
 * cost and impact factors live in `savings/settings.ts`; this record sits beside it.
 * Everything is kept in this browser (localStorage), because the API has nowhere to put it.
 */
import { recall, remember } from "../lib/dom";
import type { Theme } from "../lib/theme";

export const APP_KEY = "solax.v2.settings";

/** Which of the two the power chart draws its limit line at. */
export type LimitSource = "array" | "rating";

export interface AppSettings {
  /** The inverter's AC rating in watts, when the person overrides the server's. */
  ratingW: number | null;
  /** The array's size in kWp, when the person overrides the server's. */
  arrayKw: number | null;
  /** Null leaves the server's own limit in place. */
  limitSource: LimitSource | null;
  /** YYYY-MM-DD. */
  commissioned: string | null;
  cleaned: string | null;
  /** The cleaning reminder stays quiet until this day. */
  snoozeUntil: string | null;
  lat: number | null;
  lon: number | null;
  theme: Theme;
  hour24: boolean;
}

export const DEFAULT_APP: AppSettings = {
  ratingW: null,
  arrayKw: null,
  limitSource: null,
  commissioned: null,
  cleaned: null,
  snoozeUntil: null,
  lat: null,
  lon: null,
  theme: "auto",
  hour24: true,
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const finite = (value: unknown, low: number, high: number): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= low && value <= high ? value : null;

/** Whatever was stored, with anything unusable replaced by the default. */
export function sanitiseApp(raw: unknown): AppSettings {
  const stored = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const lat = finite(stored.lat, -90, 90);
  const lon = finite(stored.lon, -180, 180);
  const place = lat !== null && lon !== null;
  return {
    ratingW: finite(stored.ratingW, 1, 1e6),
    arrayKw: finite(stored.arrayKw, 0.1, 10_000),
    limitSource: stored.limitSource === "array" || stored.limitSource === "rating" ? stored.limitSource : null,
    commissioned: typeof stored.commissioned === "string" && DATE.test(stored.commissioned) ? stored.commissioned : null,
    cleaned: typeof stored.cleaned === "string" && DATE.test(stored.cleaned) ? stored.cleaned : null,
    snoozeUntil: typeof stored.snoozeUntil === "string" && DATE.test(stored.snoozeUntil) ? stored.snoozeUntil : null,
    lat: place ? lat : null,
    lon: place ? lon : null,
    theme: stored.theme === "light" || stored.theme === "dark" ? stored.theme : "auto",
    hour24: stored.hour24 === false ? false : true,
  };
}

export function loadApp(persist = true): AppSettings {
  if (!persist) return { ...DEFAULT_APP };
  const text = recall(APP_KEY);
  if (!text) return { ...DEFAULT_APP };
  try {
    return sanitiseApp(JSON.parse(text));
  } catch {
    return { ...DEFAULT_APP };
  }
}

export function saveApp(settings: AppSettings, persist = true): void {
  if (persist) remember(APP_KEY, JSON.stringify(settings));
}

/** "13.0827, 80.2707" into numbers. Empty is no place; anything else that is not a pair of coordinates is "invalid". */
export function parseCoords(text: string): { lat: number; lon: number } | null | "invalid" {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[,;\s]+/).filter(Boolean);
  if (parts.length !== 2) return "invalid";
  const [lat, lon] = parts.map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return "invalid";
  return { lat, lon };
}

export function formatCoords(lat: number | null, lon: number | null): string {
  return lat === null || lon === null ? "" : `${Number(lat.toFixed(4))}, ${Number(lon.toFixed(4))}`;
}
