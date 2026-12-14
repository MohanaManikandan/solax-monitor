/**
 * The financial year, April to March, one month at a time. A month is counted
 * between its first and last instant, reading the meter registers in between by
 * straight lines from reading to reading. A month the readings do not span is left
 * empty rather than guessed.
 */
import { addMonths, monthShort } from "../month/calendar";
import { elapsedDays, financialMonths, stampMs, type Stamp } from "./calendar";
import type { Reading } from "./ledger";

export interface Registers {
  imp: number;
  exp: number;
}

/** Where the meter's registers stood at `at`, or null outside the span of the readings. */
export function registersAt(readings: Reading[], at: Stamp): Registers | null {
  if (!readings.length) return null;
  const ms = stampMs(at);
  const first = readings[0];
  const last = readings[readings.length - 1];
  if (ms < stampMs(first.at) || ms > stampMs(last.at)) return null;
  for (let index = 1; index < readings.length; index++) {
    const b = readings[index];
    if (ms <= stampMs(b.at)) {
      const a = readings[index - 1];
      const span = stampMs(b.at) - stampMs(a.at);
      const along = span > 0 ? (ms - stampMs(a.at)) / span : 1;
      return { imp: a.imp + (b.imp - a.imp) * along, exp: a.exp + (b.exp - a.exp) * along };
    }
  }
  return { imp: first.imp, exp: first.exp };
}

/** A cycle's starting point, enough to carry the banked balance through it. */
export interface CycleBase {
  baseAt: Stamp;
  imp0: number;
  exp0: number;
  bankedIn: number;
}

/** Banked units at `at`: what came in, less the net import since the cycle began. */
export function bankedAt(readings: Reading[], cycles: CycleBase[], at: Stamp): number | null {
  let base: CycleBase | null = null;
  for (const cycle of cycles) if (cycle.baseAt <= at && (!base || cycle.baseAt > base.baseAt)) base = cycle;
  const now = registersAt(readings, at);
  if (!base || !now) return null;
  return Math.max(0, base.bankedIn - (now.imp - base.imp0 - (now.exp - base.exp0)));
}

export interface MonthlyPoint {
  month: string;
  letter: string;
  name: string;
  /** Everything the home used, solar and grid together. */
  used: number | null;
  /** Solar used directly at home. */
  self: number | null;
  /** The rupees saved, at the cycle's value of a unit. */
  savings: number | null;
  /** Banked units at the month's end. */
  banked: number | null;
  /** The month is not over, or the readings stop part way through it. */
  partial: boolean;
}

export interface MonthlyInput {
  today: string;
  readings: Reading[];
  cycles: CycleBase[];
  solarAt: (stamp: Stamp) => number;
  /** What a unit of solar is worth, after charges. */
  eff: number | null;
}

export function buildMonthly(input: MonthlyInput): MonthlyPoint[] {
  const { readings } = input;
  const last = readings.length ? readings[readings.length - 1].at : null;
  return financialMonths(input.today).map((month) => {
    const point: MonthlyPoint = { month, letter: monthShort(month)[0], name: monthShort(month), used: null, self: null, savings: null, banked: null, partial: false };
    if (!last || !readings.length) return point;
    const start: Stamp = `${month}-01T00:00`;
    const full: Stamp = `${addMonths(month, 1)}-01T00:00`;
    if (start < readings[0].at || start >= last) return point;
    const end = full > last ? last : full;
    if (elapsedDays(start, end) < 1) return point;
    const a = registersAt(readings, start);
    const b = registersAt(readings, end);
    if (!a || !b) return point;
    const dImp = b.imp - a.imp;
    const dExp = b.exp - a.exp;
    const solar = input.solarAt(end) - input.solarAt(start);
    const used = solar + dImp - dExp;
    if (!(used > 0)) return point;
    point.partial = full > last;
    point.used = used;
    point.self = Math.max(0, solar - dExp);
    const offset = used - Math.max(0, dImp - dExp);
    point.savings = input.eff !== null ? Math.max(0, offset * input.eff) : null;
    point.banked = bankedAt(readings, input.cycles, end);
    return point;
  });
}
