import { expect, test } from "vitest";
import type { DaySummary } from "./api/bindings";
import { renderMonthly, renderPerDay, renderYearRange } from "./charts/year";
import { hrefOf, parseRoute } from "./lib/route";
import { addYears, monthsOf } from "./year/calendar";
import { buildYear, yearInsights } from "./year/model";
import { yearTiles } from "./year/tiles";
import { heroPill, rateNote } from "./views/year";

const row = (date: string, kwh: number, extra: Partial<DaySummary> = {}): DaySummary => ({
  date, samples: 100, yield_kwh: kwh, peak_power_w: 3000 + kwh, peak_at: 1_700_000_000, producing_from: null, producing_until: null,
  lifetime_kwh: 3000 + kwh, fault_readings: 0, limit_seconds: 600, derate_count: 0, derate_seconds: 0, ...extra,
});
const span = (month: string, first: number, last: number, value: (i: number) => number) =>
  Array.from({ length: last - first + 1 }, (_, i) => row(`${month}-${String(first + i).padStart(2, "0")}`, value(i)));
const STOPS: [string, string, string, string] = ["#5b8def", "#3ccfc0", "#f5d33d", "#f5973d"];

const rows = [
  ...span("2026-05", 18, 31, () => 14.5),
  ...span("2026-06", 1, 30, () => 13.8),
  ...span("2026-09", 1, 30, (i) => (i === 19 ? 0.9 : 15.6)),
  ...span("2026-10", 1, 31, () => 17.2),
  ...span("2026-11", 1, 30, () => 15.2),
  ...span("2026-12", 1, 9, () => 17.8),
];
const build = (today = "2026-12-10") =>
  buildYear({ year: "2026", rows, today, capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: null, earliestDate: "2026-05-18", liveLifetimeKwh: null });

test("years are counted and routed", () => {
  expect(addYears("2026", -1)).toBe("2025");
  expect(monthsOf("2026")).toHaveLength(12);
  expect(parseRoute("#/year")).toEqual({ name: "year", year: null });
  expect(parseRoute("#/year/2025")).toEqual({ name: "year", year: "2025" });
  expect(parseRoute("#/year/abc")).toEqual({ name: "year", year: null });
  expect(hrefOf({ name: "year", year: "2025" })).toBe("#/year/2025");
  expect(hrefOf({ name: "year", year: null })).toBe("#/year");
});

test("totals, months and records", () => {
  const model = build();
  const total = rows.reduce((sum, r) => sum + (r.yield_kwh as number), 0);
  expect(model.total).toBeCloseTo(total, 6);
  expect(model.recorded).toBe(rows.length);
  expect(model.firstDate).toBe("2026-05-18");
  expect(model.months[0].state).toBe("none");
  expect(model.months[4].state).toBe("partial");
  expect(model.months[5].state).toBe("full");
  expect(model.months[11].state).toBe("current");
  expect(model.lowest).toEqual({ date: "2026-09-20", kwh: 0.9 });
  expect(model.bestMonth?.month).toBe("2026-10");
  expect(model.specificYield).toBeCloseTo(total / 3.6, 6);
});

test("the current month can beat the best, and the year gets an end", () => {
  const model = build();
  const dec = model.months[11];
  expect(dec.projected).toBeCloseTo(17.8 * 31, 4);
  expect(model.onTrack?.month).toBe("2026-12");
  expect(model.yearEnd).toBeCloseTo(model.total - dec.total + 17.8 * 31, 4);
  expect(heroPill(model)?.text).toBe("December is on track to be the best month");
  expect(model.rate[0].month).toBe("2026-12");
  expect(rateNote(model)).toBe("Evens out month length. December has the best daily rate.");
});

test("a finished year has no projection", () => {
  const model = buildYear({ year: "2026", rows, today: "2027-02-01", capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: null, earliestDate: "2026-05-18", liveLifetimeKwh: null });
  expect(model.yearEnd).toBeNull();
  expect(model.onTrack).toBeNull();
  expect(model.months[11].state).toBe("partial");
  expect(heroPill(model)?.text).toBe("October was the best month");
});

test("tiles and insights read from the figures", () => {
  const model = build();
  const tiles = yearTiles(model, { unit: "kWh", decimals: 1, limitW: 3000, timezone: "UTC", co2KgPerKwh: 0.71, perKwp: true });
  expect(tiles.map((tile) => tile.key)).toEqual(["best", "lowest", "bestMonth", "peak", "limit", "derate", "specific", "co2"]);
  expect(tiles.find((tile) => tile.key === "bestMonth")?.lead[0]).toMatch(/^October · Dec on track for \d+$/);
  const insights = yearInsights(model, { decimals: 1, unit: "kWh" });
  expect(insights.length).toBeGreaterThan(1);
  expect(insights[0].title).toBe("December could be the best month");
  expect(insights.some((item) => item.title === "One washout")).toBe(true);
});

test("the charts draw at every size without broken numbers", () => {
  const model = build();
  for (const [width, k] of [[1100, 1], [330, 1], [2400, 2]] as const) {
    const monthly = renderMonthly({ width, k, model, stops: STOPS, unit: "kWh" });
    const perDay = renderPerDay({ width, k, model, unit: "kWh" });
    const range = renderYearRange({ width, k, model, stops: STOPS, unit: "kWh" });
    for (const svg of [monthly, perDay, range]) {
      expect(svg).not.toContain("NaN");
      expect(svg).not.toContain("undefined");
      expect(svg.startsWith("<svg")).toBe(true);
    }
    expect(monthly.match(/data-month=/g)).toHaveLength(12);
    expect(range.match(/<circle/g)).toHaveLength(model.completed);
  }
  const none = buildYear({ year: "2025", rows: [], today: "2026-12-10", capacity: { kw: 3 }, co2KgPerKwh: 0.7, projection: null, earliestDate: null, liveLifetimeKwh: null });
  expect(none.recorded).toBe(0);
  expect(renderMonthly({ width: 900, k: 1, model: none, stops: STOPS, unit: "kWh" })).not.toContain("NaN");
  expect(renderPerDay({ width: 900, k: 1, model: none, unit: "kWh" })).not.toContain("NaN");
  expect(renderYearRange({ width: 900, k: 1, model: none, stops: STOPS, unit: "kWh" })).not.toContain("NaN");
});
