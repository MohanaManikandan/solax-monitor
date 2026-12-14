/** Years as "YYYY" strings. */
export const YEAR_PATTERN = /^\d{4}$/;

export function yearOf(date: string): string {
  return date.slice(0, 4);
}

export function addYears(year: string, count: number): string {
  return String(Number(year) + count);
}

/** "2026-01" to "2026-12". */
export function monthsOf(year: string): string[] {
  return Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`);
}

export function clampYear(year: string, first: string, last: string): string {
  if (year < first) return first;
  if (year > last) return last;
  return year;
}
