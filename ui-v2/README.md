# SolaX Monitor (UI v2)

The redesigned web interface for **SolaX Monitor**: a fast, framework-free TypeScript application with hand-built SVG charts, responsive scaling from phones to 4K+ wallboards, and full-stack solar analytics from 5-second live power curves to bill savings and panel health diagnostics.

**Try the Live Demo:** [solax-monitor.pages.dev](https://solax-monitor.pages.dev/) *(runs standalone in the browser with a full year of synthetic 5-minute telemetry)*

## What Is New in UI v2

Compared to the legacy v1 interface (`../ui/`), UI v2 is a ground-up redesign focused on clarity, responsiveness, and answering real questions about your solar plant:

* **Zero frameworks, zero charting libraries:** Built in plain TypeScript with custom inline SVG visualizations, yielding a compact bundle, instant view switching, and crisp rendering at any DPI.
* **Six purpose-built screens:** Dedicated **Home**, **Month**, **Year**, **Savings**, **Health**, and **Settings** views instead of a single telemetry page.
* **Server-persisted settings & savings ledger:** Syncs system configuration, tariff slabs, meter readings, billing cycle history, and cleaning dates with SQLite over `/api/v2` across devices.
* **Forecasts & benchmarks everywhere:** End-of-day, end-of-month, and end-of-year projections, 7-day median overlays, and previous-period comparisons.
* **Weather & irradiance context:** Open-Meteo irradiance (expected vs. actual output), high/mid/low cloud cover, UV index, wind compass, humidity, and rain charts on Home plus bulk 30-day and 7-day forecast analysis on Health.
* **Tariff-aware Savings & Payback:** Progressive slab and flat-rate offset calculations (TNEB bi-monthly slabs, CUF-based networking charges + 18% GST, banked units), meter reading logs, atomic cycle closing, and payback tracking.
* **Actionable System Health:** 0-100 health score, energy-loss waterfall (temperature, soiling, inverter and wiring), 30-day performance ratio band, and interactive panel cleaning reminders.
* **Themes, privacy & live motion:** Auto / Light / Dark themes, 12/24-hour clock switching, one-click **Hide identifiers** masking for safe screenshots, and smooth DOM morphing (`src/lib/morph.ts`) that respects `prefers-reduced-motion`.
* **Responsive fluid layout:** Adapts seamlessly from single-column phone layouts with a bottom tab bar to multi-column desktops and scaled 4K+ wallboards.

## Global Navigation & Controls

Every view shares a persistent header and footer:

* **Top Header:** Brand title (`SolaX Monitor · Local network · polling every 5 s`), primary navigation (**Home**, **Month**, **Year**, **Savings**, **Health**), live freshness indicator (`Live · X s ago`), **Hide/Show identifiers** toggle (eye icon), and **Settings** button.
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
* **Synchronized Secondary Chart:** Toggle between **Temperature** (primary and secondary sensors), **Voltage** (Grid V and Solar V), and **Current** (Solar A and Grid A) aligned to the power chart axis.
* **Telemetry & Lifetime Cards:** `NOW` vs. `PEAK` breakdowns for **Solar · DC**, **Grid · AC**, **Temperature** (including heat derating status), and **Lifetime** totals (all-time kWh, running hours, rated power, CO₂ avoided, and estimated lifetime savings via `/api/v2/savings/summary`).
* **Local Conditions (Open-Meteo):** **Irradiance** (direct and diffuse W/m², expected vs. actual kW), **Cloud cover** (High/Mid/Low), **UV index**, **Weather now** (feels like, low/high, sunshine hours), **Wind** (compass and gusts), **Humidity** (5-hour trend and dew point), and **Rain** (5-hour accumulation and probability).

### 2. Month (`#/month` & `#/month/YYYY-MM`)

Track monthly momentum, compare against last month, and drill into any day.

![Month screen in dark theme](../docs/images/ui-v2-month.png)

* **Month Navigation & Pacing:** Step through months, review `Generated so far` (kWh), compare daily average against the prior month, and watch the `On track for` end-of-month projection bar.
* **7 Summary Tiles:** **Best day**, **Lowest day**, **Peak power** (with timestamp), **At the inverter's limit** (duration and top day), **Heat derating** (event count and duration), **Specific yield** (`kWh/kWp`), and **CO₂ avoided**.
* **Daily Generation Bar Chart:** Color-coded bars (Low, High, Projected) with current and previous-month average reference lines. Click any day bar to open that day on Home.
* **Month-to-Date Projection & Daily Range:** Cumulative pace comparison and a dot-plot showing finished-day spread (highlighting best and lowest days).
* **Worth a Look & Export:** Auto-generated monthly takeaways and full-month CSV download from the footer.

### 3. Year (`#/year` & `#/year/YYYY`)

Spot seasonal trends, compare months fairly, and follow long-term output.

![Year screen in dark theme](../docs/images/ui-v2-year.png)

* **Year Navigation & Forecast:** Switch years, view `Generated so far`, best month callout, recorded day count, and projected annual finish bar.
* **9 Summary Tiles:** **Best day**, **Lowest day**, **Best month**, **Peak power**, **At the inverter's limit**, **Heat derating**, **Specific yield**, **CO₂ avoided**, and **Lifetime** (all-time generation and lifetime CO₂ avoided).
* **Monthly Generation Bar Chart:** Jan-Dec totals with an `Average full month` reference line. Click any month bar to drill into Month.
* **Average per Day & Daily Range:** Daily-rate bars normalized for 28/30/31-day months alongside a 12-month daily spread dot-plot.
* **Worth a Look & Export:** Seasonal highlights and year-level CSV download from the footer.

### 4. Savings (`#/savings`)

Turn solar kWh into bill savings, payback progress, and utility cycle records.

![Savings screen in dark theme](../docs/images/ui-v2-savings.png)

* **Cycle Savings & Payback Hero:** Projected net savings for the active billing cycle after networking charges, percentage of bill offset, **Bill with solar** vs. **Without solar**, effective rate per solar unit (`₹/kWh`), and a **Payback** progress bar against system cost.
* **Slab-by-Slab Breakdown:** Shows how solar offsets your highest tariff slabs first (`SLAB · RATE`, `UNITS OFFSET BY SOLAR`, `BILL REMOVED`).
* **Environmental Impact:** Converts lifetime CO₂ avoided into tree-years and driving km using your configured factors.
* **Meter Reading Ledger:** Log import/export meter readings (validated monotonically on both client and server) to track `SOLAR MADE` and `USED AT HOME` deltas.
* **Cycle Closing & History:** Review **Past cycles**, save in-progress close-cycle drafts (`Save as draft`), or lock in final readings (`Close cycle and start next`) atomically in SQLite, carrying banked units forward to the next cycle.
* **Networking Charges, Banked Units & Apr-Mar Charts:** CUF-based networking calculation (plus 18% GST), banked balance tracking ahead of the **31 March** annual lapse date, and financial-year charts for savings, consumption, and self-consumed solar.

### 5. Health (`#/health`)

Evaluate real-world performance against weather potential and time panel cleaning cleanly.

![Health screen in dark theme](../docs/images/ui-v2-health.png)

* **System Health Score (0-100):** Overall rating paired with a prioritized diagnostic action (`One thing to do: ...`) plus summary tiles for **Performance ratio**, **Temperature loss**, **Estimated soiling**, **30-day data coverage**, and **30-day faults**.
* **Energy-Loss Waterfall (`Where today's energy went`):** Bridges modeled **Potential** kWh down through **Temperature**, **Soiling**, and **Inverter & wiring** losses to actual **Generated** kWh.
* **30-Day Performance Ratio Chart & 7-Day Table:** Daily PR% against a `Normal range` band (click any point to open that day on Home) alongside a 7-day `Made` vs. `Expected` table.
* **Interactive Cleaning Advisor:** Tracks `Last cleaned` date, forecasts upcoming rain to avoid wasted washes, estimates recoverable `kWh/day` and `₹/day`, and provides **Mark as cleaned** and **Remind me in 7 days** buttons backed by `/api/v2/settings/site`.

### 6. Settings (`#/settings` & `#/settings/<section>`)

Configure system parameters, tariff slabs, impact factors, location, and UI preferences with ETag-checked persistence and a sticky **Unsaved changes / Discard / Save changes** bar.

![Settings screen in dark theme](../docs/images/ui-v2-settings.png)

| Section | Route | What You Can Configure |
| :--- | :--- | :--- |
| **System** | `#/settings` | Inverter AC rating, PV array size, chart limit line, system cost, commissioning date, and last cleaning date. |
| **Electricity tariff** | `#/settings/tariff` | Tariff type (`Slabs` or `Flat rate`), billing cycle (`Monthly` / `Bi-monthly`), cycle start date, banked units brought in, PV capacity, CUF (%), network charge rate, and inline slab-rate editing (`#/settings/slabs` on phones). |
| **Impact factors** | `#/settings/impact` | Custom emission and equivalence factors (`kg CO₂/kWh`, `kg CO₂/year` per tree, `kg CO₂/km` by car). |
| **Location** | `#/settings/location` | Latitude and longitude for sunrise/sunset and Open-Meteo modeling, plus server timezone. |
| **Data** | `#/settings/data` | Read-only polling interval and inverter serial/address (respects privacy masking), plus upcoming Share and Export controls. |
| **Display** | `#/settings/display` | **Theme** (`Auto` / `Light` / `Dark`), **Hide identifiers** switch, and **24-hour time** switch. |

## Architecture & Source Layout

```text
ui-v2/
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── src/
    ├── main.ts            # App bootstrap, v2 hydration & hash router
    ├── store.ts           # Reactive telemetry state & SSE live stream
    ├── periods.ts         # Calendar day / month / year helpers
    ├── format.ts          # Unit, currency, and 12/24h time formatters
    ├── styles.css         # Fluid rem typography, themes, responsive grid
    ├── api/               # Transport interface, /api/v2 browser client, demo & Rust bindings
    ├── charts/            # Hand-built SVG charts (power, bars, dot-plots, waterfall)
    ├── views/             # Screen renderers, header, footer & cards
    ├── month/             # Month view models & cache
    ├── year/              # Year view models & cache
    ├── savings/           # Tariff engine, SQLite-synced ledger, lifetime summary & payback
    ├── health/            # Health score, PR band, loss waterfall & cleaning advisor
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
