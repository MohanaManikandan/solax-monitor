import type { Day, Metric } from "../api/bindings";
import { renderCompanion, type CompanionSeries } from "../charts/companion";
import { renderPower, type Frame } from "../charts/power";
import { gapThreshold, nearest } from "../charts/scale";
import { capitalise, clock, dayLabel, esc, num, unitLabel } from "../format";
import { bound, html, recall, remember, remPixels } from "../lib/dom";
import { icon } from "../lib/icons";
import { addDays } from "../periods";
import type { Store } from "../store";

export type RangeView = "full" | "sofar";

export interface WindowInput {
  dayFrom: number;
  sunrise: number | null;
  sunset: number | null;
  /** First and last reading that was producing. */
  firstProducing: number | null;
  lastProducing: number | null;
  lastTs: number | null;
  isToday: boolean;
  view: RangeView;
  nowSeconds: number;
}

/** The stretch of the day the charts show: sunrise to sunset, widened to any output outside it, or for today's "so far" view, up to the latest reading. */
export function timeWindow(input: WindowInput): [number, number] {
  const rise = input.sunrise ?? input.dayFrom + 6 * 3600;
  const set = input.sunset ?? input.dayFrom + 18 * 3600;
  const start = Math.min(rise, input.firstProducing ?? rise);
  const end = Math.max(set, input.lastProducing ?? set);
  if (input.isToday && input.view === "sofar") {
    const last = Math.min(end, Math.max(input.lastTs ?? input.nowSeconds, start + 3600));
    return [start, Math.min(end, last + (last - start) * 0.04)];
  }
  return [start, Math.max(end, start + 3600)];
}

/** The charts the second slot can show: every charted quantity but the one beside the hero. */
export function companionGroups(metrics: Metric[], heroChart: string): Array<{ name: string; metrics: Metric[] }> {
  const groups = new Map<string, Metric[]>();
  for (const metric of metrics) {
    if (!metric.chart || metric.chart.hidden || metric.chart.name === heroChart) continue;
    if (!groups.has(metric.chart.name)) groups.set(metric.chart.name, []);
    groups.get(metric.chart.name)!.push(metric);
  }
  return [...groups].map(([name, list]) => ({ name, metrics: list }));
}

const SECTION_NAMES: Record<string, string> = { solar: "Solar", grid: "Grid" };
const SECTION_COLOURS: Record<string, string> = { solar: "var(--solar)", grid: "var(--ac)" };
const SPARE_COLOURS = ["var(--heat)", "var(--board)", "var(--ghost)"];

/** Series for a group of metrics, named by section when each metric sits in its own. */
export function seriesFor(group: Metric[], day: Day): CompanionSeries[] {
  const bySection = new Set(group.map((metric) => metric.section)).size === group.length;
  let spare = 0;
  return group.map((metric) => ({
    key: metric.key,
    label: bySection ? SECTION_NAMES[metric.section] ?? capitalise(metric.section) : metric.label,
    colour: SECTION_COLOURS[metric.section] && bySection ? SECTION_COLOURS[metric.section] : SPARE_COLOURS[spare++ % SPARE_COLOURS.length],
    unit: metric.unit,
    decimals: metric.decimals,
    values: day.series[metric.key] ?? [],
  }));
}

const TAB_KEY = "solax.v2.companion";

export function mountChartCard(store: Store): { el: HTMLElement; update(): void } {
  const cfg = store.cfg;
  const heroChart = cfg.hero.chart?.name ?? "power";
  // The design lists Temperature first, then the electrical readings.
  const groups = companionGroups([...cfg.byKey.values()], heroChart).sort((a, b) => Number(b.name === "temperature") - Number(a.name === "temperature"));
  let tab = groups.find((group) => group.name === recall(TAB_KEY))?.name ?? groups[0]?.name ?? null;
  let view: RangeView = "full";
  let frame: Frame | null = null;
  let hoverAt: number | null = null;

  const el = html(`
    <section class="card chart-card" aria-label="Power">
      <div class="chead">
        <div class="ctitle">
          <h2 data-b="title">Power today</h2>
          <div class="seg" role="group" aria-label="Chart range" data-b="range">
            <button type="button" data-range="full">Full day</button>
            <button type="button" data-range="sofar">So far</button>
          </div>
        </div>
        <div class="daynav">
          <button type="button" class="iconbtn sm" data-b="prev" aria-label="Previous day">${icon("prev", 16, 2)}</button>
          <span class="datewrap">
            <button type="button" class="datebtn" data-b="dateBtn" aria-label="Choose a day"><span data-b="dateText"></span></button>
            <input type="date" data-b="date" tabindex="-1" aria-hidden="true">
          </span>
          <button type="button" class="iconbtn sm" data-b="next" aria-label="Next day">${icon("next", 16, 2)}</button>
          <button type="button" class="textbtn" data-b="today">Today</button>
        </div>
      </div>
      <div class="plot" data-b="power" aria-live="off"></div>
      <div class="key" data-b="key" hidden></div>
      <hr>
      <div class="chead sub" ${groups.length ? "" : "hidden"}>
        <div class="seg" role="group" aria-label="Second chart" data-b="tabs"></div>
        <span class="dim axisnote">Same time axis as the power chart</span>
      </div>
      <div class="plot" data-b="comp"></div>
      <p class="note" data-b="note"></p>
      <div class="tip" data-b="tip" role="status" hidden></div>
    </section>`);
  const title = bound(el, "title");
  const range = bound(el, "range");
  const prev = bound<HTMLButtonElement>(el, "prev");
  const next = bound<HTMLButtonElement>(el, "next");
  const todayButton = bound<HTMLButtonElement>(el, "today");
  const dateButton = bound<HTMLButtonElement>(el, "dateBtn");
  const dateText = bound(el, "dateText");
  const dateInput = bound<HTMLInputElement>(el, "date");
  const power = bound(el, "power");
  const keyEl = bound(el, "key");
  const tabsEl = bound(el, "tabs");
  const comp = bound(el, "comp");
  const tip = bound(el, "tip");
  const note = bound(el, "note");

  for (const group of groups) {
    const button = html<HTMLButtonElement>(`<button type="button" data-tab="${esc(group.name)}">${esc(capitalise(group.name))}</button>`);
    tabsEl.appendChild(button);
  }

  const go = (date: string) => {
    const earliest = store.earliestDate();
    if (date < earliest || date > store.today) return;
    void store.selectDay(date);
  };
  prev.addEventListener("click", () => go(addDays(store.selected, -1)));
  next.addEventListener("click", () => go(addDays(store.selected, 1)));
  todayButton.addEventListener("click", () => go(store.today));
  dateButton.addEventListener("click", () => {
    try {
      dateInput.showPicker();
    } catch {
      dateInput.focus();
    }
  });
  dateInput.addEventListener("change", () => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) go(dateInput.value);
  });
  range.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-range]");
    if (!button) return;
    view = button.dataset.range as RangeView;
    update();
  });
  tabsEl.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-tab]");
    if (!button) return;
    tab = button.dataset.tab ?? tab;
    if (tab) remember(TAB_KEY, tab);
    update();
  });

  // Reading a chart: one cursor across both, and a card with the values at that time.
  let cursors: SVGPathElement[] = [];
  let tipIndex = -2;
  const paintCursor = () => {
    if (!cursors.length || !cursors[0].isConnected) cursors = [...el.querySelectorAll<SVGPathElement>("[data-cursor]")];
    const day = store.day;
    if (hoverAt === null || !frame || !day) {
      for (const path of cursors) path.setAttribute("visibility", "hidden");
      tip.hidden = true;
      tipIndex = -2;
      return;
    }
    const x = frame.left + ((hoverAt - frame.tMin) / Math.max(1, frame.tMax - frame.tMin)) * (frame.right - frame.left);
    for (const path of cursors) {
      path.setAttribute("transform", `translate(${x.toFixed(1)} 0)`);
      path.setAttribute("visibility", "visible");
    }
    const index = nearest(day.ts, hoverAt);
    if (index < 0) {
      tip.hidden = true;
      return;
    }
    if (index !== tipIndex) {
      tipIndex = index;
      const rows: string[] = [];
      const add = (label: string, colour: string, value: number | null | undefined, decimals: number, unit: string) => {
        if (value === null || value === undefined) return;
        rows.push(`<div class="tr"><span><i style="background:${colour}"></i>${esc(label)}</span><b>${esc(num(value, decimals))} ${esc(unitLabel(unit))}</b></div>`);
      };
      add("Power", "var(--solar)", day.series[cfg.hero.key]?.[index], cfg.hero.decimals, cfg.hero.unit);
      const group = groups.find((entry) => entry.name === tab);
      if (group) for (const series of seriesFor(group.metrics, day)) add(series.label, series.colour, series.values[index], series.decimals, series.unit);
      tip.innerHTML = `<div class="tt">${esc(clock(day.ts[index], cfg.timezone))}</div>${rows.join("")}`;
    }
    // Beside the cursor, on whichever side has room; the card never changes the page's layout.
    const svg = power.querySelector("svg");
    if (!svg) return;
    const origin = svg.getBoundingClientRect();
    const host = el.getBoundingClientRect();
    tip.hidden = false;
    const gap = 14;
    const px = origin.left - host.left + x;
    const wide = tip.offsetWidth;
    const flip = px + gap + wide > host.width - 8;
    const left = flip ? px - gap - wide : px + gap;
    const topPx = origin.top - host.top + 12;
    tip.style.transform = `translate3d(${Math.max(8, left).toFixed(0)}px, ${topPx.toFixed(0)}px, 0)`;
  };
  let queued = 0;
  const schedule = () => {
    if (queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      paintCursor();
    });
  };

  const pointer = (event: PointerEvent) => {
    if (!frame) return;
    const svg = (event.currentTarget as HTMLElement).querySelector("svg");
    if (!svg) return;
    const x = event.clientX - svg.getBoundingClientRect().left;
    if (x < frame.left || x > frame.right) {
      hoverAt = null;
    } else {
      hoverAt = frame.tMin + ((x - frame.left) / (frame.right - frame.left)) * (frame.tMax - frame.tMin);
    }
    schedule();
  };
  for (const plot of [power, comp]) {
    plot.addEventListener("pointermove", pointer);
    plot.addEventListener("pointerdown", pointer);
    plot.addEventListener("pointerleave", () => {
      hoverAt = null;
      schedule();
    });
  }

  let lastSig = "";
  function update(): void {
    const day = store.day;
    const isToday = store.isToday();
    const earliest = store.earliestDate();
    el.classList.toggle("historical", !isToday);
    title.textContent = isToday ? "Power today" : `Power · ${dayLabel(store.selected, false)}`;
    range.hidden = !isToday;
    for (const button of range.querySelectorAll<HTMLButtonElement>("button")) button.setAttribute("aria-pressed", String(button.dataset.range === view));
    for (const button of tabsEl.querySelectorAll<HTMLButtonElement>("button")) button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
    dateText.textContent = dayLabel(store.selected);
    dateInput.value = store.selected;
    dateInput.min = earliest;
    dateInput.max = store.today;
    prev.disabled = store.selected <= earliest;
    next.disabled = store.selected >= store.today;
    todayButton.disabled = isToday;

    const width = Math.floor(power.clientWidth);
    if (width < 200) return;
    const k = remPixels() / 16;
    const dayName = isToday ? "today" : `on ${dayLabel(store.selected)}`;

    if (!day) {
      frame = null;
      const message = store.dayError ? `Couldn't load this day: ${store.dayError}` : "Loading the day's readings…";
      power.innerHTML = `<p class="empty" role="status">${esc(message)}</p>`;
      comp.innerHTML = "";
      keyEl.hidden = true;
      note.textContent = "";
      return;
    }

    const heroColumn = day.series[cfg.hero.key] ?? [];
    let firstProducing: number | null = null;
    let lastProducing: number | null = null;
    heroColumn.forEach((value, index) => {
      if (value !== null && value > 20) {
        firstProducing ??= day.ts[index];
        lastProducing = day.ts[index];
      }
    });
    const lastTs = day.ts.length ? day.ts[day.ts.length - 1] : null;
    const sunrise = store.weather?.sunrise_at ?? (isToday ? store.now?.sunrise_at ?? null : null);
    const sunset = store.weather?.sunset_at ?? (isToday ? store.now?.sunset_at ?? null : null);
    const [tMin, tMax] = timeWindow({ dayFrom: day.from, sunrise, sunset, firstProducing, lastProducing, lastTs, isToday, view, nowSeconds: Date.now() / 1000 });
    const gap = gapThreshold(day.ts, cfg.intervalSeconds, day.bucket_seconds);
    const nowValue = isToday && store.now?.reading && lastTs !== null ? { ts: lastTs, w: heroColumn[heroColumn.length - 1] ?? 0 } : null;
    const stretches = day.stretches ?? { at_limit: [], derating: [] };

    const view1 = renderPower({
      width, k, ts: day.ts, watts: heroColumn, gapSeconds: gap, dayFrom: day.from, tMin, tMax, limitW: cfg.limitW, fitToData: isToday && view === "sofar", timezone: cfg.timezone,
      now: nowValue && nowValue.w !== null ? nowValue : null,
      sunrise, sunset, median: store.median, weather: store.weather?.hours ?? [],
      atLimit: stretches.at_limit, derating: stretches.derating,
      empty: !day.count
        ? `Nothing recorded on ${dayLabel(day.date)}.`
        : isToday && Date.now() / 1000 < tMin
          ? `Waiting for sunrise at ${clock(tMin, cfg.timezone)}`
          : isToday ? "No output yet today." : `No output recorded ${dayName}.`,
      dayName,
    });
    frame = view1.frame;
    power.innerHTML = view1.svg;
    const sig = `${day.date}:${day.count}`;
    const grew = sig !== lastSig && lastSig.startsWith(day.date + ":");
    lastSig = sig;
    if (grew) for (const box of [power, comp]) { box.classList.remove("grow"); void box.offsetWidth; box.classList.add("grow"); }

    const flags: string[] = [];
    if (stretches.at_limit.length) flags.push(`<span class="k"><i class="sw limit"></i>At the inverter's limit</span>`);
    if (stretches.derating.length) flags.push(`<span class="k"><i class="sw derate"></i>Heat derating</span>`);
    keyEl.hidden = flags.length === 0;
    keyEl.innerHTML = flags.join("");

    const group = groups.find((entry) => entry.name === tab);
    if (group) {
      const series = seriesFor(group.metrics, day);
      comp.innerHTML = renderCompanion({ width, k, frame: view1.frame, ts: day.ts, gapSeconds: gap, dayFrom: day.from, timezone: cfg.timezone, series, title: capitalise(group.name), live: isToday }).svg;
    }

    if (store.dayError) note.textContent = store.dayError;
    else if (!day.count) note.textContent = `Nothing recorded on ${dayLabel(day.date)}.`;
    else if (isToday) note.textContent = `${day.count.toLocaleString()} readings since midnight`;
    else {
      const closing = day.closing[cfg.dailyYield.key];
      const total = typeof closing === "number" ? `${num(closing, cfg.dailyYield.decimals)} ${unitLabel(cfg.dailyYield.unit)} generated · ` : "";
      note.textContent = `${total}${day.count.toLocaleString()} readings`;
    }
    paintCursor();
  }

  // Charts are drawn at the width they are given, so they redraw as it changes.
  let pending = 0;
  const redraw = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(update);
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(redraw).observe(power);
  window.addEventListener("resize", redraw);

  return { el, update };
}
