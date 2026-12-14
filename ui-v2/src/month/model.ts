import type { DaySummary, Projection } from "../api/bindings";
import { dayMonth, daysIn, datesOf, monthName, monthOf, weekdayOf } from "./calendar";

export type CellState = "done" | "today" | "future" | "missing";

export interface Cell {
  date: string;
  day: number;
  weekday: number;
  /** Energy for the day; today's is what it has made so far. */
  kwh: number | null;
  state: CellState;
}

export interface Capacity {
  kw: number;
}

export interface Extremes {
  best: { date: string; kwh: number } | null;
  lowest: { date: string; kwh: number } | null;
}

export interface Forecast {
  expected: number;
  low: number;
  high: number;
  /** Days after today. */
  daysAfter: number;
  /** What today is expected to end at. */
  todayExpected: number;
}

export interface MonthModel {
  month: string;
  cells: Cell[];
  /** What the month has made, with today's partial day included. */
  total: number;
  /** Days with readings, today included. */
  recorded: number;
  /** Days with readings that are over. */
  completed: number;
  /** The average over completed days, or today's so far when none is over. */
  average: number | null;
  /** The spread of completed days, in kWh. */
  spread: number | null;
  /** This month's average per day against the previous month's, in percent. */
  versusPrevious: number | null;
  previous: { month: string; average: number | null; total: number; recorded: number; days: number; daily: Array<{ date: string; kwh: number }> } | null;
  best: Extremes["best"];
  lowest: Extremes["lowest"];
  peak: { watts: number; date: string; at: number | null } | null;
  limitSeconds: number | null;
  mostAtLimit: { date: string; seconds: number } | null;
  derateCount: number | null;
  derateSeconds: number | null;
  mostDerated: { date: string; count: number } | null;
  faultDays: string[];
  /** One entry per day with readings, in date order: what the small charts on the tiles draw. */
  daily: Array<{ date: string; kwh: number | null; limitSeconds: number | null; derateCount: number | null; today: boolean }>;
  specificYield: number | null;
  co2Kg: number;
  /** Where the month is going. Null once it is over, or before there is a pattern. */
  forecast: Forecast | null;
  /** The day of the month today is, or the month's length once it is over. */
  elapsed: number;
  daysInMonth: number;
  isCurrent: boolean;
  today: string;
}

export interface ModelInput {
  month: string;
  rows: DaySummary[];
  previousMonth: string;
  previousRows: DaySummary[];
  today: string;
  capacity: Capacity;
  co2KgPerKwh: number;
  projection: Projection | null;
}

const withReadings = (row: DaySummary) => row.samples > 0 && row.yield_kwh !== null;

function mean(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function spreadOf(values: number[]): number | null {
  if (values.length < 3) return null;
  const centre = mean(values) as number;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - centre) ** 2, 0) / (values.length - 1));
}

/** Everything the Month screen shows, worked out from the days' summaries. */
export function buildMonth(input: ModelInput): MonthModel {
  const { month, today } = input;
  const dates = datesOf(month);
  const byDate = new Map(input.rows.map((row) => [row.date, row]));
  const isCurrent = monthOf(today) === month;
  const isPast = month < monthOf(today);

  const cells: Cell[] = dates.map((date) => {
    const row = byDate.get(date);
    const base = { date, day: Number(date.slice(8)), weekday: weekdayOf(date) };
    if (date > today) return { ...base, kwh: null, state: "future" as const };
    if (row && withReadings(row)) return { ...base, kwh: row.yield_kwh, state: date === today ? ("today" as const) : ("done" as const) };
    return { ...base, kwh: null, state: "missing" as const };
  });

  const recordedCells = cells.filter((cell) => cell.kwh !== null);
  const completedCells = recordedCells.filter((cell) => cell.state === "done");
  const total = recordedCells.reduce((sum, cell) => sum + (cell.kwh as number), 0);
  const completedValues = completedCells.map((cell) => cell.kwh as number);
  const todayCell = cells.find((cell) => cell.state === "today") ?? null;
  const average = mean(completedValues) ?? (todayCell?.kwh ?? null);

  const previousCompleted = input.previousRows.filter((row) => withReadings(row) && row.date < today);
  const previousValues = previousCompleted.map((row) => row.yield_kwh as number);
  const previousAverage = mean(previousValues);

  const sorted = [...completedCells].sort((a, b) => (a.kwh as number) - (b.kwh as number) || a.date.localeCompare(b.date));
  const best = sorted.length ? { date: sorted[sorted.length - 1].date, kwh: sorted[sorted.length - 1].kwh as number } : null;
  const lowest = sorted.length ? { date: sorted[0].date, kwh: sorted[0].kwh as number } : null;

  const readings = input.rows.filter((row) => row.samples > 0 && row.date >= dates[0] && row.date <= dates[dates.length - 1]);
  let peak: MonthModel["peak"] = null;
  let limitSeconds: number | null = null;
  let mostAtLimit: MonthModel["mostAtLimit"] = null;
  let derateCount: number | null = null;
  let derateSeconds: number | null = null;
  let mostDerated: MonthModel["mostDerated"] = null;
  for (const row of readings) {
    if (row.peak_power_w !== null && (peak === null || row.peak_power_w > peak.watts)) {
      peak = { watts: row.peak_power_w, date: row.date, at: row.peak_at };
    }
    // A server that predates these figures leaves them out.
    if (row.limit_seconds != null) {
      limitSeconds = (limitSeconds ?? 0) + row.limit_seconds;
      if (mostAtLimit === null || row.limit_seconds > mostAtLimit.seconds) mostAtLimit = { date: row.date, seconds: row.limit_seconds };
    }
    if (row.derate_count != null) {
      derateCount = (derateCount ?? 0) + row.derate_count;
      derateSeconds = (derateSeconds ?? 0) + (row.derate_seconds ?? 0);
      if (row.derate_count > 0 && (mostDerated === null || row.derate_count > mostDerated.count)) {
        mostDerated = { date: row.date, count: row.derate_count };
      }
    }
  }

  const spread = spreadOf(completedValues);
  let forecast: Forecast | null = null;
  if (isCurrent && completedValues.length >= 2 && average !== null) {
    const daysAfter = dates.filter((date) => date > today).length;
    const doneTotal = completedValues.reduce((sum, value) => sum + value, 0);
    const soFar = todayCell?.kwh ?? 0;
    let todayExpected: number;
    let todayOpen = true;
    if (input.projection?.state === "finished") {
      todayExpected = input.projection.yield_kwh;
      todayOpen = false;
    } else if (input.projection?.state === "on_pace") {
      todayExpected = Math.max(soFar, input.projection.expected_kwh);
    } else if (todayCell === null) {
      // No readings yet today, and none expected until the sun is up.
      todayExpected = average;
    } else {
      todayExpected = Math.max(soFar, average);
    }
    const expected = doneTotal + todayExpected + average * daysAfter;
    const uncertain = daysAfter + (todayOpen ? 1 : 0);
    const band = (spread ?? 0) * Math.sqrt(uncertain);
    forecast = { expected, low: Math.max(total, expected - band), high: expected + band, daysAfter, todayExpected };
  }

  const kw = input.capacity.kw;
  return {
    month,
    cells,
    total,
    recorded: recordedCells.length,
    completed: completedCells.length,
    average,
    spread,
    versusPrevious: average !== null && previousAverage !== null && previousAverage > 0 ? ((average - previousAverage) / previousAverage) * 100 : null,
    previous: {
      month: input.previousMonth,
      average: previousAverage,
      total: input.previousRows.filter(withReadings).reduce((sum, row) => sum + (row.yield_kwh as number), 0),
      recorded: input.previousRows.filter(withReadings).length,
      days: daysIn(input.previousMonth),
      daily: previousCompleted.map((row) => ({ date: row.date, kwh: row.yield_kwh as number })),
    },
    best,
    lowest,
    peak,
    limitSeconds,
    mostAtLimit,
    derateCount,
    derateSeconds,
    mostDerated,
    faultDays: readings.filter((row) => row.fault_readings > 0).map((row) => row.date),
    daily: [...readings]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((row) => ({ date: row.date, kwh: row.yield_kwh, limitSeconds: row.limit_seconds ?? null, derateCount: row.derate_count ?? null, today: row.date === today })),
    specificYield: kw > 0 ? total / kw : null,
    co2Kg: total * input.co2KgPerKwh,
    forecast,
    elapsed: isPast ? dates.length : isCurrent ? Number(today.slice(8)) : 0,
    daysInMonth: dates.length,
    isCurrent,
    today,
  };
}

/** A running total by day: one value for each day up to the last with readings. */
export function cumulative(cells: Cell[]): number[] {
  const out: number[] = [];
  let sum = 0;
  let last = -1;
  cells.forEach((cell, index) => {
    if (cell.kwh !== null) last = index;
  });
  for (let index = 0; index <= last; index++) {
    sum += cells[index].kwh ?? 0;
    out.push(sum);
  }
  return out;
}

export interface Insight {
  kind: "warn" | "good" | "info";
  icon: "cloud" | "alert" | "triangle" | "pulse" | "up" | "down";
  title: string;
  body: string;
}

const percent = (value: number) => Math.round(Math.abs(value));

/** What is worth a look this month, worked out from its own figures. At most four. */
export function insightsFor(model: MonthModel, options: { limitW: number; ratingW: number; decimals: number; unit: string }): Insight[] {
  const out: Insight[] = [];
  const { average, lowest, peak } = model;
  const kwh = (value: number) => `${value.toFixed(options.decimals)} ${options.unit}`;
  const watts = (value: number) => `${Math.round(value).toLocaleString()} W`;
  const previousName = model.previous ? monthName(model.previous.month) : "";

  if (model.faultDays.length) {
    const days = model.faultDays;
    out.push({
      kind: "warn",
      icon: "alert",
      title: days.length === 1 ? `A fault on ${dayMonth(days[0])}` : `Faults on ${days.length} days`,
      body: days.length === 1 ? "The inverter reported a fault that day." : `The inverter reported faults on ${days.slice(0, 3).map(dayMonth).join(", ")}${days.length > 3 ? " and more" : ""}.`,
    });
  }

  if (lowest && average !== null && model.completed >= 3 && lowest.kwh < average * 0.85) {
    const sameDayPeak = peak && peak.date === lowest.date;
    out.push({
      kind: "info",
      icon: "cloud",
      title: `${dayMonth(lowest.date)} was the weak spot`,
      body: `${kwh(lowest.kwh)}, ${percent(((lowest.kwh - average) / average) * 100)}% under your average.` + (sameDayPeak ? ` The same day set the month's peak power (${watts((peak as { watts: number }).watts)}).` : ""),
    });
  }

  if (peak && options.limitW > 0 && peak.watts > options.limitW) {
    out.push({
      kind: "info",
      icon: "triangle",
      title: "Peak is above the limit marker",
      body: `${watts(peak.watts)} against a ${(options.limitW / 1000).toFixed(2)} kW limit and ${watts(options.ratingW)} rated. Worth confirming which ceiling the inverter really enforces.`,
    });
  }

  if (average !== null && model.completed >= 5) {
    const values = model.cells.filter((cell) => cell.state === "done").map((cell) => cell.kwh as number);
    const within = values.filter((value) => Math.abs(value - average) <= average * 0.15).length;
    if (within / values.length >= 0.75) {
      const outliers = model.cells.filter((cell) => cell.state === "done" && Math.abs((cell.kwh as number) - average) > average * 0.15);
      out.push({
        kind: "info",
        icon: "pulse",
        title: "A steady month",
        body: `${within} of ${values.length} days landed within 15% of the average.` + (outliers.length === 1 ? ` ${dayMonth(outliers[0].date)} is the only outlier.` : ""),
      });
    }
  }

  const previous = model.previous;
  if (previous && previous.total > 0) {
    const longer = daysIn(model.month) - previous.days;
    const lengths = longer === 0 ? "" : ` over a month that is ${Math.abs(longer)} day${Math.abs(longer) === 1 ? "" : "s"} ${longer > 0 ? "longer" : "shorter"}`;
    if (model.forecast) {
      const change = ((model.forecast.expected - previous.total) / previous.total) * 100;
      if (Math.abs(change) >= 1) {
        out.push({
          kind: change > 0 ? "good" : "info",
          icon: change > 0 ? "up" : "down",
          title: change > 0 ? `On course to beat ${previousName}` : `Running behind ${previousName}`,
          body: `≈ ${Math.round(model.forecast.expected)} ${options.unit} projected against ${Math.round(previous.total)} ${options.unit} in ${previousName}, ${percent(change)}% ${change > 0 ? "more" : "less"}${lengths}.`,
        });
      }
    } else if (!model.isCurrent && previous.recorded >= previous.days - 1 && model.recorded >= model.daysInMonth - 1) {
      const change = ((model.total - previous.total) / previous.total) * 100;
      if (Math.abs(change) >= 1) {
        out.push({
          kind: change > 0 ? "good" : "info",
          icon: change > 0 ? "up" : "down",
          title: change > 0 ? `Better than ${previousName}` : `Below ${previousName}`,
          body: `${Math.round(model.total)} ${options.unit} against ${Math.round(previous.total)} ${options.unit} in ${previousName}, ${percent(change)}% ${change > 0 ? "more" : "less"}${lengths}.`,
        });
      }
    }
  }

  return out.slice(0, 4);
}
