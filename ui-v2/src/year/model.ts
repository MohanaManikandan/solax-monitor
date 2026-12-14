import type { DaySummary, Projection } from "../api/bindings";
import { datesOf, monthName, monthOf } from "../month/calendar";
import { monthsOf } from "./calendar";

/** How much of a month the readings cover. */
export type MonthState = "none" | "partial" | "full" | "current";

export interface YearMonth {
  month: string;
  index: number;
  days: number;
  /** What the month has made, with today's partial day included. */
  total: number;
  /** Days with readings, today included. */
  recorded: number;
  /** Days with readings that are over. */
  completed: number;
  /** Average per finished day, or today's so far when none is over. */
  average: number | null;
  /** Where the current month is heading. */
  projected: number | null;
  state: MonthState;
  limitSeconds: number | null;
  derateCount: number | null;
  derateSeconds: number | null;
  /** Finished days, in order. */
  daily: Array<{ date: string; kwh: number }>;
}

export interface YearModel {
  year: string;
  months: YearMonth[];
  total: number;
  recorded: number;
  completed: number;
  /** The first day of this year with readings. */
  firstDate: string | null;
  /** Average per finished day over the year. */
  average: number | null;
  best: { date: string; kwh: number } | null;
  lowest: { date: string; kwh: number } | null;
  /** The best month among those fully recorded and over. */
  bestMonth: { month: string; kwh: number } | null;
  /** The current month, when it is on course to beat the best finished one. */
  onTrack: { month: string; projected: number } | null;
  /** The month with the best daily average, and the runner-up. */
  rate: Array<{ month: string; average: number }>;
  peak: { watts: number; date: string; at: number | null } | null;
  limitSeconds: number | null;
  mostAtLimit: { date: string; seconds: number } | null;
  derateCount: number | null;
  derateSeconds: number | null;
  mostDerated: { date: string; count: number } | null;
  faultDays: string[];
  specificYield: number | null;
  co2Kg: number;
  /** Where the year is heading, if the current month and the rest of the year hold their average. */
  yearEnd: number | null;
  /** The month the estimate leans on. */
  yearEndBasis: string | null;
  isCurrent: boolean;
  today: string;
  /** Lifetime yield at the last reading of the year, if known. */
  lifetimeKwh: number | null;
  /** The part of the lifetime yield that came before the readings began. */
  beforeReadings: number | null;
}

export interface YearInput {
  year: string;
  rows: DaySummary[];
  today: string;
  capacity: { kw: number };
  co2KgPerKwh: number;
  projection: Projection | null;
  /** The earliest day with readings anywhere, so that the part before them can be told. */
  earliestDate: string | null;
  /** Lifetime yield from the live reading, for the current year. */
  liveLifetimeKwh: number | null;
}

const withReadings = (row: DaySummary) => row.samples > 0 && row.yield_kwh !== null;

function mean(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

/** Everything the Year screen shows, worked out from the days' summaries. */
export function buildYear(input: YearInput): YearModel {
  const { year, today } = input;
  const isCurrent = year === today.slice(0, 4);
  const byDate = new Map(input.rows.filter((row) => row.date.startsWith(year)).map((row) => [row.date, row]));
  const currentMonth = monthOf(today);

  const months: YearMonth[] = monthsOf(year).map((month, index) => {
    const dates = datesOf(month);
    const rows = dates.map((date) => byDate.get(date)).filter((row): row is DaySummary => Boolean(row) && withReadings(row as DaySummary));
    const done = rows.filter((row) => row.date < today);
    const todayRow = rows.find((row) => row.date === today) ?? null;
    const total = rows.reduce((sum, row) => sum + (row.yield_kwh as number), 0);
    const average = mean(done.map((row) => row.yield_kwh as number)) ?? (todayRow ? (todayRow.yield_kwh as number) : null);
    const isNow = month === currentMonth;
    let state: MonthState = "none";
    if (rows.length > 0) state = isNow ? "current" : rows.length >= dates.length - 1 && month < currentMonth ? "full" : "partial";
    const limited = rows.filter((row) => row.limit_seconds != null);
    const derated = rows.filter((row) => row.derate_count != null);
    return {
      month,
      index,
      days: dates.length,
      total,
      recorded: rows.length,
      completed: done.length,
      average,
      projected: null,
      state,
      limitSeconds: limited.length ? limited.reduce((sum, row) => sum + (row.limit_seconds as number), 0) : null,
      derateCount: derated.length ? derated.reduce((sum, row) => sum + (row.derate_count as number), 0) : null,
      derateSeconds: derated.length ? derated.reduce((sum, row) => sum + (row.derate_seconds ?? 0), 0) : null,
      daily: done.map((row) => ({ date: row.date, kwh: row.yield_kwh as number })),
    };
  });

  // The current month's total at its own pace, as the Month screen works it out.
  const now = months.find((entry) => entry.month === currentMonth && isCurrent) ?? null;
  if (now && now.average !== null && now.completed >= 2) {
    const dates = datesOf(now.month);
    const daysAfter = dates.filter((date) => date > today).length;
    const todayRow = byDate.get(today);
    const soFar = todayRow && withReadings(todayRow) ? (todayRow.yield_kwh as number) : 0;
    const doneTotal = now.total - soFar;
    let todayExpected: number;
    if (input.projection?.state === "finished") todayExpected = input.projection.yield_kwh;
    else if (input.projection?.state === "on_pace") todayExpected = Math.max(soFar, input.projection.expected_kwh);
    else todayExpected = Math.max(soFar, now.average);
    now.projected = doneTotal + todayExpected + now.average * daysAfter;
  }

  const recordedMonths = months.filter((entry) => entry.state !== "none");
  const days = recordedMonths.flatMap((entry) => entry.daily);
  const total = months.reduce((sum, entry) => sum + entry.total, 0);
  const recorded = months.reduce((sum, entry) => sum + entry.recorded, 0);
  const completed = months.reduce((sum, entry) => sum + entry.completed, 0);
  const average = mean(days.map((day) => day.kwh)) ?? (now?.average ?? null);

  const sorted = [...days].sort((a, b) => a.kwh - b.kwh || a.date.localeCompare(b.date));
  const best = sorted.length ? sorted[sorted.length - 1] : null;
  const lowest = sorted.length ? sorted[0] : null;

  const full = months.filter((entry) => entry.state === "full");
  const pool = full.length ? full : months.filter((entry) => entry.state === "partial");
  const topMonth = pool.length ? pool.reduce((a, b) => (b.total > a.total ? b : a)) : null;
  const bestMonth = topMonth ? { month: topMonth.month, kwh: topMonth.total } : null;
  const onTrack = now && now.projected !== null && bestMonth && now.projected > bestMonth.kwh ? { month: now.month, projected: now.projected } : null;

  const rate = months
    .filter((entry) => entry.average !== null && entry.state !== "none" && entry.completed + (entry.state === "current" ? 1 : 0) >= 1)
    .map((entry) => ({ month: entry.month, average: entry.average as number }))
    .sort((a, b) => b.average - a.average);

  let peak: YearModel["peak"] = null;
  let limitSeconds: number | null = null;
  let mostAtLimit: YearModel["mostAtLimit"] = null;
  let derateCount: number | null = null;
  let derateSeconds: number | null = null;
  let mostDerated: YearModel["mostDerated"] = null;
  const readings = [...byDate.values()].filter((row) => row.samples > 0).sort((a, b) => a.date.localeCompare(b.date));
  for (const row of readings) {
    if (row.peak_power_w !== null && (peak === null || row.peak_power_w > peak.watts)) peak = { watts: row.peak_power_w, date: row.date, at: row.peak_at };
    if (row.limit_seconds != null) {
      limitSeconds = (limitSeconds ?? 0) + row.limit_seconds;
      if (mostAtLimit === null || row.limit_seconds > mostAtLimit.seconds) mostAtLimit = { date: row.date, seconds: row.limit_seconds };
    }
    if (row.derate_count != null) {
      derateCount = (derateCount ?? 0) + row.derate_count;
      derateSeconds = (derateSeconds ?? 0) + (row.derate_seconds ?? 0);
      if (row.derate_count > 0 && (mostDerated === null || row.derate_count > mostDerated.count)) mostDerated = { date: row.date, count: row.derate_count };
    }
  }

  // The year's end: this month at its projection, and every later day at this month's average.
  let yearEnd: number | null = null;
  let yearEndBasis: string | null = null;
  if (isCurrent && now && now.projected !== null && now.average !== null) {
    const after = months.filter((entry) => entry.month > now.month).reduce((sum, entry) => sum + entry.days, 0);
    yearEnd = total - now.total + now.projected + now.average * after;
    yearEndBasis = now.month;
  }

  const kw = input.capacity.kw;
  const lastLifetime = [...readings].reverse().find((row) => row.lifetime_kwh != null)?.lifetime_kwh ?? null;
  const lifetimeKwh = isCurrent && input.liveLifetimeKwh != null ? input.liveLifetimeKwh : lastLifetime;
  const firstDate = recordedMonths.length ? readings.find((row) => withReadings(row))?.date ?? null : null;
  const ownsStart = input.earliestDate !== null && firstDate !== null && input.earliestDate.slice(0, 4) === year;
  const beforeReadings = lifetimeKwh !== null && ownsStart && isCurrent ? Math.max(0, lifetimeKwh - total) : null;

  return {
    year,
    months,
    total,
    recorded,
    completed,
    firstDate,
    average,
    best,
    lowest,
    bestMonth,
    onTrack,
    rate,
    peak,
    limitSeconds,
    mostAtLimit,
    derateCount,
    derateSeconds,
    mostDerated,
    faultDays: readings.filter((row) => row.fault_readings > 0).map((row) => row.date),
    specificYield: kw > 0 ? total / kw : null,
    co2Kg: total * input.co2KgPerKwh,
    yearEnd,
    yearEndBasis,
    isCurrent,
    today,
    lifetimeKwh,
    beforeReadings,
  };
}

export interface YearInsight {
  kind: "warn" | "good" | "info";
  icon: "up" | "sun" | "thermo" | "cloud" | "alert" | "pulse";
  title: string;
  body: string;
}

const percent = (value: number) => Math.round(Math.abs(value));

/** What is worth a look this year, worked out from its own figures. At most four. */
export function yearInsights(model: YearModel, options: { decimals: number; unit: string }): YearInsight[] {
  const out: YearInsight[] = [];
  const kwh = (value: number) => `${value.toFixed(options.decimals)} ${options.unit}`;
  const { best, lowest, average, bestMonth, onTrack } = model;
  const name = (month: string) => monthName(month);
  const byMonth = new Map(model.months.map((entry) => [entry.month, entry]));

  if (model.faultDays.length) {
    out.push({
      kind: "warn",
      icon: "alert",
      title: model.faultDays.length === 1 ? "A fault was reported" : `Faults on ${model.faultDays.length} days`,
      body: `The inverter reported a fault on ${model.faultDays.slice(0, 3).map((date) => `${Number(date.slice(8))} ${name(date.slice(0, 7)).slice(0, 3)}`).join(", ")}${model.faultDays.length > 3 ? " and more" : ""}.`,
    });
  }

  if (onTrack && bestMonth) {
    const change = ((onTrack.projected - bestMonth.kwh) / bestMonth.kwh) * 100;
    out.push({
      kind: "good",
      icon: "up",
      title: `${name(onTrack.month)} could be the best month`,
      body: `≈ ${Math.round(onTrack.projected)} ${options.unit} projected against ${name(bestMonth.month)}'s ${bestMonth.kwh.toFixed(options.decimals)}, about ${Math.max(1, percent(change))}% more, if the ${(byMonth.get(onTrack.month)?.average ?? 0).toFixed(1)} ${options.unit}/day average holds.`,
    });
  } else if (bestMonth) {
    out.push({
      kind: "good",
      icon: "up",
      title: `${name(bestMonth.month)} was the best month`,
      body: `${bestMonth.kwh.toFixed(options.decimals)} ${options.unit}${average !== null && model.months.filter((entry) => entry.state !== "none").length >= 3 ? `, against ${Math.round((model.total / Math.max(1, model.recorded)) * 30)} ${options.unit} for a typical 30 days this year` : ""}.`,
    });
  }

  // The month with the best daily rate can differ from the one with the biggest total.
  const topRate = model.rate[0];
  if (topRate && bestMonth && topRate.month !== bestMonth.month) {
    const holder = byMonth.get(bestMonth.month);
    const leader = byMonth.get(topRate.month);
    if (holder?.average != null && leader) {
      const sentence = leader.state === "current" || leader.state === "partial"
        ? `${name(bestMonth.month)} wins on totals only because it has ${holder.days} full days behind it.`
        : `${name(bestMonth.month)} wins on totals because it is the longer month.`;
      out.push({
        kind: "info",
        icon: "sun",
        title: `Per day, ${name(topRate.month)} ${leader.state === "current" ? "already tops" : "beats"} ${name(bestMonth.month)}`,
        body: `${topRate.average.toFixed(1)} ${options.unit}/day against ${holder.average.toFixed(1)}. ${sentence}`,
      });
    }
  }

  if (best && model.mostDerated && model.mostDerated.date === best.date && model.derateCount) {
    out.push({
      kind: "info",
      icon: "thermo",
      title: "Best day was also the hottest",
      body: `${best.date.slice(8).replace(/^0/, "")} ${name(best.date.slice(0, 7)).slice(0, 3)} gave ${kwh(best.kwh)} and is also the day heat derating lasted longest. ${model.derateCount} events in the year.`,
    });
  }

  if (lowest && average !== null && model.completed >= 5 && lowest.kwh < average * 0.5) {
    out.push({
      kind: "info",
      icon: "cloud",
      title: "One washout",
      body: `${Number(lowest.date.slice(8))} ${name(lowest.date.slice(0, 7)).slice(0, 3)} produced ${kwh(lowest.kwh)}, ${percent(((lowest.kwh - average) / average) * 100)}% under the ${average.toFixed(1)} ${options.unit}/day average. Worth checking it was weather, not an outage.`,
    });
  }

  if (out.length < 4 && model.derateCount) {
    out.push({
      kind: "info",
      icon: "thermo",
      title: "Heat derating",
      body: `${model.derateCount} derating ${model.derateCount === 1 ? "event" : "events"} this year${model.mostDerated ? `, the most on ${Number(model.mostDerated.date.slice(8))} ${name(model.mostDerated.date.slice(0, 7)).slice(0, 3)}` : ""}.`,
    });
  }
  return out.slice(0, 4);
}

