import type {
  ApiVersion,
  Cleaning,
  CloseCycleRequest,
  Curve,
  FaultEvent,
  ForecastResponse,
  LiveEvent,
  MeterReading,
  SavingsSummary,
  SettingsState,
  SiteSettings,
  V2Day,
  V2DaySummary,
  V2LedgerData,
  V2Now,
  V2Registry,
  V2SavingsSettings,
  ValidationErrors,
  Weather,
  WeatherDaysResponse,
} from "./bindings";
import { ApiSettingsError, type LiveHandlers, type Transport } from "./transport";

/** The browser's way in: the page's own origin, signed in by its cookie. */
export class BrowserTransport implements Transport {
  constructor(private readonly base = "/api/v2") {}

  private async get<Body>(path: string): Promise<Body> {
    const response = await fetch(this.base + path, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    return (await response.json()) as Body;
  }

  private async write<Body>(
    method: "POST" | "PUT" | "DELETE",
    path: string,
    payload?: unknown,
    etag?: string,
  ): Promise<Body> {
    const headers: Record<string, string> = {};
    if (payload !== undefined) headers["content-type"] = "application/json";
    if (etag !== undefined) headers["if-match"] = `"${etag}"`;
    const response = await fetch(this.base + path, {
      method,
      credentials: "same-origin",
      headers,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    if (response.ok) return (await response.json()) as Body;

    const text = await response.text().catch(() => "");
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (response.status === 412 && parsed && typeof parsed === "object" && "etag" in parsed) {
      throw new ApiSettingsError(412, "Settings changed elsewhere; reloaded latest values.", [], parsed as SettingsState);
    }
    if (response.status === 422 && parsed && typeof parsed === "object" && "errors" in parsed) {
      const errs = (parsed as ValidationErrors).errors ?? [];
      const first = errs[0]?.message ?? "Validation failed.";
      throw new ApiSettingsError(422, first, errs);
    }
    throw new ApiSettingsError(response.status, text || `${path} answered ${response.status}`);
  }

  version() { return this.get<ApiVersion>("/version"); }
  registry() { return this.get<V2Registry>("/registry"); }
  now() { return this.get<V2Now>("/now"); }
  curve() { return this.get<Curve>("/curve"); }
  weather(date: string) { return this.get<Weather>("/weather?" + new URLSearchParams({ date })); }

  day(date: string, points?: number) {
    const query = new URLSearchParams({ date });
    if (points !== undefined) query.set("points", String(points));
    return this.get<V2Day>("/day?" + query);
  }

  days(from: string, to: string) {
    return this.get<V2DaySummary[]>("/days?" + new URLSearchParams({ from, to }));
  }

  weatherDays(from: string, to: string) {
    return this.get<WeatherDaysResponse>("/weather/days?" + new URLSearchParams({ from, to }));
  }

  forecast(days = 7) {
    return this.get<ForecastResponse>("/forecast?" + new URLSearchParams({ days: String(days) }));
  }

  faults(from: string, to: string) {
    return this.get<FaultEvent[]>("/faults?" + new URLSearchParams({ from, to }));
  }

  savingsSummary() {
    return this.get<SavingsSummary>("/savings/summary");
  }

  settings() {
    return this.get<SettingsState>("/settings");
  }

  saveSiteSettings(site: SiteSettings, etag: string) {
    return this.write<SettingsState>("PUT", "/settings/site", site, etag);
  }

  saveSavingsSettings(savings: V2SavingsSettings, etag: string) {
    return this.write<SettingsState>("PUT", "/settings/savings", savings, etag);
  }

  replaceLedger(ledger: V2LedgerData, etag: string) {
    return this.write<SettingsState>("PUT", "/ledger", ledger, etag);
  }

  addReading(reading: MeterReading) {
    return this.write<V2LedgerData>("POST", "/ledger/readings", reading);
  }

  deleteReading(at: string) {
    return this.write<V2LedgerData>("DELETE", `/ledger/readings/${encodeURIComponent(at)}`);
  }

  closeCycle(req: CloseCycleRequest, etag: string) {
    return this.write<SettingsState>("POST", "/ledger/cycles", req, etag);
  }

  addCleaning(cleaning: Cleaning) {
    return this.write<Cleaning[]>("POST", "/cleanings", cleaning);
  }

  deleteCleaning(date: string) {
    return this.write<Cleaning[]>("DELETE", `/cleanings/${encodeURIComponent(date)}`);
  }

  openLive(handlers: LiveHandlers): () => void {
    const source = new EventSource(this.base + "/live", { withCredentials: true });
    source.onmessage = (message) => handlers.event(JSON.parse(message.data) as LiveEvent);
    source.onopen = () => handlers.opened();
    source.onerror = () => handlers.failed(source.readyState === EventSource.CLOSED);
    return () => source.close();
  }

  exportUrl(date: string, _refresh?: boolean) {
    return this.base + "/export?" + new URLSearchParams({ date });
  }

  exportRangeUrl(from: string, to: string, resolution: "day" | "raw" = "day") {
    return this.base + "/export?" + new URLSearchParams({ from, to, format: "csv", resolution });
  }
}
