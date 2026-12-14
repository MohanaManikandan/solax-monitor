/**
 * Dates and times for the Savings screen. A "stamp" is a local date and time at
 * the site, "YYYY-MM-DDTHH:mm", which is what a datetime-local field holds. Meter
 * readings are written down by hand in local time, so no zone is carried.
 */
import { addDays, daysBetween } from "../periods";
import { addMonths, daysIn, monthOf } from "../month/calendar";

export type Stamp = string;

export const STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const stampDate = (stamp: Stamp): string => stamp.slice(0, 10);

/** The hour of the day as a fraction: 08:30 is 8.5. */
export function stampHour(stamp: Stamp): number {
  return Number(stamp.slice(11, 13)) + Number(stamp.slice(14, 16)) / 60;
}

export function makeStamp(date: string, hour = 0): Stamp {
  const whole = Math.floor(hour);
  const minutes = Math.round((hour - whole) * 60);
  return `${date}T${String(whole).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** Milliseconds, reading the stamp as UTC. Only differences between stamps mean anything. */
export function stampMs(stamp: Stamp): number {
  const [date, time] = stamp.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = (time ?? "00:00").split(":").map(Number);
  return Date.UTC(year, month - 1, day, hour, minute);
}

export function stampFromMs(ms: number): Stamp {
  return new Date(ms).toISOString().slice(0, 16);
}

/** Days, with fractions, from one stamp to another. */
export function elapsedDays(from: Stamp, to: Stamp): number {
  return (stampMs(to) - stampMs(from)) / 86_400_000;
}

/** "10 Dec" from "2026-12-10". */
export function dayMonthOf(date: string): string {
  return `${Number(date.slice(8, 10))} ${SHORT[Number(date.slice(5, 7)) - 1]}`;
}

/** "10 Dec · 08:00", or "Today · 12:40" for today. */
export function stampLabel(stamp: Stamp, today?: string): string {
  const date = stampDate(stamp);
  return `${date === today ? "Today" : dayMonthOf(date)} · ${stamp.slice(11, 16)}`;
}

export interface Cycle {
  /** First day. */
  start: string;
  /** Last day, inclusive. */
  end: string;
  days: number;
  months: number;
}

/** The cycle that begins on `start` and lasts `months` calendar months. */
export function cycleFrom(start: string, months: number): Cycle {
  const first = monthOf(start);
  const nextStart = `${addMonths(first, months)}-${start.slice(8, 10)}`;
  const end = addDays(nextStart, -1);
  return { start, end, days: daysBetween(start, nextStart), months };
}

export function nextCycleStart(cycle: Cycle): string {
  return addDays(cycle.end, 1);
}

/** "1 Nov – 31 Dec". */
export function cycleLabel(cycle: Pick<Cycle, "start" | "end">): string {
  return `${dayMonthOf(cycle.start)} – ${dayMonthOf(cycle.end)}`;
}

/** The first day of the billing period that contains `date`, if cycles run in steps of `months` from `anchor`. */
export function cycleStartFor(date: string, anchor: string, months: number): string {
  const a = Number(anchor.slice(0, 4)) * 12 + Number(anchor.slice(5, 7)) - 1;
  const d = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
  const steps = Math.floor((d - a) / months);
  const month = addMonths(monthOf(anchor), steps * months);
  return `${month}-${String(Math.min(Number(anchor.slice(8, 10)), daysIn(month))).padStart(2, "0")}`;
}

/** The April the financial year containing `date` began in, as "YYYY-04". */
export function financialYearStart(date: string): string {
  const year = Number(date.slice(0, 4));
  return `${Number(date.slice(5, 7)) >= 4 ? year : year - 1}-04`;
}

/** The twelve months of the financial year, April to March. */
export function financialMonths(date: string): string[] {
  const first = financialYearStart(date);
  return Array.from({ length: 12 }, (_, index) => addMonths(first, index));
}

/** The next 31 March on or after `date`, which is when banked units lapse. */
export function nextLapse(date: string): string {
  const year = Number(date.slice(0, 4));
  return `${Number(date.slice(5, 7)) <= 3 ? year : year + 1}-03-31`;
}
