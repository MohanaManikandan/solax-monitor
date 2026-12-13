//! Version 2 of the HTTP API (`/api/v2`).
//!
//! Shares handlers and core logic with v1 while extending responses and adding
//! new capabilities without breaking v1 clients.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{Duration, NaiveDate, TimeZone};
use serde::Deserialize;
use solax_api::v2::{
    ApiVersion, Cleaning, CloseCycleRequest, Day, DaySummary, FaultEvent, ForecastResponse,
    HistorySpan, ImpactPageSettings, LedgerData, LocationPageSettings, MeterReading, Now, Registry,
    SavingsSettings, Site, SiteSettings, SystemPageSettings, TariffPageSettings, ValidationError,
    ValidationErrors, WeatherDay, WeatherDaysResponse,
};

use crate::api::{ApiError, AppState};
use crate::api_v1::{self, DayQuery, DaysQuery};
use crate::config::{self, ConfigPatch};
use crate::db::{EffectiveConfig, SettingsError};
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
        .route("/export", get(export_v2_handler))
        .route("/settings", get(get_settings_handler))
        .route("/ledger", get(get_ledger_handler))
        .route("/cleanings", get(get_cleanings_handler));

    let writes = Router::new()
        .route("/settings/site", put(put_site_settings_handler))
        .route("/settings/savings", put(put_savings_settings_handler))
        .route("/settings/system", put(put_system_page_handler))
        .route("/settings/tariff", put(put_tariff_page_handler))
        .route("/settings/impact", put(put_impact_page_handler))
        .route("/settings/location", put(put_location_page_handler))
        .route("/ledger", put(put_ledger_handler))
        .route("/ledger/readings", post(post_reading_handler))
        .route("/ledger/readings/{at}", delete(delete_reading_handler))
        .route("/ledger/cycles", post(post_cycle_handler))
        .route("/cleanings", post(post_cleaning_handler))
        .route("/cleanings/{date}", delete(delete_cleaning_handler))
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
        if let Some(fetch_site) = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
            if fetch_site == "cross-site" {
                return (StatusCode::FORBIDDEN, "cross-site writes are not allowed")
                    .into_response();
            }
        }
        if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            let origin_authority = origin
                .strip_prefix("https://")
                .or_else(|| origin.strip_prefix("http://"))
                .and_then(|rest| rest.split('/').next());
            let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
            match (origin_authority, host) {
                (Some(orig), Some(host)) if orig.eq_ignore_ascii_case(host) => {}
                _ => {
                    return (StatusCode::FORBIDDEN, "cross-origin writes are not allowed")
                        .into_response();
                }
            }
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
        ],
        read_only: state.config.server.read_only,
    })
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
    let (sunrise_at, sunset_at) = match state.store.solar_schedule(live.location_id, date)? {
        Some(day) => (
            timezone
                .from_local_datetime(&date.and_time(day.sunrise))
                .earliest()
                .map(|t| t.timestamp()),
            timezone
                .from_local_datetime(&date.and_time(day.sunset))
                .earliest()
                .map(|t| t.timestamp()),
        ),
        None => sun::sun_times(date, live.effective.latitude, live.effective.longitude),
    };
    Ok(Json(Day {
        v1,
        sunrise_at,
        sunset_at,
    }))
}

async fn days_handler(
    State(state): State<AppState>,
    Query(query): Query<DaysQuery>,
) -> Result<Json<Vec<DaySummary>>, ApiError> {
    let (from, to) = api_v1::parse_day_range(&query, analytics::MAX_DAYS_PER_V2_REQUEST)?;
    let timezone = state.config.storage.timezone;
    let today = clock::today(timezone);
    let rows = analytics::all_day_summaries(&state.store, &state.registry, from, to, today).await?;
    let mut out = Vec::with_capacity(rows.len());
    for v1 in rows {
        let fault_events = if v1.fault_readings == 0 {
            Some(0)
        } else if let Ok(date) = NaiveDate::parse_from_str(&v1.date, "%Y-%m-%d") {
            let (d_from, d_to) = clock::day_bounds(timezone, date);
            Some(state.store.fault_events(d_from, d_to).await?.len() as u32)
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

const MAX_RAW_EXPORT_DAYS: i64 = 31;

#[derive(Deserialize)]
struct ExportQuery {
    date: Option<String>,
    from: Option<String>,
    to: Option<String>,
    format: Option<String>,
    resolution: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    refresh: Option<bool>,
}

async fn export_v2_handler(
    State(state): State<AppState>,
    Query(query): Query<ExportQuery>,
) -> Result<Response, ApiError> {
    if query.from.is_none() && query.to.is_none() {
        if let Some(ref date_str) = query.date {
            api_v1::parse_date(date_str, "date")?;
        }
        return crate::api::export_handler(
            State(state),
            Query(crate::api::RangeQuery {
                from: None,
                to: None,
                date: query.date,
            }),
        )
        .await;
    }

    if let Some(ref format) = query.format {
        if !format.eq_ignore_ascii_case("csv") {
            return Err(ApiError::BadRequest(format!(
                "unsupported export format {format:?}; only \"csv\" is supported"
            )));
        }
    }

    let resolution = query.resolution.as_deref().unwrap_or("day");
    if resolution != "day" && resolution != "raw" {
        return Err(ApiError::BadRequest(format!(
            "unsupported resolution {resolution:?}; use \"day\" or \"raw\""
        )));
    }

    let max_days = if resolution == "raw" {
        MAX_RAW_EXPORT_DAYS
    } else {
        analytics::MAX_DAYS_PER_V2_REQUEST
    };
    let range = DaysQuery {
        from: query.from.clone(),
        to: query.to.clone(),
    };
    let (from, to) = api_v1::parse_day_range(&range, max_days)?;
    let filename = format!("solax-{from}_{to}-{resolution}.csv");
    let timezone = state.config.storage.timezone;

    let body = if resolution == "day" {
        const BATCH_DAYS: i64 = 30;
        let stream = futures_util::stream::unfold(
            (Some(from), true, state.clone()),
            move |(cursor, need_header, state)| async move {
                let start = cursor?;
                let batch_end = (start + Duration::days(BATCH_DAYS - 1)).min(to);
                let next_cursor = if batch_end < to {
                    Some(batch_end + Duration::days(1))
                } else {
                    None
                };

                let mut chunk = String::new();
                if need_header {
                    chunk.push_str(
                        "date,yield_kwh,peak_power_w,peak_at,producing_from,producing_until,\
                         lifetime_kwh,limit_seconds,derate_count,derate_seconds,\
                         fault_readings,fault_events,samples\n",
                    );
                }

                let today = clock::today(timezone);
                let summaries = match analytics::all_day_summaries(
                    &state.store,
                    &state.registry,
                    start,
                    batch_end,
                    today,
                )
                .await
                {
                    Ok(rows) => rows,
                    Err(err) => return Some((Err(err), (None, false, state))),
                };

                let yield_dec = state.registry.daily_yield().decimals as usize;
                let hero_dec = state.registry.hero().decimals as usize;
                let life_dec = state.registry.lifetime_yield().decimals as usize;

                for row in summaries {
                    let fault_events = if row.fault_readings == 0 {
                        0
                    } else if let Ok(date) = NaiveDate::parse_from_str(&row.date, "%Y-%m-%d") {
                        let (d_from, d_to) = clock::day_bounds(timezone, date);
                        match state.store.fault_events(d_from, d_to).await {
                            Ok(ev) => ev.len(),
                            Err(err) => return Some((Err(err), (None, false, state))),
                        }
                    } else {
                        0
                    };

                    let _ = write!(chunk, "{},", row.date);
                    if let Some(v) = row.yield_kwh {
                        let _ = write!(chunk, "{v:.yield_dec$}");
                    }
                    chunk.push(',');
                    if let Some(v) = row.peak_power_w {
                        let _ = write!(chunk, "{v:.hero_dec$}");
                    }
                    chunk.push(',');
                    if let Some(ts) = row.peak_at {
                        chunk.push_str(&crate::api::csv_field(&crate::api::format_local_moment(
                            ts, timezone,
                        )));
                    }
                    chunk.push(',');
                    if let Some(ts) = row.producing_from {
                        chunk.push_str(&crate::api::csv_field(&crate::api::format_local_moment(
                            ts, timezone,
                        )));
                    }
                    chunk.push(',');
                    if let Some(ts) = row.producing_until {
                        chunk.push_str(&crate::api::csv_field(&crate::api::format_local_moment(
                            ts, timezone,
                        )));
                    }
                    chunk.push(',');
                    if let Some(v) = row.lifetime_kwh {
                        let _ = write!(chunk, "{v:.life_dec$}");
                    }
                    chunk.push(',');
                    if let Some(v) = row.limit_seconds {
                        let _ = write!(chunk, "{v}");
                    }
                    chunk.push(',');
                    if let Some(v) = row.derate_count {
                        let _ = write!(chunk, "{v}");
                    }
                    chunk.push(',');
                    if let Some(v) = row.derate_seconds {
                        let _ = write!(chunk, "{v}");
                    }
                    let _ = writeln!(
                        chunk,
                        ",{},{},{}",
                        row.fault_readings, fault_events, row.samples
                    );
                }

                Some((Ok::<String, anyhow::Error>(chunk), (next_cursor, false, state)))
            },
        );
        Body::from_stream(stream)
    } else {
        let stream = futures_util::stream::unfold(
            (Some(from), true, state.clone()),
            move |(cursor, need_header, state)| async move {
                if need_header {
                    let mut header_row = String::from("date,");
                    crate::api::append_raw_csv_header(&mut header_row, &state.registry);
                    return Some((
                        Ok::<String, anyhow::Error>(header_row),
                        (cursor, false, state),
                    ));
                }
                let date = cursor?;
                let next_cursor = if date < to {
                    Some(date + Duration::days(1))
                } else {
                    None
                };
                let (d_from, d_to) = clock::day_bounds(timezone, date);
                let snapshots = match state.store.history(d_from, d_to).await {
                    Ok(rows) => rows,
                    Err(err) => return Some((Err(err), (None, false, state))),
                };
                let mut chunk = String::new();
                let date_str = date.to_string();
                for snapshot in &snapshots {
                    chunk.push_str(&date_str);
                    chunk.push(',');
                    crate::api::append_snapshot_csv_row(
                        &mut chunk,
                        snapshot,
                        &state.registry,
                        timezone,
                    );
                }
                Some((Ok::<String, anyhow::Error>(chunk), (next_cursor, false, state)))
            },
        );
        Body::from_stream(stream)
    };

    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            ),
        ],
        body,
    )
        .into_response())
}

const MAX_FORECAST_DAYS: u32 = 14;

#[derive(Deserialize)]
struct ForecastQuery {
    days: Option<u32>,
}

fn build_weather_days(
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
        .weather_hours(location_id, range_start, range_end + 1)?;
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
    let (days, _) = build_weather_days(&state, from, to)?;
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
    let (days, fetched_at) = build_weather_days(&state, from, to)?;
    Ok(Json(ForecastResponse { fetched_at, days }))
}

// ---- Settings, ledger, and cleaning log ----------------------------------

async fn parse_if_match_or_conflict(state: &AppState, headers: &HeaderMap) -> Result<u64, Response> {
    let parsed = headers
        .get(header::IF_MATCH)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| {
            let trimmed = raw.trim();
            trimmed
                .strip_prefix("W/")
                .unwrap_or(trimmed)
                .trim()
                .trim_matches('"')
                .parse::<u64>()
                .ok()
        });
    if let Some(etag) = parsed {
        return Ok(etag);
    }
    if let Ok(current) = state.store.settings_state(state.config.clone()).await {
        return Err((
            StatusCode::PRECONDITION_FAILED,
            etag_headers(&current.etag),
            Json(current),
        )
            .into_response());
    }
    Err((StatusCode::PRECONDITION_REQUIRED, "If-Match header is required").into_response())
}

fn etag_headers(etag: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Ok(val) = HeaderValue::from_str(&format!("\"{etag}\"")) {
        headers.insert(header::ETAG, val);
    }
    headers
}

fn settings_error_response(err: SettingsError) -> Response {
    match err {
        SettingsError::PreconditionFailed(current) => (
            StatusCode::PRECONDITION_FAILED,
            etag_headers(&current.etag),
            Json(current),
        )
            .into_response(),
        SettingsError::Validation(errors) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ValidationErrors { errors }),
        )
            .into_response(),
        SettingsError::NotFound(msg) => (StatusCode::NOT_FOUND, msg).into_response(),
        SettingsError::Internal(e) => ApiError::Internal(e).into_response(),
    }
}

fn apply_live_and_config(
    state: &AppState,
    eff: EffectiveConfig,
    patch: ConfigPatch,
) -> Result<(), ApiError> {
    let location_changed = {
        let cur = state.live.read().unwrap();
        (cur.effective.latitude - eff.latitude).abs() > 1e-9
            || (cur.effective.longitude - eff.longitude).abs() > 1e-9
    };
    let new_location_id = if location_changed {
        let id = state.store.ensure_location(eff.latitude, eff.longitude)?;
        let tz = state.config.storage.timezone;
        let today = clock::today(tz);
        let mut windows = state.solar_windows.write().unwrap();
        for offset in 0..8_i64 {
            let date = today + Duration::days(offset);
            let window = match state.store.solar_schedule(id, date)? {
                Some(day) => clock::Window {
                    from: day.sunrise,
                    until: day.sunset,
                },
                None => {
                    let (rise, set) = sun::sun_times(date, eff.latitude, eff.longitude);
                    match (rise, set) {
                        (Some(r), Some(s)) => {
                            let rt = chrono::DateTime::from_timestamp(r, 0)
                                .map(|dt| dt.with_timezone(&tz).time());
                            let st = chrono::DateTime::from_timestamp(s, 0)
                                .map(|dt| dt.with_timezone(&tz).time());
                            match (rt, st) {
                                (Some(from), Some(until)) if from < until => {
                                    clock::Window { from, until }
                                }
                                _ => crate::weather::fallback_window(),
                            }
                        }
                        _ => crate::weather::fallback_window(),
                    }
                }
            };
            windows.insert(date, window);
        }
        id
    } else {
        state.live_location_id()
    };

    state.store.set_limits(
        Some(eff.max_output_kw * 1000.0),
        Some(eff.derated_output_kw * 1000.0),
    );
    {
        let mut guard = state.live.write().unwrap();
        guard.location_id = new_location_id;
        guard.effective = eff;
    }

    if let Some(ref path) = state.config_path {
        config::persist_overrides(path, &patch)?;
    }
    Ok(())
}

async fn get_settings_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, ApiError> {
    let settings = state.store.settings_state(state.config.clone()).await?;
    let headers = etag_headers(&settings.etag);
    Ok((headers, Json(settings)))
}

async fn put_site_settings_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(site): Json<SiteSettings>,
) -> Response {
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    let patch = ConfigPatch {
        latitude: Some(site.lat),
        longitude: Some(site.lon),
        rating_kw: site.rating_w.map(|w| w / 1000.0),
        panel_kwp: Some(site.array_kw.or(state.config.site.panel_kwp)),
        commissioned_on: Some(site.commissioned.clone()),
        ..Default::default()
    };
    match state
        .store
        .update_site_settings(state.config.clone(), expected, site)
        .await
    {
        Ok((updated, eff)) => {
            if let Err(err) = apply_live_and_config(&state, eff, patch) {
                return err.into_response();
            }
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

async fn put_savings_settings_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(savings): Json<SavingsSettings>,
) -> Response {
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    let co2 = savings.grid_kg_per_kwh;
    match state
        .store
        .update_savings_settings(state.config.clone(), expected, savings)
        .await
    {
        Ok((updated, eff)) => {
            let patch = ConfigPatch {
                co2_kg_per_kwh: Some(co2),
                ..Default::default()
            };
            if let Err(err) = apply_live_and_config(&state, eff, patch) {
                return err.into_response();
            }
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

async fn put_system_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<SystemPageSettings>,
) -> Response {
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    let patch = ConfigPatch {
        rating_kw: page.rating_w.map(|w| w / 1000.0),
        max_output_kw: page.max_output_kw,
        panel_kwp: Some(page.array_kw.or(state.config.site.panel_kwp)),
        commissioned_on: Some(page.commissioned.clone()),
        ..Default::default()
    };
    match state
        .store
        .update_system_page(state.config.clone(), expected, page)
        .await
    {
        Ok((updated, eff)) => {
            if let Err(err) = apply_live_and_config(&state, eff, patch) {
                return err.into_response();
            }
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

async fn put_tariff_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<TariffPageSettings>,
) -> Response {
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    let provider_patch = page
        .provider_name
        .as_ref()
        .map(|s| Some(s.trim().to_string()));
    match state
        .store
        .update_tariff_page(state.config.clone(), expected, page)
        .await
    {
        Ok((updated, eff)) => {
            let patch = ConfigPatch {
                provider_name: provider_patch,
                ..Default::default()
            };
            if let Err(err) = apply_live_and_config(&state, eff, patch) {
                return err.into_response();
            }
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

async fn put_impact_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<ImpactPageSettings>,
) -> Response {
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    let co2 = page.grid_kg_per_kwh;
    match state
        .store
        .update_impact_page(state.config.clone(), expected, page)
        .await
    {
        Ok((updated, eff)) => {
            let patch = ConfigPatch {
                co2_kg_per_kwh: Some(co2),
                ..Default::default()
            };
            if let Err(err) = apply_live_and_config(&state, eff, patch) {
                return err.into_response();
            }
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

async fn put_location_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<LocationPageSettings>,
) -> Response {
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    let patch = ConfigPatch {
        latitude: Some(page.lat),
        longitude: Some(page.lon),
        ..Default::default()
    };
    match state
        .store
        .update_location_page(state.config.clone(), expected, page)
        .await
    {
        Ok((updated, eff)) => {
            if let Err(err) = apply_live_and_config(&state, eff, patch) {
                return err.into_response();
            }
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

async fn get_ledger_handler(State(state): State<AppState>) -> Result<Json<LedgerData>, ApiError> {
    Ok(Json(state.store.ledger_state().await?))
}

async fn put_ledger_handler(
    State(state): State<AppState>,
    Json(ledger): Json<LedgerData>,
) -> Response {
    match state.store.replace_ledger(ledger).await {
        Ok(updated) => Json(updated).into_response(),
        Err(err) => settings_error_response(err),
    }
}

async fn post_reading_handler(
    State(state): State<AppState>,
    Json(reading): Json<MeterReading>,
) -> Response {
    match state.store.add_meter_reading(reading).await {
        Ok(updated) => (StatusCode::CREATED, Json(updated)).into_response(),
        Err(err) => settings_error_response(err),
    }
}

async fn delete_reading_handler(
    State(state): State<AppState>,
    Path(at): Path<String>,
) -> Response {
    match state.store.delete_meter_reading(at).await {
        Ok(updated) => Json(updated).into_response(),
        Err(err) => settings_error_response(err),
    }
}

async fn post_cycle_handler(
    State(state): State<AppState>,
    Json(req): Json<CloseCycleRequest>,
) -> Response {
    match state.store.close_cycle(state.config.clone(), req).await {
        Ok(updated) => (etag_headers(&updated.etag), Json(updated)).into_response(),
        Err(err) => settings_error_response(err),
    }
}

async fn get_cleanings_handler(
    State(state): State<AppState>,
) -> Result<Json<Vec<Cleaning>>, ApiError> {
    Ok(Json(state.store.cleanings_list().await?))
}

async fn post_cleaning_handler(
    State(state): State<AppState>,
    Json(cleaning): Json<Cleaning>,
) -> Response {
    match state.store.upsert_cleaning(cleaning).await {
        Ok(updated) => (StatusCode::CREATED, Json(updated)).into_response(),
        Err(err) => settings_error_response(err),
    }
}

async fn delete_cleaning_handler(
    State(state): State<AppState>,
    Path(date): Path<String>,
) -> Response {
    if NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_err() || date.len() != 10 {
        return settings_error_response(SettingsError::Validation(vec![ValidationError {
            field: "date".into(),
            message: "Date must be YYYY-MM-DD.".into(),
        }]));
    }
    match state.store.delete_cleaning(date).await {
        Ok(updated) => Json(updated).into_response(),
        Err(err) => settings_error_response(err),
    }
}

#[cfg(test)]
mod tests {
    use axum::http::{Method, StatusCode};
    use chrono::{NaiveDate, TimeZone};
    use solax_api::v2::{
        ApiVersion, Cleaning, CloseCycleRequest, ClosedCycle, Day, DaySummary, FaultEvent,
        ForecastResponse, LedgerData, LocationPageSettings, MeterReading, Now, Registry,
        SettingsState, SiteSettings, SystemPageSettings, TariffKind, TariffPageSettings,
        ValidationErrors, WeatherDaysResponse,
    };

    use crate::test_support::{self, get, SyntheticDay, TOKEN};

    #[tokio::test]
    async fn v2_routes_require_the_token() {
        let (_folder, state) = test_support::app_state();
        for path in ["/api/v2/version", "/api/v2/registry", "/api/v2/now"] {
            let (status, _) = get(&state, path, None).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
        }
    }

    #[tokio::test]
    async fn version_reports_api_2() {
        let (_folder, state) = test_support::app_state();
        let (status, body) = get(&state, "/api/v2/version", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let version: ApiVersion = serde_json::from_slice(&body).unwrap();
        assert_eq!(version.api, 2);
        assert!(!version.build.is_empty());
        assert!(!version.read_only);
    }

    #[tokio::test]
    async fn v2_shared_routes_match_v1_shapes() {
        let (_folder, state) = test_support::app_state();
        let date = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        SyntheticDay::clear(date).insert(&state.store).await;

        let (status, reg_body) = get(&state, "/api/v2/registry", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let registry: Registry = serde_json::from_slice(&reg_body).unwrap();
        assert_eq!(registry.site.v1.inverter_serial, "XM-TEST");
        assert_eq!(registry.site.latitude, Some(12.9716));
        assert_eq!(registry.site.longitude, Some(77.5946));
        assert_eq!(
            registry.site.history,
            Some(solax_api::v2::HistorySpan {
                since: Some("2026-09-20".into()),
                readings: 169,
            })
        );

        let (status, now_body) = get(&state, "/api/v2/now", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let now: Now = serde_json::from_slice(&now_body).unwrap();
        assert_eq!(now.v1.stored, 169);
        assert_eq!(now.history, registry.site.history);

        let (status, day_body) = get(&state, "/api/v2/day?date=2026-09-20", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let day: Day = serde_json::from_slice(&day_body).unwrap();
        assert_eq!(day.v1.count, 169);
        assert!(day.sunrise_at.is_some());
        assert!(day.sunset_at.is_some());
        assert!(day.sunrise_at.unwrap() < day.sunset_at.unwrap());

        let (status, days_body) =
            get(&state, "/api/v2/days?from=2026-09-19&to=2026-09-21", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let days: Vec<DaySummary> = serde_json::from_slice(&days_body).unwrap();
        assert_eq!(days.len(), 3);
        assert_eq!(days[0].v1.date, "2026-09-19");
        assert_eq!(days[0].v1.samples, 0);
        assert_eq!(days[0].v1.yield_kwh, None);
        assert_eq!(days[1].v1.date, "2026-09-20");
        assert_eq!(days[1].v1.samples, 169);
        assert_eq!(days[2].v1.date, "2026-09-21");
        assert_eq!(days[2].v1.samples, 0);
    }

    #[tokio::test]
    async fn v2_days_allows_two_years_and_rejects_invalid_ranges() {
        let (_folder, state) = test_support::app_state();
        // 731 days (two years) succeeds; 801 days returns 400; from > to returns 400.
        let (status, body) =
            get(&state, "/api/v2/days?from=2025-01-01&to=2026-12-31", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let days: Vec<DaySummary> = serde_json::from_slice(&body).unwrap();
        assert_eq!(days.len(), 730);

        for path in [
            "/api/v2/days?from=2026-09-22&to=2026-09-18",
            "/api/v2/days?from=2024-01-01&to=2026-09-18",
        ] {
            let (status, _) = get(&state, path, Some(TOKEN)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
        }
    }

    #[tokio::test]
    async fn v2_live_stream_opens_with_poller_state() {
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let (_folder, state) = test_support::app_state();
        let request = axum::http::Request::builder()
            .uri("/api/v2/live")
            .header("x-auth-token", TOKEN)
            .body(axum::body::Body::empty())
            .unwrap();
        let response = crate::api::router(state).oneshot(request).await.unwrap();
        let mut body = response.into_body();
        let frame = body.frame().await.unwrap().unwrap();
        let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
        assert!(text.starts_with(r#"data: {"type":"poller""#), "{text}");
    }

    #[tokio::test]
    async fn registry_carries_configured_site_facts_and_empty_history() {
        let (_folder, store) = test_support::store();
        let mut cfg = (*test_support::config()).clone();
        cfg.site.commissioned_on = Some("2025-05-18".into());
        cfg.site.provider_name = Some("TNEB".into());
        cfg.server.read_only = true;
        let cfg = std::sync::Arc::new(cfg);
        store.seed_settings(&cfg).unwrap();
        let effective = store.effective_config(&cfg).unwrap();
        let location_id = store
            .ensure_location(effective.latitude, effective.longitude)
            .unwrap();
        let solar_windows =
            crate::weather::load_windows(&store, location_id, cfg.storage.timezone).unwrap();
        let (updates, _) = tokio::sync::broadcast::channel(8);
        let state = crate::api::AppState {
            config: cfg,
            config_path: None,
            registry: test_support::registry(),
            store,
            live: std::sync::Arc::new(std::sync::RwLock::new(crate::api::LiveConfig {
                location_id,
                effective,
            })),
            solar_windows,
            updates,
            curves: crate::projection::CurveCache::default(),
        };

        let (_, ver_body) = get(&state, "/api/v2/version", Some(TOKEN)).await;
        let version: ApiVersion = serde_json::from_slice(&ver_body).unwrap();
        assert!(version.read_only);
        assert!(version.features.contains(&"site-facts".to_string()));
        assert!(version.features.contains(&"settings".to_string()));

        let (_, reg_body) = get(&state, "/api/v2/registry", Some(TOKEN)).await;
        let registry: Registry = serde_json::from_slice(&reg_body).unwrap();
        assert_eq!(registry.site.commissioned_on.as_deref(), Some("2025-05-18"));
        assert_eq!(registry.site.provider_name.as_deref(), Some("TNEB"));
        assert_eq!(
            registry.site.history,
            Some(solax_api::v2::HistorySpan {
                since: None,
                readings: 0,
            })
        );
    }

    #[tokio::test]
    async fn weather_days_marks_gaps_and_caches_finished_ranges() {
        use tower::ServiceExt;

        let (_folder, state) = test_support::app_state();
        let d1 = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let d3 = NaiveDate::from_ymd_opt(2026, 9, 22).unwrap();
        let h1 = test_support::midnight(d1) + 10 * 3600;
        let h3 = test_support::midnight(d3) + 12 * 3600;
        state
            .store
            .upsert_weather_hours(
                state.live_location_id(),
                &[
                    crate::db::WeatherHour {
                        valid_at: h1,
                        temperature_c: Some(28.5),
                        shortwave_radiation_w_m2: Some(640.0),
                        ..Default::default()
                    },
                    crate::db::WeatherHour {
                        valid_at: h3,
                        temperature_c: Some(30.0),
                        shortwave_radiation_w_m2: Some(710.0),
                        ..Default::default()
                    },
                ],
            )
            .unwrap();

        let request = axum::http::Request::builder()
            .uri("/api/v2/weather/days?from=2026-09-20&to=2026-09-22")
            .header("x-auth-token", TOKEN)
            .body(axum::body::Body::empty())
            .unwrap();
        let response = crate::api::router(state.clone()).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get(axum::http::header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=86400")
        );
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let res: WeatherDaysResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(res.days.len(), 3);
        assert!(!res.days[0].missing);
        assert_eq!(res.days[0].hours.len(), 1);
        assert_eq!(res.days[0].hours[0].temperature_c, Some(28.5));
        assert!(res.days[1].missing);
        assert!(res.days[1].hours.is_empty());
        assert!(!res.days[2].missing);
        assert_eq!(res.days[2].hours[0].valid_at, h3);

        let today = crate::clock::today(test_support::TIMEZONE);
        let future_path = format!("/api/v2/weather/days?from={today}&to={today}");
        let req_today = axum::http::Request::builder()
            .uri(&future_path)
            .header("x-auth-token", TOKEN)
            .body(axum::body::Body::empty())
            .unwrap();
        let resp_today = crate::api::router(state.clone()).oneshot(req_today).await.unwrap();
        assert_eq!(resp_today.status(), StatusCode::OK);
        assert!(resp_today.headers().get(axum::http::header::CACHE_CONTROL).is_none());

        for bad in [
            "/api/v2/weather/days?from=2026-09-22&to=2026-09-20",
            "/api/v2/weather/days?from=2024-01-01&to=2026-09-20",
        ] {
            let (status, _) = get(&state, bad, Some(TOKEN)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    #[tokio::test]
    async fn forecast_returns_tomorrow_onward_and_validates_days() {
        let (_folder, state) = test_support::app_state();
        let today = crate::clock::today(test_support::TIMEZONE);
        let tomorrow = today + chrono::Duration::days(1);
        let hour_ts = test_support::TIMEZONE
            .from_local_datetime(&tomorrow.and_hms_opt(11, 0, 0).unwrap())
            .unwrap()
            .timestamp();
        state
            .store
            .upsert_weather_hours(
                state.live_location_id(),
                &[crate::db::WeatherHour {
                    valid_at: hour_ts,
                    temperature_c: Some(27.0),
                    ..Default::default()
                }],
            )
            .unwrap();

        let (status, body) = get(&state, "/api/v2/forecast?days=7", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let forecast: ForecastResponse = serde_json::from_slice(&body).unwrap();
        assert!(forecast.fetched_at.is_some());
        assert_eq!(forecast.days.len(), 7);
        assert_eq!(forecast.days[0].date, tomorrow.to_string());
        assert!(!forecast.days[0].missing);
        assert!(forecast.days[1].missing);

        for bad in ["/api/v2/forecast?days=0", "/api/v2/forecast?days=15"] {
            let (status, _) = get(&state, bad, Some(TOKEN)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    async fn send_json(
        state: &crate::api::AppState,
        method: Method,
        path: &str,
        body: Option<String>,
        extra_headers: &[(&str, &str)],
    ) -> (StatusCode, Vec<u8>) {
        use tower::ServiceExt;

        let mut builder = axum::http::Request::builder()
            .method(method)
            .uri(path)
            .header("x-auth-token", TOKEN);
        if body.is_some() {
            builder = builder.header("content-type", "application/json");
        }
        for (k, v) in extra_headers {
            builder = builder.header(*k, *v);
        }
        let req = builder
            .body(
                body.map(axum::body::Body::from)
                    .unwrap_or_else(axum::body::Body::empty),
            )
            .unwrap();
        let resp = crate::api::router(state.clone()).oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, bytes.to_vec())
    }

    #[tokio::test]
    async fn settings_persist_enforce_etag_and_sync_config_toml() {
        let dir = tempfile::tempdir().unwrap();
        let cfg_path = dir.path().join("config.toml");
        let db_path = dir.path().join("solax.db");
        std::fs::write(
            &cfg_path,
            format!(
                r#"[inverter]
address = "127.0.0.1:9"
dongle_serial = "TEST"
inverter_serial = "XM-TEST"
rating_kw = 3.0
max_output_kw = 3.3

[server]
bind = "127.0.0.1:0"
token = "{TOKEN}"

[storage]
database_path = "{}"
timezone = "Asia/Kolkata"

[weather]
latitude = 12.9716
longitude = 77.5946
"#,
                db_path.display()
            ),
        )
        .unwrap();
        let cfg = std::sync::Arc::new(crate::config::parse(&std::fs::read_to_string(&cfg_path).unwrap()).unwrap());
        let store = crate::db::Store::open(&db_path, test_support::registry(), cfg.storage.timezone).unwrap();
        store.seed_settings(&cfg).unwrap();
        let eff = store.effective_config(&cfg).unwrap();
        let location_id = store.ensure_location(eff.latitude, eff.longitude).unwrap();
        let solar_windows =
            crate::weather::load_windows(&store, location_id, cfg.storage.timezone).unwrap();
        let (updates, _) = tokio::sync::broadcast::channel(8);
        let state = crate::api::AppState {
            config: cfg.clone(),
            config_path: Some(cfg_path.clone()),
            registry: test_support::registry(),
            store,
            live: std::sync::Arc::new(std::sync::RwLock::new(crate::api::LiveConfig {
                location_id,
                effective: eff,
            })),
            solar_windows,
            updates,
            curves: crate::projection::CurveCache::default(),
        };

        // Initial GET returns seeded defaults + etag "1".
        let (status, body) = get(&state, "/api/v2/settings", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let initial: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(initial.etag, "1");
        assert_eq!(initial.site.lat, Some(12.9716));
        assert_eq!(initial.savings.slabs.len(), 8);

        // Missing or stale If-Match returns 412 with current state.
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/site",
            Some(serde_json::to_string(&initial.site).unwrap()),
            &[("if-match", "\"99\"")],
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED);
        let conflict: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(conflict.etag, "1");

        // Update System page (arrayKw = 3.65, ratingW = 3000, maxOutputKw = 3.3, commissioned = 2025-05-18).
        let sys_payload = SystemPageSettings {
            rating_w: Some(3000.0),
            array_kw: Some(3.65),
            limit_source: None,
            system_cost: 190_000.0,
            commissioned: Some("2025-05-18".into()),
            cleaned: Some("2026-10-01".into()),
            snooze_until: None,
            max_output_kw: Some(3.3),
        };
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/system",
            Some(serde_json::to_string(&sys_payload).unwrap()),
            &[("if-match", "\"1\"")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let after_sys: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(after_sys.etag, "2");
        assert_eq!(after_sys.savings.capacity_kw, 3.65);
        assert_eq!(after_sys.cleanings.len(), 1);
        assert_eq!(after_sys.cleanings[0].date, "2026-10-01");

        // Tariff page can override capacityKw (e.g. TNEB-approved 3.0 kW) separately from 3.65 kWp array.
        let tariff_payload = TariffPageSettings {
            provider_name: Some("TNEB".into()),
            tariff: TariffKind::Slabs,
            flat_rate: 6.5,
            slabs: after_sys.savings.slabs.clone(),
            cycle_months: 2,
            cycle_start: "2026-11-01".into(),
            banked0: 120.0,
            capacity_kw: Some(3.0),
            cuf: 0.21,
            network_rate: 1.59,
            domestic_share: 0.2,
            gst: 0.18,
        };
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/tariff",
            Some(serde_json::to_string(&tariff_payload).unwrap()),
            &[("if-match", "2")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let after_tariff: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(after_tariff.etag, "3");
        assert_eq!(after_tariff.savings.capacity_kw, 3.0);
        assert_eq!(after_tariff.site.array_kw, Some(3.65));

        // Update Location page; registry and config.toml both reflect the new coordinates.
        let loc_payload = LocationPageSettings {
            lat: Some(13.0827),
            lon: Some(80.2707),
        };
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/location",
            Some(serde_json::to_string(&loc_payload).unwrap()),
            &[("if-match", "3")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let after_loc: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(after_loc.etag, "4");

        let (_, reg_body) = get(&state, "/api/v2/registry", Some(TOKEN)).await;
        let reg: Registry = serde_json::from_slice(&reg_body).unwrap();
        assert_eq!(reg.site.latitude, Some(13.0827));
        assert_eq!(reg.site.longitude, Some(80.2707));
        assert_eq!(reg.site.v1.panel_kwp, Some(3.65));
        assert_eq!(reg.site.commissioned_on.as_deref(), Some("2025-05-18"));
        assert_eq!(reg.site.provider_name.as_deref(), Some("TNEB"));

        let reparsed =
            crate::config::parse(&std::fs::read_to_string(&cfg_path).unwrap()).unwrap();
        assert_eq!(reparsed.weather.latitude, 13.0827);
        assert_eq!(reparsed.site.panel_kwp, Some(3.65));

        // Reopen Store on the same DB: SQLite wins even if config had older values.
        drop(state);
        let reopened = crate::db::Store::open(&db_path, test_support::registry(), cfg.storage.timezone).unwrap();
        reopened.seed_settings(&cfg).unwrap();
        let eff_reopened = reopened.effective_config(&cfg).unwrap();
        assert_eq!(eff_reopened.latitude, 13.0827);
        assert_eq!(eff_reopened.panel_kwp, Some(3.65));
    }

    #[tokio::test]
    async fn settings_validation_rejects_bad_inputs_with_field_errors() {
        let (_folder, state) = test_support::app_state();
        let bad_site = SiteSettings {
            rating_w: Some(-5.0),
            lat: Some(13.0),
            lon: None,
            ..Default::default()
        };
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/site",
            Some(serde_json::to_string(&bad_site).unwrap()),
            &[("if-match", "1")],
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let errs: ValidationErrors = serde_json::from_slice(&body).unwrap();
        assert!(errs.errors.iter().any(|e| e.field == "ratingW"));
        assert!(errs.errors.iter().any(|e| e.field == "lon"));
    }

    #[tokio::test]
    async fn ledger_enforces_monotonic_registers_and_atomic_cycle_close() {
        let (_folder, state) = test_support::app_state();
        let r1 = MeterReading {
            at: "2026-11-01T08:00".into(),
            imp: 100.0,
            exp: 50.0,
        };
        let (status, _) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/readings",
            Some(serde_json::to_string(&r1).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);

        // Decreasing import register must fail with 422.
        let r_bad = MeterReading {
            at: "2026-11-15T08:00".into(),
            imp: 95.0,
            exp: 60.0,
        };
        let (status, body) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/readings",
            Some(serde_json::to_string(&r_bad).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let errs: ValidationErrors = serde_json::from_slice(&body).unwrap();
        assert_eq!(errs.errors[0].field, "imp");

        // Close cycle atomically inserts final reading, closed cycle, and advances tariff cycleStart/banked0.
        let close_req = CloseCycleRequest {
            closed: ClosedCycle {
                start: "2026-11-01".into(),
                end: "2026-12-31".into(),
                days: 61,
                base_at: "2026-11-01T08:00".into(),
                imp0: 100.0,
                exp0: 50.0,
                banked_in: 0.0,
                banked_out: 45.0,
                solar: 300.0,
                used: 265.0,
                gross: 1500.0,
                network: 120.0,
                saved: 1380.0,
                eff: Some(5.2),
            },
            final_reading: MeterReading {
                at: "2026-12-31T23:55".into(),
                imp: 110.0,
                exp: 95.0,
            },
            next: None,
            next_cycle_start: Some("2027-01-01".into()),
            next_banked0: Some(45.0),
        };
        let (status, body) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/cycles",
            Some(serde_json::to_string(&close_req).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let updated: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(updated.ledger.readings.len(), 2);
        assert_eq!(updated.ledger.closed.len(), 1);
        assert_eq!(updated.savings.cycle_start, "2027-01-01");
        assert_eq!(updated.savings.banked0, 45.0);

        // Delete a reading and verify it is removed.
        let (status, body) = send_json(
            &state,
            Method::DELETE,
            "/api/v2/ledger/readings/2026-11-01T08:00",
            None,
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let ledger: LedgerData = serde_json::from_slice(&body).unwrap();
        assert_eq!(ledger.readings.len(), 1);
    }

    #[tokio::test]
    async fn cleanings_and_write_guards_work() {
        let (_folder, state) = test_support::app_state();
        let today = crate::clock::today(test_support::TIMEZONE);
        let c = Cleaning {
            date: today.to_string(),
            note: Some("Monsoon rinse".into()),
        };
        let (status, body) = send_json(
            &state,
            Method::POST,
            "/api/v2/cleanings",
            Some(serde_json::to_string(&c).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        let list: Vec<Cleaning> = serde_json::from_slice(&body).unwrap();
        assert_eq!(list.len(), 1);

        // Cross-origin write is rejected with 403; same-origin is allowed.
        let (status, _) = send_json(
            &state,
            Method::DELETE,
            &format!("/api/v2/cleanings/{today}"),
            None,
            &[("host", "localhost:8080"), ("origin", "https://evil.example")],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);

        let (status, body) = send_json(
            &state,
            Method::DELETE,
            &format!("/api/v2/cleanings/{today}"),
            None,
            &[("host", "localhost:8080"), ("origin", "http://localhost:8080")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let list: Vec<Cleaning> = serde_json::from_slice(&body).unwrap();
        assert!(list.is_empty());

        // read_only blocks all writes with 403.
        let mut ro_cfg = (*state.config).clone();
        ro_cfg.server.read_only = true;
        let ro_state = crate::api::AppState {
            config: std::sync::Arc::new(ro_cfg),
            ..state
        };
        let (status, _) = send_json(
            &ro_state,
            Method::POST,
            "/api/v2/cleanings",
            Some(serde_json::to_string(&c).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    fn fault_sample(ts: i64, error_code: Option<&str>) -> crate::inverter::Sample {
        crate::inverter::Sample {
            ts,
            sn: "TEST".into(),
            ver: "3.0".into(),
            inverter_type: 22,
            data: vec![0_i64; 25],
            information: serde_json::json!(null),
            error: error_code.map(|c| serde_json::json!({ "ErrorCode": c })),
        }
    }

    #[tokio::test]
    async fn faults_groups_consecutive_errors_and_badges_days() {
        let (_folder, state) = test_support::app_state();
        let d1 = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 9, 21).unwrap();

        // Empty store returns [].
        let (status, body) = get(&state, "/api/v2/faults?from=2026-09-20&to=2026-09-21", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let empty: Vec<FaultEvent> = serde_json::from_slice(&body).unwrap();
        assert!(empty.is_empty());

        let base = test_support::midnight(d1) + 10 * 3600;
        // 3 consecutive code "1" readings, then normal, then code "2" then code "1" at end.
        let samples = vec![
            fault_sample(base, Some("1")),
            fault_sample(base + 10, Some("1")),
            fault_sample(base + 20, Some("1")),
            fault_sample(base + 30, None),
            fault_sample(base + 40, Some("2")),
            fault_sample(base + 50, Some("1")),
        ];
        for s in samples {
            state.store.insert_sample(s).await.unwrap();
        }
        // Day 2 has only normal readings -> latest sample is normal, so all d1 faults ended.
        SyntheticDay::clear(d2).insert(&state.store).await;

        let (status, body) = get(&state, "/api/v2/faults?from=2026-09-20&to=2026-09-21", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let events: Vec<FaultEvent> = serde_json::from_slice(&body).unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].started_at, base);
        assert_eq!(events[0].ended_at, Some(base + 20));
        assert_eq!(events[0].code, "1");
        assert_eq!(events[0].label, "Grid Lost Fault");
        assert_eq!(events[0].severity, solax_api::v2::FaultSeverity::Error);
        assert_eq!(events[0].readings, 3);

        assert_eq!(events[1].code, "2");
        assert_eq!(events[1].label, "Grid Volt Fault");
        assert_eq!(events[1].readings, 1);

        assert_eq!(events[2].code, "1");
        assert_eq!(events[2].ended_at, Some(base + 50));

        // `/api/v2/days` reports fault_events count per day.
        let (_, days_body) = get(&state, "/api/v2/days?from=2026-09-20&to=2026-09-21", Some(TOKEN)).await;
        let days: Vec<DaySummary> = serde_json::from_slice(&days_body).unwrap();
        assert_eq!(days[0].v1.fault_readings, 5);
        assert_eq!(days[0].fault_events, Some(3));
        assert_eq!(days[1].v1.fault_readings, 0);
        assert_eq!(days[1].fault_events, Some(0));

        // Ongoing fault (latest sample in DB is a fault) has ended_at = None.
        let d3 = NaiveDate::from_ymd_opt(2026, 9, 22).unwrap();
        let active_ts = test_support::midnight(d3) + 9 * 3600;
        state
            .store
            .insert_sample(fault_sample(active_ts, Some("3")))
            .await
            .unwrap();
        let (_, active_body) = get(&state, "/api/v2/faults?from=2026-09-22&to=2026-09-22", Some(TOKEN)).await;
        let active: Vec<FaultEvent> = serde_json::from_slice(&active_body).unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].code, "3");
        assert_eq!(active[0].label, "Grid Frequency Fault");
        assert_eq!(active[0].ended_at, None);

        // Reversed and over-limit ranges return 400.
        for bad in [
            "/api/v2/faults?from=2026-09-22&to=2026-09-20",
            "/api/v2/faults?from=2024-01-01&to=2026-09-20",
        ] {
            let (status, _) = get(&state, bad, Some(TOKEN)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    #[tokio::test]
    async fn export_supports_single_day_and_streaming_ranges() {
        use tower::ServiceExt;

        let (_folder, state) = test_support::app_state();
        let d1 = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 9, 21).unwrap();
        SyntheticDay::clear(d1).insert(&state.store).await;
        SyntheticDay::clear(d2).insert(&state.store).await;

        // Single-day `?date=` behaves like v1.
        let (status, single_body) = get(&state, "/api/v2/export?date=2026-09-20", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let single_text = String::from_utf8(single_body).unwrap();
        assert!(single_text.starts_with("timestamp,"));
        assert_eq!(single_text.lines().count(), 170);

        // Day-resolution range export across 3 days (including an empty day).
        let req = axum::http::Request::builder()
            .uri("/api/v2/export?from=2026-09-20&to=2026-09-22&format=csv&resolution=day")
            .header("x-auth-token", TOKEN)
            .body(axum::body::Body::empty())
            .unwrap();
        let resp = crate::api::router(state.clone()).oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(axum::http::header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok()),
            Some("attachment; filename=\"solax-2026-09-20_2026-09-22-day.csv\"")
        );
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        assert!(!bytes.starts_with(b"\xEF\xBB\xBF"), "must not have UTF-8 BOM");
        let day_csv = String::from_utf8(bytes.to_vec()).unwrap();
        let lines: Vec<&str> = day_csv.lines().collect();
        assert_eq!(lines.len(), 4);
        assert!(lines[0].starts_with("date,yield_kwh,peak_power_w,"));
        assert!(lines[1].starts_with("2026-09-20,"));
        assert!(lines[2].starts_with("2026-09-21,"));
        assert!(lines[3].ends_with(",0,0,0"), "empty day row: {}", lines[3]);

        // Raw-resolution range export adds leading `date` column.
        let req_raw = axum::http::Request::builder()
            .uri("/api/v2/export?from=2026-09-20&to=2026-09-21&resolution=raw&refresh=true")
            .header("x-auth-token", TOKEN)
            .body(axum::body::Body::empty())
            .unwrap();
        let resp_raw = crate::api::router(state.clone()).oneshot(req_raw).await.unwrap();
        assert_eq!(resp_raw.status(), StatusCode::OK);
        assert_eq!(
            resp_raw
                .headers()
                .get(axum::http::header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok()),
            Some("attachment; filename=\"solax-2026-09-20_2026-09-21-raw.csv\"")
        );
        let raw_bytes = axum::body::to_bytes(resp_raw.into_body(), usize::MAX)
            .await
            .unwrap();
        let raw_csv = String::from_utf8(raw_bytes.to_vec()).unwrap();
        let raw_lines: Vec<&str> = raw_csv.lines().collect();
        assert!(raw_lines[0].starts_with("date,timestamp,"));
        assert_eq!(raw_lines.len(), 1 + 169 * 2);
        assert!(raw_lines[1].starts_with("2026-09-20,"));
        assert!(raw_lines[170].starts_with("2026-09-21,"));

        // Invalid queries return 400: raw > 31 days, reversed range, bad format/resolution.
        for bad in [
            "/api/v2/export?from=2026-08-01&to=2026-09-15&resolution=raw",
            "/api/v2/export?from=2026-09-21&to=2026-09-20&resolution=day",
            "/api/v2/export?from=2026-09-20&to=2026-09-21&format=xlsx",
            "/api/v2/export?from=2026-09-20&to=2026-09-21&resolution=hour",
            "/api/v2/export?from=2026-09-20",
        ] {
            let (status, _) = get(&state, bad, Some(TOKEN)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        }
    }
}
