import { expect, test } from "vitest";
import type { DaySummary } from "./api/bindings";
import { renderCumulative, renderDaily, renderRange, rampAt, axisMax } from "./charts/month";
import { addMonths, clampMonth, daysIn, datesOf, dayMonth, monthTitle, weekdayOf } from "./month/calendar";
import { buildMonth, cumulative, insightsFor } from "./month/model";
import { tilesFor, valueParts } from "./month/tiles";
import { hrefOf, parseRoute } from "./lib/route";
import { summarySentence } from "./views/month";

const row = (date: string, kwh: number | null, extra: Partial<DaySummary> = {}): DaySummary => ({
  date, samples: kwh === null ? 0 : 100, yield_kwh: kwh, peak_power_w: kwh === null ? null : 3000 + kwh, peak_at: 1_700_000_000,
  producing_from: null, producing_until: null, lifetime_kwh: null, fault_readings: 0, limit_seconds: 600, derate_count: 0, derate_seconds: 0, ...extra,
});
const days = (month: string, values: number[], extra: (i: number) => Partial<DaySummary> = () => ({})) => values.map((v, i) => row(`${month}-${String(i + 1).padStart(2, "0")}`, v, extra(i)));
const STOPS: [string, string, string, string] = ["#5b8def", "#3ccfc0", "#f5d33d", "#f5973d"];
const opts = { unit: "kWh", decimals: 1, limitW: 3300, timezone: "UTC", co2KgPerKwh: 0.71, perKwp: true };

const dec = days("2026-12", [18.7, 10.7, 19.1, 17.1, 18.8, 17.8, 20.1, 18.0, 19.9]);
const nov = days("2026-11", Array.from({ length: 30 }, (_, i) => 15.2 + (i % 3) * 0.1));
const build = (today = "2026-12-10", projection = null as never) =>
  buildMonth({ month: "2026-12", rows: dec, previousMonth: "2026-11", previousRows: nov, today, capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection });

test("months are counted, named and clamped", () => {
  expect(addMonths("2026-12", 1)).toBe("2027-01");
  expect(addMonths("2026-01", -1)).toBe("2025-12");
  expect(daysIn("2028-02")).toBe(29);
  expect(datesOf("2026-02")).toHaveLength(28);
  expect(monthTitle("2026-12")).toBe("December 2026");
  expect(dayMonth("2026-12-07")).toBe("7 Dec");
  expect(weekdayOf("2026-12-01")).toBe(2);
  expect(clampMonth("2024-03", "2025-12", "2026-12")).toBe("2025-12");
});

test("routes read from the hash", () => {
  expect(parseRoute("")).toEqual({ name: "home" });
  expect(parseRoute("#/month")).toEqual({ name: "month", month: null });
  expect(parseRoute("#/month/2026-11")).toEqual({ name: "month", month: "2026-11" });
  expect(parseRoute("#/month/nonsense")).toEqual({ name: "month", month: null });
  expect(hrefOf({ name: "month", month: "2026-11" })).toBe("#/month/2026-11");
});

test("the month's totals and records come from the finished days; today is kept apart", () => {
  const model = build("2026-12-10");
  expect(model.total).toBeCloseTo(160.2, 1);
  expect(model.completed).toBe(9);
  expect(model.best).toEqual({ date: "2026-12-07", kwh: 20.1 });
  expect(model.lowest).toEqual({ date: "2026-12-02", kwh: 10.7 });
  expect(model.average).toBeCloseTo(17.8, 1);
  expect(model.versusPrevious).toBeGreaterThan(10);
  expect(model.peak?.date).toBe("2026-12-07");
  expect(model.limitSeconds).toBe(5400);
  expect(model.derateCount).toBe(0);
  expect(model.elapsed).toBe(10);
  expect(model.cells.filter((cell) => cell.state === "future")).toHaveLength(21);
  expect(model.cells[9].state).toBe("missing");
});

test("today's partial day counts toward the total but not the average or records", () => {
  const rows = [...dec, row("2026-12-10", 3)];
  const model = buildMonth({ month: "2026-12", rows, previousMonth: "2026-11", previousRows: nov, today: "2026-12-10", capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: { state: "on_pace", expected_kwh: 17, low_kwh: 16, high_kwh: 18, based_on_days: 9 } });
  expect(model.total).toBeCloseTo(163.2, 1);
  expect(model.completed).toBe(9);
  expect(model.lowest?.kwh).toBe(10.7);
  expect(model.forecast?.todayExpected).toBe(17);
  expect(model.cells[9].state).toBe("today");
});

test("the forecast holds the average and widens with the days left", () => {
  const model = build("2026-12-10");
  const forecast = model.forecast!;
  expect(forecast.daysAfter).toBe(21);
  expect(forecast.expected).toBeCloseTo(160.2 + 17.8 * 22, 0);
  expect(forecast.low).toBeLessThan(forecast.expected);
  expect(forecast.high).toBeGreaterThan(forecast.expected);
  expect(build("2027-01-05").forecast).toBeNull();
  const past = buildMonth({ month: "2026-11", rows: nov, previousMonth: "2026-10", previousRows: [], today: "2026-12-10", capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: null });
  expect(past.forecast).toBeNull();
  expect(past.elapsed).toBe(30);
  expect(past.isCurrent).toBe(false);
});

test("a running total stops at the last day with readings", () => {
  expect(cumulative(build().cells).length).toBe(9);
  expect(cumulative(build().cells)[8]).toBeCloseTo(160.2, 1);
});

test("tiles say what happened, and leave out what did not", () => {
  const tiles = tilesFor(build(), opts);
  const byKey = Object.fromEntries(tiles.map((tile) => [tile.key, tile]));
  expect(byKey.best.value).toBe("20.1 kWh");
  expect(byKey.best.details[0]).toContain("7 Dec");
  expect(byKey.lowest.details[0]).toContain("40% under");
  expect(byKey.peak.details).toHaveLength(1);
  expect(tilesFor(build(), { ...opts, limitW: 3000 }).find((tile) => tile.key === "peak")!.details.join(" ")).toContain("20 W above the 3.00 kW limit marker");
  expect(byKey.limit.value).toBe("1\u00a0h\u00a030\u00a0min");
  expect(byKey.derate.details[0]).toBe("All 9 days clear");
  expect(byKey.specific.value).toContain("kWh/kWp");
  expect(byKey.co2.wide).toBe(true);
  const none = buildMonth({ month: "2026-12", rows: [], previousMonth: "2026-11", previousRows: [], today: "2026-12-10", capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: null });
  expect(tilesFor(none, opts)).toEqual([]);
  expect(valueParts("1 h 10 min").map((part) => part.text)).toEqual(["1", " h ", "10", " min"]);
  expect(valueParts("3,454 W")[0]).toEqual({ text: "3,454", unit: false });
});

test("insights name the weak day, the steady days and the comparison", () => {
  const titles = insightsFor(build(), { limitW: 3300, ratingW: 3000, decimals: 1, unit: "kWh" }).map((item) => item.title);
  expect(titles).toContain("2 Dec was the weak spot");
  expect(titles).toContain("On course to beat November");
  expect(titles.length).toBeLessThanOrEqual(4);
  const faulty = buildMonth({ month: "2026-12", rows: days("2026-12", [18, 18, 18], (i) => (i === 1 ? { fault_readings: 4 } : {})), previousMonth: "2026-11", previousRows: [], today: "2026-12-10", capacity: { kw: 3 }, co2KgPerKwh: 0.7, projection: null });
  expect(insightsFor(faulty, { limitW: 0, ratingW: 0, decimals: 1, unit: "kWh" })[0].title).toBe("A fault on 2 Dec");
});

test("the summary wording follows whether the month is under way", () => {
  const text = summarySentence(build(), "kWh");
  expect(text.caption).toBe("Generated so far");
  expect(text.comparison).toMatch(/^\d+% per day vs November$/);
  expect(text.dayLine).toBe("Day 10 of 31");
  expect(text.togoLine).toBe("21 days to go");
  const past = summarySentence(buildMonth({ month: "2026-11", rows: nov, previousMonth: "2026-10", previousRows: [], today: "2026-12-10", capacity: { kw: 3 }, co2KgPerKwh: 0.7, projection: null }), "kWh");
  expect(past.caption).toBe("Generated");
  expect(past.dayLine).toBe("30 of 30 days recorded");
});

test("the charts draw at every size without broken numbers", () => {
  expect(rampAt(STOPS, 0)).toBe("rgb(91,141,239)");
  expect(rampAt(STOPS, 1)).toBe("rgb(245,151,61)");
  expect(axisMax(24, 5)).toEqual({ step: 5, top: 25 });
  for (const [width, k] of [[1100, 1], [330, 1], [2400, 2]] as const) {
    const model = build();
    for (const svg of [renderDaily({ width, k, model, stops: STOPS, unit: "kWh", decimals: 1 }), renderCumulative({ width, k, model, unit: "kWh" }), renderRange({ width, k, model, stops: STOPS, unit: "kWh" })]) {
      expect(svg).not.toContain("NaN");
      expect(svg).not.toContain("undefined");
      expect(svg.startsWith("<svg")).toBe(true);
    }
    const daily = renderDaily({ width, k, model, stops: STOPS, unit: "kWh", decimals: 1 });
    expect(daily.match(/class="m-bar"/g)).toHaveLength(9);
    expect(daily).toContain("Best");
  }
  const past = buildMonth({ month: "2026-11", rows: nov, previousMonth: "2026-10", previousRows: [], today: "2026-12-10", capacity: { kw: 3 }, co2KgPerKwh: 0.7, projection: null });
  expect(renderCumulative({ width: 900, k: 1, model: past, unit: "kWh" })).not.toContain("NaN");
  expect(renderRange({ width: 900, k: 1, model: past, stops: STOPS, unit: "kWh" })).not.toContain("NaN");
});

test("the range axis fits the data instead of starting at zero", async () => {
  const { fitAxis } = await import("./charts/month");
  const fit = fitAxis(15.2, 20.1, 5);
  expect(fit.lo).toBeGreaterThan(10);
  expect(fit.hi).toBeGreaterThanOrEqual(20.1);
  expect(fit.hi - fit.lo).toBeLessThan(12);
  // One value still gets a range, and energy never goes below zero.
  const one = fitAxis(18, 18, 5);
  expect(one.hi).toBeGreaterThan(one.lo);
  expect(fitAxis(0.4, 2, 5).lo).toBe(0);
});
