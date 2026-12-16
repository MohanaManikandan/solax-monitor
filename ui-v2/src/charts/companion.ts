import { clamp, clock, num, unitLabel } from "../format";
import { hourTicks } from "./axis";
import type { Frame } from "./power";
import { niceStep, pathOf, runs, thin, ticks } from "./scale";

export interface CompanionSeries {
  key: string;
  label: string;
  /** A CSS colour, normally a variable. */
  colour: string;
  unit: string;
  decimals: number;
  values: Array<number | null>;
}

export interface CompanionInput {
  width: number;
  k: number;
  /** The power chart's frame, so the two share one time axis. */
  frame: Frame;
  ts: number[];
  gapSeconds: number;
  dayFrom: number;
  timezone: string;
  series: CompanionSeries[];
  title: string;
  /** Show the latest value at the end of each line. */
  live: boolean;
}

export interface CompanionView {
  svg: string;
  height: number;
  description: string;
}

/** The second chart, on the power chart's time axis. */
export function renderCompanion(input: CompanionInput): CompanionView {
  const { width, k, frame, ts } = input;
  const font = 12 * k;
  const narrow = width / k < 520;
  const top = 18 * k;
  const plotHeight = (narrow ? 120 : 150) * k;
  const bottom = top + plotHeight;
  const height = bottom + 28 * k;
  const { left, right, tMin, tMax } = frame;
  const x = (t: number) => left + ((t - tMin) / Math.max(1, tMax - tMin)) * (right - left);

  const inWindow: number[] = [];
  const latest: Array<{ series: CompanionSeries; ts: number; value: number } | null> = input.series.map((series) => {
    let found: { series: CompanionSeries; ts: number; value: number } | null = null;
    for (let index = 0; index < ts.length; index++) {
      const value = series.values[index];
      if (value === null || value === undefined || ts[index] < tMin || ts[index] > tMax) continue;
      inWindow.push(value);
      found = { series, ts: ts[index], value };
    }
    return found;
  });

  const parts: string[] = [];
  if (!inWindow.length) {
    parts.push(`<path d="M${left} ${bottom}H${right}" class="g-axis" fill="none" stroke-width="${k}"/>`);
    parts.push(`<text x="${((left + right) / 2).toFixed(1)}" y="${(top + plotHeight / 2).toFixed(1)}" text-anchor="middle" font-size="${font}" class="tx3">No readings in this window</text>`);
    const svg = `<svg viewBox="0 0 ${width} ${height.toFixed(0)}" width="${width}" height="${height.toFixed(0)}" role="img" aria-label="${input.title}: no readings">${parts.join("")}</svg>`;
    return { svg, height, description: `${input.title}: no readings` };
  }
  let low = Math.min(...inWindow);
  let high = Math.max(...inWindow);
  // Mains voltage sits in a narrow band; a few dips to zero must not flatten it.
  // Trim the tails so the axis shows where the readings normally are.
  const trimmed = input.series.some((entry) => entry.unit === "V") && inWindow.length > 50;
  if (trimmed) {
    const sorted = [...inWindow].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
    low = at(0.03);
    high = at(0.97);
  }
  if (high - low < 1e-6) {
    low -= 1;
    high += 1;
  }
  const pad = (high - low) * 0.12;
  // Quantities that cannot go below zero keep their floor at zero.
  low = !trimmed && low >= 0 && low - pad < 0 ? 0 : low - pad;
  high += pad;
  const step = niceStep(high - low, narrow ? 2 : 3);
  const y = (value: number) => bottom - ((value - low) / (high - low)) * plotHeight;
  const clipId = `cc${Math.round(width)}${input.series.length}${Math.round(low)}`;
  parts.push(`<defs><clipPath id="${clipId}"><rect x="${left}" y="${top - 4 * k}" width="${right - left}" height="${plotHeight + 4 * k}"/></clipPath></defs>`);

  for (const tick of ticks(low, high, step)) {
    const level = y(tick);
    parts.push(`<path d="M${left} ${level.toFixed(1)}H${right}" class="g-grid" fill="none" stroke-width="${k}"/>`);
    parts.push(`<text x="${left - 8 * k}" y="${(level + 4 * k).toFixed(1)}" text-anchor="end" font-size="${font * 0.92}" class="tx3">${num(tick, step < 1 ? 1 : 0)}</text>`);
  }
  parts.push(`<path d="M${left} ${bottom}H${right}" class="g-axis" fill="none" stroke-width="${k}"/>`);

  const lines: string[] = [];
  const buckets = Math.max(60, Math.round((right - left) / (1.5 * k)));
  for (const series of input.series) {
    for (const run of runs(ts, series.values, tMin, tMax, input.gapSeconds)) {
      lines.push(`<path d="${pathOf(thin(run, tMin, tMax, buckets), x, y)}" fill="none" stroke="${series.colour}" stroke-width="${1.8 * k}" stroke-linejoin="round"/>`);
    }
  }
  parts.push(`<g clip-path="url(#${clipId})">${lines.join("")}</g>`);

  // The latest value of each line, named "Now" at its own point like the power chart.
  const placed: Array<{ x0: number; x1: number; y: number }> = [];
  if (input.live) {
    const ends = latest.filter((end): end is NonNullable<typeof end> => end !== null && end.ts >= tMin && end.ts <= tMax).sort((a, b) => y(a.value) - y(b.value));
    if (ends.length) parts.push(`<path d="M${x(ends[0].ts).toFixed(1)} ${top}V${bottom}" class="g-now" fill="none" stroke-width="${k}" stroke-dasharray="${2 * k} ${3 * k}"/>`);
    let floor = -Infinity;
    for (const end of ends) {
      const dotX = x(end.ts);
      const dotY = y(end.value);
      if (dotY < top - 4 * k || dotY > bottom + 4 * k) continue;
      parts.push(`<circle cx="${dotX.toFixed(1)}" cy="${dotY.toFixed(1)}" r="${5 * k}" fill="${end.series.colour}" class="g-dotring" stroke-width="${2 * k}"/>`);
      const text = `Now · ${num(end.value, end.series.decimals)} ${unitLabel(end.series.unit)}`.trim();
      const flip = dotX + text.length * 6.8 * k + 14 * k > right;
      const labelY = Math.max(flip ? dotY - 10 * k : dotY + 4 * k, floor + 16 * k, top + 10 * k);
      floor = labelY;
      const wide = text.length * 6.8 * k;
      const lx = dotX + (flip ? -12 : 12) * k;
      placed.push({ x0: flip ? lx - wide : lx, x1: flip ? lx : lx + wide, y: labelY });
      parts.push(`<text x="${lx.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="${flip ? "end" : "start"}" font-size="${font}" font-weight="600" fill="${end.series.colour}" class="halo">${text}</text>`);
    }
    if (trimmed && !narrow) parts.push(`<text x="${left.toFixed(1)}" y="${(top - 6 * k).toFixed(1)}" font-size="${font * 0.92}" class="tx3">Axis shows the usual range</text>`);
  }

  // Each line's peak, named with its value and time, as on the power chart.
  const peaks = input.series.map((series) => {
    let best: { ts: number; value: number } | null = null;
    for (let index = 0; index < ts.length; index++) {
      const value = series.values[index];
      if (value === null || value === undefined || ts[index] < tMin || ts[index] > tMax) continue;
      if (!best || value > best.value) best = { ts: ts[index], value };
    }
    return best && best.value <= high && best.value >= low ? { series, ...best } : null;
  }).filter((entry): entry is NonNullable<typeof entry> => entry !== null).sort((a, b) => b.value - a.value);
  for (const peak of peaks) {
    const px = x(peak.ts);
    const py = y(peak.value);
    const text = `${num(peak.value, peak.series.decimals)} ${unitLabel(peak.series.unit)} · ${clock(peak.ts, input.timezone)}`.replace("  ", " ");
    const wide = text.length * 6.6 * k;
    const x0 = clamp(px - wide / 2, left, right - wide);
    let ty = py - 10 * k;
    const clash = (yy: number) => placed.some((box) => Math.abs(box.y - yy) < 14 * k && x0 < box.x1 && x0 + wide > box.x0);
    if (ty < top + 6 * k || clash(ty)) ty = py + 18 * k;
    if (clash(ty)) ty = py - 26 * k;
    placed.push({ x0, x1: x0 + wide, y: ty });
    parts.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${3.8 * k}" fill="${peak.series.colour}" class="g-dotring" stroke-width="${1.8 * k}"/>`);
    parts.push(`<text x="${(x0 + wide / 2).toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" font-size="${font}" font-weight="600" fill="${peak.series.colour}" class="halo">${text}</text>`);
  }

  for (const tick of hourTicks(input.dayFrom, tMin, tMax, right - left, k, input.timezone)) {
    parts.push(`<text x="${x(tick.t).toFixed(1)}" y="${(bottom + 18 * k).toFixed(1)}" text-anchor="middle" font-size="${font}" class="tx3">${tick.label}</text>`);
  }
  parts.push(`<path data-cursor d="M0 ${top}V${bottom}" class="g-cursor" fill="none" stroke-width="${k}" visibility="hidden"/>`);

  const summary = latest
    .filter((end): end is NonNullable<typeof end> => end !== null)
    .map((end) => `${end.series.label} ${num(end.value, end.series.decimals)} ${unitLabel(end.series.unit)}`)
    .join(", ");
  const description = `${input.title} on the same time axis. Latest: ${summary}.`;
  const svg = `<svg viewBox="0 0 ${width} ${height.toFixed(0)}" width="${width}" height="${height.toFixed(0)}" role="img" aria-label="${description.replace(/"/g, "&quot;")}">${parts.join("")}</svg>`;
  return { svg, height, description };
}
