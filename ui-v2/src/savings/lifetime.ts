/**
 * What the Home card's "Savings, estimated" needs: the same figures the Savings screen builds,
 * without opening it. The value is the inverter's lifetime kWh times the rupees one solar unit is
 * worth on average (from the current cycle, or the last closed one).
 */
import type { DaySummary } from "../api/bindings";
import { clock24 } from "../format";
import { addDays } from "../periods";
import type { SettingsStore } from "../settings/store";
import type { Store } from "../store";
import { financialYearStart } from "./calendar";
import { SavingsData } from "./data";
import { demoLedger } from "./demo";
import type { Ledger } from "./ledger";
import { buildSavings, type SavingsInput } from "./model";
import { firstYieldDate, makeSolarAt } from "./solar";
import type { SavingsSettings } from "./settings";

/** The first day of rows the Savings figures need. */
export function savingsFrom(today: string, ledger: Ledger, settings: SavingsSettings): string {
  const first = ledger.data.readings[0]?.at.slice(0, 10);
  const candidates = [`${financialYearStart(today)}-01`, settings.cycleStart, addDays(today, -364)];
  if (first) candidates.push(first);
  return candidates.sort()[0];
}

/** Everything `buildSavings` takes, from the loaded days with today's live row laid over them. */
export function savingsInput(store: Store, settings: SavingsSettings, ledger: Ledger, rows: DaySummary[]): SavingsInput {
  const now = store.now?.today;
  const all = now ? [...rows.filter((item) => item.date !== now.date), now] : rows;
  const [h, m] = clock24(Date.now() / 1000, store.cfg.timezone).split(":").map(Number);
  const lastYear = all.filter((item) => item.date > addDays(store.today, -365) && typeof item.yield_kwh === "number");
  const yearKwh = lastYear.length >= 30 ? (lastYear.reduce((sum, item) => sum + (item.yield_kwh as number), 0) / lastYear.length) * 365 : null;
  return {
    settings,
    readings: ledger.data.readings,
    closed: ledger.data.closed,
    today: store.today,
    solarAt: makeSolarAt(all, store.today, h + m / 60),
    lifetimeKwh: now?.lifetime_kwh ?? null,
    yearKwh,
    firstYield: firstYieldDate(all),
  };
}

/** Rounded the way an estimate should read: to the nearest 100 rupees once it is in the thousands. */
export function roundedRupees(value: number): number {
  return value >= 1000 ? Math.round(value / 100) * 100 : Math.round(value);
}

export class LifetimeSavings {
  /** Lifetime savings in rupees, or null until it can be told. */
  value: number | null = null;
  private rows: DaySummary[] = [];
  private loadedKey = "";
  private sequence = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: Store,
    private readonly data: SavingsData,
    private readonly shared: SettingsStore,
    private readonly ledger: Ledger,
    private readonly demo: boolean,
    private readonly useSummaryEndpoint = false,
  ) {
    ledger.subscribe(() => (this.useSummaryEndpoint ? void this.refresh() : this.recompute()));
    shared.subscribe(() => void this.refresh());
  }

  subscribe(listener: () => void): void {
    this.listeners.add(listener);
  }

  /** Uses server `/api/v2/savings/summary` when supported, or computes locally from daily rows. */
  async refresh(): Promise<void> {
    const store = this.store;
    if (!store.now?.reading) return;
    if (this.useSummaryEndpoint && store.transport.savingsSummary) {
      const mine = ++this.sequence;
      try {
        const summary = await store.transport.savingsSummary();
        if (mine !== this.sequence) return;
        const next = summary.lifetime_saved_inr ?? null;
        if (next !== this.value) {
          this.value = next;
          for (const listener of this.listeners) listener();
        }
        return;
      } catch (failure) {
        console.error("loading savings summary failed", failure);
      }
    }
    const from = savingsFrom(store.today, this.ledger, this.shared.savings);
    const key = `${from}|${store.today}`;
    if (key !== this.loadedKey) {
      const mine = ++this.sequence;
      try {
        const rows = await this.data.rows(from, store.today);
        if (mine !== this.sequence) return;
        this.rows = rows;
        this.loadedKey = key;
        if (this.demo && this.ledger.data.readings.length === 0) {
          const sample = demoLedger(rows, this.shared.savings, store.today);
          void this.shared.patchSavings({ banked0: sample.banked0 }, false);
          this.ledger.data = sample.data;
        }
      } catch (failure) {
        console.error("loading the daily yields for lifetime savings failed", failure);
        return;
      }
    }
    this.recompute();
  }

  /** Cheap: the figures from what is already loaded. */
  recompute(): void {
    if (!this.loadedKey) return;
    const input = savingsInput(this.store, this.shared.savings, this.ledger, this.rows);
    const next = buildSavings(input).payback?.saved ?? null;
    if (next === this.value) return;
    this.value = next;
    for (const listener of this.listeners) listener();
  }
}
