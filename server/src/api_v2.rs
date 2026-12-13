//! Version 2 of the HTTP API (`/api/v2`).
//!
//! Shares handlers and core logic with v1 while extending responses and adding
//! new capabilities without breaking v1 clients.

use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use solax_api::v2::{ApiVersion, Day, DaySummary, Now, Registry, Site};

use crate::api::{ApiError, AppState};
use crate::api_v1::{self, DayQuery, DaysQuery};
use crate::{analytics, clock, now};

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

async fn version_handler() -> Json<ApiVersion> {
    Json(ApiVersion {
        api: 2,
        build: env!("CARGO_PKG_VERSION").to_string(),
        features: Vec::new(),
        read_only: false,
    })
}

async fn registry_handler(State(state): State<AppState>) -> Json<Registry> {
    let v1 = api_v1::build_registry(&state);
    Json(Registry {
        roles: v1.roles,
        metrics: v1.metrics,
        site: Site {
            v1: v1.site,
            latitude: None,
            longitude: None,
            commissioned_on: None,
            provider_name: None,
            history: None,
        },
    })
}

async fn now_handler(State(state): State<AppState>) -> Result<Json<Now>, ApiError> {
    let v1 = now::build_now(&state).await?;
    Ok(Json(Now { v1, history: None }))
}

async fn day_handler(
    State(state): State<AppState>,
    Query(query): Query<DayQuery>,
) -> Result<Json<Day>, ApiError> {
    let (_, v1) = api_v1::build_day(&state, &query).await?;
    Ok(Json(Day {
        v1,
        sunrise_at: None,
        sunset_at: None,
    }))
}

async fn days_handler(
    State(state): State<AppState>,
    Query(query): Query<DaysQuery>,
) -> Result<Json<Vec<DaySummary>>, ApiError> {
    let (from, to) = api_v1::parse_day_range(&query, analytics::MAX_DAYS_PER_REQUEST)?;
    let today = clock::today(state.config.storage.timezone);
    let rows = analytics::day_summaries(&state.store, &state.registry, from, to, today).await?;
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

        let (status, now_body) = get(&state, "/api/v2/now", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let now: Now = serde_json::from_slice(&now_body).unwrap();
        assert_eq!(now.v1.stored, 169);

        let (status, day_body) = get(&state, "/api/v2/day?date=2026-09-20", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let day: Day = serde_json::from_slice(&day_body).unwrap();
        assert_eq!(day.v1.count, 169);

        let (status, days_body) =
            get(&state, "/api/v2/days?from=2026-09-20&to=2026-09-20", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let days: Vec<DaySummary> = serde_json::from_slice(&days_body).unwrap();
        assert_eq!(days.len(), 1);
        assert_eq!(days[0].v1.date, "2026-09-20");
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
}
