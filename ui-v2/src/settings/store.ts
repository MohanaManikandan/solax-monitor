/**
 * The one place the screens read settings from. Hydrates site & savings settings
 * from `/api/v2/settings` on live connections while keeping browser-local UI display
 * preferences (`theme`, `hour24`) in `localStorage`.
 */
import type { SettingsState, SiteSettings, V2SavingsSettings } from "../api/bindings";
import { ApiSettingsError, type Transport } from "../api/transport";
import { setTwelveHour } from "../format";
import { applyTheme } from "../lib/theme";
import { defaultSettings, loadSettings, sanitise, saveSettings, type SavingsSettings } from "../savings/settings";
import type { Store } from "../store";
import { loadApp, saveApp, type AppSettings } from "./app";
import type { Base } from "./form";

function toSiteSettings(app: AppSettings): SiteSettings {
  return {
    ratingW: app.ratingW,
    arrayKw: app.arrayKw,
    limitSource: app.limitSource,
    commissioned: app.commissioned,
    cleaned: app.cleaned,
    snoozeUntil: app.snoozeUntil,
    lat: app.lat,
    lon: app.lon,
  };
}

function toV2Savings(s: SavingsSettings): V2SavingsSettings {
  return {
    tariff: s.tariff,
    flatRate: s.flatRate,
    slabs: s.slabs,
    cycleMonths: s.cycleMonths,
    cycleStart: s.cycleStart,
    banked0: s.banked0,
    capacityKw: s.capacityKw,
    cuf: s.cuf,
    networkRate: s.networkRate,
    domesticShare: s.domesticShare,
    gst: s.gst,
    systemCost: s.systemCost,
    gridKgPerKwh: s.gridKgPerKwh,
    treeKgPerYear: s.treeKgPerYear,
    carKgPerKm: s.carKgPerKm,
  };
}

function siteChanged(a: AppSettings, b: AppSettings): boolean {
  return JSON.stringify(toSiteSettings(a)) !== JSON.stringify(toSiteSettings(b));
}

function savingsChanged(a: SavingsSettings, b: SavingsSettings): boolean {
  return JSON.stringify(toV2Savings(a)) !== JSON.stringify(toV2Savings(b));
}

export class SettingsStore {
  readonly base: Base;
  app: AppSettings;
  savings: SavingsSettings;
  etag: string;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: Store,
    readonly persist: boolean,
    private readonly transport?: Transport,
    initialServer?: SettingsState | null,
    readonly readOnly = false,
  ) {
    const cfg = store.cfg;
    this.base = { ratingW: cfg.ratingW, limitW: cfg.limitW, kwp: cfg.kwp, co2KgPerKwh: cfg.co2KgPerKwh };
    const defaults = defaultSettings({ kwp: cfg.kwp, co2KgPerKwh: cfg.co2KgPerKwh, today: store.today });
    const localApp = loadApp(persist);
    this.etag = initialServer?.etag ?? "1";
    if (initialServer) {
      this.app = {
        ...localApp,
        ...initialServer.site,
        limitSource: initialServer.site.limitSource ?? null,
      };
      this.savings = sanitise(initialServer.savings, defaults);
    } else {
      this.savings = loadSettings(defaults, persist);
      this.app = localApp;
    }
    this.apply();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  syncFromServerState(state: SettingsState): void {
    const defaults = defaultSettings({ kwp: this.base.kwp, co2KgPerKwh: this.base.co2KgPerKwh, today: this.store.today });
    this.etag = state.etag;
    this.app = {
      ...this.app,
      ...state.site,
      limitSource: state.site.limitSource ?? null,
    };
    this.savings = sanitise(state.savings, defaults);
    saveApp(this.app, this.persist);
    saveSettings(this.savings, this.persist);
    this.apply();
    for (const listener of this.listeners) listener();
  }

  async refresh(): Promise<void> {
    if (!this.transport?.settings) return;
    try {
      const state = await this.transport.settings();
      this.syncFromServerState(state);
    } catch (err) {
      console.error("refreshing settings state failed", err);
    }
  }

  /** Saves new records (to the server when connected) and lets every screen know. */
  async commit(next: { app: AppSettings; savings: SavingsSettings }): Promise<string | null> {
    if (this.persist && this.transport?.saveSiteSettings && this.transport?.saveSavingsSettings) {
      if (this.readOnly) return "Server is in read-only mode.";
      const needSite = siteChanged(this.app, next.app);
      const needSavings = savingsChanged(this.savings, next.savings);
      if (needSite || needSavings) {
        try {
          let latest: SettingsState | null = null;
          let etag = this.etag;
          if (needSite) {
            latest = await this.transport.saveSiteSettings(toSiteSettings(next.app), etag);
            etag = latest.etag;
          }
          if (needSavings) {
            latest = await this.transport.saveSavingsSettings(toV2Savings(next.savings), etag);
          }
          if (latest) {
            this.app = { ...next.app };
            this.syncFromServerState(latest);
            return null;
          }
        } catch (err) {
          if (err instanceof ApiSettingsError && err.status === 412 && err.latestState) {
            this.syncFromServerState(err.latestState);
          }
          return err instanceof Error ? err.message : String(err);
        }
      }
    }

    this.app = next.app;
    this.savings = next.savings;
    saveApp(this.app, this.persist);
    saveSettings(this.savings, this.persist);
    this.apply();
    for (const listener of this.listeners) listener();
    return null;
  }

  /** Savings changing its own settings: closing a cycle moves the start and the banked units. */
  async patchSavings(patch: Partial<SavingsSettings>, persist = this.persist): Promise<string | null> {
    const next = { ...this.savings, ...patch };
    if (persist && this.transport?.saveSavingsSettings) {
      if (this.readOnly) return "Server is in read-only mode.";
      try {
        const latest = await this.transport.saveSavingsSettings(toV2Savings(next), this.etag);
        this.syncFromServerState(latest);
        return null;
      } catch (err) {
        if (err instanceof ApiSettingsError && err.status === 412 && err.latestState) {
          this.syncFromServerState(err.latestState);
        }
        return err instanceof Error ? err.message : String(err);
      }
    }
    this.savings = next;
    saveSettings(this.savings, persist);
    this.apply();
    for (const listener of this.listeners) listener();
    return null;
  }

  /** True when changes persist to `/api/v2/settings` on the server. */
  get hasServerSync(): boolean {
    return Boolean(this.persist && this.transport?.saveSiteSettings);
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
