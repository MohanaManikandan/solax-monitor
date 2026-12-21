import { expect, test } from "vitest";
import type { DaySummary } from "./api/bindings";
import { renderCompanion } from "./charts/companion";
import { renderPerformance } from "./charts/health";
import { Labels, dot, hLine, ladder, lineBoxes, overlaps, textBox, textWidth, type Box } from "./charts/labels";
import { renderDaily } from "./charts/month";
import { renderPower } from "./charts/power";
import { renderMonthly, renderPerDay } from "./charts/year";
import { buildHealth, windowDates } from "./health/model";
import { buildMonth } from "./month/model";
import { buildYear } from "./year/model";

/** Every <text> in a chart as a box, the way the chart's own placer measures them. */
function textBoxes(svg: string): Array<{ text: string; box: Box }> {
  const out: Array<{ text: string; box: Box }> = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)) {
    const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(match[1])?.[1];
    const size = Number(attr("font-size"));
    if (!Number.isFinite(size)) continue;
    const anchor = (attr("text-anchor") ?? "start") as "start" | "middle" | "end";
    out.push({ text: match[2], box: textBox({ x: Number(attr("x")), y: Number(attr("y")), anchor }, match[2], size, attr("font-weight") === "600") });
  }
  return out;
}

/** The pairs of labels that sit on each other. */
function collisions(svg: string): string[] {
  const boxes = textBoxes(svg);
  const out: string[] = [];
  for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) if (overlaps(boxes[a].box, boxes[b].box)) out.push(`${boxes[a].text} / ${boxes[b].text}`);
  return out;
}

/** Labels that a horizontal line of the given class runs through. */
function onLine(svg: string, lineClass: string): string[] {
  const lines = [...svg.matchAll(new RegExp(`<line class="${lineClass}" x1="([\\d.]+)" x2="([\\d.]+)" y1="([\\d.]+)"`, "g"))].map((m) => hLine(Number(m[3]), Number(m[1]), Number(m[2]), 1));
  return textBoxes(svg).filter(({ box }) => lines.some((line) => overlaps(box, line))).map(({ text }) => text);
}

const SIZES = [[1100, 1], [820, 1], [330, 1], [2400, 2]] as const;

test("a label takes the first free place and leaves itself out when there is none", () => {
  const labels = new Labels();
  labels.avoid(hLine(50, 0, 200, 2));
  const first = labels.place([{ x: 100, y: 54 }, { x: 100, y: 30 }], "Low", 12);
  expect(first?.y).toBe(30);
  // The place is now taken, so the same words go elsewhere or nowhere.
  expect(labels.place([{ x: 100, y: 30 }], "Low", 12)).toBeNull();
  expect(labels.place([{ x: 100, y: 12 }], "Low", 12, { bounds: { x0: 0, x1: 200, y0: 10, y1: 100 } })).toBeNull();
  expect(ladder({ x: 1, y: 40 }, 10, 3).map((spot) => spot.y)).toEqual([40, 30, 20]);
});

test("boxes follow the text anchor, curves and markers", () => {
  const width = textWidth("Peak", 10);
  expect(textBox({ x: 100, y: 20, anchor: "start" }, "Peak", 10).x1).toBeCloseTo(100 + width);
  expect(textBox({ x: 100, y: 20, anchor: "end" }, "Peak", 10).x0).toBeCloseTo(100 - width);
  expect(textBox({ x: 100, y: 20 }, "Peak", 10).x0).toBeCloseTo(100 - width / 2);
  const curve = lineBoxes([[0, 0], [40, 40]], 4);
  expect(curve.some((box) => overlaps(box, dot(20, 20, 1)))).toBe(true);
  expect(curve.some((box) => overlaps(box, dot(40, 0, 1)))).toBe(false);
});

const day = (date: string, kwh: number): DaySummary => ({
  date, samples: 100, yield_kwh: kwh, peak_power_w: 3000, peak_at: 1_700_000_000, producing_from: null, producing_until: null,
  lifetime_kwh: 3000 + kwh, fault_readings: 0, limit_seconds: 600, derate_count: 0, derate_seconds: 0,
});
const run = (month: string, values: number[]) => values.map((value, index) => day(`${month}-${String(index + 1).padStart(2, "0")}`, value));

test("the daily chart keeps Best and Low clear of each other and of the average lines", () => {
  // The lowest day ends just under the average, where its label used to run into the line.
  const december = run("2026-12", [19.6, 20.1, 20.3, 19.2, 20.0, 19.4, 19.5, 19.1, 21.1, 20.4, 21.3, 18.5, 19.7, 19.3, 19.8, 18.7, 17.5, 18.6]);
  const november = run("2026-11", Array.from({ length: 30 }, (_, index) => 19 + (index % 3) * 0.5));
  const model = buildMonth({ month: "2026-12", rows: december, previousMonth: "2026-11", previousRows: november, today: "2026-12-19", capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: null });
  for (const [width, k] of SIZES) {
    const svg = renderDaily({ width, k, model, unit: "kWh", decimals: 1 });
    expect(collisions(svg)).toEqual([]);
    expect(onLine(svg, "g-avg")).toEqual([]);
    expect(onLine(svg, "g-prev")).toEqual([]);
  }
});

test("the year charts keep bar values and point values off the average lines", () => {
  const rows = [
    ...run("2026-01", Array.from({ length: 31 }, () => 19.9)), ...run("2026-02", Array.from({ length: 28 }, () => 19.7)), ...run("2026-03", Array.from({ length: 31 }, () => 19.8)),
    ...run("2026-04", Array.from({ length: 30 }, () => 19.6)), ...run("2026-05", Array.from({ length: 31 }, () => 19.5)), ...run("2026-06", Array.from({ length: 30 }, () => 19.6)),
    ...run("2026-07", Array.from({ length: 31 }, () => 19.6)), ...run("2026-08", Array.from({ length: 31 }, () => 19.5)), ...run("2026-09", Array.from({ length: 30 }, () => 19.5)),
    ...run("2026-10", Array.from({ length: 31 }, () => 19.6)), ...run("2026-11", Array.from({ length: 30 }, () => 19.5)), ...run("2026-12", Array.from({ length: 17 }, () => 19.6)),
  ];
  const model = buildYear({ year: "2026", rows, today: "2026-12-18", capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: null, earliestDate: "2026-01-01", liveLifetimeKwh: null });
  for (const [width, k] of SIZES) {
    const monthly = renderMonthly({ width, k, model, unit: "kWh" });
    expect(collisions(monthly)).toEqual([]);
    expect(onLine(monthly, "g-avg")).toEqual([]);
    const perDay = renderPerDay({ width, k, model, unit: "kWh" });
    expect(collisions(perDay)).toEqual([]);
    expect(onLine(perDay, "g-prev")).toEqual([]);
  }
});

test("the power chart names the median clear of the latest reading, or not at all", () => {
  const ts = Array.from({ length: 49 }, (_, index) => 6 * 3600 + index * 900);
  const curve = (stamp: number) => Math.round(3200 * Math.sin(((stamp - 6 * 3600) / (12 * 3600)) * Math.PI));
  const median = { offsets: ts, watts: ts.map(curve) };
  // The day so far runs at a share of the typical curve, so the latest reading lands at different heights beside it.
  for (const [at, share] of [[24, 1], [30, 0.85], [34, 0.7], [36, 0.55], [38, 0.4]] as const) {
    for (const [width, k] of SIZES) {
      const view = renderPower({
        width, k, ts: ts.slice(0, at + 1), watts: ts.slice(0, at + 1).map((stamp) => Math.round(curve(stamp) * share)), gapSeconds: 60, dayFrom: 0, tMin: 6 * 3600, tMax: 18 * 3600, limitW: 3300, timezone: "UTC",
        now: { ts: ts[at], w: Math.round(curve(ts[at]) * share) }, sunrise: 6 * 3600, sunset: 18 * 3600, median, weather: [], atLimit: [], derating: [], empty: null, dayName: "today",
      });
      expect(collisions(view.svg)).toEqual([]);
    }
  }
});

test("the second chart keeps the latest values and the peaks apart", () => {
  const ts = Array.from({ length: 25 }, (_, index) => 6 * 3600 + index * 1800);
  const power = renderPower({
    width: 900, k: 1, ts, watts: ts.map(() => 1000), gapSeconds: 99999, dayFrom: 0, tMin: 6 * 3600, tMax: 18 * 3600, limitW: 3300, timezone: "UTC",
    now: null, sunrise: null, sunset: null, median: null, weather: [], atLimit: [], derating: [], empty: null, dayName: "today",
  });
  // Two temperatures that peak near each other and end near each other.
  const rise = (peakAt: number, peak: number, end: number) => ts.map((_, index) => (index <= peakAt ? 28 + ((peak - 28) * index) / peakAt : peak - ((peak - end) * (index - peakAt)) / (ts.length - 1 - peakAt)));
  const series = [
    { key: "a", label: "Temperature", colour: "red", unit: "°C", decimals: 0, values: rise(12, 58, 47) },
    { key: "b", label: "Second", colour: "blue", unit: "°C", decimals: 0, values: rise(10, 45, 38) },
  ];
  for (const [width, k] of SIZES) {
    const frame = { ...power.frame, left: 46 * k, right: width - 14 * k, tMin: 6 * 3600, tMax: 18 * 3600 };
    const view = renderCompanion({ width, k, frame, ts, gapSeconds: 99999, dayFrom: 0, timezone: "UTC", series, title: "Temperature", live: true });
    expect(collisions(view.svg)).toEqual([]);
  }
});

test("the performance chart keeps its notes off each other", () => {
  const dates = windowDates("2026-12-13");
  const model = buildHealth({
    today: "2026-12-13",
    rows: dates.slice(0, -1).map((date, index) => day(date, 20 + (index % 4))),
    weather: new Map(dates.map((date) => [date, { potentialKwh: 25, tempLoss: 0.07, meanTempC: 30, rainMm: 0, hours: [] }] as const)),
    intervalSeconds: 5, earliest: dates[0], cleaned: null, nowTs: 0, todayProjected: null,
  });
  for (const [width, k] of SIZES) {
    for (const index of [2, 10, 27]) {
      const svg = renderPerformance({ width, k, points: model.series, band: model.band, event: { date: dates[index], kind: "rain" }, today: "2026-12-13" });
      expect(collisions(svg)).toEqual([]);
    }
  }
});

test("on a narrow daily chart today's number is not printed over the marked day beside it", () => {
  const december = run("2026-12", Array.from({ length: 21 }, (_, index) => 19 + (index % 4) * 0.3));
  const november = run("2026-11", Array.from({ length: 30 }, () => 19));
  // The 21st is today, right beside the marked 20th.
  const model = buildMonth({ month: "2026-12", rows: december, previousMonth: "2026-11", previousRows: november, today: "2026-12-21", capacity: { kw: 3.6 }, co2KgPerKwh: 0.71, projection: null });
  for (const [width, k] of SIZES) expect(collisions(renderDaily({ width, k, model, unit: "kWh", decimals: 1 }))).toEqual([]);
});

test("the latest reading's label stays inside the plot and off the limit label, however close it runs to the median", () => {
  const ts = Array.from({ length: 49 }, (_, index) => 6 * 3600 + index * 900);
  const curve = (stamp: number) => Math.round(3200 * Math.sin(((stamp - 6 * 3600) / (12 * 3600)) * Math.PI));
  const median = { offsets: ts, watts: ts.map(curve) };
  // Morning and afternoon on the median itself, and an early-morning reading right under the limit.
  const cases: Array<[number, (stamp: number) => number]> = [[12, curve], [44, curve], [5, () => 3200]];
  for (const [at, watts] of cases) {
    for (const [width, k] of SIZES) {
      const view = renderPower({
        width, k, ts: ts.slice(0, at + 1), watts: ts.slice(0, at + 1).map(watts), gapSeconds: 60, dayFrom: 0, tMin: 6 * 3600, tMax: 18 * 3600, limitW: 3300, timezone: "UTC",
        now: { ts: ts[at], w: watts(ts[at]) }, sunrise: 6 * 3600, sunset: 18 * 3600, median, weather: [], atLimit: [], derating: [], empty: null, dayName: "today",
      });
      const now = textBoxes(view.svg).find((entry) => entry.text.startsWith("Now"));
      expect(now).toBeDefined();
      expect(now!.box.x0).toBeGreaterThanOrEqual(view.frame.left - 1);
      expect(now!.box.x1).toBeLessThanOrEqual(view.frame.right + 1);
      const limit = textBoxes(view.svg).find((entry) => entry.text.startsWith("Limit"));
      expect(overlaps(now!.box, limit!.box)).toBe(false);
    }
  }
});
