/**
 * System health (#/health): the output measured against what the weather says it should have been.
 * See health/model.ts for how the numbers are made. Layout follows the design: a score card beside
 * the performance chart and the last week, a cleaning card below; on a phone one column, with the
 * energy waterfall in place of the stacked bar.
 */
import { renderPerformance, renderRing, renderWaterfall } from "../charts/health";
import { dayLabel, esc, num } from "../format";
import { bound, html, remPixels } from "../lib/dom";
import { icon } from "../lib/icons";
import { onThemeChange } from "../lib/theme";
import { addDays } from "../periods";
import { HealthData } from "../health/data";
import { buildHealth, cleaningAdvice, headline, summariseWeather, unitValue, type DayWeather, type HealthModel, type Row, type Tone } from "../health/model";
import type { SettingsStore } from "../settings/store";
import type { Store } from "../store";

export interface HealthView {
  el: HTMLElement;
  show(): void;
  hide(): void;
  update(): void;
}

const CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const toneVar = (tone: Tone) => (tone === "ok" ? "var(--ok)" : tone === "warn" ? "var(--solarT)" : tone === "bad" ? "var(--heat)" : "var(--t3)");
const mark = (tone: Tone) => (tone === "ok" ? CHECK : `<b>${tone === "idle" ? "–" : "!"}</b>`);

/** The five rows under the score. */
export function rowsHtml(model: HealthModel): string {
  const by = new Map<string, Row>(model.rows.map((row) => [row.key, row]));
  const pct = (value: number | null, digits = 0) => (value === null ? "–" : `${(value * 100).toFixed(digits)}%`);
  const temp = model.meanTempC === null ? null : Math.round(model.meanTempC);
  const lines: Array<{ key: Row["key"]; label: string; sub: string; value: string; small?: string }> = [
    { key: "pr", label: "Output vs expected", sub: "performance ratio", value: pct(model.recent) },
    { key: "temp", label: "Temperature loss", sub: temp === null ? "" : `<span class="lg">at ${temp} °C</span><span class="sm">normal for ${temp} °C</span>`, value: pct(model.tempLoss, 1), small: model.tempLoss === null ? "" : `−${model.tempKwhDay.toFixed(1)} kWh` },
    { key: "soiling", label: "Soiling", sub: "estimated", value: model.baseline === null ? "–" : `≈ ${model.soilingPts.toFixed(1)}%`, small: model.baseline === null ? "" : `−${model.soilingKwhDay.toFixed(1)} kWh` },
    { key: "coverage", label: "Data coverage", sub: "last 30 days", value: pct(model.coverage, 1) },
    { key: "faults", label: "Faults", sub: "last 30 days", value: String(model.faultCount) },
  ];
  return lines
    .map((line) => {
      const row = by.get(line.key) as Row;
      return `<div class="hl-row" data-tone="${row.tone}" data-row="${line.key}"><span class="hl-mk" style="color:${toneVar(row.tone)}">${mark(row.tone)}</span><div class="hl-rb"><span class="hl-rl">${esc(line.label)} ${line.sub ? `<span class="hl-rs">${line.sub.startsWith("<") ? line.sub : esc(line.sub)}</span>` : ""}</span><div class="hl-bar"><i style="width:${(row.bar * 100).toFixed(0)}%;background:${toneVar(row.tone)}"></i></div></div><span class="hl-rv">${esc(line.value)}${line.small ? `<small>${esc(line.small)}</small>` : ""}</span></div>`;
    })
    .join("");
}

const BADGE: Record<HealthModel["grade"], { text: string; tone: Tone }> = {
  good: { text: "Good", tone: "ok" },
  fair: { text: "Fair", tone: "warn" },
  poor: { text: "Needs attention", tone: "bad" },
  waiting: { text: "Not enough data", tone: "idle" },
};

export function mountHealth(store: Store, data: HealthData, settings: SettingsStore): HealthView {
  const cfg = store.cfg;
  const el = html(`
    <div class="hl" hidden>
      <div class="st-titles"><h2 class="st-title">System health</h2><span class="st-sub">Output measured against what the weather says it should be</span></div>
      <div class="hl-main">
        <div class="hl-left">
          <section class="card hl-score" aria-label="Health score">
            <div class="hl-top">
              <div class="hl-ring"><span data-b="ring"></span><div class="hl-rn"><b data-b="score">–</b><span>of 100</span></div></div>
              <div class="hl-say"><span class="hl-badge" data-b="badge"></span><span class="hl-sub" data-b="say"></span></div>
            </div>
            <div class="hl-rows" data-b="rows"></div>
            <div class="hl-split dk" data-b="split" hidden>
              <div class="hl-sh"><span>Where today's energy went</span><span>kWh, projected</span></div>
              <div class="hl-sbar" data-b="sbar"></div>
              <div class="hl-sends"><span>Potential <b data-b="sPot"></b></span><span>Generated <b data-b="sGen"></b></span></div>
              <div class="hl-slegend" data-b="slegend"></div>
            </div>
          </section>
        </div>
        <div class="hl-right">
          <section class="card hl-pr" aria-label="Performance ratio">
            <div class="hl-head"><h2>Performance ratio</h2><span>Last 30 days</span></div>
            <p class="hl-text">Actual output divided by expected output for that day’s sunshine and temperature. A cloudy day does not pull it down, so a steady slide means the panels or the inverter, not the weather.</p>
            <div class="hl-plot" data-b="plot"></div>
          </section>
          <section class="card hl-water" aria-label="Where the energy went">
            <div class="hl-head"><h2>Where the energy went</h2><span>Today · kWh, projected</span></div>
            <p class="hl-text">Start from what the sun delivered, subtract each loss, and you land on what you generated.</p>
            <div class="hl-plot" data-b="water"></div>
          </section>
          <section class="card hl-week" aria-label="Daily comparison">
            <div class="hl-head"><h2>Last 7 days</h2><span><span class="lg">Made, of expected kWh, and performance ratio</span><span class="sm">kWh</span></span></div>
            <div class="hl-wh" aria-hidden="true"><span>Day</span><span>Made</span><span>Expected</span><span>PR</span></div>
            <div class="hl-days" data-b="days"></div>
          </section>
        </div>
      </div>
      <section class="card hl-clean" aria-label="Cleaning">
        <div class="hl-cc">
          <span class="hl-pill" data-b="cBadge"></span>
          <b class="hl-ct" data-b="cTitle"></b>
          <span class="hl-cb" data-b="cBody"></span>
        </div>
        <div class="hl-facts">
          <div><span>Last cleaned</span><b data-b="cLast"></b></div>
          <div><span>Estimated gain</span><b data-b="cGain"></b></div>
          <div><span>Worth</span><b data-b="cWorth"></b></div>
        </div>
        <div class="hl-acts">
          <button type="button" class="st-btn primary" data-b="mark">${icon("check", 16)} Mark as cleaned</button>
          <button type="button" class="st-btn" data-b="snooze">Remind me in 7 days</button>
        </div>
        <span class="hl-foot">“Last cleaned” is something you tell the app. Soiling is inferred from the trend, so treat it as a nudge, not a measurement.</span>
      </section>
    </div>`);

  const b = <T extends HTMLElement = HTMLElement>(name: string) => bound<T>(el, name);
  let status: "loading" | "ready" | "error" = "loading";
  let loadedFor = "";
  let sequence = 0;
  let visible = false;
  let paintedKey = "";
  let model: HealthModel | null = null;
  let forecast: { dry: number | null; rainOn: string | null } = { dry: null, rainOn: null };

  const summarised = (raw: Map<string, import("../api/bindings").Weather | null>): Map<string, DayWeather | null> =>
    new Map([...raw].map(([date, weather]) => [date, summariseWeather(weather, cfg.kwp)]));

  const load = async () => {
    const mine = ++sequence;
    loadedFor = store.today;
    status = "loading";
    paint();
    try {
      const loaded = await data.load(store.today);
      if (mine !== sequence) return;
      rawRows = loaded.rows;
      rawWeather = loaded.weather;
      // Forecast: days from tomorrow on with no rain, until the first that has some.
      let dry = 0;
      let rainOn: string | null = null;
      for (let step = 1; step <= 7; step++) {
        const date = addDays(store.today, step);
        const day = loaded.forecast.get(date);
        if (!day) break;
        const summary = summariseWeather(day, cfg.kwp);
        if (summary && summary.rainMm >= 2) {
          rainOn = date;
          break;
        }
        dry += 1;
      }
      forecast = { dry: dry > 0 ? dry : null, rainOn };
      status = "ready";
    } catch (failure) {
      if (mine !== sequence) return;
      status = "error";
      console.error("loading the weather for Health failed", failure);
    }
    paint();
  };
  let rawRows: import("../api/bindings").DaySummary[] = [];
  let rawWeather = new Map<string, import("../api/bindings").Weather | null>();

  const projected = (): number | null => {
    const now = store.now;
    const soFar = now?.today.yield_kwh ?? null;
    const projection = now?.projection;
    if (projection?.state === "finished") return projection.yield_kwh;
    if (projection?.state === "on_pace" && soFar !== null) return Math.max(soFar, projection.expected_kwh);
    return null;
  };

  const compute = (): HealthModel => {
    const live = store.now?.today;
    const rows = live ? [...rawRows.filter((row) => row.date !== live.date), live] : rawRows;
    return buildHealth({
      today: store.today,
      rows,
      weather: summarised(rawWeather),
      intervalSeconds: cfg.intervalSeconds,
      earliest: store.earliestDate(),
      cleaned: settings.app.cleaned,
      nowTs: store.now?.reading?.ts ?? Date.now() / 1000,
      todayProjected: projected(),
    });
  };

  const stops = () => remPixels() / 16;

  const paintCharts = () => {
    if (!model) return;
    const k = stops();
    const plot = b("plot");
    const width = plot.clientWidth;
    if (status !== "ready") {
      plot.innerHTML = `<p class="hl-empty">${status === "error" ? "Couldn't load the weather to compare with." : "Comparing with the weather…"}</p>`;
    } else if (model.comparedDays < 5) {
      plot.innerHTML = `<p class="hl-empty">Needs about five days of readings with weather to compare. ${model.comparedDays} so far.</p>`;
    } else if (width > 0) {
      plot.innerHTML = renderPerformance({ width, k, points: model.series, band: model.band, event: model.event, today: store.today });
    }
    const water = b("water");
    if (model.energy && water.clientWidth > 0) water.innerHTML = renderWaterfall(water.clientWidth, k, model.energy);
    else if (!model.energy) water.innerHTML = `<p class="hl-empty">${status === "ready" ? "Available once the server can project today." : "Comparing with the weather…"}</p>`;
  };

  function paint() {
    model = compute();
    const m = model;
    const grade = BADGE[m.grade];
    b("ring").innerHTML = renderRing(m.score, grade.tone);
    b("score").textContent = m.score === null ? "–" : String(m.score);
    const badge = b("badge");
    badge.dataset.tone = grade.tone;
    badge.innerHTML = `${grade.tone === "ok" ? CHECK : ""}${esc(grade.text)}`;
    b("say").textContent = status === "ready" ? headline(m) : status === "error" ? "Couldn't load the weather to compare with." : "Comparing with the weather…";
    b("rows").innerHTML = rowsHtml(m);

    const split = b("split");
    split.hidden = !m.energy;
    if (m.energy) {
      const e = m.energy;
      b("sbar").innerHTML = [["ok", e.generated], ["heat", e.temperature], ["solar", e.soiling], ["board", e.wiring]].map(([colour, value], index, all) => `<i style="flex:${Math.max(0.0001, value as number)};background:var(--${colour});border-radius:${index === 0 ? "6px 2px 2px 6px" : index === all.length - 1 ? "2px 6px 6px 2px" : "0"}"></i>`).join("");
      b("sPot").textContent = e.potential.toFixed(1);
      b("sGen").textContent = e.generated.toFixed(1);
      b("slegend").innerHTML = [["heat", "Temperature", e.temperature], ["solar", "Soiling", e.soiling], ["board", "Inverter and wiring", e.wiring]].map(([colour, label, value]) => `<span><i style="background:var(--${colour})"></i>${label} −${(value as number).toFixed(1)}</span>`).join("");
    }

    b("days").innerHTML = m.week
      .map((day) => {
        const made = day.made === null ? "–" : day.made.toFixed(1);
        const expected = day.expected === null ? "–" : day.expected.toFixed(1);
        const pr = day.pr === null ? "–" : `${(day.pr * 100).toFixed(1)}%`;
        return `<div class="hl-day" data-tone="${day.tone}" data-date="${day.date}"><span class="hl-dd"><span class="lg">${esc(dayLabel(day.date, false))}</span><span class="sm">${esc(dayLabel(day.date, false).replace(/^\w+ /, ""))}</span></span><span class="hl-dm"><b>${made}</b><i class="of"> of ${expected}</i></span><span class="hl-de">${expected}</span><span class="hl-dp"><span class="hl-bar"><i style="width:${(day.bar * 100).toFixed(0)}%;background:${toneVar(day.tone)}"></i></span><b style="color:${toneVar(day.tone)}">${pr}</b></span></div>`;
      })
      .join("");

    const advice = cleaningAdvice({
      model: m,
      today: store.today,
      cleaned: settings.app.cleaned,
      snoozeUntil: settings.app.snoozeUntil,
      value: unitValue(settings.savings),
      dryDays: forecast.dry,
      rainOn: forecast.rainOn,
    });
    b("cBadge").textContent = advice.badge;
    b("cBadge").dataset.state = advice.state;
    b("cTitle").textContent = advice.title;
    b("cBody").textContent = advice.body;
    b("cLast").textContent = advice.lastCleaned;
    b("cGain").textContent = advice.gain;
    b("cWorth").textContent = advice.worth;
    paintedKey = `${store.revision}|${store.today}|${status}|${store.now?.today.yield_kwh}|${JSON.stringify(store.now?.projection)}|${settings.app.cleaned}|${settings.app.snoozeUntil}`;
    paintCharts();
  }

  b("mark").addEventListener("click", async () => {
    await settings.commit({ app: { ...settings.app, cleaned: store.today, snoozeUntil: null }, savings: settings.savings });
    void load();
  });
  b("snooze").addEventListener("click", () => {
    void settings.commit({ app: { ...settings.app, snoozeUntil: addDays(store.today, 7) }, savings: settings.savings });
  });

  const openDay = (date: string | undefined) => {
    if (!date) return;
    void store.selectDay(date);
    location.hash = "#/";
  };
  el.addEventListener("click", (event) => openDay((event.target as Element).closest<HTMLElement>("[data-date]")?.dataset.date));
  el.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = (event.target as Element).closest<HTMLElement>(".pr-hit");
    if (!target) return;
    event.preventDefault();
    openDay(target.dataset.date);
  });

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => visible && paintCharts());
    observer.observe(b("plot"));
    observer.observe(b("water"));
  }
  onThemeChange(() => visible && paintCharts());
  // Settings can change the array size, so the expected output with it.
  settings.subscribe(() => {
    paintedKey = "";
  });

  return {
    el,
    show() {
      visible = true;
      el.hidden = false;
      if (loadedFor !== store.today || status === "error") void load();
      else paint();
    },
    hide() {
      visible = false;
      el.hidden = true;
    },
    update() {
      if (!visible) return;
      if (loadedFor !== store.today && status !== "loading") void load();
      else if (status === "ready") {
        const key = `${store.revision}|${store.today}|${status}|${store.now?.today.yield_kwh}|${JSON.stringify(store.now?.projection)}|${settings.app.cleaned}|${settings.app.snoozeUntil}`;
        if (key !== paintedKey) paint();
      }
    },
  };
}

void num;
