import { dayLabel, esc } from "../format";
import { Labels, lineBoxes } from "./labels";
import type { Event, EnergySplit, PrPoint, Tone } from "../health/model";
import { dayMonthShort } from "../health/model";

const f = (value: number) => value.toFixed(1);

export interface PrInput {
  width: number;
  k: number;
  points: PrPoint[];
  band: [number, number] | null;
  event: Event | null;
  today: string;
}

/** The y axis: whole percent, on a step that leaves about four gridlines. */
export function prAxis(values: number[], band: [number, number] | null): { low: number; high: number; step: number } {
  const all = [...values, ...(band ? band : [])].map((value) => value * 100).filter(Number.isFinite);
  if (!all.length) return { low: 80, high: 100, step: 5 };
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min;
  const step = span <= 8 ? 2 : span <= 16 ? 4 : span <= 40 ? 10 : 20;
  let low = Math.floor((min - 1) / step) * step;
  let high = Math.ceil((max + 1) / step) * step;
  low = Math.max(0, low);
  high = Math.min(150, Math.max(high, low + step * 2));
  return { low, high, step };
}

/** Thirty days of performance ratio, with the typical range and the event that last cleaned the panels. */
export function renderPerformance(input: PrInput): string {
  const { width, k, points, band, event } = input;
  const narrow = width / k < 560;
  const left = (narrow ? 36 : 44) * k;
  const right = width - (narrow ? 6 : 16) * k;
  const top = 14 * k;
  const plot = (narrow ? 162 : 222) * k;
  const bottom = top + plot;
  const height = bottom + 34 * k;
  const font = 11 * k;
  const values = points.map((point) => point.pr).filter((value): value is number => value !== null);
  const axis = prAxis(values, band);
  const y = (ratio: number) => top + plot * (1 - (ratio * 100 - axis.low) / (axis.high - axis.low));
  const count = Math.max(1, points.length - 1);
  const x = (index: number) => left + ((right - left) * index) / count;

  const parts: string[] = [];
  for (let level = axis.low + axis.step; level <= axis.high + 1e-9; level += axis.step) {
    const at = y(level / 100);
    parts.push(`<path d="M${f(left)} ${f(at)}H${f(right)}" fill="none" class="g-grid" stroke-width="${f(k)}"/>`);
    parts.push(`<text x="${f(left - 6 * k)}" y="${f(at + 4 * k)}" text-anchor="end" font-size="${f(font)}" class="tx3">${level}%</text>`);
  }
  if (band) {
    const bandTop = y(band[1]);
    const bandHeight = y(band[0]) - bandTop;
    parts.push(`<rect x="${f(left)}" y="${f(bandTop)}" width="${f(right - left)}" height="${f(bandHeight)}" class="g-ok" opacity=".08"/>`);
  }

  // Runs of consecutive days with a ratio; a day without one breaks the line.
  const runs: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  points.forEach((point, index) => {
    if (point.pr === null) {
      if (current.length) runs.push(current);
      current = [];
    } else current.push([x(index), y(point.pr)]);
  });
  if (current.length) runs.push(current);
  // Notes sit clear of the line: the typical range names itself at its top or its foot, the event on whichever side has room.
  const labels = new Labels();
  const bounds = { x0: left, x1: right, y0: 0, y1: bottom };
  for (const run of runs) if (run.length > 1) labels.avoid(...lineBoxes(run, 3 * k));
  for (const [px, py] of runs.flat()) labels.avoid({ x0: px - 6 * k, x1: px + 6 * k, y0: py - 6 * k, y1: py + 6 * k });
  if (band) {
    const text = `${narrow ? "Typical" : "Normal range"} ${Math.round(band[0] * 100)}–${Math.round(band[1] * 100)}%`;
    const bandTop = y(band[1]);
    const bandFoot = y(band[0]);
    const spot = labels.place([{ x: left + 6 * k, y: bandTop + 13 * k, anchor: "start" }, { x: left + 6 * k, y: bandFoot - 6 * k, anchor: "start" }, { x: right - 6 * k, y: bandTop + 13 * k, anchor: "end" }, { x: right - 6 * k, y: bandFoot - 6 * k, anchor: "end" }], text, font, { bounds });
    if (spot) parts.push(`<text x="${f(spot.x)}" y="${f(spot.y)}" font-size="${f(font)}" text-anchor="${spot.anchor}" class="tx3">${text}</text>`);
  }
  for (const run of runs) {
    const line = run.map(([px, py], index) => `${index ? "L" : "M"}${f(px)} ${f(py)}`).join(" ");
    if (run.length > 1) parts.push(`<path d="${line} L${f(run[run.length - 1][0])} ${f(bottom)} L${f(run[0][0])} ${f(bottom)} Z" class="g-pr-area" opacity=".24"/>`);
  }

  if (event) {
    const index = points.findIndex((point) => point.date === event.date);
    if (index >= 0) {
      const at = x(index);
      const label = `${event.kind === "rain" ? "Rain" : "Cleaned"} · ${dayMonthShort(event.date)}`;
      const flip = at > right - 90 * k;
      parts.push(`<path d="M${f(at)} ${f(top)}V${f(bottom)}" fill="none" class="g-event" stroke-width="${f(k)}" stroke-dasharray="${f(3 * k)} ${f(3 * k)}"/>`);
      const near = { x: at + (flip ? -6 : 6) * k, anchor: flip ? ("end" as const) : ("start" as const) };
      const far = { x: at + (flip ? 6 : -6) * k, anchor: flip ? ("start" as const) : ("end" as const) };
      const spot = labels.place([10, 24, 38].flatMap((dy) => [{ ...near, y: top + dy * k }, { ...far, y: top + dy * k }]), label, font, { bounds });
      if (spot) parts.push(`<text x="${f(spot.x)}" y="${f(spot.y)}" font-size="${f(font)}" text-anchor="${spot.anchor}" class="txe">${esc(label)}</text>`);
    }
  }
  for (const run of runs) {
    if (run.length > 1) parts.push(`<path d="${run.map(([px, py], index) => `${index ? "L" : "M"}${f(px)} ${f(py)}`).join(" ")}" fill="none" class="g-pr-line" stroke-width="${f(2.6 * k)}" stroke-linejoin="round"/>`);
  }
  const lastIndex = points.reduce((found, point, index) => (point.pr !== null ? index : found), -1);
  if (lastIndex >= 0) parts.push(`<circle cx="${f(x(lastIndex))}" cy="${f(y(points[lastIndex].pr as number))}" r="${f(5 * k)}" class="g-pr-dot" stroke-width="${f(2 * k)}"/>`);

  // Date labels: the ends, the event, and enough between to read the scale.
  const wanted = new Set<number>(points.length > 0 ? [0, points.length - 1] : []);
  if (event) {
    const at = points.findIndex((point) => point.date === event.date);
    if (at > 0) wanted.add(at);
  }
  if (points.length > 0) for (const fraction of [0.33, 0.66]) wanted.add(Math.round((points.length - 1) * fraction));
  const kept: number[] = [];
  const order = [...wanted].sort((a, b) => a - b);
  const priority = (index: number) => (index === 0 || index === points.length - 1 ? 0 : event && points[index].date === event.date ? 1 : 2);
  for (const index of [...order].sort((a, b) => priority(a) - priority(b))) {
    if (kept.every((other) => Math.abs(x(index) - x(other)) >= 58 * k)) kept.push(index);
  }
  for (const index of kept.sort((a, b) => a - b)) {
    const last = index === points.length - 1;
    const anchor = index === 0 ? "start" : last ? "end" : "middle";
    const px = index === 0 ? left : last ? right : x(index);
    parts.push(`<text x="${f(px)}" y="${f(bottom + 22 * k)}" text-anchor="${anchor}" font-size="${f(font)}" class="tx3">${last && points[index].date === input.today ? "Today" : dayMonthShort(points[index].date)}</text>`);
  }

  // One target per day: the ratio on hover, and a way into that day on Home.
  const targets = points
    .map((point, index) => {
      if (point.pr === null) return "";
      const text = `${dayLabel(point.date)} · ${(point.pr * 100).toFixed(1)}%${point.made !== null && point.expected !== null ? ` · ${point.made.toFixed(1)} of ${point.expected.toFixed(1)} kWh` : ""}${point.partial ? " so far" : ""}`;
      return `<circle cx="${f(x(index))}" cy="${f(y(point.pr))}" r="${f(Math.max(6 * k, ((right - left) / count) / 2))}" fill="transparent" class="pr-hit" data-date="${point.date}" tabindex="0" role="link" aria-label="${esc(text)}"><title>${esc(text)}</title></circle>`;
    })
    .join("");

  return `<svg viewBox="0 0 ${f(width)} ${f(height)}" role="img" aria-label="${esc(ariaFor(points, event))}" style="font-variant-numeric:tabular-nums">${parts.join("")}${targets}</svg>`;
}

function ariaFor(points: PrPoint[], event: Event | null): string {
  const values = points.filter((point) => point.pr !== null);
  if (!values.length) return "Performance ratio: not enough days to compare yet.";
  const last = values[values.length - 1].pr as number;
  const first = values[0].pr as number;
  return `Performance ratio over ${points.length} days, from ${Math.round(first * 100)} percent to ${Math.round(last * 100)} percent${event ? `, with ${event.kind === "rain" ? "rain" : "a cleaning"} on ${dayMonthShort(event.date)}` : ""}.`;
}

/** Today's energy as a waterfall: what the sun delivered, each loss, what was made. */
export function renderWaterfall(width: number, k: number, split: EnergySplit): string {
  const pad = 10 * k;
  const gap = 14 * k;
  const bar = Math.max(8 * k, (width - 2 * pad - 4 * gap) / 5);
  const top = 33.3 * k;
  const base = 186 * k;
  const scale = split.potential > 0 ? (base - top) / split.potential : 0;
  const steps: Array<{ label: string; value: number; shown: string; from: number; height: number; fill: string }> = [];
  let level = split.potential;
  steps.push({ label: "Potential", value: split.potential, shown: split.potential.toFixed(1), from: base - split.potential * scale, height: split.potential * scale, fill: "var(--solar)" });
  const losses: Array<[string, number, string]> = [
    ["Temperature", split.temperature, "var(--heat)"],
    ["Soiling", split.soiling, "color-mix(in srgb, var(--heat) 45%, var(--solar))"],
    ["Inverter", split.wiring, "var(--board)"],
  ];
  for (const [label, value, fill] of losses) {
    steps.push({ label, value, shown: `−${value.toFixed(1)}`, from: top + (split.potential - level) * scale, height: Math.max(value * scale, 1.5 * k), fill });
    level -= value;
  }
  steps.push({ label: "Actual", value: split.generated, shown: split.generated.toFixed(1), from: base - split.generated * scale, height: split.generated * scale, fill: "var(--ok)" });
  const parts = [`<path d="M${f(pad)} ${f(base)}H${f(width - pad)}" class="g-axis" fill="none" stroke-width="${f(k)}"/>`];
  steps.forEach((step, index) => {
    const bx = pad + index * (bar + gap);
    parts.push(`<rect x="${f(bx)}" y="${f(step.from)}" width="${f(bar)}" height="${f(Math.max(0, step.height))}" rx="${f(4 * k)}" style="fill:${step.fill}"/>`);
    parts.push(`<text x="${f(bx + bar / 2)}" y="${f(step.from - 6 * k)}" text-anchor="middle" font-size="${f(12 * k)}" font-weight="600" class="tx1">${step.shown}</text>`);
    parts.push(`<text x="${f(bx + bar / 2)}" y="${f(208 * k)}" text-anchor="middle" font-size="${f(10 * k)}" class="tx3">${step.label}</text>`);
    if (index > 0 && index < 4) parts.push(`<path d="M${f(bx - gap)} ${f(step.from)}H${f(bx)}" class="g-leader" fill="none" stroke-width="${f(k)}" stroke-dasharray="${f(2 * k)} ${f(3 * k)}"/>`);
  });
  const aria = `Energy waterfall. Potential ${split.potential.toFixed(1)} kilowatt hours, minus ${split.temperature.toFixed(1)} for temperature, ${split.soiling.toFixed(1)} for soiling and ${split.wiring.toFixed(1)} for inverter and wiring, leaves ${split.generated.toFixed(1)} actual.`;
  return `<svg viewBox="0 0 ${f(width)} ${f(230 * k)}" role="img" aria-label="${esc(aria)}" style="font-variant-numeric:tabular-nums">${parts.join("")}</svg>`;
}

const RING = 2 * Math.PI * 56;

export function renderRing(score: number | null, tone: Tone): string {
  const stroke = tone === "ok" ? "var(--ok)" : tone === "warn" ? "var(--solarT)" : tone === "bad" ? "var(--heat)" : "var(--line)";
  const filled = score === null ? 0 : (RING * Math.max(0, Math.min(100, score))) / 100;
  return `<svg width="124" height="124" viewBox="0 0 124 124" role="img" aria-label="${score === null ? "Health score not available yet" : `Health score ${score} out of 100`}" style="width:7.75rem;height:7.75rem"><circle cx="62" cy="62" r="56" fill="none" style="stroke:var(--line)" stroke-width="12"/><circle cx="62" cy="62" r="56" fill="none" style="stroke:${stroke}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${filled.toFixed(1)} ${RING.toFixed(1)}" transform="rotate(-90 62 62)"/></svg>`;
}
