import type { DaySummary } from "../api/bindings";
import { readStops, renderCumulative, renderDaily, renderRange, renderStrip, axisMax, type Stops } from "../charts/month";
import { esc, num } from "../format";
import { bound, html, remPixels } from "../lib/dom";
import { onThemeChange } from "../lib/theme";
import { icon } from "../lib/icons";
import { addMonths, clampMonth, dayMonth, monthName, monthOf, monthTitle } from "../month/calendar";
import type { MonthData } from "../month/data";
import { buildMonth, insightsFor, type MonthModel } from "../month/model";
import { tilesFor, valueParts } from "../month/tiles";
import type { Store } from "../store";

export interface MonthView {
  el: HTMLElement;
  /** Show this month, or the current one when null. */
  show(month: string | null): void;
  /** Leave the screen. */
  hide(): void;
  /** Repaint from the store's latest readings. */
  update(): void;
}

export function summarySentence(model: MonthModel, unit: string): { caption: string; comparison: string | null; average: string | null; dayLine: string; togoLine: string } {
  const previousName = model.previous ? monthName(model.previous.month) : "";
  let comparison: string | null = null;
  if (model.versusPrevious !== null) {
    const percent = Math.round(Math.abs(model.versusPrevious));
    comparison = percent === 0 ? `Same per day as ${previousName}` : `${percent}% per day vs ${previousName}`;
  }
  const togo = model.daysInMonth - model.elapsed;
  return {
    caption: model.isCurrent ? "Generated so far" : "Generated",
    comparison,
    average: model.average === null ? null : `${model.average.toFixed(1)} ${unit}/day average`,
    dayLine: model.isCurrent ? `Day ${model.elapsed} of ${model.daysInMonth}` : `${model.recorded} of ${model.daysInMonth} days recorded`,
    togoLine: model.isCurrent ? `${togo} ${togo === 1 ? "day" : "days"} to go` : "",
  };
}

const ICON_PATHS: Record<string, string> = {
  cloud: "M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 11a3.5 3.5 0 0 0 1 7Z",
  triangle: "M12 4 3 20h18L12 4ZM12 10v5M12 17.5v.5",
  alert: "M12 4 3 20h18L12 4ZM12 10v5M12 17.5v.5",
  pulse: "M3 12h4l3-7 4 14 3-7h4",
  up: "M3 17l6-6 4 4 8-8M15 7h6v6",
  down: "M3 7l6 6 4-4 8 8M15 17h6v-6",
  leaf: "M5 19c0-8 5-13 14-14 0 9-5 14-14 14ZM5 19l7-7",
  arrowUp: "M12 19V5M5 12l7-7 7 7",
  arrowDown: "M12 5v14M5 12l7 7 7-7",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3v2M12 19v2M3 12h2M19 12h2",
  thermo: "M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0Z",
};

export function line(name: string, size: number, stroke = 1.8): string {
  const rem = size / 16;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="width:${rem}rem;height:${rem}rem"><path d="${ICON_PATHS[name]}"/></svg>`;
}

/** The small chart a tile carries under its figure, as markup. */
export function tileVisual(key: string, model: MonthModel, limitW: number): string {
  if (key === "peak" && model.peak) {
    const scale = Math.max(200, Math.ceil(Math.max(model.peak.watts, limitW) / 200) * 200);
    const marker = limitW > 0 ? `<b style="left:${((limitW / scale) * 100).toFixed(1)}%"></b>` : "";
    return `<div class="m-meter" aria-hidden="true"><i style="width:${((model.peak.watts / scale) * 100).toFixed(1)}%"></i>${marker}</div>`;
  }
  if (key === "limit") {
    const days = model.daily.filter((day) => day.limitSeconds !== null);
    const most = Math.max(1, ...days.map((day) => day.limitSeconds as number));
    return `<div class="m-days-bars" aria-hidden="true">${days
      .map((day) => {
        const seconds = day.limitSeconds as number;
        const height = seconds === 0 ? "3px" : `${Math.max(8, (seconds / most) * 100).toFixed(0)}%`;
        return `<i class="${seconds === most && seconds > 0 ? "hi" : ""}" style="height:${height}"></i>`;
      })
      .join("")}</div>`;
  }
  if (key === "derate") {
    return `<div class="m-dots" aria-hidden="true">${model.daily.map((day) => `<i class="${(day.derateCount ?? 0) > 0 ? "hot" : ""}"></i>`).join("")}</div>`;
  }
  if (key === "specific" && model.forecast && model.forecast.expected > 0) {
    return `<div class="m-meter flat" aria-hidden="true"><i style="width:${Math.min(100, (model.total / model.forecast.expected) * 100).toFixed(1)}%"></i></div>`;
  }
  return "";
}

export function mountMonth(store: Store, data: MonthData): MonthView {
  const cfg = store.cfg;
  const unit = cfg.dailyYield.unit;
  const decimals = cfg.dailyYield.decimals;
  const perKwp = Boolean(store.registry.site.panel_kwp);

  const el = html(`
    <div class="month" hidden>
      <section class="card m-summary" data-state="loading" aria-label="Month summary">
        <div class="m-nav">
          <button type="button" class="iconbtn" data-b="prev" aria-label="Previous month">${icon("prev", 16, 2)}</button>
          <h2 data-b="title">–</h2>
          <button type="button" class="iconbtn" data-b="next" aria-label="Next month">${icon("next", 16, 2)}</button>
        </div>
        <div class="m-body" data-b="body">
          <div class="m-block">
            <span class="m-cap" data-b="caption">Generated</span>
            <p class="m-total"><span class="big" data-b="total">–</span><span class="unit">${esc(unit)}</span></p>
          </div>
          <div class="m-chips">
            <span class="m-pill" data-b="comparison" hidden><span data-b="pillIcon"></span><span data-b="pillText"></span></span>
            <span class="m-avg" data-b="average"></span>
          </div>
          <div class="m-block tight">
            <div class="m-track"><i data-b="dayFill"></i></div>
            <div class="m-split"><span data-b="dayLine"></span><span data-b="togoLine"></span></div>
          </div>
          <button type="button" class="textbtn m-jump" data-b="current">Back to this month</button>
          <div class="m-forecast" data-b="forecast" hidden>
            <hr>
            <div class="m-split top"><span class="m-cap">On track for</span><span data-b="fRange"></span></div>
            <p class="m-ftotal"><span data-b="fExpected"></span><small data-b="fUnit"></small></p>
            <div class="m-scale" aria-hidden="true">
              <i class="m-proj" data-b="sProj"></i><i class="m-sofar" data-b="sSofar"></i><i class="m-band" data-b="sBand"></i>
            </div>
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
        <div class="chead"><h2>Daily generation</h2>
          <div class="legend">
            <span class="k">Low<i class="m-ramp"></i>High generation</span>
            <span class="k"><i class="m-dashsw"></i>Projected</span>
            <span class="k"><i class="m-avgsw"></i><span data-b="avgName">Average</span></span>
            <span class="k"><i class="m-prevsw"></i><span data-b="prevName">Last month's average</span></span>
          </div>
        </div>
        <div class="plot m-plot" data-b="daily"></div>
        <hr>
        <div class="chead"><h2>Month to date and projection</h2><span class="dim" data-b="cumNote"></span></div>
        <div class="plot m-plot" data-b="cumulative"></div>
        <hr>
        <div class="chead"><h2>Daily range</h2><span class="dim" data-b="rangeNote"></span></div>
        <div class="plot m-plot" data-b="range"></div>
      </section>

      <section class="card m-insights" data-b="insights" hidden>
        <div class="chead"><h2>Worth a look</h2><span class="dim">Computed from this month's readings</span></div>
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
  const dailyEl = bound(el, "daily");
  const cumulativeEl = bound(el, "cumulative");
  const rangeEl = bound(el, "range");
  const insightsEl = bound(el, "insights");
  const cardsEl = bound(el, "cards");

  let month = monthOf(store.today);
  let rows: DaySummary[] = [];
  let previousRows: DaySummary[] = [];
  let status: "loading" | "ready" | "error" = "loading";
  let error = "";
  let loadedFor = "";
  let sequence = 0;
  let stops: Stops = readStops();
  let visible = false;
  let paintedKey = "";

  const go = (target: string) => {
    location.hash = target === monthOf(store.today) ? "#/month" : `#/month/${target}`;
  };
  prev.addEventListener("click", () => go(addMonths(month, -1)));
  next.addEventListener("click", () => go(addMonths(month, 1)));
  currentButton.addEventListener("click", () => go(monthOf(store.today)));
  nearest.addEventListener("click", () => {
    if (nearest.dataset.target) go(nearest.dataset.target);
  });

  const openDay = (date: string) => {
    void store.selectDay(date);
    location.hash = "#/";
  };
  dailyEl.addEventListener("click", (event) => {
    const bar = (event.target as Element).closest<SVGElement>(".m-bar");
    if (bar?.dataset.date) openDay(bar.dataset.date);
  });
  dailyEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const bar = (event.target as Element).closest<SVGElement>(".m-bar");
    if (!bar?.dataset.date) return;
    event.preventDefault();
    openDay(bar.dataset.date);
  });

  const load = async () => {
    const mine = ++sequence;
    status = "loading";
    error = "";
    const today = store.today;
    loadedFor = `${month}|${today}`;
    paint();
    try {
      const [current, before] = await Promise.all([data.rows(month, today), data.rows(addMonths(month, -1), today)]);
      if (mine !== sequence) return;
      rows = current;
      previousRows = before;
      status = "ready";
    } catch (failure) {
      if (mine !== sequence) return;
      status = "error";
      error = failure instanceof Error ? failure.message : String(failure);
    }
    paint();
  };

  /** The loaded rows with today's replaced by the live figures. */
  const liveRows = (list: DaySummary[], within: string): DaySummary[] => {
    const now = store.now?.today;
    if (!now || monthOf(now.date) !== within) return list;
    return [...list.filter((row) => row.date !== now.date), now];
  };

  let model: MonthModel | null = null;
  const build = (): MonthModel => {
    const before = addMonths(month, -1);
    return buildMonth({
      month,
      rows: liveRows(rows, month),
      previousMonth: before,
      previousRows: liveRows(previousRows, before),
      today: store.today,
      capacity: { kw: cfg.kwp },
      co2KgPerKwh: cfg.co2KgPerKwh,
      projection: store.now?.projection ?? null,
    });
  };

  const paintCharts = () => {
    if (!model || !visible) return;
    const k = remPixels() / 16;
    const width = Math.floor(dailyEl.clientWidth);
    if (width < 200) return;
    dailyEl.innerHTML = renderDaily({ width, k, model, stops, unit, decimals });
    cumulativeEl.innerHTML = renderCumulative({ width, k, model, unit });
    // A phone gets the design's one-line strip instead of the two-row plot.
    rangeEl.innerHTML =
      width / k < 480
        ? renderStrip({ width, k, days: model.cells.filter((cell) => cell.state === "done").map((cell) => ({ date: cell.date, kwh: cell.kwh as number })), average: model.average, best: model.best, lowest: model.lowest, stops, unit, label: "Each finished day's energy, lowest to best" })
        : renderRange({ width, k, model, stops, unit });
  };

  const paintInsights = (current: MonthModel) => {
    const items = insightsFor(current, { limitW: cfg.limitW, ratingW: cfg.ratingW, decimals, unit });
    insightsEl.hidden = items.length === 0;
    cardsEl.replaceChildren(
      ...items.map((item) =>
        html(`<article class="m-card"><span class="m-ico" data-kind="${item.kind}">${line(item.icon, 18)}</span><h3>${esc(item.title)}</h3><p>${esc(item.body)}</p></article>`),
      ),
    );
  };

  const paintForecast = (current: MonthModel) => {
    const forecast = current.forecast;
    const box = bound(el, "forecast");
    box.hidden = !forecast;
    if (!forecast) return;
    const last = current.cells[current.cells.length - 1].date;
    bound(el, "fExpected").textContent = `≈ ${num(Math.round(forecast.expected))}`;
    bound(el, "fUnit").textContent = `${unit} by ${dayMonth(last)}`;
    bound(el, "fRange").textContent = `range ${num(Math.round(forecast.low))} – ${num(Math.round(forecast.high))} ${unit}`;
    const top = Math.max(100, Math.ceil((forecast.high * 1.06) / 100) * 100);
    const pct = (value: number) => `${Math.min(100, (value / top) * 100).toFixed(2)}%`;
    bound(el, "fMax").textContent = `${num(top)} ${unit}`;
    bound(el, "sSofar").style.width = pct(current.total);
    const proj = bound(el, "sProj");
    proj.style.width = pct(forecast.expected);
    const band = bound(el, "sBand");
    band.style.left = pct(forecast.low);
    band.style.width = `calc(${pct(forecast.high)} - ${pct(forecast.low)})`;
  };

  function paint(): void {
    const earliest = monthOf(store.earliestDate());
    const latest = monthOf(store.today);
    titleEl.textContent = monthTitle(month);
    prev.disabled = month <= earliest;
    next.disabled = month >= latest;
    currentButton.hidden = month === latest;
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
      emptyText.textContent = `No readings in ${monthTitle(month)}.`;
      const target = clampMonth(month, earliest, latest);
      nearest.hidden = target === month;
      nearest.dataset.target = target;
      nearest.textContent = `Go to ${monthTitle(target)}`;
      tilesEl.hidden = true;
      charts.hidden = true;
      insightsEl.hidden = true;
      return;
    }
    body.hidden = false;
    empty.hidden = true;
    tilesEl.hidden = false;
    charts.hidden = false;

    const text = summarySentence(model, unit);
    bound(el, "caption").textContent = text.caption;
    bound(el, "total").textContent = num(model.total, 1);
    const comparison = bound(el, "comparison");
    comparison.hidden = text.comparison === null;
    comparison.dataset.dir = model.versusPrevious === null ? "" : model.versusPrevious >= 0 ? "up" : "down";
    bound(el, "pillIcon").innerHTML = model.versusPrevious === null ? "" : line(model.versusPrevious >= 0 ? "arrowUp" : "arrowDown", 13, 2.6);
    bound(el, "pillText").textContent = text.comparison ?? "";
    bound(el, "average").textContent = text.average ?? "";
    bound(el, "dayLine").textContent = text.dayLine;
    bound(el, "togoLine").textContent = text.togoLine;
    bound(el, "dayFill").style.width = `${((model.isCurrent ? model.elapsed : model.recorded) / model.daysInMonth) * 100}%`;
    paintForecast(model);

    tilesEl.replaceChildren(
      ...tilesFor(model, { unit, decimals, limitW: cfg.limitW, timezone: cfg.timezone, co2KgPerKwh: cfg.co2KgPerKwh, perKwp }).map((tile) => {
        const value = `<p class="m-tv">${valueParts(tile.value).map((part) => (part.unit ? `<small>${esc(part.text)}</small>` : esc(part.text))).join("")}</p>`;
        if (tile.key === "co2") {
          const [first, ...rest] = tile.details;
          return html(`<section class="card m-tile wide row" data-tile="co2">
            <span class="m-ico lg" data-kind="good">${line("leaf", 22)}</span>
            <div class="m-grow"><p class="m-tl">${esc(tile.label)}</p>${value}</div>
            <p class="m-td end">${[first, ...rest].map(esc).join("<br>")}</p>
          </section>`);
        }
        const lead = tile.details.slice(0, tile.lead);
        const tail = tile.details.slice(tile.lead);
        const shown = model as MonthModel;
        const calm = tile.key === "derate" && shown.derateCount === 0;
        return html(`<section class="card m-tile" data-tile="${tile.key}">
          <p class="m-tl">${esc(tile.label)}</p>
          ${value}
          ${lead.map((text) => `<p class="m-td">${esc(text)}</p>`).join("")}
          ${tileVisual(tile.key, shown, cfg.limitW)}
          ${tail.map((text) => `<p class="m-td${calm ? " ok" : ""}">${esc(text)}</p>`).join("")}
        </section>`);
      }),
    );
    const previousName = model.previous ? monthName(model.previous.month) : "";
    bound(el, "avgName").textContent = `${monthName(month)} average`;
    bound(el, "prevName").textContent = `${previousName} average`;
    bound(el, "rangeNote").textContent = `One dot per finished day, ${monthName(month)} against ${previousName}. The shaded bar spans lowest to best day. The lowest and best are ringed.`;
    const previous = model.previous;
    if (model.forecast && previous && previous.total > 0) {
      const change = Math.round((Math.abs(model.forecast.expected - previous.total) / previous.total) * 100);
      bound(el, "cumNote").textContent = `Ends ≈ ${Math.round(model.forecast.expected)} ${unit}, ${change}% ${model.forecast.expected >= previous.total ? "above" : "below"} ${previousName}'s ${Math.round(previous.total)} ${unit}`;
    } else if (!model.forecast && previous && previous.total > 0 && !model.isCurrent) {
      const change = Math.round((Math.abs(model.total - previous.total) / previous.total) * 100);
      bound(el, "cumNote").textContent = `Finished at ${Math.round(model.total)} ${unit}, ${change}% ${model.total >= previous.total ? "above" : "below"} ${previousName}'s ${Math.round(previous.total)} ${unit}`;
    } else {
      bound(el, "cumNote").textContent = "";
    }
    paintInsights(model);
    paintCharts();
  }

  const redraw = () => paintCharts();
  if (typeof ResizeObserver === "function") new ResizeObserver(redraw).observe(dailyEl);
  onThemeChange(() => {
    stops = readStops(el);
    paintCharts();
  });

  return {
    el,
    show(target) {
      visible = true;
      el.hidden = false;
      const wanted = target ?? monthOf(store.today);
      stops = readStops(el);
      if (wanted !== month || loadedFor !== `${wanted}|${store.today}`) {
        month = wanted;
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
      // A new day, or the first sight of today, changes what the month holds.
      if (loadedFor !== `${month}|${store.today}`) void load();
      else if (status === "ready") {
        // Readings arrive every few seconds; the screen only changes when today's figures do.
        const key = `${store.revision}|${store.now?.today.yield_kwh}|${store.now?.today.peak_power_w}|${JSON.stringify(store.now?.projection)}`;
        if (key !== paintedKey) paint();
      }
    },
  };
}
