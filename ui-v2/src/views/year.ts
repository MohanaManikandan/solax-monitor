import type { DaySummary } from "../api/bindings";
import { readStops, type Stops } from "../charts/month";
import { renderStrip } from "../charts/month";
import { renderMonthly, renderPerDay, renderYearRange } from "../charts/year";
import { esc, num, shortDate } from "../format";
import { bound, html, remPixels } from "../lib/dom";
import { onThemeChange } from "../lib/theme";
import { icon } from "../lib/icons";
import { dayMonth, monthName } from "../month/calendar";
import { valueParts } from "../month/tiles";
import type { Store } from "../store";
import { addYears, clampYear, yearOf } from "../year/calendar";
import type { YearData } from "../year/data";
import { buildYear, yearInsights, type YearModel } from "../year/model";
import { yearTiles } from "../year/tiles";
import { line } from "./month";

export interface YearView {
  el: HTMLElement;
  show(year: string | null): void;
  hide(): void;
  update(): void;
}

const ordinal = (n: number) => ["best", "second-best", "third-best"][n] ?? `${n + 1}th`;

export function heroPill(model: YearModel): { text: string; good: boolean } | null {
  if (model.onTrack) return { text: `${monthName(model.onTrack.month)} is on track to be the best month`, good: true };
  if (model.bestMonth) return { text: `${monthName(model.bestMonth.month)} ${model.isCurrent ? "is the best month so far" : "was the best month"}`, good: true };
  return null;
}

/** "Evens out month length. December is on the second-best daily rate." */
export function rateNote(model: YearModel): string {
  const latest = [...model.months].reverse().find((entry) => entry.state !== "none" && entry.average !== null);
  const rank = latest ? model.rate.findIndex((entry) => entry.month === latest.month) : -1;
  if (!latest || rank < 0 || model.rate.length < 2) return "Evens out month length.";
  const name = monthName(latest.month);
  const phrase = rank === 0 ? `${name} has the best daily rate` : rank < 3 ? `${name} is on the ${ordinal(rank)} daily rate` : `${name} ranks ${rank + 1} of ${model.rate.length} for daily rate`;
  return `Evens out month length. ${phrase}.`;
}

function bars(values: Array<{ value: number; ghost?: boolean }>, hi: number): string {
  const top = Math.max(1e-9, ...values.map((item) => item.value));
  return `<div class="m-days-bars" aria-hidden="true">${values
    .map((item, index) => `<i class="${item.ghost ? "ghost" : ""}${index === hi && !item.ghost ? " hi" : ""}" style="height:${item.value <= 0 ? "3px" : `${Math.max(8, (item.value / top) * 100).toFixed(0)}%`}"></i>`)
    .join("")}</div>`;
}

/** The small chart a tile carries under its figure. */
export function yearTileVisual(key: string, model: YearModel, limitW: number): string {
  const months = model.months.filter((entry) => entry.state !== "none");
  if (key === "bestMonth") {
    const values = months.map((entry) => ({ value: entry.state === "current" && entry.projected !== null ? entry.projected : entry.total, ghost: entry.state === "current" && entry.projected !== null }));
    const hi = model.bestMonth ? months.findIndex((entry) => entry.month === model.bestMonth?.month) : -1;
    return bars(values, hi);
  }
  if (key === "limit") {
    const values = months.map((entry) => ({ value: entry.limitSeconds ?? 0 }));
    return bars(values, values.reduce((best, item, index) => (item.value > values[best].value ? index : best), 0));
  }
  if (key === "derate") {
    const values = months.map((entry) => ({ value: entry.derateCount ?? 0 }));
    return bars(values, values.reduce((best, item, index) => (item.value > values[best].value ? index : best), 0));
  }
  if (key === "peak" && model.peak) {
    const scale = Math.max(200, Math.ceil(Math.max(model.peak.watts, limitW) / 200) * 200);
    const marker = limitW > 0 ? `<b style="left:${((limitW / scale) * 100).toFixed(1)}%"></b>` : "";
    return `<div class="m-meter" aria-hidden="true"><i style="width:${((model.peak.watts / scale) * 100).toFixed(1)}%"></i>${marker}</div>`;
  }
  if (key === "specific" && model.yearEnd && model.yearEnd > 0) {
    return `<div class="m-meter flat" aria-hidden="true"><i style="width:${Math.min(100, (model.total / model.yearEnd) * 100).toFixed(1)}%"></i></div>`;
  }
  return "";
}

export function mountYear(store: Store, data: YearData): YearView {
  const cfg = store.cfg;
  const unit = cfg.dailyYield.unit;
  const decimals = cfg.dailyYield.decimals;
  const perKwp = Boolean(store.registry.site.panel_kwp);

  const el = html(`
    <div class="month year" hidden>
      <section class="card m-summary" data-state="loading" aria-label="Year summary">
        <div class="m-nav">
          <button type="button" class="iconbtn" data-b="prev" aria-label="Previous year">${icon("prev", 16, 2)}</button>
          <h2 data-b="title">–</h2>
          <button type="button" class="iconbtn" data-b="next" aria-label="Next year">${icon("next", 16, 2)}</button>
        </div>
        <div class="m-body" data-b="body">
          <div class="m-block">
            <span class="m-cap" data-b="caption">Generated</span>
            <p class="m-total"><span class="big" data-b="total">–</span><span class="unit">${esc(unit)}</span></p>
          </div>
          <div class="m-chips">
            <span class="m-pill" data-b="pill" hidden><span>${line("arrowUp", 13, 2.6)}</span><span data-b="pillText"></span></span>
            <span class="m-avg" data-b="days"></span>
          </div>
          <button type="button" class="textbtn m-jump" data-b="current">Back to this year</button>
          <div class="m-forecast" data-b="forecast" hidden>
            <hr>
            <div class="m-split top"><span class="m-cap" data-b="fCap"></span><span data-b="fBasis"></span></div>
            <p class="m-ftotal"><span data-b="fExpected"></span><small data-b="fUnit"></small></p>
            <div class="m-scale" aria-hidden="true"><i class="m-proj" data-b="sProj"></i><i class="m-sofar" data-b="sSofar"></i></div>
            <div class="m-split"><span>0</span><span data-b="fMax"></span></div>
          </div>
        </div>
        <div class="m-empty" data-b="empty" hidden>
          <p data-b="emptyText"></p>
          <button type="button" class="textbtn" data-b="nearest"></button>
        </div>
      </section>

      <div class="m-tiles" data-b="tiles"></div>

      <section class="card m-charts" aria-label="Generation charts">
        <div class="chead"><h2>Monthly generation</h2>
          <div class="legend">
            <span class="k">Low<i class="m-ramp"></i>High generation</span>
            <span class="k"><i class="m-dashsw"></i>Projected</span>
            <span class="k"><i class="m-avgsw"></i><span data-b="avgLegend">Average full month</span></span>
          </div>
        </div>
        <div class="plot m-plot" data-b="monthly"></div>
        <hr>
        <div class="chead"><h2>Average per day</h2><span class="dim" data-b="rateNote"></span></div>
        <div class="plot m-plot" data-b="perday"></div>
        <hr>
        <div class="chead"><h2>Daily range</h2><span class="dim" data-b="rangeNote"></span></div>
        <div class="plot m-plot" data-b="range"></div>
      </section>

      <section class="card m-insights" data-b="insights" hidden>
        <div class="chead"><h2>Worth a look</h2><span class="dim" data-b="insightNote"></span></div>
        <div class="m-cards" data-b="cards"></div>
      </section>
    </div>`);

  const summary = el.querySelector(".m-summary") as HTMLElement;
  const titleEl = bound(el, "title");
  const prev = bound<HTMLButtonElement>(el, "prev");
  const next = bound<HTMLButtonElement>(el, "next");
  const currentButton = bound<HTMLButtonElement>(el, "current");
  const body = bound(el, "body");
  const empty = bound(el, "empty");
  const emptyText = bound(el, "emptyText");
  const nearest = bound<HTMLButtonElement>(el, "nearest");
  const tilesEl = bound(el, "tiles");
  const charts = el.querySelector(".m-charts") as HTMLElement;
  const monthlyEl = bound(el, "monthly");
  const perDayEl = bound(el, "perday");
  const rangeEl = bound(el, "range");
  const insightsEl = bound(el, "insights");
  const cardsEl = bound(el, "cards");

  let year = yearOf(store.today);
  let rows: DaySummary[] = [];
  let status: "loading" | "ready" | "error" = "loading";
  let error = "";
  let loadedFor = "";
  let sequence = 0;
  let stops: Stops = readStops();
  let visible = false;
  let paintedKey = "";
  let model: YearModel | null = null;

  const go = (target: string) => {
    location.hash = target === yearOf(store.today) ? "#/year" : `#/year/${target}`;
  };
  prev.addEventListener("click", () => go(addYears(year, -1)));
  next.addEventListener("click", () => go(addYears(year, 1)));
  currentButton.addEventListener("click", () => go(yearOf(store.today)));
  nearest.addEventListener("click", () => {
    if (nearest.dataset.target) go(nearest.dataset.target);
  });

  const openMonth = (month: string) => {
    location.hash = `#/month/${month}`;
  };
  monthlyEl.addEventListener("click", (event) => {
    const column = (event.target as Element).closest<SVGElement>(".y-col");
    if (column?.dataset.month) openMonth(column.dataset.month);
  });
  monthlyEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const column = (event.target as Element).closest<SVGElement>(".y-col");
    if (!column?.dataset.month) return;
    event.preventDefault();
    openMonth(column.dataset.month);
  });

  const load = async () => {
    const mine = ++sequence;
    status = "loading";
    error = "";
    loadedFor = `${year}|${store.today}`;
    paint();
    try {
      const loaded = await data.rows(year, store.today);
      if (mine !== sequence) return;
      rows = loaded;
      status = "ready";
    } catch (failure) {
      if (mine !== sequence) return;
      status = "error";
      error = failure instanceof Error ? failure.message : String(failure);
    }
    paint();
  };

  /** The loaded rows with today's replaced by the live figures. */
  const liveRows = (): DaySummary[] => {
    const now = store.now?.today;
    if (!now || yearOf(now.date) !== year) return rows;
    return [...rows.filter((row) => row.date !== now.date), now];
  };

  const build = (): YearModel =>
    buildYear({
      year,
      rows: liveRows(),
      today: store.today,
      capacity: { kw: cfg.kwp },
      co2KgPerKwh: cfg.co2KgPerKwh,
      projection: store.now?.projection ?? null,
      earliestDate: store.earliestDate(),
      liveLifetimeKwh: store.now?.today.lifetime_kwh ?? null,
    });

  const paintCharts = () => {
    if (!model || !visible) return;
    const k = remPixels() / 16;
    const width = Math.floor(monthlyEl.clientWidth);
    if (width < 200) return;
    monthlyEl.innerHTML = renderMonthly({ width, k, model, stops, unit });
    perDayEl.innerHTML = renderPerDay({ width, k, model, unit });
    rangeEl.innerHTML =
      width / k < 480
        ? renderStrip({ width, k, days: model.months.flatMap((entry) => entry.daily), average: model.average, best: model.best, lowest: model.lowest, stops, unit, label: "Each day's energy this year, lowest to best" })
        : renderYearRange({ width, k, model, stops, unit });
  };

  const paintForecast = (current: YearModel) => {
    const box = bound(el, "forecast");
    const end = current.yearEnd;
    box.hidden = end === null;
    if (end === null) return;
    const basis = current.yearEndBasis ? monthName(current.yearEndBasis) : "";
    const lastMonth = current.yearEndBasis?.endsWith("-12");
    bound(el, "fCap").textContent = `${current.year} will end near`;
    bound(el, "fBasis").textContent = lastMonth ? `if ${basis} holds its average` : `if the rest of the year holds ${basis}'s average`;
    bound(el, "fExpected").textContent = `≈ ${num(Math.round(end))}`;
    bound(el, "fUnit").textContent = unit;
    const stepSize = 10 ** Math.floor(Math.log10(end)) / 2;
    const top = Math.ceil(end / stepSize) * stepSize;
    const pct = (value: number) => `${Math.min(100, (value / top) * 100).toFixed(2)}%`;
    bound(el, "fMax").textContent = `${num(top)} ${unit}`;
    bound(el, "sSofar").style.width = pct(current.total);
    bound(el, "sProj").style.width = pct(end);
  };

  const paintInsights = (current: YearModel) => {
    const items = yearInsights(current, { decimals, unit });
    insightsEl.hidden = items.length === 0;
    cardsEl.style.setProperty("--cols", String(Math.min(4, Math.max(1, items.length))));
    bound(el, "insightNote").textContent = `Computed from ${current.completed} days of readings`;
    cardsEl.replaceChildren(
      ...items.map((item) => html(`<article class="m-card"><span class="m-ico" data-kind="${item.kind}">${line(item.icon === "cloud" ? "cloud" : item.icon, 18)}</span><h3>${esc(item.title)}</h3><p>${esc(item.body)}</p></article>`)),
    );
  };

  function paint(): void {
    const earliest = yearOf(store.earliestDate());
    const latest = yearOf(store.today);
    titleEl.textContent = year;
    prev.disabled = year <= earliest;
    next.disabled = year >= latest;
    currentButton.hidden = year === latest;
    summary.dataset.state = status;

    if (status === "error") {
      body.hidden = true;
      empty.hidden = false;
      nearest.hidden = true;
      emptyText.textContent = `The day history could not be loaded (${error}). It is tried again when you come back to this screen.`;
      tilesEl.hidden = true;
      charts.hidden = true;
      insightsEl.hidden = true;
      return;
    }
    if (status === "loading") {
      body.hidden = false;
      empty.hidden = true;
      return;
    }

    model = build();
    paintedKey = `${store.revision}|${store.now?.today.yield_kwh}|${store.now?.today.peak_power_w}|${JSON.stringify(store.now?.projection)}`;
    if (model.recorded === 0) {
      body.hidden = true;
      empty.hidden = false;
      emptyText.textContent = `No readings in ${year}.`;
      const target = clampYear(year, earliest, latest);
      nearest.hidden = target === year;
      nearest.dataset.target = target;
      nearest.textContent = `Go to ${target}`;
      tilesEl.hidden = true;
      charts.hidden = true;
      insightsEl.hidden = true;
      return;
    }
    body.hidden = false;
    empty.hidden = true;
    tilesEl.hidden = false;
    charts.hidden = false;

    bound(el, "caption").textContent = model.isCurrent ? "Generated so far" : "Generated";
    bound(el, "total").textContent = num(model.total, 1);
    const pill = heroPill(model);
    const pillEl = bound(el, "pill");
    pillEl.hidden = pill === null;
    bound(el, "pillText").textContent = pill?.text ?? "";
    const since = model.firstDate && model.firstDate > `${year}-01-01` ? `, since ${dayMonth(model.firstDate)}` : "";
    bound(el, "days").textContent = `${model.recorded} ${model.recorded === 1 ? "day" : "days"} recorded${since}`;
    paintForecast(model);

    const current = model;
    const tiles = yearTiles(current, { unit, decimals, limitW: cfg.limitW, timezone: cfg.timezone, co2KgPerKwh: cfg.co2KgPerKwh, perKwp }).map((tile) => {
      const value = `<p class="m-tv">${valueParts(tile.value).map((part) => (part.unit ? `<small>${esc(part.text)}</small>` : esc(part.text))).join("")}</p>`;
      const label = tile.key === "co2"
        ? `<div class="m-tlrow"><span class="m-ico sm" data-kind="good">${line("leaf", 15, 1.9)}</span><p class="m-tl">${esc(tile.label)}</p></div>`
        : `<p class="m-tl">${esc(tile.label)}</p>`;
      return html(`<section class="card m-tile" data-tile="${tile.key}">
        ${label}
        ${value}
        ${tile.lead.map((text) => `<p class="m-td">${esc(text)}</p>`).join("")}
        ${yearTileVisual(tile.key, current, cfg.limitW)}
        ${tile.tail.map((text) => `<p class="m-td">${esc(text)}</p>`).join("")}
      </section>`);
    });
    if (current.lifetimeKwh !== null) {
      const note = current.beforeReadings !== null && current.firstDate
        ? `Since the inverter was installed. ${num(current.beforeReadings, 1)} ${unit} of that came before the readings began on ${shortDate(current.firstDate).replace(/ \d{4}$/, "")}.`
        : "Since the inverter was installed.";
      tiles.push(
        html(`<section class="card m-tile wide life" data-tile="lifetime">
          <div class="m-life"><p class="m-tl">Lifetime yield</p><p class="m-tv">${num(current.lifetimeKwh, 1)}<small>${esc(unit)}</small></p></div>
          <div class="m-life"><p class="m-tl">Lifetime CO₂ avoided</p><p class="m-tv">${num(Math.round(current.lifetimeKwh * cfg.co2KgPerKwh))}<small>kg</small></p></div>
          <p class="m-td life-note">${esc(note)}</p>
        </section>`),
      );
    }
    tilesEl.replaceChildren(...tiles);

    const fullMonths = model.months.filter((entry) => entry.state === "full");
    bound(el, "avgLegend").textContent = fullMonths.length ? `Average full month · ${Math.round(fullMonths.reduce((sum, entry) => sum + entry.total, 0) / fullMonths.length)}` : "Average full month";
    bound(el, "rateNote").textContent = rateNote(model) + (model.average !== null ? ` ${model.year} average ${model.average.toFixed(1)} ${unit}/day (dashed).` : "");
    bound(el, "rangeNote").textContent = `One dot per day across ${model.completed} days. The bar spans each month's lowest to best day. The lowest and best are ringed.`;
    paintInsights(model);
    paintCharts();
  }

  if (typeof ResizeObserver === "function") new ResizeObserver(() => paintCharts()).observe(monthlyEl);
  onThemeChange(() => {
    stops = readStops(el);
    paintCharts();
  });

  return {
    el,
    show(target) {
      visible = true;
      el.hidden = false;
      const wanted = target ?? yearOf(store.today);
      stops = readStops(el);
      if (wanted !== year || loadedFor !== `${wanted}|${store.today}`) {
        year = wanted;
        void load();
      } else {
        paint();
      }
    },
    hide() {
      visible = false;
      el.hidden = true;
    },
    update() {
      if (!visible) return;
      stops = readStops(el);
      if (loadedFor !== `${year}|${store.today}`) void load();
      else if (status === "ready") {
        const key = `${store.revision}|${store.now?.today.yield_kwh}|${store.now?.today.peak_power_w}|${JSON.stringify(store.now?.projection)}`;
        if (key !== paintedKey) paint();
      }
    },
  };
}
