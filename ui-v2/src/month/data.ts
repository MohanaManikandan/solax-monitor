import type { DaySummary } from "../api/bindings";
import type { Transport } from "../api/transport";
import { daysIn } from "./calendar";

/** The day summaries behind the Month screen. Finished months never change, so they are kept. */
export class MonthData {
  private readonly kept = new Map<string, DaySummary[]>();

  constructor(private readonly transport: Transport) {}

  async rows(month: string, today: string): Promise<DaySummary[]> {
    const finished = month < today.slice(0, 7);
    const cached = this.kept.get(month);
    if (finished && cached) return cached;
    const rows = await this.transport.days(`${month}-01`, `${month}-${String(daysIn(month)).padStart(2, "0")}`);
    if (finished) this.kept.set(month, rows);
    return rows;
  }
}
