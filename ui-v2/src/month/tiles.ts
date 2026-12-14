import { clock, duration } from "../format";
import { dayMonth } from "./calendar";
import type { MonthModel } from "./model";

export interface Tile {
  key: string;
  label: string;
  value: string;
  details: string[];
  /** How many of the details sit above the tile's small chart; the rest sit below. */
  lead: number;
  wide?: boolean;
}

export interface TileOptions {
  unit: string;
  decimals: number;
  limitW: number;
  timezone: string;
  co2KgPerKwh: number;
  perKwp: boolean;
}

/** A value cut into numbers and the words between them, so the words can be set small. */
export function valueParts(value: string): Array<{ text: string; unit: boolean }> {
  return value
    .split(/(\d(?:[\d,.]*\d)?)/)
    .filter((text) => text !== "")
    .map((text) => ({ text, unit: !/^\d/.test(text) }));
}

const watts = (value: number) => Math.round(value).toLocaleString();

/** The month's figures as tiles, in the order shown. One with nothing to say is left out. */
export function tilesFor(model: MonthModel, options: TileOptions): Tile[] {
  const out: Tile[] = [];
  const average = model.average;
  const kwh = (value: number) => value.toFixed(options.decimals);
  const avgText = average === null ? "" : average.toFixed(1);

  if (model.best) {
    const above = average === null ? null : model.best.kwh - average;
    out.push({
      key: "best",
      label: "Best day",
      value: `${kwh(model.best.kwh)} ${options.unit}`,
      lead: 1,
      details: [`${dayMonth(model.best.date)}${above !== null && above > 0 ? ` · ${above.toFixed(1)} above the ${avgText} average` : ""}`],
    });
  }
  if (model.lowest && model.lowest.date !== model.best?.date) {
    const under = average === null || average <= 0 ? null : Math.round(((average - model.lowest.kwh) / average) * 100);
    out.push({
      key: "lowest",
      label: "Lowest day",
      value: `${kwh(model.lowest.kwh)} ${options.unit}`,
      lead: 1,
      details: [`${dayMonth(model.lowest.date)}${under !== null && under > 0 ? ` · ${under}% under the ${avgText} average` : ""}`],
    });
  }
  if (model.peak) {
    const when = model.peak.at === null ? "" : ` · ${clock(model.peak.at, options.timezone)}`;
    const details = [`${dayMonth(model.peak.date)}${when}`];
    if (options.limitW > 0 && model.peak.watts > options.limitW) {
      details.push(`${watts(model.peak.watts - options.limitW)} W above the ${(options.limitW / 1000).toFixed(2)} kW limit marker`);
    }
    out.push({ key: "peak", label: "Peak power", value: `${watts(model.peak.watts)} W`, details, lead: 1 });
  }
  if (model.limitSeconds !== null) {
    out.push({
      key: "limit",
      label: "At the inverter's limit",
      value: model.limitSeconds > 0 ? duration(model.limitSeconds) : "0 min",
      lead: 1,
      details: [model.mostAtLimit && model.mostAtLimit.seconds > 0 ? `most on ${dayMonth(model.mostAtLimit.date)} · ${duration(model.mostAtLimit.seconds)}` : "Never reached it"],
    });
  }
  if (model.derateCount !== null) {
    out.push({
      key: "derate",
      label: "Heat derating",
      value: `${model.derateCount} ${model.derateCount === 1 ? "time" : "times"}`,
      lead: 0,
      details: [
        model.derateCount === 0
          ? `All ${model.recorded} days clear`
          : `${duration(model.derateSeconds ?? 0)} in all${model.mostDerated ? `, most on ${dayMonth(model.mostDerated.date)}` : ""}`,
      ],
    });
  }
  if (model.specificYield !== null && model.recorded > 0) {
    const details = [`≈ ${(model.specificYield / model.recorded).toFixed(1)} per day`];
    if (model.forecast && model.specificYield > 0) details.push(`on track for ≈ ${Math.round((model.specificYield * model.forecast.expected) / Math.max(model.total, 1e-9))}`);
    out.push({
      key: "specific",
      label: "Specific yield",
      value: `${Math.round(model.specificYield)} ${options.unit}/${options.perKwp ? "kWp" : "kW"}`,
      details,
      lead: 1,
    });
  }
  if (model.total > 0) {
    out.push({
      key: "co2",
      label: "CO₂ avoided",
      value: `${Math.round(model.co2Kg)} kg${model.isCurrent ? " so far" : ""}`,
      details: [
        ...(model.forecast ? [`≈ ${Math.round(model.forecast.expected * options.co2KgPerKwh)} kg by the end of the month`] : []),
        `at ${options.co2KgPerKwh} kg per ${options.unit}`,
      ],
      lead: 0,
      wide: true,
    });
  }
  return out;
}
