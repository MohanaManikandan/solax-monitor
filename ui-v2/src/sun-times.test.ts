import { expect, test } from "vitest";
import type { SettingsStore } from "./settings/store";
import type { Store } from "./store";
import { sunOf } from "./views/header";

const store = (now: { sunrise_at: number | null; sunset_at: number | null } | null) =>
  ({ now, today: "2026-12-18", cfg: { timezone: "UTC" } }) as unknown as Store;
const settings = (lat: number | null, lon: number | null) => ({ app: { lat, lon } }) as unknown as SettingsStore;

test("sun times come from the server, then from Settings, else nowhere", () => {
  // 06:27 and 17:57 UTC on the day.
  const from = Date.UTC(2026, 11, 18, 6, 27) / 1000;
  const to = Date.UTC(2026, 11, 18, 17, 57) / 1000;
  expect(sunOf(store({ sunrise_at: from, sunset_at: to }), settings(null, null))).toEqual({ rise: "06:27", set: "17:57" });
  expect(sunOf(store(null), settings(null, null))).toBeNull();
  expect(sunOf(store({ sunrise_at: from, sunset_at: null }), settings(null, null))).toBeNull();
  const computed = sunOf(store(null), settings(13.08, 80.27));
  expect(computed?.rise).toMatch(/^\d\d:\d\d$/);
  expect(computed?.set).toMatch(/^\d\d:\d\d$/);
});
