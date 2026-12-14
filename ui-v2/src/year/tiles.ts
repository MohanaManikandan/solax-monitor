import { clock, duration } from "../format";
import { dayMonth, monthName } from "../month/calendar";
import type { YearModel } from "./model";

export interface YearTile {
  key: string;
  label: string;
  value: string;
  /** Lines above the tile's small chart. */
  lead: string[];
  /** Lines below it. */
  tail: string[];
}

export interface YearTileOptions {
  unit: string;
  decimals: number;
  limitW: number;
  timezone: string;
  co2KgPerKwh: number;
  perKwp: boolean;
}

const watts = (value: number) => Math.round(value).toLocaleString();

/** The year's figures as tiles, in the order shown. One with nothing to say is left out. */
export function yearTiles(model: YearModel, options: YearTileOptions): YearTile[] {
  const out: YearTile[] = [];
  const average = model.average;
  const kwh = (value: number) => value.toFixed(options.decimals);
  const avgText = average === null ? "" : average.toFixed(1);

  if (model.best) {
    const above = average === null ? null : model.best.kwh - average;
    out.push({ key: "best", label: "Best day", value: `${kwh(model.best.kwh)} ${options.unit}`, lead: [`${dayMonth(model.best.date)}${above !== null && above > 0 ? ` · ${above.toFixed(1)} above the ${avgText} average` : ""}`], tail: [] });
  }
  if (model.lowest && model.lowest.date !== model.best?.date) {
    const under = average === null || average <= 0 ? null : Math.round(((average - model.lowest.kwh) / average) * 100);
    out.push({ key: "lowest", label: "Lowest day", value: `${kwh(model.lowest.kwh)} ${options.unit}`, lead: [`${dayMonth(model.lowest.date)}${under !== null && under > 0 ? ` · ${under}% under the ${avgText} average` : ""}`], tail: [] });
  }
  if (model.bestMonth) {
    const lead = [monthName(model.bestMonth.month)];
    if (model.onTrack) lead[0] += ` · ${monthName(model.onTrack.month).slice(0, 3)} on track for ${Math.round(model.onTrack.projected)}`;
    out.push({ key: "bestMonth", label: "Best month", value: `${kwh(model.bestMonth.kwh)} ${options.unit}`, lead, tail: [] });
  }
  if (model.peak) {
    const when = model.peak.at === null ? "" : ` · ${clock(model.peak.at, options.timezone)}`;
    const tail = options.limitW > 0 && model.peak.watts > options.limitW ? [`${watts(model.peak.watts - options.limitW)} W above the ${(options.limitW / 1000).toFixed(2)} kW limit marker`] : [];
    out.push({ key: "peak", label: "Peak power", value: `${watts(model.peak.watts)} W`, lead: [`${dayMonth(model.peak.date)}${when}`], tail });
  }
  if (model.limitSeconds !== null) {
    out.push({
      key: "limit",
      label: "At the inverter's limit",
      value: model.limitSeconds > 0 ? duration(model.limitSeconds) : "0 min",
      lead: [model.mostAtLimit && model.mostAtLimit.seconds > 0 ? `most on ${dayMonth(model.mostAtLimit.date)} · ${duration(model.mostAtLimit.seconds)}` : "Never reached it"],
      tail: [],
    });
  }
  if (model.derateCount !== null) {
    out.push({
      key: "derate",
      label: "Heat derating",
      value: `${model.derateCount} ${model.derateCount === 1 ? "time" : "times"}`,
      lead: [model.derateCount === 0 ? `All ${model.recorded} days clear` : `${duration(model.derateSeconds ?? 0)} in all${model.mostDerated ? ` · longest ${dayMonth(model.mostDerated.date)}` : ""}`],
      tail: [],
    });
  }
  if (model.specificYield !== null && model.recorded > 0) {
    const lead = [`≈ ${(model.specificYield / model.recorded).toFixed(1)} per day`];
    const now = model.months.find((entry) => entry.state === "current");
    const kw = model.specificYield > 0 ? model.total / model.specificYield : 0;
    if (now && now.average !== null && kw > 0) lead[0] += ` · ${monthName(now.month)} ${(now.average / kw).toFixed(1)}`;
    const tail = model.yearEnd !== null && model.total > 0 ? [`${Math.round((model.total / model.yearEnd) * 100)}% of the way to ≈ ${Math.round((model.specificYield * model.yearEnd) / model.total).toLocaleString()} by year-end`] : [];
    out.push({ key: "specific", label: "Specific yield", value: `${Math.round(model.specificYield).toLocaleString()} ${options.unit}/${options.perKwp ? "kWp" : "kW"}`, lead, tail });
  }
  if (model.total > 0) {
    out.push({
      key: "co2",
      label: "CO₂ avoided",
      value: `${Math.round(model.co2Kg).toLocaleString()} kg`,
      lead: [...(model.yearEnd !== null ? [`≈ ${Math.round(model.yearEnd * options.co2KgPerKwh).toLocaleString()} kg by year-end`] : []), `at ${options.co2KgPerKwh} kg per ${options.unit}`],
      tail: [],
    });
  }
  return out;
}
