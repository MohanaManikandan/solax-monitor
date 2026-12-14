/** Months as "YYYY-MM" strings, and the days inside them. */

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(month: string, count: number): string {
  const [year, number] = month.split("-").map(Number);
  const index = year * 12 + (number - 1) + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function daysIn(month: string): number {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
}

/** Every date of the month, in order. */
export function datesOf(month: string): string[] {
  return Array.from({ length: daysIn(month) }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}

/** "December 2026". */
export function monthTitle(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return `${MONTH_NAMES[number - 1]} ${year}`;
}

/** "December". */
export function monthName(month: string): string {
  return MONTH_NAMES[Number(month.slice(5, 7)) - 1];
}

/** "Dec". */
export function monthShort(month: string): string {
  return SHORT[Number(month.slice(5, 7)) - 1];
}

/** "7 Dec" from "2026-12-07". */
export function dayMonth(date: string): string {
  return `${Number(date.slice(8, 10))} ${SHORT[Number(date.slice(5, 7)) - 1]}`;
}

/** 0 for Sunday to 6 for Saturday. */
export function weekdayOf(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** The month within [first, last] that is closest to `month`. */
export function clampMonth(month: string, first: string, last: string): string {
  if (month < first) return first;
  if (month > last) return last;
  return month;
}
