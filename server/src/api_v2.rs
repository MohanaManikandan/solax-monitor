//! Version 2 of the HTTP API (`/api/v2`).
//!
//! Shares handlers and core logic with v1 while extending responses and adding
//! new capabilities without breaking v1 clients.

use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use solax_api::v2::{ApiVersion, Day, DaySummary, HistorySpan, Now, Registry, Site};

use chrono::TimeZone;
use crate::api::{ApiError, AppState};
use crate::api_v1::{self, DayQuery, DaysQuery};
use crate::{analytics, clock, now, sun};

pub fn routes() -> Router<AppState> {
    let bulk = Router::new()
        .route("/version", get(version_handler))
        .route("/registry", get(registry_handler))
        .route("/now", get(now_handler))
        .route("/day", get(day_handler))
        .route("/days", get(days_handler))
        .route("/curve", get(api_v1::curve_handler))
        .route("/weather", get(api_v1::weather_handler))
        .route("/export", get(crate::api::export_handler))
        .layer(tower_http::compression::CompressionLayer::new());

    // Keep SSE outside the compression layer so events flush immediately.
    let live = Router::new().route("/live", get(api_v1::live_handler));
    bulk.merge(live)
}

async fn version_handler(State(state): State<AppState>) -> Json<ApiVersion> {
    Json(ApiVersion {
        api: 2,
        build: env!("CARGO_PKG_VERSION").to_string(),
        features: vec!["site-facts".to_string(), "sun-times".to_string()],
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
    let v1 = api_v1::build_registry(&state);
    let (stored, earliest) = state.store.history_span().await?;
    Ok(Json(Registry {
        roles: v1.roles,
        metrics: v1.metrics,
        site: Site {
            v1: v1.site,
            latitude: Some(state.config.weather.latitude),
            longitude: Some(state.config.weather.longitude),
            commissioned_on: state.config.site.commissioned_on.clone(),
            provider_name: state.config.site.provider_name.clone(),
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
    let (sunrise_at, sunset_at) = match state.store.solar_schedule(state.location_id, date)? {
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
        None => sun::sun_times(
            date,
            state.config.weather.latitude,
            state.config.weather.longitude,
        ),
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
    let today = clock::today(state.config.storage.timezone);
    let rows = analytics::all_day_summaries(&state.store, &state.registry, from, to, today).await?;
    Ok(Json(
        rows.into_iter()
            .map(|v1| DaySummary {
                v1,
                fault_events: None,
            })
            .collect(),
    ))
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use chrono::NaiveDate;
    use solax_api::v2::{ApiVersion, Day, DaySummary, Now, Registry};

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
        let (folder, state) = test_support::app_state();
        let mut cfg = (*state.config).clone();
        cfg.site.commissioned_on = Some("2025-05-18".into());
        cfg.site.provider_name = Some("TNEB".into());
        cfg.server.read_only = true;
        let state = crate::api::AppState {
            config: std::sync::Arc::new(cfg),
            ..state
        };
        let _keep = folder;

        let (_, ver_body) = get(&state, "/api/v2/version", Some(TOKEN)).await;
        let version: ApiVersion = serde_json::from_slice(&ver_body).unwrap();
        assert!(version.read_only);
        assert!(version.features.contains(&"site-facts".to_string()));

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
}
