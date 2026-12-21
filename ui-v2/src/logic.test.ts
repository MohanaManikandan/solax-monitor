import { expect, test } from "vitest";
import type { Day, Metric, Reading } from "./api/bindings";
import { hourTicks } from "./charts/axis";
import { renderCompanion } from "./charts/companion";
import { renderPower } from "./charts/power";
import { gapThreshold, nearest, niceStep, runs, thin, ticks } from "./charts/scale";
import { bytes, clamp, dayLabel, duration, esc, localDate, num } from "./format";
import { addDays, daysBetween } from "./periods";
import { appendReading, medianProfile } from "./store";
import { companionGroups, seriesFor, timeWindow } from "./views/chart-card";
import { compass, expectedKw, humidityLabel, pickHour, sunshineSeconds, uvLevel, windLabel } from "./views/conditions";
import { ago, linkState } from "./views/header";
import { faultPills, healthChip, meterCaption, paceText, statusTitle } from "./views/hero";
import { co2Tonnes } from "./views/lifetime";

test("numbers, dates and durations read the way the page shows them", () => {
  expect(num(3064)).toBe("3,064");
  expect(num(null)).toBe("–");
  expect(num(8.94, 1)).toBe("8.9");
  expect(dayLabel("2026-12-09")).toBe("Wed 9 Dec 2026");
  expect(dayLabel("2026-12-09", false)).toBe("Wed 9 Dec");
  expect(duration(5 * 3600 + 55 * 60)).toBe("5 h 55 min");
  expect(duration(9 * 3600)).toBe("9 h");
  expect(bytes(193.4 * 1024 * 1024)).toBe("193.4 MB");
  expect(clamp(5, 0, 3)).toBe(3);
  expect(esc(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
  expect(localDate(Date.UTC(2026, 11, 9, 20, 0) / 1000, "Asia/Kolkata")).toBe("2026-12-10");
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(daysBetween("2026-12-01", "2026-12-09")).toBe(8);
});

test("gridlines land on round numbers", () => {
  expect(niceStep(3500, 4)).toBe(1000);
  expect(niceStep(240, 3)).toBe(100);
  expect(ticks(0, 3500, 1000)).toEqual([0, 1000, 2000, 3000]);
});

test("a line breaks at a gap and at a missing reading, and thinning keeps the peak", () => {
  const ts = [0, 5, 10, 600, 605, 610];
  const values: Array<number | null> = [1, 2, 3, 4, null, 6];
  const out = runs(ts, values, 0, 1000, 30);
  expect(out).toEqual([[[0, 1], [5, 2], [10, 3]], [[600, 4]], [[610, 6]]]);
  const run: Array<[number, number]> = Array.from({ length: 1000 }, (_, index) => [index, index === 500 ? 99 : 1]);
  const thinned = thin(run, 0, 1000, 20);
  expect(thinned.length).toBeLessThan(100);
  expect(Math.max(...thinned.map((point) => point[1]))).toBe(99);
  expect(gapThreshold([0, 5, 10, 15], 5, null)).toBe(60);
  expect(gapThreshold([0, 300, 600], 5, null)).toBe(900);
  expect(nearest([10, 20, 30], 24)).toBe(1);
  expect(nearest([], 5)).toBe(-1);
});

test("hour ticks thin out as the plot narrows", () => {
  const from = Date.UTC(2026, 11, 9) / 1000;
  const wide = hourTicks(from, from + 6 * 3600, from + 18 * 3600, 1200, 1, "UTC");
  const narrow = hourTicks(from, from + 6 * 3600, from + 18 * 3600, 240, 1, "UTC");
  expect(wide.length).toBe(13);
  expect(wide[0].label).toBe("06:00");
  expect(narrow.length).toBeLessThan(wide.length);
  expect(narrow[0].label).toHaveLength(2);
});

test("the typical day is the median of days, and needs enough of them", () => {
  const day = (watts: number): { from: number; ts: number[]; values: number[] } => ({ from: 0, ts: [100, 400], values: [watts, watts * 2] });
  const profile = medianProfile([day(100), day(300), day(200)], 300, 3);
  expect(profile?.watts).toEqual([200, 400]);
  expect(medianProfile([day(100), day(300)], 300, 3)).toBeNull();
});

test("a live reading extends the day once", () => {
  const day = { ts: [1], series: { pv_power: [10] as Array<number | null> }, count: 1 } as unknown as Day;
  const reading = { ts: 2, values: { pv_power: 20 }, device: { ver: null, inverter_type: null }, health: { run_mode: null, severity: "ok", fault: null } } as unknown as Reading;
  expect(appendReading(day, reading)).toBe(true);
  expect(appendReading(day, reading)).toBe(false);
  expect(day.ts).toEqual([1, 2]);
  expect(day.series.pv_power).toEqual([10, 20]);
  expect(day.count).toBe(2);
});

test("the status pill tells live, stale, asleep and reconnecting apart", () => {
  const base = { link: "live" as const, sleeping: false, resumesAt: null, ageSeconds: 3, intervalSeconds: 5, timezone: "UTC" };
  expect(linkState(base)).toEqual({ kind: "ok", text: "Live · 3 s ago" });
  expect(linkState({ ...base, ageSeconds: 600 })).toEqual({ kind: "warn", text: "Stale · 10 min ago" });
  expect(linkState({ ...base, sleeping: true, resumesAt: Date.UTC(2026, 11, 9, 6, 0) / 1000 }).text).toBe("Asleep · resumes 06:00");
  expect(linkState({ ...base, link: "troubled" }).kind).toBe("bad");
  expect(linkState({ ...base, ageSeconds: null }).text).toBe("Connecting");
  expect(ago(7200)).toBe("2 h");
});

test("the meter and projection say the right words", () => {
  expect(meterCaption(0, 3300, 37)).toBe("Connecting to the grid in 37 s");
  expect(meterCaption(20, 3300, 0)).toBe("Idle");
  expect(meterCaption(3064, 3300, null)).toBe("93% of limit");
  expect(meterCaption(3250, 3300, 0)).toBe("At the inverter's limit");
  expect(paceText({ state: "on_pace", expected_kwh: 18.8, low_kwh: 18.3, high_kwh: 20, based_on_days: 14 }, 1, "kWh")).toEqual({
    label: "On pace for",
    value: "≈ 18.8",
    detail: "likely 18.3 – 20.0 kWh by sunset",
  });
  expect(paceText({ state: "too_early", from: "07:00" }, 1, "kWh").value).toBeNull();
  expect(paceText({ state: "finished", yield_kwh: 20.1 }, 1, "kWh").label).toBe("Finished at");
  expect(co2Tonnes(3152.2, 0.71)).toBe("≈ 2.24 t");
});

test("the health chip tooltip formats fault codes instead of stringifying the fault object", () => {
  expect(statusTitle("ok", null)).toBe("Healthy means the inverter reports no fault or warning codes.");
  expect(statusTitle("bad", null)).toBe("The inverter reports a fault.");
  expect(statusTitle("bad", { codes: [] })).toBe("The inverter reports a fault.");
  expect(
    statusTitle("bad", {
      codes: [
        { code: "1", label: "Grid Lost Fault" },
        { code: "2", label: "Grid Volt Fault" },
        { code: "3", label: "Grid Frequency Fault" },
      ],
    }),
  ).toBe("The inverter reports a fault. Grid Lost Fault, Grid Volt Fault, Grid Frequency Fault.");
  expect(statusTitle("warn", { codes: [{ code: "2", label: "Grid Volt Fault" }] })).toBe(
    "The inverter reports a warning. Grid Volt Fault.",
  );
  expect(statusTitle("bad", { codes: [{ code: "99", label: "" }] })).toBe("The inverter reports a fault. 99.");
});

test("fault pills shorten labels, keep code descriptions in tooltips, and raise normal-mode errors", () => {
  expect(faultPills(null)).toEqual([]);
  expect(
    faultPills({
      codes: [
        { code: "1", label: "Grid Lost Fault" },
        { code: "2", label: "Grid Volt Fault" },
        { code: "3", label: "Grid Frequency Fault" },
        { code: "42", label: "Fault code 42" },
        { code: "99", label: "" },
        { code: "", label: "Unspecified fault" },
        { code: " ", label: " " },
      ],
    }),
  ).toEqual([
    { label: "Grid Lost", code: "1", title: "Code 1: Grid Lost Fault" },
    { label: "Grid Volt", code: "2", title: "Code 2: Grid Volt Fault" },
    { label: "Grid Frequency", code: "3", title: "Code 3: Grid Frequency Fault" },
    { label: "Fault code 42", code: "42", title: "Fault code 42" },
    { label: "99", code: "99", title: "99" },
    { label: "Unspecified", code: "Unspecified", title: "Unspecified fault" },
  ]);

  expect(healthChip({ run_mode: "Normal", severity: "ok", fault: null })).toEqual({
    kind: "ok",
    text: "Healthy · Normal mode",
    title: "Healthy means the inverter reports no fault or warning codes.",
    pills: [],
  });
  expect(
    healthChip({
      run_mode: "Normal",
      severity: "ok",
      fault: { codes: [{ code: "1", label: "Grid Lost Fault" }] },
    }),
  ).toEqual({
    kind: "warn",
    text: "Error reported",
    title: "The inverter reports a warning. Grid Lost Fault.",
    pills: [{ label: "Grid Lost", code: "1", title: "Code 1: Grid Lost Fault" }],
  });
  expect(
    healthChip({
      run_mode: "Fault",
      severity: "fault",
      fault: {
        codes: [
          { code: "1", label: "Grid Lost Fault" },
          { code: "2", label: "Grid Volt Fault" },
        ],
      },
    }),
  ).toEqual({
    kind: "bad",
    text: "Fault",
    title: "The inverter reports a fault. Grid Lost Fault, Grid Volt Fault.",
    pills: [
      { label: "Grid Lost", code: "1", title: "Code 1: Grid Lost Fault" },
      { label: "Grid Volt", code: "2", title: "Code 2: Grid Volt Fault" },
    ],
  });
});

test("conditions are named and measured sensibly", () => {
  expect(windLabel(12)).toBe("Gentle breeze");
  expect(windLabel(0)).toBe("Calm");
  expect(windLabel(120)).toBe("Gale");
  expect(compass(45)).toBe("NE");
  expect(compass(-45)).toBe("NW");
  expect(uvLevel(8)).toBe("Very high");
  expect(humidityLabel(39)).toBe("Dry air");
  expect(expectedKw(3.665, 861)).toBeCloseTo(3.155, 2);
  const hours = [0, 1, 2].map((index) => ({ valid_at: index * 3600, direct_radiation_w_m2: index === 1 ? 500 : 50, shortwave_radiation_w_m2: index === 2 ? 800 : 100 }));
  expect(sunshineSeconds(hours as never)).toBe(3600);
  expect(pickHour(hours as never, 4000, true)?.valid_at).toBe(3600);
  expect(pickHour(hours as never, 4000, false)?.valid_at).toBe(7200);
  expect(pickHour([], 0, true)).toBeNull();
});

test("the charts' window runs sunrise to sunset, or to the latest reading", () => {
  const input = { dayFrom: 0, sunrise: 6 * 3600, sunset: 18 * 3600, firstProducing: 6.5 * 3600, lastProducing: 12 * 3600, lastTs: 12.5 * 3600, isToday: true, view: "full" as const, nowSeconds: 12.5 * 3600 };
  expect(timeWindow(input)).toEqual([6 * 3600, 18 * 3600]);
  const [start, end] = timeWindow({ ...input, view: "sofar" });
  expect(start).toBe(6 * 3600);
  expect(end).toBeGreaterThan(12.5 * 3600);
  expect(end).toBeLessThan(14 * 3600);
  // Output outside the daylight widens the window.
  expect(timeWindow({ ...input, firstProducing: 5.5 * 3600 })[0]).toBe(5.5 * 3600);
});

const metric = (key: string, section: string, chart: string | null, label = key): Metric =>
  ({ key, label, unit: "V", section, slots: {}, scale: 1, decimals: 1, chart: chart ? { name: chart, hidden: false } : null, peak: null, feature: null, summary: null, note: null }) as Metric;

test("the second chart's choices come from the registry", () => {
  const metrics = [metric("pv_power", "solar", "power"), metric("pv_volts", "solar", "voltage"), metric("ac_volts", "grid", "voltage"), metric("t1", "inverter", "temperature", "Temperature"), metric("t2", "inverter", "temperature", "Second")];
  const groups = companionGroups(metrics, "power");
  expect(groups.map((group) => group.name)).toEqual(["voltage", "temperature"]);
  const day = { series: { pv_volts: [1], ac_volts: [2], t1: [3], t2: [4] } } as unknown as Day;
  expect(seriesFor(groups[0].metrics, day).map((series) => series.label)).toEqual(["Solar", "Grid"]);
  expect(seriesFor(groups[1].metrics, day).map((series) => series.label)).toEqual(["Temperature", "Second"]);
});

test("the power chart draws the peak, the limit and the latest reading, at any scale", () => {
  const ts = Array.from({ length: 49 }, (_, index) => 6 * 3600 + index * 900);
  const watts = ts.map((stamp) => Math.round(3200 * Math.sin(((stamp - 6 * 3600) / (12 * 3600)) * Math.PI)));
  const base = {
    ts, watts, gapSeconds: 60, dayFrom: 0, tMin: 6 * 3600, tMax: 18 * 3600, limitW: 3300, timezone: "UTC",
    now: { ts: ts[24], w: watts[24] }, sunrise: 6 * 3600, sunset: 18 * 3600, median: null, weather: [], atLimit: [], derating: [], empty: null, dayName: "today",
  };
  for (const [width, k] of [[1300, 1], [340, 1], [2800, 2]] as const) {
    const view = renderPower({ ...base, width, k });
    expect(view.peak?.w).toBeGreaterThan(3100);
    expect(view.svg).toContain("Peak 3,2");
    expect(view.svg).toContain("Limit 3.30 kW");
    expect(view.svg).toContain("Now ·");
    expect(view.svg).toContain(`viewBox="0 0 ${width} `);
    expect(view.svg).not.toContain("NaN");
    expect(view.frame.right).toBeLessThan(width);
  }
  // A narrow chart leaves the sunrise words out so nothing collides with the peak label.
  expect(renderPower({ ...base, width: 340, k: 1 }).svg).not.toContain("Sunrise 06:00");
  expect(renderPower({ ...base, width: 1300, k: 1 }).svg).toContain("Sunrise 06:00");
  const empty = renderPower({ ...base, ts: [], watts: [], now: null, width: 800, k: 1, empty: "Waiting for sunrise at 06:00" });
  expect(empty.svg).toContain("Waiting for sunrise at 06:00");
  expect(empty.peak).toBeNull();
});

test("the second chart shares the power chart's frame and keeps its labels apart", () => {
  const ts = [6 * 3600, 12 * 3600, 17 * 3600];
  const power = renderPower({
    width: 900, k: 1, ts, watts: [0, 2000, 0], gapSeconds: 99999, dayFrom: 0, tMin: 6 * 3600, tMax: 18 * 3600, limitW: 3300, timezone: "UTC",
    now: null, sunrise: null, sunset: null, median: null, weather: [], atLimit: [], derating: [], empty: null, dayName: "today",
  });
  const series = [
    { key: "a", label: "Solar", colour: "red", unit: "V", decimals: 1, values: [200, 210, 209] },
    { key: "b", label: "Grid", colour: "blue", unit: "V", decimals: 1, values: [236, 236, 236] },
  ];
  const view = renderCompanion({ width: 900, k: 1, frame: power.frame, ts, gapSeconds: 99999, dayFrom: 0, timezone: "UTC", series, title: "Voltage", live: true });
  expect(view.svg).toContain("Solar 209.0 V");
  expect(view.svg).toContain("Grid 236.0 V");
  expect(view.svg).toContain("Now · 209.0 V");
  expect(view.svg).toContain("210.0 V · 12:00");
  expect(view.svg).not.toContain("NaN");
  expect(renderCompanion({ width: 900, k: 1, frame: power.frame, ts: [], gapSeconds: 60, dayFrom: 0, timezone: "UTC", series, title: "Voltage", live: true }).svg).toContain("No readings");
});

test("the so-far power chart scales to the highest reading, not to the limit", async () => {
  const { renderPower } = await import("./charts/power");
  const base = {
    width: 1100, k: 1, ts: [0, 3600, 7200, 10800], watts: [0, 400, 900, 800] as Array<number | null>, gapSeconds: 600, dayFrom: 0, tMin: 0, tMax: 10800,
    limitW: 3300, timezone: "UTC", now: null, sunrise: null, sunset: null, median: null, weather: [], atLimit: [], derating: [], empty: null, dayName: "today",
  } as Parameters<typeof renderPower>[0];
  const full = renderPower(base).svg;
  const fitted = renderPower({ ...base, fitToData: true }).svg;
  expect(full).toContain("Limit 3.30 kW");
  expect(fitted).not.toContain("Limit 3.30 kW");
  expect(fitted).not.toMatch(/NaN|undefined/);
});
