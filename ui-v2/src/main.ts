import "./styles.css";
import { BrowserTransport } from "./api/browser";
import { DemoTransport } from "./api/demo";
import { withDemoSleep } from "./demo-sleep";
import { ApiVersion, Registry, SettingsState } from "./api/bindings";
import type { Transport } from "./api/transport";
import { esc } from "./format";
import { html } from "./lib/dom";
import { Store } from "./store";
import { mountChartCard } from "./views/chart-card";
import { mountConditions } from "./views/conditions";
import { mountFooter } from "./views/footer";
import { mountHeader } from "./views/header";
import { mountHero } from "./views/hero";
import { MonthData } from "./month/data";
import { parseRoute } from "./lib/route";
import { mountMonth } from "./views/month";
import { mountYear } from "./views/year";
import { mountSavings } from "./views/savings";
import { daysIn } from "./month/calendar";
import { mountSettings } from "./views/settings";
import { mountHealth } from "./views/health";
import { HealthData } from "./health/data";
import { SettingsStore } from "./settings/store";
import { SavingsData } from "./savings/data";
import { LifetimeSavings } from "./savings/lifetime";
import { Ledger } from "./savings/ledger";
import { YearData } from "./year/data";
import { mountLifetime } from "./views/lifetime";
import { mountPanels } from "./views/panels";
import { createSnapshotCapturer } from "./snapshot/render";
import { mountSnapshot } from "./views/snapshot";

function banner(message: string): HTMLElement {
  return html(`<p class="banner" role="alert">${esc(message)}</p>`);
}

async function start(): Promise<void> {
  const app = document.getElementById("app") as HTMLElement;
  const demo = import.meta.env.VITE_DEMO_MODE === "true";
  const transport: Transport = demo ? withDemoSleep(new DemoTransport()) : new BrowserTransport();
  if (demo) document.documentElement.dataset.demo = "true";

  let registry: Registry;
  let version: ApiVersion | null = null;
  let initialSettings: SettingsState | null = null;
  try {
    const [reg, ver, serverSettings] = await Promise.all([
      transport.registry(),
      !demo && transport.version ? transport.version().catch(() => null) : Promise.resolve(null),
      !demo && transport.settings ? transport.settings().catch(() => null) : Promise.resolve(null),
    ]);
    registry = reg;
    version = ver;
    initialSettings = serverSettings;
  } catch (error) {
    app.replaceChildren(html(`<main class="page"></main>`));
    app.firstElementChild?.append(banner(`Couldn't reach the inverter service. ${error instanceof Error ? error.message : String(error)}`));
    return;
  }

  // The day is fetched at about the chart's resolution, no finer.
  const points = Math.round(Math.min(2400, Math.max(600, window.innerWidth * 0.8)));
  const store = new Store(transport, registry, points);
  const settings = new SettingsStore(store, !demo, transport, initialSettings, version?.read_only ?? false);
  const monthData = new MonthData(transport);
  const yearData = new YearData(transport);
  const savingsData = new SavingsData(transport);
  const ledger = await Ledger.connect(!demo, transport, initialSettings, settings);
  const useSummary = !demo && Boolean(version?.features.includes("savings-summary"));
  const lifetimeSavings = new LifetimeSavings(store, savingsData, settings, ledger, demo, useSummary);
  const capturer = createSnapshotCapturer({ store, settings, monthData, yearData, lifetimeSavings });
  const snapshotModal = mountSnapshot(store, settings, capturer);
  const openSnapshot = () => snapshotModal.open();

  const header = mountHeader(store, settings, openSnapshot);
  const hero = mountHero(store, settings);
  const lifetime = mountLifetime(store, settings, lifetimeSavings);
  const chart = mountChartCard(store);
  const panels = mountPanels(store);
  const conditions = mountConditions(store);
  const footer = mountFooter(store);
  const month = mountMonth(store, monthData);
  const year = mountYear(store, yearData);
  const savings = mountSavings(store, savingsData, settings, ledger);
  const settingsView = mountSettings(store, settings, openSnapshot);
  const health = mountHealth(store, new HealthData(transport), settings);

  const top = html(`<div class="row-a"></div>`);
  top.append(hero.el, chart.el, lifetime.el);
  const page = html(`<main class="page"></main>`);
  page.append(header.el, top, panels.el, conditions.el, month.el, year.el, savings.el, settingsView.el, health.el, footer.el);
  const homeEls = [top, panels.el, conditions.el];
  app.replaceChildren(page, snapshotModal.el);

  const applyRoute = () => {
    const route = parseRoute(location.hash);
    header.setScreen(route.name);
    for (const part of homeEls) part.hidden = route.name !== "home";
    footer.showCsv(route.name === "home");
    if (route.name === "month") {
      const key = route.month ?? store.today.slice(0, 7);
      const last = `${key}-${String(daysIn(key)).padStart(2, "0")}`;
      footer.showPeriod({ noun: "month", from: `${key}-01`, to: last < store.today ? last : store.today, name: `solax-${key}.csv` });
    } else if (route.name === "year") {
      const key = route.year ?? store.today.slice(0, 4);
      footer.showPeriod({ noun: "year", from: `${key}-01-01`, to: `${key}-12-31` < store.today ? `${key}-12-31` : store.today, name: `solax-${key}.csv` });
    } else footer.showPeriod(null);
    if (route.name === "month") month.show(route.month);
    else month.hide();
    if (route.name === "year") year.show(route.year);
    else year.hide();
    if (route.name === "savings" || route.name === "readings") savings.show(route.name);
    else savings.hide();
    if (route.name === "health") health.show();
    else health.hide();
    if (route.name === "settings") settingsView.show(route.section);
    else settingsView.hide();
    window.scrollTo(0, 0);
  };
  window.addEventListener("hashchange", applyRoute);
  applyRoute();

  const views = [header, hero, lifetime, chart, panels, conditions, footer, month, year, savings, settingsView, health];
  let queued = false;
  store.subscribe(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      for (const view of views) view.update();
    });
  });
  window.setInterval(() => header.tick(), 1000);

  try {
    await store.boot();
  } catch (error) {
    page.prepend(banner(`Couldn't load the latest readings. ${error instanceof Error ? error.message : String(error)}`));
  }
}

void start();
