import { expect, test } from "vitest";
import type { DaySummary, Weather } from "./api/bindings";
import { renderPerformance, renderRing, renderWaterfall } from "./charts/health";
import { buildHealth, cleaningAdvice, headline, summariseWeather, unitValue, windowDates, type DayWeather } from "./health/model";
import { hrefOf, parseRoute } from "./lib/route";
import { sanitiseApp, DEFAULT_APP } from "./settings/app";
import { rowsHtml } from "./views/health";

const TODAY = "2026-12-13";
const dates = windowDates(TODAY);
const row = (date: string, kwh: number | null, extra: Partial<DaySummary> = {}): DaySummary => ({
  date, samples: kwh === null ? 0 : 17000, yield_kwh: kwh, peak_power_w: 3000, peak_at: 1, producing_from: null, producing_until: null, lifetime_kwh: null,
  fault_readings: 0, limit_seconds: 0, derate_count: 0, derate_seconds: 0, ...extra,
});
const wx = (potentialKwh: number, rainMm = 0): DayWeather => ({ potentialKwh, tempLoss: 0.07, meanTempC: 30, rainMm, hours: [] });
const hourly = (): Weather => ({
  hours: Array.from({ length: 24 }, (_, h) => ({ valid_at: 1_700_000_000 + h * 3600, shortwave_radiation_w_m2: h >= 6 && h <= 18 ? 800 : 0, temperature_c: 30, precipitation_mm: h === 3 ? 6 : 0 })),
}) as unknown as Weather;

/** A month where the ratio is 0.9, dips with dust, and the figures are easy to check. */
function input(made: (index: number) => number, extra: Partial<Parameters<typeof buildHealth>[0]> = {}) {
  const finished = dates.slice(0, -1);
  return {
    today: TODAY,
    rows: finished.map((date, index) => row(date, made(index))),
    weather: new Map(dates.map((date) => [date, wx(25)] as const)),
    intervalSeconds: 5,
    earliest: dates[0],
    cleaned: null,
    nowTs: 0,
    todayProjected: null,
    ...extra,
  };
}

test("weather is summarised into potential and temperature loss", () => {
  const summary = summariseWeather(hourly(), 3.6);
  expect(summary).not.toBeNull();
  expect(summary!.potentialKwh).toBeGreaterThan(10);
  expect(summary!.tempLoss).toBeGreaterThan(0);
  expect(summary!.rainMm).toBeCloseTo(6);
  expect(summariseWeather(null, 3.6)).toBeNull();
  expect(summariseWeather(hourly(), 0)).toBeNull();
});

test("a steady array scores well and a dusty one is nudged", () => {
  const clean = buildHealth(input(() => 25 * 0.93 * 0.9));
  expect(clean.comparedDays).toBeGreaterThanOrEqual(25);
  expect(clean.recent!).toBeCloseTo(0.9, 1);
  expect(clean.grade).toBe("good");
  expect(clean.soilingPts).toBeLessThan(2);
  // Output slides for the last two weeks with no rain.
  const dusty = buildHealth(input((i) => (i < 12 ? 25 * 0.93 * 0.9 : 25 * 0.93 * (0.9 - (i - 11) * 0.008))));
  expect(dusty.soilingPts).toBeGreaterThan(2);
  expect(dusty.score!).toBeLessThan(clean.score!);
  expect(headline(dusty)).toMatch(/\S/);
});

test("with too little to compare it waits instead of guessing", () => {
  const model = buildHealth({ ...input(() => 20), rows: [row(dates[10], 20)], earliest: dates[10] });
  expect(model.grade).toBe("waiting");
  expect(model.score).toBeNull();
  expect(cleaningAdvice({ model, today: TODAY, cleaned: null, snoozeUntil: null, value: 6, dryDays: null, rainOn: null }).state).toBe("waiting");
});

test("faults and coverage pull the score down", () => {
  const faulty = buildHealth({ ...input(() => 25 * 0.93 * 0.9), rows: dates.slice(0, -1).map((date, i) => row(date, 25 * 0.93 * 0.9, { fault_readings: i % 5 === 0 ? 20 : 0 })) });
  expect(faulty.faultCount).toBeGreaterThan(0);
  expect(faulty.score!).toBeLessThan(buildHealth(input(() => 25 * 0.93 * 0.9)).score!);
});

test("cleaning advice follows the soiling, the snooze and the forecast", () => {
  const dusty = buildHealth(input((i) => (i < 12 ? 25 * 0.93 * 0.9 : 25 * 0.93 * (0.9 - (i - 11) * 0.008))));
  const base = { model: dusty, today: TODAY, cleaned: "2026-11-01", snoozeUntil: null, value: 6, dryDays: 5, rainOn: null };
  const suggested = cleaningAdvice(base);
  expect(suggested.state).toBe("suggested");
  expect(suggested.lastCleaned).toBe("42 days ago");
  expect(suggested.gain).toMatch(/kWh a day/);
  expect(cleaningAdvice({ ...base, snoozeUntil: "2026-12-20" }).state).toBe("snoozed");
  expect(cleaningAdvice({ ...base, cleaned: TODAY }).lastCleaned).toBe("Today");
});

test("the value of a unit comes from the tariff", () => {
  const slabs = [{ upTo: 100, rate: 0 }, { upTo: 400, rate: 4.5 }, { upTo: null, rate: 6 }];
  expect(unitValue({ tariff: "flat", flatRate: 6.5, slabs, cycleMonths: 1 })).toBe(6.5);
  expect(unitValue({ tariff: "slabs", flatRate: 0, slabs, cycleMonths: 1 })).toBe(4.5);
  expect(unitValue({ tariff: "slabs", flatRate: 0, slabs, cycleMonths: 2 })).toBe(4.5);
});

test("the five rows are drawn with their tone", () => {
  const html = rowsHtml(buildHealth(input(() => 25 * 0.93 * 0.9)));
  for (const key of ["pr", "temp", "soiling", "coverage", "faults"]) expect(html).toContain(`data-row="${key}"`);
  expect(html).not.toMatch(/NaN|undefined/);
});

test("the health route round-trips", () => {
  expect(parseRoute("#/health")).toEqual({ name: "health" });
  expect(hrefOf({ name: "health" })).toBe("#/health");
});

test("the snooze date is sanitised", () => {
  expect(sanitiseApp({ snoozeUntil: "2026-12-20" }).snoozeUntil).toBe("2026-12-20");
  expect(sanitiseApp({ snoozeUntil: "soon" }).snoozeUntil).toBeNull();
  expect(DEFAULT_APP.snoozeUntil).toBeNull();
});

test("charts are well formed at every width and with no data", () => {
  const model = buildHealth(input((i) => 20 + (i % 4)));
  const split = { potential: 25, temperature: 1.9, soiling: 0.2, wiring: 3.4, generated: 19.6 };
  for (const [width, k] of [[330, 1], [1100, 1], [2400, 2]] as const) {
    const out = [
      renderPerformance({ width, k, points: model.series, band: model.band, event: { date: dates[10], kind: "rain" }, today: TODAY }),
      renderPerformance({ width, k, points: [], band: null, event: null, today: TODAY }),
      renderWaterfall(width, k, split),
    ];
    for (const svg of out) {
      expect(svg.startsWith("<svg")).toBe(true);
      expect(svg).toContain("viewBox");
      expect(svg).not.toMatch(/NaN|undefined/);
    }
  }
  expect(renderRing(null, "idle")).not.toMatch(/NaN|undefined/);
  const hit = renderPerformance({ width: 1100, k: 1, points: model.series, band: null, event: null, today: TODAY });
  expect(hit).toContain('data-date="');
  expect(hit).toContain('role="link"');
  expect(hit).toContain('tabindex="0"');
});

test("a period's daily figures become CSV", async () => {
  const { periodCsv } = await import("./views/footer");
  const text = periodCsv([row("2026-12-01", 18.2, { peak_power_w: 3100 }), row("2026-12-02", null)]);
  const lines = text.trim().split("\n");
  expect(lines[0].startsWith("date,yield_kwh,peak_power_w")).toBe(true);
  expect(lines[1].startsWith("2026-12-01,18.2,3100,")).toBe(true);
  expect(lines[2]).toMatch(/^2026-12-02,,/);
  expect(text).not.toMatch(/null|undefined|NaN/);
});
