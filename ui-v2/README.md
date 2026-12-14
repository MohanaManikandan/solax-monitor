# SolaX Monitor – UI v2 (Home, Month, Year, Savings, Settings)

A from-scratch rebuild of the Home page from the design file. Nothing is reused from v1 except the Rust binding contract.

- `src/api/*` is byte-identical to v1 (bindings, transport, browser, demo). It still needs `../../../crates/solax-api/bindings/*` to type-check, as in v1.
- Framework-free TypeScript, hand-built SVG charts, no chart library.
- Fully fluid, full-width layout. Everything is sized in rem. Above 1920px the root font scales with the viewport (32px at 3840, capped at 5200px+), so 4K looks like 1080p at 2x. Breakpoints reflow to 2/3 columns at 1100/900px, down to a single column on phones.
- Screens are hash routes: `#/` Home, `#/month` and `#/month/YYYY-MM` Month. Savings is `#/savings`. Settings is `#/settings` and `#/settings/<section>`. Health is still a disabled placeholder.
- Month reads `transport.days(from, to)` only (no API changes) and patches today's row from the live stream. Selecting a day bar opens that day on Home. There is no month CSV export, because the API only exports one day at a time, so the download link is hidden on Month. The Savings row on Lifetime is omitted because there is no tariff data.

    npm install
    VITE_DEMO_MODE=true npm run dev   # demo data, no backend
    npm run dev                       # proxies /api to 127.0.0.1:8081
    npx vitest run && npx tsc --noEmit && npx vite build

## Year screen

`#/year` and `#/year/YYYY`: hero with year-end estimate, nine tiles (best/lowest day, best month, peak, limit, derating, specific yield, CO₂, lifetime), monthly bars, average per day, daily range, and insights. Clicking a month bar opens that month. Code lives in `src/year/`, `src/charts/year.ts` and `src/views/year.ts`.

## Savings screen

`#/savings`: bill-cycle estimate, payback, slab ladder, impact, meter readings, close cycle, networking charges, banked units and Apr-Mar monthly charts. Code lives in `src/savings/`, `src/charts/savings.ts`, `src/views/savings.ts` and `src/views/savings-settings.ts`.

The API has no tariff or meter data, so (without touching `src/api/*`):

- Settings (tariff, slabs, cycle, networking charge, system cost, impact factors) are kept in localStorage as `solax.v2.savings.settings`. the Settings screen edits that record (the old stand-in dialog is gone; the Savings chip links to `#/settings/tariff`).
- Meter readings and closed cycles are kept in localStorage as `solax.v2.savings.ledger`, in this browser only.
- Solar made between readings is summed from `transport.days()`; a reading's own day counts by a half-sine daylight share.
- The demo build seeds a sample ledger in memory and never writes storage.

## Settings screen

`#/settings` (desktop: section list beside one section; phone: an index of sections with their current values, then one section per page with Save and Discard pinned). `#/settings/system|tariff|impact|location|data|display`, and `#/settings/slabs` for the phone's slab page. Code: `src/settings/` (`app.ts`, `form.ts`, `store.ts`, `sun.ts`), `src/views/settings.ts`, `src/lib/theme.ts`.

One draft of every field; Save writes two localStorage records (`solax.v2.savings.settings`, as before, and `solax.v2.settings` for the rest), Discard throws the draft away. `SettingsStore` applies the values to the page and notifies the views; the demo build keeps edits in memory only.

- **System**: inverter rating and array size override the registry's (`cfg.ratingW`, `cfg.kwp`); chart limit line is the server's own until Array size or Inverter rating is picked (`cfg.limitW`); system cost feeds payback; commissioning date shows as "In service since" on Home's Lifetime card; "panels last cleaned" is stored for Health.
- **Electricity tariff**: provider (read-only, TNEB), tariff type, cycle length and start, banked units, plant capacity (the same value as Array size), CUF, network charge rate, per-row slab editing. A flat rate field appears when Flat rate is chosen (not in the design, needed for it to work). Domestic share and GST are no longer editable (the design has no fields for them); they keep their stored values.
- **Impact factors**: grid, tree and car factors; the grid factor also drives the CO₂ figures on Home, Month and Year.
- **Location**: coordinates are stored here and used for sunrise/sunset only when the server sends none. Time zone is read-only (the server's).
- **Data**: polling interval and inverter address are read-only (server settings; the API cannot change them). Export and snapshot buttons are disabled until the Share / Export screen exists.
- **Display**: Auto / Light / Dark theme (`html[data-theme]`; Auto follows the device), hide identifiers (same switch as the header's), 24-hour time (12-hour changes clocks, chart ticks and the weather hour labels; Savings meter-reading stamps stay 24-hour).

## Health screen

`#/health` — "System health": the output measured against what the weather says it should have been. No new API: expected output comes from `transport.weather(date)` (hourly sunshine, temperature, rain) and `cfg.kwp`.

- `src/health/model.ts` (pure): hourly potential kWh, temperature loss (`0.35 %/°C` over `T + 0.025·G − 25`), performance ratio per day, the typical band, soiling inferred as the drop of the recent five-day median from the baseline (days just after the last rain of 5 mm or more, or the "Panel last cleaned" date), coverage, faults, 0–100 score and grade, the energy waterfall, the last seven days and the cleaning advice.
- `src/health/data.ts`: loads 30 days of weather with six workers, caches finished days, adds a best-effort 7-day forecast for the "rain is due" line.
- `src/charts/health.ts`: performance chart (clickable days open Home on that day), waterfall, ring.
- `src/views/health.ts`: desktop two-column layout; ≤899 px one column with the waterfall in place of the stacked bar; week cards at ≥1360 px, table below.
- "Mark as cleaned" writes the Settings date; "Remind me in 7 days" stores `snoozeUntil` (Settings store).
- Soiling is an estimate, and the screen says so. With fewer than five compared days it shows "Not enough data" rather than a score.

## Home: Lifetime savings

The Lifetime card ends with "Savings, estimated" as in the design: lifetime kWh × the effective rupees per solar unit from Savings, without opening that screen (`src/savings/lifetime.ts`). With no meter readings it shows "Add readings" linking to Savings.

## Design review round

Phone tab bar, Home phone layout (Live readings switch, compact Conditions), one-line Daily range on Month/Year phones, CSV download for a month or year, brighter weather icons, Health cleaning card and wording. See SPEC.md §5.8.

## Animation
Home cards animate to new readings (`src/lib/morph.ts` + CSS transitions); reduced-motion respected.
