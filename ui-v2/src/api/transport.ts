import type {
  ApiVersion,
  Cleaning,
  CloseCycleRequest,
  Curve,
  Day,
  DaySummary,
  FaultEvent,
  ForecastResponse,
  LiveEvent,
  MeterReading,
  Now,
  Registry,
  SavingsSummary,
  SettingsState,
  SiteSettings,
  V2LedgerData,
  V2SavingsSettings,
  ValidationError,
  Weather,
  WeatherDaysResponse,
} from "./bindings";

export interface LiveHandlers {
  event(event: LiveEvent): void;
  opened(): void;
  /** `gaveUp` when the stream will not retry by itself. */
  failed(gaveUp: boolean): void;
}

export class ApiSettingsError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errors: ValidationError[] = [],
    readonly latestState?: SettingsState,
  ) {
    super(message);
  }
}

/** Where the screens get their data. The browser asks the server directly;
 * the app asks its own core. */
export interface Transport {
  registry(): Promise<Registry>;
  now(): Promise<Now>;
  curve(): Promise<Curve>;
  weather(date: string): Promise<Weather>;
  day(date: string, points?: number): Promise<Day>;
  days(from: string, to: string): Promise<DaySummary[]>;
  /** Opens the live stream and returns what closes it. */
  openLive(handlers: LiveHandlers): () => void;
  exportUrl(date: string, refresh?: boolean): string;

  // Optional API v2 capabilities (available when backed by BrowserTransport).
  version?(): Promise<ApiVersion>;
  weatherDays?(from: string, to: string): Promise<WeatherDaysResponse>;
  forecast?(days?: number): Promise<ForecastResponse>;
  faults?(from: string, to: string): Promise<FaultEvent[]>;
  savingsSummary?(): Promise<SavingsSummary>;
  settings?(): Promise<SettingsState>;
  saveSiteSettings?(site: SiteSettings, etag: string): Promise<SettingsState>;
  saveSavingsSettings?(savings: V2SavingsSettings, etag: string): Promise<SettingsState>;
  replaceLedger?(ledger: V2LedgerData, etag: string): Promise<SettingsState>;
  addReading?(reading: MeterReading): Promise<V2LedgerData>;
  deleteReading?(at: string): Promise<V2LedgerData>;
  closeCycle?(req: CloseCycleRequest, etag: string): Promise<SettingsState>;
  addCleaning?(cleaning: Cleaning): Promise<Cleaning[]>;
  deleteCleaning?(date: string): Promise<Cleaning[]>;
  exportRangeUrl?(from: string, to: string, resolution?: "day" | "raw"): string;
}
