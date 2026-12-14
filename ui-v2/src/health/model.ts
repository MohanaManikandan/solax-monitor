/**
 * System health: what the array made against what the weather says it should have made.
 * Expected output comes from the hourly sunshine and temperature the server already keeps
 * (`transport.weather`), so no new API is needed. Everything here is pure.
 *
 * Soiling is not measured. It is inferred: the performance ratio is compared with how it stood
 * just after the last rain (or the day the panels were cleaned), and the shortfall is read as dust.
 */
import type { DaySummary, Weather } from "../api/bindings";
import { addDays, daysBetween } from "../periods";

/** Power lost per °C of cell temperature above 25 °C, typical for silicon panels. */
export const TEMP_COEFF = 0.0035;
/** How much hotter than the air a cell runs, per W/m² of sunshine. */
export const CELL_RISE = 0.025;
/** Days the performance chart and the score look back over. */
export const WINDOW_DAYS = 30;
/** Rain that is taken to wash the panels, in mm over the day. */
export const WASHING_RAIN_MM = 5;
/** Soiling below this many points is not worth a nudge. */
export const SOILING_NUDGE = 2;

export type Tone = "ok" | "warn" | "bad" | "idle";

/** One day of weather boiled down to what the array should have made. */
export interface DayWeather {
  /** kWh the array would make with no losses at all, from the sunshine alone. */
  potentialKwh: number;
  /** Share of that lost to hot cells, 0 to 1. */
  tempLoss: number;
  meanTempC: number | null;
  rainMm: number;
  /** Each hour's potential and temperature loss, kWh, for a day still in progress. */
  hours: Array<{ at: number; potential: number; loss: number }>;
}

/** Hourly sunshine and temperature into expected output. Null when the day has no usable hours. */
export function summariseWeather(weather: Weather | null | undefined, kwp: number): DayWeather | null {
  const hours = weather?.hours;
  if (!Array.isArray(hours) || hours.length === 0 || !(kwp > 0)) return null;
  const out: DayWeather["hours"] = [];
  let potential = 0;
  let loss = 0;
  let rain = 0;
  let tempSum = 0;
  let tempCount = 0;
  for (const hour of hours) {
    const sun = hour.shortwave_radiation_w_m2;
    const air = hour.temperature_c;
    if (typeof hour.precipitation_mm === "number" && Number.isFinite(hour.precipitation_mm)) rain += hour.precipitation_mm;
    if (typeof sun !== "number" || !Number.isFinite(sun)) continue;
    const kwh = (kwp * Math.max(0, sun)) / 1000;
    let lost = 0;
    if (typeof air === "number" && Number.isFinite(air) && sun > 0) {
      const cell = air + CELL_RISE * sun;
      lost = kwh * Math.max(0, TEMP_COEFF * (cell - 25));
      tempSum += air;
      tempCount += 1;
    }
    out.push({ at: hour.valid_at, potential: kwh, loss: lost });
    potential += kwh;
    loss += lost;
  }
  if (!out.length) return null;
  return { potentialKwh: potential, tempLoss: potential > 0 ? loss / potential : 0, meanTempC: tempCount ? tempSum / tempCount : null, rainMm: rain, hours: out };
}

/** What a day still in progress should have made by `ts`, with its temperature loss. */
export function expectedUntil(day: DayWeather, ts: number): { potential: number; loss: number } {
  let potential = 0;
  let loss = 0;
  for (const hour of day.hours) {
    const share = Math.min(1, Math.max(0, (ts - hour.at) / 3600));
    potential += hour.potential * share;
    loss += hour.loss * share;
  }
  return { potential, loss };
}

export interface PrPoint {
  date: string;
  /** Output ÷ expected output, 1 = as the weather says it should be. Null when it cannot be told. */
  pr: number | null;
  made: number | null;
  expected: number | null;
  /** Today, still in progress. */
  partial: boolean;
  rainMm: number;
}

export interface WeekDay {
  date: string;
  made: number | null;
  expected: number | null;
  pr: number | null;
  tone: Tone;
  /** 0 to 1: where the ratio sits between the baseline's −6 and +6 points. */
  bar: number;
}

export interface Event {
  date: string;
  kind: "rain" | "cleaned";
}

export interface EnergySplit {
  potential: number;
  temperature: number;
  soiling: number;
  wiring: number;
  generated: number;
}

export interface Row {
  key: "pr" | "temp" | "soiling" | "coverage" | "faults";
  tone: Tone;
  /** 0 to 1, the width of the row's bar. */
  bar: number;
}

export interface HealthInput {
  today: string;
  rows: DaySummary[];
  /** Weather by date, summarised for this array. */
  weather: Map<string, DayWeather | null>;
  intervalSeconds: number;
  /** The first day with readings. */
  earliest: string;
  cleaned: string | null;
  /** Unix seconds, for the part of today that has happened. */
  nowTs: number;
  /** What today will end at, kWh, when the server can say. */
  todayProjected: number | null;
}

export interface HealthModel {
  series: PrPoint[];
  /** Median ratio of the latest finished days, or null with too few. */
  recent: number | null;
  /** Where the ratio stood when the panels were last clean. */
  baseline: number | null;
  band: [number, number] | null;
  event: Event | null;
  /** Percentage points below the baseline. */
  soilingPts: number;
  soilingKwhDay: number;
  tempLoss: number | null;
  tempKwhDay: number;
  meanTempC: number | null;
  coverage: number | null;
  faultCount: number;
  faultDays: number;
  /** Null until there is enough to compare. */
  score: number | null;
  grade: "good" | "fair" | "poor" | "waiting";
  todo: string[];
  rows: Row[];
  week: WeekDay[];
  energy: EnergySplit | null;
  /** Finished days a ratio could be worked out for. */
  comparedDays: number;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const quantile = (sorted: number[], q: number): number => {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
};

export function windowDates(today: string, days = WINDOW_DAYS): string[] {
  return Array.from({ length: days }, (_, index) => addDays(today, index - (days - 1)));
}

const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four"];

export function buildHealth(input: HealthInput): HealthModel {
  const { today } = input;
  const byDate = new Map(input.rows.map((row) => [row.date, row]));
  const dates = windowDates(today);

  const series: PrPoint[] = dates.map((date) => {
    const row = byDate.get(date);
    const day = input.weather.get(date) ?? null;
    const rainMm = day?.rainMm ?? 0;
    const made = row?.yield_kwh ?? null;
    if (!row || !day || made === null) return { date, pr: null, made, expected: null, partial: date === today, rainMm };
    if (date === today) {
      const so = expectedUntil(day, input.nowTs);
      const expected = so.potential - so.loss;
      // Too early in the day for a fair comparison.
      if (so.potential < 2 || expected <= 0) return { date, pr: null, made, expected: null, partial: true, rainMm };
      return { date, pr: made / expected, made, expected, partial: true, rainMm };
    }
    const expected = day.potentialKwh * (1 - day.tempLoss);
    // A day with almost no sun says little about the array.
    if (day.potentialKwh < 3 || expected <= 0 || row.samples === 0) return { date, pr: null, made, expected: null, partial: false, rainMm };
    const pr = made / expected;
    return { date, pr: pr > 1.5 ? null : pr, made, expected, partial: false, rainMm };
  });

  const finished = series.filter((point) => point.date < today && point.pr !== null) as Array<PrPoint & { pr: number }>;
  const comparedDays = finished.length;
  const enough = comparedDays >= 5;

  // The last event that left the panels clean: a washing rain, or the day they were cleaned.
  let event: Event | null = null;
  for (const point of series) if (point.date < today && point.rainMm >= WASHING_RAIN_MM) event = { date: point.date, kind: "rain" };
  if (input.cleaned && input.cleaned >= dates[0] && input.cleaned <= today && (!event || input.cleaned >= event.date)) event = { date: input.cleaned, kind: "cleaned" };

  const recentSet = finished.slice(-5).map((point) => point.pr);
  const recent = recentSet.length >= 3 ? median(recentSet) : null;

  let baseline: number | null = null;
  if (event) {
    const after = finished.filter((point) => point.date > (event as Event).date).slice(0, 4).map((point) => point.pr);
    if (after.length >= 2) baseline = median(after);
  }
  const sortedAll = finished.map((point) => point.pr).sort((a, b) => a - b);
  if (baseline === null && comparedDays >= 10) {
    const top = sortedAll.slice(Math.floor(sortedAll.length * 0.75));
    baseline = median(top);
  }

  let band: [number, number] | null = null;
  if (enough) {
    let low = quantile(sortedAll, 0.25);
    let high = quantile(sortedAll, 0.75);
    if (high - low < 0.02) {
      const middle = (low + high) / 2;
      low = middle - 0.01;
      high = middle + 0.01;
    }
    band = [low, high];
  }

  const soilingPts = recent !== null && baseline !== null ? Math.min(12, Math.max(0, (baseline - recent) * 100)) : 0;
  const lastExpected = finished.slice(-7).map((point) => point.expected ?? 0);
  const averageExpected = lastExpected.length ? lastExpected.reduce((sum, value) => sum + value, 0) / lastExpected.length : 0;
  const soilingKwhDay = (soilingPts / 100) * averageExpected;

  // Temperature, over the days that finished.
  let potentialSum = 0;
  let lossSum = 0;
  let tempDays = 0;
  const means: number[] = [];
  for (const date of dates) {
    if (date >= today) continue;
    const day = input.weather.get(date);
    if (!day) continue;
    potentialSum += day.potentialKwh;
    lossSum += day.potentialKwh * day.tempLoss;
    tempDays += 1;
    if (day.meanTempC !== null) means.push(day.meanTempC);
  }
  const tempLoss = potentialSum > 0 ? lossSum / potentialSum : null;
  const tempKwhDay = tempDays ? lossSum / tempDays : 0;
  const meanTempC = means.length ? means.reduce((sum, value) => sum + value, 0) / means.length : null;

  // Coverage: samples kept against what the producing hours of each day should have given.
  let coverageSum = 0;
  let coverageDays = 0;
  for (const date of dates) {
    if (date >= today || date < input.earliest) continue;
    const row = byDate.get(date);
    if (!row) {
      coverageDays += 1;
      continue;
    }
    if (row.producing_from === null || row.producing_until === null || input.intervalSeconds <= 0) continue;
    const wanted = (row.producing_until - row.producing_from) / input.intervalSeconds;
    if (wanted <= 0) continue;
    coverageSum += Math.min(1, row.samples / wanted);
    coverageDays += 1;
  }
  const coverage = coverageDays ? coverageSum / coverageDays : null;

  let faultCount = 0;
  let faultDays = 0;
  for (const date of dates) {
    const faults = byDate.get(date)?.fault_readings ?? 0;
    if (faults > 0) {
      faultCount += faults;
      faultDays += 1;
    }
  }

  const todo: string[] = [];
  if (faultDays > 0) todo.push(faultDays === 1 ? "the inverter reported a fault on one day" : `the inverter reported faults on ${faultDays} days`);
  if (soilingPts >= SOILING_NUDGE) todo.push("the panels are slowly getting dirty");
  if (coverage !== null && coverage < 0.9) todo.push("the readings have gaps");

  let score: number | null = null;
  let grade: HealthModel["grade"] = "waiting";
  if (enough) {
    let points = 100;
    points -= Math.min(40, soilingPts * 3);
    if (coverage !== null) points -= Math.min(20, (1 - coverage) * 100);
    points -= Math.min(30, faultDays * 6);
    if (recent !== null && recent < 0.5) points -= 15;
    score = Math.max(0, Math.min(100, Math.round(points)));
    grade = score >= 85 ? "good" : score >= 65 ? "fair" : "poor";
  }

  const tone = (value: boolean, warn: boolean): Tone => (value ? "ok" : warn ? "warn" : "bad");
  const rows: Row[] = [
    { key: "pr", tone: recent === null ? "idle" : recent >= (baseline ?? recent) - 0.015 ? "ok" : "warn", bar: recent === null ? 0 : Math.min(1, recent) },
    { key: "temp", tone: tempLoss === null ? "idle" : tempLoss <= 0.1 ? "ok" : "warn", bar: tempLoss === null ? 0 : Math.min(1, tempLoss / 0.225) },
    { key: "soiling", tone: recent === null || baseline === null ? "idle" : soilingPts < SOILING_NUDGE ? "ok" : soilingPts < 6 ? "warn" : "bad", bar: Math.min(1, soilingPts / 8) },
    { key: "coverage", tone: coverage === null ? "idle" : tone(coverage >= 0.95, coverage >= 0.8), bar: coverage === null ? 0 : coverage },
    { key: "faults", tone: faultCount === 0 ? "ok" : "bad", bar: faultCount === 0 ? 1 : Math.max(0.1, 1 - faultDays / 10) },
  ];

  const centre = baseline ?? recent ?? 0.9;
  const week: WeekDay[] = series
    .filter((point) => point.date < today)
    .slice(-7)
    .map((point) => ({
      date: point.date,
      made: point.made,
      expected: point.expected,
      pr: point.pr,
      tone: point.pr === null ? "idle" : point.pr >= centre - 0.02 ? "ok" : point.pr >= centre - 0.06 ? "warn" : "bad",
      bar: point.pr === null ? 0 : Math.min(1, Math.max(0, (point.pr - (centre - 0.06)) / 0.12)),
    }));

  // Where today's energy goes, from what the sun delivers down to what was made.
  let energy: EnergySplit | null = null;
  const todayWeather = input.weather.get(today);
  if (todayWeather && todayWeather.potentialKwh > 0 && input.todayProjected !== null) {
    const potential = todayWeather.potentialKwh;
    const temperature = potential * todayWeather.tempLoss;
    const soiling = (potential - temperature) * (soilingPts / 100);
    const generated = Math.min(input.todayProjected, potential - temperature - soiling > 0 ? potential : input.todayProjected);
    energy = { potential, temperature, soiling, generated, wiring: Math.max(0, potential - temperature - soiling - generated) };
  }

  return { series, recent, baseline, band, event, soilingPts, soilingKwhDay, tempLoss, tempKwhDay, meanTempC, coverage, faultCount, faultDays, score, grade, todo, rows, week, energy, comparedDays };
}

/** "One thing to do: the panels are slowly getting dirty." */
export function headline(model: HealthModel): string {
  if (model.grade === "waiting") return "Needs about five days of readings and weather to compare.";
  if (!model.todo.length) return "Everything looks normal.";
  const count = NUMBER_WORDS[model.todo.length] ?? String(model.todo.length);
  return `${count} ${model.todo.length === 1 ? "thing" : "things"} to do: ${model.todo.join("; ")}.`;
}

export interface Cleaning {
  state: "suggested" | "snoozed" | "clear" | "waiting";
  title: string;
  badge: string;
  body: string;
  lastCleaned: string;
  gain: string;
  worth: string;
}

/** The value of a unit for the "worth" line: the flat rate, or the slab a typical home sits in. */
export function unitValue(settings: { tariff: "slabs" | "flat"; flatRate: number; slabs: Array<{ upTo: number | null; rate: number }>; cycleMonths: 1 | 2 }): number {
  if (settings.tariff === "flat") return settings.flatRate;
  const typical = 200 * settings.cycleMonths;
  const slab = settings.slabs.find((item) => item.upTo === null || typical <= item.upTo) ?? settings.slabs[settings.slabs.length - 1];
  return slab?.rate ?? 0;
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dayMonthShort = (date: string): string => `${Number(date.slice(8, 10))} ${SHORT[Number(date.slice(5, 7)) - 1]}`;

export function cleaningAdvice(input: {
  model: HealthModel;
  today: string;
  cleaned: string | null;
  snoozeUntil: string | null;
  value: number;
  /** Days ahead with no rain, from the forecast, or null when the server has none. */
  dryDays: number | null;
  rainOn: string | null;
}): Cleaning {
  const { model, today } = input;
  const lastCleaned = input.cleaned ? (daysBetween(input.cleaned, today) <= 0 ? "Today" : `${daysBetween(input.cleaned, today)} days ago`) : "Not recorded";
  const gainText = model.soilingKwhDay > 0.05 ? `≈ ${model.soilingKwhDay.toFixed(1)} kWh a day` : "Under 0.1 kWh a day";
  const rupees = model.soilingKwhDay * input.value;
  const worth = model.soilingKwhDay > 0.05 && input.value > 0 ? `≈ ₹${Math.max(1, Math.round(rupees))} a day` : "–";
  const base = { lastCleaned, gain: gainText, worth };
  if (model.grade === "waiting" || model.baseline === null) {
    return { ...base, state: "waiting", badge: "Suggested action", title: "Not enough history yet", body: "Once there are a few weeks of readings and weather to compare, this says when the panels are worth cleaning." };
  }
  const pts = model.soilingPts.toFixed(1);
  const since = model.event ? (model.event.kind === "rain" ? `since the rain on ${dayMonthShort(model.event.date)}` : `since they were cleaned on ${dayMonthShort(model.event.date)}`) : "from its best";
  if (model.soilingPts < SOILING_NUDGE) {
    return { ...base, state: "clear", badge: "No action needed", title: "Panels look clean", body: `Performance is within ${pts} points of where it stood ${model.event ? since.replace("since", "after") : "at its best"}. Nothing to do.` };
  }
  let weather = "";
  if (input.rainOn) weather = ` Rain is forecast on ${dayMonthShort(input.rainOn)}, which may wash them.`;
  else if (input.dryDays !== null && input.dryDays >= 3) weather = ` No rain is forecast for the next ${input.dryDays} days.`;
  const body = `Performance is down about ${pts} points ${since}.${weather} Dust is costing roughly ${model.soilingKwhDay.toFixed(1)} kWh a day.`;
  if (input.snoozeUntil && input.snoozeUntil > today) {
    return { ...base, state: "snoozed", badge: "Snoozed", title: "Clean the panels", body: `${body} Reminder set for ${dayMonthShort(input.snoozeUntil)}.` };
  }
  return { ...base, state: "suggested", badge: "Suggested action", title: "Clean the panels", body };
}
