import type { WeatherHour } from "./WeatherHour";

export type Weather = { date: string, sunrise_at: number | null, sunset_at: number | null, hours: Array<WeatherHour>, };
