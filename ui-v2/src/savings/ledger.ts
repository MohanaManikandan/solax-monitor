/**
 * Meter readings and closed cycles, persisted in the server database via `/api/v2/ledger`
 * when connected, or held locally for offline/demo sessions. The registers of the TNEB
 * meter only ever go up, so a reading may not be lower than the one before it.
 */
import type { SettingsState, V2LedgerData } from "../api/bindings";
import { ApiSettingsError, type Transport } from "../api/transport";
import type { SettingsStore } from "../settings/store";
import { recall, remember } from "../lib/dom";
import type { Stamp } from "./calendar";
import { STAMP_PATTERN } from "./calendar";

export const LEDGER_KEY = "solax.v2.savings.ledger";
const MIGRATED_KEY = "solax.v2.migrated_v2";

export interface Reading {
  at: Stamp;
  imp: number;
  exp: number;
}

/** A finished cycle, with what is needed to carry on counting banked units from it. */
export interface ClosedCycle {
  start: string;
  end: string;
  days: number;
  /** The reading the cycle was counted from. */
  baseAt: Stamp;
  imp0: number;
  exp0: number;
  impEnd?: number;
  expEnd?: number;
  bankedIn: number;
  bankedOut: number;
  solar: number;
  used: number;
  gross: number;
  network: number;
  /** Saved after the networking charge. */
  saved: number;
  eff: number | null;
}

/** The close-cycle form, kept as typed so a half-done close survives a reload. */
export interface Draft {
  at: string;
  imp: string;
  exp: string;
}

export interface LedgerData {
  readings: Reading[];
  closed: ClosedCycle[];
  draft: Draft | null;
}

export const emptyLedger = (): LedgerData => ({ readings: [], closed: [], draft: null });

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);

export function sanitiseLedger(raw: unknown): LedgerData {
  const stored = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const readings: Reading[] = [];
  if (Array.isArray(stored.readings)) {
    for (const item of stored.readings) {
      const at = (item as Reading | null)?.at;
      const imp = number((item as Reading | null)?.imp);
      const exp = number((item as Reading | null)?.exp);
      if (typeof at === "string" && STAMP_PATTERN.test(at) && imp !== null && exp !== null) readings.push({ at, imp, exp });
    }
  }
  readings.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const closed: ClosedCycle[] = [];
  if (Array.isArray(stored.closed)) {
    for (const item of stored.closed as Array<Partial<ClosedCycle> | null>) {
      if (!item || typeof item.start !== "string" || typeof item.end !== "string" || typeof item.baseAt !== "string") continue;
      const fields = [item.days, item.imp0, item.exp0, item.bankedIn, item.bankedOut, item.solar, item.used, item.gross, item.network, item.saved];
      if (fields.some((value) => typeof value !== "number" || !Number.isFinite(value))) continue;
      const impEnd = number(item.impEnd);
      const expEnd = number(item.expEnd);
      const entry: ClosedCycle = {
        ...(item as ClosedCycle),
        eff: typeof item.eff === "number" && Number.isFinite(item.eff) ? item.eff : null,
      };
      if (impEnd !== null) entry.impEnd = impEnd;
      else delete entry.impEnd;
      if (expEnd !== null) entry.expEnd = expEnd;
      else delete entry.expEnd;
      closed.push(entry);
    }
  }
  closed.sort((a, b) => (a.start < b.start ? -1 : 1));
  const draft = stored.draft as Partial<Draft> | null | undefined;
  return {
    readings,
    closed,
    draft: draft && typeof draft.at === "string" && typeof draft.imp === "string" && typeof draft.exp === "string" ? { at: draft.at, imp: draft.imp, exp: draft.exp } : null,
  };
}

export type Checked = { ok: true; readings: Reading[] } | { ok: false; error: string };

const grouped = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 2 });

/** Checks a reading against its neighbours in time, and returns the list with it in place. */
export function insertReading(readings: Reading[], reading: Reading): Checked {
  if (!STAMP_PATTERN.test(reading.at)) return { ok: false, error: "Enter the date and time of the reading." };
  if (!Number.isFinite(reading.imp) || !Number.isFinite(reading.exp) || reading.imp < 0 || reading.exp < 0) {
    return { ok: false, error: "Enter both meter readings as numbers." };
  }
  if (readings.some((item) => item.at === reading.at)) return { ok: false, error: "There is already a reading at that time." };
  const list = [...readings, reading].sort((a, b) => (a.at < b.at ? -1 : 1));
  const index = list.indexOf(reading);
  const before = list[index - 1];
  const after = list[index + 1];
  if (before && reading.imp < before.imp) return { ok: false, error: `Import cannot be lower than the earlier reading (${grouped(before.imp)}).` };
  if (before && reading.exp < before.exp) return { ok: false, error: `Export cannot be lower than the earlier reading (${grouped(before.exp)}).` };
  if (after && reading.imp > after.imp) return { ok: false, error: `Import cannot be higher than the later reading (${grouped(after.imp)}).` };
  if (after && reading.exp > after.exp) return { ok: false, error: `Export cannot be higher than the later reading (${grouped(after.exp)}).` };
  return { ok: true, readings: list };
}

function toV2Ledger(data: LedgerData): V2LedgerData {
  return {
    readings: data.readings,
    closed: data.closed,
    draft: data.draft,
  };
}

function loadLocalLedger(): LedgerData {
  const text = recall(LEDGER_KEY);
  if (!text) return emptyLedger();
  try {
    return sanitiseLedger(JSON.parse(text));
  } catch {
    return emptyLedger();
  }
}

/** The readings and closed cycles, backed by SQLite via `/api/v2/ledger` when connected. */
export class Ledger {
  data: LedgerData;
  private readonly listeners = new Set<() => void>();

  constructor(
    initial: LedgerData,
    private readonly persist: boolean,
    private readonly transport?: Transport,
    private readonly settingsStore?: SettingsStore,
  ) {
    this.data = initial;
  }

  static load(persist: boolean, seed?: () => LedgerData): Ledger {
    if (!persist) return new Ledger(seed ? seed() : emptyLedger(), false);
    return new Ledger(loadLocalLedger(), true);
  }

  static async connect(
    persist: boolean,
    transport: Transport,
    initialServer: SettingsState | null,
    settingsStore: SettingsStore,
  ): Promise<Ledger> {
    if (!persist) return new Ledger(emptyLedger(), false, transport, settingsStore);

    let serverData = initialServer ? sanitiseLedger(initialServer.ledger) : loadLocalLedger();

    // One-time import from pre-v2 browser localStorage if server SQLite is still empty.
    if (
      initialServer &&
      serverData.readings.length === 0 &&
      serverData.closed.length === 0 &&
      !settingsStore.readOnly &&
      !recall(MIGRATED_KEY) &&
      transport.replaceLedger
    ) {
      const local = loadLocalLedger();
      if (local.readings.length > 0 || local.closed.length > 0) {
        try {
          const updated = await transport.replaceLedger(toV2Ledger(local), initialServer.etag);
          settingsStore.syncFromServerState(updated);
          serverData = sanitiseLedger(updated.ledger);
          remember(MIGRATED_KEY, "1");
        } catch (err) {
          console.error("migrating browser meter readings to server failed", err);
        }
      }
    }

    const ledger = new Ledger(serverData, true, transport, settingsStore);
    remember(LEDGER_KEY, JSON.stringify(serverData));
    return ledger;
  }

  subscribe(listener: () => void): void {
    this.listeners.add(listener);
  }

  private save(): void {
    if (this.persist) remember(LEDGER_KEY, JSON.stringify(this.data));
    for (const listener of this.listeners) listener();
  }

  async add(reading: Reading): Promise<string | null> {
    const checked = insertReading(this.data.readings, reading);
    if (!checked.ok) return checked.error;
    if (this.persist && this.transport?.addReading) {
      if (this.settingsStore?.readOnly) return "Server is in read-only mode.";
      try {
        const updated = await this.transport.addReading(reading);
        this.data = sanitiseLedger(updated);
        this.save();
        await this.settingsStore?.refresh();
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    }
    this.data = { ...this.data, readings: checked.readings };
    this.save();
    return null;
  }

  async remove(at: Stamp): Promise<string | null> {
    if (this.persist && this.transport?.deleteReading) {
      if (this.settingsStore?.readOnly) return "Server is in read-only mode.";
      try {
        const updated = await this.transport.deleteReading(at);
        this.data = sanitiseLedger(updated);
        this.save();
        await this.settingsStore?.refresh();
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    }
    this.data = { ...this.data, readings: this.data.readings.filter((item) => item.at !== at) };
    this.save();
    return null;
  }

  async setDraft(draft: Draft | null): Promise<string | null> {
    const nextData: LedgerData = { ...this.data, draft };
    if (this.persist && this.transport?.replaceLedger && this.settingsStore) {
      if (this.settingsStore.readOnly) return "Server is in read-only mode.";
      try {
        const updated = await this.transport.replaceLedger(toV2Ledger(nextData), this.settingsStore.etag);
        this.data = sanitiseLedger(updated.ledger);
        this.save();
        this.settingsStore.syncFromServerState(updated);
        return null;
      } catch (err) {
        if (err instanceof ApiSettingsError && err.status === 412 && err.latestState) {
          this.data = sanitiseLedger(err.latestState.ledger);
          this.save();
          this.settingsStore.syncFromServerState(err.latestState);
        }
        return err instanceof Error ? err.message : String(err);
      }
    }
    this.data = nextData;
    this.save();
    return null;
  }

  /** Records a finished cycle atomically on the server (or locally in demo mode). */
  async commitClose(
    closed: ClosedCycle,
    final: Reading,
    next: Reading | null,
    nextCycleStart?: string,
    nextBanked0?: number,
  ): Promise<string | null> {
    const checked = insertReading(this.data.readings, final);
    if (!checked.ok) return checked.error;
    const withNext = next ? insertReading(checked.readings, next) : checked;
    if (!withNext.ok) return withNext.error;

    if (this.persist && this.transport?.closeCycle && this.settingsStore) {
      if (this.settingsStore.readOnly) return "Server is in read-only mode.";
      try {
        const updated = await this.transport.closeCycle(
          {
            closed,
            final,
            next,
            nextCycleStart: nextCycleStart ?? null,
            nextBanked0: nextBanked0 ?? null,
          },
          this.settingsStore.etag,
        );
        this.data = sanitiseLedger(updated.ledger);
        this.save();
        this.settingsStore.syncFromServerState(updated);
        return null;
      } catch (err) {
        if (err instanceof ApiSettingsError && err.status === 412 && err.latestState) {
          this.data = sanitiseLedger(err.latestState.ledger);
          this.save();
          this.settingsStore.syncFromServerState(err.latestState);
        }
        return err instanceof Error ? err.message : String(err);
      }
    }

    this.data = {
      readings: withNext.readings,
      closed: [...this.data.closed.filter((item) => item.start !== closed.start), closed].sort((a, b) => (a.start < b.start ? -1 : 1)),
      draft: null,
    };
    this.save();
    return null;
  }
}
