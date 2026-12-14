import { num, shortDate, unitLabel } from "../format";
import type { LifetimeSavings } from "../savings/lifetime";
import { roundedRupees } from "../savings/lifetime";
import { html } from "../lib/dom";
import type { SettingsStore } from "../settings/store";
import { valueOf, type Store } from "../store";

export interface LifetimeRow {
  label: string;
  value: string;
  /** Where an empty value points the reader to fill it in. */
  href?: string;
}

/** Tonnes of CO₂ avoided by `kwh` of solar, at the site's grid factor. */
export function co2Tonnes(kwh: number, kgPerKwh: number): string {
  const tonnes = (kwh * kgPerKwh) / 1000;
  return `≈ ${num(tonnes, tonnes < 10 ? 2 : 1)} t`;
}

/** `savings`: undefined leaves the row out; null shows it empty with a way to fill it in. */
export function lifetimeRows(store: Store, commissioned: string | null = null, savings?: number | null): LifetimeRow[] {
  const cfg = store.cfg;
  const reading = store.now?.reading ?? null;
  const rows: LifetimeRow[] = [];
  const total = cfg.lifetime ? valueOf(reading, cfg.lifetime.key) : null;
  if (cfg.lifetime) rows.push({ label: "Generated, all time", value: total === null ? "–" : `${num(total, cfg.lifetime.decimals)} ${unitLabel(cfg.lifetime.unit)}` });
  const hours = cfg.byKey.get("running_hours");
  if (hours) {
    const value = valueOf(reading, hours.key);
    rows.push({ label: hours.label, value: value === null ? "–" : `${num(value, hours.decimals)} ${unitLabel(hours.unit)}` });
  }
  if (commissioned) rows.push({ label: "In service since", value: shortDate(commissioned) });
  rows.push({ label: "Rated power", value: `${num(cfg.ratingW)} W` });
  if (total !== null) rows.push({ label: "CO₂ avoided", value: co2Tonnes(total, cfg.co2KgPerKwh) });
  if (savings !== undefined) {
    rows.push(
      savings === null
        ? { label: "Savings, estimated", value: "Add readings", href: "#/readings" }
        : { label: "Savings, estimated", value: `≈ ₹${roundedRupees(savings).toLocaleString("en-IN")}`, href: "#/savings" },
    );
  }
  return rows;
}

export function mountLifetime(store: Store, settings: SettingsStore, savings?: LifetimeSavings): { el: HTMLElement; update(): void } {
  const el = html(`
    <section class="card lifetime" aria-label="Lifetime">
      <h2 class="tag">Lifetime</h2>
      <dl class="rows" data-b="rows"></dl>
    </section>`);
  const list = el.querySelector("dl") as HTMLElement;
  const paint = () => {
    if (!store.now?.reading) return;
    list.replaceChildren(
      ...lifetimeRows(store, settings.app.commissioned, savings ? savings.value : undefined).map((row) => {
        const line = html(`<div class="row"><dt></dt><dd></dd></div>`);
        (line.querySelector("dt") as HTMLElement).textContent = row.label;
        const value = line.querySelector("dd") as HTMLElement;
        if (row.href) {
          const link = document.createElement("a");
          link.href = row.href;
          link.textContent = row.value;
          link.className = savings?.value === null ? "row-link empty" : "row-link";
          if (savings?.value === null) link.title = "Enter meter readings on Savings and this fills in";
          value.append(link);
        } else value.textContent = row.value;
        return line;
      }),
    );
  };
  savings?.subscribe(paint);
  return {
    el,
    update() {
      paint();
      void savings?.refresh();
    },
  };
}
