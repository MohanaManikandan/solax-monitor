import type { DaySummary, Metric, Projection } from "../api/bindings";
import type { WeatherHour } from "../api/bindings";
import type { Context } from "../app/context";
import type { Controller } from "../app/controller";
import type { AppState } from "../app/state";
import { DayChart } from "../charts/day-chart";
import { ChartGroup } from "../charts/group";
import { createLegend } from "../charts/legend";
import { buildPanes, seriesShown, type Pane } from "../charts/panes";
import { chartHeights } from "../charts/sizing";
import { pixelRatio } from "../charts/theme";
import { displayDate, formatNumber, timeOfDay } from "../format";
import { pathKey, projectionPath } from "../projection-path";
import { projectionLine } from "../projection-text";
import { createCards } from "./cards";
import { createDayNav } from "./day-nav";
import type { Screen } from "./screen";

export interface HeroLineOptions { decimals: number; unit: string; heroUnit: string; timezone: string; locale?: string }

/** The hero card's two words-only lines: the projection and today's peak. */
export function heroLines(
  today: Pick<DaySummary, "yield_kwh" | "peak_power_w" | "peak_at">,
  projection: Projection,
  options: HeroLineOptions,
): { projection: string | null; peak: string | null } {
  const peak =
    today.peak_power_w !== null && today.peak_at !== null
      ? `Peak today ${formatNumber(today.peak_power_w, 0, options.locale)} ${options.heroUnit} at ${timeOfDay(today.peak_at, options.timezone, options.locale)}`
      : null;
  return { projection: projectionLine(projection, options.decimals, options.unit, options.locale), peak };
}

/** The words under the meter: the seconds left before the inverter feeds
 * the grid while it counts them down, then how close the power is to the
 * most the inverter delivers. */
export function meterCaption(watts: number, limitWatts: number, countdownSeconds: number | null): string {
  if (countdownSeconds !== null && countdownSeconds > 0) return `Connecting to the grid in ${countdownSeconds} s`;
  const fraction = limitWatts > 0 ? watts / limitWatts : 0;
  if (fraction < 0.02) return "Idle";
  if (fraction >= 0.97) return "At the inverter's limit";
  return Math.round(fraction * 100) + "% of the inverter's limit";
}

function weatherLabel(code: number): string {
  if (code === 0) return "Clear";
  if ([1, 2].includes(code)) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if ([45, 48].includes(code)) return "Fog";
  if (code >= 51 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Showers";
  if (code >= 95) return "Thunderstorm";
  return "Cloudy";
}

function compassDirection(degrees: number): string {
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((degrees % 360) + 360) % 360 / 45) % 8];
}

function weatherIllustration(code: number | null, isDay: boolean | null, size: number): string {
  const label = code === null ? "Weather" : weatherLabel(code);
  const isClear = code === 0 || code === 1;
  const isPartly = code === 2;
  const isFog = code === 45 || code === 48;
  const isDrizzle = code !== null && code >= 51 && code <= 57;
  const isRain = code !== null && ((code >= 61 && code <= 67) || (code >= 80 && code <= 82));
  const isSnow = code !== null && ((code >= 71 && code <= 77) || code === 85 || code === 86);
  const isStorm = code !== null && code >= 95;
  const night = isDay === false;
  const sun = `<g stroke="#ffc34f" stroke-width="3" stroke-linecap="round"><path d="M42 5v7M42 44v7M13 27h7M64 27h7M21 6l5 6M58 43l5 6M63 6l-5 6M26 43l-5 6"/></g><circle cx="42" cy="27" r="13" fill="#ffc34f"/>`;
  const moon = `<path d="M51 8c-12 2-20 12-20 24 0 13 10 23 23 23 8 0 15-4 19-10-3 2-7 3-11 3-12 0-21-10-21-22 0-8 4-14 10-18z" fill="#f4e7b2"/><circle cx="65" cy="13" r="1.7" fill="#d8e2f0"/><circle cx="21" cy="20" r="1.4" fill="#d8e2f0"/>`;
  const cloud = `<path d="M21 58c-8 0-13-5-13-12 0-6 5-11 11-12 2-10 10-16 20-16 11 0 20 8 21 19 8 0 14 5 14 12 0 6-5 10-12 10z" fill="#9ba9bc"/>`;
  const rain = isDrizzle
    ? `<g stroke="#7fc9ff" stroke-width="2.5" stroke-linecap="round"><path d="m27 64-3 6m18-6-3 6m18-6-3 6"/></g>`
    : `<g stroke="#58aefa" stroke-width="3" stroke-linecap="round"><path d="m25 64-4 9m17-9-4 9m17-9-4 9m17-9-4 9"/></g>`;
  const snow = `<g stroke="#e6f2ff" stroke-width="1.8" stroke-linecap="round"><path d="M23 68v8m-4-4h8m-7-3 6 6m0-6-6 6M43 68v8m-4-4h8m-7-3 6 6m0-6-6 6M63 68v8m-4-4h8m-7-3 6 6m0-6-6 6"/></g>`;
  const lightning = `<path d="m49 59-12 17h9l-3 12 17-21h-10l5-8z" transform="translate(0 -5)" fill="#ffc34f" stroke="#ffb52e" stroke-width="1"/>`;
  const sunOrMoon = night ? moon : sun;
  let scene = "";
  if (isClear) scene = sunOrMoon;
  else if (isPartly) scene = `${sunOrMoon}${cloud}`;
  else scene = cloud;
  if (isFog) scene += `<g stroke="#7e8da2" stroke-width="3" stroke-linecap="round"><path d="M15 67h52M21 75h42"/></g>`;
  if (isDrizzle || isRain) scene += rain;
  if (isSnow) scene += snow;
  if (isStorm) scene += `<g>${rain}${lightning}</g>`;
  return `<svg class="weather-illustration" width="${size}" height="${size}" viewBox="0 0 84 84" role="img" aria-label="${label}">${scene}</svg>`;
}

/** Which chart sits under the power chart, remembered per device. */
const COMPANION_STORAGE_KEY = "solax.companion-chart";

function rememberedCompanion(): string | null {
  try {
    return localStorage.getItem(COMPANION_STORAGE_KEY);
  } catch {
    return null;
  }
}

function rememberCompanion(name: string): void {
  try {
    localStorage.setItem(COMPANION_STORAGE_KEY, name);
  } catch {
    // Remembering the choice is a convenience; the switch itself still works.
  }
}

/** An element's height with its vertical margins. */
function boxHeight(element: Element | null): number {
  if (!(element instanceof HTMLElement)) return 0;
  const style = getComputedStyle(element);
  return element.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
}

const MARKUP = `
  <section class="card hero loading">
    <div class="hero-caption">
      <span>Producing now</span>
      <span class="updated-group">
        <span class="tick"></span>
        <span id="updated">no reading yet</span>
      </span>
    </div>
    <div class="hero-number">
      <span id="hero-value">–</span><span class="hero-unit"></span>
    </div>
    <div class="meter"><div class="meter-fill"></div></div>
    <p class="muted meter-caption">Waiting for the first reading.</p>
    <div class="hero-extras"></div>
    <p class="hero-line projection-line" hidden></p>
    <p class="hero-line peak-line" hidden></p>
  </section>
  <section class="card chart-card">
    <div class="card-head">
      <h2 class="chart-title">Power</h2>
      <div class="legend main-legend"></div>
    </div>
    <div id="chart"></div>
    <div class="weather-strip">
      <div class="weather-timeline" aria-label="Hourly weather in the chart window"></div>
    </div>
    <div class="chart-key" hidden>
      <span class="key at-limit">At the inverter's limit</span>
      <span class="key derating">Heat derating</span>
    </div>
    <div class="card-head companion-head">
      <div class="chart-tabs" role="group" aria-label="Second chart"></div>
      <div class="legend companion-legend"></div>
    </div>
    <div id="companion-chart"></div>
    <p class="muted chart-note">Loading today's readings.</p>
  </section>
  <section class="card weather-card" aria-label="Current weather">
    <div class="weather-layout">
      <div class="weather-overview">
        <div class="weather-now">
          <div class="weather-now-icon" data-weather="icon"></div>
          <div class="weather-now-copy">
            <span class="weather-label">Weather now</span>
            <div class="weather-now-temperature"><strong data-weather="temperature">–</strong><span>°C</span></div>
            <div class="weather-condition" data-weather="condition">Forecast loading</div>
            <small>Feels like <span data-weather="apparent">–</span>°C</small>
            <small class="weather-update">Open-Meteo · updated <span data-weather="updated">–</span></small>
          </div>
        </div>
        <div class="weather-day">
          <span class="weather-label">Today</span>
          <div><strong class="weather-high" data-weather="high">–</strong><small>high</small></div>
          <div><strong class="weather-low" data-weather="low">–</strong><small>low</small></div>
          <div><strong class="weather-sunshine" data-weather="sunshine">–</strong><small>sunshine</small></div>
        </div>
      </div>
      <div class="weather-tiles">
        <article class="weather-tile irradiance-tile">
          <span class="weather-tile-label"><img src="/assets/weather-irradiance.svg" alt=""><span>Irradiance</span></span>
          <div class="weather-value"><strong data-weather="irradiance">–</strong><small>W/m²</small></div>
          <div class="weather-meter"><i data-weather="irradiance-bar"></i></div>
          <small data-weather="irradiance-detail">Direct – · Diffuse –</small>
        </article>
        <article class="weather-tile cloud-tile">
          <span class="weather-tile-label"><img src="/assets/weather-cloud-cover.svg" alt=""><span>Cloud cover</span></span>
          <div class="weather-value"><strong data-weather="cloud">–</strong><small>%</small></div>
          <div class="weather-meter"><i data-weather="cloud-bar"></i></div>
          <small data-weather="cloud-detail">Low – · Mid – · High –</small>
        </article>
        <article class="weather-tile uv-tile">
          <span class="weather-tile-label"><img src="/assets/weather-uv-index.svg" alt=""><span>UV index</span></span>
          <div class="weather-value"><strong data-weather="uv">–</strong></div>
          <div class="weather-meter uv-meter"><i data-weather="uv-marker"></i></div>
          <small data-weather="uv-level">–</small>
        </article>
        <article class="weather-tile humidity-tile">
          <span class="weather-tile-label"><img src="/assets/weather-humidity.svg" alt=""><span>Humidity</span></span>
          <div class="weather-value"><strong data-weather="humidity">–</strong><small>%</small></div>
          <div class="weather-meter"><i data-weather="humidity-bar"></i></div>
          <small>Dew point <span data-weather="dew">–</span>°C</small>
        </article>
        <article class="weather-tile wind-tile">
          <span class="weather-tile-label"><img src="/assets/weather-wind.svg" alt=""><span>Wind</span></span>
          <div class="weather-value"><strong data-weather="wind">–</strong><small>km/h</small></div>
          <small><span data-weather="wind-direction">–</span> · gusts <span data-weather="gusts">–</span> km/h</small>
        </article>
        <article class="weather-tile rain-tile">
          <span class="weather-tile-label"><img src="/assets/weather-rain.svg" alt=""><span>Rain</span></span>
          <div class="weather-value"><strong data-weather="rain">–</strong><small>mm</small></div>
          <small data-weather="rain-chance">–</small>
        </article>
      </div>
    </div>
  </section>
`;

/**
 * Everything about the present day on one screen: the hero card, the power
 * chart with the second chart directly under it, read against each other on
 * one time axis, and the Solar, Grid, Inverter and System cards. On a phone
 * they stack, the first screen holding the hero and the power chart; on a
 * wide screen the readings and the charts sit side by side and fill it.
 */
export function createHome(context: Context, state: AppState, controller: Controller): Screen {
  const element = document.createElement("section");
  element.className = "screen";
  element.dataset.screen = "home";
  element.hidden = true;
  element.innerHTML = MARKUP;
  const find = <Found extends HTMLElement>(selector: string) => element.querySelector(selector) as Found;
  const weatherCard = find<HTMLElement>(".weather-card");
  const weatherTimeline = find<HTMLElement>(".weather-timeline");
  const weatherStrip = find<HTMLElement>(".weather-strip");

  const hero = context.hero;
  const panes = buildPanes(context.registry.metrics, hero.key);
  const pane = panes.main;
  const featured = context.registry.metrics.filter((metric) => metric.feature);
  const heroCard = find(".hero");
  const heroValue = find("#hero-value");
  const updated = find("#updated");
  const updatedGroup = find(".updated-group");
  const meter = find(".meter-fill");
  const caption = find(".meter-caption");
  const projectionText = find(".projection-line");
  const peakText = find(".peak-line");
  const chartCard = find(".chart-card");
  const chartTitle = find(".chart-title");
  const mainElement = find("#chart");
  const companionHead = find(".companion-head");
  const companionTabs = find(".chart-tabs");
  const companionElement = find("#companion-chart");
  const chartNote = find(".chart-note");
  const chartKey = find(".chart-key");
  const keyAtLimit = find(".key.at-limit");
  const keyDerating = find(".key.derating");
  const cards = createCards(context);
  element.appendChild(cards.element);
  const dayNav = createDayNav(state, controller, () => visible);
  chartTitle.after(dayNav.element);
  find(".hero-unit").textContent = hero.unit;

  // Featured metrics ride on the hero card. Today's yield is the number most
  // worth answering at a glance.
  const extras = find(".hero-extras");
  const featuredValues = new Map<string, Text>();
  for (const metric of featured) {
    const line = document.createElement("div");
    line.className = metric.feature!.subtle ? "hero-extra subtle" : "hero-extra";
    line.innerHTML = '<span class="label"></span><span class="value">–<span class="unit"></span></span>';
    line.querySelector(".label")!.textContent = metric.feature!.label;
    line.querySelector(".unit")!.textContent = metric.unit;
    featuredValues.set(metric.key, line.querySelector(".value")!.firstChild as Text);
    extras.appendChild(line);
  }

  const shown = (metric: Metric) => seriesShown(metric, state.toggles);
  const paintWeather = () => {
    const weather = state.weather;
    if (!weather || weather.date !== state.selectedDate || weather.hours.length === 0) {
      weatherTimeline.replaceChildren();
      weatherStrip.hidden = true;
      return;
    }
    const nowSeconds = Date.now() / 1000;
    const current = [...weather.hours].reverse().find((hour) => hour.valid_at <= nowSeconds) ?? weather.hours[0];
    if (!current) {
      weatherTimeline.replaceChildren();
      weatherStrip.hidden = true;
      return;
    }
    const set = (key: string, value: string) => {
      const target = weatherCard.querySelector<HTMLElement>(`[data-weather="${key}"]`);
      if (target) target.textContent = value;
    };
    const number = (value: number | null, digits = 0) => value === null ? "–" : value.toFixed(digits);
    const bar = (key: string, percentage: number) => {
      const fill = weatherCard.querySelector<HTMLElement>(`[data-weather="${key}"]`);
      if (fill) fill.style.width = `${Math.max(0, Math.min(100, percentage))}%`;
    };
    const icon = weatherCard.querySelector<HTMLElement>('[data-weather="icon"]');
    if (icon) icon.innerHTML = weatherIllustration(current.weather_code, current.is_day, 84);
    set("temperature", number(current.temperature_c));
    set("condition", current.weather_code === null ? "No forecast" : weatherLabel(current.weather_code));
    set("apparent", number(current.apparent_temperature_c));
    set("updated", timeOfDay(current.fetched_at, context.timezone));

    const temperatures = weather.hours.flatMap((hour) => hour.temperature_c === null ? [] : [hour.temperature_c]);
    set("high", temperatures.length ? `${Math.round(Math.max(...temperatures))}°C` : "–");
    set("low", temperatures.length ? `${Math.round(Math.min(...temperatures))}°C` : "–");
    const hasSunshineData = weather.hours.some((hour) => hour.direct_radiation_w_m2 !== null);
    const sunshineSeconds = weather.hours.reduce((total, hour, index) => {
      if ((hour.direct_radiation_w_m2 ?? 0) <= 120) return total;
      const next = weather.hours[index + 1];
      return total + (next ? Math.max(0, Math.min(3600, next.valid_at - hour.valid_at)) : 3600);
    }, 0);
    const sunshineMinutes = Math.round(sunshineSeconds / 60);
    const sunshine = sunshineMinutes >= 60
      ? `${Math.floor(sunshineMinutes / 60)} h ${sunshineMinutes % 60} m`
      : `${sunshineMinutes} m`;
    set("sunshine", hasSunshineData ? sunshine : "–");
    const dayLabel = weatherCard.querySelector<HTMLElement>(".weather-day .weather-label");
    if (dayLabel) dayLabel.textContent = state.selectedDate === state.today.today ? "Today" : displayDate(state.selectedDate);

    const radiation = current.shortwave_radiation_w_m2;
    set("irradiance", number(radiation));
    set("irradiance-detail", `Direct ${number(current.direct_radiation_w_m2)} · Diffuse ${number(current.diffuse_radiation_w_m2)}`);
    bar("irradiance-bar", radiation === null ? 0 : radiation / 10);

    set("cloud", number(current.cloud_cover_pct));
    set("cloud-detail", `Low ${number(current.cloud_cover_low_pct)}% · Mid ${number(current.cloud_cover_mid_pct)}% · High ${number(current.cloud_cover_high_pct)}%`);
    bar("cloud-bar", current.cloud_cover_pct ?? 0);

    const uv = current.uv_index;
    set("uv", number(uv, 0));
    set("uv-level", uv === null ? "–" : uv <= 2 ? "Low" : uv <= 5 ? "Moderate" : uv <= 7 ? "High" : uv <= 10 ? "Very high" : "Extreme");
    const uvMarker = weatherCard.querySelector<HTMLElement>('[data-weather="uv-marker"]');
    if (uvMarker) uvMarker.style.left = `${Math.max(0, Math.min(100, (uv ?? 0) / 11 * 100))}%`;

    set("humidity", number(current.relative_humidity_pct));
    bar("humidity-bar", current.relative_humidity_pct ?? 0);
    set("dew", number(current.dew_point_c));

    set("wind", number(current.wind_speed_kmh));
    set("wind-direction", current.wind_direction_deg === null ? "–" : compassDirection(current.wind_direction_deg));
    set("gusts", number(current.wind_gusts_kmh));

    set("rain", number(current.precipitation_mm, 1));
    const nextThreeHours = weather.hours.filter((hour) => hour.valid_at >= current.valid_at && hour.valid_at < current.valid_at + 3 * 3600);
    const probability = nextThreeHours.flatMap((hour) => hour.precipitation_probability_pct === null ? [] : [hour.precipitation_probability_pct]);
    set("rain-chance", probability.length ? `${Math.max(...probability)}% chance in next 3 h` : "No chance data");
    const plot = (mainElement as HTMLElement & { solaxPlot?: { valToPos(value: number, scale: string, canvasPixels?: boolean): number; bbox: { left: number }; scales?: { x?: { min?: number; max?: number } } } }).solaxPlot;
    const axis = plot?.scales?.x;
    const min = axis?.min ?? (state.day?.timestamps[0] ?? weather.hours[0]?.valid_at ?? -Infinity);
    const max = axis?.max ?? (state.day?.latest() ?? nowSeconds);
    const points = weather.hours.filter((hour) => hour.valid_at >= min && hour.valid_at <= max);
    weatherTimeline.replaceChildren(...points.map((hour) => {
      const item = document.createElement("div");
      item.className = "weather-hour";
      item.innerHTML = '<span class="weather-hour-icon"></span><b class="weather-hour-temp"></b>';
      item.style.left = plot
        ? `${plot.bbox.left / pixelRatio() + plot.valToPos(hour.valid_at, "x")}px`
        : `${((hour.valid_at - min) / Math.max(1, max - min)) * 100}%`;
      item.querySelector<HTMLElement>(".weather-hour-icon")!.innerHTML = weatherIllustration(hour.weather_code, hour.is_day, 30);
      item.querySelector(".weather-hour-temp")!.textContent = hour.temperature_c == null ? "– °C" : `${Math.round(hour.temperature_c)}°C`;
      item.title = weatherLabel(hour.weather_code ?? -1);
      return item;
    }));
    weatherStrip.hidden = points.length === 0;
  };
  // The two charts share one window: zooming either zooms both.
  const group = new ChartGroup();
  let visible = false;
  let blinkedFor = state.readings;

  const chartOptions = (isMain: boolean, legend: () => void) => ({
    isMain,
    heroKey: hero.key,
    ratingWatts: context.ratingWatts,
    limitWatts: context.limitWatts,
    timezone: context.timezone,
    solarTimes: () => ({ sunriseAt: state.now?.sunrise_at ?? null, sunsetAt: state.now?.sunset_at ?? null }),
    weatherHours: (): WeatherHour[] => state.weather?.date === state.selectedDate ? state.weather.hours : [],
    fineZoom: matchMedia("(pointer: fine)").matches,
    isToday: (date: string) => date === state.today.today,
    shown,
    onSeriesToggle: (key: string, show: boolean) => {
      state.toggles.set(key, show);
      legend();
      paintWeather();
    },
    onWindowChange: paintWeather,
    onPlotReady: (root: HTMLElement) => {
      if (!isMain) return;
      const liveReadout = root.querySelector<HTMLElement>(".u-legend");
      const plotArea = root.querySelector<HTMLElement>(".u-wrap");
      root.insertBefore(weatherStrip, liveReadout ?? plotArea?.nextSibling ?? null);
    },
    peaksWhileProducing: (metric: Metric) => metric.peak === "while_producing",
    group,
  });

  /** One chart on this screen: its plot, legend, and what it last drew. */
  interface Slot {
    pane: Pane | null;
    element: HTMLElement;
    chart: DayChart | null;
    legend: () => void;
    drawn: unknown[];
    inView: boolean;
    /** The canvas height last given to its chart. */
    height: number;
  }

  const sizeSlot = (slot: Slot, height: number) => {
    slot.height = height;
    slot.chart?.resize(Math.max(280, slot.element.clientWidth || 640), height);
  };

  const legendFor = (slot: Slot, container: HTMLElement) =>
    slot.pane
      ? createLegend(container, slot.pane, shown, (metric) => {
          const showing = shown(metric);
          if (slot.chart) slot.chart.setSeriesShown(metric.key, !showing);
          else {
            state.toggles.set(metric.key, !showing);
            slot.legend();
          }
        })
      : () => {};

  const main: Slot = { pane, element: mainElement, chart: null, legend: () => {}, drawn: [], inView: true, height: 320 };
  main.legend = legendFor(main, find(".main-legend"));
  const companion: Slot = { pane: null, element: companionElement, chart: null, legend: () => {}, drawn: [], inView: true, height: 200 };

  // A chart far below the screen skips its redraws until it comes near, so
  // the cards and the second chart cost nothing while a phone shows the top.
  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const slot = entry.target === mainElement ? main : companion;
              slot.inView = entry.isIntersecting;
            }
            if (visible) paintCharts();
          },
          { rootMargin: "100% 0px" },
        )
      : null;
  observer?.observe(mainElement);
  observer?.observe(companionElement);

  const chooseCompanion = (name: string | null) => {
    const chosen = panes.others.find((candidate) => candidate.name === name) ?? panes.others[0] ?? null;
    for (const button of companionTabs.children) {
      button.setAttribute("aria-pressed", String((button as HTMLElement).dataset.pane === chosen?.name));
    }
    companion.chart?.destroy();
    companion.chart = null;
    companion.drawn = [];
    companionElement.replaceChildren();
    companion.pane = chosen;
    companion.legend = legendFor(companion, find(".companion-legend"));
    companion.legend();
    if (chosen) rememberCompanion(chosen.name);
  };
  for (const candidate of panes.others) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chart-tab";
    button.dataset.pane = candidate.name;
    button.textContent = candidate.title;
    button.addEventListener("click", () => {
      chooseCompanion(candidate.name);
      if (visible) {
        paintCharts();
        fit();
      }
    });
    companionTabs.appendChild(button);
  }
  companionHead.hidden = panes.others.length === 0;
  companionElement.hidden = panes.others.length === 0;
  chooseCompanion(rememberedCompanion());

  /**
   * Sizes the charts. A phone and a narrow computer screen use fixed shares
   * of the window. A wide screen fills down to the footer, or as far as the
   * cards beside the charts reach when that is further; the cards
   * themselves stay as tall as their rows.
   */
  const fit = () => {
    if (!visible) return;
    const page = document.querySelector(".page");
    const pageStyle = page ? getComputedStyle(page) : null;
    const gap = parseFloat(getComputedStyle(element).rowGap) || 16;
    const cardTop = chartCard.getBoundingClientRect().top + window.scrollY;
    // Everything in the chart card but the canvases, from the parts around
    // them: a canvas takes its new size a moment after it is asked to, so
    // the card's own height cannot be trusted here.
    const cardStyle = getComputedStyle(chartCard);
    const legends = [...chartCard.querySelectorAll(".u-legend")].reduce((sum, legend) => sum + boxHeight(legend), 0);
    const chrome =
      (parseFloat(cardStyle.paddingTop) || 0) +
      (parseFloat(cardStyle.paddingBottom) || 0) +
      (parseFloat(cardStyle.borderTopWidth) || 0) +
      (parseFloat(cardStyle.borderBottomWidth) || 0) +
      boxHeight(chartCard.querySelector(".card-head")) +
      boxHeight(companionHead) +
      boxHeight(chartKey) +
      boxHeight(chartNote) +
      boxHeight(weatherStrip) +
      legends;
    const heights = chartHeights({
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      columnHeight: heroCard.offsetHeight + gap + cards.element.offsetHeight,
      screenSpace:
        window.innerHeight -
        cardTop -
        (parseFloat(pageStyle?.rowGap ?? "") || 16) -
        gap -
        boxHeight(weatherCard) -
        boxHeight(document.querySelector(".footer")) -
        (parseFloat(pageStyle?.paddingBottom ?? "") || 0),
      chrome,
    });
    sizeSlot(main, heights.main);
    sizeSlot(companion, heights.companion);
    // Browser zoom changes both the plot's CSS size and canvas pixel ratio.
    // Reposition the DOM weather markers after uPlot has resized its plot.
    paintWeather();
  };

  const paintMeter = (watts: number, countdown: number | null) => {
    const fraction = context.limitWatts > 0 ? watts / context.limitWatts : 0;
    meter.style.width = (Math.max(0, Math.min(1, fraction)) * 100).toFixed(1) + "%";
    meter.classList.toggle("ceiling", fraction >= 0.9);
    caption.textContent = meterCaption(watts, context.limitWatts, countdown);
  };

  const paintHero = () => {
    const now = state.now;
    const reading = now?.reading;
    if (!now || !reading) return;
    heroCard.classList.remove("loading");
    const value = reading.values[hero.key];
    heroValue.textContent = formatNumber(value, hero.decimals);
    const countdown = context.gridCountdown ? reading.values[context.gridCountdown.key] : null;
    // The meter measures what the limit caps, the power delivered, which
    // runs under the panels' power by the inverter's losses.
    const delivered = reading.values[context.limitMetric.key];
    paintMeter(typeof delivered === "number" ? delivered : 0, typeof countdown === "number" ? countdown : null);
    for (const metric of featured) {
      const text = featuredValues.get(metric.key);
      if (text) text.nodeValue = formatNumber(reading.values[metric.key], metric.decimals);
    }
    updated.textContent = new Date(reading.ts * 1000).toLocaleTimeString(undefined, { timeZone: context.timezone });

    const lines = heroLines(now.today, now.projection, {
      decimals: context.dailyYield.decimals,
      unit: context.dailyYield.unit,
      heroUnit: hero.unit,
      timezone: context.timezone,
    });
    projectionText.textContent = lines.projection ?? "";
    projectionText.hidden = lines.projection === null;
    peakText.textContent = lines.peak ?? "";
    peakText.hidden = lines.peak === null;

    // The dot and the time flash once for each reading the stream brings.
    if (state.readings !== blinkedFor) {
      blinkedFor = state.readings;
      updatedGroup.classList.remove("flash");
      void updatedGroup.offsetWidth;
      updatedGroup.classList.add("flash");
    }
  };

  const paintDayNav = () => {
    const isToday = state.isToday();
    dayNav.paint();
    chartCard.classList.toggle("historical", !isToday);
    const title = pane ? pane.title : "Power";
    chartTitle.textContent = isToday ? title + " today" : title;
  };

  const paintNote = () => {
    const day = state.day;
    if (state.loadError) {
      chartNote.textContent = state.loadError;
      return;
    }
    if (!day || day.date !== state.selectedDate) return;
    if (!day.count) {
      chartNote.textContent = "Nothing recorded on " + displayDate(day.date) + ".";
    } else if (day.date === state.today.today) {
      const count = state.now?.today.date === day.date ? state.now.today.samples : day.count;
      chartNote.textContent = count.toLocaleString() + " readings since midnight";
    } else {
      // The hero card always speaks for today, so a past day's closing
      // totals are stated here instead.
      const parts = [day.count.toLocaleString() + " readings"];
      for (const metric of context.registry.metrics.filter((candidate) => candidate.summary)) {
        const closing = day.closing[metric.key];
        if (closing !== null && closing !== undefined) {
          parts.push(formatNumber(closing, metric.decimals) + " " + metric.unit + " " + metric.summary);
        }
      }
      chartNote.textContent = parts.join("  ·  ");
    }
  };

  /** Draws one chart, building it the first time, and only when what it
   * draws changed. Returns whether it was built just now. */
  const paintSlot = (slot: Slot, isMain: boolean): boolean => {
    const day = state.day;
    if (!slot.pane || !day || !slot.inView) return false;
    let built = false;
    if (!slot.chart) {
      slot.chart = new DayChart(slot.element, slot.pane, chartOptions(isMain, () => slot.legend()));
      sizeSlot(slot, slot.height);
      built = true;
    }
    const now = state.now;
    const reading = now?.reading;
    const projection =
      isMain && day.date === state.today.today && state.curve && now && reading && reading.ts >= day.from
        ? projectionPath(state.curve, now.projection, now.today.yield_kwh ?? 0, reading.ts, day.from)
        : null;
    // A past day keys to no path at all, so it is never redrawn by readings
    // that belong to today.
    const next = [day, day.latest(), pathKey(projection), isMain ? state.weather : null];
    if (next.every((part, index) => part === slot.drawn[index])) return built;
    const newDay = slot.drawn[0] !== day;
    slot.drawn = next;
    slot.chart.setData(day, projection);
    slot.legend();
    return built || newDay;
  };

  /** Names the kinds of stretch the shown day has under the power chart.
   * Returns whether the key appeared or went, which moves what is below. */
  const paintKey = (): boolean => {
    const stretches = state.day?.stretches;
    const atLimit = Boolean(stretches?.at_limit.length);
    const derating = Boolean(stretches?.derating.length);
    keyAtLimit.hidden = !atLimit;
    keyDerating.hidden = !derating;
    const wasHidden = chartKey.hidden;
    chartKey.hidden = !atLimit && !derating;
    return wasHidden !== chartKey.hidden;
  };

  const paintCharts = () => {
    const mainChanged = paintSlot(main, true);
    const companionChanged = paintSlot(companion, false);
    const keyChanged = paintKey();
    // A chart built, a new day drawn or the key coming or going can change
    // the card's height, so the layout is fitted again; ordinary readings
    // never do.
    if (mainChanged || companionChanged || keyChanged) fit();
  };

  const paint = () => {
    paintHero();
    paintDayNav();
    paintNote();
    paintWeather();
    cards.paint(state.now);
    paintCharts();
  };

  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(fit, 150);
  });

  state.subscribe(() => {
    if (visible) paint();
  });
  main.legend();

  return {
    element,
    show() {
      visible = true;
      element.hidden = false;
      // A reading that came while another tab was showing is not flashed.
      blinkedFor = state.readings;
      paint();
      fit();
    },
    hide() {
      visible = false;
      element.hidden = true;
    },
  };
}
