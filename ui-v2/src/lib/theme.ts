/** The colour scheme: follow the device, or stay light or dark whatever the device says. */
export type Theme = "auto" | "light" | "dark";

let mediaWatched = false;

function isLightActive(): boolean {
  const mode = document.documentElement.dataset.theme;
  if (mode === "light") return true;
  if (mode === "dark") return false;
  return Boolean(window.matchMedia?.("(prefers-color-scheme: light)").matches);
}

function faviconSvg(light: boolean): string {
  const arc = light ? "#0e7490" : "#7df3ff";
  const bus = light ? "#f59e0b" : "#ffd36b";
  const grid = light ? "#93c5fd" : "#8fb8ff";
  const frame = light ? "#92400e" : "#ffe3a0";
  const c0 = light ? "#1e40af" : "#3b72e8";
  const c1 = light ? "#091538" : "#10286a";
  const g0 = light ? "#fde68a" : "#ffe9a0";
  const g1 = light ? "#f59e0b" : "#ffb02e";
  const g1Op = light ? ".45" : ".6";
  const g2 = light ? "#ea580c" : "#ff7a10";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="2 2 60 60"><defs><linearGradient id="c" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c0}"/><stop offset="1" stop-color="${c1}"/></linearGradient><radialGradient id="g" cx=".22" cy=".18" r=".8"><stop offset="0" stop-color="${g0}"/><stop offset=".5" stop-color="${g1}" stop-opacity="${g1Op}"/><stop offset="1" stop-color="${g2}" stop-opacity="0"/></radialGradient><clipPath id="o"><path d="M22 14H42L50 22V42L42 50H22L14 42V22Z"/></clipPath></defs><path d="M32 4.5A27.5 27.5 0 1 1 5.2 38.5" fill="none" stroke="${arc}" stroke-width="4" stroke-linecap="round"/><path d="M22 14H42L50 22V42L42 50H22L14 42V22Z" fill="url(#c)"/><g clip-path="url(#o)"><path d="M14 25.5H50M14 38.5H50" stroke="${bus}" stroke-width="2.6"/><path d="M32 14V50" stroke="${grid}" stroke-opacity=".6" stroke-width="1.6"/><rect x="14" y="14" width="36" height="36" fill="url(#g)"/></g><path d="M22 14H42L50 22V42L42 50H22L14 42V22Z" fill="none" stroke="${frame}" stroke-width="2" stroke-linejoin="round"/></svg>`;
}

function syncFavicon(): void {
  if (typeof document.querySelector !== "function") return;
  const light = isLightActive();
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]');
  if (icon) icon.href = `data:image/svg+xml,${encodeURIComponent(faviconSvg(light))}`;
  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = light ? "#f3f4f6" : "#0a0c0f";
}

export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === "auto") delete root.dataset.theme;
  else root.dataset.theme = theme;
  syncFavicon();
  if (!mediaWatched && typeof window !== "undefined") {
    mediaWatched = true;
    window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", syncFavicon);
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("solax:theme"));
}

/** Calls `listener` when the scheme changes, by the device or by Settings. Charts re-read their colours then. */
export function onThemeChange(listener: () => void): void {
  window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", listener);
  window.addEventListener("solax:theme", listener);
}
