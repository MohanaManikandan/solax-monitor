/** Bills, the ladder of slabs solar climbs down, and the networking charge. Pure. */
import type { SavingsSettings, Slab } from "./settings";

/** The bill for `units` under the slabs. */
export function slabBill(units: number, slabs: Slab[]): number {
  let low = 0;
  let total = 0;
  for (const slab of slabs) {
    const high = slab.upTo ?? Infinity;
    total += Math.max(0, Math.min(units, high) - low) * slab.rate;
    low = high;
    if (units <= high) break;
  }
  return total;
}

/** The energy bill for `units` under whichever tariff is chosen. */
export function billFor(units: number, settings: SavingsSettings): number {
  const used = Math.max(0, units);
  return settings.tariff === "flat" ? used * settings.flatRate : slabBill(used, settings.slabs);
}

export interface Networking {
  /** Units the plant is taken to have generated: round(kW × 24 h × CUF × days). */
  units: number;
  rate: number;
  share: number;
  charge: number;
  gstRate: number;
  gst: number;
  total: number;
  formula: string;
}

/** TNEB charges a networking fee on rounded CUF units for the commissioned plant size. */
export function networking(settings: SavingsSettings, days: number): Networking {
  const units = Math.round(settings.capacityKw * 24 * settings.cuf * days);
  const charge = units * settings.networkRate * settings.domesticShare;
  const gst = charge * settings.gst;
  const kwText = Number(settings.capacityKw.toFixed(2));
  return {
    units,
    rate: settings.networkRate,
    share: settings.domesticShare,
    charge,
    gstRate: settings.gst,
    gst,
    total: charge + gst,
    formula: `${kwText} kW × 24 h × ${Math.round(settings.cuf * 100)}% CUF × ${days} days = ${units.toLocaleString("en-IN")}`,
  };
}

export interface LadderRow {
  /** First and last unit of the part of the slab in use, "1,001–1,011". */
  range: string;
  rate: number;
  /** Units in the slab that the bill reaches. */
  units: number;
  /** Of those, the units solar removed. */
  offset: number;
  amount: number;
  /** The bar's track, as a share of the widest slab shown. */
  track: number;
  fill: number;
  /** The rate against the dearest, 0 to 1, which picks the bar's colour. */
  heat: number;
}

const grouped = (value: number) => Math.round(value).toLocaleString("en-IN");

/**
 * Solar removes the dearest units first, so the offset is taken from the top slab
 * down. Rows are listed dearest first, and only for slabs the usage reaches.
 */
export function ladder(usage: number, offset: number, slabs: Slab[]): LadderRow[] {
  const bounds: Array<{ low: number; high: number; rate: number }> = [];
  let low = 0;
  for (const slab of slabs) {
    bounds.push({ low, high: slab.upTo ?? Infinity, rate: slab.rate });
    low = slab.upTo ?? Infinity;
  }
  const reached = bounds.filter((slab) => usage > slab.low && slab.rate > 0).reverse();
  const widest = Math.max(1, ...reached.map((slab) => Math.min(usage, slab.high) - slab.low));
  const dearest = Math.max(1e-9, ...slabs.map((slab) => slab.rate));
  let remaining = Math.max(0, offset);
  return reached.map((slab) => {
    const units = Math.min(usage, slab.high) - slab.low;
    const removed = Math.min(units, remaining);
    remaining -= removed;
    return {
      range: `${grouped(slab.low + 1)}–${grouped(Math.min(usage, slab.high))}`,
      rate: slab.rate,
      units,
      offset: removed,
      amount: removed * slab.rate,
      track: Math.max(4, (units / widest) * 100),
      fill: units > 0 ? (removed / units) * 100 : 0,
      heat: slab.rate / dearest,
    };
  });
}

/** The slab that holds the unit at `position`. */
export function rateAt(position: number, slabs: Slab[]): number {
  for (const slab of slabs) if (slab.upTo === null || position <= slab.upTo) return slab.rate;
  return slabs[slabs.length - 1]?.rate ?? 0;
}
