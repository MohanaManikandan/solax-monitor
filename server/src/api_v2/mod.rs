//! Version 2 of the HTTP API (`/api/v2`).
//!
//! Shares handlers and core logic with v1 while extending responses and adding
//! new capabilities without breaking v1 clients.

mod export;
mod settings;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;

use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{Duration, NaiveDate, Timelike};
use serde::Deserialize;
use solax_api::v2::{
    ApiVersion, Day, DaySummary, FaultEvent, ForecastResponse, HealthStatus, HistorySpan, Now,
    Registry, SavingsSummary, Site, WeatherDay, WeatherDaysResponse,
};

use crate::api::{ApiError, AppState, CachedSavingsSummary};
use crate::api_v1::{self, DayQuery, DaysQuery};
use crate::db::Store;
use crate::{analytics, clock, now, sun};

pub fn routes(state: AppState) -> Router<AppState> {
    let reads = Router::new()
        .route("/version", get(version_handler))
        .route("/registry", get(registry_handler))
        .route("/now", get(now_handler))
        .route("/day", get(day_handler))
        .route("/days", get(days_handler))
        .route("/curve", get(api_v1::curve_handler))
        .route("/weather", get(api_v1::weather_handler))
        .route("/weather/days", get(weather_days_handler))
        .route("/forecast", get(forecast_handler))
        .route("/faults", get(faults_handler))
        .route("/health/status", get(health_status_handler))
        .route("/savings/summary", get(savings_summary_handler))
        .route("/export", get(export::export_v2_handler))
        .route("/settings", get(settings::get_settings_handler))
        .route("/ledger", get(settings::get_ledger_handler))
        .route("/cleanings", get(settings::get_cleanings_handler));

    let writes = Router::new()
        .route("/settings/site", put(settings::put_site_settings_handler))
        .route(
            "/settings/savings",
            put(settings::put_savings_settings_handler),
        )
        .route(
            "/settings/system",
            put(settings::put_system_page_handler),
        )
        .route(
            "/settings/tariff",
            put(settings::put_tariff_page_handler),
        )
        .route(
            "/settings/impact",
            put(settings::put_impact_page_handler),
        )
        .route(
            "/settings/location",
            put(settings::put_location_page_handler),
        )
        .route("/ledger", put(settings::put_ledger_handler))
        .route("/ledger/readings", post(settings::post_reading_handler))
        .route(
            "/ledger/readings/{at}",
            delete(settings::delete_reading_handler),
        )
        .route("/ledger/cycles", post(settings::post_cycle_handler))
        .route("/cleanings", post(settings::post_cleaning_handler))
        .route(
            "/cleanings/{date}",
            delete(settings::delete_cleaning_handler),
        )
        .layer(axum::middleware::from_fn_with_state(
            state,
            require_writable_same_origin,
        ));

    let bulk = reads
        .merge(writes)
        .layer(tower_http::compression::CompressionLayer::new());

    // Keep SSE outside the compression layer so events flush immediately.
    let live = Router::new().route("/live", get(api_v1::live_handler));
    bulk.merge(live)
}

fn origin_authority(raw: &str) -> Option<&str> {
    let rest = if raw.len() >= 8 && raw[..8].eq_ignore_ascii_case("https://") {
        &raw[8..]
    } else if raw.len() >= 7 && raw[..7].eq_ignore_ascii_case("http://") {
        &raw[7..]
    } else {
        return None;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    (!authority.is_empty()).then_some(authority)
}

async fn require_writable_same_origin(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    if state.config.server.read_only {
        return (StatusCode::FORBIDDEN, "server is in read-only mode").into_response();
    }
    if matches!(
        *request.method(),
        Method::POST | Method::PUT | Method::DELETE | Method::PATCH
    ) {
        let headers = request.headers();

        let fetch_site = match headers.get("sec-fetch-site") {
            Some(v) => match v.to_str() {
                Ok(s) => {
                    if s != "same-origin" && s != "none" {
                        return (
                            StatusCode::FORBIDDEN,
                            "cross-site writes are not allowed",
                        )
                            .into_response();
                    }
                    Some(s)
                }
                Err(_) => {
                    return (StatusCode::FORBIDDEN, "invalid sec-fetch-site header")
                        .into_response();
                }
            },
            None => None,
        };

        let expected_host = match headers.get(header::HOST) {
            Some(v) => match v.to_str() {
                Ok(s) => Some(s),
                Err(_) => {
                    return (StatusCode::FORBIDDEN, "invalid host header").into_response();
                }
            },
            None => request.uri().authority().map(|a| a.as_str()),
        };

        let mut origin_verified = false;
        if let Some(origin_val) = headers.get(header::ORIGIN) {
            let Ok(origin) = origin_val.to_str() else {
                return (StatusCode::FORBIDDEN, "invalid origin header").into_response();
            };
            match (origin_authority(origin), expected_host) {
                (Some(orig), Some(host)) if orig.eq_ignore_ascii_case(host) => {
                    origin_verified = true;
                }
                _ => {
                    return (
                        StatusCode::FORBIDDEN,
                        "cross-origin writes are not allowed",
                    )
                        .into_response();
                }
            }
        }

        // Browser cookie sessions lack an explicit `x-auth-token` header and
        // therefore require same-origin proof on state-changing requests.
        if headers.get("x-auth-token").is_none()
            && !origin_verified
            && fetch_site != Some("same-origin")
        {
            return (
                StatusCode::FORBIDDEN,
                "same-origin proof required for cookie-authenticated writes",
            )
                .into_response();
        }
    }
    next.run(request).await
}

async fn version_handler(State(state): State<AppState>) -> Json<ApiVersion> {
    Json(ApiVersion {
        api: 2,
        build: env!("CARGO_PKG_VERSION").to_string(),
        features: vec![
            "site-facts".to_string(),
            "sun-times".to_string(),
            "weather-range".to_string(),
            "forecast".to_string(),
            "settings".to_string(),
            "faults".to_string(),
            "export-range".to_string(),
            "savings-summary".to_string(),
        ],
        read_only: state.config.server.read_only,
        weather: Some(state.weather_status.read().unwrap().clone()),
    })
}

async fn health_status_handler(State(state): State<AppState>) -> Json<HealthStatus> {
    Json(HealthStatus {
        weather: state.weather_status.read().unwrap().clone(),
    })
}

async fn savings_summary_handler(
    State(state): State<AppState>,
) -> Result<Json<SavingsSummary>, ApiError> {
    let now_ts = chrono::Utc::now().timestamp();
    let interval_secs =
        i64::try_from(state.config.inverter.poll_interval.as_secs()).unwrap_or(10);

    let mut cache = state.savings_cache.lock().await;
    if let Some(ref cached) = *cache {
        if now_ts - cached.fetched_at < interval_secs {
            return Ok(Json(cached.summary.clone()));
        }
    }

    let settings = state
        .store
        .settings_state(state.live_base_config())
        .await?;
    let timezone = state.config.storage.timezone;
    let now_local = chrono::DateTime::from_timestamp(now_ts, 0)
        .unwrap_or_else(chrono::Utc::now)
        .with_timezone(&timezone);
    let today = now_local.date_naive();
    let now_hour = f64::from(now_local.hour()) + f64::from(now_local.minute()) / 60.0;

    let cycle_start =
        NaiveDate::parse_from_str(&settings.savings.cycle_start, "%Y-%m-%d").unwrap_or(today);
    let earliest_reading = settings
        .ledger
        .readings
        .first()
        .and_then(|r| r.at.get(..10))
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
    let from_date = earliest_reading
        .map_or(cycle_start, |r| cycle_start.min(r))
        .min(today)
        .max(today - Duration::days(analytics::MAX_DAYS_PER_V2_REQUEST - 1));

    let summaries =
        analytics::all_day_summaries(&state.store, &state.registry, from_date, today, today)
            .await?;
    let daily_yields: Vec<(NaiveDate, f64)> = summaries
        .into_iter()
        .filter_map(|row| {
            let date = NaiveDate::parse_from_str(&row.date, "%Y-%m-%d").ok()?;
            let kwh = row.yield_kwh?;
            Some((date, kwh))
        })
        .collect();

    let latest_snapshot = state.store.latest().await?;
    let life_metric = state.registry.lifetime_yield();
    let lifetime_kwh = latest_snapshot
        .as_ref()
        .and_then(|snap| snap.raw.get(&life_metric.key).copied())
        .map(|raw| life_metric.scaled(raw));

    let summary = crate::savings::compute_summary(
        &settings,
        &daily_yields,
        today,
        now_hour,
        lifetime_kwh,
        now_ts,
    );
    *cache = Some(CachedSavingsSummary {
        fetched_at: now_ts,
        summary: summary.clone(),
    });
    Ok(Json(summary))
}

fn history_span(timezone: chrono_tz::Tz, stored: i64, earliest: Option<i64>) -> HistorySpan {
    let since = earliest.and_then(|ts| {
        chrono::DateTime::from_timestamp(ts, 0)
            .map(|utc| utc.with_timezone(&timezone).date_naive().to_string())
    });
    HistorySpan {
        since,
        readings: stored.max(0) as u64,
    }
}

async fn registry_handler(State(state): State<AppState>) -> Result<Json<Registry>, ApiError> {
    let mut v1 = api_v1::build_registry(&state);
    let live = state.live_config().effective;
    v1.site.rating_kw = live.rating_kw;
    v1.site.max_output_kw = Some(live.max_output_kw);
    v1.site.co2_kg_per_kwh = live.co2_kg_per_kwh;
    v1.site.panel_kwp = live.panel_kwp;
    v1.site.inverter_serial = live.inverter_serial;
    v1.site.poll_interval_seconds = live.poll_interval_seconds;

    let (stored, earliest) = state.store.history_span().await?;
    Ok(Json(Registry {
        roles: v1.roles,
        metrics: v1.metrics,
        site: Site {
            v1: v1.site,
            latitude: Some(live.latitude),
            longitude: Some(live.longitude),
            commissioned_on: live.commissioned_on,
            provider_name: live.provider_name,
            history: Some(history_span(state.config.storage.timezone, stored, earliest)),
        },
    }))
}

async fn now_handler(State(state): State<AppState>) -> Result<Json<Now>, ApiError> {
    let v1 = now::build_now(&state).await?;
    let history = Some(history_span(
        state.config.storage.timezone,
        v1.stored,
        v1.earliest,
    ));
    Ok(Json(Now { v1, history }))
}

async fn day_handler(
    State(state): State<AppState>,
    Query(query): Query<DayQuery>,
) -> Result<Json<Day>, ApiError> {
    let (date, v1) = api_v1::build_day(&state, &query).await?;
    let timezone = state.config.storage.timezone;
    let live = state.live_config();
    let (sunrise_at, sunset_at) = match state
        .store
        .solar_schedule_async(live.location_id, date)
        .await?
    {
        Some(day) => (
            now::local_moment(timezone, date, day.sunrise),
            now::local_moment(timezone, date, day.sunset),
        ),
        None => sun::sun_times(date, live.effective.latitude, live.effective.longitude),
    };
    Ok(Json(Day {
        v1,
        sunrise_at,
        sunset_at,
    }))
}

pub(super) async fn count_fault_events_by_day(
    store: &Store,
    timezone: chrono_tz::Tz,
    from: NaiveDate,
    to: NaiveDate,
    rows: &[solax_api::DaySummary],
) -> anyhow::Result<BTreeMap<NaiveDate, u32>> {
    let mut counts = BTreeMap::new();
    let Some(max_fault_date) = rows
        .iter()
        .filter(|r| r.fault_readings > 0)
        .filter_map(|r| NaiveDate::parse_from_str(&r.date, "%Y-%m-%d").ok())
        .max()
    else {
        return Ok(counts);
    };

    let (range_start, _) = clock::day_bounds(timezone, from);
    let (_, range_end) = clock::day_bounds(timezone, to);
    for event in store.fault_events(range_start, range_end).await? {
        let Some(start_dt) = chrono::DateTime::from_timestamp(event.started_at, 0) else {
            continue;
        };
        let start_date = start_dt.with_timezone(&timezone).date_naive().max(from);
        let end_date = match event.ended_at {
            Some(ts) => chrono::DateTime::from_timestamp(ts, 0)
                .map(|dt| dt.with_timezone(&timezone).date_naive())
                .unwrap_or(start_date),
            None => max_fault_date,
        }
        .min(to);
        let mut cursor = start_date;
        while cursor <= end_date {
            *counts.entry(cursor).or_insert(0) += 1;
            cursor += Duration::days(1);
        }
    }
    Ok(counts)
}

async fn days_handler(
    State(state): State<AppState>,
    Query(query): Query<DaysQuery>,
) -> Result<Json<Vec<DaySummary>>, ApiError> {
    let (from, to) = api_v1::parse_day_range(&query, analytics::MAX_DAYS_PER_V2_REQUEST)?;
    let timezone = state.config.storage.timezone;
    let today = clock::today(timezone);
    let rows = analytics::all_day_summaries(&state.store, &state.registry, from, to, today).await?;
    let fault_counts = count_fault_events_by_day(&state.store, timezone, from, to, &rows).await?;

    let mut out = Vec::with_capacity(rows.len());
    for v1 in rows {
        let fault_events = if v1.fault_readings == 0 {
            Some(0)
        } else if let Ok(date) = NaiveDate::parse_from_str(&v1.date, "%Y-%m-%d") {
            Some(fault_counts.get(&date).copied().unwrap_or(0))
        } else {
            None
        };
        out.push(DaySummary { v1, fault_events });
    }
    Ok(Json(out))
}

async fn faults_handler(
    State(state): State<AppState>,
    Query(query): Query<DaysQuery>,
) -> Result<Json<Vec<FaultEvent>>, ApiError> {
    let (from, to) = api_v1::parse_day_range(&query, analytics::MAX_DAYS_PER_REQUEST)?;
    let timezone = state.config.storage.timezone;
    let (range_start, _) = clock::day_bounds(timezone, from);
    let (_, range_end) = clock::day_bounds(timezone, to);
    Ok(Json(state.store.fault_events(range_start, range_end).await?))
}

const MAX_FORECAST_DAYS: u32 = 14;

#[derive(Deserialize)]
struct ForecastQuery {
    days: Option<u32>,
}

async fn build_weather_days(
    state: &AppState,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<(Vec<WeatherDay>, Option<i64>), ApiError> {
    let timezone = state.config.storage.timezone;
    let (range_start, _) = clock::day_bounds(timezone, from);
    let (_, range_end) = clock::day_bounds(timezone, to);
    let location_id = state.live_location_id();
    let rows = state
        .store
        .weather_hours_async(location_id, range_start, range_end + 1)
        .await?;
    let mut fetched_at: Option<i64> = None;
    let mut by_date: BTreeMap<NaiveDate, Vec<solax_api::WeatherHour>> = BTreeMap::new();
    for row in rows {
        fetched_at = Some(fetched_at.map_or(row.fetched_at, |cur| cur.max(row.fetched_at)));
        let Some(dt) = chrono::DateTime::from_timestamp(row.valid_at, 0) else {
            continue;
        };
        let local_date = dt.with_timezone(&timezone).date_naive();
        by_date
            .entry(local_date)
            .or_default()
            .push(api_v1::to_api_weather_hour(row));
    }
    let days = from
        .iter_days()
        .take_while(|d| *d <= to)
        .map(|date| {
            let hours = by_date.remove(&date).unwrap_or_default();
            let missing = hours.is_empty();
            WeatherDay {
                date: date.to_string(),
                hours,
                missing,
            }
        })
        .collect();
    Ok((days, fetched_at))
}

async fn weather_days_handler(
    State(state): State<AppState>,
    Query(query): Query<DaysQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let (from, to) = api_v1::parse_day_range(&query, analytics::MAX_DAYS_PER_REQUEST)?;
    let (days, _) = build_weather_days(&state, from, to).await?;
    let mut headers = HeaderMap::new();
    if to < clock::today(state.config.storage.timezone) {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=86400"),
        );
    }
    Ok((headers, Json(WeatherDaysResponse { days })))
}

async fn forecast_handler(
    State(state): State<AppState>,
    Query(query): Query<ForecastQuery>,
) -> Result<Json<ForecastResponse>, ApiError> {
    let days_count = query.days.unwrap_or(7);
    if days_count == 0 || days_count > MAX_FORECAST_DAYS {
        return Err(ApiError::BadRequest(format!(
            "days must be between 1 and {MAX_FORECAST_DAYS}"
        )));
    }
    let timezone = state.config.storage.timezone;
    let from = clock::today(timezone) + Duration::days(1);
    let to = from + Duration::days(i64::from(days_count) - 1);
    let (days, fetched_at) = build_weather_days(&state, from, to).await?;
    Ok(Json(ForecastResponse { fetched_at, days }))
}
