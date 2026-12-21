import { esc } from "../format";
import { dayMonth, monthName, monthShort } from "../month/calendar";
import type { YearModel } from "../year/model";
import { barPath, axisMax, fitAxis, rampAt, svgOpen, type Stops } from "./month";
import { Labels, dot, hLine, ladder, lineBoxes, textBox } from "./labels";
import { ticks } from "./scale";

const f = (value: number) => value.toFixed(1);
const INITIALS = "JFMAMJJASOND";

interface Box {
  left: number;
  right: number;
  plotWidth: number;
  col: number;
  narrow: boolean;
}

/** The three charts share their columns, so a month sits above the same month in the others. */
function boxOf(width: number, k: number): Box {
  const narrow = width / k < 560;
  const left = narrow ? 34 * k : Math.max(48 * k, width * 0.05);
  const right = narrow ? 8 * k : Math.max(88 * k, width * 0.1136);
  const plotWidth = Math.max(40, width - left - right);
  return { left, right, plotWidth, col: plotWidth / 12, narrow };
}

const centre = (box: Box, index: number) => box.left + (index + 0.5) * box.col;

function firstWithReadings(model: YearModel): number {
  const index = model.months.findIndex((entry) => entry.state !== "none");
  return index < 0 ? 0 : index;
}

/** The shaded stretch before the readings began. */
function emptyPanel(model: YearModel, box: Box, top: number, bottom: number, k: number, label: boolean): string {
  const first = firstWithReadings(model);
  if (first === 0) return "";
  const width = first * box.col;
  const out = [
    `<path class="g-panel" d="M${f(box.left)} ${f(top + 8 * k)}Q${f(box.left)} ${f(top)} ${f(box.left + 8 * k)} ${f(top)}H${f(box.left + width)}V${f(bottom)}H${f(box.left)}Z"/>`,
    `<line class="g-panelline" x1="${f(box.left + width)}" x2="${f(box.left + width)}" y1="${f(top)}" y2="${f(bottom)}" stroke-width="1" stroke-dasharray="${f(4 * k)} ${f(3 * k)}"/>`,
  ];
  if (label && model.firstDate) {
    out.push(`<text class="tx3" x="${f(box.left + 8 * k)}" y="${f(top + 14 * k)}" font-size="${f(12 * k)}">${box.narrow ? "No data before" : "No readings before"} ${esc(dayMonth(model.firstDate))}</text>`);
  }
  return out.join("");
}

export interface MonthlyInput {
  width: number;
  k: number;
  model: YearModel;
  unit: string;
}

/** One bar for each month; the one still running carries a dashed outline at where it is heading. */
export function renderMonthly(input: MonthlyInput): string {
  const { width, k, model } = input;
  const box = boxOf(width, k);
  const { narrow } = box;
  const padTop = 34 * k;
  const plotHeight = (narrow ? 300 : 440) * k;
  const labelRow = 30 * k;
  const height = padTop + plotHeight + labelRow;
  const tops = model.months.map((entry) => (entry.state === "current" && entry.projected !== null ? Math.max(entry.projected, entry.total) : entry.total));
  const highest = Math.max(1, ...tops);
  const { step, top: ymax } = axisMax(highest * 1.06, narrow ? 3 : 4);
  const base = padTop + plotHeight;
  const y = (value: number) => base - (value / ymax) * plotHeight;
  const out: string[] = [svgOpen(width, height, `Energy generated in each month of ${model.year}`)];

  out.push(emptyPanel(model, box, padTop - 26 * k, base, k, true));
  for (const tick of ticks(0, ymax, step)) {
    out.push(`<line class="${tick === 0 ? "g-axis" : "g-grid"}" x1="${f(box.left)}" x2="${f(box.left + box.plotWidth)}" y1="${f(y(tick))}" y2="${f(y(tick))}" stroke-width="1"/>`);
    out.push(`<text class="tx3" x="${f(box.left - 10 * k)}" y="${f(y(tick) + 4 * k)}" text-anchor="end" font-size="${f(11 * k)}">${tick === ymax && !narrow ? `${tick} ${esc(input.unit)}` : tick}</text>`);
  }

  const full = model.months.filter((entry) => entry.state === "full");
  const average = full.length >= 1 ? full.reduce((sum, entry) => sum + entry.total, 0) / full.length : null;
  // Labels stay off the average line: they rise above it when a bar ends close to it.
  const labels = new Labels();
  const bounds = { x0: 0, x1: width, y0: 0, y1: base };
  if (average !== null) labels.avoid(hLine(y(average), box.left, box.left + box.plotWidth, 2 * k));
  if (model.firstDate && firstWithReadings(model) > 0) labels.avoid(textBox({ x: box.left + 8 * k, y: padTop - 26 * k + 14 * k, anchor: "start" }, `${narrow ? "No data before" : "No readings before"} ${dayMonth(model.firstDate)}`, 12 * k));

  const bestIndex = model.bestMonth ? model.months.findIndex((entry) => entry.month === model.bestMonth?.month) : -1;
  const firstIndex = firstWithReadings(model);

  model.months.forEach((entry, index) => {
    const x0 = box.left + index * box.col;
    const barW = box.col * 0.56;
    const barX = x0 + box.col * 0.22;
    const middle = x0 + box.col / 2;
    const name = monthName(entry.month);
    if (entry.state === "none") {
      out.push(`<g class="y-col" data-month="${entry.month}"><title>${esc(name)}: no readings</title></g>`);
      return;
    }
    const current = entry.state === "current";
    const topValue = tops[index];
    const barTop = y(entry.total);
    const outerTop = y(topValue);
    const label = current && entry.projected !== null ? `≈ ${Math.round(entry.projected)}` : narrow ? String(Math.round(entry.total)) : entry.total.toFixed(1);
    const strong = index === bestIndex || current;
    const parts: string[] = [];
    if (current && entry.projected !== null) {
      parts.push(`<path class="g-proj" d="M${f(barX)} ${f(base)}V${f(outerTop + 6 * k)}Q${f(barX)} ${f(outerTop)} ${f(barX + 6 * k)} ${f(outerTop)}H${f(barX + barW - 6 * k)}Q${f(barX + barW)} ${f(outerTop)} ${f(barX + barW)} ${f(outerTop + 6 * k)}V${f(base)}" fill="none" stroke-width="${f(1.5 * k)}" stroke-dasharray="${f(5 * k)} ${f(4 * k)}"/>`);
    }
    parts.push(`<path d="${barPath(barX, barTop, barW, base - barTop, 6 * k)}" style="fill:var(--solar)"/>`);
    if (current && !narrow && barW > 44 * k && base - barTop > 30 * k) {
      // Inside the bar, below the average line when the line would cross it.
      const inside = labels.place([{ x: middle, y: barTop + 20 * k }, { x: middle, y: barTop + 36 * k }], entry.total.toFixed(1), 12 * k, { bold: true, bounds: { x0: 0, x1: width, y0: barTop, y1: base } });
      if (inside) parts.push(`<text x="${f(inside.x)}" y="${f(inside.y)}" text-anchor="middle" font-size="${f(12 * k)}" font-weight="600" fill="#14100A">${entry.total.toFixed(1)}</text>`);
    }
    const valueSize = (narrow ? 10 : 12) * k;
    const value = labels.place(ladder({ x: middle, y: outerTop - 6 * k }, 12 * k, 3), label, valueSize, { bold: strong, bounds });
    if (value) parts.push(`<text class="${strong ? "tx1" : "tx2"}" x="${f(value.x)}" y="${f(value.y)}" text-anchor="middle" font-size="${f(valueSize)}" font-weight="${strong ? 600 : 400}">${esc(label)}</text>`);
    if (!narrow) {
      const tag = index === bestIndex ? (model.isCurrent ? "Best so far" : "Best month") : current && entry.projected !== null ? "Projected" : index === firstIndex && entry.state === "partial" && model.firstDate ? `from ${dayMonth(model.firstDate)}` : "";
      const named = tag ? labels.place(ladder({ x: middle, y: value ? value.y - 16 * k : outerTop - 6 * k }, 12 * k, 3), tag, 11 * k, { bold: true, bounds }) : null;
      if (tag && named) parts.push(`<text class="${current ? "tx2" : "txs"}" x="${f(named.x)}" y="${f(named.y)}" text-anchor="middle" font-size="${f(11 * k)}" font-weight="600">${esc(tag)}</text>`);
    }
    out.push(`<g class="y-col" data-month="${entry.month}" tabindex="0" role="link" aria-label="${esc(name)}, ${entry.total.toFixed(1)} ${esc(input.unit)}"><title>${esc(name)}: ${entry.total.toFixed(1)} ${esc(input.unit)}${current && entry.projected !== null ? `, heading for about ${Math.round(entry.projected)}` : ""}</title><rect x="${f(x0)}" y="${f(padTop - 24 * k)}" width="${f(box.col)}" height="${f(plotHeight + 24 * k)}" fill="transparent"/>${parts.join("")}</g>`);
  });

  if (average !== null) {
    out.push(`<line class="g-avg" x1="${f(box.left)}" x2="${f(box.left + box.plotWidth)}" y1="${f(y(average))}" y2="${f(y(average))}" stroke-width="${f(1.5 * k)}" stroke-dasharray="${f(5 * k)} ${f(4 * k)}"/>`);
    const text = `Avg month ${Math.round(average)}`;
    if (!narrow) out.push(`<text class="tx1" x="${f(box.left + box.plotWidth + 10 * k)}" y="${f(y(average) + 4 * k)}" font-size="${f(12 * k)}" font-weight="600">${text}</text>`);
  }
  model.months.forEach((entry, index) => {
    out.push(`<text class="tx2" x="${f(centre(box, index))}" y="${f(base + 20 * k)}" text-anchor="middle" font-size="${f((narrow ? 10.5 : 13) * k)}">${narrow ? monthShort(entry.month).slice(0, narrow && width / k < 360 ? 1 : 3) : monthShort(entry.month)}</text>`);
  });
  out.push("</svg>");
  return out.join("");
}

export interface PerDayInput {
  width: number;
  k: number;
  model: YearModel;
  unit: string;
}

/** The average per day in each month, joined by a line. */
export function renderPerDay(input: PerDayInput): string {
  const { width, k, model } = input;
  const box = boxOf(width, k);
  const { narrow } = box;
  const points = model.months.filter((entry) => entry.state !== "none" && entry.average !== null);
  const values = points.map((entry) => entry.average as number);
  const avg = model.average;
  const all = [...values, ...(avg === null ? [] : [avg])];
  const low = all.length ? Math.min(...all) : 0;
  const high = all.length ? Math.max(...all) : 1;
  const span = Math.max(1, high - low);
  const step = [1, 2, 5, 10, 20, 50].find((candidate) => (span + 4) / candidate <= 4) ?? 100;
  const min = Math.max(0, Math.floor((low - span * 0.25) / step) * step);
  const max = Math.max(min + step, Math.ceil((high + span * 0.35) / step) * step);
  const padTop = 22 * k;
  const plotHeight = (narrow ? 130 : 140) * k;
  const base = padTop + plotHeight;
  const height = base + 44 * k;
  const y = (value: number) => base - ((value - min) / (max - min)) * plotHeight;
  const out: string[] = [svgOpen(width, height, `Average ${input.unit} per day in each month of ${model.year}`)];

  for (const tick of ticks(min, max, step)) {
    out.push(`<line class="${tick === min ? "g-axis" : "g-grid"}" x1="${f(box.left)}" x2="${f(box.left + box.plotWidth)}" y1="${f(y(tick))}" y2="${f(y(tick))}" stroke-width="1"/>`);
    out.push(`<text class="tx3" x="${f(box.left - 8 * k)}" y="${f(y(tick) + 4 * k)}" text-anchor="end" font-size="${f(11 * k)}">${tick}</text>`);
  }
  out.push(`<text class="tx3" x="${f(box.left)}" y="${f(12 * k)}" font-size="${f(11 * k)}">${esc(input.unit)}/day</text>`);

  if (avg !== null) {
    out.push(`<line class="g-prev" x1="${f(box.left)}" x2="${f(box.left + box.plotWidth)}" y1="${f(y(avg))}" y2="${f(y(avg))}" stroke-width="${f(1.2 * k)}" stroke-dasharray="${f(4 * k)} ${f(4 * k)}"/>`);
    const text = `${model.year} avg ${avg.toFixed(1)}`;
    if (!narrow) out.push(`<text class="tx3" x="${f(box.left + box.plotWidth + 8 * k)}" y="${f(y(avg) + 4 * k)}" font-size="${f(12 * k)}">${text}</text>`);
  }

  if (points.length >= 2) {
    const pts = points.map((entry) => [centre(box, entry.index), y(entry.average as number)] as const);
    const line = "M" + pts.map(([px, py]) => `${f(px)} ${f(py)}`).join("L");
    out.push(`<path d="${line}L${f(pts[pts.length - 1][0])} ${f(base)}L${f(pts[0][0])} ${f(base)}Z" style="fill:var(--fill)"/>`);
    out.push(`<path d="${line}" fill="none" style="stroke:var(--solar)" stroke-width="${f(2.4 * k)}" stroke-linejoin="round" stroke-linecap="round"/>`);
  }
  const topAverage = values.length ? Math.max(...values) : 0;
  // Values go above their point, or below it when the line rises into the space above; the current month is named first.
  const labels = new Labels();
  const bounds = { x0: 0, x1: width, y0: 0, y1: base };
  labels.avoid(textBox({ x: box.left, y: 12 * k, anchor: "start" }, `${input.unit}/day`, 11 * k));
  if (avg !== null) labels.avoid(hLine(y(avg), box.left, box.left + box.plotWidth, 2 * k));
  if (points.length >= 2) labels.avoid(...lineBoxes(points.map((entry) => [centre(box, entry.index), y(entry.average as number)] as const), 3 * k));
  for (const entry of points) labels.avoid(dot(centre(box, entry.index), y(entry.average as number), 6 * k));
  const labelOrder = [...points.keys()].sort((a, b) => Number(points[b].state === "current" || points[b].average === topAverage) - Number(points[a].state === "current" || points[a].average === topAverage));
  const named = new Map<number, { x: number; y: number; anchor: "start" | "middle" | "end"; text: string }>();
  for (const order of labelOrder) {
    const entry = points[order];
    const px = centre(box, entry.index);
    const py = y(entry.average as number);
    const current = entry.state === "current";
    const strong = current || entry.average === topAverage;
    if (narrow && !strong) continue;
    const last = order === points.length - 1;
    const text = current ? `${(entry.average as number).toFixed(1)} so far` : (entry.average as number).toFixed(1);
    const anchor = narrow && last ? ("end" as const) : ("middle" as const);
    const x0 = anchor === "end" ? px + 8 * k : px;
    const spot = labels.place([{ x: x0, y: py - 13 * k, anchor }, { x: x0, y: py + 22 * k, anchor }], text, 12 * k, { bold: strong, bounds });
    if (spot) named.set(order, { x: spot.x, y: spot.y, anchor, text });
  }
  points.forEach((entry, order) => {
    const px = centre(box, entry.index);
    const py = y(entry.average as number);
    const current = entry.state === "current";
    out.push(`<circle cx="${f(px)}" cy="${f(py)}" r="${f((narrow ? 4.5 : 5) * k)}" style="fill:${current ? "var(--s1)" : "var(--solar)"};stroke:${current ? "var(--solar)" : "var(--s1)"}" stroke-width="${f(2.5 * k)}"><title>${esc(monthName(entry.month))}: ${(entry.average as number).toFixed(1)} ${esc(input.unit)} per day</title></circle>`);
    const strong = current || entry.average === topAverage;
    const spot = named.get(order);
    if (spot) {
      out.push(`<text class="${strong ? "tx1" : "tx2"}" x="${f(spot.x)}" y="${f(spot.y)}" text-anchor="${spot.anchor}" font-size="${f(12 * k)}" font-weight="${strong ? 600 : 400}">${spot.text}</text>`);
    }
  });
  model.months.forEach((entry, index) => {
    out.push(`<text class="tx2" x="${f(centre(box, index))}" y="${f(base + 22 * k)}" text-anchor="middle" font-size="${f((narrow ? 10.5 : 13) * k)}">${narrow && width / k < 360 ? INITIALS[index] : monthShort(entry.month)}</text>`);
  });
  out.push("</svg>");
  return out.join("");
}

export interface YearRangeInput {
  width: number;
  k: number;
  model: YearModel;
  stops: Stops;
  unit: string;
}

/** One dot for each finished day, a column for each month; the shaded bar spans lowest to best. */
export function renderYearRange(input: YearRangeInput): string {
  const { width, k, model, stops } = input;
  const box = boxOf(width, k);
  const { narrow } = box;
  const padTop = 20 * k;
  const plotHeight = (narrow ? 150 : 165) * k;
  const base = padTop + plotHeight;
  const height = base + 40 * k;
  const everyDay = model.months.flatMap((entry) => entry.daily);
  const { lo: ymin, hi: ymax, step } = fitAxis(everyDay.length ? Math.min(...everyDay.map((day) => day.kwh)) : 0, everyDay.length ? Math.max(...everyDay.map((day) => day.kwh)) : 1, 5);
  const y = (value: number) => base - ((value - ymin) / (ymax - ymin)) * plotHeight;
  const out: string[] = [svgOpen(width, height, `Each day's energy in ${model.year}, grouped by month`)];

  out.push(emptyPanel(model, box, padTop, base, k, false));
  for (const tick of ticks(ymin, ymax, step)) {
    out.push(`<line class="${tick === ymin ? "g-axis" : "g-grid"}" x1="${f(box.left)}" x2="${f(box.left + box.plotWidth)}" y1="${f(y(tick))}" y2="${f(y(tick))}" stroke-width="1"/>`);
    out.push(`<text class="tx3" x="${f(box.left - 8 * k)}" y="${f(y(tick) + 4 * k)}" text-anchor="end" font-size="${f(11 * k)}">${tick}</text>`);
  }
  out.push(`<text class="tx3" x="${f(box.left)}" y="${f(12 * k)}" font-size="${f(11 * k)}">${esc(input.unit)}/day</text>`);
  if (model.average !== null) {
    out.push(`<line class="g-prev" x1="${f(box.left)}" x2="${f(box.left + box.plotWidth)}" y1="${f(y(model.average))}" y2="${f(y(model.average))}" stroke-width="${f(1.2 * k)}" stroke-dasharray="${f(4 * k)} ${f(4 * k)}"/>`);
    const text = `${model.year} avg ${model.average.toFixed(1)}`;
    if (!narrow) out.push(`<text class="tx3" x="${f(box.left + box.plotWidth + 8 * k)}" y="${f(y(model.average) + 4 * k)}" font-size="${f(12 * k)}">${text}</text>`);
  }

  const lowAll = everyDay.length ? Math.min(...everyDay.map((day) => day.kwh)) : 0;
  const range = everyDay.length ? Math.max(...everyDay.map((day) => day.kwh)) - lowAll : 0;
  const jitter = Math.min(22 * k, box.col * 0.36);
  const radius = (narrow ? 2.6 : 3.2) * k;
  const marks: Array<{ x: number; y: number; text: string; cls: string; above: boolean; hi: number; lo: number }> = [];
  for (const entry of model.months) {
    if (entry.daily.length === 0) continue;
    const cx = centre(box, entry.index);
    const values = entry.daily.map((day) => day.kwh);
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const barW = Math.min(54 * k, box.col * 0.74);
    out.push(`<rect class="g-shade" x="${f(cx - barW / 2)}" y="${f(y(hi) - 0 * k)}" width="${f(barW)}" height="${f(Math.max(2 * k, y(lo) - y(hi)))}" rx="${f(Math.min(8 * k, barW / 2))}"/>`);
    entry.daily.forEach((day, index) => {
      const offset = (((index * 0.6180339) % 1) - 0.5) * 2 * jitter;
      const px = cx + offset;
      const py = y(day.kwh);
      const ring = day.date === model.best?.date || day.date === model.lowest?.date;
      out.push(`<circle cx="${f(px)}" cy="${f(py)}" r="${f(radius + (ring ? 1.2 * k : 0))}" style="fill:${rampAt(stops, range > 0 ? (day.kwh - lowAll) / range : 0.5)};stroke:${ring ? "var(--t1)" : "var(--s1)"};stroke-width:${ring ? f(1.6 * k) : 1}"><title>${esc(dayMonth(day.date))}: ${day.kwh.toFixed(1)} ${esc(input.unit)}</title></circle>`);
      if (model.best?.date === day.date) marks.push({ x: px, y: py, text: `Best ${day.kwh.toFixed(1)} · ${dayMonth(day.date)}`, cls: "txs", above: true, hi: y(hi), lo: y(lo) });
      if (model.lowest?.date === day.date && model.lowest.date !== model.best?.date) marks.push({ x: px, y: py, text: `Lowest ${day.kwh.toFixed(1)} · ${dayMonth(day.date)}`, cls: "txh", above: false, hi: y(hi), lo: y(lo) });
    });
    const half = Math.min(17 * k, box.col * 0.23);
    out.push(`<line class="g-tick" x1="${f(cx - half)}" x2="${f(cx + half)}" y1="${f(y(mean))}" y2="${f(y(mean))}" stroke-width="${f(2.2 * k)}" stroke-linecap="round"/>`);
  }
  for (const mark of marks) {
    // The label sits above the month's bar for the best day and below it for the lowest, clear of the dots.
    const half = (mark.text.length * 6.2 * k) / 2;
    const cx = Math.min(width - half - 2 * k, Math.max(half + 2 * k, mark.x));
    const yy = mark.above ? mark.hi - 10 * k : mark.lo + 20 * k;
    out.push(`<text class="${mark.cls}" x="${f(cx)}" y="${f(yy)}" text-anchor="middle" font-size="${f(12 * k)}" font-weight="600">${esc(mark.text)}</text>`);
  }
  model.months.forEach((entry, index) => {
    out.push(`<text class="tx2" x="${f(centre(box, index))}" y="${f(base + 24 * k)}" text-anchor="middle" font-size="${f((narrow ? 10.5 : 13) * k)}">${narrow && width / k < 360 ? INITIALS[index] : monthShort(entry.month)}</text>`);
  });
  out.push("</svg>");
  return out.join("");
}
