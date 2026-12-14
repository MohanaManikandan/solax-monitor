/** The colour scheme: follow the device, or stay light or dark whatever the device says. */
export type Theme = "auto" | "light" | "dark";

export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === "auto") delete root.dataset.theme;
  else root.dataset.theme = theme;
  window.dispatchEvent(new CustomEvent("solax:theme"));
}

/** Calls `listener` when the scheme changes, by the device or by Settings. Charts re-read their colours then. */
export function onThemeChange(listener: () => void): void {
  window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", listener);
  window.addEventListener("solax:theme", listener);
}
