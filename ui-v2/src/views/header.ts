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

let nextMarkId = 0;

/** Brand mark SVG from icon-master.svg without the outer square canvas, with per-instance IDs so live and snapshot headers do not collide. */
function brandMark(): string {
  const id = `solax-mark-${++nextMarkId}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="32 32 448 448">
<defs>
<linearGradient id="${id}-cell" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--logoCell0)"/><stop offset=".5" style="stop-color:var(--logoCell1)"/><stop offset="1" style="stop-color:var(--logoCell2)"/></linearGradient>
<radialGradient id="${id}-glint" cx=".22" cy=".18" r=".75"><stop offset="0" style="stop-color:var(--logoGlint0);stop-opacity:.8"/><stop offset=".35" style="stop-color:var(--logoGlint1);stop-opacity:.32"/><stop offset="1" style="stop-color:var(--logoGlint2);stop-opacity:0"/></radialGradient>
<clipPath id="${id}-o"><path d="M172 138H340L374 172V340L340 374H172L138 340V172Z"/></clipPath>
<filter id="${id}-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="26"/></filter>
<filter id="${id}-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3"/></filter>
</defs>
<circle cx="256" cy="256" r="140" style="fill:var(--logoGlow);opacity:var(--logoGlowOp)" filter="url(#${id}-blur)"/>
<path d="M256.00 80.00L256.00 60.00M271.34 80.67L272.39 68.72M286.56 82.67L288.65 70.86M301.55 86.00L304.66 74.41M316.20 90.61L320.30 79.34M330.38 96.49L335.45 85.61M344.00 103.58L354.00 86.26M356.95 111.83L363.83 102.00M369.13 121.18L376.84 111.98M380.45 131.55L388.94 123.06M390.82 142.87L400.02 135.16M400.17 155.05L410.00 148.17M408.42 168.00L425.74 158.00M415.51 181.62L426.39 176.55M421.39 195.80L432.66 191.70M426.00 210.45L437.59 207.34M429.33 225.44L441.14 223.35M431.33 240.66L443.28 239.61M432.00 256.00L452.00 256.00M431.33 271.34L443.28 272.39M429.33 286.56L441.14 288.65M426.00 301.55L437.59 304.66M421.39 316.20L432.66 320.30M415.51 330.38L426.39 335.45M408.42 344.00L425.74 354.00M400.17 356.95L410.00 363.83M390.82 369.13L400.02 376.84M380.45 380.45L388.94 388.94M369.13 390.82L376.84 400.02M356.95 400.17L363.83 410.00M344.00 408.42L354.00 425.74M330.38 415.51L335.45 426.39M316.20 421.39L320.30 432.66M301.55 426.00L304.66 437.59M286.56 429.33L288.65 441.14M271.34 431.33L272.39 443.28M256.00 432.00L256.00 452.00M240.66 431.33L239.61 443.28M225.44 429.33L223.35 441.14M210.45 426.00L207.34 437.59M195.80 421.39L191.70 432.66M181.62 415.51L176.55 426.39M168.00 408.42L158.00 425.74M155.05 400.17L148.17 410.00M142.87 390.82L135.16 400.02M131.55 380.45L123.06 388.94M121.18 369.13L111.98 376.84M111.83 356.95L102.00 363.83M103.58 344.00L86.26 354.00M96.49 330.38L85.61 335.45M90.61 316.20L79.34 320.30M86.00 301.55L74.41 304.66M82.67 286.56L70.86 288.65M80.67 271.34L68.72 272.39M80.00 256.00L60.00 256.00M80.67 240.66L68.72 239.61M82.67 225.44L70.86 223.35M86.00 210.45L74.41 207.34M90.61 195.80L79.34 191.70M96.49 181.62L85.61 176.55M103.58 168.00L86.26 158.00M111.83 155.05L102.00 148.17M121.18 142.87L111.98 135.16M131.55 131.55L123.06 123.06M142.87 121.18L135.16 111.98M155.05 111.83L148.17 102.00M168.00 103.58L158.00 86.26M181.62 96.49L176.55 85.61M195.80 90.61L191.70 79.34M210.45 86.00L207.34 74.41M225.44 82.67L223.35 70.86M240.66 80.67L239.61 68.72" style="stroke:var(--logoTick)" stroke-width="3.5" stroke-linecap="round" fill="none"/>
<circle cx="256" cy="256" r="160" fill="none" style="stroke:var(--logoRing)" stroke-width="2"/>
<path d="M256.0 44.0A212 212 0 1 1 46.1 285.5" fill="none" style="stroke:var(--logoArc)" stroke-width="9" stroke-linecap="round" filter="url(#${id}-soft)" opacity=".7"/>
<path d="M256.0 44.0A212 212 0 1 1 46.1 285.5" fill="none" style="stroke:var(--logoArc)" stroke-width="7" stroke-linecap="round"/>
<circle cx="256.0" cy="44.0" r="7" style="fill:var(--logoArc)"/><circle cx="46.1" cy="285.5" r="11" style="fill:var(--logoSun)"/>
<path d="M172 138H340L374 172V340L340 374H172L138 340V172Z" fill="url(#${id}-cell)"/>
<g clip-path="url(#${id}-o)">
<path d="M166 138V374M196 138V374M226 138V374M256 138V374M286 138V374M316 138V374M346 138V374" style="stroke:var(--logoGrid)" stroke-width="2"/>
<path d="M138 204H374M138 308H374" style="stroke:var(--logoBus)" stroke-width="6"/>
<path d="M138 138H374V374H138Z" fill="url(#${id}-glint)"/>
</g>
<path d="M172 138H340L374 172V340L340 374H172L138 340V172Z" fill="none" style="stroke:var(--logoFrame)" stroke-width="4" stroke-linejoin="round"/>
</svg>`;
}

/** Today's sunrise and sunset as clock times, or null when neither the server nor Settings can say. */
export function sunOf(store: Store, settings: SettingsStore): { rise: string; set: string } | null {
  let rises = store.now?.sunrise_at ?? null;
  let sets = store.now?.sunset_at ?? null;
  // A server that sends no sun times leaves them to the coordinates from Settings.
  if ((rises === null || sets === null) && settings.app.lat !== null && settings.app.lon !== null) {
    const computed = sunTimes(store.today, settings.app.lat, settings.app.lon);
    rises = computed.rise;
    sets = computed.set;
  }
  if (rises === null || sets === null) return null;
  return { rise: clock(rises, store.cfg.timezone), set: clock(sets, store.cfg.timezone) };
}

export function mountHeader(
  store: Store,
  settings: SettingsStore,
  onSnapshot?: () => void,
): { el: HTMLElement; update(): void; tick(): void; setScreen(name: string): void } {
  const el = html(`
    <header class="topbar">
      <div class="brand">
        <span class="mark" aria-hidden="true">${brandMark()}</span>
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
        <div class="pill" data-b="link" data-kind="idle" role="status"><span class="dot"></span><span class="sleepico" aria-hidden="true">${icon("moon", 18)}</span><span data-b="linkText">Connecting</span></div>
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
      const sunToday = sunOf(store, settings);
      sun.hidden = !sunToday;
      if (sunToday) {
        rise.textContent = sunToday.rise;
        set.textContent = sunToday.set;
        rise.dateTime = rise.textContent;
        set.dateTime = set.textContent;
      }
      tick();
    },
  };
}
