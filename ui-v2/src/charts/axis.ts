import { clock24, isTwelveHour } from "../format";

/** "6 am" when there is room, "6" when there is not. Noon and midnight say so. */
function twelveLabel(time: string, long: boolean): string {
  const hour = Number(time.slice(0, 2));
  const number = hour % 12 || 12;
  return long ? `${number} ${hour < 12 ? "am" : "pm"}` : String(number);
}

export interface Tick {
  t: number;
  label: string;
}

/**
 * Hour marks along the time axis. They thin to every second or third hour
 * when the plot is narrow, and drop the ":00" when it is tighter still.
 * `dayFrom` is local midnight, so a whole number of hours after it is a
 * local hour in any time zone that keeps whole-hour offsets from it.
 */
export function hourTicks(dayFrom: number, tMin: number, tMax: number, plotWidth: number, k: number, timezone: string): Tick[] {
  const hours = Math.max(1, (tMax - tMin) / 3600);
  let step = 1;
  while (plotWidth / (hours / step) < 34 * k && step < 6) step += step === 1 ? 1 : step === 2 ? 1 : 3;
  const long = plotWidth / (hours / step) >= 50 * k;
  const out: Tick[] = [];
  const firstHour = Math.ceil((tMin - dayFrom) / 3600 - 1e-9);
  for (let hour = firstHour; dayFrom + hour * 3600 <= tMax + 1; hour++) {
    if (hour % step !== 0) continue;
    const t = dayFrom + hour * 3600;
    const text = clock24(t, timezone);
    out.push({ t, label: isTwelveHour() ? twelveLabel(text, long) : long ? text : text.slice(0, 2) });
  }
  return out;
}
