import type { DaySummary } from "../api/bindings";
import { renderMonthBars } from "../charts/savings";
import { readStops, rampAt, type Stops } from "../charts/month";
import { clock24, esc, localDate } from "../format";
import { bound, html, remPixels } from "../lib/dom";
import { onThemeChange } from "../lib/theme";
import { icon } from "../lib/icons";
import { addDays } from "../periods";
import { dayMonthOf, elapsedDays, makeStamp, STAMP_PATTERN, stampLabel, type Stamp } from "../savings/calendar";
import { SavingsData } from "../savings/data";
import { savingsFrom, savingsInput } from "../savings/lifetime";
import { demoLedger } from "../savings/demo";
import { Ledger, type Reading } from "../savings/ledger";
import { buildSavings, closePreview, MIN_ELAPSED_DAYS, type SavingsInput, type SavingsModel } from "../savings/model";
import { buildMonthly, type CycleBase, type MonthlyPoint } from "../savings/monthly";
import { tariffChip, type SavingsSettings } from "../savings/settings";
import type { SettingsStore } from "../settings/store";
import { makeSolarAt, firstYieldDate } from "../savings/solar";
import type { Networking } from "../savings/tariff";
import type { Store } from "../store";
import { financialYearStart } from "../savings/calendar";

export interface SavingsView {
  el: HTMLElement;
  show(page?: "savings" | "readings"): void;
  hide(): void;
  update(): void;
}

export const inr = (value: number): string => `₹${Math.round(value).toLocaleString("en-IN")}`;
export const inr2 = (value: number): string => `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const units = (value: number): string => Math.round(value).toLocaleString("en-IN");
const signed = (value: number): string => `${value < 0 ? "−" : "+"}${units(Math.abs(value))}`;
const parseNumber = (text: string): number => (text.trim() === "" ? NaN : Number(text.replace(/[,\s]/g, "")));

/** Why there is no estimate yet, in words. */
export function emptyMessage(model: SavingsModel): string {
  if (model.status === "empty") return "Add your first meter reading below. It marks where this cycle starts, and every reading after it sharpens the estimate.";
  if (model.status === "baseline") return "One reading is down. Add a second one at least half a day later and the estimate appears.";
  if (model.baseline && model.latest && elapsedDays(model.baseline.at, model.latest.at) < MIN_ELAPSED_DAYS) {
    return "The readings are too close together to say much. Add one that is at least half a day after the first.";
  }
  return "These readings do not add up: they show more exported than the panels made. Check the figures against the meter.";
}

/** The sentence under the payback bar. */
export function paybackLine(payback: NonNullable<SavingsModel["payback"]>): string {
  const tail = "System cost is set in Settings; savings are an estimate from your usage per cycle.";
  if (payback.pct >= 100) return `The system has paid for itself. ${tail}`;
  if (payback.yearsLeft === null) return `A month of generation is needed before the pay-back time can be told. ${tail}`;
  return `At this rate the system pays for itself in about <b>${payback.yearsLeft.toFixed(1)} more years</b>. ${tail}`;
}

const row = (label: string, value: string, strong = false) =>
  `<div class="sv-line"><span>${label}</span><span class="${strong ? "strong" : ""}">${value}</span></div>`;

/** The networking-charge rows, shared by the card and the box inside Close cycle. */
export function networkRows(network: Networking): string {
  const rows = [
    row("Units generated, as per CUF", `${units(network.units)} units`),
    `<span class="sv-formula">${esc(network.formula)}</span>`,
    row("Network charge rate", `${inr2(network.rate)} per unit`),
    row("Domestic share, up to 10 kW", `${Math.round(network.share * 100)}%`),
    row("Networking charge", inr2(network.charge)),
  ];
  if (network.gst > 0) {
    rows.push(row(`GST ${Math.round(network.gstRate * 100)}% (CGST ${network.gstRate * 50}% + SGST ${network.gstRate * 50}%)`, inr2(network.gst)));
  }
  rows.push(row("Total networking charges", inr2(network.total), true));
  return rows.join("");
}

export function mountSavings(store: Store, data: SavingsData, shared: SettingsStore, sharedLedger?: Ledger): SavingsView {
  const demo = import.meta.env.VITE_DEMO_MODE === "true";
  const cfg = store.cfg;
  // The tariff, cycle and factors are edited in Settings; this screen reads them as they stand.
  const tariffNow = (): SavingsSettings => shared.savings;
  const ledger = sharedLedger ?? Ledger.load(!demo);

  const el = html(`
    <div class="sv" hidden>
      <div class="sv-head">
        <div class="sv-titles"><h2 class="sv-title">Savings</h2><span class="sv-sub">Estimates from your hand-entered meter readings</span></div>
        <div class="sv-chip"><span>Tariff · <b data-b="tariff"></b></span><a class="sv-chipbtn" href="#/settings/tariff">${icon("sliders", 14)}Settings</a></div>
      </div>

      <div class="sv-a">
        <div class="sv-left">
          <section class="card sv-hero" aria-label="Savings this bill cycle">
            <div class="sv-hrow"><span class="sv-cap">Saved this bill cycle, after charges</span><span class="sv-small" data-b="cycleLine"></span></div>
            <p class="sv-msg" data-b="heroMsg" hidden></p>
            <div class="sv-hbody" data-b="heroBody">
              <div class="sv-big"><span class="sv-fig" data-b="saved">–</span><span class="sv-proj">projected</span></div>
              <div class="sv-cut">
                <div class="sv-split"><span class="sv-t2">Share of your bill solar removes</span><b data-b="cutPct"></b></div>
                <div class="sv-track thick"><i class="ramp" data-b="cutBar"></i></div>
                <div class="sv-split small"><span data-b="withTxt"></span><span data-b="withoutTxt"></span></div>
              </div>
              <div class="sv-lines">
                ${row("Bill removed by solar", `<span data-b="gross"></span>`)}
                ${row("Networking charges (TNEB)", `<span data-b="net"></span>`)}
                ${row("Effective value of a unit", `<span data-b="eff"></span>`, true)}
              </div>
            </div>
          </section>
          <section class="card sv-pay" aria-label="Payback">
            <span class="sv-badge">Payback</span>
            <div class="sv-payrow"><span class="sv-paysaved"><span data-b="lifeSaved">–</span><small>saved so far</small></span><span class="sv-small top" data-b="costTop"></span></div>
            <div class="sv-track"><i class="solar" data-b="payBar"></i></div>
            <div class="sv-split small row"><span data-b="payPct"></span><span data-b="costRow"></span></div>
            <p class="sv-text" data-b="payText"></p>
          </section>
        </div>

        <section class="card sv-where" aria-label="Where the savings come from">
          <div class="sv-ch"><h2>Where the savings come from</h2><span class="sv-small" data-b="ladderSub"></span></div>
          <p class="sv-msg" data-b="whereMsg" hidden></p>
          <div class="sv-col" data-b="slabView" hidden>
            <span class="sv-text">Your usage is billed slab by slab. Solar removes the most expensive units first, so the top slabs disappear before the cheap ones.</span>
            <div class="sv-lh"><span>Slab · rate</span><span>Units offset by solar</span><span class="r">Bill removed</span></div>
            <div data-b="ladder"></div>
            <div class="sv-insight" data-b="insight"></div>
          </div>
          <div class="sv-col" data-b="flatView" hidden>
            <span class="sv-text">A flat rate values every unit the same, so there is no ladder to climb. Switch to TNEB slabs to see which units solar removes first.</span>
            ${row("Flat rate", `<span data-b="flatRate"></span>`)}
            ${row("Units covered by solar", `<span data-b="offset"></span>`)}
            ${row("Bill removed", `<span data-b="flatGross"></span>`)}
            ${row("Networking charges", `<span data-b="flatNet"></span>`)}
            ${row("Saved after charges", `<span data-b="flatSaved"></span>`, true)}
          </div>
        </section>
      </div>

      <section class="card sv-impact" aria-label="Your impact">
        <div class="sv-imphead"><h2>Your impact</h2><span class="sv-small" data-b="impactSub"></span></div>
        <div class="sv-imp co2"><span class="sv-impico">${icon("co2", 22)}</span><span class="sv-impnum" data-b="co2">–</span><span class="sv-impl">Emissions avoided</span></div>
        <div class="sv-imp tree"><span class="sv-impico">${icon("treeyears", 22)}</span><span class="sv-impnum" data-b="trees">–</span><span class="sv-impl">Trees needed to absorb it</span></div>
        <div class="sv-imp km"><span class="sv-impico">${icon("km", 22)}</span><span class="sv-impnum" data-b="km">–</span><span class="sv-impl">Driving that emits the same</span></div>
        <span class="sv-small sv-factors" data-b="factors"></span>
      </section>

      <div class="sv-b">
        <div class="sv-bl">
          <section class="card sv-meter" aria-label="Meter readings">
            <div class="sv-ch"><h2>Meter readings</h2><span class="sv-small"><span class="lg">Running totals for this cycle, with the change since the last reading</span><span class="sm">Running totals for this cycle</span></span></div>
            <form class="sv-form" data-b="addForm" novalidate>
              <label class="sv-f"><span class="sv-fl">Date and time</span><span class="sv-in"><input type="datetime-local" data-b="at" required></span></label>
              <label class="sv-f"><span class="sv-fl">Import reading</span><span class="sv-in"><input type="text" inputmode="decimal" data-b="imp" placeholder="–" autocomplete="off"><span class="u">units</span></span></label>
              <label class="sv-f"><span class="sv-fl">Export reading</span><span class="sv-in"><input type="text" inputmode="decimal" data-b="exp" placeholder="–" autocomplete="off"><span class="u">units</span></span></label>
              <button type="submit" class="sv-btn">${icon("check", 16)} Add reading</button>
            </form>
            <p class="sv-err" role="alert" data-b="addError" hidden></p>
            <div class="sv-note">The inverter only sees solar. Read the TNEB meter now and then and enter import and export here, and the app works out what you used.<span class="sm"> <b>TNEB nets the units against each other and carries any surplus forward as units. It never pays cash for exported units</b>, so surplus is shown as banked units, not rupees.</span></div>
            <div class="sv-scroll">
              <div class="sv-rt head"><span>Reading</span><span class="r">Import</span><span class="r">Export</span><span class="r solar">Solar made</span><span class="r"><span class="lg">Used at home</span><span class="sm">Used</span></span></div>
              <div data-b="readings"></div>
              <p class="sv-small sv-gapnote" data-b="solarNote" hidden></p>
            </div>
          </section>
          <section class="card sv-past" aria-label="Past cycles">
            <div class="sv-ch"><h2>Past cycles</h2><span class="sv-small">Units in kWh · saved is after networking charges</span></div>
            <div class="sv-scroll">
              <div class="sv-pt head"><span>Cycle</span><span class="r"><span class="lg">Consumed</span><span class="sm">Used</span></span><span class="r"><span class="lg">Exported</span><span class="sm">Export</span></span><span class="r"><span class="lg">Self-used</span><span class="sm">Self</span></span></div>
              <div data-b="past"></div>
            </div>
          </section>
        </div>

        <div class="sv-br">
          <section class="card sv-close" aria-label="Close cycle">
            <div class="sv-ch"><h2>Close this cycle</h2><span class="sv-small" data-b="closeLine"></span></div>
            <div class="sv-steps"><span><b>1.</b> Read the meter on the last day and enter the final import and export.</span><span><b>2.</b> Check the networking charges below against your bill.</span><span><b>3.</b> Close the cycle. Surplus units roll into the next one.</span></div>
            <div class="sv-fields">
              <label class="sv-f"><span class="sv-fl">Reading date and time</span><span class="sv-in"><input type="datetime-local" data-b="cAt"></span></label>
              <div class="sv-f"><span class="sv-fl">Days in this cycle</span><span class="sv-in ro"><span data-b="cDays">–</span><span class="u">days</span></span><span class="sv-hint">Counted from the cycle dates. Used for the CUF figure.</span></div>
              <label class="sv-f"><span class="sv-fl">Final import reading</span><span class="sv-in"><input type="text" inputmode="decimal" data-b="cImp" placeholder="–" autocomplete="off"><span class="u">units</span></span></label>
              <label class="sv-f"><span class="sv-fl">Final export reading</span><span class="sv-in"><input type="text" inputmode="decimal" data-b="cExp" placeholder="–" autocomplete="off"><span class="u">units</span></span></label>
            </div>
            <div class="sv-box sv-netbox"><span class="sv-boxh">Networking charges</span><div class="sv-rows" data-b="netMob"></div></div>
            <div class="sv-box"><div class="sv-rows">
              ${row(`<span class="lg">Banked units carried to the next cycle</span><span class="sm">Banked units carried over</span>`, `<span data-b="cBank">–</span>`)}
              ${row(`<span class="lg">Bill for this cycle</span><span class="sm">Bill this cycle</span>`, `<span data-b="cBill">–</span>`)}
              ${row("Next cycle starts", `<span data-b="cNext">–</span>`)}
            </div></div>
            <p class="sv-err" role="alert" data-b="closeError" hidden></p>
            <div class="sv-btns"><button type="button" class="sv-btn" data-b="closeBtn">${icon("check", 16)} Close cycle and start next</button><button type="button" class="sv-btn ghost" data-b="draftBtn">Save as draft</button></div>
          </section>
          <section class="card sv-net" aria-label="Networking charges">
            <div class="sv-ch"><h2>Networking charges</h2><span class="sv-small">Estimate for this cycle</span></div>
            <div class="sv-rows" data-b="netDesk"></div>
          </section>
        </div>
      </div>

      <section class="card sv-banked" aria-label="Banked units">
        <div class="sv-ch"><h2>Banked units</h2><span class="sv-small"><span class="lg" data-b="lapseLong"></span><span class="sm" data-b="lapseShort"></span></span></div>
        <div class="sv-bkbody">
          <div class="sv-bkleft">
            <div class="sv-bknow"><span class="sv-bkfig" data-b="bankNow">–</span><span class="sv-t2">units banked now</span></div>
            <div class="sv-bkbar"><div class="sv-track slim"><i class="ramp" data-b="bankBar"></i></div><div class="sv-split small"><span data-b="fyStart"></span><span data-b="toLapse"></span><span data-b="fyEnd"></span></div></div>
            ${row("Brought in at start of cycle", `<span data-b="bkIn">–</span>`)}
            ${row("Added this cycle so far", `<span data-b="bkAdded">–</span>`)}
            ${row(`<span data-b="bkEndLabel">Expected by cycle end</span>`, `<span data-b="bkEnd">–</span>`)}
          </div>
          <div class="sv-bkright"><span class="sv-small">Balance at month end</span><div class="sv-plot" data-b="bankChart"></div></div>
        </div>
      </section>

      <div class="sv-charts">
        <section class="card sv-mc" aria-label="Savings by month"><div class="sv-ch"><h2>Savings by month</h2><span class="sv-small" data-b="saveSub"></span></div><div class="sv-plot" data-b="saveChart"></div><span class="sv-small sv-foot" data-b="saveNote"></span></section>
        <section class="card sv-mc" aria-label="Electricity consumption by month"><div class="sv-ch"><h2>Electricity consumption</h2><span class="sv-small" data-b="useSub"></span></div><div class="sv-plot" data-b="useChart"></div><span class="sv-small sv-foot"><span class="lg">Total home use, solar and grid together. </span><span class="sm">Everything your home used, solar and grid together. </span><span data-b="useNote"></span></span></section>
        <section class="card sv-mc" aria-label="Self-consumed solar by month"><div class="sv-ch"><h2>Self-consumed solar</h2><span class="sv-small">Solar used at home · kWh a month</span></div><div class="sv-plot" data-b="selfChart"></div><span class="sv-small sv-foot"><span class="lg">Solar used directly. </span><span class="sm">Solar you used directly. </span>The rest was exported and banked.</span></section>
      </div>
    </div>`);


  const b = <T extends HTMLElement = HTMLElement>(name: string) => bound<T>(el, name);
  const heroBody = b("heroBody");
  const heroMsg = b("heroMsg");
  const atInput = b<HTMLInputElement>("at");
  const impInput = b<HTMLInputElement>("imp");
  const expInput = b<HTMLInputElement>("exp");
  const cAt = b<HTMLInputElement>("cAt");
  const cImp = b<HTMLInputElement>("cImp");
  const cExp = b<HTMLInputElement>("cExp");
  const addError = b("addError");
  const closeError = b("closeError");

  let rows: DaySummary[] = [];
  let status: "loading" | "ready" | "error" = "loading";
  let loadedKey = "";
  let sequence = 0;
  let version = 0;
  let paintedKey = "";
  let visible = false;
  let stops: Stops = readStops();
  let model: SavingsModel | null = null;
  let input: SavingsInput | null = null;
  let monthly: MonthlyPoint[] = [];
  let seeded = false;

  const bump = () => {
    version += 1;
    paintedKey = "";
  };
  ledger.subscribe(() => {
    bump();
    paint();
  });

  const nowStamp = (): Stamp => `${store.today}T${clock24(Date.now() / 1000, cfg.timezone)}`;
  const nowHour = () => {
    const [h, m] = clock24(Date.now() / 1000, cfg.timezone).split(":").map(Number);
    return h + m / 60;
  };

  /** The first day of rows the screen needs. */
  const windowFrom = (): string => savingsFrom(store.today, ledger, tariffNow());

  const load = async () => {
    const mine = ++sequence;
    const from = windowFrom();
    loadedKey = `${from}|${store.today}`;
    status = "loading";
    try {
      const loaded = await data.rows(from, store.today);
      if (mine !== sequence) return;
      rows = loaded;
      status = "ready";
      if (demo && !seeded && ledger.data.readings.length === 0) {
        seeded = true;
        const sample = demoLedger(rows, tariffNow(), store.today);
        void shared.patchSavings({ banked0: sample.banked0 }, false);
        ledger.data = sample.data;
      }
    } catch (failure) {
      if (mine !== sequence) return;
      status = "error";
      console.error("loading the daily yields for Savings failed", failure);
    }
    bump();
    paint();
  };

  const liveRows = (): DaySummary[] => {
    const now = store.now?.today;
    if (!now) return rows;
    return [...rows.filter((item) => item.date !== now.date), now];
  };

  const build = (): { model: SavingsModel; input: SavingsInput } => {
    const built = savingsInput(store, tariffNow(), ledger, rows);
    return { model: buildSavings(built), input: built };
  };

  const fillNetwork = (network: Networking) => {
    const markup = networkRows(network);
    b("netDesk").innerHTML = markup;
    b("netMob").innerHTML = markup;
  };

  const paintMonthly = () => {
    if (!model || !visible) return;
    const k = remPixels() / 16;
    const letters = monthly.map((point) => point.letter);
    const names = monthly.map((point) => point.name);
    const partial = monthly.map((point) => point.partial);
    const draw = (name: string, values: Array<number | null>, options: { format: (value: number) => string; barHeight: number; title: string; ramp?: boolean; fillClass?: string; wide: number; limit?: number }) => {
      const host = b(name);
      const width = Math.floor(host.clientWidth);
      if (width < 120) return;
      const narrow = width / k < 380;
      const count = options.limit ?? values.length;
      const labels = !narrow && width / k / count >= 24;
      host.innerHTML = renderMonthBars({
        width, k, values: values.slice(0, count), partial: partial.slice(0, count), letters: letters.slice(0, count), names: names.slice(0, count),
        format: options.format, ramp: options.ramp ? stops : undefined, fillClass: options.fillClass,
        barHeight: narrow ? options.barHeight : options.wide, labels, title: options.title,
      });
    };
    const lastWithData = monthly.reduce((last, point, index) => (point.used !== null ? index : last), -1);
    const narrowSave = b("saveChart").clientWidth / k < 380;
    const saveCount = narrowSave ? Math.max(1, lastWithData + 1) : monthly.length;
    draw("saveChart", monthly.map((point) => point.savings), { format: (value) => `${(value / 1000).toFixed(1)}k`, barHeight: 72, wide: 150, title: "Savings by month, April to March", ramp: true, limit: saveCount });
    draw("useChart", monthly.map((point) => point.used), { format: (value) => String(Math.round(value)), barHeight: 110, wide: 150, title: "Electricity consumption by month", fillClass: "g-bar-ac" });
    draw("selfChart", monthly.map((point) => point.self), { format: (value) => String(Math.round(value)), barHeight: 110, wide: 150, title: "Self-consumed solar by month", fillClass: "g-bar-solar" });
    draw("bankChart", monthly.map((point) => point.banked), { format: (value) => String(Math.round(value)), barHeight: 110, wide: 150, title: "Banked units at month end", fillClass: "g-bar-ok" });
  };

  function paint(): void {
    if (!visible) return;
    if (status !== "ready") return;
    const built = build();
    model = built.model;
    input = built.input;
    const m = model;
    const f = m.figures;
    paintedKey = `${version}|${store.today}|${store.now?.today.yield_kwh}|${store.now?.today.lifetime_kwh}`;

    b("tariff").textContent = tariffChip(tariffNow());
    b("cycleLine").textContent = `${m.label} · day ${m.dayIndex} of ${m.cycle.days}`;

    // Hero.
    heroBody.hidden = f === null;
    heroMsg.hidden = f !== null;
    if (f === null) heroMsg.textContent = emptyMessage(m);
    else {
      b("saved").textContent = inr(f.saved);
      b("cutPct").textContent = `${f.cutPct}%`;
      b("cutBar").style.width = `${Math.min(100, Math.max(0, f.cutPct))}%`;
      b("withTxt").textContent = `Bill with solar ${inr(f.withSolar)}`;
      b("withoutTxt").textContent = `Without solar ${inr(f.without)}`;
      b("gross").textContent = inr(f.gross);
      b("net").textContent = `−${inr(f.network.total)}`;
      b("eff").textContent = f.eff === null ? "–" : `₹${f.eff.toFixed(2)} per kWh`;
    }

    // Payback.
    const pay = m.payback;
    b("lifeSaved").textContent = pay ? inr(pay.saved) : "–";
    b("payBar").style.width = `${pay ? pay.pct.toFixed(1) : 0}%`;
    b("costTop").textContent = `of ${inr(tariffNow().systemCost)}`;
    b("costRow").textContent = `of ${inr(tariffNow().systemCost)}`;
    b("payPct").textContent = pay ? `${pay.pct.toFixed(1)}% paid back` : "";
    b("payText").innerHTML = pay ? paybackLine(pay) : "The pay-back estimate appears once a cycle has enough readings to value a unit of solar. System cost is set in Settings.";

    // Where the savings come from.
    b("ladderSub").textContent = tariffNow().tariff === "slabs" ? `TNEB domestic slabs, ${tariffNow().cycleMonths === 2 ? "bi-monthly" : "monthly"}` : "Flat rate";
    const whereMsg = b("whereMsg");
    whereMsg.hidden = f !== null;
    if (f === null) whereMsg.textContent = emptyMessage(m);
    b("slabView").hidden = f === null || tariffNow().tariff !== "slabs";
    b("flatView").hidden = f === null || tariffNow().tariff !== "flat";
    if (f) {
      b("ladder").innerHTML = m.ladder
        .map(
          (item) => `<div class="sv-lr"><div class="sv-lrn"><span class="sv-lrr">${esc(item.range)}</span><span class="sv-small">₹${item.rate.toFixed(2)} / unit</span></div>
            <div class="sv-lrb"><div class="sv-track" style="width:${item.track.toFixed(0)}%"><i style="width:${item.fill.toFixed(0)}%;background:${rampAt(stops, item.heat)}"></i></div><span class="sv-small">${units(item.offset)} of ${units(item.units)} units</span></div>
            <span class="sv-lra">${inr(item.amount)}</span></div>`,
        )
        .join("");
      b("insight").textContent = m.insight ?? "";
      b("insight").hidden = !m.insight;
      b("flatRate").textContent = `${inr2(tariffNow().flatRate)} per unit`;
      b("offset").textContent = `${units(f.offset)} units`;
      b("flatGross").textContent = inr(f.gross);
      b("flatNet").textContent = `−${inr(f.network.total)}`;
      b("flatSaved").textContent = inr(f.saved);
    }

    // Impact.
    const impact = m.impact;
    const part = (value: string, unit: string) => `${value}<small>${unit}</small>`;
    b("impactSub").textContent = impact ? `Since install · ${units(impact.kwh)} kWh` : "Since install";
    b("co2").innerHTML = impact ? part(impact.tonnes.toFixed(2), "t CO₂") : "–";
    b("trees").innerHTML = impact ? part(units(impact.treeYears), "tree-years") : "–";
    b("km").innerHTML = impact ? part(units(impact.km), "km") : "–";
    b("factors").innerHTML = `<span class="lg">${tariffNow().gridKgPerKwh} kg CO₂/kWh · ${tariffNow().treeKgPerYear} kg/tree-year · ${tariffNow().carKgPerKm} kg/km · editable in Settings</span><span class="sm">Uses ${tariffNow().gridKgPerKwh} kg CO₂ per kWh for the grid, ${tariffNow().treeKgPerYear} kg a tree a year and ${tariffNow().carKgPerKm} kg a km. All three factors are editable in Settings.</span>`;

    // Meter readings.
    b("readings").innerHTML = m.rows.length
      ? m.rows
          .map(
            (item) => `<div class="sv-rt"><span class="sv-when"><span>${esc(stampLabel(item.at, store.today))}</span><button type="button" class="sv-x" data-remove="${esc(item.at)}" aria-label="Remove the reading from ${esc(stampLabel(item.at))}" title="Remove this reading">${icon("close", 13, 2)}</button></span>
              <span class="r">${units(item.imp)}</span><span class="r">${units(item.exp)}</span>
              <span class="r solar">${item.solar === null ? "—" : `${units(item.solar)}<br><small>${signed(item.solarDelta ?? 0)}</small>`}</span>
              <span class="r ${item.used === null ? "dim" : ""}">${item.used === null ? "start<span class=\"lg\"> of cycle</span>" : `${units(item.used)}<br><small>${signed(item.usedDelta ?? 0)}</small>`}</span></div>`,
          )
          .join("")
      : `<p class="sv-empty">No readings in this cycle yet. The first one you add marks where counting starts.</p>`;
    const gap = b("solarNote");
    gap.hidden = m.solarFrom === null;
    if (m.solarFrom) gap.textContent = `The inverter has readings from ${dayMonthOf(m.solarFrom)} only, so solar made and used at home count from then.`;

    // Past cycles.
    const pastSavings = (item: SavingsModel["past"][number]): string =>
      `<div class="sv-pm">${item.approximate ? "≈ " : ""}${inr(item.saved)} saved · ${inr(item.network)} networking · ${item.approximate ? "≈ " : ""}${units(item.bank)} banked</div>`;
    const pastUnit = (value: number | null, extra = ""): string =>
      `<span class="r ${value === null ? "dim" : extra}">${value === null ? "—" : units(value)}</span>`;
    b("past").innerHTML = m.past.length
      ? m.past
          .map(
            (item) => `<div class="sv-pt"><div class="sv-pc"><span class="sv-pcn">${esc(item.cycle)}</span><span class="sv-small">${esc(item.sub)}</span></div>
              ${pastUnit(item.consumed, "strong")}${pastUnit(item.exported)}${pastUnit(item.selfConsumed)}${pastSavings(item)}</div>`,
          )
          .join("")
      : `<p class="sv-empty">Closed cycles are listed here.</p>`;

    // Close cycle.
    b("closeLine").textContent = `${m.daysLeft} ${m.daysLeft === 1 ? "day" : "days"} left · ends ${dayMonthOf(m.cycle.end)}`;
    b("cDays").textContent = String(m.cycle.days);
    if (!cAt.value) cAt.value = makeStamp(m.cycle.end, 8);
    paintClose();
    fillNetwork(m.network);

    // Banked units.
    const bank = m.banked;
    b("bankNow").textContent = units(bank.now);
    b("bankBar").style.width = `${bank.pct.toFixed(0)}%`;
    b("fyStart").textContent = "1 Apr";
    b("fyEnd").textContent = "31 Mar";
    b("toLapse").textContent = `${bank.daysToLapse} days to lapse`;
    b("lapseLong").textContent = "Lapse on 31 Mar, then start fresh";
    b("lapseShort").textContent = "Lapses 31 Mar";
    b("bkIn").textContent = `${units(m.bankedIn)} units`;
    b("bkAdded").textContent = bank.added === null ? "–" : `${signed(bank.added)} units`;
    b("bkEndLabel").textContent = `Expected by ${dayMonthOf(m.cycle.end)}`;
    b("bkEnd").textContent = bank.end === null ? "–" : `≈ ${units(bank.end)} units`;

    // Monthly series.
    const eff = f?.eff ?? [...ledger.data.closed].reverse().find((item) => item.eff !== null)?.eff ?? null;
    const bases: CycleBase[] = ledger.data.closed.map((item) => ({ baseAt: item.baseAt, imp0: item.imp0, exp0: item.exp0, bankedIn: item.bankedIn }));
    if (m.baseline) bases.push({ baseAt: m.baseline.at, imp0: m.baseline.imp, exp0: m.baseline.exp, bankedIn: m.bankedIn });
    monthly = buildMonthly({ today: store.today, readings: ledger.data.readings, cycles: bases, solarAt: built.input.solarAt, eff });
    const current = monthly.find((point) => point.month === store.today.slice(0, 7));
    const done = monthly.filter((point) => point.savings !== null && !point.partial);
    const best = done.reduce<MonthlyPoint | null>((top, point) => (!top || (point.savings ?? 0) > (top.savings ?? 0) ? point : top), null);
    const lastName = [...monthly].reverse().find((point) => point.used !== null)?.name ?? "";
    b("saveSub").innerHTML = `<span class="lg">Apr to Mar · ₹ thousands</span><span class="sm">Estimate · Apr to ${esc(lastName || "Mar")}</span>`;
    const y0 = Number(monthly[0].month.slice(0, 4));
    b("useSub").innerHTML = `<span class="lg">Apr to Mar · kWh a month</span><span class="sm">Apr ${y0} to Mar ${y0 + 1} · kWh a month</span>`;
    const progress = current && current.partial ? `${current.name} ${current.partial ? "in progress" : ""}.` : "";
    b("saveNote").textContent = best ? `Best month so far: ${best.name}, about ${inr(best.savings ?? 0)}. ${current?.partial ? `${current.name} in progress.` : ""}` : "Monthly figures appear once your readings span a whole month.";
    b("useNote").textContent = progress;
    paintMonthly();
  }

  /** The preview under the close form: a projection until the final readings are typed. */
  function paintClose(): void {
    if (!model || !input) return;
    const finalReading = readClose(false);
    const preview = closePreview(input, model, typeof finalReading === "string" ? null : finalReading);
    const approx = preview && !preview.final ? "≈ " : "";
    b("cBank").textContent = preview ? `${approx}${units(preview.figures.bankedEnd)} units` : "–";
    b("cBill").textContent = preview ? `${inr(preview.figures.withSolar)} energy + ${inr2(preview.figures.network.total)} networking` : `${inr2(model.network.total)} networking`;
    b("cNext").textContent = dayMonthOf(preview?.nextStart ?? addDays(model.cycle.end, 1));
  }

  /** The close form as a reading, or why it is not one. `loud` says whether empty fields are a mistake. */
  function readClose(loud: boolean): Reading | string | null {
    const imp = parseNumber(cImp.value);
    const exp = parseNumber(cExp.value);
    if (!loud && (cImp.value.trim() === "" || cExp.value.trim() === "")) return null;
    if (!STAMP_PATTERN.test(cAt.value)) return "Enter the date and time of the final reading.";
    if (!Number.isFinite(imp) || !Number.isFinite(exp) || imp < 0 || exp < 0) return "Enter the final import and export readings as numbers.";
    return { at: cAt.value, imp, exp };
  }

  // Adding a reading.
  const showError = (target: HTMLElement, message: string | null) => {
    target.hidden = message === null;
    target.textContent = message ?? "";
  };
  b<HTMLFormElement>("addForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const imp = parseNumber(impInput.value);
    const exp = parseNumber(expInput.value);
    if (!Number.isFinite(imp) || !Number.isFinite(exp)) {
      showError(addError, "Enter both meter readings as numbers.");
      return;
    }
    if (atInput.value < `${tariffNow().cycleStart}T00:00`) {
      showError(addError, `That is before this cycle began on ${dayMonthOf(tariffNow().cycleStart)}. Change the cycle start in Settings if it is wrong.`);
      return;
    }
    const failure = await ledger.add({ at: atInput.value, imp, exp });
    showError(addError, failure);
    if (!failure) {
      impInput.value = "";
      expInput.value = "";
      atInput.value = nowStamp();
      void reloadIfNeeded();
    }
  });
  b("readings").addEventListener("click", async (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-remove]");
    if (!button?.dataset.remove) return;
    if (window.confirm(`Remove the reading from ${stampLabel(button.dataset.remove)}?`)) {
      const failure = await ledger.remove(button.dataset.remove);
      showError(addError, failure);
    }
  });

  // Closing the cycle.
  for (const field of [cAt, cImp, cExp]) field.addEventListener("input", paintClose);
  b("draftBtn").addEventListener("click", async () => {
    const failure = await ledger.setDraft({ at: cAt.value, imp: cImp.value, exp: cExp.value });
    showError(closeError, failure);
    if (failure) return;
    const button = b("draftBtn");
    button.textContent = "Draft saved";
    window.setTimeout(() => (button.textContent = "Save as draft"), 1600);
  });
  b("closeBtn").addEventListener("click", async () => {
    if (!model || !input) return;
    const reading = readClose(true);
    if (typeof reading === "string" || reading === null) {
      showError(closeError, reading ?? "Enter the final readings.");
      return;
    }
    const preview = closePreview(input, model, reading);
    if (!preview || !preview.closed) {
      showError(closeError, model.baseline ? "These readings do not add up. Check them against the meter." : "Add at least one meter reading to this cycle first.");
      return;
    }
    if (!window.confirm(`Close ${model.label} and start the cycle that begins ${dayMonthOf(preview.nextStart)}?`)) return;
    const nextAt: Stamp = `${preview.nextStart}T00:00`;
    const next = nextAt > reading.at ? { at: nextAt, imp: reading.imp, exp: reading.exp } : null;
    const nextBanked0 = Math.round(preview.figures.bankedEnd);
    const failure = await ledger.commitClose(preview.closed, reading, next, preview.nextStart, nextBanked0);
    showError(closeError, failure);
    if (failure) return;
    if (demo || !store.transport.closeCycle) {
      await shared.patchSavings({ cycleStart: preview.nextStart, banked0: nextBanked0 });
    }
    cImp.value = "";
    cExp.value = "";
    cAt.value = "";
    bump();
    void reloadIfNeeded();
    paint();
  });

  // A change in Settings (or this screen closing a cycle) redraws from the new numbers.
  shared.subscribe(() => {
    bump();
    if (visible) {
      void reloadIfNeeded();
      paint();
    }
  });

  const reloadIfNeeded = async () => {
    if (loadedKey !== `${windowFrom()}|${store.today}`) await load();
  };

  if (typeof ResizeObserver === "function") new ResizeObserver(() => paintMonthly()).observe(b("saveChart"));
  onThemeChange(() => {
    stops = readStops();
    bump();
    paint();
  });

  return {
    el,
    show(page = "savings") {
      visible = true;
      el.dataset.page = page;
      const readings = page === "readings";
      el.querySelector(".sv-title")!.textContent = readings ? "Meter readings" : "Savings";
      el.querySelector(".sv-sub")!.textContent = readings
        ? "Enter readings from your TNEB meter and close each billing cycle"
        : "Estimates from your hand-entered meter readings";
      el.hidden = false;
      stops = readStops();
      if (!atInput.value) atInput.value = nowStamp();
      const draft = ledger.data.draft;
      if (draft && !cAt.value && !cImp.value && !cExp.value) {
        cAt.value = draft.at;
        cImp.value = draft.imp;
        cExp.value = draft.exp;
      }
      if (!cAt.value && model) cAt.value = makeStamp(model.cycle.end, 8);
      if (loadedKey !== `${windowFrom()}|${store.today}` || status === "error") void load();
      else {
        bump();
        paint();
      }
    },
    hide() {
      visible = false;
      el.hidden = true;
    },
    update() {
      if (!visible) return;
      if (loadedKey !== `${windowFrom()}|${store.today}` && status !== "loading") void load();
      else if (status === "ready") {
        const key = `${version}|${store.today}|${store.now?.today.yield_kwh}|${store.now?.today.lifetime_kwh}`;
        if (key !== paintedKey) paint();
      }
    },
  };
}
