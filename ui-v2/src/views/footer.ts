import type { DaySummary } from "../api/bindings";
import { bytes, num, shortDate } from "../format";
import { bound, html } from "../lib/dom";
import { icon } from "../lib/icons";
import { localDate } from "../format";
import type { Store } from "../store";
import { privacy } from "./header";

/** The daily figures of a period as CSV, built here from what the server already sends. */
export function periodCsv(rows: DaySummary[]): string {
  const head = ["date", "yield_kwh", "peak_power_w", "peak_at", "producing_from", "producing_until", "samples", "fault_readings", "limit_seconds", "derate_count", "derate_seconds"];
  const cell = (value: unknown) => (value === null || value === undefined ? "" : String(value));
  const lines = rows.map((row) =>
    [row.date, row.yield_kwh, row.peak_power_w, row.peak_at, row.producing_from, row.producing_until, row.samples, row.fault_readings, row.limit_seconds, row.derate_count, row.derate_seconds].map(cell).join(","),
  );
  return [head.join(","), ...lines].join("\n") + "\n";
}

export interface PeriodDownload {
  /** "month" or "year", for the link's words. */
  noun: string;
  from: string;
  to: string;
  name: string;
}

export function mountFooter(store: Store): { el: HTMLElement; update(): void; showCsv(show: boolean): void; showPeriod(period: PeriodDownload | null): void } {
  const el = html(`
    <footer class="footer">
      <span data-b="line">Loading history…</span>
      <a data-b="csv" href="#" download>${icon("download", 14, 2)}Download <span data-b="csvDay">today</span> as CSV</a>
    </footer>`);
  const line = bound(el, "line");
  const csv = bound<HTMLAnchorElement>(el, "csv");
  const csvDay = bound(el, "csvDay");
  const cfg = store.cfg;

  const paint = () => {
    const now = store.now;
    const reading = now?.reading;
    const serial = cfg.timezone && store.registry.site.inverter_serial ? store.registry.site.inverter_serial : "unknown";
    const shownSerial = privacy.hidden ? "•".repeat(Math.max(11, serial.length)) : serial;
    const bits = [`Inverter ${shownSerial}`];
    if (reading?.device.ver) bits.push(`Firmware ${reading.device.ver}`);
    if (reading?.device.inverter_type !== null && reading?.device.inverter_type !== undefined) bits.push(`API ${reading.device.inverter_type}`);
    if (now?.earliest) bits.push(`History since ${shortDate(localDate(now.earliest, cfg.timezone))}`);
    if (now) bits.push(`${num(now.stored)} readings`, bytes(now.storage_bytes));
    line.textContent = bits.join(" · ");
  };

  const paintLink = () => {
    paintWords();
    if (period) {
      csv.download = period.name;
      csv.href = store.transport.exportRangeUrl ? store.transport.exportRangeUrl(period.from, period.to, "day") : "#";
      return;
    }
    csv.download = `solax-${store.selected}.csv`;
    csv.href = store.transport.exportUrl(store.selected);
  };
  let period: PeriodDownload | null = null;
  let homeLink = true;
  const paintWords = () => {
    csvDay.parentElement?.setAttribute("data-period", period ? "1" : "0");
    csvDay.textContent = period ? `this ${period.noun}` : store.isToday() ? "today" : store.selected;
  };
  csv.addEventListener("click", (event) => {
    if (!period) {
      csv.href = store.transport.exportUrl(store.selected, true);
      return;
    }
    if (store.transport.exportRangeUrl) {
      csv.href = store.transport.exportRangeUrl(period.from, period.to, "day");
      return;
    }
    event.preventDefault();
    const asked = period;
    void store.transport.days(asked.from, asked.to).then((rows) => {
      const blob = new Blob([periodCsv(rows)], { type: "text/csv;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = asked.name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }).catch((failure) => console.error("building the CSV failed", failure));
  });
  window.addEventListener("solax:privacy", paint);

  return {
    el,
    showCsv(show) {
      homeLink = show;
      csv.hidden = !homeLink && !period;
    },
    showPeriod(next) {
      period = next;
      csv.hidden = !homeLink && !period;
      paintLink();
    },
    update() {
      paint();
      paintLink();
    },
  };
}
