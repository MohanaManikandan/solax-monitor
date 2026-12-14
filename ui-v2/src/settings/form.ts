/**
 * The Settings screen's draft: every field as the text the person sees, turned into the
 * two stored records on Save. Pure, so it is tested without a page.
 */
import type { Theme } from "../lib/theme";
import type { SavingsSettings, Slab } from "../savings/settings";
import { parseCoords, formatCoords, type AppSettings, type LimitSource } from "./app";

export type SectionId = "system" | "tariff" | "impact" | "location" | "data" | "display";

export const SECTIONS: Array<{ id: SectionId; label: string; sub: string; icon: string }> = [
  { id: "system", label: "System", sub: "Inverter, array and cost", icon: "sliders" },
  { id: "tariff", label: "Electricity tariff", sub: "Slabs, banked units and charges", icon: "savings" },
  { id: "impact", label: "Impact factors", sub: "CO₂, trees and driving", icon: "co2" },
  { id: "location", label: "Location", sub: "Sun times and weather", icon: "km" },
  { id: "data", label: "Data", sub: "Polling, export and snapshots", icon: "download" },
  { id: "display", label: "Display", sub: "Theme and privacy", icon: "eyeOff" },
];

export interface SlabForm {
  upTo: string;
  rate: string;
}

export interface Form {
  ratingW: string;
  arrayKw: string;
  /** "server" leaves the limit the server reports. */
  limitSource: LimitSource | "server";
  systemCost: string;
  commissioned: string;
  cleaned: string;
  tariff: "slabs" | "flat";
  flatRate: string;
  cycleMonths: 1 | 2;
  cycleStart: string;
  banked0: string;
  capacityKw: string;
  cuf: string;
  networkRate: string;
  gst: string;
  slabs: SlabForm[];
  gridKg: string;
  treeKg: string;
  carKg: string;
  coords: string;
  theme: Theme;
  hide: boolean;
  hour24: boolean;
}

/** What the screen knows that is not in the stored records. */
export interface Base {
  ratingW: number;
  limitW: number;
  kwp: number;
  co2KgPerKwh: number;
}

/** "1,85,000": Indian grouping, as the design writes rupees. */
export const group = (value: number): string => Math.round(value).toLocaleString("en-IN");
const fixed = (value: number, digits = 2): string => value.toFixed(digits);
const plain = (value: number): string => String(Number(value.toFixed(4)));

/** A number typed by a person: grouping, spaces and ₹ are ignored. NaN when it is not one. */
export function parseNumber(text: string): number {
  const cleaned = text.replace(/[,\s₹]/g, "");
  return cleaned === "" ? NaN : Number(cleaned);
}

export function buildForm(input: { app: AppSettings; savings: SavingsSettings; base: Base; hide: boolean }): Form {
  const { app, savings, base } = input;
  const rating = app.ratingW ?? base.ratingW;
  const array = app.arrayKw ?? base.kwp;
  return {
    ratingW: group(rating),
    arrayKw: fixed(array),
    limitSource: app.limitSource ?? "server",
    systemCost: group(savings.systemCost),
    commissioned: app.commissioned ?? "",
    cleaned: app.cleaned ?? "",
    tariff: savings.tariff,
    flatRate: fixed(savings.flatRate),
    cycleMonths: savings.cycleMonths,
    cycleStart: savings.cycleStart,
    banked0: group(savings.banked0),
    capacityKw: fixed(savings.capacityKw),
    cuf: plain(savings.cuf * 100),
    networkRate: fixed(savings.networkRate),
    gst: plain(savings.gst * 100),
    slabs: savings.slabs.map((slab) => ({ upTo: slab.upTo === null ? "" : String(slab.upTo), rate: fixed(slab.rate) })),
    gridKg: plain(savings.gridKgPerKwh),
    treeKg: plain(savings.treeKgPerYear),
    carKg: plain(savings.carKgPerKm),
    coords: formatCoords(app.lat, app.lon),
    theme: app.theme,
    hide: input.hide,
    hour24: app.hour24,
  };
}

export function isDirty(form: Form, baseline: Form): boolean {
  return JSON.stringify(form) !== JSON.stringify(baseline);
}

export type Errors = Record<string, string>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The field that is wrong and why, keyed by field name (`slab3` for the fourth slab). Empty when the form can be saved. */
export function validate(form: Form, today: string): Errors {
  const errors: Errors = {};
  const number = (key: keyof Form & string, low: number, high: number, label: string, unit = "") => {
    const value = parseNumber(String(form[key]));
    if (!Number.isFinite(value) || value < low || value > high) {
      errors[key] = `${label} needs a number between ${low.toLocaleString("en-IN")} and ${high.toLocaleString("en-IN")}${unit}.`;
    }
  };
  number("ratingW", 1, 1e6, "Inverter rating", " W");
  number("arrayKw", 0.1, 10_000, "Array size", " kWp");
  number("systemCost", 1, 1e9, "System cost");
  number("banked0", 0, 1e7, "Banked units", " units");
  number("capacityKw", 0.1, 10_000, "Commissioned capacity", " kW");
  number("cuf", 1, 100, "CUF", "%");
  number("networkRate", 0, 1000, "The network charge rate");
  number("gst", 0, 100, "GST", "%");
  if (form.tariff === "flat") number("flatRate", 0, 1000, "The flat rate");
  number("gridKg", 0.001, 10, "Grid emissions");
  number("treeKg", 0.1, 10_000, "Tree absorption");
  number("carKg", 0.001, 10, "Car emissions");

  if (!DATE.test(form.cycleStart)) errors.cycleStart = "Pick the first day of the current cycle.";
  for (const key of ["commissioned", "cleaned"] as const) {
    if (form[key] === "") continue;
    if (!DATE.test(form[key])) errors[key] = "Pick a date.";
    else if (form[key] > today) errors[key] = "That date has not come yet.";
  }
  if (parseCoords(form.coords) === "invalid") errors.coords = "Write latitude, then longitude, like 13.08, 80.27.";

  if (form.tariff === "slabs") {
    let previous = 0;
    form.slabs.forEach((slab, index) => {
      const rate = parseNumber(slab.rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 1000) errors[`slab${index}`] = `Slab ${index + 1} needs a rate between 0 and 1,000.`;
      if (index === form.slabs.length - 1) return;
      const upTo = parseNumber(slab.upTo);
      if (!Number.isFinite(upTo) || upTo <= previous || upTo > 1e7) errors[`slab${index}`] = `Slab ${index + 1} has to end above the one before it.`;
      else previous = upTo;
    });
  }
  return errors;
}

/** Which section a field belongs to, to open the one with the first mistake. */
export function sectionOf(key: string): SectionId {
  if (["ratingW", "arrayKw", "limitSource", "systemCost", "commissioned", "cleaned"].includes(key)) return "system";
  if (["gridKg", "treeKg", "carKg"].includes(key)) return "impact";
  if (key === "coords") return "location";
  return "tariff";
}

export interface Saved {
  app: AppSettings;
  savings: SavingsSettings;
  hide: boolean;
}

/**
 * The records a valid form makes. A value the person did not touch keeps what was stored, so
 * saving one field never pins another to today's server value.
 */
export function applyForm(form: Form, baseline: Form, saved: Saved, base: Base): Saved {
  const touched = (key: keyof Form) => JSON.stringify(form[key]) !== JSON.stringify(baseline[key]);
  const array = parseNumber(form.arrayKw);
  const rating = parseNumber(form.ratingW);
  const place = parseCoords(form.coords);
  const app: AppSettings = {
    ...saved.app,
    ratingW: touched("ratingW") ? (Math.round(rating) === base.ratingW ? null : Math.round(rating)) : saved.app.ratingW,
    arrayKw: touched("arrayKw") ? array : saved.app.arrayKw,
    limitSource: touched("limitSource") ? (form.limitSource === "server" ? null : form.limitSource) : saved.app.limitSource,
    commissioned: form.commissioned || null,
    cleaned: form.cleaned || null,
    lat: place && place !== "invalid" ? place.lat : null,
    lon: place && place !== "invalid" ? place.lon : null,
    theme: form.theme,
    hour24: form.hour24,
  };
  const slabs: Slab[] = form.slabs.map((slab, index) => ({
    upTo: index === form.slabs.length - 1 ? null : parseNumber(slab.upTo),
    rate: parseNumber(slab.rate),
  }));
  const savings: SavingsSettings = {
    ...saved.savings,
    tariff: form.tariff,
    flatRate: parseNumber(form.flatRate),
    slabs: form.tariff === "slabs" ? slabs : saved.savings.slabs,
    cycleMonths: form.cycleMonths,
    cycleStart: form.cycleStart,
    banked0: parseNumber(form.banked0),
    capacityKw: parseNumber(form.capacityKw),
    cuf: parseNumber(form.cuf) / 100,
    networkRate: parseNumber(form.networkRate),
    gst: parseNumber(form.gst) / 100,
    systemCost: parseNumber(form.systemCost),
    gridKgPerKwh: parseNumber(form.gridKg),
    treeKgPerYear: parseNumber(form.treeKg),
    carKgPerKm: parseNumber(form.carKg),
  };
  return { app, savings, hide: form.hide };
}

/** The one-line summary each section shows on the phone's index and the desktop list. */
export function summaryOf(id: SectionId, input: { form: Form; savings: SavingsSettings; interval: number }): string {
  const { form, savings } = input;
  switch (id) {
    case "system": return `${form.arrayKw} kWp array · ${form.ratingW} W inverter`;
    case "tariff":
      return savings.tariff === "flat" ? `Flat rate · ₹${fixed(savings.flatRate)} per unit` : `TNEB slabs · ${savings.cycleMonths === 2 ? "bi-monthly" : "monthly"}`;
    case "impact": return `${form.gridKg} kg CO₂ per kWh`;
    case "location": return form.coords || "Not set";
    case "data": return `Updates every ${input.interval} s`;
    case "display": return `${form.theme === "auto" ? "Auto" : form.theme === "light" ? "Light" : "Dark"} theme · privacy ${form.hide ? "on" : "off"}`;
  }
}
