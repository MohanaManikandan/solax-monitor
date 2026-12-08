use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Hourly weather saved for the configured inverter location.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct Weather {
    /// Local day in YYYY-MM-DD form.
    pub date: String,
    /// Sunrise and sunset for the requested day, as epoch seconds.
    #[ts(type = "number | null")]
    pub sunrise_at: Option<i64>,
    #[ts(type = "number | null")]
    pub sunset_at: Option<i64>,
    pub hours: Vec<WeatherHour>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct WeatherHour {
    #[ts(type = "number")]
    pub valid_at: i64,
    #[ts(type = "number")]
    pub fetched_at: i64,
    pub temperature_c: Option<f64>,
    pub apparent_temperature_c: Option<f64>,
    pub weather_code: Option<i64>,
    pub is_day: Option<bool>,
    pub shortwave_radiation_w_m2: Option<f64>,
    pub direct_radiation_w_m2: Option<f64>,
    pub diffuse_radiation_w_m2: Option<f64>,
    pub uv_index: Option<f64>,
    pub cloud_cover_pct: Option<f64>,
    pub cloud_cover_low_pct: Option<f64>,
    pub cloud_cover_mid_pct: Option<f64>,
    pub cloud_cover_high_pct: Option<f64>,
    pub relative_humidity_pct: Option<f64>,
    pub dew_point_c: Option<f64>,
    pub wind_speed_kmh: Option<f64>,
    pub wind_direction_deg: Option<f64>,
    pub wind_gusts_kmh: Option<f64>,
    pub precipitation_mm: Option<f64>,
    pub precipitation_probability_pct: Option<f64>,
}
