/** A step for gridlines that gives roughly `target` lines over `max`. */
export function niceStep(max: number, target = 4): number {
  if (max <= 0) return 1;
  const raw = max / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * power;
}

/** Tick values from `low` to `high`, on multiples of `step`. */
export function ticks(low: number, high: number, step: number): number[] {
  const out: number[] = [];
  const first = Math.ceil(low / step - 1e-9) * step;
  for (let value = first; value <= high + 1e-9; value += step) out.push(Number(value.toFixed(6)));
  return out;
}

/** Splits columns into runs that break at nulls and at steps longer than `gap`. */
export function runs(ts: number[], values: Array<number | null>, from: number, to: number, gap: number): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  let previous: number | null = null;
  for (let index = 0; index < ts.length; index++) {
    const stamp = ts[index];
    const value = values[index];
    if (stamp < from || stamp > to) continue;
    if (value === null || value === undefined || (previous !== null && stamp - previous > gap)) {
      if (current.length) out.push(current);
      current = [];
    }
    previous = stamp;
    if (value === null || value === undefined) continue;
    current.push([stamp, value]);
  }
  if (current.length) out.push(current);
  return out;
}

/** Thins a run to about `buckets` points, keeping the highest value of each bucket so peaks survive. */
export function thin(run: Array<[number, number]>, from: number, to: number, buckets: number): Array<[number, number]> {
  if (run.length <= buckets * 2) return run;
  const span = Math.max(1, to - from);
  const out: Array<[number, number]> = [];
  let bucket = -1;
  for (const point of run) {
    const id = Math.floor(((point[0] - from) / span) * buckets);
    if (id !== bucket) {
      out.push(point);
      bucket = id;
    } else if (point[1] > out[out.length - 1][1]) {
      out[out.length - 1] = point;
    }
  }
  return out;
}

/** A step between readings past which a line should break instead of joining. */
export function gapThreshold(ts: number[], intervalSeconds: number, bucketSeconds: number | null): number {
  const steps = ts.slice(1).map((stamp, index) => stamp - ts[index]).sort((a, b) => a - b);
  const usual = steps.length ? steps[Math.floor(steps.length / 2)] : 0;
  return Math.max(60, intervalSeconds * 3, bucketSeconds ? bucketSeconds * 2 : 0, usual * 3);
}

/** The index of the timestamp nearest `target`, or -1 with none. */
export function nearest(ts: number[], target: number): number {
  if (!ts.length) return -1;
  let low = 0;
  let high = ts.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ts[middle] < target) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && Math.abs(ts[low - 1] - target) <= Math.abs(ts[low] - target)) return low - 1;
  return low;
}

/** "M x y L x y" for one run, in pixels. */
export function pathOf(points: Array<[number, number]>, x: (t: number) => number, y: (v: number) => number): string {
  return points.map(([t, v], index) => `${index ? "L" : "M"}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join("");
}
