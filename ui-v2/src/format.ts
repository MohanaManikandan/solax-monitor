/** Formatting helpers. `localDate` is also used by the API layer's demo transport. */

export const DASH = "–";

export function num(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return value.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** The registry writes Celsius as "C"; the screen says °C. */
export function unitLabel(unit: string): string {
  if (unit === "C") return "°C";
  if (unit === "F") return "°F";
  return unit;
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** The local calendar day of a timestamp (seconds), YYYY-MM-DD, in `timezone`. */
export function localDate(ts: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts * 1000));
}

/** 24-hour clock time, 06:27, in `timezone`. For values that are parsed again; `clock` is for showing. */
export function clock24(ts: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ts * 1000));
}

let twelveHour = false;

/** Settings → Display → 24-hour time. Everything shown with `clock` follows it. */
export function setTwelveHour(on: boolean): void {
  twelveHour = on;
}

export function isTwelveHour(): boolean {
  return twelveHour;
}

/** "6:27 am" from "06:27". */
export function twelveHourOf(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}\u00a0${hour < 12 ? "am" : "pm"}`;
}

/** The time of day to show: 06:27, or 6:27 am when the person prefers a 12-hour clock. */
export function clock(ts: number, timezone: string): string {
  const time = clock24(ts, timezone);
  return twelveHour ? twelveHourOf(time) : time;
}

/** Whole hour of the day, 0–23, in `timezone`. */
export function hourOf(ts: number, timezone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" }).format(new Date(ts * 1000)));
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Wed 9 Dec 2026" from "2026-12-09". */
export function dayLabel(date: string, withYear = true): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return `${weekday} ${day} ${MONTHS[month - 1]}${withYear ? " " + year : ""}`;
}

/** "9 Dec 2026" from "2026-12-09". */
export function shortDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return year && month && day ? `${day} ${MONTHS[month - 1]} ${year}` : date;
}

/** "5 h 55 min". */
export function duration(seconds: number): string {
  const minutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** "193.4 MB", counting in 1,024s. */
export function bytes(count: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = count;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${num(value, unit >= 2 ? 1 : 0)} ${units[unit]}`;
}

export function capitalise(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** Escapes text for use inside an HTML template string. */
export function esc(text: unknown): string {
  return String(text ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}
