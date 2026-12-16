# SolaX Monitor (UI v2)

The redesigned web interface for **SolaX Monitor**: a fast, framework-free TypeScript application with hand-built SVG charts, responsive scaling from phones to 4K+ wallboards, and full-stack solar analytics from 5-second live power curves to bill savings and panel health diagnostics.

**Try the Live Demo:** [solax-monitor.pages.dev](https://solax-monitor.pages.dev/) *(runs standalone in the browser with a full year of synthetic 5-minute telemetry)*

## What Is New in UI v2

Compared to the legacy v1 interface (`../ui/`), UI v2 is a ground-up redesign focused on clarity, responsiveness, and answering real questions about your solar plant:

* **Zero frameworks, zero charting libraries:** Built in plain TypeScript with custom inline SVG visualizations, yielding a compact bundle, instant view switching, and crisp rendering at any DPI.
* **Seven purpose-built screens:** Dedicated **Home**, **Month**, **Year**, **Savings**, **Readings**, **Health**, and **Settings** views instead of a single telemetry page.
* **Server-persisted settings & savings ledger:** Syncs system configuration, tariff slabs, meter readings, billing cycle history (including closing `impEnd`/`expEnd` meter registers), and cleaning dates with SQLite over `/api/v2` across devices.
* **Forecasts & benchmarks everywhere:** End-of-day, end-of-month, and end-of-year projections, 7-day median overlays, and previous-period comparisons.
* **Weather & irradiance context:** Open-Meteo irradiance (`W/m²` vs. expected kW), high/mid/low cloud cover, UV index, wind compass, humidity, and rain charts on Home plus bulk 30-day and 7-day forecast analysis on Health.
* **Tariff-aware Savings & Meter Ledger:** Progressive slab and flat-rate offset calculations (TNEB bi-monthly slabs, integer-rounded CUF networking charges with configurable GST, and banked units) across **Savings**, paired with monotonic meter reading logs, Past cycles energy/savings history, and atomic cycle closing on **Readings**.
* **Actionable System Health:** 0-100 health score, energy-loss waterfall (temperature, soiling, inverter and wiring), 30-day performance ratio band, and interactive panel cleaning reminders.
* **Shareable snapshots, themes, branding & live motion:** Client-side **Share a snapshot** modal/bottom sheet (1x/2x/3x PNG export with Light/Dark/Auto theme override, identifier masking, copy, download, and mobile share), theme-aware solar header brand mark and adaptive SVG favicon/PWA manifest (`public/`), 12/24-hour clock switching, one-click **Hide identifiers** masking, and smooth DOM morphing (`src/lib/morph.ts`) that respects `prefers-reduced-motion`.
* **Responsive fluid layout:** Adapts seamlessly from single-column phone layouts with a bottom tab bar to multi-column desktops and scaled 4K+ wallboards.

## Global Navigation & Controls

Every view shares a persistent header and footer:

* **Top Header:** Solar emblem brand mark (`SolaX Monitor · Local network · polling every 5 s`), primary navigation (**Home**, **Month**, **Year**, **Savings**, **Readings**, **Health**), sunrise/sunset pill on wide screens, live freshness indicator (`Live · X s ago` or `Asleep · resumes ...`, collapsed to a crescent moon icon on narrow screens), **Share a snapshot** button (camera icon on desktop), **Hide/Show identifiers** toggle (eye icon), and **Settings** button.
* **Footer:** Displays the inverter serial (masked in privacy mode), firmware version, API version, history start date, reading count, SQLite storage size, and a **context-aware CSV export link** (`Download today as CSV`, `Download this month as CSV`, or `Download this year as CSV` backed by `/api/v2/export`).

## Page-by-Page Guide

### 1. Home (`#/`)

Your real-time cockpit for live generation, daily pacing, electrical telemetry, and local weather.

![Home screen in dark theme](../docs/images/ui-v2-home.png)

* **Live Status Hero:** Operating state (such as `Healthy · Normal mode`), live output in Watts, `% of limit`, `Generated today` (kWh), and `On pace for` end-of-day projection with a min-max range.
* **Interactive Power Chart:**
  * Switch between **Full day** and **So far** windows on the current day.
  * Step with **Previous day** / **Next day**, pick any historical date with **Choose a day**, or jump back to **Today**.
  * Inspect output against the dashed **Inverter limit**, **7-day median** curve, **Peak** and **Now** markers, sunrise/sunset bounds, and an hourly outdoor temperature strip along the bottom axis.
* **Synchronized Secondary Chart:** Toggle between **Temperature** (`Internal sensor` and `Heat sink sensor`), **Voltage** (`Grid` and `Solar`, trimming outlier tails with `Axis shows the usual range`), and **Current** (`Solar` and `Grid`) aligned to the power chart axis with peak and `Now` labels.
* **Telemetry & Lifetime Cards:** `NOW` vs. `PEAK` breakdowns for **Solar · DC**, **Grid · AC**, **Temperature** (`Internal sensor`, `Heat sink sensor`, and heat derating status), and **Lifetime** totals (all-time kWh, running hours, rated power, CO₂ avoided, and estimated lifetime savings via `/api/v2/savings/summary`).
* **Local Conditions (Open-Meteo):** **Irradiance** (direct and diffuse W/m², expected vs. actual kW), **Cloud cover** (High/Mid/Low), **UV index**, **Weather now** (feels like, low/high, sunshine hours), **Wind** (compass and gusts), **Humidity** (5-hour trend and dew point), and **Rain** (5-hour accumulation and probability).

### 2. Month (`#/month` & `#/month/YYYY-MM`)

Track monthly momentum, compare against last month, and drill into any day.

![Month screen in dark theme](../docs/images/ui-v2-month.png)

* **Month Navigation & Pacing:** Step through months, review `Generated so far` (kWh), compare daily average against the prior month, and watch the `On track for` end-of-month projection bar.
* **7 Summary Tiles:** **Best day**, **Lowest day**, **Peak power** (with timestamp), **At the inverter's limit** (duration and top day), **Heat derating** (event count and duration), **Specific yield** (`kWh/kWp`), and **CO₂ avoided**.
* **Daily Generation Bar Chart:** Solid solar-amber bars (`Projected` dashed outline for upcoming days) with current and previous-month average reference lines. Click any day bar to open that day on Home.
* **Month-to-Date Projection & Daily Range:** Cumulative pace comparison, a dot-plot with the `Low – High generation` heat color scale showing finished-day spread (highlighting best and lowest days), and full-month CSV download from the footer.

### 3. Year (`#/year` & `#/year/YYYY`)

Spot seasonal trends, compare months fairly, and follow long-term output.

![Year screen in dark theme](../docs/images/ui-v2-year.png)

* **Year Navigation & Forecast:** Switch years, view `Generated so far`, best month callout, recorded day count, and projected annual finish bar.
* **9 Summary Tiles:** **Best day**, **Lowest day**, **Best month**, **Peak power**, **At the inverter's limit**, **Heat derating**, **Specific yield**, **CO₂ avoided**, and **Lifetime** (all-time generation and lifetime CO₂ avoided).
* **Monthly Generation Bar Chart:** Solid solar-amber Jan-Dec totals (with dashed projection outline on the active month) and an `Average full month` reference line. Click any month bar to drill into Month.
* **Average per Day & Daily Range:** Daily-rate bars normalized for 28/30/31-day months alongside a 12-month daily spread dot-plot carrying the `Low – High generation` color scale, plus year-level CSV download from the footer.

### 4. Savings (`#/savings`)

Turn solar kWh into bill estimates, payback progress, and long-term trends.

![Savings screen in dark theme](../docs/images/ui-v2-savings.png)

* **Cycle Savings & Payback Hero:** Projected net savings for the active billing cycle after networking charges, green percentage bar for bill offset (`Share of your bill solar removes`), **Bill with solar** vs. **Without solar**, effective rate per solar unit (`₹/kWh`), and an amber **Payback** progress bar against system cost.
* **Slab-by-Slab Breakdown:** Shows how solar offsets your highest tariff slabs first (`SLAB · RATE`, `UNITS OFFSET BY SOLAR`, `BILL REMOVED`).
* **Environmental Impact:** Converts lifetime CO₂ avoided into tree-years and driving km using your configured factors.
* **Banked Units & Monthly Charts:** Blue **Banked units** progress bar ahead of the **31 March** financial-year boundary, blue monthly balance bars, and financial-year charts for **Savings by month** (green, `₹ thousands`), **Electricity consumption** (teal, `kWh a month`), and **Self-consumed solar** (amber, `kWh a month`).

### 5. Readings (`#/readings`)

Record utility meter registers, inspect cycle energy balances, and close each billing cycle.

![Readings screen in dark theme](../docs/images/ui-v2-readings.png)

* **Meter Readings Ledger:** Log import/export meter readings (validated monotonically on both client and server) to track running `SOLAR MADE` and `TOTAL CONSUMPTION` (`solar + import delta - export delta`) totals and per-reading deltas.
* **Past Cycles:** Displays `Imported`, `Exported`, `Solar made`, and `Self-used` kWh columns for active and closed cycles alongside a subtitle showing saved, networking, and banked figures backed by persisted `impEnd`/`expEnd` registers in SQLite.
* **Close This Cycle:** Previews banked units carried over and final cycle bill, supports **Save as draft**, and commits final readings and closing balances atomically via **Close cycle and start next**.
* **Networking Charges:** Shows CUF-based domestic networking charges (`round(capacity kW × 24 × CUF × days) × rate × share`, with GST included when configured > 0%).

### 6. Health (`#/health`)

Evaluate real-world performance against weather potential and time panel cleaning cleanly.

![Health screen in dark theme](../docs/images/ui-v2-health.png)

* **System Health Score (0-100):** Overall rating paired with a prioritized diagnostic action (`One thing to do: ...`) plus summary tiles for **Performance ratio**, **Temperature loss**, **Estimated soiling**, **30-day data coverage**, and **30-day faults**.
* **Energy-Loss Waterfall (`Where today's energy went`):** Bridges modeled **Potential** kWh down through **Temperature**, **Soiling**, and **Inverter & wiring** losses to actual **Generated** kWh.
* **30-Day Performance Ratio Chart & 7-Day Table:** Daily PR% against a `Normal range` band (click any point to open that day on Home) alongside a 7-day `Made` vs. `Expected` table.
* **Interactive Cleaning Advisor:** Tracks `Last cleaned` date, forecasts upcoming rain to avoid wasted washes, estimates recoverable `kWh/day` and `₹/day`, and provides **Mark as cleaned** and **Remind me in 7 days** buttons backed by `/api/v2/settings/site`.

### 7. Settings (`#/settings` & `#/settings/<section>`)

Configure system parameters, tariff slabs, impact factors, location, and UI preferences with ETag-checked persistence and a sticky **Unsaved changes / Discard / Save changes** bar.

![Settings screen in dark theme](../docs/images/ui-v2-settings.png)

| Section | Route | What You Can Configure |
| :--- | :--- | :--- |
| **System** | `#/settings` | Inverter AC rating, PV array size, chart limit line, system cost, commissioning date, and last cleaning date. |
| **Electricity tariff** | `#/settings/tariff` | Tariff type (`Slabs` or `Flat rate`), billing cycle (`Monthly` / `Bi-monthly`), cycle start date, banked units brought in, commissioned plant size (`kW`), CUF (`%`), network charge rate, network charge GST (`%`), and inline slab-rate editing (`#/settings/slabs` on phones). |
| **Impact factors** | `#/settings/impact` | Custom emission and equivalence factors (`kg CO₂/kWh`, `kg CO₂/year` per tree, `kg CO₂/km` by car). |
| **Location** | `#/settings/location` | Latitude and longitude for sunrise/sunset and Open-Meteo modeling, plus server timezone. |
| **Data** | `#/settings/data` | Read-only polling interval and inverter serial/address (respects privacy masking), **Take a full-page snapshot…** PNG capture modal, and CSV export entry. |
| **Display** | `#/settings/display` | **Theme** (`Auto` / `Light` / `Dark`), **Hide identifiers** switch, and **24-hour time** switch. |

## Architecture & Source Layout

```text
ui-v2/
├── index.html
├── package.json
├── public/                # Adaptive SVG/ICO favicons, Apple touch icon & site.webmanifest
├── tsconfig.json
├── vite.config.ts
└── src/
    ├── main.ts            # App bootstrap, v2 hydration & hash router
    ├── store.ts           # Reactive telemetry state & SSE live stream
    ├── demo-sleep.ts      # Night-sleep poller wrapper for demo mode
    ├── periods.ts         # Calendar day / month / year helpers
    ├── format.ts          # Unit, currency, and 12/24h time formatters
    ├── styles.css         # Fluid rem typography, themes, responsive grid
    ├── api/               # Transport interface, /api/v2 browser client, demo & Rust bindings
    ├── charts/            # Hand-built SVG charts (power, bars, dot-plots, waterfall)
    ├── views/             # Screen renderers, header, footer, snapshot modal & cards
    ├── month/             # Month view models & cache
    ├── year/              # Year view models & cache
    ├── savings/           # Tariff engine, SQLite-synced ledger, lifetime summary & payback
    ├── health/            # Health score, PR band, loss waterfall & cleaning advisor
    ├── snapshot/          # Client-side offscreen DOM cloning & PNG export renderer
    ├── settings/          # Settings form validation & server/local store
    └── lib/               # DOM, SVG icons, routing, theme & morph utilities
```

### Shared Rust Wire Types

`src/api/bindings.ts` imports generated TypeScript types directly from `../../../crates/solax-api/bindings/` (both v1 types and v2 types under `bindings/v2/`) so frontend and backend contracts stay type-checked together.

### Responsive Scaling

* **Ultra-wide / 4K+ displays:** Scales root font size smoothly above `1920 px` (`32 px` at `3840 px`, capped above `5200 px`) so wallboards remain legible across a room.
* **Desktop & Tablet:** Reflows cleanly across multi-column grids (`1100 px` and `900 px` breakpoints).
* **Mobile (`<= 899 px`):** Switches to a single-column layout with a bottom tab bar, compact Conditions/Live-readings views, and drill-down Settings pages.

### Server Persistence, Local Preferences & Demo Mode

* **Server storage (`/api/v2`):** Site/system settings, tariff slabs, impact factors, location coordinates, meter readings, closed cycles, drafts, and cleaning dates are persisted in SQLite with `If-Match` ETag concurrency checks (pre-v2 browser `localStorage` readings are migrated once automatically if the server ledger is empty).
* **Browser-local preferences:** UI display settings (`theme`, `hour24`, `solax.v2.hide-identifiers`, and `solax.v2.companion`) stay per-browser in `localStorage`.
* **Demo mode (`VITE_DEMO_MODE=true`):** Synthesizes a full year of 5-minute telemetry in the visitor's timezone and seeds a sample savings ledger **in memory only** without writing to `localStorage` or calling a backend.

## Development & Scripts

Install dependencies:

```sh
cd ui-v2
npm install
```

Run in **Demo Mode** (no backend required):

```sh
VITE_DEMO_MODE=true npm run dev
```

Run against a **local Rust backend** (Vite proxies `/api` and `/healthz` to `127.0.0.1:8081`):

```sh
npm run dev
```

Run type checks, unit tests, and production bundle (outputs to `dist/`):

```sh
npm run check
npm test
npm run build
```
