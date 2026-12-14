import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  Cleaning,
  CloseCycleRequest,
  DaySummary,
  ForecastResponse,
  SavingsSummary,
  SettingsState,
  SiteSettings,
  V2LedgerData,
  V2SavingsSettings,
  WeatherDaysResponse,
} from "./api/bindings";
import { BrowserTransport } from "./api/browser";
import { DemoTransport } from "./api/demo";
import type { Transport } from "./api/transport";
import { HealthData } from "./health/data";
import { LEDGER_KEY, Ledger } from "./savings/ledger";
import { LifetimeSavings } from "./savings/lifetime";
import { SavingsData } from "./savings/data";
import { SettingsStore } from "./settings/store";
import { Store } from "./store";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeServerState(over: Partial<SettingsState> = {}): SettingsState {
  return {
    version: 1,
    etag: "1",
    site: {
      ratingW: 3000,
      arrayKw: 3.65,
      limitSource: null,
      commissioned: "2025-05-18",
      cleaned: null,
      snoozeUntil: null,
      lat: 12.9716,
      lon: 77.5946,
    },
    savings: {
      tariff: "slabs",
      flatRate: 6.5,
      slabs: [{ upTo: 100, rate: 0 }, { upTo: null, rate: 4.5 }],
      cycleMonths: 2,
      cycleStart: "2026-11-01",
      banked0: 0,
      capacityKw: 3.65,
      cuf: 0.21,
      networkRate: 1.59,
      domesticShare: 0.2,
      gst: 0.18,
      systemCost: 185000,
      gridKgPerKwh: 0.71,
      treeKgPerYear: 21,
      carKgPerKm: 0.12,
    },
    ledger: { readings: [], closed: [], draft: null },
    cleanings: [] as Cleaning[],
    ...over,
  };
}

function makeStubTransport(initial: SettingsState): {
  demo: DemoTransport;
  transport: Transport;
  calls: string[];
  state: { current: SettingsState };
} {
  const demo = new DemoTransport();
  const state = { current: structuredClone(initial) };
  const calls: string[] = [];
  const nextEtag = () => String(Number(state.current.etag) + 1);
  const transport: Transport = {
    registry: () => demo.registry(),
    now: () => demo.now(),
    curve: () => demo.curve(),
    weather: async (date: string) => {
      calls.push(`weather:${date}`);
      return demo.weather(date);
    },
    day: (date: string, points?: number) => demo.day(date, points),
    days: async (_from: string, _to: string): Promise<DaySummary[]> => {
      calls.push("days");
      return [];
    },
    openLive: () => () => {},
    exportUrl: (date: string) => `/api/v2/export?date=${date}`,
    weatherDays: async (from: string, to: string): Promise<WeatherDaysResponse> => {
      calls.push(`weatherDays:${from}:${to}`);
      return {
        days: [
          {
            date: to,
            missing: false,
            hours: [
              {
                valid_at: 1,
                fetched_at: 1,
                temperature_c: 28,
                apparent_temperature_c: null,
                weather_code: 1,
                is_day: true,
                shortwave_radiation_w_m2: 500,
                direct_radiation_w_m2: null,
                diffuse_radiation_w_m2: null,
                uv_index: null,
                cloud_cover_pct: 10,
                cloud_cover_low_pct: null,
                cloud_cover_mid_pct: null,
                cloud_cover_high_pct: null,
                relative_humidity_pct: null,
                dew_point_c: null,
                wind_speed_kmh: null,
                wind_direction_deg: null,
                wind_gusts_kmh: null,
                precipitation_mm: 0,
                precipitation_probability_pct: 0,
              },
            ],
          },
        ],
      };
    },
    forecast: async (days = 7): Promise<ForecastResponse> => {
      calls.push(`forecast:${days}`);
      return { fetched_at: 1, days: [] };
    },
    savingsSummary: async (): Promise<SavingsSummary> => {
      calls.push("savingsSummary");
      return {
        lifetime_saved_inr: 31500,
        effective_rate_inr_per_kwh: 7.5,
        basis: "current_cycle",
        as_of: 1_763_200_000,
      };
    },
    settings: async () => {
      calls.push("getSettings");
      return structuredClone(state.current);
    },
    saveSiteSettings: async (site: SiteSettings, etag: string) => {
      calls.push(`putSite:${etag}`);
      state.current = { ...state.current, etag: nextEtag(), site };
      return structuredClone(state.current);
    },
    saveSavingsSettings: async (savings: V2SavingsSettings, etag: string) => {
      calls.push(`putSavings:${etag}`);
      state.current = { ...state.current, etag: nextEtag(), savings };
      return structuredClone(state.current);
    },
    replaceLedger: async (ledger: V2LedgerData, etag: string) => {
      calls.push(`putLedger:${etag}`);
      state.current = { ...state.current, etag: nextEtag(), ledger };
      return structuredClone(state.current);
    },
    addReading: async (reading) => {
      calls.push(`addReading:${reading.at}`);
      const readings = [...state.current.ledger.readings, reading].sort((a, b) => a.at.localeCompare(b.at));
      state.current = { ...state.current, etag: nextEtag(), ledger: { ...state.current.ledger, readings } };
      return structuredClone(state.current.ledger);
    },
    deleteReading: async (at) => {
      calls.push(`deleteReading:${at}`);
      const readings = state.current.ledger.readings.filter((r) => r.at !== at);
      state.current = { ...state.current, etag: nextEtag(), ledger: { ...state.current.ledger, readings } };
      return structuredClone(state.current.ledger);
    },
    closeCycle: async (req: CloseCycleRequest, etag: string) => {
      calls.push(`closeCycle:${etag}`);
      const readings = [...state.current.ledger.readings, req.final, ...(req.next ? [req.next] : [])].sort((a, b) => a.at.localeCompare(b.at));
      const closed = [...state.current.ledger.closed, req.closed];
      state.current = {
        ...state.current,
        etag: nextEtag(),
        savings: {
          ...state.current.savings,
          cycleStart: req.nextCycleStart ?? state.current.savings.cycleStart,
          banked0: req.nextBanked0 ?? state.current.savings.banked0,
        },
        ledger: { readings, closed, draft: null },
      };
      return structuredClone(state.current);
    },
  };
  return { demo, transport, calls, state };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", makeMemoryStorage());
  vi.stubGlobal("document", { documentElement: { dataset: {} }, document: {} });
  vi.stubGlobal("window", { dispatchEvent: () => {}, matchMedia: () => ({ matches: false }) });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("Ledger.connect migrates localStorage readings once and persists mutations to server", async () => {
  localStorage.setItem(
    LEDGER_KEY,
    JSON.stringify({
      readings: [{ at: "2026-11-01T08:00", imp: 100, exp: 50 }],
      closed: [],
      draft: null,
    }),
  );

  const serverInit = makeServerState();
  const { transport, calls, state } = makeStubTransport(serverInit);
  const registry = await transport.registry();
  const store = new Store(transport, registry);
  const settings = new SettingsStore(store, true, transport, serverInit, false);

  const ledger = await Ledger.connect(true, transport, serverInit, settings);
  expect(calls).toContain("putLedger:1");
  expect(ledger.data.readings).toHaveLength(1);
  expect(settings.etag).toBe("2");

  // Adding a reading persists via POST /ledger/readings and refreshes ETag.
  const err = await ledger.add({ at: "2026-11-10T08:00", imp: 120, exp: 70 });
  expect(err).toBeNull();
  expect(calls).toContain("addReading:2026-11-10T08:00");
  expect(calls).toContain("getSettings");
  expect(settings.etag).toBe("3");
  expect(state.current.ledger.readings).toHaveLength(2);

  // Closing cycle calls POST /ledger/cycles atomically and updates SettingsStore cycleStart/banked0.
  const closeErr = await ledger.commitClose(
    {
      start: "2026-11-01",
      end: "2026-12-31",
      days: 61,
      baseAt: "2026-11-01T08:00",
      imp0: 100,
      exp0: 50,
      bankedIn: 0,
      bankedOut: 15,
      solar: 200,
      used: 180,
      gross: 1200,
      network: 100,
      saved: 1100,
      eff: 6.1,
    },
    { at: "2026-12-31T23:55", imp: 150, exp: 110 },
    { at: "2027-01-01T00:00", imp: 150, exp: 110 },
    "2027-01-01",
    15,
  );
  expect(closeErr).toBeNull();
  expect(calls).toContain("closeCycle:3");
  expect(settings.savings.cycleStart).toBe("2027-01-01");
  expect(settings.savings.banked0).toBe(15);
  expect(settings.etag).toBe("4");
});

test("SettingsStore saves changed sections cleanly and HealthData / LifetimeSavings use v2 endpoints", async () => {
  const serverInit = makeServerState();
  const { transport, calls } = makeStubTransport(serverInit);
  const registry = await transport.registry();
  const store = new Store(transport, registry);
  const settings = new SettingsStore(store, true, transport, serverInit, false);

  const err = await settings.commit({
    app: { ...settings.app, commissioned: "2025-06-01" },
    savings: { ...settings.savings, flatRate: 7.0, tariff: "flat" },
  });
  expect(err).toBeNull();
  expect(calls).toEqual(["putSite:1", "putSavings:2"]);
  expect(settings.etag).toBe("3");

  // HealthData uses bulk weatherDays + forecast instead of 37 per-day weather() calls.
  const health = new HealthData(transport);
  const h = await health.load("2026-11-15");
  expect(calls.some((c) => c.startsWith("weatherDays:"))).toBe(true);
  expect(calls).toContain("forecast:7");
  expect(calls.some((c) => c.startsWith("weather:"))).toBe(false);
  expect(h.weather.get("2026-11-15")?.hours).toHaveLength(1);

  // LifetimeSavings uses GET /api/v2/savings/summary without loading /days.
  const ledger = new Ledger({ readings: [], closed: [], draft: null }, true, transport, settings);
  const life = new LifetimeSavings(store, new SavingsData(transport), settings, ledger, false, true);
  store.now = await transport.now();
  await life.refresh();
  expect(life.value).toBe(31500);
  expect(calls).toContain("savingsSummary");
});

test("BrowserTransport sends /api/v2 requests with If-Match and parses 412/422 errors", async () => {
  const requests: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    requests.push({ url, method, headers, body: init?.body ? String(init.body) : undefined });

    if (url.endsWith("/settings/site")) {
      return new Response(JSON.stringify(makeServerState({ etag: "9" })), { status: 412 });
    }
    if (url.endsWith("/ledger/readings")) {
      return new Response(JSON.stringify({ errors: [{ field: "imp", message: "Too low." }] }), { status: 422 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });

  const api = new BrowserTransport();
  expect(api.exportRangeUrl("2026-11-01", "2026-11-30")).toBe(
    "/api/v2/export?from=2026-11-01&to=2026-11-30&format=csv&resolution=day",
  );

  await expect(api.saveSiteSettings(makeServerState().site, "1")).rejects.toMatchObject({
    status: 412,
    latestState: expect.objectContaining({ etag: "9" }),
  });
  expect(requests[0].url).toBe("/api/v2/settings/site");
  expect(requests[0].headers.get("if-match")).toBe("\"1\"");

  await expect(api.addReading({ at: "2026-11-10T08:00", imp: 10, exp: 5 })).rejects.toMatchObject({
    status: 422,
    message: "Too low.",
  });
});
