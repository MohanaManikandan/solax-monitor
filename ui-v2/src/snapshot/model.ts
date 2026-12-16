import { num, shortDate } from "../format";
import { monthTitle } from "../month/calendar";
import type { Theme } from "../lib/theme";

export type SnapshotView = "day" | "month" | "year";
export type SnapshotTheme = Theme;
export type SnapshotQuality = 1 | 2 | 3;

export interface SnapshotOptions {
  view: SnapshotView;
  theme: SnapshotTheme;
  quality: SnapshotQuality;
  hide: boolean;
  footer: boolean;
}

export const SNAPSHOT_WIDTH = 1440;

const DARK_TOKENS: Record<string, string> = {
  "--bg": "#0a0c0f",
  "--s1": "#12151a",
  "--s2": "#181c22",
  "--line": "#242a33",
  "--grid": "#1c222a",
  "--t1": "#eef1f4",
  "--t2": "#a8b1bd",
  "--t3": "#8791a0",
  "--solar": "#f5b83d",
  "--solarT": "#f5b83d",
  "--ac": "#3ccfc0",
  "--heat": "#f2806f",
  "--board": "#93a5ff",
  "--ok": "#4cd08a",
  "--okBg": "rgba(76, 208, 138, 0.13)",
  "--warn": "#f5b83d",
  "--warnBg": "rgba(245, 184, 61, 0.14)",
  "--bad": "#ff7b93",
  "--badBg": "rgba(255, 123, 147, 0.14)",
  "--seg": "#232932",
  "--ghost": "#8e99a8",
  "--fill": "rgba(245, 184, 61, 0.16)",
  "--ramp": "linear-gradient(90deg, #5b8def 0%, #3ccfc0 33%, #f5d33d 67%, #f5973d 100%)",
  "--r0": "#5b8def",
  "--r1": "#3ccfc0",
  "--r2": "#f5d33d",
  "--r3": "#f5973d",
  "--cloudFill": "#12151a",
  "--logoArc": "#7df3ff",
  "--logoTick": "rgba(125, 243, 255, 0.45)",
  "--logoRing": "rgba(125, 243, 255, 0.22)",
  "--logoSun": "#fff3c4",
  "--logoGlow": "#ffa21f",
  "--logoGlowOp": "0.5",
  "--logoCell0": "#2d62d6",
  "--logoCell1": "#13307e",
  "--logoCell2": "#0a1a4a",
  "--logoGrid": "rgba(143, 184, 255, 0.38)",
  "--logoBus": "rgba(255, 211, 107, 0.9)",
  "--logoFrame": "rgba(255, 227, 160, 0.85)",
  "--logoGlint0": "#ffe9a0",
  "--logoGlint1": "#ffb02e",
  "--logoGlint2": "#ff7a10",
};

const LIGHT_TOKENS: Record<string, string> = {
  "--bg": "#f3f4f6",
  "--s1": "#ffffff",
  "--s2": "#f6f7f9",
  "--line": "#e1e5ea",
  "--grid": "#ebeef2",
  "--t1": "#12161c",
  "--t2": "#4c5663",
  "--t3": "#5f6b7a",
  "--solar": "#e3a008",
  "--solarT": "#8a5700",
  "--ac": "#0e9d91",
  "--heat": "#c93f30",
  "--board": "#4558d6",
  "--ok": "#16803f",
  "--okBg": "rgba(22, 128, 63, 0.1)",
  "--warn": "#8a5700",
  "--warnBg": "rgba(227, 160, 8, 0.16)",
  "--bad": "#b3163a",
  "--badBg": "rgba(179, 22, 58, 0.1)",
  "--seg": "#e7eaef",
  "--ghost": "#7a8594",
  "--fill": "rgba(227, 160, 8, 0.18)",
  "--ramp": "linear-gradient(90deg, #3f6fd8 0%, #0e9d91 33%, #d99a00 67%, #d9731a 100%)",
  "--r0": "#3f6fd8",
  "--r1": "#0e9d91",
  "--r2": "#d99a00",
  "--r3": "#d9731a",
  "--cloudFill": "#ffffff",
  "--logoArc": "#0e7490",
  "--logoTick": "rgba(14, 116, 144, 0.52)",
  "--logoRing": "rgba(14, 116, 144, 0.28)",
  "--logoSun": "#d97706",
  "--logoGlow": "#f59e0b",
  "--logoGlowOp": "0.28",
  "--logoCell0": "#1e40af",
  "--logoCell1": "#13307e",
  "--logoCell2": "#091538",
  "--logoGrid": "rgba(147, 197, 253, 0.48)",
  "--logoBus": "#f59e0b",
  "--logoFrame": "#92400e",
  "--logoGlint0": "#fde68a",
  "--logoGlint1": "#f59e0b",
  "--logoGlint2": "#ea580c",
};

export function themeTokens(theme: "light" | "dark"): Record<string, string> {
  return theme === "light" ? LIGHT_TOKENS : DARK_TOKENS;
}

export function themeVarCss(theme: "light" | "dark"): string {
  const entries = Object.entries(themeTokens(theme)).map(([key, value]) => `${key}: ${value};`);
  return `color-scheme: ${theme}; ${entries.join(" ")}`;
}

/** Resolve "auto" ("Match app") to concrete "light" or "dark". */
export function resolveSnapshotTheme(
  choice: SnapshotTheme,
  appTheme: Theme,
  prefersLight: boolean,
): "light" | "dark" {
  if (choice === "light" || choice === "dark") return choice;
  if (appTheme === "light" || appTheme === "dark") return appTheme;
  return prefersLight ? "light" : "dark";
}

export function initialSnapshotView(screen: string): SnapshotView {
  if (screen === "month") return "month";
  if (screen === "year") return "year";
  return "day";
}

export function snapshotPeriodKey(
  view: SnapshotView,
  periods: { date: string; month: string; year: string },
): string {
  if (view === "month") return periods.month;
  if (view === "year") return periods.year;
  return periods.date;
}

export function snapshotPeriodLabel(
  view: SnapshotView,
  periods: { date: string; month: string; year: string },
): string {
  if (view === "month") return monthTitle(periods.month);
  if (view === "year") return periods.year;
  return shortDate(periods.date);
}

export function snapshotFilename(opts: {
  view: SnapshotView;
  period: string;
  theme: "light" | "dark";
}): string {
  return `solax-${opts.view}-${opts.period}-${opts.theme}.png`;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDesktopMeta(
  width: number,
  height: number,
  quality: SnapshotQuality,
  bytes: number | null,
): string {
  const dims = `${num(width)} × ${num(height)} px · PNG`;
  return bytes === null ? `${dims} · rendering…` : `${dims} · ${formatByteSize(bytes)} at ${quality}×`;
}

export function formatMobileMeta(
  width: number,
  height: number,
  bytes: number | null,
): string {
  const dims = `${num(width)} × ${num(height)} px`;
  return bytes === null ? `${dims} · rendering…` : `${dims} · ${formatByteSize(bytes)}`;
}
