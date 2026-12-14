import { MONTH_PATTERN } from "../month/calendar";
import { YEAR_PATTERN } from "../year/calendar";

/** A settings section, or the phone's page of slab rates. */
export type SettingsPage = "system" | "tariff" | "impact" | "location" | "data" | "display" | "slabs";
const SETTINGS_PAGES: string[] = ["system", "tariff", "impact", "location", "data", "display", "slabs"];

export type Route = { name: "home" } | { name: "month"; month: string | null } | { name: "year"; year: string | null } | { name: "savings" } | { name: "readings" } | { name: "health" } | { name: "settings"; section: SettingsPage | null };

/** The screen a location hash names; anything unknown is Home. */
export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "month") return { name: "month", month: parts[1] && MONTH_PATTERN.test(parts[1]) ? parts[1] : null };
  if (parts[0] === "year") return { name: "year", year: parts[1] && YEAR_PATTERN.test(parts[1]) ? parts[1] : null };
  if (parts[0] === "savings") return { name: "savings" };
  if (parts[0] === "readings") return { name: "readings" };
  if (parts[0] === "health") return { name: "health" };
  if (parts[0] === "settings") return { name: "settings", section: parts[1] && SETTINGS_PAGES.includes(parts[1]) ? (parts[1] as SettingsPage) : null };
  return { name: "home" };
}

export function hrefOf(route: Route): string {
  if (route.name === "month") return route.month ? `#/month/${route.month}` : "#/month";
  if (route.name === "year") return route.year ? `#/year/${route.year}` : "#/year";
  if (route.name === "savings") return "#/savings";
  if (route.name === "readings") return "#/readings";
  if (route.name === "health") return "#/health";
  if (route.name === "settings") return route.section ? `#/settings/${route.section}` : "#/settings";
  return "#/";
}
