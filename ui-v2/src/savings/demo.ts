/**
 * Sample meter readings for the demo build, which has no browser storage to fill and
 * no one to type them. Built from the demo's daily yields: a home that uses a little
 * less than the panels make, with a bill of nothing but the networking charge.
 * Never written to storage, and never used outside the demo.
 */
import type { DaySummary } from "../api/bindings";
import { addDays } from "../periods";
import { cycleFrom, cycleStartFor, financialYearStart, makeStamp, nextCycleStart } from "./calendar";
import type { ClosedCycle, LedgerData, Reading } from "./ledger";
import { cycleFigures } from "./model";
import { makeSolarAt } from "./solar";
import type { SavingsSettings } from "./settings";

/** A repeatable wobble between 0 and 1 for a date. */
function wobble(date: string): number {
  let h = 2166136261;
  for (let i = 0; i < date.length; i++) h = Math.imul(h ^ date.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

export interface DemoLedger {
  data: LedgerData;
  /** Units banked when the current cycle began. */
  banked0: number;
}

export function demoLedger(rows: DaySummary[], settings: SavingsSettings, today: string): DemoLedger {
  const yields = new Map(rows.filter((row) => typeof row.yield_kwh === "number").map((row) => [row.date, row.yield_kwh as number]));
  const fyStart = `${financialYearStart(today)}-01`;
  const first = cycleStartFor(fyStart, settings.cycleStart, settings.cycleMonths);
  const dates = [...yields.keys()].sort();
  const earliest = dates[0];
  const begin = earliest && earliest > first ? earliest : first;
  const mean = dates.reduce((sum, date) => sum + (yields.get(date) ?? 0), 0) / Math.max(1, dates.length);

  // Daily registers at midnight: the meter's counts at the start of each day.
  const midnight = new Map<string, { imp: number; exp: number }>();
  let imp = 5000;
  let exp = 3000;
  for (let date = begin; date < today; date = addDays(date, 1)) {
    midnight.set(date, { imp, exp });
    const solar = yields.get(date) ?? 0;
    const used = mean * (0.9 + 0.1 * wobble(date));
    const self = Math.min(used, solar * 0.58);
    exp += solar - self;
    imp += Math.max(0, used - self);
  }
  midnight.set(today, { imp, exp });

  const at = (date: string, hour: number): Reading => {
    const day = midnight.get(date) ?? midnight.get(today)!;
    const next = midnight.get(addDays(date, 1)) ?? day;
    const along = hour / 24;
    return { at: makeStamp(date, hour), imp: round1(day.imp + (next.imp - day.imp) * along), exp: round1(day.exp + (next.exp - day.exp) * along) };
  };

  const solarAt = makeSolarAt(rows, today, 12);
  const readings: Reading[] = [];
  const closed: ClosedCycle[] = [];
  let bankedIn = 0;
  let start = cycleStartFor(first, settings.cycleStart, settings.cycleMonths);
  // The first cycle starts before the readings do, so its figures begin at the first reading.
  while (start <= settings.cycleStart) {
    const cycle = cycleFrom(start, settings.cycleMonths);
    const isCurrent = start === settings.cycleStart;
    const startDate = start < begin ? begin : start;
    const baseline = at(startDate, 0);
    readings.push(baseline);
    for (let date = addDays(startDate, 10); date < cycle.end && date < today; date = addDays(date, 10)) readings.push(at(date, 8));
    if (isCurrent) break;
    const final = at(cycle.end, 8);
    readings.push(final);
    const figures = cycleFigures({ settings, baseline, latest: final, solar: solarAt(final.at) - solarAt(baseline.at), cycleDays: cycle.days, bankedIn });
    const nextStart = nextCycleStart(cycle);
    if (figures) {
      closed.push({
        start: cycle.start, end: cycle.end, days: cycle.days, baseAt: baseline.at, imp0: baseline.imp, exp0: baseline.exp,
        impEnd: final.imp, expEnd: final.exp, bankedIn,
        bankedOut: Math.round(figures.bankedEnd), solar: figures.solar, used: figures.usedSoFar, gross: figures.gross,
        network: figures.network.total, saved: figures.saved, eff: figures.eff,
      });
      bankedIn = Math.round(figures.bankedEnd);
    }
    start = nextStart;
  }
  readings.sort((a, b) => (a.at < b.at ? -1 : 1));
  // Keep only readings that go forward in time and in both registers.
  const clean = readings.filter((item, index) => index === 0 || (item.at > readings[index - 1].at && item.imp >= readings[index - 1].imp && item.exp >= readings[index - 1].exp));
  return { data: { readings: clean, closed, draft: null }, banked0: bankedIn };
}

const round1 = (value: number) => Math.round(value);
