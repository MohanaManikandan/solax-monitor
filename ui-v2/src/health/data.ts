import type { DaySummary, Weather } from "../api/bindings";
import type { Transport } from "../api/transport";
import { addDays } from "../periods";
import { windowDates } from "./model";

export interface HealthRows {
  rows: DaySummary[];
  /** Raw weather by date; null where the server had none. */
  weather: Map<string, Weather | null>;
  /** Forecast days that came back, by date. */
  forecast: Map<string, Weather>;
}

const POOL = 6;

/**
 * The thirty days behind the Health screen: daily summaries and each day's weather.
 * Uses bulk `/api/v2/weather/days` + `/api/v2/forecast` when available, falling back
 * to per-day `/weather` calls in demo or legacy mode.
 */
export class HealthData {
  private readonly kept = new Map<string, Weather | null>();

  constructor(private readonly transport: Transport) {}

  async load(today: string): Promise<HealthRows> {
    const dates = windowDates(today);
    const rowsPromise = this.transport.days(dates[0], today);
    const weather = new Map<string, Weather | null>();
    const forecast = new Map<string, Weather>();

    if (this.transport.weatherDays && this.transport.forecast) {
      const [rows, rangeResp, forecastResp] = await Promise.all([
        rowsPromise,
        this.transport.weatherDays(dates[0], today).catch(() => null),
        this.transport.forecast(7).catch(() => null),
      ]);
      if (rangeResp) {
        for (const day of rangeResp.days) {
          const entry: Weather | null =
            !day.missing && day.hours.length > 0
              ? { date: day.date, sunrise_at: null, sunset_at: null, hours: day.hours }
              : null;
          weather.set(day.date, entry);
          if (day.date < today && entry) this.kept.set(day.date, entry);
        }
      }
      for (const date of dates) {
        if (!weather.has(date)) weather.set(date, this.kept.get(date) ?? null);
      }
      if (forecastResp) {
        for (const day of forecastResp.days) {
          if (!day.missing && day.hours.length > 0) {
            forecast.set(day.date, { date: day.date, sunrise_at: null, sunset_at: null, hours: day.hours });
          }
        }
      }
      return { rows, weather, forecast };
    }

    const ahead = Array.from({ length: 7 }, (_, index) => addDays(today, index + 1));
    const jobs: Array<() => Promise<void>> = [];
    for (const date of dates) {
      if (date < today && this.kept.has(date)) {
        weather.set(date, this.kept.get(date) ?? null);
        continue;
      }
      jobs.push(async () => {
        const got = await this.transport.weather(date).catch(() => null);
        weather.set(date, got);
        // A day that failed is asked for again next time.
        if (date < today && got) this.kept.set(date, got);
      });
    }
    for (const date of ahead) {
      jobs.push(async () => {
        const got = await this.transport.weather(date).catch(() => null);
        if (got && Array.isArray(got.hours) && got.hours.length) forecast.set(date, got);
      });
    }
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) await jobs[next++]();
    };
    await Promise.all([...Array.from({ length: POOL }, worker), rowsPromise]);
    return { rows: await rowsPromise, weather, forecast };
  }
}
