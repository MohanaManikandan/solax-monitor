/** The twelve-month bar charts of the Savings screen, drawn in the design's style: value above, initial below. */
import { esc } from "../format";
import { rampAt, svgOpen, type Stops } from "./month";

export interface MonthBarsInput {
  /** The chart's real width in pixels. */
  width: number;
  /** Pixels per design pixel: a rem's worth over 16. */
  k: number;
  values: Array<number | null>;
  /** The month is not over: drawn as a dashed outline. */
  partial: boolean[];
  letters: string[];
  names: string[];
  format: (value: number) => string;
  /** Colour from the ramp by size, or from a class named here. */
  ramp?: Stops;
  fillClass?: string;
  /** Height of the bars at their tallest, in design pixels. */
  barHeight: number;
  /** Whether each bar carries its value above it. */
  labels: boolean;
  title: string;
}

const f = (value: number) => (Number.isFinite(value) ? value.toFixed(1) : "0");

/** An open-bottomed outline of a bar with rounded top corners. */
function outline(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h);
  return `M${f(x)} ${f(y + h)}V${f(y + rr)}Q${f(x)} ${f(y)} ${f(x + rr)} ${f(y)}H${f(x + w - rr)}Q${f(x + w)} ${f(y)} ${f(x + w)} ${f(y + rr)}V${f(y + h)}`;
}

export function renderMonthBars(input: MonthBarsInput): string {
  const { width, k, values, partial, letters, names, format } = input;
  const count = Math.max(1, values.length);
  const gap = 6 * k;
  const column = Math.max(1, (width - gap * (count - 1)) / count);
  const barWidth = Math.min(22 * k, column);
  const topPad = input.labels ? 16 * k : 2 * k;
  const bars = input.barHeight * k;
  const lettersAt = topPad + bars + 15 * k;
  const height = lettersAt + 4 * k;

  const known = values.filter((value, index): value is number => value !== null && !partial[index]);
  const lo = known.length ? Math.min(...known) : 0;
  const hi = known.length ? Math.max(...known) : 1;
  const top = Math.max(1e-9, ...values.map((value) => value ?? 0));

  const parts: string[] = [svgOpen(width, height, input.title)];
  values.forEach((value, index) => {
    const centre = index * (column + gap) + column / 2;
    const x = centre - barWidth / 2;
    const letter = `<text class="tx3" x="${f(centre)}" y="${f(lettersAt)}" font-size="${f(11 * k)}" text-anchor="middle">${esc(letters[index] ?? "")}</text>`;
    if (value === null || !Number.isFinite(value)) {
      const h = Math.max(2, bars * 0.02);
      parts.push(`<g><title>${esc(names[index] ?? "")}: no readings</title><rect class="g-none" x="${f(x)}" y="${f(topPad + bars - h)}" width="${f(barWidth)}" height="${f(h)}" rx="${f(Math.min(1, h / 2))}"/>${letter}</g>`);
      return;
    }
    const h = Math.max(2 * k, (Math.max(0, value) / top) * bars);
    const y = topPad + bars - h;
    const say = `${names[index] ?? ""}: ${format(value)}${partial[index] ? ", still in progress" : ""}`;
    const label = input.labels
      ? `<text class="tx3" x="${f(centre)}" y="${f(y - 5 * k)}" font-size="${f(10 * k)}" text-anchor="middle">${esc(format(value))}</text>`
      : "";
    if (partial[index]) {
      parts.push(`<g><title>${esc(say)}</title><path class="g-proj" d="${outline(x, y, barWidth, h, 4 * k)}" fill="none" stroke-width="${f(1.5 * k)}" stroke-dasharray="${f(3 * k)} ${f(3 * k)}"/>${label}${letter}</g>`);
      return;
    }
    const t = hi > lo ? (value - lo) / (hi - lo) : 0.6;
    const fill = input.ramp ? ` fill="${rampAt(input.ramp, t)}"` : "";
    const cls = input.fillClass ? ` class="${input.fillClass}"` : "";
    parts.push(`<g><title>${esc(say)}</title><path${cls}${fill} d="${outline(x, y, barWidth, h, 4 * k)}Z"/>${label}${letter}</g>`);
  });
  parts.push("</svg>");
  return parts.join("");
}
