/**
 * Keeps chart labels from sitting on each other or on a line.
 *
 * A chart reserves what must stay clear (an average line, a marker, a label it
 * already drew) and then asks for each label in turn, with positions to try in
 * order of preference. The first position that is free is used and reserved. A
 * label with no free position is left out, so the chart reads a little plainer
 * rather than carrying two words on top of each other.
 */

export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export type Anchor = "start" | "middle" | "end";

export interface Spot {
  x: number;
  /** The text's baseline. */
  y: number;
  anchor?: Anchor;
}

export interface Placed extends Spot {
  anchor: Anchor;
  box: Box;
}

/** Average glyph width as a share of the font size, for the page's font. Bold runs a little wider. */
const GLYPH = 0.58;
const GLYPH_BOLD = 0.62;

export function textWidth(text: string, size: number, bold = false): number {
  return text.length * size * (bold ? GLYPH_BOLD : GLYPH);
}

/** The space a label takes, from where its baseline sits. */
export function textBox(spot: Spot, text: string, size: number, bold = false): Box {
  const width = textWidth(text, size, bold);
  const anchor = spot.anchor ?? "middle";
  const x0 = anchor === "start" ? spot.x : anchor === "end" ? spot.x - width : spot.x - width / 2;
  return { x0, x1: x0 + width, y0: spot.y - size * 0.8, y1: spot.y + size * 0.25 };
}

export function overlaps(a: Box, b: Box, pad = 0): boolean {
  return a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.y0 < b.y1 + pad && a.y1 > b.y0 - pad;
}

/** A horizontal line, as the thin strip labels must stay off. */
export function hLine(y: number, x0: number, x1: number, thickness: number): Box {
  return { x0, x1, y0: y - thickness / 2, y1: y + thickness / 2 };
}

/** A polyline as a run of small boxes, so a label can stay off a curve and not only off its bounding box. */
export function lineBoxes(points: ReadonlyArray<readonly [number, number]>, thickness: number, every = 4): Box[] {
  const out: Box[] = [];
  const half = thickness / 2;
  for (let index = 1; index < points.length; index++) {
    const [ax, ay] = points[index - 1];
    const [bx, by] = points[index];
    const length = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(length / every));
    for (let step = 0; step <= steps; step++) {
      const x = ax + ((bx - ax) * step) / steps;
      const y = ay + ((by - ay) * step) / steps;
      out.push({ x0: x - half, x1: x + half, y0: y - half, y1: y + half });
    }
  }
  return out;
}

/** A round marker as a box. */
export function dot(x: number, y: number, radius: number): Box {
  return { x0: x - radius, x1: x + radius, y0: y - radius, y1: y + radius };
}

/** `count` positions stacked upward (or downward with a negative gap) from a first one, for a label that may move off a line. */
export function ladder(spot: Spot, gap: number, count: number): Spot[] {
  return Array.from({ length: count }, (_, index) => ({ ...spot, y: spot.y - gap * index }));
}

export class Labels {
  private readonly taken: Box[] = [];

  /** Space that labels must stay clear of. */
  avoid(...boxes: Box[]): void {
    this.taken.push(...boxes);
  }

  /** Whether a box is free of everything reserved so far. */
  isFree(box: Box, pad = 0): boolean {
    return !this.taken.some((other) => overlaps(box, other, pad));
  }

  /**
   * Takes the first position where the text fits clear of everything reserved, reserves it and returns it.
   * Returns null when none fit, and the caller leaves the label out.
   * `bounds` keeps a label inside the chart: a position that would leave it is skipped.
   */
  place(spots: Spot[], text: string, size: number, options: { bold?: boolean; pad?: number; bounds?: Box } = {}): Placed | null {
    for (const spot of spots) {
      const box = textBox(spot, text, size, options.bold);
      const { bounds } = options;
      if (bounds && (box.x0 < bounds.x0 || box.x1 > bounds.x1 || box.y0 < bounds.y0 || box.y1 > bounds.y1)) continue;
      if (!this.isFree(box, options.pad ?? 1)) continue;
      this.taken.push(box);
      return { ...spot, anchor: spot.anchor ?? "middle", box };
    }
    return null;
  }
}
