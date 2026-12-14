//! Sunrise, sunset, and daylight-only whole-day weather ingestion via Open-Meteo.

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use chrono::{DateTime, NaiveDate, NaiveTime, TimeZone};
use chrono_tz::Tz;
use open_meteo_rs::{forecast, Client, Location};
use solax_api::v2::{WeatherIngestState, WeatherStatus};

use crate::api::LiveConfig;
use crate::clock::{self, Window};
use crate::db::{SolarDay, Store, WeatherHour};
use crate::now;

/// Fetch today plus up to 7 forecast days ahead.
const FORECAST_DAYS: u8 = 8;
/// Initial daytime retry delay after a transient Open-Meteo error (doubles up to 60 min).
const INITIAL_BACKOFF_SECS: i64 = 60;
const MAX_BACKOFF_SECS: i64 = 3600;
/// Grace window past `sunset + margin` so a timer waking right on `closeout_ts` still executes close-out,
/// while a server starting hours later at night does not trigger periodic pulls.
const CLOSEOUT_GRACE_SECS: i64 = 300;

pub type SharedWindows = Arc<RwLock<BTreeMap<NaiveDate, Window>>>;
pub type SharedWeatherStatus = Arc<RwLock<WeatherStatus>>;

pub fn initial_status() -> SharedWeatherStatus {
    Arc::new(RwLock::new(WeatherStatus {
        last_pull_at: None,
        next_pull_at: None,
        state: WeatherIngestState::Waiting,
    }))
}

/// Polling window fallback when sunrise/sunset is not yet cached.
pub fn fallback_window() -> Window {
    Window {
        from: NaiveTime::from_hms_opt(6, 0, 0).expect("06:00 is a valid time"),
        until: NaiveTime::from_hms_opt(19, 0, 0).expect("19:00 is a valid time"),
    }
}

/// Fixed 06:00–18:00 fallback used by weather ingestion on polar dates without sunrise/sunset.
fn polar_fallback_window() -> (NaiveTime, NaiveTime) {
    (
        NaiveTime::from_hms_opt(6, 0, 0).expect("06:00 is a valid time"),
        NaiveTime::from_hms_opt(18, 0, 0).expect("18:00 is a valid time"),
    )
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullReason {
    Sunrise,
    Refresh,
    CloseOut,
    Backfill,
}

impl PullReason {
    pub fn as_str(self) -> &'static str {
        match self {
            PullReason::Sunrise => "sunrise",
            PullReason::Refresh => "refresh",
            PullReason::CloseOut => "close-out",
            PullReason::Backfill => "backfill",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SchedulerState {
    pub last_pull_at: Option<i64>,
    pub last_pull_date: Option<NaiveDate>,
    pub consecutive_failures: u32,
    pub retry_after_ts: Option<i64>,
    pub pending_closeout_date: Option<NaiveDate>,
    pub finalised_dates: HashSet<NaiveDate>,
    pub last_night_backfill_date: Option<NaiveDate>,
    pub solar_fetched_date: Option<NaiveDate>,
    pub logged_polar_fallback: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScheduleDecision {
    Pull {
        target_date: NaiveDate,
        reason: PullReason,
        past_days: u8,
    },
    Wait {
        next_pull_at: i64,
        state: WeatherIngestState,
    },
}

/// Resolve `[sunrise - margin, sunset + margin]` UTC timestamps for `date`.
/// Returns `(start_ts, closeout_ts, used_polar_fallback)`.
pub fn resolve_day_bounds<F>(
    date: NaiveDate,
    timezone: Tz,
    margin_minutes: u32,
    sun_lookup: &F,
) -> (i64, i64, bool)
where
    F: Fn(NaiveDate) -> Option<(NaiveTime, NaiveTime)>,
{
    let margin = i64::from(margin_minutes) * 60;
    if let Some((rise, set)) = sun_lookup(date) {
        if rise < set {
            if let (Some(rise_ts), Some(set_ts)) = (
                now::local_moment(timezone, date, rise),
                now::local_moment(timezone, date, set),
            ) {
                return (rise_ts - margin, set_ts + margin, false);
            }
        }
    }
    let (fb_from, fb_until) = polar_fallback_window();
    let rise_ts = now::local_moment(timezone, date, fb_from)
        .unwrap_or_else(|| date.and_time(fb_from).and_utc().timestamp());
    let set_ts = now::local_moment(timezone, date, fb_until)
        .unwrap_or_else(|| date.and_time(fb_until).and_utc().timestamp());
    (rise_ts - margin, set_ts + margin, true)
}

/// Pure, clock-driven scheduler decision for Open-Meteo ingestion (B3a).
pub fn evaluate_schedule<F>(
    now_ts: i64,
    timezone: Tz,
    margin_minutes: u32,
    refresh_minutes: u32,
    missing_today: bool,
    state: &mut SchedulerState,
    sun_lookup: F,
) -> ScheduleDecision
where
    F: Fn(NaiveDate) -> Option<(NaiveTime, NaiveTime)>,
{
    let now_local = DateTime::from_timestamp(now_ts, 0)
        .expect("timestamp in range")
        .with_timezone(&timezone);
    let today = now_local.date_naive();
    let tomorrow = today + chrono::Duration::days(1);

    let (start_ts, closeout_ts, polar_today) =
        resolve_day_bounds(today, timezone, margin_minutes, &sun_lookup);
    if polar_today && !state.logged_polar_fallback {
        state.logged_polar_fallback = true;
        tracing::warn!(
            date = %today,
            "sunrise/sunset unavailable for location; using fixed 06:00–18:00 weather window"
        );
    }
    let (tomorrow_start_ts, _, _) =
        resolve_day_bounds(tomorrow, timezone, margin_minutes, &sun_lookup);

    // Night before today's `sunrise - margin`.
    if now_ts < start_ts {
        if missing_today && state.last_night_backfill_date != Some(today) {
            return ScheduleDecision::Pull {
                target_date: today,
                reason: PullReason::Backfill,
                past_days: 0,
            };
        }
        return ScheduleDecision::Wait {
            next_pull_at: start_ts,
            state: WeatherIngestState::IdleNight,
        };
    }

    // Night / after `sunset + margin` close-out window.
    if now_ts > closeout_ts + CLOSEOUT_GRACE_SECS {
        if !state.finalised_dates.contains(&today) && state.pending_closeout_date.is_none() {
            state.pending_closeout_date = Some(today);
        }
        if missing_today && state.last_night_backfill_date != Some(today) {
            return ScheduleDecision::Pull {
                target_date: today,
                reason: PullReason::Backfill,
                past_days: 0,
            };
        }
        return ScheduleDecision::Wait {
            next_pull_at: tomorrow_start_ts,
            state: WeatherIngestState::IdleNight,
        };
    }

    // Close-out window (`[closeout_ts, closeout_ts + CLOSEOUT_GRACE_SECS]`).
    if now_ts >= closeout_ts {
        if state.finalised_dates.contains(&today) || state.pending_closeout_date == Some(today) {
            return ScheduleDecision::Wait {
                next_pull_at: tomorrow_start_ts,
                state: WeatherIngestState::IdleNight,
            };
        }
        return ScheduleDecision::Pull {
            target_date: today,
            reason: PullReason::CloseOut,
            past_days: 0,
        };
    }

    // Inside daylight (`[start_ts, closeout_ts)`):
    // 1. Retry a failed close-out from an earlier day BEFORE pulling today.
    if let Some(prev) = state.pending_closeout_date {
        if prev < today && !state.finalised_dates.contains(&prev) {
            if let Some(retry_at) = state.retry_after_ts {
                if retry_at > closeout_ts {
                    return ScheduleDecision::Wait {
                        next_pull_at: tomorrow_start_ts,
                        state: WeatherIngestState::IdleNight,
                    };
                }
                if now_ts < retry_at {
                    return ScheduleDecision::Wait {
                        next_pull_at: retry_at,
                        state: WeatherIngestState::Error,
                    };
                }
            }
            let days_ago = (today - prev).num_days().clamp(1, 7) as u8;
            return ScheduleDecision::Pull {
                target_date: prev,
                reason: PullReason::CloseOut,
                past_days: days_ago,
            };
        }
        state.pending_closeout_date = None;
    }

    if state.finalised_dates.contains(&today) {
        return ScheduleDecision::Wait {
            next_pull_at: tomorrow_start_ts,
            state: WeatherIngestState::IdleNight,
        };
    }

    // 2. Daytime error backoff (never carries into night).
    if state.consecutive_failures > 0 {
        if let Some(retry_at) = state.retry_after_ts {
            if retry_at > closeout_ts {
                return ScheduleDecision::Wait {
                    next_pull_at: tomorrow_start_ts,
                    state: WeatherIngestState::IdleNight,
                };
            }
            if now_ts < retry_at {
                return ScheduleDecision::Wait {
                    next_pull_at: retry_at,
                    state: WeatherIngestState::Error,
                };
            }
        }
    }

    // 3. Routine sunrise / periodic refresh due calculation.
    let refresh_secs = i64::from(refresh_minutes.max(1)) * 60;
    let first_of_day = state.last_pull_date != Some(today);
    let next_due = if first_of_day {
        now_ts
    } else if let Some(last_at) = state.last_pull_at {
        (last_at + refresh_secs).min(closeout_ts)
    } else {
        now_ts
    };

    if now_ts >= next_due {
        let reason = if first_of_day {
            PullReason::Sunrise
        } else {
            PullReason::Refresh
        };
        return ScheduleDecision::Pull {
            target_date: today,
            reason,
            past_days: 0,
        };
    }

    let status_state = if state.consecutive_failures > 0 {
        WeatherIngestState::Error
    } else if state.last_pull_at.is_some() {
        WeatherIngestState::Ok
    } else {
        WeatherIngestState::Waiting
    };
    ScheduleDecision::Wait {
        next_pull_at: next_due,
        state: status_state,
    }
}

pub fn record_pull_success(
    state: &mut SchedulerState,
    now_ts: i64,
    today: NaiveDate,
    target_date: NaiveDate,
    reason: PullReason,
) {
    state.last_pull_at = Some(now_ts);
    state.consecutive_failures = 0;
    state.retry_after_ts = None;
    match reason {
        PullReason::CloseOut => {
            state.finalised_dates.insert(target_date);
            if state.pending_closeout_date == Some(target_date) {
                state.pending_closeout_date = None;
            }
            if target_date == today {
                state.last_pull_date = Some(today);
            }
        }
        PullReason::Sunrise | PullReason::Refresh => {
            state.last_pull_date = Some(today);
        }
        PullReason::Backfill => {
            state.last_night_backfill_date = Some(today);
        }
    }
}

pub fn record_pull_failure(
    state: &mut SchedulerState,
    now_ts: i64,
    today: NaiveDate,
    target_date: NaiveDate,
    reason: PullReason,
) {
    state.consecutive_failures = state.consecutive_failures.saturating_add(1);
    let exp = (state.consecutive_failures - 1).min(10);
    let delay = (INITIAL_BACKOFF_SECS << exp).min(MAX_BACKOFF_SECS);
    state.retry_after_ts = Some(now_ts + delay);
    match reason {
        PullReason::CloseOut => {
            // Never finalise a failed close-out; mark pending for retry at next sunrise.
            state.pending_closeout_date = Some(target_date);
        }
        PullReason::Backfill => {
            state.last_night_backfill_date = Some(today);
        }
        PullReason::Sunrise | PullReason::Refresh => {}
    }
}

fn sun_times_lookup(
    windows: &SharedWindows,
    store: &Store,
    location_id: i64,
    timezone: Tz,
    lat: f64,
    lon: f64,
    date: NaiveDate,
) -> Option<(NaiveTime, NaiveTime)> {
    if let Ok(Some(solar)) = store.solar_schedule(location_id, date) {
        return Some((solar.sunrise, solar.sunset));
    }
    if let Some(w) = windows
        .read()
        .expect("weather schedule lock poisoned")
        .get(&date)
        .copied()
    {
        if w != fallback_window() {
            return Some((w.from, w.until));
        }
    }
    let (rise_ts, set_ts) = crate::sun::sun_times(date, lat, lon);
    match (rise_ts, set_ts) {
        (Some(r), Some(s)) => {
            let rise = DateTime::from_timestamp(r, 0)?.with_timezone(&timezone).time();
            let set = DateTime::from_timestamp(s, 0)?.with_timezone(&timezone).time();
            (rise < set).then_some((rise, set))
        }
        _ => None,
    }
}

/// Unified daylight-only weather & solar schedule loop (B3a).
pub async fn run_forever(
    store: Store,
    live: Arc<RwLock<LiveConfig>>,
    timezone: Tz,
    windows: SharedWindows,
    notify: Arc<tokio::sync::Notify>,
    status: SharedWeatherStatus,
) {
    let client = Client::new();
    let mut sched = SchedulerState::default();
    let mut loaded_location_id: Option<i64> = None;

    loop {
        let (location_id, weather_cfg) = {
            let guard = live.read().unwrap();
            (
                guard.location_id,
                crate::config::Weather {
                    latitude: guard.effective.latitude,
                    longitude: guard.effective.longitude,
                    margin_minutes: guard.base.weather.margin_minutes,
                    refresh_minutes: guard.base.weather.refresh_minutes,
                },
            )
        };

        if loaded_location_id != Some(location_id) {
            sched = SchedulerState::default();
            let st = store.clone();
            if let Ok(Ok(dates)) =
                tokio::task::spawn_blocking(move || st.finalised_weather_dates(location_id)).await
            {
                sched.finalised_dates = dates;
            }
            loaded_location_id = Some(location_id);
        }

        let now_ts = chrono::Utc::now().timestamp();
        let today = DateTime::from_timestamp(now_ts, 0)
            .expect("valid timestamp")
            .with_timezone(&timezone)
            .date_naive();

        let missing_today = {
            let st = store.clone();
            tokio::task::spawn_blocking(move || st.has_weather_hours_for_date(location_id, today))
                .await
                .ok()
                .and_then(|r| r.ok())
                .map(|has| !has)
                .unwrap_or(false)
        };

        let decision = evaluate_schedule(
            now_ts,
            timezone,
            weather_cfg.margin_minutes,
            weather_cfg.refresh_minutes,
            missing_today,
            &mut sched,
            |d| {
                sun_times_lookup(
                    &windows,
                    &store,
                    location_id,
                    timezone,
                    weather_cfg.latitude,
                    weather_cfg.longitude,
                    d,
                )
            },
        );

        match decision {
            ScheduleDecision::Wait {
                next_pull_at,
                state: ingest_state,
            } => {
                {
                    let mut guard = status.write().unwrap();
                    guard.last_pull_at = sched.last_pull_at;
                    guard.next_pull_at = Some(next_pull_at);
                    guard.state = ingest_state;
                }
                let sleep_secs = (next_pull_at - now_ts).max(1) as u64;
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(sleep_secs)) => {}
                    _ = notify.notified() => {
                        loaded_location_id = None;
                    }
                }
            }
            ScheduleDecision::Pull {
                target_date,
                reason,
                past_days,
            } => {
                // Keep solar sunrise/sunset refreshed inside the same daylight gate.
                if sched.solar_fetched_date != Some(today) {
                    let solar_res = tokio::time::timeout(
                        Duration::from_secs(20),
                        fetch_days(&client, weather_cfg, timezone),
                    )
                    .await;
                    if live.read().unwrap().location_id != location_id {
                        loaded_location_id = None;
                        continue;
                    }
                    if let Ok(Ok(days)) = solar_res {
                        let st = store.clone();
                        let days_copy = days.clone();
                        if tokio::task::spawn_blocking(move || {
                            st.upsert_solar_schedule(location_id, &days_copy)
                        })
                        .await
                        .ok()
                        .and_then(|r| r.ok())
                        .is_some()
                        {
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
                            sched.solar_fetched_date = Some(today);
                        }
                    }
                }

                let pull_res = tokio::time::timeout(
                    Duration::from_secs(20),
                    fetch_weather(&client, weather_cfg, timezone, past_days),
                )
                .await;
                if live.read().unwrap().location_id != location_id {
                    loaded_location_id = None;
                    continue;
                }
                let pull_ts = chrono::Utc::now().timestamp();
                match pull_res {
                    Ok(Ok((hours, bytes))) => {
                        let st = store.clone();
                        let hours_len = hours.len();
                        let save_res = tokio::task::spawn_blocking(move || {
                            st.upsert_weather_hours(location_id, &hours)?;
                            if reason == PullReason::CloseOut {
                                st.mark_weather_day_finalised(location_id, target_date, pull_ts)?;
                            }
                            Ok::<_, anyhow::Error>(())
                        })
                        .await;
                        match save_res {
                            Ok(Ok(())) => {
                                record_pull_success(&mut sched, pull_ts, today, target_date, reason);
                                tracing::info!(
                                    date = %target_date,
                                    reason = reason.as_str(),
                                    status = "ok",
                                    bytes,
                                    rows = hours_len,
                                    "weather pull completed"
                                );
                            }
                            Ok(Err(error)) => {
                                record_pull_failure(&mut sched, pull_ts, today, target_date, reason);
                                tracing::error!(
                                    date = %target_date,
                                    reason = reason.as_str(),
                                    status = "db_error",
                                    bytes,
                                    %error,
                                    "could not store weather pull"
                                );
                            }
                            Err(error) => {
                                record_pull_failure(&mut sched, pull_ts, today, target_date, reason);
                                tracing::error!(
                                    date = %target_date,
                                    reason = reason.as_str(),
                                    status = "task_error",
                                    %error,
                                    "weather store task failed"
                                );
                            }
                        }
                    }
                    Ok(Err(error)) => {
                        record_pull_failure(&mut sched, pull_ts, today, target_date, reason);
                        tracing::warn!(
                            date = %target_date,
                            reason = reason.as_str(),
                            status = "error",
                            bytes = 0usize,
                            %error,
                            "Open-Meteo weather pull failed"
                        );
                    }
                    Err(_) => {
                        record_pull_failure(&mut sched, pull_ts, today, target_date, reason);
                        tracing::warn!(
                            date = %target_date,
                            reason = reason.as_str(),
                            status = "timeout",
                            bytes = 0usize,
                            "Open-Meteo weather pull timed out"
                        );
                    }
                }
            }
        }
    }
}

async fn fetch_weather(
    client: &Client,
    location: crate::config::Weather,
    timezone: Tz,
    past_days: u8,
) -> Result<(Vec<WeatherHour>, usize)> {
    const VARIABLES: &[&str] = &[
        "temperature_2m",
        "apparent_temperature",
        "weather_code",
        "is_day",
        "shortwave_radiation",
        "direct_radiation",
        "diffuse_radiation",
        "uv_index",
        "cloud_cover",
        "cloud_cover_low",
        "cloud_cover_mid",
        "cloud_cover_high",
        "relative_humidity_2m",
        "dew_point_2m",
        "wind_speed_10m",
        "wind_direction_10m",
        "wind_gusts_10m",
        "precipitation",
        "precipitation_probability",
    ];
    let options = forecast::Options {
        location: Location {
            lat: location.latitude,
            lng: location.longitude,
        },
        hourly: VARIABLES.iter().map(|name| (*name).into()).collect(),
        time_zone: Some(timezone.name().into()),
        past_days: (past_days > 0).then_some(past_days),
        forecast_days: Some(FORECAST_DAYS),
        ..Default::default()
    };
    let response = client
        .forecast(options)
        .await
        .context("requesting hourly Open-Meteo forecast")?;
    let approx_bytes = format!("{response:?}").len();
    let fetched_at = chrono::Utc::now().timestamp();
    let today = chrono::Utc::now().with_timezone(&timezone).date_naive();
    let first_date = today - chrono::Duration::days(i64::from(past_days));
    let last_date = today + chrono::Duration::days(i64::from(FORECAST_DAYS - 1));
    let mut rows = Vec::new();
    for step in response.hourly.unwrap_or_default() {
        let local = step.datetime;
        let date = local.date();
        if date < first_date || date > last_date {
            continue;
        }
        // B3a: pull the entire 00:00–23:59 hourly series for every local date.
        let at = timezone
            .from_local_datetime(&local)
            .earliest()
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
            uv_index: number("uv_index"),
            cloud_cover_pct: number("cloud_cover"),
            cloud_cover_low_pct: number("cloud_cover_low"),
            cloud_cover_mid_pct: number("cloud_cover_mid"),
            cloud_cover_high_pct: number("cloud_cover_high"),
            relative_humidity_pct: number("relative_humidity_2m"),
            dew_point_c: number("dew_point_2m"),
            wind_speed_kmh: number("wind_speed_10m"),
            wind_direction_deg: number("wind_direction_10m"),
            wind_gusts_kmh: number("wind_gusts_10m"),
            precipitation_mm: number("precipitation"),
            precipitation_probability_pct: number("precipitation_probability"),
        });
    }
    Ok((rows, approx_bytes))
}

async fn fetch_days(
    client: &Client,
    location: crate::config::Weather,
    timezone: Tz,
) -> Result<Vec<SolarDay>> {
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
            &day.values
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
            &day.values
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

#[cfg(test)]
mod tests {
    use super::*;

    fn ts(date: NaiveDate, h: u32, m: u32, s: u32) -> i64 {
        chrono_tz::Asia::Kolkata
            .from_local_datetime(&date.and_hms_opt(h, m, s).unwrap())
            .unwrap()
            .timestamp()
    }

    fn fixed_sun(_date: NaiveDate) -> Option<(NaiveTime, NaiveTime)> {
        Some((
            NaiveTime::from_hms_opt(6, 0, 0).unwrap(),
            NaiveTime::from_hms_opt(18, 0, 0).unwrap(),
        ))
    }

    #[test]
    fn scheduler_pulls_daylight_only_and_finalises_at_closeout() {
        let tz = chrono_tz::Asia::Kolkata;
        let d1 = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 9, 21).unwrap();
        let mut sched = SchedulerState::default();

        // 04:00 (before 05:30 sunrise - 30m margin) with data present: idle until 05:30.
        assert_eq!(
            evaluate_schedule(ts(d1, 4, 0, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Wait {
                next_pull_at: ts(d1, 5, 30, 0),
                state: WeatherIngestState::IdleNight,
            }
        );

        // 05:30 -> sunrise pull.
        let dec = evaluate_schedule(ts(d1, 5, 30, 0), tz, 30, 60, false, &mut sched, fixed_sun);
        assert_eq!(
            dec,
            ScheduleDecision::Pull {
                target_date: d1,
                reason: PullReason::Sunrise,
                past_days: 0,
            }
        );
        record_pull_success(&mut sched, ts(d1, 5, 30, 2), d1, d1, PullReason::Sunrise);

        // 06:00 -> waiting until 06:30:02 (60m refresh).
        assert_eq!(
            evaluate_schedule(ts(d1, 6, 0, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Wait {
                next_pull_at: ts(d1, 6, 30, 2),
                state: WeatherIngestState::Ok,
            }
        );

        // 06:30:02 -> daytime refresh.
        assert_eq!(
            evaluate_schedule(ts(d1, 6, 30, 2), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Pull {
                target_date: d1,
                reason: PullReason::Refresh,
                past_days: 0,
            }
        );
        record_pull_success(&mut sched, ts(d1, 18, 0, 0), d1, d1, PullReason::Refresh);

        // 18:10 -> capped next wait is sunset + 30m closeout at 18:30.
        assert_eq!(
            evaluate_schedule(ts(d1, 18, 10, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Wait {
                next_pull_at: ts(d1, 18, 30, 0),
                state: WeatherIngestState::Ok,
            }
        );

        // 18:30 -> close-out pull, then d1 is finalised and night hours until 05:30 d2 stay idle.
        assert_eq!(
            evaluate_schedule(ts(d1, 18, 30, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Pull {
                target_date: d1,
                reason: PullReason::CloseOut,
                past_days: 0,
            }
        );
        record_pull_success(&mut sched, ts(d1, 18, 30, 1), d1, d1, PullReason::CloseOut);
        assert!(sched.finalised_dates.contains(&d1));

        for t in [ts(d1, 18, 31, 0), ts(d1, 23, 55, 0), ts(d2, 2, 0, 0)] {
            assert_eq!(
                evaluate_schedule(t, tz, 30, 60, false, &mut sched, fixed_sun),
                ScheduleDecision::Wait {
                    next_pull_at: ts(d2, 5, 30, 0),
                    state: WeatherIngestState::IdleNight,
                }
            );
        }

        // Next morning 05:30 on d2 -> sunrise pull for d2.
        assert_eq!(
            evaluate_schedule(ts(d2, 5, 30, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Pull {
                target_date: d2,
                reason: PullReason::Sunrise,
                past_days: 0,
            }
        );
    }

    #[test]
    fn failed_closeout_waits_overnight_and_retries_at_next_sunrise_before_new_day() {
        let tz = chrono_tz::Asia::Kolkata;
        let d1 = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 9, 21).unwrap();
        let mut sched = SchedulerState::default();
        record_pull_success(&mut sched, ts(d1, 17, 30, 0), d1, d1, PullReason::Refresh);

        // Close-out fails at 18:30 -> d1 NOT finalised, pending_closeout_date set, no overnight retry.
        assert_eq!(
            evaluate_schedule(ts(d1, 18, 30, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Pull {
                target_date: d1,
                reason: PullReason::CloseOut,
                past_days: 0,
            }
        );
        record_pull_failure(&mut sched, ts(d1, 18, 30, 5), d1, d1, PullReason::CloseOut);
        assert!(!sched.finalised_dates.contains(&d1));
        assert_eq!(
            evaluate_schedule(ts(d1, 18, 31, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Wait {
                next_pull_at: ts(d2, 5, 30, 0),
                state: WeatherIngestState::IdleNight,
            }
        );
        assert_eq!(
            evaluate_schedule(ts(d2, 1, 0, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Wait {
                next_pull_at: ts(d2, 5, 30, 0),
                state: WeatherIngestState::IdleNight,
            }
        );

        // Next sunrise (05:30 on d2) closes out d1 BEFORE pulling d2.
        assert_eq!(
            evaluate_schedule(ts(d2, 5, 30, 0), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Pull {
                target_date: d1,
                reason: PullReason::CloseOut,
                past_days: 1,
            }
        );
        record_pull_success(&mut sched, ts(d2, 5, 30, 1), d2, d1, PullReason::CloseOut);
        assert!(sched.finalised_dates.contains(&d1));

        // Immediately after close-out succeeds, pulls d2 sunrise.
        assert_eq!(
            evaluate_schedule(ts(d2, 5, 30, 2), tz, 30, 60, false, &mut sched, fixed_sun),
            ScheduleDecision::Pull {
                target_date: d2,
                reason: PullReason::Sunrise,
                past_days: 0,
            }
        );
    }

    #[test]
    fn polar_dates_fall_back_to_fixed_window_and_daytime_backoff_stops_at_sunset() {
        let tz = chrono_tz::Asia::Kolkata;
        let d1 = NaiveDate::from_ymd_opt(2026, 6, 21).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 6, 22).unwrap();
        let mut sched = SchedulerState::default();
        let polar = |_date: NaiveDate| None;

        // With 30m margin around 06:00..18:00 -> active window 05:30..18:30.
        assert_eq!(
            evaluate_schedule(ts(d1, 5, 0, 0), tz, 30, 60, false, &mut sched, polar),
            ScheduleDecision::Wait {
                next_pull_at: ts(d1, 5, 30, 0),
                state: WeatherIngestState::IdleNight,
            }
        );
        assert!(sched.logged_polar_fallback);

        // Daytime error at 17:45 with 60m backoff (after 7 failures -> +3600s = 18:45 > 18:30) does NOT cross sunset.
        for _ in 0..7 {
            record_pull_failure(&mut sched, ts(d1, 17, 45, 0), d1, d1, PullReason::Refresh);
        }
        assert_eq!(
            evaluate_schedule(ts(d1, 17, 50, 0), tz, 30, 60, false, &mut sched, polar),
            ScheduleDecision::Wait {
                next_pull_at: ts(d2, 5, 30, 0),
                state: WeatherIngestState::IdleNight,
            }
        );
    }
}
