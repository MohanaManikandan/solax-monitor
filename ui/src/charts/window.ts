export interface WindowInput {
  timestamps: number[];
  producing: Array<number | null> | null;
  isToday: boolean;
  dayStart: number;
  nowSeconds: number;
  /** Where today's projected path ends, when there is one. */
  projectionEnd: number | null;
  /** Today's sunrise, included even when the first producing reading is later. */
  sunriseAt?: number | null;
  /** Today's sunset, which caps the visible time window even after dark. */
  sunsetAt?: number | null;
  /** Start of the weather envelope, used when a weather series is shown. */
  sunriseStart?: number | null;
  /** Keep a selected full-day view bounded by sunrise and sunset. */
  fullDay?: boolean;
}

/**
 * The stretch of a day worth reading: from the first reading that produced
 * power to the latest reading. On a past day, keep the full recorded span,
 * including readings after generation stops. With a projection, today runs
 * on to where the projection ends.
 * A day with no generation yet falls back to its readings, and an empty one
 * to the whole day.
 */
export function defaultWindow(input: WindowInput): { min: number; max: number } {
  const { timestamps, producing, isToday, dayStart, nowSeconds, projectionEnd, sunriseAt, sunsetAt, sunriseStart, fullDay } = input;
  if (!timestamps.length) {
    const min = isToday && sunriseStart != null ? sunriseStart : dayStart;
    const end = isToday ? fullDay ? projectionEnd ?? nowSeconds : Math.max(nowSeconds, projectionEnd ?? nowSeconds) : dayStart + 86_399;
    const cappedEnd = isToday && sunsetAt != null ? Math.min(end, sunsetAt) : end;
    return { min, max: Math.max(cappedEnd, min + 60) };
  }
  let firstProducing: number | null = null;
  let lastProducing: number | null = null;
  timestamps.forEach((timestamp, index) => {
    if ((producing?.[index] ?? 0) > 0) {
      if (firstProducing === null) firstProducing = timestamp;
      lastProducing = timestamp;
    }
  });
  const latest = timestamps[timestamps.length - 1];
  const first = firstProducing ?? timestamps[0];
  const min = isToday && sunriseStart != null
    ? Math.min(first, sunriseStart)
    : isToday && sunriseAt != null ? Math.min(first, sunriseAt) : first;
  const end = isToday ? fullDay ? projectionEnd ?? latest : Math.max(latest, projectionEnd ?? latest, nowSeconds) : lastProducing ?? latest;
  const cappedEnd = isToday && sunsetAt != null ? Math.min(end, sunsetAt) : end;
  return { min, max: Math.max(cappedEnd, min + 60) };
}
