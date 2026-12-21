import type { Health, Projection } from "../api/bindings";
import { bytes, clamp, esc, num, unitLabel } from "../format";
import { bound, html } from "../lib/dom";
import { icon } from "../lib/icons";
import type { SettingsStore } from "../settings/store";
import { valueOf, type Store } from "../store";
import { sunOf } from "./header";

/** The words under the meter: the countdown to the grid, then how close the output is to the limit. */
export function meterCaption(watts: number, limitWatts: number, countdownSeconds: number | null): string {
  if (countdownSeconds !== null && countdownSeconds > 0) return `Connecting to the grid in ${countdownSeconds} s`;
  const fraction = limitWatts > 0 ? watts / limitWatts : 0;
  if (fraction < 0.02) return "Idle";
  if (fraction >= 0.97) return "At the inverter's limit";
  return `${Math.round(fraction * 100)}% of limit`;
}

export interface Pace {
  label: string;
  value: string | null;
  detail: string | null;
}

/** What the projection card says for each state of the projection. */
export function paceText(projection: Projection, decimals: number, unit: string): Pace {
  switch (projection.state) {
    case "on_pace":
      return {
        label: "On pace for",
        value: `≈ ${num(projection.expected_kwh, decimals)}`,
        detail: `likely ${num(projection.low_kwh, decimals)} – ${num(projection.high_kwh, decimals)} ${unit} by sunset`,
      };
    case "finished":
      return { label: "Finished at", value: num(projection.yield_kwh, decimals), detail: null };
    case "too_early":
      return { label: "On pace for", value: null, detail: `Projection from ${projection.from}` };
    default:
      return { label: "On pace for", value: null, detail: "Projection after 3 full days" };
  }
}

export interface FaultPill {
  label: string;
  code: string;
  title: string;
}

export interface ChipState {
  kind: "ok" | "warn" | "bad";
  text: string;
  title: string;
  pills: FaultPill[];
}

/** Labels, compact codes, and tooltips for active fault codes. */
export function faultPills(fault: Health["fault"]): FaultPill[] {
  return (fault?.codes ?? [])
    .map((entry) => {
      const code = entry.code.trim();
      const full = entry.label.trim() || code;
      if (!full) return null;
      const short = full.replace(/\s+fault$/i, "").trim() || full;
      const title =
        code && full !== code && full.toLowerCase() !== `fault code ${code.toLowerCase()}`
          ? `Code ${code}: ${full}`
          : full;
      return { label: short, code: code || short, title };
    })
    .filter((item): item is FaultPill => item !== null);
}

/** Tooltip text for the health chip, listing any reported fault or warning codes. */
export function statusTitle(kind: "ok" | "warn" | "bad", fault: Health["fault"]): string {
  if (kind === "ok") return "Healthy means the inverter reports no fault or warning codes.";
  const codes = fault?.codes
    .map((entry) => entry.label.trim() || entry.code.trim())
    .filter(Boolean)
    .join(", ");
  return `The inverter reports a ${kind === "bad" ? "fault" : "warning"}.${codes ? ` ${codes}.` : ""}`;
}

/** Status chip kind, text, tooltip, and active fault pills for a reading's health. */
export function healthChip(health: Health): ChipState {
  const severity = health.severity;
  const pills = faultPills(health.fault);
  const kind: ChipState["kind"] =
    severity === "fault" ? "bad" : severity === "warn" || pills.length > 0 ? "warn" : "ok";
  const mode = health.run_mode?.toLowerCase() === "normal" ? "Normal mode" : health.run_mode;
  const text =
    kind === "ok"
      ? `Healthy · ${mode ?? "Normal mode"}`
      : severity === "fault" || severity === "warn"
        ? (mode ?? (kind === "bad" ? "Fault reported" : "Warning reported"))
        : "Error reported";
  return { kind, text, title: statusTitle(kind, health.fault), pills };
}

export function mountHero(store: Store, settings: SettingsStore): { el: HTMLElement; update(): void } {
  const cfg = store.cfg;
  const el = html(`
    <section class="card hero loading" aria-label="Producing now">
      <div class="hero-top">
        <span class="chip" data-b="chip" data-kind="ok" tabindex="0" title="Healthy means the inverter reports no fault or warning codes.">
          <span data-b="chipIcon">${icon("check", 14, 2.6)}</span><span data-b="chipText">Waiting for the inverter</span>
        </span>
        <div class="hero-faults" data-b="faults" role="list" aria-label="Active fault codes" hidden></div>
        <span class="hero-sun" data-b="sun" hidden>
          <span class="sunmark rise" title="Sunrise">${icon("sunrise", 16)}<time data-b="rise"></time></span>
          <span class="sunmark set" title="Sunset">${icon("sunset", 16)}<time data-b="set"></time></span>
        </span>
      </div>
      <div class="hero-number"><span class="big" data-b="value">–</span><span class="unit">${unitLabel(cfg.hero.unit)}</span></div>
      <div class="meter">
        <div class="track" role="img" data-b="track" aria-label="Output against the inverter's limit"><div class="fill" data-b="fill"></div></div>
        <div class="meter-labels"><span data-b="caption">Waiting for the first reading</span><span data-b="limit"></span></div>
      </div>
      <hr>
      <div class="hero-foot">
        <div class="stat">
          <span class="lbl">Generated today</span>
          <span class="fig"><span data-b="yield">–</span><small>${unitLabel(cfg.dailyYield.unit)}</small></span>
        </div>
        <div class="stat right">
          <span class="lbl" data-b="paceLabel">On pace for</span>
          <span class="fig"><span data-b="pace">–</span><small data-b="paceUnit">${unitLabel(cfg.dailyYield.unit)}</small></span>
          <span class="sub" data-b="paceDetail"></span>
        </div>
      </div>
    </section>`);
  const chip = bound(el, "chip");
  const chipIcon = bound(el, "chipIcon");
  const chipText = bound(el, "chipText");
  const faultsEl = bound(el, "faults");
  const sun = bound(el, "sun");
  const rise = bound<HTMLTimeElement>(el, "rise");
  const set = bound<HTMLTimeElement>(el, "set");
  const value = bound(el, "value");
  const fill = bound(el, "fill");
  const track = bound(el, "track");
  const caption = bound(el, "caption");
  const limit = bound(el, "limit");
  const yieldEl = bound(el, "yield");
  const paceLabel = bound(el, "paceLabel");
  const pace = bound(el, "pace");
  const paceUnit = bound(el, "paceUnit");
  const paceDetail = bound(el, "paceDetail");

  return {
    el,
    update() {
      // On a phone or tablet the header has no room for the sun times, so they sit beside the status here.
      // They do not wait for the first reading: the server's times or the coordinates in Settings are enough.
      const today = sunOf(store, settings);
      sun.hidden = !today;
      if (today) {
        rise.textContent = today.rise;
        set.textContent = today.set;
        rise.dateTime = today.rise;
        set.dateTime = today.set;
      }

      const now = store.now;
      const reading = now?.reading;
      if (!now || !reading) return;
      el.classList.remove("loading");

      const state = healthChip(reading.health);
      chip.dataset.kind = state.kind;
      chipIcon.innerHTML = icon(state.kind === "ok" ? "check" : "alert", 14, 2.4);
      chipText.textContent = state.text;
      chip.title = state.title;
      faultsEl.hidden = state.pills.length === 0;
      faultsEl.dataset.kind = state.kind;
      const faultsKey = `${state.kind}:${state.pills.map((pill) => `${pill.label}\0${pill.code}\0${pill.title}`).join("\n")}`;
      if (faultsEl.dataset.key !== faultsKey) {
        faultsEl.dataset.key = faultsKey;
        faultsEl.innerHTML = state.pills
          .map(
            (pill) =>
              `<span class="fault-pill" role="listitem" tabindex="0" title="${esc(pill.title)}"><span class="fp-label">${esc(pill.label)}</span><span class="fp-code">${esc(pill.code)}</span></span>`,
          )
          .join("");
      }

      value.textContent = num(valueOf(reading, cfg.hero.key), cfg.hero.decimals);
      const delivered = valueOf(reading, cfg.output.key) ?? 0;
      const countdown = cfg.countdown ? valueOf(reading, cfg.countdown.key) : null;
      const fraction = cfg.limitW > 0 ? clamp(delivered / cfg.limitW, 0, 1) : 0;
      const prevWidth = parseFloat(fill.style.width) || 0;
      const nextWidth = Number((fraction * 100).toFixed(1));
      if (Math.abs(nextWidth - prevWidth) > 0.05) {
        track.dataset.dir = nextWidth > prevWidth ? "up" : "down";
        window.clearTimeout(Number(track.dataset.t));
        track.dataset.t = String(window.setTimeout(() => delete track.dataset.dir, 2200));
      }
      fill.style.width = `${nextWidth}%`;
      // The colour ramp spans the whole track, so a short fill shows only its low end.
      fill.style.backgroundSize = `${fraction > 0 ? (100 / fraction).toFixed(1) : 100}% 100%`;
      caption.textContent = meterCaption(delivered, cfg.limitW, countdown);
      track.setAttribute("aria-label", `${caption.textContent}. ${num(delivered)} W delivered of ${num(cfg.limitW)} W.`);
      limit.textContent = cfg.limitW > 0 ? `${num(cfg.limitW / 1000, 2)} kW limit` : "";

      const dailyYield = valueOf(reading, cfg.dailyYield.key);
      yieldEl.textContent = num(dailyYield, cfg.dailyYield.decimals);

      const text = paceText(now.projection, cfg.dailyYield.decimals, unitLabel(cfg.dailyYield.unit));
      paceLabel.textContent = text.label;
      pace.textContent = text.value ?? "";
      paceUnit.hidden = text.value === null;
      paceDetail.textContent = text.detail ?? "";
    },
  };
}

/** Kept with the hero so the footer can describe the stored history the same way. */
export function historyLine(stored: number, storageBytes: number): string {
  return `${stored.toLocaleString()} readings · ${bytes(storageBytes)}`;
}
