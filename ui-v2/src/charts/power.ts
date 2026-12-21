import type { WeatherHour } from "../api/bindings";
import { clock, esc, num } from "../format";
import { iconAt, weatherIconAt } from "../lib/icons";
import type { Profile } from "../store";
import { hourTicks } from "./axis";
import { Labels, dot, lineBoxes, textBox, textWidth } from "./labels";
import { nearest, niceStep, pathOf, runs, thin, ticks } from "./scale";

export interface Frame {
  left: number;
  right: number;
  top: number;
  bottom: number;
  tMin: number;
  tMax: number;
}

export interface PowerInput {
  /** The chart's width in CSS pixels. */
  width: number;
  /** The page's scale: 1 at 16 px to the rem, 2 on a 4K screen. */
  k: number;
  ts: number[];
  watts: Array<number | null>;
  gapSeconds: number;
  dayFrom: number;
  tMin: number;
  tMax: number;
  limitW: number;
  /** Scale the value axis to the highest reading shown rather than to the limit (the "so far" view). */
  fitToData?: boolean;
  timezone: string;
  /** The latest reading, when the day shown is today. */
  now: { ts: number; w: number } | null;
  sunrise: number | null;
  sunset: number | null;
  median: Profile | null;
  weather: WeatherHour[];
  atLimit: Array<[number, number]>;
  derating: Array<[number, number]>;
  /** What to say instead of a chart when the day has no readings. */
  empty: string | null;
  /** The day's name, for the chart's description. */
  dayName: string;
}

export interface PowerView {
  svg: string;
  height: number;
  frame: Frame;
  peak: { ts: number; w: number } | null;
  description: string;
}

/** Room taken by the left axis labels, in CSS pixels at k = 1. */
export function leftMargin(width: number, k: number): number {
  return (width / k < 520 ? 46 : 54) * k;
}

export function rightMargin(k: number): number {
  return 14 * k;
}

function labelWidth(text: string, size: number): number {
  return text.length * size * 0.58;
}

/** The power chart: today's output against the day's typical curve, with the limit, peak and weather. */
export function renderPower(input: PowerInput): PowerView {
  const { width, k, tMin, tMax } = input;
  const narrow = width / k < 520;
  const font = 12 * k;
  const left = leftMargin(width, k);
  const right = width - rightMargin(k);
  const top = 34 * k;
  // Taller as the chart widens, so a wide screen keeps a chart and not a ribbon.
  const plotHeight = (narrow ? 190 : Math.min(300, Math.max(200, (width / k) * 0.18))) * k;
  const bottom = top + plotHeight;
  const hours = input.weather.filter((hour) => hour.valid_at >= tMin && hour.valid_at <= tMax);
  const ribbon = hours.length > 0;
  const height = bottom + (ribbon ? 84 : 28) * k;
  const frame: Frame = { left, right, top, bottom, tMin, tMax };
  const x = (t: number) => left + ((t - tMin) / Math.max(1, tMax - tMin)) * (right - left);

  const all = runs(input.ts, input.watts, tMin, tMax, input.gapSeconds);
  let peak: { ts: number; w: number } | null = null;
  for (const run of all) for (const [t, w] of run) if (!peak || w > peak.w) peak = { ts: t, w };
  const medianPoints = input.median
    ? input.median.offsets.map((offset, index) => [input.dayFrom + offset, input.median!.watts[index]] as [number, number]).filter(([t]) => t >= tMin && t <= tMax)
    : [];
  const medianMax = medianPoints.reduce((high, [, w]) => Math.max(high, w), 0);
  const yTop = Math.max(input.fitToData ? 0 : input.limitW, peak?.w ?? 0, medianMax) * 1.06 || 1000;
  const y = (w: number) => bottom - (w / yTop) * plotHeight;
  const step = niceStep(yTop, narrow ? 3 : 4);

  const labels = new Labels();
  // The words fixed in place on the plot (the limit and the gap), which the latest reading's label must stay clear of.
  const fixed = new Labels();
  const parts: string[] = [];
  parts.push(`<defs><pattern id="hatch" width="${5 * k}" height="${5 * k}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="${5 * k}" class="g-hatch" stroke-width="${1.2 * k}"/></pattern></defs>`);

  // Grid and value axis.
  for (const value of ticks(0, yTop, step)) {
    const level = y(value);
    parts.push(`<path d="M${left} ${level.toFixed(1)}H${right}" class="${value === 0 ? "g-axis" : "g-grid"}" fill="none" stroke-width="${k}"/>`);
    parts.push(`<text x="${left - 8 * k}" y="${(level + 4 * k).toFixed(1)}" text-anchor="end" font-size="${font * 0.92}" class="tx3">${value === 0 ? "0" : `${num(value / 1000, step < 1000 ? 1 : 0)} kW`}</text>`);
  }

  // The most the inverter delivers.
  if (input.limitW > 0 && input.limitW < yTop) {
    const level = y(input.limitW);
    parts.push(`<path d="M${left} ${level.toFixed(1)}H${right}" class="g-limit" fill="none" stroke-width="${k}" stroke-dasharray="${4 * k} ${4 * k}"/>`);
    const limitText = `Limit ${num(input.limitW / 1000, 2)} kW`;
    const limitBox = textBox({ x: left + 6 * k, y: level - 6 * k, anchor: "start" }, limitText, font * 0.92);
    labels.avoid(limitBox);
    fixed.avoid(limitBox);
    parts.push(`<text x="${left + 6 * k}" y="${(level - 6 * k).toFixed(1)}" font-size="${font * 0.92}" class="tx3">${limitText}</text>`);
  }

  // Where the day usually goes, and where it went.
  if (medianPoints.length > 1) {
    labels.avoid(...lineBoxes(medianPoints.map(([t, w]) => [x(t), y(w)] as const), 3 * k));
    parts.push(`<path d="${pathOf(medianPoints, x, y)}" class="g-ghost" fill="none" stroke-width="${1.5 * k}" stroke-dasharray="${3 * k} ${4 * k}"/>`);
  }
  const buckets = Math.max(60, Math.round((right - left) / (1.5 * k)));
  for (const run of all) {
    const points = thin(run, tMin, tMax, buckets);
    const line = pathOf(points, x, y);
    labels.avoid(...lineBoxes(points.map(([t, w]) => [x(t), y(w)] as const), 4 * k));
    if (points.length > 1) parts.push(`<path d="${line}L${x(points[points.length - 1][0]).toFixed(1)} ${bottom}L${x(points[0][0]).toFixed(1)} ${bottom}Z" class="g-area"/>`);
    parts.push(`<path d="${line}" class="g-line" fill="none" stroke-width="${1.8 * k}" stroke-linejoin="round"/>`);
  }

  // Stretches at the limit and under heat derating, as strips along the foot.
  const strip = (spans: Array<[number, number]>, cls: string) => {
    for (const [from, to] of spans) {
      const a = Math.max(from, tMin);
      const b = Math.min(to, tMax);
      if (b > a) parts.push(`<rect x="${x(a).toFixed(1)}" y="${(bottom - 4 * k).toFixed(1)}" width="${Math.max(2 * k, x(b) - x(a)).toFixed(1)}" height="${4 * k}" class="${cls}"/>`);
    }
  };
  strip(input.atLimit, "g-limitstrip");
  strip(input.derating, "g-derate");

  // Stretches with no readings.
  let gapLabel = false;
  for (let index = 1; index < input.ts.length; index++) {
    const before = input.ts[index - 1];
    const after = input.ts[index];
    if (after - before <= Math.max(input.gapSeconds, 600) || before < tMin || after > tMax) continue;
    const gapLeft = x(before);
    const gapWidth = x(after) - gapLeft;
    parts.push(`<rect x="${gapLeft.toFixed(1)}" y="${top}" width="${gapWidth.toFixed(1)}" height="${plotHeight}" fill="url(#hatch)" opacity=".55"/>`);
    const gapText = `${clock(before, input.timezone)}–${clock(after, input.timezone)} · no data`;
    if (!gapLabel && gapWidth > textWidth(gapText, font * 0.92) + 12 * k) {
      gapLabel = true;
      const gapBox = textBox({ x: gapLeft + gapWidth / 2, y: top + 18 * k }, gapText, font * 0.92);
      labels.avoid(gapBox);
      fixed.avoid(gapBox);
      parts.push(`<text x="${(gapLeft + gapWidth / 2).toFixed(1)}" y="${(top + 18 * k).toFixed(1)}" text-anchor="middle" font-size="${font * 0.92}" class="tx2">${gapText}</text>`);
    }
  }

  // The latest reading.
  let nowLabel = "";
  if (input.now && input.now.ts >= tMin && input.now.ts <= tMax) {
    const nowX = x(input.now.ts);
    const nowY = y(input.now.w);
    parts.push(`<path d="M${nowX.toFixed(1)} ${top}V${bottom}" class="g-now" fill="none" stroke-width="${k}" stroke-dasharray="${2 * k} ${3 * k}"/>`);
    parts.push(`<circle cx="${nowX.toFixed(1)}" cy="${nowY.toFixed(1)}" r="${5 * k}" class="g-dot" stroke-width="${2 * k}"/>`);
    const text = `Now · ${num(input.now.w)} W`;
    const flip = nowX > left + (right - left) * 0.62;
    const side = (toLeft: boolean, below = false) => ({ x: nowX + (toLeft ? -12 : 12) * k, y: below ? nowY + 18 * k : Math.max(top + 14 * k, nowY - 10 * k), anchor: toLeft ? ("end" as const) : ("start" as const) });
    // Beside the dot on the side with room, above it, and below it when the limit label is in the way.
    // It is held inside the plot and checked against the limit and gap labels only: it sits beside its own curve by design.
    // The latest reading is always named, so with no clear place it keeps its preferred one.
    const inside = { x0: left, x1: right, y0: top, y1: bottom };
    const placed = fixed.place([side(flip), side(!flip), side(flip, true), side(!flip, true)], text, font, { bold: true, bounds: inside });
    const nowSpot = placed ?? side(flip);
    labels.avoid(textBox(nowSpot, text, font, true));
    labels.avoid(dot(nowX, nowY, 6 * k));
    parts.push(`<text x="${nowSpot.x.toFixed(1)}" y="${nowSpot.y.toFixed(1)}" text-anchor="${nowSpot.anchor}" font-size="${font}" font-weight="600" class="tx1 halo">${text}</text>`);
    nowLabel = `, now ${num(input.now.w)} W`;
  }

  // Named on the curve, where it is clear of the latest reading and its label; left unnamed when nowhere is.
  if (all.length && medianPoints.length > 1) {
    // Beside the curve on the evening slope first, then elsewhere along it; on a slope the words sit off to the side that is clear.
    const spots = [0.72, 0.8, 0.64, 0.88, 0.56, 0.48, 0.92, 0.3, 0.2].flatMap((share) => {
      const at = medianPoints[Math.min(medianPoints.length - 1, Math.floor(medianPoints.length * share))];
      const px = x(at[0]);
      const py = y(at[1]);
      return [
        { x: px, y: py + 20 * k },
        { x: px, y: py - 10 * k },
        { x: px + 8 * k, y: py - 8 * k, anchor: "start" as const },
        { x: px - 8 * k, y: py - 8 * k, anchor: "end" as const },
        { x: px + 8 * k, y: py + 16 * k, anchor: "start" as const },
        { x: px - 8 * k, y: py + 16 * k, anchor: "end" as const },
      ];
    });
    const named = labels.place(spots, "7-day median", font, { bounds: { x0: left, x1: right, y0: top, y1: bottom } });
    if (named) parts.push(`<text x="${named.x.toFixed(1)}" y="${named.y.toFixed(1)}" text-anchor="${named.anchor}" font-size="${font}" class="tx3">7-day median</text>`);
  }

  // The day's peak, labelled in the row above the plot.
  const rowY = top - 12 * k;
  let peakBox: [number, number] | null = null;
  if (peak && peak.w > 0) {
    const peakX = x(peak.ts);
    const peakY = y(peak.w);
    const text = `Peak ${num(peak.w)} W · ${clock(peak.ts, input.timezone)}`;
    const wide = labelWidth(text, font) + 12 * k;
    const centre = Math.min(Math.max(peakX, left + wide / 2), right - wide / 2);
    peakBox = [centre - wide / 2, centre + wide / 2];
    parts.push(`<circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="${4 * k}" class="g-peak" stroke-width="${2 * k}"/>`);
    parts.push(`<path d="M${peakX.toFixed(1)} ${(peakY - 6 * k).toFixed(1)}V${(rowY + 6 * k).toFixed(1)}" class="g-leader" fill="none" stroke-width="${k}"/>`);
    parts.push(`<text x="${centre.toFixed(1)}" y="${rowY.toFixed(1)}" text-anchor="middle" font-size="${font}" font-weight="600" class="txs">${text}</text>`);
  }

  // Sunrise and sunset in the same row, unless they would sit on the peak label or the plot is narrow.
  const sun = (at: number | null, name: "Sunrise" | "Sunset") => {
    if (at === null || at < tMin || at > tMax) return;
    const sunX = x(at);
    const stroke = name === "Sunrise" ? "var(--solarT)" : "var(--heat)";
    parts.push(iconAt(name === "Sunrise" ? "sunrise" : "sunset", sunX, rowY - 4 * k, 18 * k, stroke));
    if (narrow) return;
    const text = `${name} ${clock(at, input.timezone)}`;
    const wide = labelWidth(text, font) + 10 * k;
    const start = name === "Sunrise" ? sunX + 14 * k : sunX - 14 * k - wide;
    const clashes = peakBox !== null && start < peakBox[1] && start + wide > peakBox[0];
    if (!clashes) parts.push(`<text x="${(name === "Sunrise" ? start : start + wide).toFixed(1)}" y="${rowY.toFixed(1)}" text-anchor="${name === "Sunrise" ? "start" : "end"}" font-size="${font}" class="tx2">${text}</text>`);
  };
  sun(input.sunrise, "Sunrise");
  sun(input.sunset, "Sunset");

  // Time axis.
  for (const tick of hourTicks(input.dayFrom, tMin, tMax, right - left, k, input.timezone)) {
    parts.push(`<text x="${x(tick.t).toFixed(1)}" y="${(bottom + 18 * k).toFixed(1)}" text-anchor="middle" font-size="${font}" class="tx3">${tick.label}</text>`);
  }

  // Hourly weather under the axis.
  if (ribbon) {
    parts.push(`<path d="M${left} ${(bottom + 28 * k).toFixed(1)}H${right}" class="g-axis" fill="none" stroke-width="${k}"/>`);
    let lastX = -Infinity;
    const nowSeconds = Date.now() / 1000;
    for (const hour of hours) {
      const hourX = x(hour.valid_at);
      if (hourX < left + 14 * k || hourX > right - 14 * k || hourX - lastX < 44 * k) continue;
      lastX = hourX;
      const forecast = hour.valid_at > nowSeconds;
      parts.push(`<g opacity="${forecast ? 0.85 : 1}">${weatherIconAt(hour.weather_code, hour.is_day, hourX, bottom + 46 * k, 22 * k)}<text x="${hourX.toFixed(1)}" y="${(bottom + 76 * k).toFixed(1)}" text-anchor="middle" font-size="${font}" class="tx2">${hour.temperature_c === null ? "–" : Math.round(hour.temperature_c) + "°"}</text></g>`);
    }
  }

  if (!all.length) {
    parts.push(`<text x="${((left + right) / 2).toFixed(1)}" y="${(top + plotHeight / 2).toFixed(1)}" text-anchor="middle" font-size="${font * 1.1}" class="tx2">${esc(input.empty ?? "Nothing recorded")}</text>`);
  }
  parts.push(`<path data-cursor d="M0 ${top}V${bottom}" class="g-cursor" fill="none" stroke-width="${k}" visibility="hidden"/>`);

  const description = peak
    ? `Power ${input.dayName}. Output peaked at ${num(peak.w)} W at ${clock(peak.ts, input.timezone)}${nowLabel}. The dashed line is the ${num(input.limitW / 1000, 2)} kW limit.`
    : `Power ${input.dayName}. ${input.empty ?? "No readings."}`;
  const svg = `<svg viewBox="0 0 ${width} ${height.toFixed(0)}" width="${width}" height="${height.toFixed(0)}" role="img" aria-label="${esc(description)}">${parts.join("")}</svg>`;
  return { svg, height, frame, peak, description };
}

/** The reading nearest a time, for the hover readout. */
export function readingAt(ts: number[], values: Array<number | null>, at: number): { index: number; value: number | null } {
  const index = nearest(ts, at);
  return { index, value: index < 0 ? null : values[index] ?? null };
}
