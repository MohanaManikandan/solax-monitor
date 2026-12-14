import { afterEach, expect, test } from "vitest";
import { clock, setTwelveHour, twelveHourOf } from "./format";
import { hourTicks } from "./charts/axis";
import { hrefOf, parseRoute } from "./lib/route";
import { DEFAULT_APP, formatCoords, parseCoords, sanitiseApp } from "./settings/app";
import { applyForm, buildForm, isDirty, parseNumber, sectionOf, summaryOf, validate, type Base } from "./settings/form";
import { sunTimes } from "./settings/sun";
import { defaultSettings } from "./savings/settings";
import { hourTag } from "./views/conditions";
import { lifetimeRows } from "./views/lifetime";
import { timezoneLabel } from "./views/settings";

afterEach(() => setTwelveHour(false));

const base: Base = { ratingW: 3000, limitW: 3300, kwp: 3.3, co2KgPerKwh: 0.71 };
const savings = { ...defaultSettings({ kwp: 3.3, co2KgPerKwh: 0.71, today: "2026-12-10" }), cycleStart: "2026-11-01" };
const start = () => buildForm({ app: { ...DEFAULT_APP }, savings, base, hide: true });
const saved = () => ({ app: { ...DEFAULT_APP }, savings, hide: true });

test("the form shows what is stored, as the design writes it", () => {
  const form = start();
  expect(form).toMatchObject({ ratingW: "3,000", arrayKw: "3.30", capacityKw: "3.30", systemCost: "1,85,000", cuf: "21", networkRate: "1.60", gst: "0", gridKg: "0.71", cycleMonths: 2, tariff: "slabs", hour24: true, theme: "auto", coords: "" });
  expect(form.slabs).toHaveLength(8);
  expect(form.slabs[0]).toEqual({ upTo: "100", rate: "0.00" });
  expect(form.slabs[7].upTo).toBe("");
  expect(isDirty(form, start())).toBe(false);
});

test("the limit line keeps the server's until one is picked, and can go back", () => {
  expect(start().limitSource).toBe("server");
  expect(buildForm({ app: { ...DEFAULT_APP, limitSource: "rating" }, savings, base, hide: false }).limitSource).toBe("rating");
  const baseline = start();
  expect(applyForm({ ...baseline, limitSource: "array" }, baseline, saved(), base).app.limitSource).toBe("array");
  const pinned = buildForm({ app: { ...DEFAULT_APP, limitSource: "array" }, savings, base, hide: true });
  expect(applyForm({ ...pinned, limitSource: "server" }, pinned, { ...saved(), app: { ...DEFAULT_APP, limitSource: "array" } }, base).app.limitSource).toBeNull();
});

test("numbers typed with grouping, spaces and the rupee sign", () => {
  expect(parseNumber("1,85,000")).toBe(185000);
  expect(parseNumber(" ₹ 4.50 ")).toBe(4.5);
  expect(parseNumber("")).toBeNaN();
  expect(parseNumber("abc")).toBeNaN();
});

test("a clean form is valid and each mistake is named by its field", () => {
  expect(validate(start(), "2026-12-10")).toEqual({});
  const form = { ...start(), ratingW: "0", cuf: "150", commissioned: "2027-01-01", cleaned: "soon", coords: "north" };
  const errors = validate(form, "2026-12-10");
  expect(Object.keys(errors).sort()).toEqual(["coords", "cleaned", "commissioned", "cuf", "ratingW"].sort());
  expect(errors.commissioned).toMatch(/not come yet/);
  const slabs = start();
  slabs.slabs[2].upTo = "150";
  slabs.slabs[3].rate = "-1";
  expect(Object.keys(validate(slabs, "2026-12-10"))).toEqual(["slab2", "slab3"]);
  expect(sectionOf("slab2")).toBe("tariff");
  expect(sectionOf("coords")).toBe("location");
  expect(sectionOf("gridKg")).toBe("impact");
  expect(sectionOf("cleaned")).toBe("system");
});

test("a flat rate is only checked when it is the tariff", () => {
  const form = { ...start(), flatRate: "x" };
  expect(validate(form, "2026-12-10")).toEqual({});
  expect(Object.keys(validate({ ...form, tariff: "flat" }, "2026-12-10"))).toEqual(["flatRate"]);
});

test("saving writes only what was touched", () => {
  const baseline = start();
  const form = { ...baseline, cleaned: "2026-12-01", hour24: false, theme: "dark" as const, coords: "13.08, 80.27", networkRate: "1.75" };
  const out = applyForm(form, baseline, saved(), base);
  expect(out.app).toMatchObject({ ratingW: null, arrayKw: null, limitSource: null, cleaned: "2026-12-01", hour24: false, theme: "dark", lat: 13.08, lon: 80.27 });
  expect(out.savings.networkRate).toBe(1.75);
  expect(out.savings.capacityKw).toBe(savings.capacityKw);
  expect(out.savings.gst).toBe(savings.gst);
});

test("array size and commissioned tariff capacity configure independently", () => {
  const baseline = start();
  const out = applyForm({ ...baseline, arrayKw: "4.20", capacityKw: "3.00", ratingW: "3,000", limitSource: "rating" }, baseline, saved(), base);
  expect(out.app.arrayKw).toBe(4.2);
  expect(out.savings.capacityKw).toBe(3);
  expect(out.app.ratingW).toBeNull();
  expect(out.app.limitSource).toBe("rating");
  const rated = applyForm({ ...baseline, ratingW: "3,600" }, baseline, saved(), base);
  expect(rated.app.ratingW).toBe(3600);
});

test("slabs, cycle and impact factors round-trip through the form", () => {
  const baseline = start();
  const form = start();
  form.slabs[1].rate = "2.50";
  form.slabs[6].upTo = "1,100".replace(",", "");
  form.cycleMonths = 1;
  form.treeKg = "25";
  const out = applyForm(form, baseline, saved(), base).savings;
  expect(out.slabs[1].rate).toBe(2.5);
  expect(out.slabs[6].upTo).toBe(1100);
  expect(out.slabs[7]).toEqual({ upTo: null, rate: 11.55 });
  expect(out.cycleMonths).toBe(1);
  expect(out.treeKgPerYear).toBe(25);
  expect(buildForm({ app: { ...DEFAULT_APP }, savings: out, base, hide: true }).slabs[6].upTo).toBe("1100");
});

test("summaries for the phone's index", () => {
  const form = start();
  const input = { form, savings, interval: 5 };
  expect(summaryOf("system", input)).toBe("3.30 kWp array · 3,000 W inverter");
  expect(summaryOf("tariff", input)).toBe("TNEB slabs · bi-monthly");
  expect(summaryOf("impact", input)).toBe("0.71 kg CO₂ per kWh");
  expect(summaryOf("location", input)).toBe("Not set");
  expect(summaryOf("data", input)).toBe("Updates every 5 s");
  expect(summaryOf("display", input)).toBe("Auto theme · privacy on");
  expect(summaryOf("tariff", { ...input, savings: { ...savings, tariff: "flat", flatRate: 6.5 } })).toBe("Flat rate · ₹6.50 per unit");
});

test("stored settings are sanitised", () => {
  expect(sanitiseApp(null)).toEqual(DEFAULT_APP);
  expect(sanitiseApp({ ratingW: -4, arrayKw: "x", theme: "neon", hour24: "no", commissioned: "yesterday", lat: 200, lon: 5 })).toEqual(DEFAULT_APP);
  expect(sanitiseApp({ theme: "dark", hour24: false, lat: 13.08, lon: 80.27, limitSource: "rating", ratingW: 3600 })).toMatchObject({ theme: "dark", hour24: false, lat: 13.08, lon: 80.27, limitSource: "rating", ratingW: 3600 });
  // One coordinate alone is no place.
  expect(sanitiseApp({ lat: 13 })).toMatchObject({ lat: null, lon: null });
});

test("coordinates parse and print", () => {
  expect(parseCoords("")).toBeNull();
  expect(parseCoords("13.0827, 80.2707")).toEqual({ lat: 13.0827, lon: 80.2707 });
  expect(parseCoords("13.08 80.27")).toEqual({ lat: 13.08, lon: 80.27 });
  expect(parseCoords("91, 10")).toBe("invalid");
  expect(parseCoords("13.08")).toBe("invalid");
  expect(formatCoords(13.08271234, 80.27)).toBe("13.0827, 80.27");
  expect(formatCoords(null, 80)).toBe("");
});

test("sun times for Chennai in December and the polar night", () => {
  const { rise, set } = sunTimes("2026-12-13", 13.0827, 80.2707);
  const ist = (ts: number | null) => new Date((ts as number) * 1000 + 5.5 * 3600_000).toISOString().slice(11, 16);
  expect(ist(rise) >= "06:00" && ist(rise) <= "06:30").toBe(true);
  expect(ist(set) >= "17:30" && ist(set) <= "18:05").toBe(true);
  expect(sunTimes("2026-12-13", 80, 10)).toEqual({ rise: null, set: null });
  expect(sunTimes("nope", 13, 80)).toEqual({ rise: null, set: null });
});

test("a 12-hour clock in clocks, hour ticks and weather labels", () => {
  const noonish = Date.UTC(2026, 11, 13, 7, 7) / 1000; // 12:37 in Kolkata
  expect(clock(noonish, "Asia/Kolkata")).toBe("12:37");
  setTwelveHour(true);
  expect(clock(noonish, "Asia/Kolkata")).toBe("12:37 pm");
  expect(twelveHourOf("00:05")).toBe("12:05 am");
  expect(twelveHourOf("06:27")).toBe("6:27 am");
  expect(hourTag(0)).toBe("12am");
  expect(hourTag(15)).toBe("3pm");
  const from = Date.UTC(2026, 11, 12, 18, 30) / 1000; // local midnight in Kolkata
  const labels = hourTicks(from, from + 6 * 3600, from + 18 * 3600, 900, 1, "Asia/Kolkata").map((tick) => tick.label);
  expect(labels[0]).toBe("6 am");
  expect(labels).toContain("12 pm");
  setTwelveHour(false);
  expect(hourTicks(from, from + 6 * 3600, from + 18 * 3600, 900, 1, "Asia/Kolkata")[0].label).toBe("06:00");
  expect(hourTag(5)).toBe("05h");
});

test("settings routes parse and round-trip", () => {
  expect(parseRoute("#/settings")).toEqual({ name: "settings", section: null });
  expect(parseRoute("#/settings/tariff")).toEqual({ name: "settings", section: "tariff" });
  expect(parseRoute("#/settings/slabs")).toEqual({ name: "settings", section: "slabs" });
  expect(parseRoute("#/settings/nonsense")).toEqual({ name: "settings", section: null });
  for (const hash of ["#/settings", "#/settings/system", "#/settings/display"]) expect(hrefOf(parseRoute(hash))).toBe(hash);
});

test("the lifetime card shows the commissioning date only once it is set", () => {
  const store = { cfg: { lifetime: null, byKey: new Map(), ratingW: 3000, co2KgPerKwh: 0.71 }, now: null } as never;
  expect(lifetimeRows(store).map((row) => row.label)).toEqual(["Rated power"]);
  expect(lifetimeRows(store, "2025-03-12").map((row) => row.label)).toEqual(["In service since", "Rated power"]);
  // Savings: left out when not asked for, empty with a way in when unknown, rounded once it is known.
  expect(lifetimeRows(store, null, null).at(-1)).toEqual({ label: "Savings, estimated", value: "Add readings", href: "#/readings" });
  expect(lifetimeRows(store, null, 19_437).at(-1)?.value).toBe("≈ ₹19,400");
  expect(lifetimeRows(store, null, 842.4).at(-1)?.value).toBe("≈ ₹842");
  expect(lifetimeRows(store, null, 1_234_567).at(-1)?.value).toBe("≈ ₹12,34,600");
  expect(lifetimeRows(store, "2025-03-12")[0].value).toBe("12 Mar 2025");
});

test("the time zone reads as the design writes it", () => {
  expect(timezoneLabel("Asia/Kolkata")).toBe("Asia/Kolkata · IST");
  expect(timezoneLabel("Not/AZone")).toBe("Not/AZone");
});
