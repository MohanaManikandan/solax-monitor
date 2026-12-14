/**
 * What the Savings screen needs to know that the server does not: the tariff, the
 * billing cycle and what the system cost. The API carries none of it, so it is kept
 * in this browser (localStorage) and the Settings screen will edit the same record.
 */
import { recall, remember } from "../lib/dom";
import { addMonths } from "../month/calendar";
import { cycleStartFor } from "./calendar";

export const SETTINGS_KEY = "solax.v2.savings.settings";

/** One step of the tariff. `upTo` is the last unit of the slab; null means no upper end. */
export interface Slab {
  upTo: number | null;
  rate: number;
}

export interface SavingsSettings {
  tariff: "slabs" | "flat";
  flatRate: number;
  /** Units per cycle and ₹ per unit, lowest slab first. */
  slabs: Slab[];
  cycleMonths: 1 | 2;
  /** First day of the current billing cycle. */
  cycleStart: string;
  /** Units already banked when the current cycle began. */
  banked0: number;
  /** Plant capacity (PV) in kW, which the networking charge is worked out from. */
  capacityKw: number;
  /** Capacity utilisation factor, 0 to 1. */
  cuf: number;
  /** ₹ per unit. */
  networkRate: number;
  /** The share of the rate a domestic customer pays, 0 to 1. */
  domesticShare: number;
  /** 0 to 1. */
  gst: number;
  systemCost: number;
  gridKgPerKwh: number;
  treeKgPerYear: number;
  carKgPerKm: number;
}

export const DEFAULT_SLABS: Slab[] = [
  { upTo: 100, rate: 0 },
  { upTo: 200, rate: 2.35 },
  { upTo: 400, rate: 4.5 },
  { upTo: 500, rate: 6.3 },
  { upTo: 600, rate: 8.4 },
  { upTo: 800, rate: 9.45 },
  { upTo: 1000, rate: 10.5 },
  { upTo: null, rate: 11.55 },
];

export interface SettingsContext {
  /** Array size in kWp from the registry. */
  kwp: number;
  co2KgPerKwh: number;
  today: string;
}

export function defaultSettings(context: SettingsContext): SavingsSettings {
  return {
    tariff: "slabs",
    flatRate: 6.5,
    slabs: DEFAULT_SLABS.map((slab) => ({ ...slab })),
    cycleMonths: 2,
    // TNEB bills every second month, starting in January.
    cycleStart: cycleStartFor(context.today, `${context.today.slice(0, 4)}-01-01`, 2),
    banked0: 0,
    capacityKw: Math.round(context.kwp * 100) / 100 || 3.3,
    cuf: 0.21,
    networkRate: 1.59,
    domesticShare: 0.2,
    gst: 0.18,
    systemCost: 185_000,
    gridKgPerKwh: context.co2KgPerKwh || 0.71,
    treeKgPerYear: 21,
    carKgPerKm: 0.12,
  };
}

const finite = (value: unknown, fallback: number, low = 0, high = Infinity): number =>
  typeof value === "number" && Number.isFinite(value) && value >= low && value <= high ? value : fallback;

function slabsOf(value: unknown, fallback: Slab[]): Slab[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) return fallback;
  const out: Slab[] = [];
  let previous = 0;
  for (let index = 0; index < value.length; index++) {
    const item = value[index] as Partial<Slab> | null;
    const last = index === value.length - 1;
    const rate = finite(item?.rate, NaN, 0, 1000);
    if (Number.isNaN(rate)) return fallback;
    if (last) {
      out.push({ upTo: null, rate });
    } else {
      const upTo = finite(item?.upTo, NaN, previous + 1, 1e7);
      if (Number.isNaN(upTo)) return fallback;
      out.push({ upTo, rate });
      previous = upTo;
    }
  }
  return out;
}

/** Whatever was stored, with anything unusable replaced by the default. */
export function sanitise(raw: unknown, defaults: SavingsSettings): SavingsSettings {
  const stored = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const date = typeof stored.cycleStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(stored.cycleStart) ? stored.cycleStart : defaults.cycleStart;
  return {
    tariff: stored.tariff === "flat" ? "flat" : stored.tariff === "slabs" ? "slabs" : defaults.tariff,
    flatRate: finite(stored.flatRate, defaults.flatRate, 0, 1000),
    slabs: slabsOf(stored.slabs, defaults.slabs),
    cycleMonths: stored.cycleMonths === 1 ? 1 : stored.cycleMonths === 2 ? 2 : defaults.cycleMonths,
    cycleStart: date,
    banked0: finite(stored.banked0, defaults.banked0, 0, 1e7),
    capacityKw: finite(stored.capacityKw, defaults.capacityKw, 0.1, 10_000),
    cuf: finite(stored.cuf, defaults.cuf, 0.01, 1),
    networkRate: finite(stored.networkRate, defaults.networkRate, 0, 1000),
    domesticShare: finite(stored.domesticShare, defaults.domesticShare, 0, 1),
    gst: finite(stored.gst, defaults.gst, 0, 1),
    systemCost: finite(stored.systemCost, defaults.systemCost, 1, 1e9),
    gridKgPerKwh: finite(stored.gridKgPerKwh, defaults.gridKgPerKwh, 0.001, 10),
    treeKgPerYear: finite(stored.treeKgPerYear, defaults.treeKgPerYear, 0.1, 10_000),
    carKgPerKm: finite(stored.carKgPerKm, defaults.carKgPerKm, 0.001, 10),
  };
}

/** The saved settings, or the defaults. `persist` is false for the demo, which never writes. */
export function loadSettings(defaults: SavingsSettings, persist = true): SavingsSettings {
  if (!persist) return defaults;
  const text = recall(SETTINGS_KEY);
  if (!text) return defaults;
  try {
    return sanitise(JSON.parse(text), defaults);
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: SavingsSettings, persist = true): void {
  if (persist) remember(SETTINGS_KEY, JSON.stringify(settings));
}

/** "TNEB slabs · bi-monthly" or "Flat rate · ₹6.50 per unit". */
export function tariffChip(settings: SavingsSettings): string {
  if (settings.tariff === "flat") return `Flat rate · ₹${settings.flatRate.toFixed(2)} per unit`;
  return `TNEB slabs · ${settings.cycleMonths === 2 ? "bi-monthly" : "monthly"}`;
}

/** The cycle after the one that starts on `start`. */
export function followingStart(start: string, months: number): string {
  return `${addMonths(start.slice(0, 7), months)}-${start.slice(8, 10)}`;
}
