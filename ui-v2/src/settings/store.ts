/**
 * The one place the screens read settings from. It holds the two stored records, applies
 * them to the page (limit line, array size, emission factor, theme, clock) and tells the
 * views when they change. The demo build keeps edits in memory and never writes storage.
 */
import { setTwelveHour } from "../format";
import { applyTheme } from "../lib/theme";
import { defaultSettings, loadSettings, saveSettings, type SavingsSettings } from "../savings/settings";
import type { Store } from "../store";
import { loadApp, saveApp, type AppSettings } from "./app";
import type { Base } from "./form";

export class SettingsStore {
  readonly base: Base;
  app: AppSettings;
  savings: SavingsSettings;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: Store, readonly persist: boolean) {
    const cfg = store.cfg;
    this.base = { ratingW: cfg.ratingW, limitW: cfg.limitW, kwp: cfg.kwp, co2KgPerKwh: cfg.co2KgPerKwh };
    this.savings = loadSettings(defaultSettings({ kwp: cfg.kwp, co2KgPerKwh: cfg.co2KgPerKwh, today: store.today }), persist);
    this.app = loadApp(persist);
    this.apply();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Saves new records and lets every screen know. */
  commit(next: { app: AppSettings; savings: SavingsSettings }): void {
    this.app = next.app;
    this.savings = next.savings;
    saveApp(this.app, this.persist);
    saveSettings(this.savings, this.persist);
    this.apply();
    for (const listener of this.listeners) listener();
  }

  /** Savings changing its own settings: closing a cycle moves the start and the banked units. */
  patchSavings(patch: Partial<SavingsSettings>, persist = this.persist): void {
    this.savings = { ...this.savings, ...patch };
    saveSettings(this.savings, persist);
    this.apply();
    for (const listener of this.listeners) listener();
  }

  /** The array size in effect, in kWp. */
  get arrayKw(): number {
    return this.app.arrayKw ?? this.base.kwp;
  }

  private apply(): void {
    const cfg = this.store.cfg;
    cfg.ratingW = this.app.ratingW ?? this.base.ratingW;
    cfg.kwp = this.arrayKw;
    cfg.limitW = this.app.limitSource === "array" ? Math.round(this.arrayKw * 1000) : this.app.limitSource === "rating" ? cfg.ratingW : this.base.limitW;
    cfg.co2KgPerKwh = this.savings.gridKgPerKwh;
    setTwelveHour(!this.app.hour24);
    applyTheme(this.app.theme);
    this.store.revision += 1;
    this.store.emit();
  }
}
