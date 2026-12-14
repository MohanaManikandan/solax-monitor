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
 * The thirty days behind the Health screen: daily summaries and each day's weather. A finished
 * day's weather never changes, so it is kept; today's and the forecast are asked for again.
 */
export class HealthData {
  private readonly kept = new Map<string, Weather | null>();

  constructor(private readonly transport: Transport) {}

  async load(today: string): Promise<HealthRows> {
    const dates = windowDates(today);
    const rowsPromise = this.transport.days(dates[0], today);
    const ahead = Array.from({ length: 7 }, (_, index) => addDays(today, index + 1));
    const weather = new Map<string, Weather | null>();
    const forecast = new Map<string, Weather>();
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
