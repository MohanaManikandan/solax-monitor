import type { DaySummary } from "../api/bindings";
import type { Transport } from "../api/transport";

/**
 * The daily yields behind the Savings screen, from the first day it needs to today.
 * Today's row is never kept, since it changes all day; the screen overlays the live one.
 */
export class SavingsData {
  private key = "";
  private kept: DaySummary[] = [];

  constructor(private readonly transport: Transport) {}

  async rows(from: string, today: string): Promise<DaySummary[]> {
    const key = `${from}|${today}`;
    if (key === this.key) return this.kept;
    const rows = await this.transport.days(from, today);
    this.key = key;
    this.kept = rows;
    return rows;
  }
}
