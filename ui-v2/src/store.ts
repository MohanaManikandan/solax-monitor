import type { Day, LiveEvent, Metric, Now, Reading, Registry, Weather } from "./api/bindings";
import type { Transport } from "./api/transport";
import { localDate } from "./format";
import { addDays } from "./periods";

export type Listener = () => void;

/** The typical power by time of day: seconds after local midnight, and watts. */
export interface Profile {
  offsets: number[];
  watts: number[];
}

export interface DaySeries {
  from: number;
  ts: number[];
  values: Array<number | null>;
}

/**
 * The median power at each time of day across several days. A slot needs
 * readings from at least `minDays` of them, so one odd day never draws a
 * typical curve alone.
 */
export function medianProfile(days: DaySeries[], bucketSeconds = 300, minDays = 3): Profile | null {
  const slots = Math.ceil(86_400 / bucketSeconds);
  const perDay = days.map((day) => {
    const sums = new Array<number>(slots).fill(0);
    const counts = new Array<number>(slots).fill(0);
    day.ts.forEach((stamp, index) => {
      const value = day.values[index];
      if (value === null || value === undefined) return;
      const slot = Math.floor((stamp - day.from) / bucketSeconds);
      if (slot < 0 || slot >= slots) return;
      sums[slot] += value;
      counts[slot] += 1;
    });
    return sums.map((sum, slot) => (counts[slot] ? sum / counts[slot] : null));
  });
  const offsets: number[] = [];
  const watts: number[] = [];
  for (let slot = 0; slot < slots; slot++) {
    const values = perDay.map((day) => day[slot]).filter((value): value is number => value !== null).sort((a, b) => a - b);
    if (values.length < minDays) continue;
    const middle = values.length >> 1;
    offsets.push(slot * bucketSeconds + bucketSeconds / 2);
    watts.push(values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2);
  }
  return offsets.length ? { offsets, watts } : null;
}

/** What the registry says about this installation, resolved once. */
export interface Config {
  hero: Metric;
  output: Metric;
  dailyYield: Metric;
  lifetime: Metric | null;
  runMode: Metric | null;
  countdown: Metric | null;
  byKey: Map<string, Metric>;
  timezone: string;
  limitW: number;
  ratingW: number;
  kwp: number;
  intervalSeconds: number;
  co2KgPerKwh: number;
}

export function configFrom(registry: Registry): Config {
  const byKey = new Map(registry.metrics.map((metric) => [metric.key, metric]));
  const need = (key: string): Metric => {
    const metric = byKey.get(key);
    if (!metric) throw new Error(`the registry names ${key}, which it does not list`);
    return metric;
  };
  const optional = (key: string | null | undefined): Metric | null => (key ? byKey.get(key) ?? null : null);
  const hero = need(registry.roles.hero);
  const site = registry.site;
  return {
    hero,
    output: optional(registry.roles.output) ?? hero,
    dailyYield: need(registry.roles.daily_yield),
    lifetime: optional(registry.roles.lifetime_yield),
    runMode: optional(registry.roles.run_mode),
    countdown: optional(registry.roles.grid_countdown),
    byKey,
    timezone: site.timezone,
    ratingW: Math.round(site.rating_kw * 1000),
    // An older server sends no limit; the rating stands in for it.
    limitW: Math.round((site.max_output_kw || site.rating_kw) * 1000),
    kwp: site.panel_kwp || site.rating_kw,
    intervalSeconds: site.poll_interval_seconds,
    co2KgPerKwh: site.co2_kg_per_kwh,
  };
}

/** The numeric value of a reading's metric, or null. */
export function valueOf(reading: Reading | null | undefined, key: string): number | null {
  const value = reading?.values[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Adds a live reading to a day's columns. Says whether it was new. */
export function appendReading(day: Day, reading: Reading): boolean {
  const last = day.ts.length ? day.ts[day.ts.length - 1] : null;
  if (last !== null && reading.ts <= last) return false;
  day.ts.push(reading.ts);
  for (const [key, column] of Object.entries(day.series)) if (column) column.push(valueOf(reading, key));
  day.count += 1;
  return true;
}

export type Link = "connecting" | "live" | "troubled";

/** Everything that changes during a visit. Views read it and repaint when told. */
export class Store {
  readonly cfg: Config;
  now: Now | null = null;
  today: string;
  selected: string;
  day: Day | null = null;
  dayError: string | null = null;
  loadingDay = true;
  weather: Weather | null = null;
  median: Profile | null = null;
  sleeping = false;
  resumesAt: number | null = null;
  link: Link = "connecting";
  lastReadingMs = 0;
  /** Counts changes to Settings, so screens that hold their own picture of the data repaint. */
  revision = 0;
  private readonly listeners = new Set<Listener>();
  private sequence = 0;
  private readonly medians = new Map<string, Profile | null>();
  private closeLive: (() => void) | null = null;

  constructor(readonly transport: Transport, readonly registry: Registry, private readonly points = 900) {
    this.cfg = configFrom(registry);
    this.today = localDate(Date.now() / 1000, this.cfg.timezone);
    this.selected = this.today;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(): void {
    for (const listener of this.listeners) listener();
  }

  isToday(): boolean {
    return this.selected === this.today;
  }

  /** The earliest day with readings, or today. */
  earliestDate(): string {
    const earliest = this.now?.earliest;
    return earliest ? localDate(earliest, this.cfg.timezone) : this.today;
  }

  async boot(): Promise<void> {
    const now = await this.transport.now();
    // The server's day wins over the device clock the page started from.
    this.today = now.today.date;
    this.selected = this.today;
    this.now = now;
    if (now.reading) this.lastReadingMs = Math.min(now.reading.ts * 1000, Date.now());
    this.sleeping = now.poller.sleeping;
    this.resumesAt = now.poller.resumes_at;
    this.emit();
    await this.selectDay(this.today);
    this.openLive();
    // Hourly weather for today is refreshed now and then.
    window.setInterval(() => {
      if (this.isToday()) void this.loadWeather(this.selected, this.sequence);
    }, 15 * 60_000);
  }

  async selectDay(date: string): Promise<void> {
    const mine = ++this.sequence;
    this.selected = date;
    this.loadingDay = true;
    this.dayError = null;
    this.weather = null;
    this.median = this.medians.get(date) ?? null;
    this.emit();
    try {
      const day = await this.transport.day(date, this.points);
      if (mine !== this.sequence) return;
      this.day = day;
    } catch (error) {
      if (mine !== this.sequence) return;
      this.day = null;
      this.dayError = error instanceof Error ? error.message : String(error);
    }
    this.loadingDay = false;
    this.emit();
    void this.loadWeather(date, mine);
    void this.loadMedian(date, mine);
  }

  private async loadWeather(date: string, mine: number): Promise<void> {
    try {
      const weather = await this.transport.weather(date);
      if (mine !== this.sequence) return;
      this.weather = weather;
      this.emit();
    } catch (error) {
      console.error("loading the hourly weather failed", error);
    }
  }

  private async loadMedian(date: string, mine: number): Promise<void> {
    if (this.medians.has(date)) return;
    try {
      const dates = Array.from({ length: 7 }, (_, index) => addDays(date, -(index + 1))).filter((day) => day >= this.earliestDate());
      const days = await Promise.all(dates.map((day) => this.transport.day(day, 300).catch(() => null)));
      const series = days
        .filter((day): day is Day => day !== null && day.count > 0)
        .map((day) => ({ from: day.from, ts: day.ts, values: day.series[this.cfg.hero.key] ?? [] }));
      const profile = medianProfile(series);
      this.medians.set(date, profile);
      if (mine !== this.sequence) return;
      this.median = profile;
      this.emit();
    } catch (error) {
      console.error("building the typical day failed", error);
    }
  }

  private openLive(): void {
    this.closeLive = this.transport.openLive({
      event: (event) => this.apply(event),
      opened: () => {
        const recovering = this.link === "troubled";
        this.link = "live";
        this.emit();
        if (recovering) void this.catchUp();
      },
      failed: () => {
        this.link = "troubled";
        this.emit();
      },
    });
  }

  dispose(): void {
    this.closeLive?.();
  }

  private apply(event: LiveEvent): void {
    if (event.type === "poller") {
      this.sleeping = event.sleeping;
      this.resumesAt = event.resumes_at;
      this.emit();
      return;
    }
    const { type: _type, ...now } = event;
    this.now = now;
    this.link = "live";
    const reading = now.reading;
    if (reading) {
      this.lastReadingMs = Math.min(reading.ts * 1000, Date.now());
      this.sleeping = false;
      const day = localDate(reading.ts, this.cfg.timezone);
      if (day > this.today) {
        // A reading from a new day begins it; the person following today moves with it.
        const following = this.isToday();
        this.today = day;
        if (following) void this.selectDay(day);
        else this.emit();
        return;
      }
      if (this.isToday() && this.day && this.day.date === this.today) {
        appendReading(this.day, reading);
        if (now.stretches) this.day.stretches = now.stretches;
      }
    }
    this.emit();
  }

  /** After the stream was closed: today's chart is fetched again. */
  private async catchUp(): Promise<void> {
    try {
      this.now = await this.transport.now();
      if (this.now.reading) this.lastReadingMs = Math.min(this.now.reading.ts * 1000, Date.now());
      if (this.isToday()) await this.selectDay(this.today);
      else this.emit();
    } catch (error) {
      console.error("catching up failed", error);
    }
  }
}
