import type { DaySummary } from "../api/bindings";
import type { Transport } from "../api/transport";

/** The day summaries behind the Year screen. Finished years never change, so they are kept. */
export class YearData {
  private readonly kept = new Map<string, DaySummary[]>();

  constructor(private readonly transport: Transport) {}

  async rows(year: string, today: string): Promise<DaySummary[]> {
    const finished = year < today.slice(0, 4);
    const cached = this.kept.get(year);
    if (finished && cached) return cached;
    const rows = await this.transport.days(`${year}-01-01`, `${year}-12-31`);
    if (finished) this.kept.set(year, rows);
    return rows;
  }
}
