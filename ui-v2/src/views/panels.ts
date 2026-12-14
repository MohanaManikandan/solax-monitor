import { setHtml } from "../lib/morph";
import type { Metric } from "../api/bindings";
import { clamp, clock, duration, esc, num, unitLabel } from "../format";
import { html } from "../lib/dom";
import { icon } from "../lib/icons";
import { valueOf, type Store } from "../store";

export interface RowSpec {
  label: string;
  note?: string | null;
  now: string;
  peak: string;
  /** Tints the row's value. */
  tone?: "ok" | "warn";
  /** A check mark before the value. */
  check?: boolean;
}

export interface PanelSpec {
  id: string;
  title: string;
  swatch: string;
  fill: "ramp" | "ac" | "heat";
  headline: { value: string; unit: string; fraction: number; peakFraction: number | null; peakText: string };
  rows: RowSpec[];
}

const TEMPERATURE_SCALE = 80;
const NONE = "—";

function reading(metric: Metric, value: number | null): string {
  return value === null ? NONE : `${num(value, metric.decimals)}${metric.unit ? " " + unitLabel(metric.unit) : ""}`;
}

/** The solar, grid and temperature panels, built from the registry's sections. */
export function panelSpecs(store: Store): PanelSpec[] {
  const now = store.now;
  const current = now?.reading ?? null;
  if (!now) return [];
  const cfg = store.cfg;
  const peaks = now.peaks;
  const peakOf = (key: string) => (typeof peaks[key] === "number" ? (peaks[key] as number) : null);
  const rowFor = (metric: Metric): RowSpec => ({
    label: metric.label,
    note: metric.note,
    now: reading(metric, valueOf(current, metric.key)),
    peak: metric.peak ? reading(metric, peakOf(metric.key)) : NONE,
  });
  const peakText = (metric: Metric) => {
    const peak = peakOf(metric.key);
    if (peak === null) return "No peak yet";
    // Only the hero's peak has a time.
    const at = metric.key === cfg.hero.key && now.today.peak_at ? ` · ${clock(now.today.peak_at, cfg.timezone)}` : "";
    return `Peak ${num(peak, metric.decimals)} ${unitLabel(metric.unit)}${at}`;
  };
  const used = new Set([cfg.dailyYield.key, cfg.lifetime?.key, "running_hours", "rated_power", cfg.countdown?.key, cfg.runMode?.key]);
  const section = (name: string, skip: string) => cfg.hero && [...cfg.byKey.values()].filter((metric) => metric.section === name && metric.key !== skip && !used.has(metric.key));
  const share = (watts: number | null) => (watts === null || cfg.limitW <= 0 ? NONE : `${Math.round((watts / cfg.limitW) * 100)}%`);
  const panels: PanelSpec[] = [];

  // Solar, the panels' DC side.
  const heroValue = valueOf(current, cfg.hero.key);
  const projection = now.projection;
  panels.push({
    id: "solar",
    title: "Solar · DC",
    swatch: "var(--solar)",
    fill: "ramp",
    headline: {
      value: num(heroValue, cfg.hero.decimals),
      unit: unitLabel(cfg.hero.unit),
      fraction: cfg.limitW > 0 && heroValue !== null ? clamp(heroValue / cfg.limitW, 0, 1) : 0,
      peakFraction: cfg.limitW > 0 && peakOf(cfg.hero.key) !== null ? clamp((peakOf(cfg.hero.key) as number) / cfg.limitW, 0, 1) : null,
      peakText: peakText(cfg.hero),
    },
    rows: [
      ...section("solar", cfg.hero.key).map(rowFor),
      {
        label: "Generated today",
        now: reading(cfg.dailyYield, valueOf(current, cfg.dailyYield.key)),
        peak: projection.state === "on_pace" ? `of ≈ ${num(projection.expected_kwh, cfg.dailyYield.decimals)}` : NONE,
      },
      { label: "Share of limit", now: share(heroValue), peak: share(peakOf(cfg.hero.key)) },
    ],
  });

  // Grid, the AC side.
  const outValue = valueOf(current, cfg.output.key);
  const efficiency = heroValue !== null && heroValue >= 100 && outValue !== null ? `${num((outValue / heroValue) * 100, 1)}%` : NONE;
  panels.push({
    id: "grid",
    title: "Grid · AC",
    swatch: "var(--ac)",
    fill: "ac",
    headline: {
      value: num(outValue, cfg.output.decimals),
      unit: unitLabel(cfg.output.unit),
      fraction: cfg.limitW > 0 && outValue !== null ? clamp(outValue / cfg.limitW, 0, 1) : 0,
      peakFraction: cfg.limitW > 0 && peakOf(cfg.output.key) !== null ? clamp((peakOf(cfg.output.key) as number) / cfg.limitW, 0, 1) : null,
      peakText: peakText(cfg.output),
    },
    rows: [...section("grid", cfg.output.key).map(rowFor), { label: "DC to AC efficiency", now: efficiency, peak: NONE }],
  });

  // Temperature.
  const temperatures = [...cfg.byKey.values()].filter((metric) => metric.unit === "C");
  const lead = temperatures[0];
  if (lead) {
    const value = valueOf(current, lead.key);
    const count = now.today.derate_count;
    const derate: RowSpec[] = [];
    if (count !== null && count !== undefined) {
      derate.push(
        count === 0
          ? { label: "Heat derating today", now: "None", peak: "", tone: "ok", check: true }
          : { label: "Heat derating today", now: `${count} ${count === 1 ? "time" : "times"}, ${duration(now.today.derate_seconds ?? 0)}`, peak: "", tone: "warn" },
      );
    }
    panels.push({
      id: "temperature",
      title: "Temperature",
      swatch: "var(--heat)",
      fill: "heat",
      headline: {
        value: num(value, lead.decimals),
        unit: unitLabel(lead.unit),
        fraction: value === null ? 0 : clamp(value / TEMPERATURE_SCALE, 0, 1),
        peakFraction: peakOf(lead.key) === null ? null : clamp((peakOf(lead.key) as number) / TEMPERATURE_SCALE, 0, 1),
        peakText: peakText(lead),
      },
      rows: [...temperatures.map(rowFor), ...derate],
    });
  }
  return panels;
}

function panelMarkup(panel: PanelSpec): string {
  const h = panel.headline;
  const fillStyle = `width:${(h.fraction * 100).toFixed(1)}%;${panel.fill === "ramp" ? `background-size:${h.fraction > 0 ? (100 / h.fraction).toFixed(1) : 100}% 100%` : ""}`;
  const peak = h.peakFraction === null ? "" : `<i class="gpeak" style="left:${Math.min(98.5, h.peakFraction * 100).toFixed(1)}%"></i>`;
  const rows = panel.rows
    .map((row) => {
      const note = row.note ? ` <span class="note">${esc(row.note)}</span>` : "";
      // A row with nothing in the peak column lets its value span both.
      const span = row.peak === "" ? ' colspan="2"' : "";
      const tone = row.tone ? ` class="${row.tone}"` : "";
      const peak = row.peak === "" ? "" : `<td class="peak">${esc(row.peak)}</td>`;
      const check = row.check ? icon("check", 14, 2.6) : "";
      return `<tr><th scope="row">${esc(row.label)}${note}</th><td${tone}${span}>${check}${esc(row.now)}</td>${peak}</tr>`;
    })
    .join("");
  return `
    <h2><span class="sw" style="background:${panel.swatch}"></span>${esc(panel.title)}</h2>
    <div class="headline">
      <span class="bignum">${esc(h.value)}<small>${esc(h.unit)}</small></span>
      <div class="gauge"><div class="gfill ${panel.fill}" style="${fillStyle}"></div>${peak}</div>
      <div class="gscale"><span>0</span><span>${esc(h.peakText)}</span></div>
    </div>
    <table class="readings">
      <thead><tr><th><span class="sr">Reading</span></th><th>Now</th><th>Peak</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

const PHONE_LABELS: Record<string, string> = { solar: "Solar", grid: "Grid", temperature: "Inverter" };

export function mountPanels(store: Store): { el: HTMLElement; update(): void } {
  // On a phone the three panels become one card with a switch, as the phone design draws it.
  const el = html(`
    <div class="panels" data-pick="solar">
      <div class="live-head">
        <h2>Live readings</h2>
        <div class="seg" role="group" aria-label="Source"></div>
      </div>
    </div>`);
  const seg = el.querySelector(".seg") as HTMLElement;
  const cards = new Map<string, HTMLElement>();
  seg.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button[data-pick]");
    if (!button) return;
    el.dataset.pick = button.dataset.pick;
    for (const other of seg.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button));
  });
  return {
    el,
    update() {
      for (const panel of panelSpecs(store)) {
        let card = cards.get(panel.id);
        if (!card) {
          card = html(`<section class="card panel" data-id="${esc(panel.id)}" aria-label="${esc(panel.title)} readings"></section>`);
          cards.set(panel.id, card);
          el.appendChild(card);
          const button = html(`<button type="button" data-pick="${esc(panel.id)}" aria-pressed="${el.dataset.pick === panel.id}">${esc(PHONE_LABELS[panel.id] ?? panel.title)}</button>`);
          seg.appendChild(button);
        }
        setHtml(card, panelMarkup(panel));
      }
      // If the first panel is not called "solar", start on whichever came first.
      if (!cards.has(el.dataset.pick as string)) {
        const first = cards.keys().next().value;
        if (first) {
          el.dataset.pick = first;
          seg.querySelector(`[data-pick="${first}"]`)?.setAttribute("aria-pressed", "true");
        }
      }
    },
  };
}
