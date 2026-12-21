import { clamp, dayLabel, esc } from "../format";
import { dayMonth, monthName, monthShort } from "../month/calendar";
import { cumulative, type Cell, type MonthModel } from "../month/model";
import { Labels, hLine, ladder, textBox } from "./labels";
import { niceStep, ticks } from "./scale";

/** The four colours the generation ramp runs through, from the page's own tokens. */
export type Stops = [string, string, string, string];

const FALLBACK: Stops = ["#5b8def", "#3ccfc0", "#f5d33d", "#f5973d"];

export function readStops(root?: Element | null): Stops {
  if (typeof document === "undefined") return FALLBACK;
  const target = root ?? document.documentElement;
  const style = getComputedStyle(target);
  return FALLBACK.map((fallback, index) => style.getPropertyValue(`--r${index}`).trim() || fallback) as Stops;
}

const channels = (colour: string) => [1, 3, 5].map((index) => parseInt(colour.slice(index, index + 2), 16));

/** The ramp's colour at t in [0, 1]. */
export function rampAt(stops: Stops, t: number): string {
  const position = clamp(t, 0, 1) * 3;
  const index = Math.min(2, Math.floor(position));
  const along = position - index;
  const from = channels(stops[index]);
  const to = channels(stops[index + 1]);
  return `rgb(${from.map((value, channel) => Math.round(value + (to[channel] - value) * along)).join(",")})`;
}

const f = (value: number) => value.toFixed(1);

/** A bar with rounded top corners. */
export function barPath(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.min(radius, width / 2, height);
  return `M${f(x)} ${f(y + height)}V${f(y + r)}Q${f(x)} ${f(y)} ${f(x + r)} ${f(y)}H${f(x + width - r)}Q${f(x + width)} ${f(y)} ${f(x + width)} ${f(y + r)}V${f(y + height)}Z`;
}

/** Round upper bound for an axis: a multiple of a nice step above `max`. */
export function axisMax(max: number, count: number): { step: number; top: number } {
  const step = niceStep(Math.max(max, 1e-9), count);
  return { step, top: Math.ceil(max / step - 1e-9) * step };
}

/**
 * An axis that fits the data: from just under the lowest value to just over the highest, on round steps,
 * so a month that only moves between 15 and 21 is not squeezed into the top of a scale that starts at 0.
 */
export function fitAxis(min: number, max: number, count: number): { lo: number; hi: number; step: number } {
  const spread = max - min;
  const span = spread > 1e-9 ? spread : Math.max(1, Math.abs(max) * 0.2);
  const step = niceStep(span * 1.2, count);
  const pad = span * 0.06;
  let lo = Math.floor((min - pad) / step + 1e-9) * step;
  const hi = Math.ceil((max + pad) / step - 1e-9) * step;
  // Never below zero for energy, and a single value still gets a visible range.
  if (lo < 0) lo = 0;
  return { lo, hi: hi > lo ? hi : lo + step, step };
}

export function svgOpen(width: number, height: number, label: string): string {
  return `<svg viewBox="0 0 ${f(width)} ${f(height)}" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">`;
}

/** Labels that sit on one line are pushed apart so none covers another. */
function spread(positions: number[], gap: number): number[] {
  const order = positions.map((position, index) => ({ position, index })).sort((a, b) => a.position - b.position);
  for (let index = 1; index < order.length; index++) {
    if (order[index].position - order[index - 1].position < gap) order[index].position = order[index - 1].position + gap;
  }
  const out = new Array<number>(positions.length);
  for (const item of order) out[item.index] = item.position;
  return out;
}

const LETTERS = "SMTWTFS";

export interface DailyInput {
  width: number;
  k: number;
  model: MonthModel;
  unit: string;
  decimals: number;
}

/** One bar per day of the month; the days still to come sit on a shaded panel as dashed outlines at the average. */
export function renderDaily(input: DailyInput): string {
  const { width, k, model } = input;
  const narrow = width / k < 560;
  const cells = model.cells;
  const count = cells.length;
  const left = 40 * k;
  const right = (narrow ? 8 : 104) * k;
  const top = 34 * k;
  const bottom = (narrow ? 28 : 46) * k;
  const plotWidth = Math.max(40, width - left - right);
  const plotHeight = clamp((width / k) * 0.2, 160, 280) * k;
  const height = top + plotHeight + bottom;
  const column = plotWidth / count;
  const barWidth = Math.max(2, column * 0.68);
  const values = cells.map((cell) => cell.kwh).filter((value): value is number => value !== null);
  const previousAverage = model.previous?.average ?? null;
  const highest = Math.max(1, ...values, model.average ?? 0, previousAverage ?? 0, model.forecast?.todayExpected ?? 0);
  const { step, top: ymax } = axisMax(highest * 1.12, 5);
  const y = (value: number) => top + plotHeight - (value / ymax) * plotHeight;
  const showValues = column >= 26 * k;
  const showLetters = column >= 22 * k;
  const font = 11 * k;
  const base = top + plotHeight;

  const out: string[] = [svgOpen(width, height, `Energy generated each day of ${monthName(model.month)}`)];

  // The days to come, on a panel of their own.
  let projectedNote = "";
  const firstFuture = cells.findIndex((cell) => cell.state === "future");
  if (model.isCurrent && model.average !== null && firstFuture >= 0) {
    const x0 = left + firstFuture * column;
    out.push(`<path class="g-panel" d="M${f(x0)} ${f(base)}V${f(8 * k)}H${f(left + plotWidth - 8 * k)}Q${f(left + plotWidth)} ${f(8 * k)} ${f(left + plotWidth)} ${f(16 * k)}V${f(base)}Z"/>`);
    out.push(`<line class="g-panelline" x1="${f(x0)}" x2="${f(x0)}" y1="${f(8 * k)}" y2="${f(base)}" stroke-width="1" stroke-dasharray="${f(3 * k)} ${f(3 * k)}"/>`);
    const wide = left + plotWidth - x0 > 250 * k;
    projectedNote = wide ? `Projected · if the ${model.average.toFixed(1)} ${input.unit}/day average holds` : "Projected";
    out.push(`<text class="tx3" x="${f(x0 + 8 * k)}" y="${f(22 * k)}" font-size="${f(12 * k)}">${esc(projectedNote)}</text>`);
  }

  for (const tick of ticks(0, ymax, step)) {
    out.push(`<line class="${tick === 0 ? "g-axis" : "g-grid"}" x1="${f(left)}" x2="${f(left + plotWidth)}" y1="${f(y(tick))}" y2="${f(y(tick))}" stroke-width="1"/>`);
    out.push(`<text class="tx3" x="${f(left - 8 * k)}" y="${f(y(tick) + 4 * k)}" text-anchor="end" font-size="${f(font)}">${tick === ymax && !narrow ? `${tick} ${esc(input.unit)}` : tick}</text>`);
  }

  const best = model.completed >= 3 && model.best && model.lowest && model.best.date !== model.lowest.date ? model.best : null;
  const lowest = best ? model.lowest : null;

  // The averages: this month's, and the one before it for comparison.
  const lines: Array<{ value: number; text: string; cls: string; dash: string; bold: boolean }> = [];
  if (model.average !== null && model.completed >= 2) {
    lines.push({ value: model.average, text: `${monthShort(model.month)} avg ${model.average.toFixed(1)}`, cls: "g-avg", dash: `${f(5 * k)} ${f(4 * k)}`, bold: true });
  }
  if (previousAverage !== null && model.previous) {
    lines.push({ value: previousAverage, text: `${monthShort(model.previous.month)} avg ${previousAverage.toFixed(1)}`, cls: "g-prev", dash: `${f(1.5 * k)} ${f(3 * k)}`, bold: false });
  }
  // What the bar labels must stay off: the average lines, and the note on the panel of days to come.
  const labels = new Labels();
  const bounds = { x0: 0, x1: width, y0: 0, y1: base };
  for (const line of lines) labels.avoid(hLine(y(line.value), left, left + plotWidth, 2 * k));
  if (projectedNote) labels.avoid(textBox({ x: left + firstFuture * column + 8 * k, y: 22 * k, anchor: "start" }, projectedNote, 12 * k));

  cells.forEach((cell, index) => {
    const x = left + index * column + (column - barWidth) / 2;
    const centre = x + barWidth / 2;
    if (cell.state === "future" && model.isCurrent && model.average !== null) {
      const barHeight = (model.average / ymax) * plotHeight;
      out.push(`<path class="g-proj" d="${barPath(x, y(model.average), barWidth, barHeight, 3 * k)}" fill="none" stroke-width="${f(1.25 * k)}" stroke-dasharray="${f(3 * k)} ${f(3 * k)}"/>`);
      return;
    }
    if (cell.kwh === null) return;
    const barHeight = Math.max(1, (cell.kwh / ymax) * plotHeight);
    const label = `${dayLabel(cell.date, false)}: ${cell.kwh.toFixed(input.decimals)} ${input.unit}${cell.state === "today" ? " so far" : ""}`;
    const isLowest = lowest?.date === cell.date;
    const isBest = best?.date === cell.date;
    out.push(`<g class="m-bar" data-date="${cell.date}" tabindex="0" role="link" aria-label="${esc(label)}. Open that day."><title>${esc(label)}</title>`);
    out.push(`<rect x="${f(left + index * column)}" y="${f(top)}" width="${f(column)}" height="${f(plotHeight)}" fill="transparent"/>`);
    out.push(`<path d="${barPath(x, y(cell.kwh), barWidth, barHeight, 4 * k)}" style="fill:var(--solar)${cell.state === "today" ? ";fill-opacity:0.6" : ""}"/>`);
    if (cell.state === "today" && model.forecast && model.forecast.todayExpected > cell.kwh) {
      const topExpected = y(model.forecast.todayExpected);
      out.push(`<path class="g-proj" d="${barPath(x, topExpected, barWidth, y(cell.kwh) - topExpected, 3 * k)}" fill="none" stroke-width="${f(1.25 * k)}" stroke-dasharray="${f(3 * k)} ${f(3 * k)}"/>`);
    }
    const lift = cell.state === "today" && model.forecast ? y(model.forecast.todayExpected) : y(cell.kwh);
    // Each label rises off an average line it would sit on, and goes unwritten when there is nowhere clear.
    const valueText = cell.kwh.toFixed(input.decimals);
    const value = showValues ? labels.place(ladder({ x: centre, y: lift - 5 * k }, 12 * k, 3), valueText, font, { bold: isBest || isLowest, bounds }) : null;
    if (value) {
      out.push(`<text class="${isLowest ? "txh" : "tx2"}" x="${f(value.x)}" y="${f(value.y)}" text-anchor="middle" font-size="${f(font)}"${isBest || isLowest ? ' font-weight="600"' : ""}>${valueText}</text>`);
    }
    if (isBest || isLowest) {
      const half = 14 * k;
      const tagX = clamp(centre, left + half, left + plotWidth - half);
      const tagText = isLowest ? "Low" : "Best";
      const tag = labels.place(ladder({ x: tagX, y: value ? value.y - 14 * k : lift - 5 * k }, 12 * k, 4), tagText, font, { bold: true, bounds });
      if (tag) out.push(`<text class="${isLowest ? "txh" : "txs"}" x="${f(tag.x)}" y="${f(tag.y)}" text-anchor="middle" font-size="${f(font)}" font-weight="600">${tagText}</text>`);
    }
    out.push("</g>");
  });

  const labelYs = spread(lines.map((line) => y(line.value) + 4 * k), 15 * k);
  lines.forEach((line, index) => {
    out.push(`<line class="${line.cls}" x1="${f(left)}" x2="${f(left + plotWidth)}" y1="${f(y(line.value))}" y2="${f(y(line.value))}" stroke-width="${f(1.5 * k)}" stroke-dasharray="${line.dash}"/>`);
    if (!narrow) {
      out.push(`<text class="${line.bold ? "tx1" : "tx3"}" x="${f(left + plotWidth + 10 * k)}" y="${f(labelYs[index])}" font-size="${f(12 * k)}"${line.bold ? ' font-weight="600"' : ""}>${esc(line.text)}</text>`);
    } else if (model.isCurrent) {
      const at = { x: left + plotWidth - 2 * k, anchor: "end" as const };
      const named = labels.place([{ ...at, y: labelYs[index] - 9 * k }, { ...at, y: labelYs[index] + 13 * k }], line.text, font, { bounds });
      if (named) out.push(`<text class="tx2 halo" x="${f(named.x)}" y="${f(named.y)}" text-anchor="end" font-size="${f(font)}">${esc(line.text)}</text>`);
    }
  });

  // Days along the bottom: the number, and under it the weekday, when they fit; else every few days.
  const todayDay = cells.find((cell) => cell.state === "today")?.day ?? null;
  cells.forEach((cell, index) => {
    const centre = left + (index + 0.5) * column;
    const weekend = cell.weekday === 0 || cell.weekday === 6;
    const isToday = cell.state === "today";
    if (showLetters) {
      out.push(`<text class="${isToday ? "txs" : "tx2"}" x="${f(centre)}" y="${f(base + 17 * k)}" text-anchor="middle" font-size="${f(12 * k)}"${isToday ? ' font-weight="600"' : ""}>${cell.day}</text>`);
      out.push(`<text class="${weekend ? "tx2" : "tx3"}" x="${f(centre)}" y="${f(base + 32 * k)}" text-anchor="middle" font-size="${f(font)}"${weekend ? ' font-weight="600"' : ""}>${LETTERS[cell.weekday]}</text>`);
    } else if (cell.day === 1 || cell.day % 5 === 0 || isToday) {
      if (count - cell.day < 2 && cell.day % 5 !== 0 && !isToday) return;
      // Today's number takes priority over a marked day beside it.
      if (!isToday && todayDay !== null && Math.abs(cell.day - todayDay) * column < 24 * k) return;
      out.push(`<text class="${isToday ? "txs" : "tx3"}" x="${f(centre)}" y="${f(base + 17 * k)}" text-anchor="middle" font-size="${f(font)}"${isToday ? ' font-weight="600"' : ""}>${cell.day}</text>`);
    }
  });
  out.push("</svg>");
  return out.join("");
}

export interface CumulativeInput {
  width: number;
  k: number;
  model: MonthModel;
  unit: string;
}

/** The running total through the month, with where it is heading and last month's pace for comparison. */
export function renderCumulative(input: CumulativeInput): string {
  const { width, k, model } = input;
  const narrow = width / k < 560;
  const count = model.cells.length;
  const running = cumulative(model.cells);
  const forecast = model.forecast;
  const previous = model.previous;
  const previousPace = previous?.average != null ? previous.average * count : null;
  const left = 40 * k;
  const right = (narrow ? 12 : 118) * k;
  const top = (narrow ? 34 : 24) * k;
  const bottom = 28 * k;
  const plotWidth = Math.max(40, width - left - right);
  const plotHeight = clamp((width / k) * 0.19, 150, 230) * k;
  const height = top + plotHeight + bottom;
  const highest = Math.max(1, running[running.length - 1] ?? 0, forecast?.high ?? 0, previousPace ?? 0);
  const { step, top: ymax } = axisMax(highest * 1.06, 3);
  const x = (index: number) => left + ((index + 0.5) * plotWidth) / count;
  const y = (value: number) => top + plotHeight - (value / ymax) * plotHeight;
  const font = 11 * k;
  const out: string[] = [svgOpen(width, height, `Energy generated so far in ${monthName(model.month)}, and where it is heading`)];

  for (const tick of ticks(0, ymax, step)) {
    out.push(`<line class="${tick === 0 ? "g-axis" : "g-grid"}" x1="${f(left)}" x2="${f(left + plotWidth)}" y1="${f(y(tick))}" y2="${f(y(tick))}" stroke-width="1"/>`);
    out.push(`<text class="tx3" x="${f(left - 8 * k)}" y="${f(y(tick) + 4 * k)}" text-anchor="end" font-size="${f(font)}">${tick}</text>`);
  }
  out.push(`<text class="tx3" x="${f(left)}" y="${f(12 * k)}" font-size="${f(font)}">${esc(input.unit)}</text>`);

  if (previousPace !== null && previous) {
    out.push(`<line class="g-prev" x1="${f(left)}" y1="${f(y(0))}" x2="${f(x(count - 1))}" y2="${f(y(previousPace))}" stroke-width="${f(1.5 * k)}" stroke-dasharray="${f(2 * k)} ${f(4 * k)}" stroke-linecap="round"/>`);
  }

  const last = running.length - 1;
  if (last >= 0) {
    const points = running.map((value, index) => `${f(x(index))} ${f(y(value))}`);
    const line = `M${f(left)} ${f(y(0))}L${points.join("L")}`;
    if (forecast && last < count - 1) {
      const span = count - 1 - last;
      const upper: string[] = [];
      const lower: string[] = [];
      for (let day = last; day < count; day++) {
        const along = (day - last) / span;
        const centre = running[last] + (forecast.expected - running[last]) * along;
        upper.push(`${f(x(day))} ${f(y(centre + (forecast.high - forecast.expected) * Math.sqrt(along)))}`);
        lower.push(`${f(x(day))} ${f(y(Math.max(0, centre - (forecast.expected - forecast.low) * Math.sqrt(along))))}`);
      }
      out.push(`<path class="g-band" d="M${upper.join("L")}L${lower.reverse().join("L")}Z"/>`);
      out.push(`<line class="g-line" x1="${f(x(last))}" y1="${f(y(running[last]))}" x2="${f(x(count - 1))}" y2="${f(y(forecast.expected))}" stroke-width="${f(2 * k)}" stroke-dasharray="${f(6 * k)} ${f(5 * k)}"/>`);
    }
    out.push(`<path class="g-area" d="${line}L${f(x(last))} ${f(y(0))}Z"/>`);
    out.push(`<path class="g-line" d="${line}" fill="none" stroke-width="${f(2.4 * k)}" stroke-linejoin="round" stroke-linecap="round"/>`);
    out.push(`<circle class="g-dot" cx="${f(x(last))}" cy="${f(y(running[last]))}" r="${f(5 * k)}" stroke-width="${f(2 * k)}"/>`);
    const text = `Day ${last + 1} · ${running[last].toFixed(1)} ${input.unit}`;
    const flip = x(last) > width - 150 * k;
    const placed = forecast && last < count - 1;
    // At the end of a finished month the end label says it; here the point is named beside it.
    if (placed || narrow) {
      out.push(`<text class="tx1 halo" x="${f(x(last) + (flip ? -10 : 12) * k)}" y="${f(y(running[last]) + (placed ? 22 : -10) * k)}" text-anchor="${flip ? "end" : "start"}" font-size="${f(12 * k)}" font-weight="600">${esc(text)}</text>`);
    }
  }

  // The end of the lines: named beside them on a wide chart, above them on a narrow one.
  const endX = x(count - 1);
  const lastDay = model.cells[count - 1].date;
  const items: Array<{ value: number; lines: Array<{ text: string; cls: string; size: number; bold: boolean }> }> = [];
  if (forecast) {
    items.push({
      value: forecast.expected,
      lines: [
        { text: `≈ ${Math.round(forecast.expected)} ${input.unit}`, cls: "txs", size: 13, bold: true },
        { text: `range ${Math.round(forecast.low)} – ${Math.round(forecast.high)}`, cls: "tx3", size: 11, bold: false },
      ],
    });
  } else if (last === count - 1) {
    items.push({ value: running[last], lines: [{ text: `${running[last].toFixed(0)} ${input.unit}`, cls: "txs", size: 13, bold: true }] });
  }
  if (previousPace !== null && previous) {
    items.push({ value: previousPace, lines: [{ text: `${Math.round(previousPace)} at ${monthShort(previous.month)} pace`, cls: "tx3", size: 12, bold: false }] });
  }
  if (narrow) {
    if (items[0]) {
      const first = items[0];
      out.push(`<text class="txs halo" x="${f(width - 6 * k)}" y="${f(y(first.value) - 10 * k)}" text-anchor="end" font-size="${f(12 * k)}" font-weight="600">${esc(first.lines[0].text)}${forecast ? ` by ${esc(dayMonth(lastDay))}` : ""}</text>`);
    }
  } else {
    const ys = spread(items.map((item) => y(item.value) + 4 * k), 32 * k);
    items.forEach((item, index) => {
      item.lines.forEach((entry, row) => {
        out.push(`<text class="${entry.cls}" x="${f(endX + 12 * k)}" y="${f(ys[index] + row * 15 * k)}" font-size="${f(entry.size * k)}"${entry.bold ? ' font-weight="600"' : ""}>${esc(entry.text)}</text>`);
      });
    });
  }

  const labelled = narrow ? [1, 10, 20, 30] : [1, 5, 10, 15, 20, 25, 30];
  for (const day of labelled) {
    if (day > count) continue;
    out.push(`<text class="tx3" x="${f(x(day - 1))}" y="${f(top + plotHeight + 18 * k)}" text-anchor="middle" font-size="${f(12 * k)}">${day}</text>`);
  }
  out.push("</svg>");
  return out.join("");
}

export interface RangeInput {
  width: number;
  k: number;
  model: MonthModel;
  stops: Stops;
  unit: string;
}

/** One dot for each day of this month and of the one before, on a shared scale; a shaded bar spans lowest to best. */
export function renderRange(input: RangeInput): string {
  const { width, k, model, stops } = input;
  const narrow = width / k < 560;
  const mine = model.cells.filter((cell) => cell.state === "done").map((cell) => ({ date: cell.date, kwh: cell.kwh as number }));
  const theirs = model.previous?.daily ?? [];
  const rows = [
    { label: `${monthName(model.month)} · ${mine.length} day${mine.length === 1 ? "" : "s"}`, days: mine, current: true },
    ...(theirs.length >= 2 && model.previous ? [{ label: `${monthName(model.previous.month)} · ${theirs.length} days`, days: theirs, current: false }] : []),
  ].filter((row) => row.days.length > 0);
  const left = 40 * k;
  const right = 16 * k;
  const plotWidth = Math.max(40, width - left - right);
  const all = rows.flatMap((row) => row.days.map((day) => day.kwh));
  const { lo: xmin, hi: xmax, step } = fitAxis(all.length ? Math.min(...all) : 0, all.length ? Math.max(...all) : 1, 5);
  const x = (value: number) => left + ((value - xmin) / (xmax - xmin)) * plotWidth;
  const font = 11 * k;
  const first = 46 * k;
  const gap = (narrow ? 104 : 104) * k;
  const lastRow = first + gap * (rows.length - 1);
  const axisY = lastRow + (rows.length > 1 ? 38 : 66) * k;
  const height = axisY + 42 * k;
  const out: string[] = [svgOpen(width, height, "Each day's energy, this month against the last")];

  for (const tick of ticks(xmin, xmax, step)) {
    out.push(`<line class="g-grid" x1="${f(x(tick))}" x2="${f(x(tick))}" y1="${f(14 * k)}" y2="${f(axisY)}" stroke-width="1"/>`);
    out.push(`<text class="tx3" x="${f(x(tick))}" y="${f(axisY + 20 * k)}" text-anchor="middle" font-size="${f(font)}">${tick}</text>`);
  }
  out.push(`<line class="g-axis" x1="${f(left)}" x2="${f(left + plotWidth)}" y1="${f(axisY)}" y2="${f(axisY)}" stroke-width="1"/>`);
  out.push(`<text class="tx3" x="${f(left + plotWidth)}" y="${f(axisY + 36 * k)}" text-anchor="end" font-size="${f(font)}">${esc(input.unit)} per day</text>`);

  const lowAll = all.length ? Math.min(...all) : 0;
  const range = all.length ? Math.max(...all) - lowAll : 0;
  rows.forEach((row, rowIndex) => {
    const cy = first + rowIndex * gap;
    const values = row.days.map((day) => day.kwh);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    out.push(`<rect class="g-shade" x="${f(x(low) - 14 * k)}" y="${f(cy - 22 * k)}" width="${f(x(high) - x(low) + 28 * k)}" height="${f(44 * k)}" rx="${f(14 * k)}"/>`);
    out.push(`<text class="tx2" x="${f(left + 4 * k)}" y="${f(cy - 30 * k)}" font-size="${f(12 * k)}" font-weight="600">${esc(row.label)}</text>`);
    row.days.forEach((day, index) => {
      const jitter = (((index * 0.6180339) % 1) - 0.5) * 24 * k;
      const isBest = row.current && mine.length >= 3 && model.best?.date === day.date;
      const isLowest = row.current && mine.length >= 3 && model.lowest?.date === day.date;
      // Colour is the legend's ramp, nothing else; the two ends are marked by a ring.
      const colour = rampAt(stops, range > 0 ? (day.kwh - lowAll) / range : 0.5);
      const ring = isLowest || isBest;
      out.push(`<circle cx="${f(x(day.kwh))}" cy="${f(cy + jitter)}" r="${f((ring ? 5 : 4.2) * k)}" style="fill:${colour};stroke:${ring ? "var(--t1)" : "var(--s1)"};stroke-width:${ring ? f(1.6 * k) : 1}"><title>${esc(dayMonth(day.date))}: ${day.kwh.toFixed(1)} ${esc(input.unit)}</title></circle>`);
    });
    out.push(`<line class="g-tick" x1="${f(x(average))}" x2="${f(x(average))}" y1="${f(cy - 24 * k)}" y2="${f(cy + 24 * k)}" stroke-width="${f(2.4 * k)}" stroke-linecap="round"/>`);
    out.push(`<text class="tx1" x="${f(x(average))}" y="${f(cy - 28 * k)}" text-anchor="middle" font-size="${f(12 * k)}" font-weight="600">avg ${average.toFixed(1)}</text>`);
    if (row.current && mine.length >= 3 && model.best && model.lowest && model.best.date !== model.lowest.date) {
      const lowText = `Lowest ${model.lowest.kwh.toFixed(1)} · ${dayMonth(model.lowest.date)}`;
      const bestText = `Best ${model.best.kwh.toFixed(1)} · ${dayMonth(model.best.date)}`;
      const lowX = x(model.lowest.kwh);
      const bestX = x(model.best.kwh);
      const room = (lowText.length + bestText.length) * 3.3 * k;
      const lineY = cy + 40 * k;
      if (narrow || bestX - lowX < room + 8 * k) {
        // Two short lines at the right edge, where nothing else is drawn.
        out.push(`<text class="txh" x="${f(width - 6 * k)}" y="${f(cy + 38 * k)}" text-anchor="end" font-size="${f(12 * k)}" font-weight="600">${esc(lowText)}</text>`);
        out.push(`<text class="txs" x="${f(width - 6 * k)}" y="${f(cy + 52 * k)}" text-anchor="end" font-size="${f(12 * k)}" font-weight="600">${esc(bestText)}</text>`);
      } else {
        out.push(`<text class="txh" x="${f(clamp(lowX, left + lowText.length * 3.3 * k, width))}" y="${f(lineY)}" text-anchor="middle" font-size="${f(12 * k)}" font-weight="600">${esc(lowText)}</text>`);
        out.push(`<text class="txs" x="${f(clamp(bestX, 0, width - bestText.length * 3.3 * k))}" y="${f(lineY)}" text-anchor="middle" font-size="${f(12 * k)}" font-weight="600">${esc(bestText)}</text>`);
      }
    }
  });
  out.push("</svg>");
  return out.join("");
}

export interface StripInput {
  width: number;
  k: number;
  days: Array<{ date: string; kwh: number }>;
  average: number | null;
  best: { date: string; kwh: number } | null;
  lowest: { date: string; kwh: number } | null;
  stops: Stops;
  unit: string;
  label: string;
}

/**
 * The phone's Daily range: every finished day as a dot on one line, a shaded bar from lowest to best,
 * the average above it, and the two ends named below.
 */
export function renderStrip(input: StripInput): string {
  const { width, k, days, stops } = input;
  const height = 92 * k;
  const out: string[] = [svgOpen(width, height, input.label)];
  const values = days.map((day) => day.kwh);
  if (values.length === 0) {
    out.push("</svg>");
    return out.join("");
  }
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = 14 * k;
  const span = high - low;
  const x = (value: number) => pad + (span > 0 ? ((value - low) / span) * (width - pad * 2) : (width - pad * 2) / 2);
  const cy = 44 * k;
  out.push(`<rect class="g-shade" x="${f(x(low) - 6 * k)}" y="${f(cy - 12 * k)}" width="${f(x(high) - x(low) + 12 * k)}" height="${f(24 * k)}" rx="${f(12 * k)}"/>`);
  days.forEach((day, index) => {
    const jitter = (((index * 0.6180339) % 1) - 0.5) * 12 * k;
    const colour = rampAt(stops, span > 0 ? (day.kwh - low) / span : 0.5);
    const ring = day.date === input.lowest?.date || day.date === input.best?.date;
    out.push(`<circle cx="${f(x(day.kwh))}" cy="${f(cy + jitter)}" r="${f((ring ? 4.4 : 3.6) * k)}" style="fill:${colour};stroke:${ring ? "var(--t1)" : "var(--s1)"};stroke-width:${ring ? f(1.6 * k) : 1}"><title>${esc(dayMonth(day.date))}: ${day.kwh.toFixed(1)} ${esc(input.unit)}</title></circle>`);
  });
  if (input.average !== null) {
    const ax = x(Math.min(high, Math.max(low, input.average)));
    out.push(`<line class="g-tick" x1="${f(ax)}" x2="${f(ax)}" y1="${f(cy - 20 * k)}" y2="${f(cy + 20 * k)}" stroke-width="${f(2.4 * k)}" stroke-linecap="round"/>`);
    out.push(`<text class="tx1" x="${f(clamp(ax, 28 * k, width - 28 * k))}" y="${f(cy - 26 * k)}" text-anchor="middle" font-size="${f(12 * k)}" font-weight="600">avg ${input.average.toFixed(1)}</text>`);
  }
  if (input.lowest && input.best) {
    out.push(`<text class="txh" x="${f(4 * k)}" y="${f(cy + 40 * k)}" font-size="${f(12 * k)}" font-weight="600">Lowest <tspan class="tx2" font-weight="400">${input.lowest.kwh.toFixed(1)} · ${esc(dayMonth(input.lowest.date))}</tspan></text>`);
    out.push(`<text class="txs" x="${f(width - 4 * k)}" y="${f(cy + 40 * k)}" text-anchor="end" font-size="${f(12 * k)}" font-weight="600">Best <tspan class="tx2" font-weight="400">${input.best.kwh.toFixed(1)} · ${esc(dayMonth(input.best.date))}</tspan></text>`);
  }
  out.push("</svg>");
  return out.join("");
}
