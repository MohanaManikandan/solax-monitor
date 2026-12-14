/**
 * Settings (#/settings[/section]). One draft of every field; Save turns it into the two stored
 * records (see settings/form.ts), Discard throws it away. Desktop: a section list beside one
 * section at a time. Phone: an index of sections with their current values, then one section
 * per page with Save and Discard pinned at the bottom.
 */
import { esc, shortDate } from "../format";
import { bound, html } from "../lib/dom";
import { icon } from "../lib/icons";
import type { SettingsPage } from "../lib/route";
import { applyForm, buildForm, group, isDirty, parseNumber, sectionOf, SECTIONS, summaryOf, validate, type Errors, type Form, type SectionId } from "../settings/form";
import type { SettingsStore } from "../settings/store";
import type { Store } from "../store";
import { privacy } from "./header";

export interface SettingsView {
  el: HTMLElement;
  show(page: SettingsPage | null): void;
  hide(): void;
  update(): void;
}

interface FieldSpec {
  key: string;
  label: string;
  unit?: string;
  hint?: string;
  /** Left out on the phone, as the design does. */
  deskHint?: boolean;
  deskOnly?: boolean;
  ro?: boolean;
}

const hint = (text: string | undefined, desk = false, id = "") => (text ? `<span class="st-h${desk ? " dk" : ""}"${id ? ` data-h="${id}"` : ""}>${esc(text)}</span>` : "");
const err = (key: string) => `<span class="st-e" data-e="${key}" role="alert" hidden></span>`;

const field = (spec: FieldSpec) => `
  <label class="st-f${spec.deskOnly ? " dk" : ""}">
    <span class="st-l">${esc(spec.label)}</span>
    <span class="st-in" data-w="${spec.key}"><input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" data-f="${spec.key}" aria-label="${esc(spec.label)}"${spec.ro ? " readonly tabindex=-1" : ""}>${spec.unit ? `<span class="st-u">${esc(spec.unit)}</span>` : ""}</span>
    ${hint(spec.hint, spec.deskHint)}${err(spec.key)}
  </label>`;

const dateField = (key: string, label: string, hintText?: string, desk = false) => `
  <label class="st-f">
    <span class="st-l">${esc(label)}</span>
    <span class="st-in st-date" data-w="${key}"><span class="st-v" data-v="${key}"></span><input type="date" data-f="${key}" aria-label="${esc(label)}"></span>
    ${hint(hintText, desk)}${err(key)}
  </label>`;

const readOnly = (label: string, key: string, hintText?: string, desk = false) => `
  <div class="st-f">
    <span class="st-l">${esc(label)}</span>
    <span class="st-in ro"><span class="st-v" data-ro="${key}"></span><span class="st-u" data-rou="${key}"></span></span>
    ${hint(hintText, desk)}
  </div>`;

const seg = (key: string, label: string, options: Array<[string, string]>, hintText?: string) => `
  <div class="st-f st-segf">
    <span class="st-l" id="l-${key}">${esc(label)}</span>
    <div class="st-seg" role="group" aria-labelledby="l-${key}" data-seg="${key}">${options.map(([value, text]) => `<button type="button" data-val="${value}" aria-pressed="false">${esc(text)}</button>`).join("")}</div>
    ${hint(hintText)}
  </div>`;

const toggle = (key: string, label: string, text: string) => `
  <div class="st-trow">
    <div class="st-tcopy"><span class="st-tl" id="l-${key}">${esc(label)}</span><span class="st-h">${esc(text)}</span></div>
    <button type="button" class="st-sw" role="switch" aria-checked="false" aria-labelledby="l-${key}" data-sw="${key}"><i></i></button>
  </div>`;

const card = (id: SectionId, body: string) => {
  const info = SECTIONS.find((section) => section.id === id)!;
  return `<div class="st-sec" data-sec="${id}"><section class="card st-card" aria-label="${esc(info.label)}"><div class="st-ch"><h2>${esc(info.label)}</h2><span>${esc(info.sub)}</span></div>${body}</section></div>`;
};

const SYSTEM = `
  <div class="st-grid">
    ${field({ key: "ratingW", label: "Inverter rating (AC)", unit: "W", hint: "The most the inverter can export." })}
    ${field({ key: "arrayKw", label: "Array size (DC)", unit: "kWp", hint: "Total panel capacity. Used for expected output and the network charge." })}
    <label class="st-f"><span class="st-l">Chart limit line</span>
      <span class="st-in st-select"><select data-f="limitSource" aria-label="Chart limit line"><option value="server"></option><option value="array"></option><option value="rating"></option></select>${icon("next", 16)}</span>
      ${hint("Pick which the power chart shows. The server limit is what the inverter reports.")}</label>
    ${field({ key: "systemCost", label: "System cost", unit: "₹", hint: "For the payback bar on Savings." })}
    ${dateField("commissioned", "Commissioned on", "Lifetime figures start from here.")}
    ${dateField("cleaned", "Panels last cleaned", "Also set from the Health page.")}
  </div>`;

const TARIFF = `
  <div class="st-notslab">
    <div class="st-grid">
      ${readOnly("Service provider", "provider", "The only provider for now. More will be added later.", true)}
      ${seg("tariff", "Tariff type", [["slabs", "Slabs"], ["flat", "Flat rate"]], "Pick one. Savings uses it everywhere.")}
    </div>
    <div class="st-grid">
      ${seg("cycleMonths", "Billing cycle length", [["1", "Monthly"], ["2", "Bi-monthly"]])}
      ${dateField("cycleStart", "Cycle starts", "The first day of the current cycle.", true)}
      ${field({ key: "banked0", label: "Banked units brought in", unit: "units", hint: "Credit TNEB already shows on your last bill." })}
      ${field({ key: "capacityKw", label: "Commissioned plant size (PV)", unit: "kW", hint: "Sanctioned by utility (e.g. 3 kW). Networking charges use this.", deskHint: true })}
      ${field({ key: "cuf", label: "CUF", unit: "%", hint: "TNERC standard. Used to estimate units generated.", deskHint: true })}
      <label class="st-f"><span class="st-l">Network charge rate</span>
        <span class="st-in" data-w="networkRate"><input type="text" inputmode="decimal" autocomplete="off" data-f="networkRate" aria-label="Network charge rate"><span class="st-u">₹ per unit</span></span>
        <span class="st-h dk" data-b="netHint"></span>${err("networkRate")}</label>
      ${field({ key: "gst", label: "Network charge GST", unit: "%", hint: "0% unless GST is billed on top.", deskHint: true })}
      <div data-b="flatBox" class="st-f-wide" hidden>${field({ key: "flatRate", label: "Flat rate", unit: "₹ per unit", hint: "Every unit is billed at this rate." })}</div>
    </div>
  </div>
  <a class="st-slabrow" href="#/settings/slabs"><span>Slab rates</span><span><b data-b="slabCount"></b> ${icon("next", 16)}</span></a>
  <div class="st-slabblock" data-b="slabBlock">
    <div class="st-slabs" role="table" aria-label="Slab rates" data-b="slabTable"></div>
    <span class="st-e" data-e="slabs" role="alert" hidden></span>
    <span class="st-h st-note">Slab rates are starting values. Check them against your latest bill. Excess units are banked against future bills and never paid in cash.</span>
  </div>
  <span class="st-h st-note" data-b="flatNote" hidden>Excess units are banked against future bills and never paid in cash.</span>`;

const IMPACT = `
  <div class="st-grid">
    ${field({ key: "gridKg", label: "Grid emissions", unit: "kg CO₂ / kWh", hint: "India grid average." })}
    ${field({ key: "treeKg", label: "Tree absorption", unit: "kg CO₂ / year" })}
    ${field({ key: "carKg", label: "Car emissions", unit: "kg CO₂ / km" })}
  </div>`;

const LOCATION = `
  <div class="st-grid">
    <label class="st-f"><span class="st-l">Coordinates</span>
      <span class="st-in" data-w="coords"><input type="text" inputmode="text" autocomplete="off" spellcheck="false" placeholder="Add latitude, longitude" data-f="coords" aria-label="Coordinates"></span>
      ${hint("Only used for sun times and weather.")}${err("coords")}</label>
    ${readOnly("Time zone", "tz", "Set by the server.")}
  </div>`;

const DATA = `
  <div class="st-grid">
    ${readOnly("Polling interval", "poll", "Set by the server.")}
    ${readOnly("Inverter address", "address", "Hidden while privacy mode is on.")}
  </div>
  <div class="st-btns">
    <button type="button" class="st-btn" disabled title="Arrives with Share and Export">${icon("download", 16)} Export data as CSV…</button>
    <button type="button" class="st-btn" data-b="snap">${icon("camera", 16)} Take a full-page snapshot…</button>
  </div>
  <span class="st-h st-note">Range export arrives with Share and Export. Today's CSV is still on the footer of Home.</span>`;

const DISPLAY = `
  <div class="st-list">
    <div class="st-trow"><span class="st-tl" id="l-theme">Theme</span>
      <div class="st-seg sm" role="group" aria-labelledby="l-theme" data-seg="theme"><button type="button" data-val="auto" aria-pressed="false">Auto</button><button type="button" data-val="light" aria-pressed="false">Light</button><button type="button" data-val="dark" aria-pressed="false">Dark</button></div></div>
    ${toggle("hide", "Hide identifiers", "Blurs serial number and inverter address on screen and in snapshots.")}
    ${toggle("hour24", "24-hour time", "Used in charts, ticks and exports.")}
  </div>`;

const BODIES: Record<SectionId, string> = { system: SYSTEM, tariff: TARIFF, impact: IMPACT, location: LOCATION, data: DATA, display: DISPLAY };

const clone = (form: Form): Form => JSON.parse(JSON.stringify(form)) as Form;

export function mountSettings(store: Store, settings: SettingsStore, onSnapshot?: () => void): SettingsView {
  const cfg = store.cfg;
  const subHint = settings.readOnly
    ? "Read-only server"
    : settings.hasServerSync
      ? "Stored on server"
      : "Stored on this device";

  const el = html(`
    <div class="st" hidden data-view="section" data-dirty="false">
      <div class="st-titles"><h2 class="st-title">Settings</h2><span class="st-sub" data-b="sub" aria-live="polite">${subHint}</span></div>
      <div class="st-top">
        <a class="st-back" data-b="back" href="#/settings">${icon("prev", 20)}<span data-b="backText">Settings</span></a>
        <h2 data-b="mtitle">Settings</h2>
      </div>
      <div class="st-body">
        <nav class="st-nav" aria-label="Settings sections">
          ${SECTIONS.map((section) => `<a href="#/settings/${section.id}" data-nav="${section.id}"><span>${esc(section.label)}</span><span>${esc(section.sub)}</span></a>`).join("")}
        </nav>
        <div class="st-main">
          <div class="st-index">
            <p class="st-intro">Tap a section to change it. ${subHint}.</p>
            <div class="st-group">${SECTIONS.map((section) => `<a class="st-row" href="#/settings/${section.id}"><span class="st-ico">${icon(section.icon, 18)}</span><span class="st-rc"><b>${esc(section.label)}</b><span data-sum="${section.id}"></span></span><span class="st-chev">${icon("next", 18)}</span></a>`).join("")}</div>
            <div class="st-group">
              <div class="st-row off" aria-disabled="true"><span class="st-ico">${icon("download", 18)}</span><span class="st-rc"><b>Export data</b><span>CSV · choose range and columns</span></span><span class="st-chev">${icon("next", 18)}</span></div>
              <button type="button" class="st-row" data-b="snapRow"><span class="st-ico">${icon("camera", 18)}</span><span class="st-rc"><b>Share a snapshot</b><span>Full-page image of the dashboard</span></span><span class="st-chev">${icon("next", 18)}</span></button>
            </div>
          </div>
          <div class="st-secs">${SECTIONS.map((section) => card(section.id, BODIES[section.id])).join("")}</div>
          <div class="st-save" data-b="save" role="group" aria-label="Unsaved changes">
            <span class="st-un"><i></i>Unsaved changes</span>
            <div class="st-sb"><button type="button" class="st-btn" data-b="discard">Discard</button><button type="button" class="st-btn primary" data-b="commit">${icon("check", 16)} Save changes</button></div>
          </div>
        </div>
      </div>
    </div>`);

  const b = <T extends HTMLElement = HTMLElement>(name: string) => bound<T>(el, name);
  const mobile = window.matchMedia ? window.matchMedia("(max-width: 899px)") : null;
  const inputs = (key: string) => [...el.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[data-f="${key}"]`)];

  let page: SettingsPage | null = null;
  let visible = false;
  let baseline: Form;
  let form: Form;
  let errors: Errors = {};
  const editing = new Set<number>();
  let savedTimer = 0;

  const fresh = (): Form => buildForm({ app: settings.app, savings: settings.savings, base: settings.base, hide: privacy.hidden });
  const reset = () => {
    baseline = fresh();
    form = clone(baseline);
    errors = {};
    editing.clear();
  };
  reset();

  const dirty = () => isDirty(form, baseline);

  // ---- drawing the draft ------------------------------------------------

  const slabText = (index: number): string => {
    const up = parseNumber(form.slabs[index].upTo);
    return Number.isFinite(up) ? group(up) : "?";
  };
  const fromOf = (index: number): string => {
    if (index === 0) return "1";
    const up = parseNumber(form.slabs[index - 1].upTo);
    return Number.isFinite(up) ? group(up + 1) : "?";
  };

  const paintSlabs = () => {
    const last = form.slabs.length - 1;
    b("slabCount").textContent = `${form.slabs.length} slabs`;
    b("slabTable").innerHTML =
      `<div class="st-sh" role="row"><span>Units per cycle</span><span class="r">₹ per unit</span><span></span></div>` +
      form.slabs
        .map((slab, index) => {
          const open = editing.has(index);
          const rate = parseNumber(slab.rate);
          const label = index === last ? `Above ${fromOf(index) === "?" ? "?" : group(parseNumber(form.slabs[index - 1].upTo))}` : open
            ? `${fromOf(index)} – <input type="text" inputmode="numeric" data-up="${index}" value="${esc(slab.upTo)}" aria-label="Slab ${index + 1} last unit">`
            : `${fromOf(index)} – ${slabText(index)}`;
          const price = open
            ? `<input type="text" inputmode="decimal" data-rate="${index}" value="${esc(slab.rate)}" aria-label="Slab ${index + 1} rate">`
            : `<b>${rate === 0 ? "Free" : Number.isFinite(rate) ? `₹${rate.toFixed(2)}` : "?"}</b>`;
          return `<div class="st-sr${errors[`slab${index}`] ? " bad" : ""}" role="row"><span class="st-su">${label}</span><span class="r">${price}</span><button type="button" class="st-edit" data-edit="${index}" aria-label="${open ? "Done with" : "Edit"} slab ${index + 1}">${open ? "Done" : "Edit"}</button></div>`;
        })
        .join("");
  };

  const paintErrors = () => {
    for (const node of el.querySelectorAll<HTMLElement>("[data-e]")) {
      const key = node.dataset.e as string;
      const text = key === "slabs" ? Object.entries(errors).find(([name]) => name.startsWith("slab"))?.[1] : errors[key];
      node.hidden = !text;
      node.textContent = text ?? "";
    }
    for (const wrap of el.querySelectorAll<HTMLElement>("[data-w]")) {
      if (errors[wrap.dataset.w as string]) wrap.setAttribute("data-bad", "");
      else wrap.removeAttribute("data-bad");
    }
  };

  const paintDerived = () => {
    const array = parseNumber(form.arrayKw);
    const rating = parseNumber(form.ratingW);
    const options = el.querySelector<HTMLSelectElement>('[data-f="limitSource"]')!.options;
    options[0].textContent = `Server limit · ${(settings.base.limitW / 1000).toFixed(2)} kW`;
    options[1].textContent = `Array size · ${Number.isFinite(array) ? array.toFixed(2) : "–"} kW`;
    options[2].textContent = `Inverter rating · ${Number.isFinite(rating) ? (rating / 1000).toFixed(2) : "–"} kW`;
    for (const node of el.querySelectorAll<HTMLElement>("[data-v]")) {
      const key = node.dataset.v as keyof Form;
      const value = form[key] as string;
      node.textContent = value ? shortDate(value) : "Set a date";
      node.classList.toggle("empty", !value);
    }
    const gstVal = parseNumber(form.gst);
    const gstPct = Number.isFinite(gstVal) ? gstVal : Math.round(settings.savings.gst * 100);
    b("netHint").textContent = gstPct > 0
      ? `Domestic up to 10 kW pays ${Math.round(settings.savings.domesticShare * 100)}% of it, plus ${gstPct}% GST.`
      : `Domestic up to 10 kW pays ${Math.round(settings.savings.domesticShare * 100)}% of it.`;
    const flat = form.tariff === "flat";
    b("flatBox").hidden = !flat;
    b("slabBlock").classList.toggle("flat", flat);
    b("flatNote").hidden = !flat;
    el.querySelector<HTMLElement>(".st-slabrow")!.hidden = flat;
    for (const section of SECTIONS) {
      const node = el.querySelector<HTMLElement>(`[data-sum="${section.id}"]`)!;
      node.textContent = summaryOf(section.id, { form, savings: { ...settings.savings, tariff: form.tariff, cycleMonths: form.cycleMonths, flatRate: parseNumber(form.flatRate) || 0 }, interval: cfg.intervalSeconds });
    }
    const serial = store.registry.site.inverter_serial || "unknown";
    b("save").dataset.state = dirty() ? "dirty" : "clean";
    el.dataset.dirty = String(dirty());
    for (const button of [b<HTMLButtonElement>("discard"), b<HTMLButtonElement>("commit")]) {
      button.disabled = !dirty() || (button.dataset.b === "commit" && settings.readOnly);
    }
    el.querySelector<HTMLElement>('[data-ro="address"]')!.textContent = privacy.hidden ? "•".repeat(Math.max(10, serial.length)) : serial;
  };

  const fill = () => {
    for (const control of el.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-f]")) {
      const key = control.dataset.f as keyof Form;
      if (document.activeElement !== control) control.value = String(form[key] ?? "");
    }
    for (const group of el.querySelectorAll<HTMLElement>("[data-seg]")) {
      const key = group.dataset.seg as keyof Form;
      for (const button of group.querySelectorAll<HTMLButtonElement>("button")) button.setAttribute("aria-pressed", String(button.dataset.val === String(form[key])));
    }
    for (const sw of el.querySelectorAll<HTMLButtonElement>("[data-sw]")) sw.setAttribute("aria-checked", String(Boolean(form[sw.dataset.sw as keyof Form])));
    const providerName = (store.registry as { site: { provider_name?: string | null } }).site.provider_name;
    el.querySelector<HTMLElement>('[data-ro="provider"]')!.textContent = providerName || "TNEB · Tamil Nadu";
    el.querySelector<HTMLElement>('[data-ro="tz"]')!.textContent = timezoneLabel(cfg.timezone);
    el.querySelector<HTMLElement>('[data-ro="poll"]')!.textContent = String(cfg.intervalSeconds);
    el.querySelector<HTMLElement>('[data-rou="poll"]')!.textContent = "seconds";
    paintSlabs();
    paintErrors();
    paintDerived();
  };

  // ---- which page is showing -------------------------------------------

  const layout = () => {
    const small = Boolean(mobile?.matches);
    let active: SectionId | null;
    let sub = "";
    if (page === null) active = small ? null : "system";
    else if (page === "slabs") {
      active = "tariff";
      sub = small ? "slabs" : "";
    } else active = page;
    el.dataset.view = active === null ? "index" : "section";
    if (sub) el.dataset.sub = sub;
    else delete el.dataset.sub;
    for (const section of el.querySelectorAll<HTMLElement>("[data-sec]")) {
      if (section.dataset.sec === active) section.setAttribute("data-active", "");
      else section.removeAttribute("data-active");
    }
    for (const link of el.querySelectorAll<HTMLElement>("[data-nav]")) {
      if (link.dataset.nav === active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    const info = SECTIONS.find((section) => section.id === active);
    b("mtitle").textContent = sub ? "Slab rates" : info ? info.label : "Settings";
    b("backText").textContent = sub ? "Electricity tariff" : "Settings";
    b<HTMLAnchorElement>("back").href = sub ? "#/settings/tariff" : "#/settings";
  };

  // ---- editing ----------------------------------------------------------

  const touch = (key: string) => {
    if (errors[key]) {
      delete errors[key];
      paintErrors();
    }
    paintDerived();
  };

  el.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement;
    if (target.dataset.f) {
      const key = target.dataset.f as keyof Form;
      (form as unknown as Record<string, unknown>)[key] = target.value;
      touch(key);
    } else if (target.dataset.up || target.dataset.rate) {
      const index = Number(target.dataset.up ?? target.dataset.rate);
      if (target.dataset.up) form.slabs[index].upTo = target.value;
      else form.slabs[index].rate = target.value;
      for (const name of Object.keys(errors)) if (name.startsWith("slab")) delete errors[name];
      paintErrors();
      paintDerived();
    }
  });

  // Numbers read back tidily once the person leaves the field.
  el.addEventListener("focusout", (event) => {
    const target = event.target as HTMLInputElement;
    const key = target.dataset?.f as keyof Form | undefined;
    if (!key || !["ratingW", "systemCost", "banked0"].includes(key)) return;
    const value = parseNumber(target.value);
    if (Number.isFinite(value)) {
      (form as unknown as Record<string, unknown>)[key] = group(value);
      target.value = group(value);
    }
  });

  el.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-b="snap"], [data-b="snapRow"]')) {
      onSnapshot?.();
      return;
    }
    const segButton = target.closest<HTMLButtonElement>("[data-seg] button");
    if (segButton) {
      const key = (segButton.parentElement as HTMLElement).dataset.seg as keyof Form;
      const value = segButton.dataset.val as string;
      (form as unknown as Record<string, unknown>)[key] = key === "cycleMonths" ? (Number(value) as 1 | 2) : value;
      fill();
      return;
    }
    const sw = target.closest<HTMLButtonElement>("[data-sw]");
    if (sw) {
      const key = sw.dataset.sw as "hide" | "hour24";
      form[key] = !form[key];
      fill();
      return;
    }
    const edit = target.closest<HTMLButtonElement>("[data-edit]");
    if (edit) {
      const index = Number(edit.dataset.edit);
      if (editing.has(index)) editing.delete(index);
      else editing.add(index);
      paintSlabs();
      el.querySelector<HTMLInputElement>(`[data-rate="${index}"]`)?.focus();
      return;
    }
    // The date input is laid invisibly over the whole field, but a browser opens its picker only from
    // the little calendar icon. Open it from a click anywhere on the field (or on its label, which
    // reaches here as a click on the input).
    if (target instanceof HTMLInputElement && target.type === "date") {
      try {
        target.showPicker();
      } catch {
        // Already open, or a browser without showPicker: the native control still works.
      }
    }
  });

  el.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement;
    if (target.type === "date") {
      (form as unknown as Record<string, unknown>)[target.dataset.f as string] = target.value;
      touch(target.dataset.f as string);
    }
  });

  b("discard").addEventListener("click", () => {
    reset();
    fill();
  });

  b("commit").addEventListener("click", async () => {
    errors = validate(form, store.today);
    const first = Object.keys(errors)[0];
    if (first) {
      for (const name of Object.keys(errors)) if (name.startsWith("slab")) editing.add(Number(name.slice(4)));
      fill();
      const section = sectionOf(first);
      const target = section === "tariff" && first.startsWith("slab") && mobile?.matches ? "slabs" : section;
      location.hash = `#/settings/${target}`;
      requestAnimationFrame(() => el.querySelector<HTMLElement>(`[data-f="${first}"]:not([readonly]), [data-up], [data-rate]`)?.focus());
      return;
    }
    const next = applyForm(form, baseline, { app: settings.app, savings: settings.savings, hide: privacy.hidden }, settings.base);
    const commitBtn = b<HTMLButtonElement>("commit");
    const sub = b("sub");
    commitBtn.disabled = true;
    sub.textContent = "Saving…";
    const saveError = await settings.commit({ app: next.app, savings: next.savings });
    if (saveError) {
      sub.textContent = saveError;
      paintDerived();
      return;
    }
    if (next.hide !== privacy.hidden) privacy.set(next.hide);
    reset();
    fill();
    sub.textContent = "Saved";
    window.clearTimeout(savedTimer);
    savedTimer = window.setTimeout(() => (sub.textContent = subHint), 2500);
  });

  // The header's privacy button changes it too: follow it without calling that an edit.
  window.addEventListener("solax:privacy", () => {
    baseline.hide = privacy.hidden;
    form.hide = privacy.hidden;
    if (visible) fill();
  });
  mobile?.addEventListener?.("change", () => visible && layout());

  fill();
  layout();

  return {
    el,
    show(next) {
      // Coming from another screen starts from what is saved, not from an abandoned draft.
      if (!visible) {
        reset();
        fill();
      }
      visible = true;
      page = next;
      el.hidden = false;
      layout();
    },
    hide() {
      visible = false;
      el.hidden = true;
    },
    update() {
      if (visible && !dirty()) paintDerived();
    },
  };
}

/** "Asia/Kolkata · IST". */
export function timezoneLabel(timezone: string): string {
  try {
    const part = new Intl.DateTimeFormat("en-IN", { timeZone: timezone, timeZoneName: "short" }).formatToParts(new Date()).find((item) => item.type === "timeZoneName");
    return part ? `${timezone} · ${part.value}` : timezone;
  } catch {
    return timezone;
  }
}
