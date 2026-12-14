import type { DaySummary } from "../api/bindings";
import { stampDate, stampHour, type Stamp } from "./calendar";

/**
 * How much of a day's solar yield had been made by `hour` (local time), 0 to 1.
 * Output follows a half sine between about 06:00 and 18:00, so the share made by
 * then is (1 − cos(πt)) / 2.
 */
export function daylightShare(hour: number): number {
  const t = Math.min(1, Math.max(0, (hour - 6) / 12));
  return (1 - Math.cos(Math.PI * t)) / 2;
}

/**
 * Cumulative solar yield, in kWh, up to a stamp. Days before it count in full and
 * the day itself by `daylightShare`. Today's yield is what the inverter has made so
 * far, so an earlier time today takes the matching share of that.
 */
export function makeSolarAt(rows: DaySummary[], today: string, nowHour: number): (stamp: Stamp) => number {
  const sorted = rows
    .filter((row) => typeof row.yield_kwh === "number" && Number.isFinite(row.yield_kwh))
    .map((row) => ({ date: row.date, kwh: row.yield_kwh as number }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const nowShare = Math.max(1e-6, daylightShare(nowHour));
  return (stamp) => {
    const date = stampDate(stamp);
    const hour = stampHour(stamp);
    let sum = 0;
    for (const day of sorted) {
      if (day.date < date) sum += day.kwh;
      else if (day.date === date) {
        const share = daylightShare(hour);
        sum += date === today ? day.kwh * Math.min(1, share / nowShare) : day.kwh * share;
      } else break;
    }
    return sum;
  };
}

/** The first day that has a yield, which is as far back as solar figures can go. */
export function firstYieldDate(rows: DaySummary[]): string | null {
  let first: string | null = null;
  for (const row of rows) if (typeof row.yield_kwh === "number" && (first === null || row.date < first)) first = row.date;
  return first;
}
