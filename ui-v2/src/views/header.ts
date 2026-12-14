import { clock } from "../format";
import { bound, html, recall, remember } from "../lib/dom";
import { icon } from "../lib/icons";
import { sunTimes } from "../settings/sun";
import type { SettingsStore } from "../settings/store";
import type { Store } from "../store";

const PRIVACY_KEY = "solax.v2.hide-identifiers";

/** Whether the inverter's serial number is hidden. Header and footer share it. */
export const privacy = {
  hidden: recall(PRIVACY_KEY) !== "false",
  set(hidden: boolean): void {
    this.hidden = hidden;
    remember(PRIVACY_KEY, String(hidden));
    window.dispatchEvent(new CustomEvent("solax:privacy"));
  },
};

/** "3 s", "4 min", "2 h": how long ago, in the shortest honest form. */
export function ago(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

export type LinkKind = "ok" | "warn" | "bad" | "idle";

export interface LinkState {
  kind: LinkKind;
  text: string;
}

/** What the status pill says, from the connection, the inverter's sleep and the age of the last reading. */
export function linkState(input: {
  link: "connecting" | "live" | "troubled";
  sleeping: boolean;
  resumesAt: number | null;
  ageSeconds: number | null;
  intervalSeconds: number;
  timezone: string;
}): LinkState {
  if (input.link === "troubled") return { kind: "bad", text: "Reconnecting" };
  if (input.sleeping) {
    return { kind: "idle", text: input.resumesAt ? `Asleep · resumes ${clock(input.resumesAt, input.timezone)}` : "Asleep" };
  }
  if (input.ageSeconds === null) return { kind: "idle", text: "Connecting" };
  if (input.ageSeconds > Math.max(30, input.intervalSeconds * 6)) return { kind: "warn", text: `Stale · ${ago(input.ageSeconds)} ago` };
  return { kind: "ok", text: `Live · ${ago(input.ageSeconds)} ago` };
}

const TABS: Array<[string, string, boolean]> = [
  ["home", "Home", true],
  ["month", "Month", true],
  ["year", "Year", true],
  ["savings", "Savings", true],
  ["readings", "Readings", true],
  ["health", "Health", true],
];

export function mountHeader(
  store: Store,
  settings: SettingsStore,
  onSnapshot?: () => void,
): { el: HTMLElement; update(): void; tick(): void; setScreen(name: string): void } {
  const el = html(`
    <header class="topbar">
      <div class="brand">
        <span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="#14100A" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></span>
        <div class="brand-copy"><h1>SolaX Monitor</h1><p data-b="subtitle"></p></div>
      </div>
      <nav class="tabs" aria-label="Screens">
        ${TABS.map(([name, label, live]) => (live
          ? `<a class="tab" data-tab="${name}" href="${name === "home" ? "#/" : "#/" + name}">${icon(name, 16)}<span>${label}</span></a>`
          : `<span class="tab off" aria-disabled="true" title="Not in this version yet">${icon(name, 16)}<span>${label}</span></span>`)).join("")}
      </nav>
      <div class="status">
        <div class="pill suntimes" data-b="sun" hidden>
          <span class="sunmark rise" title="Sunrise">${icon("sunrise", 18)}<time data-b="rise"></time></span>
          <span class="sunmark set" title="Sunset">${icon("sunset", 18)}<time data-b="set"></time></span>
        </div>
        <div class="pill" data-b="link" data-kind="idle" role="status"><span class="dot"></span><span class="sleepico" aria-hidden="true">${icon("moon", 15, 1.9)}</span><span data-b="linkText">Connecting</span></div>
        <button type="button" class="iconbtn snap-hdr-btn" data-b="snapshot" aria-label="Share a snapshot" title="Share a snapshot">${icon("camera", 18)}</button>
        <button type="button" class="iconbtn" data-b="privacy"></button>
        <a class="iconbtn" data-tab="settings" href="#/settings" aria-label="Settings" title="Settings">${icon("sliders", 18)}</a>
      </div>
      <nav class="tabbar" aria-label="Screens">
        ${TABS.map(([name, label]) => `<a class="tabbtn" data-tab="${name}" href="${name === "home" ? "#/" : "#/" + name}">${icon(name, 20)}<span>${label}</span></a>`).join("")}
      </nav>
    </header>`);
  const subtitle = bound(el, "subtitle");
  const sun = bound(el, "sun");
  const rise = bound<HTMLTimeElement>(el, "rise");
  const set = bound<HTMLTimeElement>(el, "set");
  const link = bound(el, "link");
  const linkText = bound(el, "linkText");
  const toggle = bound<HTMLButtonElement>(el, "privacy");
  const snapBtn = bound<HTMLButtonElement>(el, "snapshot");
  subtitle.textContent = `Local network · polling every ${store.cfg.intervalSeconds} s`;

  snapBtn.addEventListener("click", () => onSnapshot?.());

  const paintPrivacy = () => {
    toggle.innerHTML = icon(privacy.hidden ? "eyeOff" : "eye", 18);
    toggle.setAttribute("aria-pressed", String(privacy.hidden));
    const label = privacy.hidden ? "Show the inverter number" : "Hide the inverter number";
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
  };
  paintPrivacy();
  // Settings can change it too.
  window.addEventListener("solax:privacy", paintPrivacy);
  toggle.addEventListener("click", () => {
    privacy.set(!privacy.hidden);
    paintPrivacy();
  });

  const narrow = window.matchMedia ? window.matchMedia("(max-width: 480px)") : null;
  const tick = () => {
    const age = store.lastReadingMs ? (Date.now() - store.lastReadingMs) / 1000 : null;
    const state = linkState({
      link: store.link,
      sleeping: store.sleeping,
      resumesAt: store.resumesAt,
      ageSeconds: age,
      intervalSeconds: store.cfg.intervalSeconds,
      timezone: store.cfg.timezone,
    });
    link.dataset.kind = state.kind;
    link.dataset.sleep = String(store.sleeping);
    if (store.sleeping) {
      link.setAttribute("aria-label", state.text);
      link.title = state.text;
    } else {
      link.removeAttribute("aria-label");
      link.removeAttribute("title");
    }
    // The phone design says "Live · 3 s": there is no room for "ago" beside the two buttons.
    const text = narrow?.matches ? state.text.replace(" ago", "") : state.text;
    if (linkText.textContent !== text) linkText.textContent = text;
  };

  return {
    el,
    tick,
    setScreen(name) {
      document.body.dataset.screen = name;
      for (const tab of el.querySelectorAll<HTMLElement>("[data-tab]")) {
        if (tab.dataset.tab === name) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      }
    },
    update() {
      const now = store.now;
      let rises = now?.sunrise_at ?? null;
      let sets = now?.sunset_at ?? null;
      // A server that sends no sun times leaves them to the coordinates from Settings.
      if ((!rises || !sets) && settings.app.lat !== null && settings.app.lon !== null) {
        const computed = sunTimes(store.today, settings.app.lat, settings.app.lon);
        rises = computed.rise;
        sets = computed.set;
      }
      const hasSun = Boolean(rises && sets);
      sun.hidden = !hasSun;
      if (hasSun) {
        rise.textContent = clock(rises as number, store.cfg.timezone);
        set.textContent = clock(sets as number, store.cfg.timezone);
        rise.dateTime = rise.textContent;
        set.dateTime = set.textContent;
      }
      tick();
    },
  };
}
