import { setHtml } from "../lib/morph";
import type { Day, WeatherHour } from "../api/bindings";
import { clamp, clock, dayLabel, duration, esc, hourOf, isTwelveHour, num } from "../format";
import { html } from "../lib/dom";
import { icon, weatherIcon, weatherLabel } from "../lib/icons";
import { nearest } from "../charts/scale";
import { valueOf, type Store } from "../store";

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export function compass(degrees: number): string {
  return COMPASS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];
}

/** Beaufort's names for the wind, by speed in km/h. */
export function windLabel(kmh: number): string {
  const steps: Array<[number, string]> = [[1, "Calm"], [6, "Light air"], [12, "Light breeze"], [20, "Gentle breeze"], [29, "Moderate breeze"], [39, "Fresh breeze"], [50, "Strong breeze"], [62, "Near gale"]];
  return steps.find(([limit]) => kmh < limit)?.[1] ?? "Gale";
}

export function uvLevel(uv: number): string {
  return uv <= 2 ? "Low" : uv <= 5 ? "Moderate" : uv <= 7 ? "High" : uv <= 10 ? "Very high" : "Extreme";
}

export function humidityLabel(percent: number): string {
  return percent < 40 ? "Dry air" : percent < 60 ? "Comfortable" : percent < 80 ? "Humid" : "Very humid";
}

export function cloudNote(percent: number): string {
  return percent < 15 ? "Clear skies, full output" : percent < 40 ? "Thin cover, so it mostly dims" : percent < 75 ? "Broken cover, output varies" : "Heavy cover, output drops";
}

/**
 * The hour the tiles describe: the latest one that has begun, for today;
 * for a day gone by, the hour of strongest sun.
 */
export function pickHour(hours: WeatherHour[], nowSeconds: number, isToday: boolean): WeatherHour | null {
  if (!hours.length) return null;
  if (isToday) return [...hours].reverse().find((hour) => hour.valid_at <= nowSeconds) ?? hours[0];
  return hours.reduce((best, hour) => ((hour.shortwave_radiation_w_m2 ?? -1) > (best.shortwave_radiation_w_m2 ?? -1) ? hour : best), hours[0]);
}

/** Seconds of the day with direct sun strong enough to matter. */
export function sunshineSeconds(hours: WeatherHour[]): number {
  return hours.reduce((total, hour, index) => {
    if ((hour.direct_radiation_w_m2 ?? 0) <= 120) return total;
    const next = hours[index + 1];
    return total + (next ? clamp(next.valid_at - hour.valid_at, 0, 3600) : 3600);
  }, 0);
}

/** What the array should deliver in `irradiance` W/m², in kW, before losses. */
export function expectedKw(kwp: number, irradiance: number): number {
  return (kwp * Math.max(0, irradiance)) / 1000;
}

function bars(values: number[], max: number, cls: string): string {
  return values.map((value) => `<i class="${cls}" style="height:${(0.2 + 1.7 * clamp(value / (max || 1), 0, 1)).toFixed(2)}rem"></i>`).join("");
}

/** "06h", or "6am" on a 12-hour clock. */
export function hourTag(hour: number): string {
  return isTwelveHour() ? `${hour % 12 || 12}${hour < 12 ? "am" : "pm"}` : `${String(hour).padStart(2, "0")}h`;
}

function hourLabels(hours: WeatherHour[], timezone: string): string {
  return hours.map((hour) => `<span>${hourTag(hourOf(hour.valid_at, timezone))}</span>`).join("");
}

function tile(cls: string, head: string, headRight: string, visual: string, extra: string, note: string): string {
  return `<div class="tile ${cls}"><div class="thead"><span>${head}</span><span class="dim">${headRight}</span></div><div class="tvisual">${visual}</div><div class="textra">${extra}</div><p class="tnote">${note}</p></div>`;
}

function powerAtHour(day: Day | null, key: string, at: number): number | null {
  if (!day) return null;
  const index = nearest(day.ts, at + 1800);
  if (index < 0 || Math.abs(day.ts[index] - (at + 1800)) > 3600) return null;
  return day.series[key]?.[index] ?? null;
}

export function mountConditions(store: Store): { el: HTMLElement; update(): void } {
  const el = html(`
    <section class="card conditions" aria-label="Conditions">
      <div class="chead"><h2>Conditions</h2><span class="dim" data-b="source"></span></div>
      <div class="tiles" data-b="tiles"></div>
    </section>`);
  const source = el.querySelector('[data-b="source"]') as HTMLElement;
  const tiles = el.querySelector('[data-b="tiles"]') as HTMLElement;

  return {
    el,
    update() {
      const cfg = store.cfg;
      const weather = store.weather;
      const hours = weather?.hours ?? [];
      const nowSeconds = Date.now() / 1000;
      const current = pickHour(hours, nowSeconds, store.isToday());
      if (!weather || !current) {
        source.textContent = "";
        tiles.innerHTML = `<p class="empty">${store.loadingDay || !weather ? "Loading the weather…" : "No weather for this day."}</p>`;
        return;
      }
      const at = clock(current.valid_at, cfg.timezone);
      source.textContent = store.isToday()
        ? `Open-Meteo · updated ${clock(current.fetched_at, cfg.timezone)} · next hours are forecast`
        : `Open-Meteo · ${dayLabel(store.selected, false)} at ${at}, when the sun was strongest`;
      const upcoming = hours.filter((hour) => hour.valid_at >= current.valid_at).slice(0, 6);
      const temperatures = hours.flatMap((hour) => (hour.temperature_c === null ? [] : [hour.temperature_c]));
      const low = temperatures.length ? Math.min(...temperatures) : null;
      const high = temperatures.length ? Math.max(...temperatures) : null;
      const out: string[] = [];

      // Irradiance, against what the array should deliver.
      const irradiance = current.shortwave_radiation_w_m2;
      const expected = irradiance === null ? null : expectedKw(cfg.kwp, irradiance);
      const actualW = store.isToday() ? valueOf(store.now?.reading, cfg.hero.key) : powerAtHour(store.day, cfg.hero.key, current.valid_at);
      const actual = actualW === null ? null : actualW / 1000;
      const ratio = expected !== null && expected > 0.05 && actual !== null ? actual / expected : null;
      out.push(
        tile(
          "wide t-irr",
          "Irradiance",
          `Direct ${num(current.direct_radiation_w_m2)} · Diffuse ${num(current.diffuse_radiation_w_m2)}`,
          `<span class="vleft"><span class="vicon sun">${icon("irradiance", 56)}</span><span class="vnum">${num(irradiance)}<small>W/m²</small></span></span>
           <span class="vright"><span class="vpct sun">${ratio === null ? "—" : Math.round(ratio * 100) + "%"}</span><small class="dim">of expected output</small></span>`,
          `<div class="cmp"><span>Expected</span><div class="bar"><i class="ramp ghosted" style="width:100%"></i></div><span class="r">${expected === null ? "—" : "≈ " + num(expected, 1) + " kW"}</span></div>
           <div class="cmp strong"><span>Actual</span><div class="bar"><i class="ramp" style="width:${ratio === null ? 0 : clamp(ratio * 100, 0, 100).toFixed(0)}%;background-size:${ratio === null || ratio <= 0 ? 100 : (10000 / clamp(ratio * 100, 1, 100)).toFixed(0)}% 100%"></i></div><span class="r">${actual === null ? "—" : num(actual, 2) + " kW"}</span></div>`,
          "Expected is what this irradiance should give a system of this size.",
        ),
      );

      // Cloud cover.
      const cloud = current.cloud_cover_pct;
      const layer = (name: string, value: number | null) => `<div class="layer"><span>${name}</span><div class="bar thin"><i class="${name === "High" ? "ghostfill" : "ghostfill"}" style="width:${clamp(value ?? 0, 0, 100)}%"></i></div><span class="r">${value === null ? "—" : Math.round(value) + "%"}</span></div>`;
      out.push(
        tile(
          "t-cloud",
          "Cloud cover",
          cloud === null ? "" : cloud < 15 ? "Clear" : cloud < 60 ? "Partly cloudy" : "Cloudy",
          `<span class="vleft"><span class="vicon mute">${icon("cloud", 56)}</span><span class="vnum">${num(cloud)}<small>%</small></span></span>`,
          `${layer("High", current.cloud_cover_high_pct)}${layer("Mid", current.cloud_cover_mid_pct)}${layer("Low", current.cloud_cover_low_pct)}`,
          cloud === null ? "" : cloudNote(cloud),
        ),
      );

      // UV.
      const uv = current.uv_index;
      const peakUv = hours.reduce<WeatherHour | null>((best, hour) => ((hour.uv_index ?? -1) > (best?.uv_index ?? -1) ? hour : best), null);
      out.push(
        tile(
          "t-uv",
          "UV index",
          uv === null ? "" : uvLevel(uv),
          `<span class="vleft"><span class="vicon sun">${icon("uv", 56)}</span><span class="vnum">${num(uv)}</span></span>`,
          `<div class="uvbar"><i style="left:${clamp(((uv ?? 0) / 11) * 100, 0, 100).toFixed(1)}%"></i></div><div class="scale"><span>0</span><span>11+</span></div>`,
          peakUv && (peakUv.uv_index ?? 0) > 0 ? `Peaks around ${clock(peakUv.valid_at, cfg.timezone)}` : "No UV expected",
        ),
      );

      // Weather now.
      const nextChances = upcoming.slice(0, 3).map((hour) => hour.precipitation_probability_pct ?? 0);
      const chancesNext = nextChances.length ? Math.max(...nextChances) : null;
      const nextHours = nextChances.length || 3;
      const temp = current.temperature_c;
      const position = temp !== null && low !== null && high !== null && high > low ? clamp(((temp - low) / (high - low)) * 100, 0, 100) : 50;
      const sunshine = sunshineSeconds(hours);
      out.push(
        tile(
          "t-wx",
          store.isToday() ? "Weather now" : "Weather",
          current.apparent_temperature_c === null ? "" : `Feels like ${Math.round(current.apparent_temperature_c)}°`,
          `<span class="vleft"><span class="vicon">${weatherIcon(current.weather_code, current.is_day, 56)}</span><span class="vnum">${num(temp)}<small>°C</small></span></span>`,
          `<div class="tempbar"><i style="left:${position.toFixed(1)}%"></i></div><div class="scale"><span>Low ${low === null ? "–" : Math.round(low) + "°"}</span><span>High ${high === null ? "–" : Math.round(high) + "°"}</span></div>`,
          `${weatherLabel(current.weather_code)} · ${duration(sunshine)} sunshine<span class="chips"><span>Rain ${num(current.precipitation_mm, 1)} mm</span><span>${chancesNext === null ? "–" : Math.round(chancesNext) + "%"} next ${nextHours} h</span><span>${duration(sunshine)} sun</span></span>`,
        ),
      );

      // Wind.
      const wind = current.wind_speed_kmh;
      const heading = current.wind_direction_deg;
      const windMax = Math.max(20, ...upcoming.map((hour) => hour.wind_speed_kmh ?? 0));
      const rose = `<svg class="rose" width="72" height="72" viewBox="0 0 84 84" role="img" aria-label="${heading === null ? "No wind direction" : "Wind from the " + compass(heading)}"><circle cx="42" cy="42" r="30" fill="none" class="g-grid" stroke-width="2"/><g font-size="10" text-anchor="middle" class="tx3"><text x="42" y="12">N</text><text x="76" y="46">E</text><text x="42" y="80">S</text><text x="8" y="46">W</text></g>${heading === null ? "" : `<g transform="rotate(${heading.toFixed(0)} 42 42)"><path d="M42 20L48 44L42 39L36 44Z" class="arrow"/></g>`}</svg>`;
      out.push(
        tile(
          "t-wind",
          "Wind",
          wind === null ? "" : windLabel(wind),
          `<span class="vleft">${rose}<span class="vnum">${num(wind)}<small>km/h</small></span></span>`,
          `<div class="hbars" aria-hidden="true">${upcoming.map((hour) => `<div><div class="col">${bars([hour.wind_speed_kmh ?? 0], windMax, "wb")}</div><span>${num(hour.wind_speed_kmh)}</span></div>`).join("")}</div>`,
          `From ${heading === null ? "–" : compass(heading)} · gusts ${num(current.wind_gusts_kmh)} km/h`,
        ),
      );

      // Humidity.
      const humidity = current.relative_humidity_pct;
      const circumference = 2 * Math.PI * 30;
      const humid = upcoming.map((hour) => hour.relative_humidity_pct).filter((value): value is number => value !== null);
      const hLow = Math.min(...humid);
      const hHigh = Math.max(...humid);
      const spark = humid.length > 1
        ? humid.map((value, index) => `${index ? "L" : "M"}${(((index + 0.5) / humid.length) * 120).toFixed(1)} ${(30 - ((value - hLow) / Math.max(1, hHigh - hLow)) * 24).toFixed(1)}`).join(" ")
        : "";
      out.push(
        tile(
          "t-hum",
          "Humidity",
          humidity === null ? "" : humidityLabel(humidity),
          `<span class="vleft"><svg class="ring" width="72" height="72" viewBox="0 0 76 76" role="img" aria-label="Humidity ${num(humidity)} percent"><circle cx="38" cy="38" r="30" fill="none" class="g-grid" stroke-width="8"/><circle cx="38" cy="38" r="30" fill="none" class="ringfill" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(((humidity ?? 0) / 100) * circumference).toFixed(1)} ${circumference.toFixed(1)}" transform="rotate(-90 38 38)"/></svg><span class="vnum">${num(humidity)}<small>%</small></span></span>`,
          `<svg class="spark" viewBox="0 0 120 34" preserveAspectRatio="none" role="img" aria-label="Humidity over the next hours, from ${Number.isFinite(hLow) ? Math.round(hLow) : "–"} to ${Number.isFinite(hHigh) ? Math.round(hHigh) : "–"} percent"><path d="M0 33H120" class="g-grid" fill="none" stroke-width="1" vector-effect="non-scaling-stroke"/>${spark ? `<path d="${spark}" class="sparkline" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` : ""}</svg><div class="hours">${hourLabels(upcoming.filter((hour) => hour.relative_humidity_pct !== null), cfg.timezone)}</div>`,
          `Dew point ${num(current.dew_point_c)} °C`,
        ),
      );

      // Rain.
      const chances = upcoming.map((hour) => hour.precipitation_probability_pct ?? 0);
      const topChance = chances.length ? Math.max(...chances) : null;
      const dryDay = hours.every((hour) => (hour.precipitation_mm ?? 0) === 0);
      out.push(
        tile(
          "t-rain",
          "Rain",
          dryDay ? "Dry all day" : (current.precipitation_mm ?? 0) > 0 ? "Raining" : "Dry now",
          `<span class="vleft"><span class="vicon rain">${icon("drop", 56)}</span><span class="vnum">${num(current.precipitation_mm, 1)}<small>mm</small></span></span>`,
          `<div class="hbars" aria-hidden="true">${upcoming.map((hour) => `<div><div class="col">${bars([hour.precipitation_probability_pct ?? 0], 100, "rb")}</div><span>${hourTag(hourOf(hour.valid_at, cfg.timezone))}</span></div>`).join("")}</div>`,
          topChance === null ? "" : `${Math.round(topChance)}% chance for the next ${upcoming.length} h`,
        ),
      );
      setHtml(tiles, out.join(""));
    },
  };
}

export { esc };
