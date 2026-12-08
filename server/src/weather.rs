//! Sunrise and sunset schedule supplied by Open-Meteo.

use std::collections::BTreeMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use chrono::{NaiveDate, NaiveTime, TimeZone};
use chrono_tz::Tz;
use open_meteo_rs::{forecast, Client, Location};

use crate::clock::{self, Window};
use crate::config::Weather;
use crate::db::{SolarDay, Store};

const RETRY_INTERVAL: Duration = Duration::from_secs(15 * 60);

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

pub fn load_windows(store: &Store, location_id: i64, timezone: Tz) -> Result<SharedWindows> {
    let today = clock::today(timezone);
    let tomorrow = today + chrono::Duration::days(1);
    let mut windows = BTreeMap::new();
    for date in [today, tomorrow] {
        let window = store
            .solar_schedule(location_id, date)?
            .map(|day| Window {
                from: day.sunrise,
                until: day.sunset,
            })
            .unwrap_or_else(fallback_window);
        windows.insert(date, window);
    }
    Ok(Arc::new(RwLock::new(windows)))
}

pub async fn refresh_forever(
    store: Store,
    location_id: i64,
    location: Weather,
    timezone: Tz,
    windows: SharedWindows,
) {
    let client = Client::new();
    loop {
        let refreshed = match tokio::time::timeout(
            Duration::from_secs(20),
            fetch_days(&client, location, timezone),
        )
        .await
        {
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
            tokio::time::sleep_until(next_daily_refresh(timezone)).await;
        } else {
            tokio::time::sleep(RETRY_INTERVAL).await;
        }
    }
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
        forecast_days: Some(2),
        ..Default::default()
    };
    let response = client
        .forecast(options)
        .await
        .context("requesting Open-Meteo forecast")?;
    let today = clock::today(timezone);
    let tomorrow = today + chrono::Duration::days(1);
    let mut days = Vec::new();
    for day in response.daily.unwrap_or_default() {
        let date = day.date;
        if date != today && date != tomorrow {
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
    if days.len() != 2 || days[0].date != today || days[1].date != tomorrow {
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

