/**
 * The Savings screen's figures. The inverter sees only solar, so what the home used
 * comes from the TNEB meter, written down by hand: used = solar + imported − exported.
 * Everything here is a pure function of the readings, the settings and the daily yields.
 */
import type { ClosedCycle, Reading } from "./ledger";
import { cycleFrom, cycleLabel, elapsedDays, nextCycleStart, nextLapse, stampDate, stampLabel, type Cycle, type Stamp } from "./calendar";
import { addDays, daysBetween } from "../periods";
import type { SavingsSettings } from "./settings";
import { billFor, ladder, networking, rateAt, type LadderRow, type Networking } from "./tariff";

/** Less than this and a day's usage says too little to scale up to a cycle. */
export const MIN_ELAPSED_DAYS = 0.5;

export interface CycleFigures {
  /** Days between the first and last reading. */
  elapsed: number;
  /** Length of the cycle the figures are scaled to. */
  days: number;
  solar: number;
  /** Units imported and exported since the first reading. */
  dImp: number;
  dExp: number;
  /** Used at home since the first reading. */
  usedSoFar: number;
  /** Used over the whole cycle, at this rate. */
  usage: number;
  netProjected: number;
  bankedIn: number;
  /** The balance at the last reading. */
  bankedNow: number;
  /** The balance at the end of the cycle. */
  bankedEnd: number;
  /** Units the bill is worked out on, after banked units are used. */
  billable: number;
  without: number;
  withSolar: number;
  /** The bill solar removes, before the networking charge. */
  gross: number;
  network: Networking;
  /** What is saved after the networking charge. */
  saved: number;
  /** Units of the bill solar covers. */
  offset: number;
  /** What a unit of solar is worth, after charges. */
  eff: number | null;
  cutPct: number;
}

export interface FigureInput {
  settings: SavingsSettings;
  baseline: Reading;
  latest: Reading;
  /** Solar made between the two readings. */
  solar: number;
  /** Days the cycle lasts. */
  cycleDays: number;
  bankedIn: number;
}

/** The cycle's figures, scaled from the readings so far to the whole cycle. Null while there is too little to go on. */
export function cycleFigures(input: FigureInput): CycleFigures | null {
  const { settings, baseline, latest, solar, cycleDays, bankedIn } = input;
  const elapsed = elapsedDays(baseline.at, latest.at);
  if (elapsed < MIN_ELAPSED_DAYS) return null;
  const dImp = latest.imp - baseline.imp;
  const dExp = latest.exp - baseline.exp;
  const usedSoFar = solar + dImp - dExp;
  if (!(usedSoFar > 0)) return null;
  const scale = cycleDays / elapsed;
  const usage = usedSoFar * scale;
  const netSoFar = dImp - dExp;
  const netProjected = netSoFar * scale;
  const billable = Math.max(0, netProjected - bankedIn);
  const without = billFor(usage, settings);
  const withSolar = billFor(billable, settings);
  const gross = without - withSolar;
  const network = networking(settings, cycleDays);
  const saved = gross - network.total;
  const offset = usage - billable;
  return {
    elapsed,
    days: cycleDays,
    solar,
    dImp,
    dExp,
    usedSoFar,
    usage,
    netProjected,
    bankedIn,
    bankedNow: Math.max(0, bankedIn - netSoFar),
    bankedEnd: Math.max(0, bankedIn - netProjected),
    billable,
    without,
    withSolar,
    gross,
    network,
    saved,
    offset,
    eff: offset > 0 ? saved / offset : null,
    cutPct: without > 0 ? Math.round((gross / without) * 100) : 0,
  };
}

export interface ReadingRow {
  at: Stamp;
  label: string;
  imp: number;
  exp: number;
  /** Solar made and used at home since the cycle began, null for the first reading. */
  solar: number | null;
  used: number | null;
  solarDelta: number | null;
  usedDelta: number | null;
  start: boolean;
}

export interface PastRow {
  cycle: string;
  sub: string;
  saved: number;
  network: number;
  bank: number;
  solar: number | null;
  imported: number | null;
  exported: number | null;
  selfConsumed: number | null;
  current: boolean;
  approximate: boolean;
}

export type SavingsStatus = "empty" | "baseline" | "early" | "ready";

export interface SavingsModel {
  status: SavingsStatus;
  cycle: Cycle;
  label: string;
  dayIndex: number;
  daysLeft: number;
  /** Newest first. */
  rows: ReadingRow[];
  baseline: Reading | null;
  latest: Reading | null;
  figures: CycleFigures | null;
  ladder: LadderRow[];
  insight: string | null;
  network: Networking;
  bankedIn: number;
  payback: { saved: number; pct: number; yearsLeft: number | null; perYear: number | null } | null;
  impact: { kwh: number; tonnes: number; treeYears: number; km: number } | null;
  banked: { now: number; added: number | null; end: number | null; lapse: string; daysToLapse: number; pct: number };
  past: PastRow[];
  /** The cycle the closed ones came before, for the banked units that were carried in. */
  solarFrom: string | null;
}

export interface SavingsInput {
  settings: SavingsSettings;
  /** Every reading, oldest first. */
  readings: Reading[];
  closed: ClosedCycle[];
  today: string;
  solarAt: (stamp: Stamp) => number;
  lifetimeKwh: number | null;
  /** Solar made over a year, estimated from the last 365 days. */
  yearKwh: number | null;
  /** The first day the inverter has a yield for. */
  firstYield: string | null;
}

const KM_STEP = 100;

/** Readings that belong to the cycle, oldest first. The first is the one the cycle is counted from. */
export function cycleReadings(readings: Reading[], cycle: Cycle): Reading[] {
  const from = `${cycle.start}T00:00`;
  return readings.filter((item) => item.at >= from);
}

/** Self-consumed solar for a cycle, allowing small inverter/meter rounding drift. */
function selfConsumedFor(solar: number, exported: number | null): number | null {
  if (exported === null || exported < 0) return null;
  if (solar === 0 && exported === 0) return 0;
  if (solar > 0 && exported <= solar * 1.02 + 1) return Math.max(0, solar - exported);
  return null;
}

function resolveRegisterEnd(
  explicit: number | undefined,
  startVal: number,
  nextVal: number | null,
  item: ClosedCycle,
  nextStart: string | null,
  readings: Reading[],
  pick: (r: Reading) => number,
): number | null {
  if (typeof explicit === "number" && Number.isFinite(explicit)) return explicit;
  for (let index = readings.length - 1; index >= 0; index--) {
    const candidate = readings[index];
    const value = pick(candidate);
    if (candidate.at > item.baseAt && stampDate(candidate.at) <= item.end && value >= startVal) return value;
  }
  if (
    nextVal !== null &&
    nextStart !== null &&
    (nextStart === item.end || nextStart === addDays(item.end, 1)) &&
    nextVal >= startVal
  ) {
    return nextVal;
  }
  return null;
}

/** Resolve solar, imported, exported, and self-consumed kWh for a closed cycle, falling back to contiguous readings if `impEnd`/`expEnd` predate storage. */
function closedEnergy(
  item: ClosedCycle,
  nextStart: { start: string; imp0: number; exp0: number } | null,
  readings: Reading[],
): { solar: number | null; imported: number | null; exported: number | null; selfConsumed: number | null } {
  const hasStart = item.imp0 > 0 || item.exp0 > 0;
  const solar = item.solar > 0 || hasStart ? item.solar : null;
  const impEnd = resolveRegisterEnd(item.impEnd, item.imp0, nextStart?.imp0 ?? null, item, nextStart?.start ?? null, readings, (r) => r.imp);
  const expEnd = resolveRegisterEnd(item.expEnd, item.exp0, nextStart?.exp0 ?? null, item, nextStart?.start ?? null, readings, (r) => r.exp);
  const rawImported = impEnd !== null ? impEnd - item.imp0 : null;
  const rawExported = expEnd !== null ? expEnd - item.exp0 : null;
  const realZeroBaseline =
    item.solar > 0 &&
    rawImported !== null &&
    rawExported !== null &&
    rawExported <= item.solar * 1.02 + 1 &&
    Math.abs(item.solar + rawImported - rawExported - item.used) <= 2;
  const imported = rawImported !== null && rawImported >= 0 && (hasStart || realZeroBaseline) ? rawImported : null;
  const exported =
    rawExported !== null &&
    rawExported >= 0 &&
    (hasStart || (item.solar > 0 && rawExported <= item.solar * 1.02 + 1))
      ? rawExported
      : null;
  return { solar, imported, exported, selfConsumed: selfConsumedFor(item.solar, exported) };
}

export function buildSavings(input: SavingsInput): SavingsModel {
  const { settings, today } = input;
  const cycle = cycleFrom(settings.cycleStart, settings.cycleMonths);
  const inCycle = cycleReadings(input.readings, cycle);
  const baseline = inCycle[0] ?? null;
  const latest = inCycle.length > 1 ? inCycle[inCycle.length - 1] : null;
  const dayIndex = Math.min(cycle.days, Math.max(1, daysBetween(cycle.start, today) + 1));
  const bankedIn = settings.banked0;

  const solarBase = baseline ? input.solarAt(baseline.at) : 0;
  const rows: ReadingRow[] = inCycle.map((item, index) => {
    const solar = index === 0 ? null : input.solarAt(item.at) - solarBase;
    const used = solar === null || !baseline ? null : solar + (item.imp - baseline.imp) - (item.exp - baseline.exp);
    return { at: item.at, label: stampLabel(item.at), imp: item.imp, exp: item.exp, solar, used, solarDelta: null, usedDelta: null, start: index === 0 };
  });
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1];
    const row = rows[index];
    row.solarDelta = row.solar === null ? null : row.solar - (previous.solar ?? 0);
    row.usedDelta = row.used === null ? null : row.used - (previous.used ?? 0);
  }
  rows.reverse();

  const figures = baseline && latest ? cycleFigures({ settings, baseline, latest, solar: input.solarAt(latest.at) - solarBase, cycleDays: cycle.days, bankedIn }) : null;
  const status: SavingsStatus = !baseline ? "empty" : !latest ? "baseline" : figures ? "ready" : "early";
  const network = networking(settings, cycle.days);

  let ladderRows: LadderRow[] = [];
  let insight: string | null = null;
  if (figures && settings.tariff === "slabs") {
    ladderRows = ladder(figures.usage, figures.offset, settings.slabs);
    const top = ladderRows.slice(0, 2);
    if (top.length && figures.eff !== null && figures.without > 0) {
      const units = top.reduce((sum, row) => sum + row.units, 0);
      const cost = top.reduce((sum, row) => sum + row.units * row.rate, 0);
      const typical = rateAt(figures.usage / 2, settings.slabs);
      insight = `The top ${Math.round(units).toLocaleString("en-IN")} units cost ₹${Math.round(cost).toLocaleString("en-IN")}, about ${Math.round((cost / figures.without) * 100)}% of the bill with no solar. That is why a solar unit is worth ₹${figures.eff.toFixed(2)} on average, not the ₹${typical.toFixed(2)} rate of a middle slab.`;
    }
  }

  const eff = figures?.eff ?? [...input.closed].reverse().find((item) => item.eff !== null)?.eff ?? null;
  let payback: SavingsModel["payback"] = null;
  if (eff !== null && eff > 0 && input.lifetimeKwh !== null) {
    const saved = input.lifetimeKwh * eff;
    const perYear = input.yearKwh !== null ? input.yearKwh * eff : null;
    payback = {
      saved,
      pct: Math.min(100, (saved / settings.systemCost) * 100),
      perYear,
      yearsLeft: perYear && perYear > 0 ? Math.max(0, (settings.systemCost - saved) / perYear) : null,
    };
  }

  let impact: SavingsModel["impact"] = null;
  if (input.lifetimeKwh !== null) {
    const kg = input.lifetimeKwh * settings.gridKgPerKwh;
    impact = { kwh: input.lifetimeKwh, tonnes: kg / 1000, treeYears: kg / settings.treeKgPerYear, km: Math.round(kg / settings.carKgPerKm / KM_STEP) * KM_STEP };
  }

  const lapse = nextLapse(today);
  const fyStart = `${Number(lapse.slice(0, 4)) - 1}-04-01`;
  const span = Math.max(1, daysBetween(fyStart, lapse) + 1);
  const banked = {
    now: figures ? figures.bankedNow : bankedIn,
    added: figures ? figures.dExp - figures.dImp : null,
    end: figures ? figures.bankedEnd : null,
    lapse,
    daysToLapse: Math.max(0, daysBetween(today, lapse)),
    pct: Math.min(100, Math.max(0, ((daysBetween(fyStart, today) + 1) / span) * 100)),
  };

  const past: PastRow[] = [];
  if (figures) {
    past.push({
      cycle: cycleLabel(cycle),
      sub: `Current · day ${dayIndex} of ${cycle.days}`,
      saved: figures.saved,
      network: figures.network.total,
      bank: figures.bankedEnd,
      solar: figures.solar,
      imported: figures.dImp,
      exported: figures.dExp,
      selfConsumed: selfConsumedFor(figures.solar, figures.dExp),
      current: true,
      approximate: true,
    });
  }
  for (let index = input.closed.length - 1; index >= 0; index--) {
    const item = input.closed[index];
    const nextClosed = input.closed[index + 1] ?? null;
    const nextStart = nextClosed
      ? { start: nextClosed.start, imp0: nextClosed.imp0, exp0: nextClosed.exp0 }
      : baseline
        ? { start: cycle.start, imp0: baseline.imp, exp0: baseline.exp }
        : null;
    const balance = closedEnergy(item, nextStart, input.readings);
    past.push({
      cycle: cycleLabel(item),
      sub: `${item.days} days`,
      saved: item.saved,
      network: item.network,
      bank: item.bankedOut,
      ...balance,
      current: false,
      approximate: false,
    });
  }

  return {
    status,
    cycle,
    label: cycleLabel(cycle),
    dayIndex,
    daysLeft: Math.max(0, cycle.days - dayIndex),
    rows,
    baseline,
    latest,
    figures,
    ladder: ladderRows,
    insight,
    network,
    bankedIn,
    payback,
    impact,
    banked,
    past,
    solarFrom: input.firstYield && baseline && input.firstYield > stampDate(baseline.at) ? input.firstYield : null,
  };
}

export interface ClosePreview {
  /** True when the figures come from the final readings, false when they are still a projection. */
  final: boolean;
  figures: CycleFigures;
  nextStart: string;
  closed: ClosedCycle | null;
}

/**
 * What closing the cycle would settle. With the final readings entered the cycle is
 * counted to them; without, it is the projection the page already shows.
 */
export function closePreview(input: SavingsInput, model: SavingsModel, finalReading: Reading | null): ClosePreview | null {
  if (!model.baseline) return null;
  const nextStart = nextCycleStart(model.cycle);
  if (!finalReading) {
    return model.figures ? { final: false, figures: model.figures, nextStart, closed: null } : null;
  }
  const solar = input.solarAt(finalReading.at) - input.solarAt(model.baseline.at);
  const days = Math.max(1, Math.round(elapsedDays(`${model.cycle.start}T00:00`, `${nextStart}T00:00`)));
  const figures = cycleFigures({ settings: input.settings, baseline: model.baseline, latest: finalReading, solar, cycleDays: days, bankedIn: model.bankedIn });
  if (!figures) return null;
  const closed: ClosedCycle = {
    start: model.cycle.start,
    end: model.cycle.end,
    days,
    baseAt: model.baseline.at,
    imp0: model.baseline.imp,
    exp0: model.baseline.exp,
    impEnd: finalReading.imp,
    expEnd: finalReading.exp,
    bankedIn: model.bankedIn,
    bankedOut: figures.bankedEnd,
    solar: figures.solar,
    used: figures.usedSoFar,
    gross: figures.gross,
    network: figures.network.total,
    saved: figures.saved,
    eff: figures.eff,
  };
  return { final: true, figures, nextStart, closed };
}
