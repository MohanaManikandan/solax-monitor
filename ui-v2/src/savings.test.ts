import { expect, test } from "vitest";
import type { DaySummary } from "./api/bindings";
import { renderMonthBars } from "./charts/savings";
import { hrefOf, parseRoute } from "./lib/route";
import { cycleFrom, cycleLabel, cycleStartFor, financialMonths, nextLapse } from "./savings/calendar";
import { demoLedger } from "./savings/demo";
import { insertReading, sanitiseLedger, type Reading } from "./savings/ledger";
import { buildSavings, closePreview, cycleFigures, type SavingsInput } from "./savings/model";
import { buildMonthly, registersAt } from "./savings/monthly";
import { defaultSettings, sanitise } from "./savings/settings";
import { daylightShare, makeSolarAt } from "./savings/solar";
import { ladder, networking, slabBill } from "./savings/tariff";
import { emptyMessage, networkRows, paybackLine } from "./views/savings";

const settings = { ...defaultSettings({ kwp: 3.3, co2KgPerKwh: 0.71, today: "2026-12-10" }), cycleStart: "2026-11-01", capacityKw: 3.3 };
const row = (date: string, kwh: number): DaySummary => ({
  date, samples: 100, yield_kwh: kwh, peak_power_w: 3000, peak_at: null, producing_from: null, producing_until: null,
  lifetime_kwh: 3152.2, fault_readings: 0, limit_seconds: 0, derate_count: 0, derate_seconds: 0,
});
const days = (from: number, to: number, kwh: number, month = "2026-11") =>
  Array.from({ length: to - from + 1 }, (_, i) => row(`${month}-${String(from + i).padStart(2, "0")}`, kwh));
const yields = [...days(1, 30, 16), ...days(1, 10, 16, "2026-12")];
const readings: Reading[] = [
  { at: "2026-11-01T00:00", imp: 5420, exp: 3110 },
  { at: "2026-12-10T08:00", imp: 5812, exp: 3540 },
];
const input = (over: Partial<SavingsInput> = {}): SavingsInput => ({
  settings, readings, closed: [], today: "2026-12-10", solarAt: makeSolarAt(yields, "2026-12-11", 12),
  lifetimeKwh: 3152.2, yearKwh: 5800, firstYield: "2026-11-01", ...over,
});

test("cycles, financial year and lapse", () => {
  const cycle = cycleFrom("2026-11-01", 2);
  expect(cycle).toMatchObject({ end: "2026-12-31", days: 61 });
  expect(cycleLabel(cycle)).toBe("1 Nov – 31 Dec");
  expect(cycleFrom("2026-02-01", 1).days).toBe(28);
  expect(cycleStartFor("2026-12-10", "2026-01-01", 2)).toBe("2026-11-01");
  expect(financialMonths("2026-12-10")[0]).toBe("2026-04");
  expect(financialMonths("2027-02-10")[11]).toBe("2027-03");
  expect(nextLapse("2026-12-10")).toBe("2027-03-31");
  expect(nextLapse("2027-02-01")).toBe("2027-03-31");
});

test("slab bills, the ladder and the networking charge", () => {
  expect(slabBill(1011, settings.slabs)).toBeCloseTo(6722.05, 1);
  expect(slabBill(100, settings.slabs)).toBe(0);
  const net = networking(settings, 61);
  expect(net.units).toBe(1015);
  expect(net.total).toBeCloseTo(324.8, 1);
  const net3kw = networking({ ...settings, capacityKw: 3, cuf: 0.21, networkRate: 1.6, gst: 0 }, 61);
  expect(net3kw.units).toBe(922);
  expect(net3kw.total).toBeCloseTo(295.04, 2);
  expect(networking({ ...settings, capacityKw: 3, cuf: 0.21, networkRate: 1.6, gst: 0 }, 59).total).toBeCloseTo(285.44, 2);
  expect(networking({ ...settings, capacityKw: 3, cuf: 0.21, networkRate: 1.6, gst: 0 }, 29).total).toBeCloseTo(140.16, 2);
  const rows = ladder(1011, 1011, settings.slabs);
  expect(rows[0].range).toBe("1,001–1,011");
  expect(rows.reduce((sum, r) => sum + r.offset, 0)).toBeCloseTo(911, 5);
  expect(ladder(1011, 5, settings.slabs).filter((r) => r.offset > 0)).toHaveLength(1);
  expect(networkRows(net)).not.toMatch(/NaN|undefined/);
  expect(networkRows(net3kw)).not.toContain("GST");
});

test("readings must not run backwards", () => {
  expect(insertReading(readings, { at: "2026-12-01T08:00", imp: 5690, exp: 3390 }).ok).toBe(true);
  const low = insertReading(readings, { at: "2026-12-01T08:00", imp: 5300, exp: 3390 });
  expect(low.ok).toBe(false);
  expect(insertReading(readings, { at: "2026-12-01T08:00", imp: 5900, exp: 3390 }).ok).toBe(false);
  expect(insertReading(readings, readings[0]).ok).toBe(false);
  expect(sanitiseLedger({ readings: [{ at: "bad", imp: 1, exp: 1 }, readings[0]] }).readings).toHaveLength(1);
});

test("settings fall back to defaults when stored values are unusable", () => {
  const clean = sanitise({ cuf: 5, flatRate: -1, slabs: [{ upTo: 5, rate: 1 }, { upTo: 3, rate: 2 }, { upTo: null, rate: 3 }], tariff: "flat" }, settings);
  expect(clean.cuf).toBe(settings.cuf);
  expect(clean.slabs).toEqual(settings.slabs);
  expect(clean.tariff).toBe("flat");
});

test("the solar curve counts whole days and part of the day", () => {
  expect(daylightShare(6)).toBe(0);
  expect(daylightShare(18)).toBe(1);
  expect(daylightShare(12)).toBeCloseTo(0.5, 6);
  const at = makeSolarAt(yields, "2026-12-11", 12);
  expect(at("2026-11-03T00:00")).toBeCloseTo(32, 6);
  expect(at("2026-11-03T12:00")).toBeCloseTo(40, 6);
});

test("the cycle is scaled from the readings, and the numbers add up", () => {
  const model = buildSavings(input());
  expect(model.status).toBe("ready");
  const f = model.figures!;
  expect(f.dImp).toBe(392);
  expect(f.dExp).toBe(430);
  expect(f.usedSoFar).toBeCloseTo(f.solar + 392 - 430, 6);
  expect(f.gross - f.network.total).toBeCloseTo(f.saved, 6);
  expect(f.bankedEnd).toBeGreaterThan(f.bankedNow - 1e-9);
  expect(model.rows[0].start).toBe(false);
  expect(model.rows.at(-1)?.start).toBe(true);
  expect(model.insight).toMatch(/^The top \d+ units cost/);
  expect(model.banked.daysToLapse).toBe(111);
  expect(model.impact?.tonnes).toBeCloseTo(3152.2 * 0.71 / 1000, 6);
  expect(model.payback?.pct).toBeGreaterThan(0);
  expect(paybackLine(model.payback!)).toMatch(/more years|paid for itself/);
});

test("with too little data the screen says why", () => {
  expect(buildSavings(input({ readings: [] })).status).toBe("empty");
  const one = buildSavings(input({ readings: [readings[0]] }));
  expect(one.status).toBe("baseline");
  expect(emptyMessage(one)).toMatch(/second one/);
  const close = buildSavings(input({ readings: [readings[0], { at: "2026-11-01T06:00", imp: 5421, exp: 3110 }] }));
  expect(close.status).toBe("early");
  expect(emptyMessage(close)).toMatch(/too close/);
  expect(cycleFigures({ settings, baseline: readings[0], latest: { at: "2026-12-10T08:00", imp: 5420, exp: 9999 }, solar: 10, cycleDays: 61, bankedIn: 0 })).toBeNull();
});

test("banked units are used before the bill is charged", () => {
  const base = { settings, baseline: readings[0], latest: { at: "2026-12-10T08:00", imp: 5920, exp: 3110 }, solar: 100, cycleDays: 40, bankedIn: 100 };
  const f = cycleFigures({ ...base, cycleDays: 39.3333333 })!;
  expect(f.billable).toBeCloseTo(Math.max(0, f.netProjected - 100), 6);
  expect(cycleFigures({ ...base, bankedIn: 100000 })!.billable).toBe(0);
});

test("closing with final readings settles the cycle", () => {
  const model = buildSavings(input());
  const preview = closePreview(input(), model, { at: "2026-12-31T08:00", imp: 6000, exp: 3700 });
  expect(preview?.final).toBe(true);
  expect(preview?.nextStart).toBe("2027-01-01");
  expect(preview?.closed?.days).toBe(61);
  expect(closePreview(input(), model, null)?.final).toBe(false);
});

test("months come from the readings, and gaps stay empty", () => {
  expect(registersAt(readings, "2026-11-01T00:00")).toEqual({ imp: 5420, exp: 3110 });
  expect(registersAt(readings, "2026-10-01T00:00")).toBeNull();
  const points = buildMonthly({ today: "2026-12-10", readings, cycles: [{ baseAt: readings[0].at, imp0: 5420, exp0: 3110, bankedIn: 100 }], solarAt: input().solarAt, eff: 6 });
  expect(points).toHaveLength(12);
  expect(points[0].used).toBeNull();
  expect(points[7].used).toBeGreaterThan(0);
  expect(points[7].partial).toBe(false);
  expect(points[8].partial).toBe(true);
  expect(points[7].banked).not.toBeNull();
});

test("the savings route", () => {
  expect(parseRoute("#/savings")).toEqual({ name: "savings" });
  expect(parseRoute("#/readings")).toEqual({ name: "readings" });
  expect(hrefOf({ name: "savings" })).toBe("#/savings");
  expect(hrefOf({ name: "readings" })).toBe("#/readings");
});

test("month bar charts draw at three sizes and with no data", () => {
  const vals = [10, 20, null, 30, 40, 50, 60, 70, 80, 90, 5, null];
  const base = { values: vals, partial: vals.map((_, i) => i === 10), letters: "AMJJASONDJFM".split(""), names: financialMonths("2026-12-10"), format: (v: number) => String(v), barHeight: 110, labels: true, title: "t" };
  for (const [width, k] of [[1100, 1], [330, 1], [2400, 2]] as const) {
    const svg = renderMonthBars({ ...base, width, k, fillClass: "g-bar-ac" });
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("viewBox");
    expect(svg).not.toMatch(/NaN|undefined/);
  }
  const empty = renderMonthBars({ ...base, values: vals.map(() => null), partial: vals.map(() => false), width: 330, k: 1 });
  expect(empty).not.toMatch(/NaN|undefined/);
  expect(renderMonthBars({ ...base, width: 600, k: 1, ramp: ["#5b8def", "#3ccfc0", "#f5d33d", "#f5973d"] }).match(/<path/g)?.length).toBe(10);
});

test("the demo ledger is consistent and always accepted by the checks", () => {
  const rows: DaySummary[] = [];
  for (let d = 0; d < 365; d++) rows.push(row(new Date(Date.UTC(2026, 0, 1) + d * 86_400_000).toISOString().slice(0, 10), 15));
  const s = { ...settings, cycleStart: "2026-11-01" };
  const sample = demoLedger(rows, s, "2026-12-13");
  let list: Reading[] = [];
  for (const r of sample.data.readings) {
    const checked = insertReading(list, r);
    expect(checked.ok).toBe(true);
    if (checked.ok) list = checked.readings;
  }
  expect(sample.data.closed.length).toBeGreaterThan(2);
  expect(sample.banked0).toBeGreaterThanOrEqual(0);
  const model = buildSavings({ ...input({ settings: { ...s, banked0: sample.banked0 }, readings: sample.data.readings, closed: sample.data.closed, today: "2026-12-13", solarAt: makeSolarAt(rows, "2026-12-13", 12) }) });
  expect(model.status).toBe("ready");
  expect(model.past[0]).toMatchObject({ current: true, solar: expect.any(Number), imported: expect.any(Number), exported: expect.any(Number), selfConsumed: expect.any(Number) });
  expect(model.past[1]).toMatchObject({ current: false, solar: expect.any(Number), imported: expect.any(Number), exported: expect.any(Number), selfConsumed: expect.any(Number) });
});

test("past cycles report solar, imported, exported, and self-consumed energy with safe fallbacks", () => {
  const closedWithEnds = {
    start: "2026-09-01",
    end: "2026-10-31",
    days: 61,
    baseAt: "2026-09-01T00:00",
    imp0: 5000,
    exp0: 2700,
    impEnd: 5420,
    expEnd: 3110,
    bankedIn: 0,
    bankedOut: 0,
    solar: 900,
    used: 910,
    gross: 6000,
    network: 361,
    saved: 5639,
    eff: 6.2,
  };
  const legacyClosed = {
    start: "2026-07-01",
    end: "2026-08-31",
    days: 62,
    baseAt: "2026-07-01T00:00",
    imp0: 4600,
    exp0: 2350,
    bankedIn: 0,
    bankedOut: 0,
    solar: 800,
    used: 850,
    gross: 5500,
    network: 360,
    saved: 5140,
    eff: 6.0,
  };
  const missingHistory = {
    start: "2026-05-01",
    end: "2026-06-30",
    days: 61,
    baseAt: "2026-05-01T00:00",
    imp0: 0,
    exp0: 0,
    bankedIn: 0,
    bankedOut: 10,
    solar: 0,
    used: 0,
    gross: 0,
    network: 140,
    saved: -140,
    eff: null,
  };

  const sanitised = sanitiseLedger({ readings: [], closed: [missingHistory, legacyClosed, closedWithEnds], draft: null });
  expect(sanitised.closed).toHaveLength(3);
  expect(sanitised.closed[1].expEnd).toBeUndefined();
  expect(sanitised.closed[2].expEnd).toBe(3110);

  const model = buildSavings(input({ closed: sanitised.closed }));
  // Current cycle (index 0): dImp=392, dExp=430, solar≈640 -> selfConsumed≈210.
  expect(model.past[0].solar).toBeCloseTo(model.figures!.solar, 2);
  expect(model.past[0].imported).toBe(392);
  expect(model.past[0].exported).toBe(430);
  expect(model.past[0].selfConsumed).toBeCloseTo(model.figures!.solar - 430, 2);
  // Explicit impEnd/expEnd on Sep-Oct.
  expect(model.past[1]).toMatchObject({ solar: 900, imported: 420, exported: 410, selfConsumed: 490 });
  // Legacy Jul-Aug infers impEnd/expEnd from contiguous Sep-Oct (5000 - 4600 = 400, 2700 - 2350 = 350).
  expect(model.past[2]).toMatchObject({ solar: 800, imported: 400, exported: 350, selfConsumed: 450 });
  // Un-baselined May-Jun without solar suppresses bogus cumulative registers.
  expect(model.past[3]).toMatchObject({ solar: null, imported: null, exported: null, selfConsumed: null });

  const preview = closePreview(input({}), buildSavings(input({})), { at: "2026-12-31T23:55", imp: 5900, exp: 3700 });
  expect(preview?.closed).toMatchObject({ impEnd: 5900, expEnd: 3700 });
});
