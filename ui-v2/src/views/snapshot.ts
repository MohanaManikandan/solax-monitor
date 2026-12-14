import { bound, html } from "../lib/dom";
import { icon } from "../lib/icons";
import { esc } from "../format";
import { monthOf } from "../month/calendar";
import { parseRoute } from "../lib/route";
import {
  formatDesktopMeta,
  formatMobileMeta,
  initialSnapshotView,
  resolveSnapshotTheme,
  type SnapshotOptions,
  type SnapshotQuality,
  type SnapshotTheme,
  type SnapshotView,
} from "../snapshot/model";
import {
  copySnapshotBlob,
  downloadSnapshotBlob,
  shareSnapshotBlob,
  type SnapshotCapturer,
  type SnapshotPeriods,
  type SnapshotResult,
} from "../snapshot/render";
import type { SettingsStore } from "../settings/store";
import type { Store } from "../store";
import { yearOf } from "../year/calendar";
import { privacy } from "./header";

export interface SnapshotModal {
  el: HTMLElement;
  open(initialView?: SnapshotView): void;
  close(): void;
  isOpen(): boolean;
}

const THEME_LABELS: Record<SnapshotTheme, string> = {
  auto: "Match app",
  light: "Light",
  dark: "Dark",
};

const THEME_ORDER: SnapshotTheme[] = ["auto", "light", "dark"];
const QUALITY_ORDER: SnapshotQuality[] = [1, 2, 3];

function switchRow(key: string, label: string, hintText: string): string {
  return `
    <div class="snap-row snap-swrow">
      <div class="snap-row-top">
        <div class="snap-sw-copy">
          <span class="snap-l" id="snap-l-${key}">${esc(label)}</span>
          <span class="snap-h dk-only">${esc(hintText)}</span>
        </div>
        <button type="button" class="st-sw snap-sw" role="switch" aria-checked="true" aria-labelledby="snap-l-${key}" data-sw="${key}"><i></i></button>
      </div>
    </div>`;
}

function wireframePreview(): string {
  return `
    <div class="snap-wf" aria-hidden="true">
      <div class="snap-wf-bar"><i class="a"></i><i class="b"></i></div>
      <div class="snap-wf-top">
        <div class="snap-wf-card left"><i class="ln s"></i><b>–</b><i class="ramp"></i></div>
        <div class="snap-wf-card right"><i class="ln m"></i><i class="ln l"></i><i class="ln m"></i><i class="ln s"></i></div>
      </div>
      <div class="snap-wf-card chart">
        <i class="ln s"></i>
        <svg viewBox="0 0 100 40" preserveAspectRatio="none"><path d="M0 40 C18 38 26 8 50 5 S82 14 100 40Z" class="area"></path><path d="M0 40 C18 38 26 8 50 5 S82 14 100 40" fill="none" class="line" stroke-width="1.6" vector-effect="non-scaling-stroke"></path></svg>
      </div>
      <div class="snap-wf-panels">
        <div class="snap-wf-card"><i class="ln m"></i><i class="ramp"></i></div>
        <div class="snap-wf-card"><i class="ln m"></i><i class="ramp w60"></i></div>
        <div class="snap-wf-card"><i class="ln m"></i><i class="ramp w45"></i></div>
      </div>
    </div>`;
}

export function mountSnapshot(
  store: Store,
  settings: SettingsStore,
  capturer: SnapshotCapturer,
): SnapshotModal {
  const el = html(`
    <div class="snap-backdrop" hidden>
      <div class="snap-scrim" data-b="scrim"></div>
      <div class="snap-dlg" role="dialog" aria-modal="true" aria-labelledby="snap-title" tabindex="-1">
        <div class="snap-handle" aria-hidden="true"></div>
        <div class="snap-head">
          <div class="snap-titles">
            <h2 id="snap-title">Share a snapshot</h2>
            <span class="snap-sub">One image of the whole view</span>
          </div>
          <button type="button" class="snap-close" data-b="close" aria-label="Close">${icon("close", 16)}</button>
        </div>

        <div class="snap-grid">
          <div class="snap-preview-col">
            <div class="snap-frame" data-b="frame">
              <div class="snap-viewport" data-b="viewport">
                ${wireframePreview()}
                <img class="snap-img" data-b="previewImg" alt="Full-page snapshot preview" hidden>
              </div>
              <div class="snap-fade" aria-hidden="true"></div>
              <div class="snap-track" aria-hidden="true"><i></i></div>
            </div>
            <span class="snap-meta" data-b="meta">Preparing preview…</span>
          </div>

          <div class="snap-ctrl-col">
            <div class="snap-banner">
              <span class="snap-banner-ico">${icon("check", 16, 2.4)}</span>
              <span><b>Captures the whole page,</b> top to bottom, not just what is on screen.</span>
            </div>

            <div class="snap-row snap-view-row">
              <div class="snap-row-top">
                <span class="snap-l" id="snap-l-view">View</span>
                <div class="st-seg sm snap-seg" role="group" aria-labelledby="snap-l-view" data-seg="view">
                  <button type="button" data-val="day" aria-pressed="true">Day</button>
                  <button type="button" data-val="month" aria-pressed="false">Month</button>
                  <button type="button" data-val="year" aria-pressed="false">Year</button>
                </div>
              </div>
              <span class="snap-h dk-only">Choose which view to capture. It is captured at its own full height.</span>
            </div>

            <div class="snap-row snap-theme-row">
              <div class="snap-row-top">
                <span class="snap-l" id="snap-l-theme">Theme</span>
                <div class="st-seg sm snap-seg dk-seg" role="group" aria-labelledby="snap-l-theme" data-seg="theme">
                  <button type="button" data-val="auto" aria-pressed="true">Match app</button>
                  <button type="button" data-val="light" aria-pressed="false">Light</button>
                  <button type="button" data-val="dark" aria-pressed="false">Dark</button>
                </div>
                <button type="button" class="snap-cycle" data-b="themeCycle" aria-label="Cycle snapshot theme">Match app ›</button>
              </div>
            </div>

            <div class="snap-row snap-quality-row">
              <div class="snap-row-top">
                <span class="snap-l" id="snap-l-quality">Quality</span>
                <div class="st-seg sm snap-seg dk-seg" role="group" aria-labelledby="snap-l-quality" data-seg="quality">
                  <button type="button" data-val="1" aria-pressed="false">1×</button>
                  <button type="button" data-val="2" aria-pressed="true">2×</button>
                  <button type="button" data-val="3" aria-pressed="false">3×</button>
                </div>
                <button type="button" class="snap-cycle" data-b="qualityCycle" aria-label="Cycle snapshot quality">2× ›</button>
              </div>
            </div>

            ${switchRow("hide", "Hide identifiers", "Blurs the inverter address and serial number.")}
            ${switchRow("footer", "Add footer", "System name and date at the bottom.")}
          </div>
        </div>

        <div class="snap-actions">
          <span class="snap-status" data-b="status" aria-live="polite"></span>
          <button type="button" class="st-btn primary snap-share" data-b="share">${icon("share", 16)} Share…</button>
          <div class="snap-action-pair">
            <button type="button" class="st-btn snap-copy" data-b="copy">${icon("copy", 16)} <span data-b="copyLabel">Copy image</span></button>
            <button type="button" class="st-btn primary snap-dl" data-b="download">${icon("download", 16)} <span data-b="dlLabel">Download PNG</span></button>
          </div>
        </div>
      </div>
    </div>`);

  const dlg = el.querySelector<HTMLElement>(".snap-dlg")!;
  const previewImg = bound<HTMLImageElement>(el, "previewImg");
  const wfEl = el.querySelector<HTMLElement>(".snap-wf")!;
  const frameEl = bound(el, "frame");
  const viewportEl = bound(el, "viewport");
  const metaEl = bound(el, "meta");
  const statusEl = bound(el, "status");
  const themeCycle = bound<HTMLButtonElement>(el, "themeCycle");
  const qualityCycle = bound<HTMLButtonElement>(el, "qualityCycle");
  const copyBtn = bound<HTMLButtonElement>(el, "copy");
  const dlBtn = bound<HTMLButtonElement>(el, "download");
  const dlLabel = bound(el, "dlLabel");
  const shareBtn = bound<HTMLButtonElement>(el, "share");
  const copyLabel = bound(el, "copyLabel");

  const mobileMq = window.matchMedia ? window.matchMedia("(max-width: 639px)") : null;

  let openState = false;
  let opts: SnapshotOptions = {
    view: "day",
    theme: "auto",
    quality: 2,
    hide: privacy.hidden,
    footer: true,
  };
  let renderSeq = 0;
  let renderTimer = 0;
  let copyTimer = 0;
  let previewUrl = "";
  let cachedKey = "";
  let cachedResult: SnapshotResult | null = null;
  let pendingRender: Promise<SnapshotResult> | null = null;
  let statusMsg = "";
  let statusKind: "" | "ok" | "bad" = "";

  const currentPeriods = (): SnapshotPeriods => {
    const route = parseRoute(location.hash);
    return {
      date: store.selected || store.today,
      month: route.name === "month" && route.month ? route.month : monthOf(store.today),
      year: route.name === "year" && route.year ? route.year : yearOf(store.today),
    };
  };

  const cacheKey = (periods: SnapshotPeriods) =>
    `${opts.view}|${opts.theme}|${opts.quality}|${opts.hide}|${opts.footer}|${periods.date}|${periods.month}|${periods.year}|${store.revision}|${settings.app.theme}`;

  const setStatus = (msg: string, kind: "" | "ok" | "bad" = "") => {
    statusMsg = msg;
    statusKind = kind;
    statusEl.textContent = statusMsg;
    statusEl.dataset.kind = statusKind;
  };

  const paintMeta = (result: SnapshotResult | null, loading: boolean) => {
    const mobile = Boolean(mobileMq?.matches);
    const width = result?.width ?? 1440;
    const height = result?.height ?? 2310;
    const bytes = loading || !result ? null : result.blob.size;
    if (mobile) {
      metaEl.innerHTML = `<b>Whole page</b> · ${esc(formatMobileMeta(width, height, bytes))}`;
    } else {
      metaEl.textContent = formatDesktopMeta(width, height, opts.quality, bytes);
    }
  };

  const paintControls = () => {
    const prefersLight = Boolean(window.matchMedia?.("(prefers-color-scheme: light)").matches);
    const resolvedTheme = resolveSnapshotTheme(opts.theme, settings.app.theme, prefersLight);
    frameEl.dataset.theme = resolvedTheme;

    for (const group of el.querySelectorAll<HTMLElement>("[data-seg]")) {
      const key = group.dataset.seg as "view" | "theme" | "quality";
      const val = String(opts[key]);
      for (const btn of group.querySelectorAll<HTMLButtonElement>("button[data-val]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.val === val));
      }
    }
    for (const sw of el.querySelectorAll<HTMLButtonElement>("button[data-sw]")) {
      const key = sw.dataset.sw as "hide" | "footer";
      sw.setAttribute("aria-checked", String(opts[key]));
    }
    themeCycle.textContent = `${THEME_LABELS[opts.theme]} ›`;
    qualityCycle.textContent = `${opts.quality}× ›`;
    copyLabel.textContent = mobileMq?.matches ? "Copy" : "Copy image";
    dlLabel.textContent = mobileMq?.matches ? "Save image" : "Download PNG";
  };

  const setPreviewBlob = (result: SnapshotResult) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(result.blob);
    previewImg.src = previewUrl;
    previewImg.hidden = false;
    wfEl.hidden = true;
    viewportEl.scrollTop = 0;
  };

  const renderNow = async (): Promise<SnapshotResult> => {
    const periods = currentPeriods();
    const key = cacheKey(periods);
    if (cachedResult && cachedKey === key) return cachedResult;

    const seq = ++renderSeq;
    paintMeta(cachedResult, true);
    const task = capturer.capture({ ...opts }, periods);
    pendingRender = task;

    try {
      const result = await task;
      if (seq === renderSeq && openState) {
        cachedResult = result;
        cachedKey = key;
        setPreviewBlob(result);
        paintMeta(result, false);
      }
      return result;
    } catch (error) {
      if (seq === renderSeq && openState) {
        setStatus(error instanceof Error ? error.message : "Failed to render snapshot.", "bad");
        paintMeta(null, false);
      }
      throw error;
    } finally {
      if (pendingRender === task) pendingRender = null;
    }
  };

  const scheduleRender = (immediate = false) => {
    clearTimeout(renderTimer);
    setStatus("");
    if (immediate) {
      void renderNow().catch(() => {});
      return;
    }
    renderTimer = window.setTimeout(() => {
      void renderNow().catch(() => {});
    }, 80);
  };

  const ensureLatestBlob = async (): Promise<SnapshotResult> => {
    const periods = currentPeriods();
    const key = cacheKey(periods);
    if (cachedResult && cachedKey === key) return cachedResult;
    if (pendingRender) {
      try {
        const res = await pendingRender;
        if (cacheKey(periods) === key) return res;
      } catch {
        // Retry cleanly below.
      }
    }
    return renderNow();
  };

  const runAction = async (kind: "download" | "copy" | "share") => {
    copyBtn.disabled = true;
    dlBtn.disabled = true;
    shareBtn.disabled = true;
    try {
      const result = await ensureLatestBlob();
      if (kind === "download") {
        downloadSnapshotBlob(result.blob, result.filename);
        setStatus(`Saved ${result.filename}`, "ok");
      } else if (kind === "copy") {
        await copySnapshotBlob(result.blob);
        clearTimeout(copyTimer);
        setStatus("Copied PNG to clipboard.", "ok");
        copyTimer = window.setTimeout(() => openState && setStatus(""), 2500);
      } else {
        await shareSnapshotBlob(result.blob, result.filename);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Snapshot action failed.", "bad");
    } finally {
      copyBtn.disabled = false;
      dlBtn.disabled = false;
      shareBtn.disabled = false;
    }
  };

  el.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-b="close"]') || target.closest('[data-b="scrim"]')) {
      close();
      return;
    }
    const segBtn = target.closest<HTMLButtonElement>("[data-seg] button[data-val]");
    if (segBtn) {
      const group = segBtn.closest<HTMLElement>("[data-seg]")!.dataset.seg as "view" | "theme" | "quality";
      const val = segBtn.dataset.val as string;
      if (group === "view") opts.view = val as SnapshotView;
      else if (group === "theme") opts.theme = val as SnapshotTheme;
      else if (group === "quality") opts.quality = Number(val) as SnapshotQuality;
      paintControls();
      scheduleRender();
      return;
    }
    const sw = target.closest<HTMLButtonElement>("button[data-sw]");
    if (sw) {
      const key = sw.dataset.sw as "hide" | "footer";
      opts[key] = !opts[key];
      paintControls();
      scheduleRender();
      return;
    }
    if (target.closest('[data-b="themeCycle"]')) {
      const idx = THEME_ORDER.indexOf(opts.theme);
      opts.theme = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
      paintControls();
      scheduleRender();
      return;
    }
    if (target.closest('[data-b="qualityCycle"]')) {
      const idx = QUALITY_ORDER.indexOf(opts.quality);
      opts.quality = QUALITY_ORDER[(idx + 1) % QUALITY_ORDER.length];
      paintControls();
      scheduleRender();
      return;
    }
    if (target.closest('[data-b="copy"]')) void runAction("copy");
    else if (target.closest('[data-b="download"]')) void runAction("download");
    else if (target.closest('[data-b="share"]')) void runAction("share");
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (!openState) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  window.addEventListener("keydown", onKeyDown);
  mobileMq?.addEventListener?.("change", () => {
    if (!openState) return;
    paintControls();
    paintMeta(cachedResult, Boolean(pendingRender));
  });

  function open(initialView?: SnapshotView): void {
    const route = parseRoute(location.hash);
    opts = {
      view: initialView ?? initialSnapshotView(route.name),
      theme: opts.theme,
      quality: opts.quality,
      hide: privacy.hidden,
      footer: opts.footer,
    };
    openState = true;
    el.hidden = false;
    document.body.style.overflow = "hidden";
    cachedResult = null;
    cachedKey = "";
    previewImg.hidden = true;
    wfEl.hidden = false;
    paintControls();
    paintMeta(null, true);
    scheduleRender(true);
    dlg.focus();
  }

  function close(): void {
    if (!openState) return;
    openState = false;
    el.hidden = true;
    document.body.style.overflow = "";
    clearTimeout(renderTimer);
    clearTimeout(copyTimer);
    renderSeq++;
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = "";
    }
  }

  return {
    el,
    open,
    close,
    isOpen: () => openState,
  };
}
