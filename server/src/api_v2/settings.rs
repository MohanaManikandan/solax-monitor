use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::NaiveDate;
use solax_api::v2::{
    Cleaning, CloseCycleRequest, ImpactPageSettings, LedgerData, LocationPageSettings,
    MeterReading, SavingsSettings, SiteSettings, SystemPageSettings, TariffPageSettings,
    ValidationError, ValidationErrors,
};

use crate::api::{ApiError, AppState};
use crate::config::{self, Config, ConfigPatch};
use crate::db::{SettingsCommit, SettingsError};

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
    if let Ok(current) = state.store.settings_state(state.live_base_config()).await {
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

async fn apply_commit(state: &AppState, commit: SettingsCommit) -> Result<Response, Response> {
    let location_changed = {
        let cur = state.live.read().unwrap();
        (cur.effective.latitude - commit.effective.latitude).abs() > 1e-9
            || (cur.effective.longitude - commit.effective.longitude).abs() > 1e-9
    };

    let new_location_id = if location_changed {
        let id = state
            .store
            .ensure_location_async(commit.effective.latitude, commit.effective.longitude)
            .await
            .map_err(|err| ApiError::Internal(err).into_response())?;
        if let Err(err) = crate::weather::reload_windows(
            &state.store,
            id,
            state.config.storage.timezone,
            &state.solar_windows,
        )
        .await
        {
            tracing::warn!(%err, "failed reloading cached solar schedule for updated location");
        }
        state.weather_notify.notify_waiters();
        id
    } else {
        state.live_location_id()
    };

    state.store.set_limits(
        Some(commit.effective.max_output_kw * 1000.0),
        Some(commit.effective.derated_output_kw * 1000.0),
    );
    {
        let mut guard = state.live.write().unwrap();
        guard.location_id = new_location_id;
        if let Some(next_base) = commit.next_base {
            guard.base = next_base;
        }
        guard.effective = commit.effective;
    }

    if let (Some(path), Some(rendered)) = (&state.config_path, commit.rendered_config) {
        let write_path = path.clone();
        match tokio::task::spawn_blocking(move || {
            config::write_rendered_config(&write_path, &rendered)
        })
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(err)) if config::is_read_only_fs_error(&err) => {
                tracing::warn!(
                    %err,
                    path = %path.display(),
                    "config.toml is not writable; keeping SQLite and live settings only"
                );
            }
            Ok(Err(err)) => return Err(ApiError::Internal(err).into_response()),
            Err(err) => return Err(ApiError::Internal(err.into()).into_response()),
        }
    }

    *state.savings_cache.lock().await = None;

    Ok((etag_headers(&commit.state.etag), Json(commit.state)).into_response())
}

async fn run_settings_update<F, Fut>(
    state: AppState,
    headers: HeaderMap,
    patch: ConfigPatch,
    update: F,
) -> Response
where
    F: FnOnce(Arc<Config>, u64, Option<(PathBuf, ConfigPatch)>) -> Fut,
    Fut: Future<Output = Result<SettingsCommit, SettingsError>>,
{
    let _guard = state.settings_lock.lock().await;
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    let base = state.live_base_config();
    let config_sync = state.config_path.clone().map(|p| (p, patch));
    let commit = match update(base, expected, config_sync).await {
        Ok(c) => c,
        Err(err) => return settings_error_response(err),
    };
    match apply_commit(&state, commit).await {
        Ok(resp) | Err(resp) => resp,
    }
}

pub(super) async fn get_settings_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, ApiError> {
    let settings = state
        .store
        .settings_state(state.live_base_config())
        .await?;
    let headers = etag_headers(&settings.etag);
    Ok((headers, Json(settings)))
}

pub(super) async fn put_site_settings_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(site): Json<SiteSettings>,
) -> Response {
    let patch = ConfigPatch {
        latitude: Some(site.lat),
        longitude: Some(site.lon),
        rating_kw: Some(site.rating_w.map(|w| w / 1000.0)),
        panel_kwp: Some(site.array_kw),
        commissioned_on: Some(site.commissioned.clone()),
        ..Default::default()
    };
    let store = state.store.clone();
    run_settings_update(state, headers, patch, move |base, expected, sync| async move {
        store.update_site_settings(base, expected, site, sync).await
    })
    .await
}

pub(super) async fn put_savings_settings_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(savings): Json<SavingsSettings>,
) -> Response {
    let patch = ConfigPatch {
        co2_kg_per_kwh: Some(savings.grid_kg_per_kwh),
        ..Default::default()
    };
    let store = state.store.clone();
    run_settings_update(state, headers, patch, move |base, expected, sync| async move {
        store
            .update_savings_settings(base, expected, savings, sync)
            .await
    })
    .await
}

pub(super) async fn put_system_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<SystemPageSettings>,
) -> Response {
    let patch = ConfigPatch {
        rating_kw: Some(page.rating_w.map(|w| w / 1000.0)),
        max_output_kw: Some(page.max_output_kw),
        panel_kwp: Some(page.array_kw),
        commissioned_on: Some(page.commissioned.clone()),
        ..Default::default()
    };
    let store = state.store.clone();
    run_settings_update(state, headers, patch, move |base, expected, sync| async move {
        store.update_system_page(base, expected, page, sync).await
    })
    .await
}

pub(super) async fn put_tariff_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<TariffPageSettings>,
) -> Response {
    let patch = ConfigPatch {
        provider_name: Some(page.provider_name.as_ref().map(|s| s.trim().to_string())),
        ..Default::default()
    };
    let store = state.store.clone();
    run_settings_update(state, headers, patch, move |base, expected, sync| async move {
        store.update_tariff_page(base, expected, page, sync).await
    })
    .await
}

pub(super) async fn put_impact_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<ImpactPageSettings>,
) -> Response {
    let patch = ConfigPatch {
        co2_kg_per_kwh: Some(page.grid_kg_per_kwh),
        ..Default::default()
    };
    let store = state.store.clone();
    run_settings_update(state, headers, patch, move |base, expected, sync| async move {
        store.update_impact_page(base, expected, page, sync).await
    })
    .await
}

pub(super) async fn put_location_page_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(page): Json<LocationPageSettings>,
) -> Response {
    let patch = ConfigPatch {
        latitude: Some(page.lat),
        longitude: Some(page.lon),
        ..Default::default()
    };
    let store = state.store.clone();
    run_settings_update(state, headers, patch, move |base, expected, sync| async move {
        store.update_location_page(base, expected, page, sync).await
    })
    .await
}

pub(super) async fn get_ledger_handler(
    State(state): State<AppState>,
) -> Result<Json<LedgerData>, ApiError> {
    Ok(Json(state.store.ledger_state().await?))
}

pub(super) async fn put_ledger_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(ledger): Json<LedgerData>,
) -> Response {
    let _guard = state.settings_lock.lock().await;
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    match state
        .store
        .replace_ledger(state.live_base_config(), expected, ledger)
        .await
    {
        Ok(updated) => {
            *state.savings_cache.lock().await = None;
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

pub(super) async fn post_reading_handler(
    State(state): State<AppState>,
    Json(reading): Json<MeterReading>,
) -> Response {
    let _guard = state.settings_lock.lock().await;
    match state.store.add_meter_reading(reading).await {
        Ok(updated) => {
            *state.savings_cache.lock().await = None;
            (StatusCode::CREATED, Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

pub(super) async fn delete_reading_handler(
    State(state): State<AppState>,
    Path(at): Path<String>,
) -> Response {
    let _guard = state.settings_lock.lock().await;
    match state.store.delete_meter_reading(at).await {
        Ok(updated) => {
            *state.savings_cache.lock().await = None;
            Json(updated).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

pub(super) async fn post_cycle_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CloseCycleRequest>,
) -> Response {
    let _guard = state.settings_lock.lock().await;
    let expected = match parse_if_match_or_conflict(&state, &headers).await {
        Ok(etag) => etag,
        Err(resp) => return resp,
    };
    match state
        .store
        .close_cycle(state.live_base_config(), expected, req)
        .await
    {
        Ok(updated) => {
            *state.savings_cache.lock().await = None;
            (etag_headers(&updated.etag), Json(updated)).into_response()
        }
        Err(err) => settings_error_response(err),
    }
}

pub(super) async fn get_cleanings_handler(
    State(state): State<AppState>,
) -> Result<Json<Vec<Cleaning>>, ApiError> {
    Ok(Json(state.store.cleanings_list().await?))
}

pub(super) async fn post_cleaning_handler(
    State(state): State<AppState>,
    Json(cleaning): Json<Cleaning>,
) -> Response {
    let _guard = state.settings_lock.lock().await;
    match state.store.upsert_cleaning(cleaning).await {
        Ok(updated) => (StatusCode::CREATED, Json(updated)).into_response(),
        Err(err) => settings_error_response(err),
    }
}

pub(super) async fn delete_cleaning_handler(
    State(state): State<AppState>,
    Path(date): Path<String>,
) -> Response {
    if NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_err() || date.len() != 10 {
        return settings_error_response(SettingsError::Validation(vec![ValidationError {
            field: "date".into(),
            message: "Date must be YYYY-MM-DD.".into(),
        }]));
    }
    let _guard = state.settings_lock.lock().await;
    match state.store.delete_cleaning(date).await {
        Ok(updated) => Json(updated).into_response(),
        Err(err) => settings_error_response(err),
    }
}
