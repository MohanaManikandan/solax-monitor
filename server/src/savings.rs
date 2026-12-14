//! Server-side savings summary calculation (B9), matching `ui-v2/src/savings/`.

use std::f64::consts::PI;

use chrono::{Months, NaiveDate, NaiveDateTime, Timelike};
use solax_api::v2::{SavingsBasis, SavingsSettings, SavingsSummary, SettingsState, Slab, TariffKind};

/// Minimum elapsed days between cycle baseline and latest reading before extrapolating.
const MIN_ELAPSED_DAYS: f64 = 0.5;

/// The bill for `units` under progressive tariff slabs.
pub fn slab_bill(units: f64, slabs: &[Slab]) -> f64 {
    let mut low = 0.0;
    let mut total = 0.0;
    for slab in slabs {
        let high = slab.up_to.unwrap_or(f64::INFINITY);
        total += (units.min(high) - low).max(0.0) * slab.rate;
        low = high;
        if units <= high {
            break;
        }
    }
    total
}

/// The energy bill for `units` under whichever tariff is active.
pub fn bill_for(units: f64, settings: &SavingsSettings) -> f64 {
    let used = units.max(0.0);
    match settings.tariff {
        TariffKind::Flat => used * settings.flat_rate,
        TariffKind::Slabs => slab_bill(used, &settings.slabs),
    }
}

/// Networking charge (+ optional GST) on rounded CUF units over `days` billing days.
pub fn networking_total(settings: &SavingsSettings, days: i64) -> f64 {
    let units = (settings.capacity_kw * 24.0 * settings.cuf * (days as f64)).round();
    let charge = units * settings.network_rate * settings.domestic_share;
    let gst = charge * settings.gst;
    charge + gst
}

/// Number of calendar days in the cycle starting on `start` for `cycle_months`.
pub fn cycle_days_for(start: &str, cycle_months: u8) -> Option<i64> {
    let start_date = NaiveDate::parse_from_str(start, "%Y-%m-%d").ok()?;
    let next_start = start_date.checked_add_months(Months::new(u32::from(cycle_months)))?;
    Some((next_start - start_date).num_days().max(1))
}

/// Share `[0, 1]` of a day's solar generation completed by fractional local hour `hour`.
pub fn daylight_share(hour: f64) -> f64 {
    let t = ((hour - 6.0) / 12.0).clamp(0.0, 1.0);
    (1.0 - (PI * t).cos()) / 2.0
}

/// Cumulative solar yield (kWh) from the start of `sorted_days` up to local timestamp `stamp`.
pub fn solar_at(
    sorted_days: &[(NaiveDate, f64)],
    today: NaiveDate,
    now_hour: f64,
    stamp: NaiveDateTime,
) -> f64 {
    let target_date = stamp.date();
    let hour = f64::from(stamp.hour()) + f64::from(stamp.minute()) / 60.0;
    let now_share = daylight_share(now_hour).max(1e-6);
    let mut sum = 0.0;
    for &(date, kwh) in sorted_days {
        if date < target_date {
            sum += kwh;
        } else if date == target_date {
            let share = daylight_share(hour);
            if date == today {
                sum += kwh * (share / now_share).min(1.0);
            } else {
                sum += kwh * share;
            }
        } else {
            break;
        }
    }
    sum
}

/// Compute `GET /api/v2/savings/summary` from settings, ledger, daily yields, and lifetime kWh.
pub fn compute_summary(
    settings: &SettingsState,
    daily_yields: &[(NaiveDate, f64)],
    today: NaiveDate,
    now_hour: f64,
    lifetime_kwh: Option<f64>,
    as_of: i64,
) -> SavingsSummary {
    let current_eff = compute_current_cycle_eff(settings, daily_yields, today, now_hour);
    let (effective_rate_inr_per_kwh, basis) = if let Some(eff) = current_eff {
        (Some(eff), Some(SavingsBasis::CurrentCycle))
    } else if let Some(closed_eff) = settings.ledger.closed.iter().rev().find_map(|c| c.eff) {
        (Some(closed_eff), Some(SavingsBasis::LastClosedCycle))
    } else {
        (None, None)
    };

    let lifetime_saved_inr = match (effective_rate_inr_per_kwh, lifetime_kwh) {
        (Some(eff), Some(total_kwh)) if eff > 0.0 => Some(total_kwh * eff),
        _ => None,
    };

    SavingsSummary {
        lifetime_saved_inr,
        effective_rate_inr_per_kwh,
        basis,
        as_of,
    }
}

fn compute_current_cycle_eff(
    settings: &SettingsState,
    daily_yields: &[(NaiveDate, f64)],
    today: NaiveDate,
    now_hour: f64,
) -> Option<f64> {
    let cycle_start_prefix = format!("{}T00:00", settings.savings.cycle_start);
    let cycle_days = cycle_days_for(&settings.savings.cycle_start, settings.savings.cycle_months)?;

    let mut in_cycle: Vec<_> = settings
        .ledger
        .readings
        .iter()
        .filter(|r| r.at >= cycle_start_prefix)
        .collect();
    in_cycle.sort_by(|a, b| a.at.cmp(&b.at));

    if in_cycle.len() < 2 {
        return None;
    }
    let baseline = in_cycle[0];
    let latest = in_cycle[in_cycle.len() - 1];

    let base_dt = NaiveDateTime::parse_from_str(&baseline.at, "%Y-%m-%dT%H:%M").ok()?;
    let latest_dt = NaiveDateTime::parse_from_str(&latest.at, "%Y-%m-%dT%H:%M").ok()?;
    let elapsed = (latest_dt - base_dt).num_seconds() as f64 / 86_400.0;
    if elapsed < MIN_ELAPSED_DAYS {
        return None;
    }

    let d_imp = latest.imp - baseline.imp;
    let d_exp = latest.exp - baseline.exp;
    let solar =
        solar_at(daily_yields, today, now_hour, latest_dt) - solar_at(daily_yields, today, now_hour, base_dt);
    let used_so_far = solar + d_imp - d_exp;
    if !(used_so_far > 0.0) {
        return None;
    }

    let scale = cycle_days as f64 / elapsed;
    let usage = used_so_far * scale;
    let net_projected = (d_imp - d_exp) * scale;
    let billable = (net_projected - settings.savings.banked0).max(0.0);
    let without = bill_for(usage, &settings.savings);
    let with_solar = bill_for(billable, &settings.savings);
    let gross = without - with_solar;
    let network = networking_total(&settings.savings, cycle_days);
    let saved = gross - network;
    let offset = usage - billable;
    if offset > 0.0 {
        Some(saved / offset)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use solax_api::v2::{ClosedCycle, LedgerData, MeterReading, SiteSettings};

    fn default_slabs() -> Vec<Slab> {
        vec![
            Slab { up_to: Some(100.0), rate: 0.0 },
            Slab { up_to: Some(200.0), rate: 2.35 },
            Slab { up_to: Some(400.0), rate: 4.5 },
            Slab { up_to: Some(500.0), rate: 6.3 },
            Slab { up_to: Some(600.0), rate: 8.4 },
            Slab { up_to: Some(800.0), rate: 9.45 },
            Slab { up_to: Some(1000.0), rate: 10.5 },
            Slab { up_to: None, rate: 11.55 },
        ]
    }

    fn fixture_settings() -> SavingsSettings {
        SavingsSettings {
            tariff: TariffKind::Slabs,
            flat_rate: 6.5,
            slabs: default_slabs(),
            cycle_months: 2,
            cycle_start: "2026-11-01".into(),
            banked0: 0.0,
            capacity_kw: 3.3,
            cuf: 0.21,
            network_rate: 1.59,
            domestic_share: 0.2,
            gst: 0.18,
            system_cost: 185000.0,
            grid_kg_per_kwh: 0.71,
            tree_kg_per_year: 21.0,
            car_kg_per_km: 0.12,
        }
    }

    fn fixture_state(readings: Vec<MeterReading>, closed: Vec<ClosedCycle>) -> SettingsState {
        SettingsState {
            version: 1,
            etag: "1".into(),
            site: SiteSettings {
                rating_w: Some(3000.0),
                array_kw: Some(3.3),
                limit_source: None,
                commissioned: None,
                cleaned: None,
                snooze_until: None,
                lat: Some(12.9716),
                lon: Some(77.5946),
            },
            savings: fixture_settings(),
            ledger: LedgerData {
                readings,
                closed,
                draft: None,
            },
            cleanings: vec![],
            provider_name: None,
            max_output_kw: Some(3.3),
        }
    }

    #[test]
    fn slab_bill_and_networking_match_ui_vectors() {
        let s = fixture_settings();
        // Matches ui-v2/src/savings.test.ts assertions:
        assert!((slab_bill(1011.0, &s.slabs) - 6722.05).abs() < 0.05);
        assert_eq!(slab_bill(100.0, &s.slabs), 0.0);
        let net = networking_total(&s, 61);
        assert!((net - 380.8).abs() < 0.5);
        let tneb_bill = SavingsSettings {
            capacity_kw: 3.0,
            cuf: 0.21,
            network_rate: 1.6,
            gst: 0.0,
            ..s.clone()
        };
        assert!((networking_total(&tneb_bill, 61) - 295.04).abs() < 1e-6);
        assert!((networking_total(&tneb_bill, 59) - 285.44).abs() < 1e-6);
        assert!((networking_total(&tneb_bill, 29) - 140.16).abs() < 1e-6);
    }

    #[test]
    fn solar_curve_and_cumulative_yield_match_ui_vectors() {
        assert_eq!(daylight_share(6.0), 0.0);
        assert_eq!(daylight_share(18.0), 1.0);
        assert!((daylight_share(12.0) - 0.5).abs() < 1e-6);

        let d1 = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        let yields: Vec<(NaiveDate, f64)> = (0..40)
            .map(|i| (d1 + chrono::Duration::days(i), 16.0))
            .collect();
        let today = NaiveDate::from_ymd_opt(2026, 12, 11).unwrap();
        let stamp_midnight = NaiveDateTime::parse_from_str("2026-11-03T00:00", "%Y-%m-%dT%H:%M").unwrap();
        let stamp_noon = NaiveDateTime::parse_from_str("2026-11-03T12:00", "%Y-%m-%dT%H:%M").unwrap();
        assert!((solar_at(&yields, today, 12.0, stamp_midnight) - 32.0).abs() < 1e-6);
        assert!((solar_at(&yields, today, 12.0, stamp_noon) - 40.0).abs() < 1e-6);
    }

    #[test]
    fn summary_matches_current_cycle_last_closed_fallback_and_empty_ledger() {
        let d1 = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        let yields: Vec<(NaiveDate, f64)> = (0..40)
            .map(|i| (d1 + chrono::Duration::days(i), 16.0))
            .collect();
        let today = NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();

        // Empty ledger returns nulls.
        let empty = compute_summary(&fixture_state(vec![], vec![]), &yields, today, 12.0, Some(3152.2), 1000);
        assert_eq!(empty.lifetime_saved_inr, None);
        assert_eq!(empty.effective_rate_inr_per_kwh, None);
        assert_eq!(empty.basis, None);

        // Current cycle from ui-v2/src/savings.test.ts fixture readings.
        let readings = vec![
            MeterReading { at: "2026-11-01T00:00".into(), imp: 5420.0, exp: 3110.0 },
            MeterReading { at: "2026-12-10T08:00".into(), imp: 5812.0, exp: 3540.0 },
        ];
        let cur = compute_summary(&fixture_state(readings, vec![]), &yields, today, 12.0, Some(3152.2), 2000);
        assert_eq!(cur.basis, Some(SavingsBasis::CurrentCycle));
        let eff = cur.effective_rate_inr_per_kwh.unwrap();
        assert!(eff > 5.0 && eff < 12.0, "eff={eff}");
        assert!((cur.lifetime_saved_inr.unwrap() - 3152.2 * eff).abs() < 1e-6);

        // Fallback to last closed cycle when current cycle has only 1 baseline reading.
        let closed = vec![ClosedCycle {
            start: "2026-09-01".into(),
            end: "2026-10-31".into(),
            days: 61,
            base_at: "2026-09-01T08:00".into(),
            imp0: 5000.0,
            exp0: 2700.0,
            imp_end: None,
            exp_end: None,
            banked_in: 0.0,
            banked_out: 0.0,
            solar: 800.0,
            used: 700.0,
            gross: 5000.0,
            network: 380.0,
            saved: 4620.0,
            eff: Some(7.25),
        }];
        let one_reading = vec![MeterReading { at: "2026-11-01T00:00".into(), imp: 5420.0, exp: 3110.0 }];
        let fb = compute_summary(&fixture_state(one_reading, closed), &yields, today, 12.0, Some(3152.2), 3000);
        assert_eq!(fb.basis, Some(SavingsBasis::LastClosedCycle));
        assert_eq!(fb.effective_rate_inr_per_kwh, Some(7.25));
        assert!((fb.lifetime_saved_inr.unwrap() - 3152.2 * 7.25).abs() < 1e-6);
    }
}
