import { num, unitLabel } from "../format";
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
  const top = 12 * k;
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
  if (high - low < 1e-6) {
    low -= 1;
    high += 1;
  }
  const pad = (high - low) * 0.12;
  // Quantities that cannot go below zero keep their floor at zero.
  low = low >= 0 && low - pad < 0 ? 0 : low - pad;
  high += pad;
  const step = niceStep(high - low, narrow ? 2 : 3);
  const y = (value: number) => bottom - ((value - low) / (high - low)) * plotHeight;

  for (const tick of ticks(low, high, step)) {
    const level = y(tick);
    parts.push(`<path d="M${left} ${level.toFixed(1)}H${right}" class="g-grid" fill="none" stroke-width="${k}"/>`);
    parts.push(`<text x="${left - 8 * k}" y="${(level + 4 * k).toFixed(1)}" text-anchor="end" font-size="${font * 0.92}" class="tx3">${num(tick, step < 1 ? 1 : 0)}</text>`);
  }
  parts.push(`<path d="M${left} ${bottom}H${right}" class="g-axis" fill="none" stroke-width="${k}"/>`);

  const buckets = Math.max(60, Math.round((right - left) / (1.5 * k)));
  for (const series of input.series) {
    for (const run of runs(ts, series.values, tMin, tMax, input.gapSeconds)) {
      parts.push(`<path d="${pathOf(thin(run, tMin, tMax, buckets), x, y)}" fill="none" stroke="${series.colour}" stroke-width="${1.8 * k}" stroke-linejoin="round"/>`);
    }
  }

  // The latest value at the end of each line, kept apart so two labels never touch.
  if (input.live) {
    const ends = latest.filter((end): end is NonNullable<typeof end> => end !== null).sort((a, b) => y(a.value) - y(b.value));
    let floor = -Infinity;
    for (const end of ends) {
      const dotX = x(end.ts);
      const dotY = y(end.value);
      parts.push(`<circle cx="${dotX.toFixed(1)}" cy="${dotY.toFixed(1)}" r="${4 * k}" fill="${end.series.colour}" class="g-dotring" stroke-width="${2 * k}"/>`);
      const text = `${end.series.label} ${num(end.value, end.series.decimals)} ${unitLabel(end.series.unit)}`.trim();
      const flip = dotX > left + (right - left) * 0.6;
      const labelY = Math.max(dotY - 10 * k, floor + 16 * k, top + 10 * k);
      floor = labelY;
      parts.push(`<text x="${(dotX + (flip ? -10 : 10) * k).toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="${flip ? "end" : "start"}" font-size="${font}" font-weight="600" fill="${end.series.colour}" class="halo">${text}</text>`);
    }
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
