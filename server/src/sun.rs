//! Sunrise and sunset times from latitude and longitude using the NOAA solar
//! equations (accurate to within ~1–2 minutes).

use chrono::{Datelike, NaiveDate};

const RAD: f64 = std::f64::consts::PI / 180.0;

/// Compute sunrise and sunset as Unix epoch seconds for `date` at `(lat, lon)`.
/// Returns `(None, None)` during polar day or polar night.
pub fn sun_times(date: NaiveDate, lat: f64, lon: f64) -> (Option<i64>, Option<i64>) {
    if !lat.is_finite() || !lon.is_finite() || !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return (None, None);
    }
    let Some(noon) = date.and_hms_opt(12, 0, 0) else {
        return (None, None);
    };
    let julian_noon = noon.and_utc().timestamp() as f64 / 86_400.0 + 2_440_587.5;
    let n = (julian_noon - 2_451_545.0 + 0.0008).round();
    let solar_noon = n - lon / 360.0;
    let anomaly = (357.5291 + 0.98560028 * solar_noon).rem_euclid(360.0);
    let centre = 1.9148 * (anomaly * RAD).sin()
        + 0.02 * (2.0 * anomaly * RAD).sin()
        + 0.0003 * (3.0 * anomaly * RAD).sin();
    let longitude = (anomaly + centre + 180.0 + 102.9372).rem_euclid(360.0);
    let transit = 2_451_545.0
        + solar_noon
        + 0.0053 * (anomaly * RAD).sin()
        - 0.0069 * (2.0 * longitude * RAD).sin();
    let declination = ((longitude * RAD).sin() * (23.4397 * RAD).sin()).asin();
    let cos_hour = ((-0.833 * RAD).sin() - (lat * RAD).sin() * declination.sin())
        / ((lat * RAD).cos() * declination.cos());
    if !(-1.0..=1.0).contains(&cos_hour) {
        return (None, None);
    }
    let hour = cos_hour.acos() / RAD / 360.0;
    let to_epoch = |julian: f64| ((julian - 2_440_587.5) * 86_400.0).round() as i64;
    let _ = date.year();
    (Some(to_epoch(transit - hour)), Some(to_epoch(transit + hour)))
}

#[cfg(test)]
mod tests {
    use chrono::{DateTime, NaiveDate, Timelike};
    use chrono_tz::Asia::Kolkata;

    use super::*;

    #[test]
    fn bengaluru_equinox_sun_times_are_plausible() {
        let date = NaiveDate::from_ymd_opt(2026, 9, 22).unwrap();
        let (rise, set) = sun_times(date, 12.9716, 77.5946);
        let rise_ist = DateTime::from_timestamp(rise.unwrap(), 0)
            .unwrap()
            .with_timezone(&Kolkata);
        let set_ist = DateTime::from_timestamp(set.unwrap(), 0)
            .unwrap()
            .with_timezone(&Kolkata);
        assert_eq!(rise_ist.date_naive(), date);
        assert_eq!(set_ist.date_naive(), date);
        assert_eq!(rise_ist.hour(), 6);
        assert!(rise_ist.minute() <= 20, "sunrise was {rise_ist}");
        assert_eq!(set_ist.hour(), 18);
        assert!(set_ist.minute() <= 30, "sunset was {set_ist}");
    }

    #[test]
    fn polar_latitudes_return_none() {
        let june = NaiveDate::from_ymd_opt(2026, 6, 21).unwrap();
        let dec = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        assert_eq!(sun_times(june, 78.22, 15.65), (None, None));
        assert_eq!(sun_times(dec, 78.22, 15.65), (None, None));
    }
}
