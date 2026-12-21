import { esc, shortDate } from "../format";
import { monthOf } from "../month/calendar";
import type { MonthData } from "../month/data";
import type { SavingsData } from "../savings/data";
import type { Ledger } from "../savings/ledger";
import type { LifetimeSavings } from "../savings/lifetime";
import type { SettingsStore } from "../settings/store";
import type { Store } from "../store";
import { mountChartCard } from "../views/chart-card";
import { mountConditions } from "../views/conditions";
import { mountFooter } from "../views/footer";
import { mountHeader } from "../views/header";
import { mountHero } from "../views/hero";
import { mountLifetime } from "../views/lifetime";
import { mountMonth } from "../views/month";
import { mountPanels } from "../views/panels";
import { mountYear } from "../views/year";
import { yearOf } from "../year/calendar";
import type { YearData } from "../year/data";
import {
  SNAPSHOT_WIDTH,
  resolveSnapshotTheme,
  snapshotFilename,
  snapshotPeriodKey,
  snapshotPeriodLabel,
  themeTokens,
  themeVarCss,
  type SnapshotOptions,
  type SnapshotQuality,
  type SnapshotView,
} from "./model";

export interface SnapshotPeriods {
  date: string;
  month: string;
  year: string;
}

export interface SnapshotResult {
  blob: Blob;
  width: number;
  height: number;
  filename: string;
  periodLabel: string;
  resolvedTheme: "light" | "dark";
}

export interface CaptureContext {
  store: Store;
  settings: SettingsStore;
  monthData: MonthData;
  yearData: YearData;
  lifetimeSavings: LifetimeSavings;
  savingsData?: SavingsData;
  ledger?: Ledger;
}

export function buildSnapshotSvg(options: {
  markup: string;
  cssText: string;
  width: number;
  height: number;
  resolvedTheme: "light" | "dark";
}): string {
  const { width, height, resolvedTheme } = options;
  const vars = themeVarCss(resolvedTheme);
  const safeCss = options.cssText.replaceAll("]]>", "]]]]><![CDATA[>");
  const overrideCss = [
    `:root, .snap-root { ${vars} }`,
    `body, .snap-root { margin: 0; font-family: Inter, system-ui, "Segoe UI", "Helvetica Neue", Arial, sans-serif; font-variant-numeric: tabular-nums; line-height: 1.4; background: var(--bg); color: var(--t1); }`,
    `.snap-stage { background: var(--bg); color: var(--t1); }`,
    `.snap-stage.page { padding: 2.16rem; }`,
    `.snap-stage .topbar .iconbtn, .snap-stage .footer a[data-b="csv"] { display: none !important; }`,
    `.snap-foot-meta { color: var(--t3); font-weight: 500; }`,
  ].join("\n");

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="font-size:16px">` +
    `<style><![CDATA[\n${safeCss}\n${overrideCss}\n]]></style>` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" class="snap-root" data-theme="${resolvedTheme}">${options.markup}</div>` +
    `</foreignObject></svg>`
  );
}

/** Collect same-origin CSS rules cleanly without cross-origin network sheets. */
export function collectAppCss(): string {
  if (typeof document === "undefined") return "";
  const parts: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        const text = rule.cssText;
        if (/^\s*@import\b/i.test(text)) continue;
        parts.push(text);
      }
    } catch {
      // Skip cross-origin sheets.
    }
  }
  return parts.join("\n");
}

function maskSerialLine(text: string, serial: string, hide: boolean): string {
  const realLabel = `Inverter ${serial}`;
  const maskedLabel = `Inverter ${"•".repeat(Math.max(11, serial.length))}`;
  return text.replace(/^Inverter\s+\S+/i, hide ? maskedLabel : realLabel);
}

export function sanitizeSnapshotClone(
  stageEl: HTMLElement,
  opts: { view: SnapshotView; hide: boolean; footer: boolean; serial: string; periodLabel: string },
): HTMLElement {
  const clone = stageEl.cloneNode(true) as HTMLElement;
  clone.style.position = "static";
  clone.style.visibility = "visible";

  // Remove hidden nodes cleanly so XML output stays compact.
  for (const hiddenEl of Array.from(clone.querySelectorAll<HTMLElement>("[hidden]"))) {
    hiddenEl.remove();
  }

  // Highlight active screen tab without touching host body.dataset.screen.
  const activeTab = opts.view === "day" ? "home" : opts.view;
  for (const tab of Array.from(clone.querySelectorAll<HTMLElement>(".topbar [data-tab]"))) {
    if (tab.dataset.tab === activeTab) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }

  // Strip interactive-only header buttons (privacy, snapshot, settings).
  for (const btn of Array.from(clone.querySelectorAll(".topbar .iconbtn"))) {
    btn.remove();
  }

  // Mask or reveal sensitive data and configure footer.
  const footerEl = clone.querySelector<HTMLElement>("footer.footer");
  if (footerEl) {
    if (!opts.footer) {
      footerEl.remove();
    } else {
      const lineEl = footerEl.querySelector<HTMLElement>('[data-b="line"]');
      if (lineEl?.textContent) {
        lineEl.textContent = maskSerialLine(lineEl.textContent, opts.serial, opts.hide);
      }
      const csvLink = footerEl.querySelector('[data-b="csv"]');
      if (csvLink) csvLink.remove();
      const meta = stageEl.ownerDocument.createElement("span");
      meta.className = "snap-foot-meta";
      meta.textContent = `SolaX Monitor · ${opts.periodLabel}`;
      footerEl.append(meta);
    }
  }

  if (opts.hide) {
    for (const node of Array.from(clone.querySelectorAll<HTMLElement>("[data-sensitive]"))) {
      node.style.filter = "blur(4px)";
    }
  }

  return clone;
}

export async function renderSvgToPng(
  svg: string,
  width: number,
  height: number,
  scale: SnapshotQuality,
): Promise<Blob> {
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const img = new Image();
  img.decoding = "sync";

  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not rasterize snapshot SVG."));
    img.src = url;
  });

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable.");

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed."))),
      "image/png",
    );
  });
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function waitForSummaryReady(el: HTMLElement, timeoutMs = 8000): Promise<void> {
  const summary = el.querySelector<HTMLElement>(".m-summary");
  if (!summary || summary.dataset.state !== "loading") return;

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const observer = new MutationObserver(() => {
      if (summary.dataset.state !== "loading") finish();
    });
    observer.observe(summary, { attributes: true, attributeFilter: ["data-state"] });
    const timer = window.setTimeout(finish, timeoutMs);
  });
}

async function measureDesktopHeight(
  markup: string,
  cssText: string,
  width: number,
  resolvedTheme: "light" | "dark",
  fallback: number,
): Promise<number> {
  if (typeof window === "undefined" || window.innerWidth >= 1100) return fallback;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:1px;border:0;opacity:0;pointer-events:none;z-index:-1;`;
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    if (!doc) return fallback;
    doc.open();
    doc.write(
      `<!doctype html><html data-theme="${resolvedTheme}"><head><style>${cssText}\nbody{margin:0;background:var(--bg);}</style></head>` +
        `<body><div class="snap-root" data-theme="${resolvedTheme}">${markup}</div></body></html>`,
    );
    doc.close();
    await nextFrame();
    return Math.max(400, Math.ceil(doc.documentElement.scrollHeight));
  } catch {
    return fallback;
  } finally {
    frame.remove();
  }
}

export interface SnapshotCapturer {
  capture(opts: SnapshotOptions, periods: SnapshotPeriods): Promise<SnapshotResult>;
  dispose(): void;
}

export function createSnapshotCapturer(ctx: CaptureContext): SnapshotCapturer {
  let stageHost: HTMLElement | null = null;
  let stageEl: HTMLElement | null = null;
  let header: ReturnType<typeof mountHeader> | null = null;
  let hero: ReturnType<typeof mountHero> | null = null;
  let chart: ReturnType<typeof mountChartCard> | null = null;
  let lifetime: ReturnType<typeof mountLifetime> | null = null;
  let panels: ReturnType<typeof mountPanels> | null = null;
  let conditions: ReturnType<typeof mountConditions> | null = null;
  let month: ReturnType<typeof mountMonth> | null = null;
  let year: ReturnType<typeof mountYear> | null = null;
  let footer: ReturnType<typeof mountFooter> | null = null;
  let homeEls: HTMLElement[] = [];

  const ensureStage = () => {
    if (stageEl) return;
    stageHost = document.createElement("div");
    stageHost.className = "snap-host";
    stageHost.setAttribute("aria-hidden", "true");
    stageHost.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;z-index:-1;";

    stageEl = document.createElement("div");
    stageEl.className = "page snap-stage";
    stageEl.style.cssText = `width:${SNAPSHOT_WIDTH}px;min-width:${SNAPSHOT_WIDTH}px;max-width:${SNAPSHOT_WIDTH}px;padding:2.16rem;box-sizing:border-box;`;

    header = mountHeader(ctx.store, ctx.settings);
    hero = mountHero(ctx.store, ctx.settings);
    chart = mountChartCard(ctx.store);
    lifetime = mountLifetime(ctx.store, ctx.settings, ctx.lifetimeSavings);
    panels = mountPanels(ctx.store);
    conditions = mountConditions(ctx.store);
    month = mountMonth(ctx.store, ctx.monthData);
    year = mountYear(ctx.store, ctx.yearData);
    footer = mountFooter(ctx.store);

    const top = document.createElement("div");
    top.className = "row-a";
    top.append(hero.el, chart.el, lifetime.el);
    homeEls = [top, panels.el, conditions.el];

    stageEl.append(header.el, top, panels.el, conditions.el, month.el, year.el, footer.el);
    stageHost.append(stageEl);
    document.body.append(stageHost);
  };

  return {
    async capture(opts, periods) {
      ensureStage();
      const stage = stageEl!;
      const prefersLight = Boolean(window.matchMedia?.("(prefers-color-scheme: light)").matches);
      const resolvedTheme = resolveSnapshotTheme(opts.theme, ctx.settings.app.theme, prefersLight);

      stage.dataset.theme = resolvedTheme;
      for (const [key, value] of Object.entries(themeTokens(resolvedTheme))) {
        stage.style.setProperty(key, value);
      }

      for (const el of homeEls) el.hidden = opts.view !== "day";
      if (opts.view === "month") {
        month!.show(periods.month || monthOf(ctx.store.today));
        year!.hide();
      } else if (opts.view === "year") {
        year!.show(periods.year || yearOf(ctx.store.today));
        month!.hide();
      } else {
        month!.hide();
        year!.hide();
      }

      header!.update();
      hero!.update();
      chart!.update();
      lifetime!.update();
      panels!.update();
      conditions!.update();
      footer!.update();
      footer!.showCsv(false);

      if (opts.view === "month") {
        await waitForSummaryReady(month!.el);
        month!.update();
      } else if (opts.view === "year") {
        await waitForSummaryReady(year!.el);
        year!.update();
      }

      // Let layout, SVG gradients, and ResizeObserver settle cleanly at 1440 px.
      await nextFrame();
      await nextFrame();

      const periodKey = snapshotPeriodKey(opts.view, periods);
      const periodLabel = snapshotPeriodLabel(opts.view, periods) || shortDate(ctx.store.today);
      const serial = ctx.store.registry.site.inverter_serial || "unknown";
      const cloned = sanitizeSnapshotClone(stage, {
        view: opts.view,
        hide: opts.hide,
        footer: opts.footer,
        serial,
        periodLabel,
      });

      const markup = new XMLSerializer().serializeToString(cloned);
      const cssText = collectAppCss();
      const rawHeight = Math.max(400, Math.ceil(stage.scrollHeight));
      const height = await measureDesktopHeight(markup, cssText, SNAPSHOT_WIDTH, resolvedTheme, rawHeight);
      const svg = buildSnapshotSvg({
        markup,
        cssText,
        width: SNAPSHOT_WIDTH,
        height,
        resolvedTheme,
      });

      const blob = await renderSvgToPng(svg, SNAPSHOT_WIDTH, height, opts.quality);
      return {
        blob,
        width: SNAPSHOT_WIDTH,
        height,
        filename: snapshotFilename({ view: opts.view, period: periodKey, theme: resolvedTheme }),
        periodLabel,
        resolvedTheme,
      };
    },
    dispose() {
      stageHost?.remove();
      stageHost = null;
      stageEl = null;
    },
  };
}

export function downloadSnapshotBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copySnapshotBlob(blob: Blob): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("Clipboard image copy requires HTTPS or localhost.");
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

export function canNativeShareFile(filename: string, blob: Blob): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare !== "function") return false;
  try {
    const file = new File([blob], filename, { type: "image/png" });
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareSnapshotBlob(blob: Blob, filename: string, title = "SolaX Monitor"): Promise<void> {
  if (!canNativeShareFile(filename, blob)) {
    downloadSnapshotBlob(blob, filename);
    return;
  }
  const file = new File([blob], filename, { type: "image/png" });
  try {
    await navigator.share({ files: [file], title });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    throw error;
  }
}

export { esc };
