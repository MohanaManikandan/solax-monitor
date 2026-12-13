//! Sunrise and sunset schedule supplied by Open-Meteo.

use std::collections::BTreeMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use chrono::{NaiveDate, NaiveTime, TimeZone, Timelike};
use chrono_tz::Tz;
use open_meteo_rs::{forecast, Client, Location};

use crate::api::LiveConfig;
use crate::clock::{self, Window};
use crate::config::Weather;
use crate::db::{SolarDay, Store, WeatherHour};

const RETRY_INTERVAL: Duration = Duration::from_secs(15 * 60);
/// Fetch today plus up to 7 forecast days ahead.
const FORECAST_DAYS: u8 = 8;

pub type SharedWindows = Arc<RwLock<BTreeMap<NaiveDate, Window>>>;

pub fn fallback_window() -> Window {
    Window {
        from: NaiveTime::from_hms_opt(6, 0, 0).expect("06:00 is a valid time"),
        until: NaiveTime::from_hms_opt(19, 0, 0).expect("19:00 is a valid time"),
    }
}

pub fn window_for(windows: &SharedWindows, date: NaiveDate) -> Window {
    windows
        .read()
        .expect("weather schedule lock poisoned")
        .get(&date)
        .copied()
        .unwrap_or_else(fallback_window)
}

pub fn load_windows_map(
    store: &Store,
    location_id: i64,
    timezone: Tz,
) -> Result<BTreeMap<NaiveDate, Window>> {
    let today = clock::today(timezone);
    let mut windows = BTreeMap::new();
    for offset in 0..i64::from(FORECAST_DAYS) {
        let date = today + chrono::Duration::days(offset);
        let window = store
            .solar_schedule(location_id, date)?
            .map(|day| Window {
                from: day.sunrise,
                until: day.sunset,
            })
            .unwrap_or_else(fallback_window);
        windows.insert(date, window);
    }
    Ok(windows)
}

pub fn load_windows(store: &Store, location_id: i64, timezone: Tz) -> Result<SharedWindows> {
    Ok(Arc::new(RwLock::new(load_windows_map(
        store,
        location_id,
        timezone,
    )?)))
}

pub async fn reload_windows(
    store: &Store,
    location_id: i64,
    timezone: Tz,
    windows: &SharedWindows,
) -> Result<()> {
    let store = store.clone();
    let updated =
        tokio::task::spawn_blocking(move || load_windows_map(&store, location_id, timezone))
            .await??;
    *windows.write().expect("weather schedule lock poisoned") = updated;
    Ok(())
}

pub async fn refresh_forever(
    store: Store,
    live: Arc<RwLock<LiveConfig>>,
    timezone: Tz,
    windows: SharedWindows,
    notify: Arc<tokio::sync::Notify>,
) {
    let client = Client::new();
    loop {
        let (location_id, location) = {
            let guard = live.read().unwrap();
            (
                guard.location_id,
                Weather {
                    latitude: guard.effective.latitude,
                    longitude: guard.effective.longitude,
                },
            )
        };
        let fetch_result = tokio::time::timeout(
            Duration::from_secs(20),
            fetch_days(&client, location, timezone),
        )
        .await;
        if live.read().unwrap().location_id != location_id {
            continue;
        }
        let refreshed = match fetch_result {
            Err(_) => {
                tracing::warn!(
                    "Open-Meteo request timed out; using saved schedule or 06:00–19:00 fallback"
                );
                false
            }
            Ok(Err(error)) => {
                tracing::warn!(%error, "Open-Meteo request failed; using saved schedule or 06:00–19:00 fallback");
                false
            }
            Ok(Ok(days)) => match store.upsert_solar_schedule(location_id, &days) {
                Ok(()) => {
                    let updated = days
                        .iter()
                        .map(|day| {
                            (
                                day.date,
                                Window {
                                    from: day.sunrise,
                                    until: day.sunset,
                                },
                            )
                        })
                        .collect();
                    *windows.write().expect("weather schedule lock poisoned") = updated;
                    tracing::info!(days = days.len(), "updated sunrise and sunset schedule");
                    true
                }
                Err(error) => {
                    tracing::error!(%error, "could not save sunrise and sunset schedule");
                    false
                }
            },
        };
        if refreshed {
            tokio::select! {
                _ = tokio::time::sleep_until(next_daily_refresh(timezone)) => {}
                _ = notify.notified() => {}
            }
        } else {
            tokio::select! {
                _ = tokio::time::sleep(RETRY_INTERVAL) => {}
                _ = notify.notified() => {}
            }
        }
    }
}

/// Refresh hourly conditions while the configured location is in its daylight
/// fetch window. The solar window is rounded out to whole hours, so a 05:50
/// sunrise starts at 05:00 and an 18:15 sunset includes 19:00.
pub async fn refresh_weather_forever(
    store: Store,
    live: Arc<RwLock<LiveConfig>>,
    timezone: Tz,
    windows: SharedWindows,
    notify: Arc<tokio::sync::Notify>,
) {
    let client = Client::new();
    let mut startup_fetch = true;
    let mut daily_fetch_date = None;
    loop {
        let (location_id, location) = {
            let guard = live.read().unwrap();
            (
                guard.location_id,
                Weather {
                    latitude: guard.effective.latitude,
                    longitude: guard.effective.longitude,
                },
            )
        };
        let now = chrono::Utc::now().with_timezone(&timezone);
        let today = now.date_naive();
        let window = window_for(&windows, today);
        let start = floor_hour(window.from);
        let end = ceil_hour(window.until);
        let daily_time = NaiveTime::from_hms_opt(0, 5, 0).expect("00:05 is a valid time");
        let daily_due = now.time() >= daily_time && daily_fetch_date != Some(today);
        let in_solar_window = now.time() >= start && now.time() <= end;
        if startup_fetch || daily_due || in_solar_window {
            startup_fetch = false;
            let fetch_result = tokio::time::timeout(
                Duration::from_secs(20),
                fetch_weather(&client, location, timezone, &windows),
            )
            .await;
            if live.read().unwrap().location_id != location_id {
                startup_fetch = true;
                daily_fetch_date = None;
                continue;
            }
            match fetch_result {
                Ok(Ok(hours)) => match store.upsert_weather_hours(location_id, &hours) {
                    Ok(()) => tracing::info!(rows = hours.len(), "updated hourly weather forecast"),
                    Err(error) => tracing::error!(%error, "could not save hourly weather forecast"),
                },
                Ok(Err(error)) => tracing::warn!(%error, "Open-Meteo weather request failed"),
                Err(_) => tracing::warn!("Open-Meteo weather request timed out"),
            }
            if daily_due {
                daily_fetch_date = Some(today);
            }
            if in_solar_window {
                tokio::select! {
                    _ = sleep_to_next_hour(timezone) => {}
                    _ = notify.notified() => {
                        startup_fetch = true;
                        daily_fetch_date = None;
                    }
                }
            } else {
                tokio::select! {
                    _ = sleep_to_weather_window(timezone, &windows, daily_time) => {}
                    _ = notify.notified() => {
                        startup_fetch = true;
                        daily_fetch_date = None;
                    }
                }
            }
        } else {
            tokio::select! {
                _ = sleep_to_weather_window(timezone, &windows, daily_time) => {}
                _ = notify.notified() => {
                    startup_fetch = true;
                    daily_fetch_date = None;
                }
            }
        }
    }
}

fn floor_hour(time: NaiveTime) -> NaiveTime {
    time.with_minute(0).unwrap().with_second(0).unwrap()
}

fn ceil_hour(time: NaiveTime) -> NaiveTime {
    let floor = floor_hour(time);
    if floor == time { floor } else { floor + chrono::Duration::hours(1) }
}

async fn sleep_to_next_hour(timezone: Tz) {
    let now = chrono::Utc::now().with_timezone(&timezone);
    let next = now.date_naive().and_time(floor_hour(now.time())) + chrono::Duration::hours(1);
    let at = timezone.from_local_datetime(&next).earliest()
        .map(|time| time.timestamp()).unwrap_or(now.timestamp() + 3600);
    tokio::time::sleep(Duration::from_secs((at - now.timestamp()).max(1) as u64)).await;
}

async fn sleep_to_weather_window(timezone: Tz, windows: &SharedWindows, daily_time: NaiveTime) {
    let now = chrono::Utc::now().with_timezone(&timezone);
    let today = now.date_naive();
    let daily_date = if now.time() < daily_time { today } else { today + chrono::Duration::days(1) };
    let mut wake = resolve_local_timestamp(timezone, daily_date, daily_time)
        .unwrap_or(now.timestamp() + 3600);
    for offset in 0..=1 {
        let date = today + chrono::Duration::days(offset);
        let solar_start = floor_hour(window_for(windows, date).from);
        if let Some(at) = resolve_local_timestamp(timezone, date, solar_start) {
            if at > now.timestamp() { wake = wake.min(at); }
        }
    }
    tokio::time::sleep(Duration::from_secs((wake - now.timestamp()).max(1) as u64)).await;
}

fn resolve_local_timestamp(timezone: Tz, date: NaiveDate, time: NaiveTime) -> Option<i64> {
    let local = date.and_time(time);
    timezone.from_local_datetime(&local).earliest().map(|value| value.timestamp())
}

async fn fetch_weather(
    client: &Client,
    location: Weather,
    timezone: Tz,
    windows: &SharedWindows,
) -> Result<Vec<WeatherHour>> {
    const VARIABLES: &[&str] = &[
        "temperature_2m", "apparent_temperature", "weather_code", "is_day",
        "shortwave_radiation", "direct_radiation", "diffuse_radiation", "uv_index",
        "cloud_cover", "cloud_cover_low", "cloud_cover_mid", "cloud_cover_high",
        "relative_humidity_2m", "dew_point_2m", "wind_speed_10m",
        "wind_direction_10m", "wind_gusts_10m", "precipitation", "precipitation_probability",
    ];
    let options = forecast::Options {
        location: Location { lat: location.latitude, lng: location.longitude },
        hourly: VARIABLES.iter().map(|name| (*name).into()).collect(),
        time_zone: Some(timezone.name().into()),
        forecast_days: Some(FORECAST_DAYS),
        ..Default::default()
    };
    let response = client.forecast(options).await.context("requesting hourly Open-Meteo forecast")?;
    let fetched_at = chrono::Utc::now().timestamp();
    let now = chrono::Utc::now().with_timezone(&timezone).date_naive();
    let last_date = now + chrono::Duration::days(i64::from(FORECAST_DAYS - 1));
    let mut rows = Vec::new();
    for step in response.hourly.unwrap_or_default() {
        let local = step.datetime;
        let date = local.date();
        if date < now || date > last_date { continue; }
        let window = window_for(windows, date);
        if local.time() < floor_hour(window.from) || local.time() > ceil_hour(window.until) { continue; }
        let at = timezone.from_local_datetime(&local).earliest()
            .with_context(|| format!("could not resolve Open-Meteo local hour {local}"))?;
        let number = |key: &str| step.values.get(key).and_then(|value| value.value.as_f64());
        rows.push(WeatherHour {
            valid_at: at.timestamp(),
            fetched_at,
            temperature_c: number("temperature_2m"),
            apparent_temperature_c: number("apparent_temperature"),
            weather_code: number("weather_code").map(|value| value as i64),
            is_day: number("is_day").map(|value| value != 0.0),
            shortwave_radiation_w_m2: number("shortwave_radiation"),
            direct_radiation_w_m2: number("direct_radiation"),
            diffuse_radiation_w_m2: number("diffuse_radiation"),
            uv_index: number("uv_index"), cloud_cover_pct: number("cloud_cover"),
            cloud_cover_low_pct: number("cloud_cover_low"),
            cloud_cover_mid_pct: number("cloud_cover_mid"),
            cloud_cover_high_pct: number("cloud_cover_high"),
            relative_humidity_pct: number("relative_humidity_2m"),
            dew_point_c: number("dew_point_2m"), wind_speed_kmh: number("wind_speed_10m"),
            wind_direction_deg: number("wind_direction_10m"), wind_gusts_kmh: number("wind_gusts_10m"),
            precipitation_mm: number("precipitation"),
            precipitation_probability_pct: number("precipitation_probability"),
        });
    }
    Ok(rows)
}

fn next_daily_refresh(timezone: Tz) -> tokio::time::Instant {
    let now = chrono::Utc::now().with_timezone(&timezone);
    let refresh_time = NaiveTime::from_hms_opt(0, 5, 0).expect("00:05 is a valid time");
    let date = if now.time() < refresh_time {
        now.date_naive()
    } else {
        now.date_naive() + chrono::Duration::days(1)
    };
    let local_refresh = date.and_time(refresh_time);
    let next = timezone
        .from_local_datetime(&local_refresh)
        .earliest()
        .map(|time| time.timestamp())
        .or_else(|| {
            (1..=180).find_map(|minutes| {
                timezone
                    .from_local_datetime(&(local_refresh + chrono::Duration::minutes(minutes)))
                    .earliest()
                    .map(|time| time.timestamp())
            })
        })
        .unwrap_or_else(|| now.timestamp() + 24 * 60 * 60);
    tokio::time::Instant::now() + Duration::from_secs((next - now.timestamp()).max(1) as u64)
}

async fn fetch_days(client: &Client, location: Weather, timezone: Tz) -> Result<Vec<SolarDay>> {
    let options = forecast::Options {
        location: Location {
            lat: location.latitude,
            lng: location.longitude,
        },
        daily: vec!["sunrise".into(), "sunset".into()],
        time_zone: Some(timezone.name().into()),
        forecast_days: Some(FORECAST_DAYS),
        ..Default::default()
    };
    let response = client
        .forecast(options)
        .await
        .context("requesting Open-Meteo forecast")?;
    let today = clock::today(timezone);
    let tomorrow = today + chrono::Duration::days(1);
    let last_date = today + chrono::Duration::days(i64::from(FORECAST_DAYS - 1));
    let mut days = Vec::new();
    for day in response.daily.unwrap_or_default() {
        let date = day.date;
        if date < today || date > last_date {
            continue;
        }
        let sunrise = parse_api_time(
            &day
                .values
                .get("sunrise")
                .with_context(|| {
                    format!(
                        "Open-Meteo omitted sunrise; returned variables: {:?}",
                        day.values.keys().collect::<Vec<_>>()
                    )
                })?
                .value
                .to_string(),
            timezone,
        )?;
        let sunset = parse_api_time(
            &day
                .values
                .get("sunset")
                .with_context(|| {
                    format!(
                        "Open-Meteo omitted sunset; returned variables: {:?}",
                        day.values.keys().collect::<Vec<_>>()
                    )
                })?
                .value
                .to_string(),
            timezone,
        )?;
        if sunrise >= sunset {
            bail!("Open-Meteo returned invalid solar times for {date}");
        }
        days.push(SolarDay {
            date,
            sunrise,
            sunset,
        });
    }
    days.sort_by_key(|day| day.date);
    if !days.iter().any(|day| day.date == today) || !days.iter().any(|day| day.date == tomorrow) {
        bail!("Open-Meteo did not return sunrise and sunset for today and tomorrow");
    }
    Ok(days)
}

fn parse_api_time(value: &str, timezone: Tz) -> Result<NaiveTime> {
    // The SDK represents variable values as JSON values. Strings may be
    // quoted by Display; numeric values are Unix timestamps.
    let value = serde_json::from_str::<String>(value).unwrap_or_else(|_| value.to_owned());
    let time = value
        .split_once('T')
        .map(|(_, time)| time)
        .unwrap_or(&value);
    if let Ok(time) = NaiveTime::parse_from_str(time, "%H:%M:%S")
        .or_else(|_| NaiveTime::parse_from_str(time, "%H:%M"))
    {
        return Ok(time);
    }
    let timestamp = value
        .parse::<f64>()
        .with_context(|| format!("invalid Open-Meteo solar time {value:?}"))?;
    let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp(timestamp as i64, 0)
        .context("Open-Meteo solar timestamp is out of range")?;
    Ok(timestamp.with_timezone(&timezone).time())
}

