# SolaX Monitor — UI v2

Redesigned web interface for SolaX Monitor, built from scratch in zero-framework TypeScript with custom inline SVG charts and a fluid responsive layout.

## What Is New & What Changed from v1

- **Expanded multi-screen navigation**: Adds dedicated **Year** (`#/year`), **System Health** (`#/health`), **Savings** (`#/savings`), and **Settings** (`#/settings`) views alongside redesigned **Home** (`#/`) and **Month** (`#/month`) screens.
- **Zero-dependency SVG visualizations**: Replaces v1's chart setup with hand-built responsive SVG charts across power, weather, monthly/annual bars, tariff slab ladders, and health performance/waterfall views.
- **Fluid 4K-to-phone layout**: Uses `rem`-scaled sizing (scaling smoothly above 1920 px up to 4K displays), multi-column desktop/tablet grids, and a phone layout with a bottom tab bar, compact live-readings switcher, and single-line daily range strips.
- **Theming, privacy & live motion**: Adds Auto / Light / Dark themes (`data-theme`), 12/24-hour clock switching, identifier masking, and live DOM morphing (`src/lib/morph.ts`) that respects `prefers-reduced-motion`.
- **Server-persisted settings & savings ledger**: Stores system/tariff/impact/location settings, meter readings, cycle history, and cleaning logs in SQLite via `/api/v2` (including ETag concurrency checks and automatic one-time migration from legacy browser `localStorage`), while keeping browser-local display preferences (`theme`, `12/24h`) in `localStorage` and demo mode changes in memory.

## Screens

- **Home (`#/`)**: Live generation, grid/inverter readings, intraday power chart with weather condition strip, daily forecast/sun times, and a **Lifetime** summary card including estimated cumulative savings.
- **Month (`#/month`, `#/month/YYYY-MM`)**: Monthly yield bar chart, best/lowest day and peak/limit tiles, daily range strip, CSV download for the month, and click-through from any day bar back to Home.
- **Year (`#/year`, `#/year/YYYY`)**: Year-end yield projection, nine summary tiles (best/lowest day, best month, peak, output limit, thermal derating, specific yield, CO₂ avoided, lifetime total), monthly totals, daily average/range, and monthly CSV download.
- **Health (`#/health`)**: Weather-adjusted performance view comparing actual output against modeled hourly solar/temperature potential (`0–100` score, energy loss waterfall, inferred soiling drift from rain/cleaning baseline, fault counts, 7-day history, and cleaning reminders).
- **Savings (`#/savings`)**: Billing-cycle bill and offset projection, progressive tariff slab ladder, fixed networking + GST calculations, banked-unit balance and financial-year lapse tracking, payback progress, manual meter-reading log, cycle closing, and Apr–Mar monthly breakdowns.
- **Settings (`#/settings`, `#/settings/<section>`)**: Split-pane desktop view and mobile drill-down pages for `system`, `tariff` (`slabs`), `impact`, `location`, `data`, and `display` preferences with draft Save / Discard controls.

## Structure

- `src/views/`: Screen renderers and UI cards (`hero`, `chart-card`, `conditions`, `lifetime`, `month`, `year`, `health`, `savings`, `settings`, `header`, `footer`, `panels`).
- `src/charts/`: Custom SVG chart builders (`power`, `month`, `year`, `health`, `savings`, `companion`, `axis`, `scale`).
- `src/month/`, `src/year/`, `src/health/`, `src/savings/`, `src/settings/`: Pure domain models, calculators, calendar helpers, and state stores for each feature area.
- `src/api/`: Transport interface (`transport.ts`), same-origin server client (`browser.ts`, targeting `/api/v2`), synthetic 1-year offline client (`demo.ts`), and re-exported v1/v2 Rust types (`bindings.ts`, importing from `../../../crates/solax-api/bindings/*`).
- `src/lib/`: Lightweight DOM, SVG icon, route hashing, theme, and transition helpers.

## Development

Prerequisites: Node.js 20+ (26 in Docker) and the generated TypeScript bindings at `../crates/solax-api/bindings/` (present in the repository checkout).

```sh
npm install

# Run standalone offline demo (synthetic telemetry, no backend needed)
VITE_DEMO_MODE=true npm run dev

# Run against local Rust server (proxies /api and /healthz to 127.0.0.1:8081)
npm run dev

# Type-check, unit tests, and production bundle (outputs to dist/)
npm run check
npm test
npm run build
```
