    use axum::http::{Method, StatusCode};
    use chrono::{NaiveDate, TimeZone};
    use solax_api::v2::{
        ApiVersion, Cleaning, CloseCycleRequest, ClosedCycle, Day, DaySummary, FaultEvent,
        ForecastResponse, HealthStatus, ImpactPageSettings, LedgerData, LocationPageSettings,
        MeterReading, Now, Registry, SavingsBasis, SavingsSettings, SavingsSummary,
        SettingsState, SiteSettings, SystemPageSettings, TariffKind, TariffPageSettings,
        ValidationErrors, WeatherDaysResponse, WeatherIngestState,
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
            config: cfg.clone(),
            config_path: None,
            registry: test_support::registry(),
            store,
            live: std::sync::Arc::new(std::sync::RwLock::new(crate::api::LiveConfig {
                location_id,
                base: cfg,
                effective,
            })),
            solar_windows,
            updates,
            curves: crate::projection::CurveCache::default(),
            settings_lock: std::sync::Arc::new(tokio::sync::Mutex::new(())),
            weather_notify: std::sync::Arc::new(tokio::sync::Notify::new()),
            weather_status: crate::weather::initial_status(),
            savings_cache: std::sync::Arc::new(tokio::sync::Mutex::new(None)),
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
                base: cfg.clone(),
                effective: eff,
            })),
            solar_windows,
            updates,
            curves: crate::projection::CurveCache::default(),
            settings_lock: std::sync::Arc::new(tokio::sync::Mutex::new(())),
            weather_notify: std::sync::Arc::new(tokio::sync::Notify::new()),
            weather_status: crate::weather::initial_status(),
            savings_cache: std::sync::Arc::new(tokio::sync::Mutex::new(None)),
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
                imp_end: None,
                exp_end: None,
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
        // Missing If-Match returns 412 with current ETag; matching If-Match succeeds.
        let (status, body) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/cycles",
            Some(serde_json::to_string(&close_req).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED);
        let conflict: SettingsState = serde_json::from_slice(&body).unwrap();

        let (status, body) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/cycles",
            Some(serde_json::to_string(&close_req).unwrap()),
            &[("if-match", &format!("\"{}\"", conflict.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let updated: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(updated.ledger.readings.len(), 2);
        assert_eq!(updated.ledger.closed.len(), 1);
        assert_eq!(updated.ledger.closed[0].imp_end, Some(110.0));
        assert_eq!(updated.ledger.closed[0].exp_end, Some(95.0));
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

    fn state_with_config_dir(
        cfg_dir: &std::path::Path,
        db_dir: &std::path::Path,
        inverter_extra: &str,
        site_extra: &str,
    ) -> (std::path::PathBuf, crate::api::AppState) {
        let cfg_path = cfg_dir.join("config.toml");
        let db_path = db_dir.join("solax.db");
        std::fs::write(
            &cfg_path,
            format!(
                r#"
[inverter]
address = "127.0.0.1:9"
dongle_serial = "TEST"
inverter_serial = "XM-TEST"
{inverter_extra}

[server]
bind = "127.0.0.1:0"
token = "{TOKEN}"

[storage]
database_path = "{}"
timezone = "Asia/Kolkata"

[weather]
latitude = 12.9716
longitude = 77.5946

[site]
{site_extra}
"#,
                db_path.display()
            ),
        )
        .unwrap();
        let cfg = std::sync::Arc::new(
            crate::config::parse(&std::fs::read_to_string(&cfg_path).unwrap()).unwrap(),
        );
        let store = crate::db::Store::open(
            &db_path,
            test_support::registry(),
            cfg.storage.timezone,
        )
        .unwrap();
        store.seed_settings(&cfg).unwrap();
        let effective = store.effective_config(&cfg).unwrap();
        let location_id = store
            .ensure_location(effective.latitude, effective.longitude)
            .unwrap();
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
                base: cfg,
                effective,
            })),
            solar_windows,
            updates,
            curves: crate::projection::CurveCache::default(),
            settings_lock: std::sync::Arc::new(tokio::sync::Mutex::new(())),
            weather_notify: std::sync::Arc::new(tokio::sync::Notify::new()),
            weather_status: crate::weather::initial_status(),
            savings_cache: std::sync::Arc::new(tokio::sync::Mutex::new(None)),
        };
        (cfg_path, state)
    }

    #[tokio::test]
    async fn settings_site_savings_impact_and_clearing_overrides_work() {
        let dir = tempfile::tempdir().unwrap();
        let (cfg_path, state) = state_with_config_dir(
            dir.path(),
            dir.path(),
            "rating_kw = 3.0\nmax_output_kw = 3.3",
            "panel_kwp = 3.65\ncommissioned_on = \"2024-06-01\"\nprovider_name = \"TNEB\"",
        );

        let (status, body) = get(&state, "/api/v2/settings", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let s0: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(s0.provider_name.as_deref(), Some("TNEB"));
        assert_eq!(s0.max_output_kw, Some(3.3));
        assert_eq!(s0.site.array_kw, None);
        assert_eq!(s0.savings.capacity_kw, 3.65);

        // PUT /settings/site updates location, rating, array, and commissioned date.
        let mut site_req: SiteSettings = s0.site.clone();
        site_req.lat = Some(13.0827);
        site_req.lon = Some(80.2707);
        site_req.rating_w = Some(4000.0);
        site_req.array_kw = Some(4.4);
        site_req.commissioned = Some("2025-01-15".into());
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/site",
            Some(serde_json::to_string(&site_req).unwrap()),
            &[("if-match", "\"1\"")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let s1: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(s1.site.lat, Some(13.0827));
        assert_eq!(s1.site.rating_w, Some(4000.0));
        assert_eq!(s1.site.array_kw, Some(4.4));

        // PUT /settings/savings updates tariff + system cost + grid emission factor.
        let mut sav_req: SavingsSettings = s1.savings.clone();
        sav_req.tariff = TariffKind::Flat;
        sav_req.flat_rate = 6.5;
        sav_req.capacity_kw = 3.0; // Distinct from 4.4 array_kw -> persisted in tariff_settings.capacity_kw
        sav_req.system_cost = 250000.0;
        sav_req.grid_kg_per_kwh = 0.78;
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/savings",
            Some(serde_json::to_string(&sav_req).unwrap()),
            &[("if-match", &format!("\"{}\"", s1.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let s2: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(s2.savings.tariff, TariffKind::Flat);
        assert_eq!(s2.savings.capacity_kw, 3.0);
        assert_eq!(s2.savings.grid_kg_per_kwh, 0.78);

        // PUT /settings/impact updates impact fields and syncs co2_kg_per_kwh to config.toml.
        let impact_req = ImpactPageSettings {
            grid_kg_per_kwh: 0.65,
            tree_kg_per_year: 24.0,
            car_kg_per_km: 0.14,
        };
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/impact",
            Some(serde_json::to_string(&impact_req).unwrap()),
            &[("if-match", &format!("\"{}\"", s2.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let s3: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(s3.savings.grid_kg_per_kwh, 0.65);

        // Clear optional overrides via PUT /settings/system and PUT /settings/tariff and verify they stay null (do NOT resurrect from startup config).
        let sys_clear = SystemPageSettings {
            rating_w: None,
            array_kw: None,
            limit_source: None,
            system_cost: 250000.0,
            commissioned: None,
            cleaned: None,
            snooze_until: None,
            max_output_kw: None,
        };
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/system",
            Some(serde_json::to_string(&sys_clear).unwrap()),
            &[("if-match", &format!("\"{}\"", s3.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let s4: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(s4.site.array_kw, None);
        assert_eq!(s4.site.commissioned, None);
        assert_eq!(s4.max_output_kw, None);

        let tariff_clear = TariffPageSettings {
            provider_name: None,
            tariff: TariffKind::Flat,
            flat_rate: 6.5,
            slabs: vec![],
            cycle_months: 2,
            cycle_start: "2026-01-01".into(),
            banked0: 0.0,
            capacity_kw: Some(3.0),
            cuf: 0.19,
            network_rate: 1.1,
            domestic_share: 1.0,
            gst: 0.05,
        };
        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/tariff",
            Some(serde_json::to_string(&tariff_clear).unwrap()),
            &[("if-match", &format!("\"{}\"", s4.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let s5: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(s5.provider_name, None);

        let (_status, reg_body) = get(&state, "/api/v2/registry", Some(TOKEN)).await;
        let reg: Registry = serde_json::from_slice(&reg_body).unwrap();
        assert_eq!(reg.site.v1.panel_kwp, None);
        assert_eq!(reg.site.commissioned_on, None);
        assert_eq!(reg.site.provider_name, None);
        assert_eq!(reg.site.v1.co2_kg_per_kwh, 0.65);

        let disk_toml = std::fs::read_to_string(&cfg_path).unwrap();
        let disk_cfg = crate::config::parse(&disk_toml).unwrap();
        assert_eq!(disk_cfg.site.panel_kwp, None);
        assert_eq!(disk_cfg.site.commissioned_on, None);
        assert_eq!(disk_cfg.site.provider_name, None);
    }

    #[tokio::test]
    async fn config_sync_rolls_back_on_bad_toml_and_warns_on_read_only_fs() {
        let cfg_dir = tempfile::tempdir().unwrap();
        let db_dir = tempfile::tempdir().unwrap();
        let (cfg_path, state) = state_with_config_dir(cfg_dir.path(), db_dir.path(), "", "");

        // Corrupt config.toml before PUT -> SQLite transaction rolls back and ETag stays "1".
        std::fs::write(&cfg_path, "not = [valid toml").unwrap();
        let (status, _) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/location",
            Some(serde_json::to_string(&LocationPageSettings {
                lat: Some(28.6139),
                lon: Some(77.2090),
            })
            .unwrap()),
            &[("if-match", "\"1\"")],
        )
        .await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        let (_, body) = get(&state, "/api/v2/settings", Some(TOKEN)).await;
        let cur: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(cur.etag, "1");
        assert_eq!(cur.site.lat, Some(12.9716));

        // Restore valid config.toml and verify read-only directory warns rather than returning 500.
        let (cfg_path, state) = {
            let cfg_dir2 = tempfile::tempdir().unwrap();
            let db_dir2 = tempfile::tempdir().unwrap();
            let (p, s) = state_with_config_dir(cfg_dir2.path(), db_dir2.path(), "", "");
            // Check location change clears stale solar_windows entries first.
            let d = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
            state
                .store
                .upsert_solar_schedule(
                    state.live_location_id(),
                    &[crate::db::SolarDay {
                        date: d,
                        sunrise: chrono::NaiveTime::from_hms_opt(6, 15, 0).unwrap(),
                        sunset: chrono::NaiveTime::from_hms_opt(18, 25, 0).unwrap(),
                    }],
                )
                .unwrap();
            crate::weather::reload_windows(
                &state.store,
                state.live_location_id(),
                state.config.storage.timezone,
                &state.solar_windows,
            )
            .await
            .unwrap();
            let loc_id_before = state.live_location_id();

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                // Make config dir read-only; write_rendered_config cannot create temp file there.
                std::fs::set_permissions(
                    p.parent().unwrap(),
                    std::fs::Permissions::from_mode(0o555),
                )
                .unwrap();
                let (status, body) = send_json(
                    &s,
                    Method::PUT,
                    "/api/v2/settings/location",
                    Some(
                        serde_json::to_string(&LocationPageSettings {
                            lat: Some(28.6139),
                            lon: Some(77.2090),
                        })
                        .unwrap(),
                    ),
                    &[("if-match", "\"1\"")],
                )
                .await;
                std::fs::set_permissions(
                    p.parent().unwrap(),
                    std::fs::Permissions::from_mode(0o755),
                )
                .unwrap();
                assert_eq!(status, StatusCode::OK);
                let updated: SettingsState = serde_json::from_slice(&body).unwrap();
                assert_eq!(updated.site.lat, Some(28.6139));
                assert_ne!(s.live_location_id(), loc_id_before);
            }
            drop(cfg_dir2);
            drop(db_dir2);
            (p, s)
        };
        let _ = (cfg_path, state);
    }

    #[tokio::test]
    async fn ledger_cleanings_and_csrf_edge_cases() {
        let (_folder, state) = test_support::app_state();
        let (_, body) = get(&state, "/api/v2/settings", Some(TOKEN)).await;
        let s0: SettingsState = serde_json::from_slice(&body).unwrap();

        // PUT /ledger requires If-Match, validates duplicates & upper neighbours.
        let good_ledger = LedgerData {
            readings: vec![
                MeterReading {
                    at: "2026-10-01T08:00".into(),
                    imp: 100.0,
                    exp: 50.0,
                },
                MeterReading {
                    at: "2026-11-01T08:00".into(),
                    imp: 120.0,
                    exp: 80.0,
                },
            ],
            closed: vec![ClosedCycle {
                start: "2026-10-01".into(),
                end: "2026-10-31".into(),
                days: 31,
                base_at: "2026-10-01T08:00".into(),
                imp0: 100.0,
                exp0: 50.0,
                imp_end: Some(120.0),
                exp_end: Some(80.0),
                banked_in: 0.0,
                banked_out: 10.0,
                solar: 200.0,
                used: 180.0,
                gross: 1000.0,
                network: 100.0,
                saved: 900.0,
                eff: Some(4.5),
            }],
            draft: None,
        };

        let (status, _) = send_json(
            &state,
            Method::PUT,
            "/api/v2/ledger",
            Some(serde_json::to_string(&good_ledger).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED);

        let (status, body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/ledger",
            Some(serde_json::to_string(&good_ledger).unwrap()),
            &[("if-match", &format!("\"{}\"", s0.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let s1: SettingsState = serde_json::from_slice(&body).unwrap();

        // Upper-neighbour violation when inserting an intermediate reading.
        let (status, body) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/readings",
            Some(
                serde_json::to_string(&MeterReading {
                    at: "2026-10-15T08:00".into(),
                    imp: 125.0,
                    exp: 60.0,
                })
                .unwrap(),
            ),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let errs: ValidationErrors = serde_json::from_slice(&body).unwrap();
        assert_eq!(errs.errors[0].field, "imp");

        // Deleting a missing reading returns 404.
        let (status, _) = send_json(
            &state,
            Method::DELETE,
            "/api/v2/ledger/readings/2026-10-15T08:00",
            None,
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        // Close cycle with duplicate closed.start fails 422; with valid next reading succeeds.
        let mut dup_req = CloseCycleRequest {
            closed: good_ledger.closed[0].clone(),
            final_reading: MeterReading {
                at: "2026-11-30T23:55".into(),
                imp: 130.0,
                exp: 90.0,
            },
            next: Some(MeterReading {
                at: "2026-12-01T00:05".into(),
                imp: 131.0,
                exp: 91.0,
            }),
            next_cycle_start: Some("2026-12-01".into()),
            next_banked0: Some(15.0),
        };
        let (status, _) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/cycles",
            Some(serde_json::to_string(&dup_req).unwrap()),
            &[("if-match", &format!("\"{}\"", s1.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

        dup_req.closed.start = "2026-11-01".into();
        dup_req.closed.end = "2026-11-30".into();
        let (status, body) = send_json(
            &state,
            Method::POST,
            "/api/v2/ledger/cycles",
            Some(serde_json::to_string(&dup_req).unwrap()),
            &[("if-match", &format!("\"{}\"", s1.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let s2: SettingsState = serde_json::from_slice(&body).unwrap();
        assert_eq!(s2.ledger.readings.len(), 4);
        assert_eq!(s2.ledger.closed.len(), 2);

        // Cleanings: future date -> 422, upsert updates note -> 201, delete missing -> 404, bad date -> 422.
        let future = (crate::clock::today(test_support::TIMEZONE) + chrono::Duration::days(10))
            .to_string();
        let (status, _) = send_json(
            &state,
            Method::POST,
            "/api/v2/cleanings",
            Some(serde_json::to_string(&Cleaning { date: future, note: None }).unwrap()),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

        let today = crate::clock::today(test_support::TIMEZONE).to_string();
        let (status, _) = send_json(
            &state,
            Method::POST,
            "/api/v2/cleanings",
            Some(
                serde_json::to_string(&Cleaning {
                    date: today.clone(),
                    note: Some("Updated note".into()),
                })
                .unwrap(),
            ),
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);

        let (status, _) = send_json(
            &state,
            Method::DELETE,
            "/api/v2/cleanings/2020-01-01",
            None,
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _) = send_json(
            &state,
            Method::DELETE,
            "/api/v2/cleanings/not-a-date",
            None,
            &[],
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

        // CSRF / Same-origin checks on cookie-authenticated writes & headers.
        use tower::ServiceExt;
        let cookie_header = format!("solax_token={TOKEN}");

        // Cookie write without Origin or Sec-Fetch-Site: same-origin -> 403.
        let req_no_origin = axum::http::Request::builder()
            .method(Method::DELETE)
            .uri(format!("/api/v2/cleanings/{today}"))
            .header("cookie", &cookie_header)
            .header("host", "localhost:8080")
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(
            crate::api::router(state.clone())
                .oneshot(req_no_origin)
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );

        // Cookie write with `sec-fetch-site: same-site` -> 403.
        let req_same_site = axum::http::Request::builder()
            .method(Method::DELETE)
            .uri(format!("/api/v2/cleanings/{today}"))
            .header("cookie", &cookie_header)
            .header("sec-fetch-site", "same-site")
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(
            crate::api::router(state.clone())
                .oneshot(req_same_site)
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );

        // Cookie write with non-UTF-8 Origin -> 403.
        let bad_val = axum::http::HeaderValue::from_bytes(b"http://\xff").unwrap();
        let req_bad_utf8 = axum::http::Request::builder()
            .method(Method::DELETE)
            .uri(format!("/api/v2/cleanings/{today}"))
            .header("cookie", &cookie_header)
            .header("host", "localhost:8080")
            .header(axum::http::header::ORIGIN, bad_val)
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(
            crate::api::router(state.clone())
                .oneshot(req_bad_utf8)
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );

        // Cookie write with HTTP/2 `:authority` in URI (no Host header) + matching uppercase scheme Origin -> 200.
        let req_h2_ok = axum::http::Request::builder()
            .method(Method::DELETE)
            .uri(format!("https://localhost:8080/api/v2/cleanings/{today}"))
            .header("cookie", &cookie_header)
            .header(axum::http::header::ORIGIN, "HTTPS://localhost:8080")
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(
            crate::api::router(state)
                .oneshot(req_h2_ok)
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn faults_span_midnight_split_on_long_gaps_and_day_uses_solar_schedule() {
        let (_folder, state) = test_support::app_state();
        let d1 = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 9, 21).unwrap();
        let ts = |d: NaiveDate, h, m, s| {
            test_support::TIMEZONE
                .from_local_datetime(&d.and_hms_opt(h, m, s).unwrap())
                .unwrap()
                .timestamp()
        };

        // Fault 1 spans midnight (gap = 240s <= 600s); gap of 700s starts Fault 2 on d2.
        for s in [
            fault_sample(ts(d1, 23, 58, 0), Some("IE02")),
            fault_sample(ts(d2, 0, 2, 0), Some("IE02")),
            fault_sample(ts(d2, 0, 13, 40), Some("IE02")), // 700s gap -> separate event
            fault_sample(ts(d2, 0, 15, 0), None),
        ] {
            state.store.insert_sample(s).await.unwrap();
        }

        let (status, faults_body) = get(
            &state,
            "/api/v2/faults?from=2026-09-20&to=2026-09-21",
            Some(TOKEN),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let events: Vec<FaultEvent> = serde_json::from_slice(&faults_body).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].readings, 2);
        assert_eq!(events[1].readings, 1);

        let (status, days_body) = get(
            &state,
            "/api/v2/days?from=2026-09-20&to=2026-09-21",
            Some(TOKEN),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let days: Vec<DaySummary> = serde_json::from_slice(&days_body).unwrap();
        assert_eq!(days[0].fault_events, Some(1));
        assert_eq!(days[1].fault_events, Some(2));

        // Stored solar_schedule takes precedence in GET /api/v2/day.
        let rise = chrono::NaiveTime::from_hms_opt(5, 42, 0).unwrap();
        let set = chrono::NaiveTime::from_hms_opt(18, 17, 0).unwrap();
        state
            .store
            .upsert_solar_schedule(
                state.live_location_id(),
                &[crate::db::SolarDay {
                    date: d1,
                    sunrise: rise,
                    sunset: set,
                }],
            )
            .unwrap();
        let (status, day_body) = get(&state, "/api/v2/day?date=2026-09-20", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let day: Day = serde_json::from_slice(&day_body).unwrap();
        assert_eq!(day.sunrise_at, crate::now::local_moment(test_support::TIMEZONE, d1, rise));
        assert_eq!(day.sunset_at, crate::now::local_moment(test_support::TIMEZONE, d1, set));
    }

    #[tokio::test]
    async fn health_status_version_weather_and_finalised_days_work() {
        let (_folder, state) = test_support::app_state();
        let (_, ver_body) = get(&state, "/api/v2/version", Some(TOKEN)).await;
        let ver: ApiVersion = serde_json::from_slice(&ver_body).unwrap();
        assert!(ver.features.contains(&"savings-summary".to_string()));
        assert_eq!(ver.weather.as_ref().unwrap().state, WeatherIngestState::Waiting);

        let (status, hs_body) = get(&state, "/api/v2/health/status", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let hs: HealthStatus = serde_json::from_slice(&hs_body).unwrap();
        assert_eq!(Some(hs.weather), ver.weather);

        // Finalised weather day is immutable against subsequent upserts.
        let loc_id = state.live_location_id();
        let d1 = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let h_ts = test_support::TIMEZONE
            .from_local_datetime(&d1.and_hms_opt(10, 0, 0).unwrap())
            .unwrap()
            .timestamp();
        let make_hour = |temp| crate::db::WeatherHour {
            valid_at: h_ts,
            fetched_at: h_ts,
            temperature_c: Some(temp),
            apparent_temperature_c: None,
            weather_code: Some(1),
            is_day: Some(true),
            shortwave_radiation_w_m2: Some(600.0),
            direct_radiation_w_m2: None,
            diffuse_radiation_w_m2: None,
            uv_index: None,
            cloud_cover_pct: None,
            cloud_cover_low_pct: None,
            cloud_cover_mid_pct: None,
            cloud_cover_high_pct: None,
            relative_humidity_pct: None,
            dew_point_c: None,
            wind_speed_kmh: None,
            wind_direction_deg: None,
            wind_gusts_kmh: None,
            precipitation_mm: None,
            precipitation_probability_pct: None,
        };
        state.store.upsert_weather_hours(loc_id, &[make_hour(28.0)]).unwrap();
        state.store.mark_weather_day_finalised(loc_id, d1, h_ts + 3600).unwrap();
        state.store.upsert_weather_hours(loc_id, &[make_hour(99.0)]).unwrap();
        let stored = state.store.weather_hours(loc_id, h_ts, h_ts + 1).unwrap();
        assert_eq!(stored[0].temperature_c, Some(28.0));
    }

    #[tokio::test]
    async fn savings_summary_endpoint_computes_caches_and_invalidates_on_mutations() {
        let (_folder, state) = test_support::app_state();
        let d1 = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 11, 10).unwrap();
        SyntheticDay::clear(d1).insert(&state.store).await;
        SyntheticDay::clear(d2).insert(&state.store).await;

        // Without ledger readings, returns null figures.
        let (status, body) = get(&state, "/api/v2/savings/summary", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let empty: SavingsSummary = serde_json::from_slice(&body).unwrap();
        assert_eq!(empty.lifetime_saved_inr, None);
        assert_eq!(empty.effective_rate_inr_per_kwh, None);
        assert_eq!(empty.basis, None);

        // Set tariff cycle_start = 2026-11-01 and insert cycle readings -> invalidates cache immediately.
        let (_, s_body) = get(&state, "/api/v2/settings", Some(TOKEN)).await;
        let cur: SettingsState = serde_json::from_slice(&s_body).unwrap();
        let mut tariff_req = TariffPageSettings {
            provider_name: cur.provider_name.clone(),
            tariff: cur.savings.tariff,
            flat_rate: cur.savings.flat_rate,
            slabs: cur.savings.slabs.clone(),
            cycle_months: 2,
            cycle_start: "2026-11-01".into(),
            banked0: 0.0,
            capacity_kw: Some(3.3),
            cuf: cur.savings.cuf,
            network_rate: cur.savings.network_rate,
            domestic_share: cur.savings.domestic_share,
            gst: cur.savings.gst,
        };
        tariff_req.tariff = TariffKind::Flat;
        tariff_req.flat_rate = 6.5;
        let (status, t_body) = send_json(
            &state,
            Method::PUT,
            "/api/v2/settings/tariff",
            Some(serde_json::to_string(&tariff_req).unwrap()),
            &[("if-match", &format!("\"{}\"", cur.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let after_tariff: SettingsState = serde_json::from_slice(&t_body).unwrap();

        let ledger = LedgerData {
            readings: vec![
                MeterReading { at: "2026-11-01T00:00".into(), imp: 5420.0, exp: 3110.0 },
                MeterReading { at: "2026-11-10T18:00".into(), imp: 5510.0, exp: 3180.0 },
            ],
            closed: vec![],
            draft: None,
        };
        let (status, _) = send_json(
            &state,
            Method::PUT,
            "/api/v2/ledger",
            Some(serde_json::to_string(&ledger).unwrap()),
            &[("if-match", &format!("\"{}\"", after_tariff.etag))],
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        let (status, sum_body) = get(&state, "/api/v2/savings/summary", Some(TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
        let summary: SavingsSummary = serde_json::from_slice(&sum_body).unwrap();
        assert_eq!(summary.basis, Some(SavingsBasis::CurrentCycle));
        assert!(summary.effective_rate_inr_per_kwh.unwrap() > 0.0);
        assert!(summary.lifetime_saved_inr.unwrap() > 0.0);
    }

    #[tokio::test]
    async fn root_favicon_and_manifest_assets_are_served_with_expected_content_types() {
        use tower::ServiceExt;

        let (_folder, state) = test_support::app_state();
        for (path, expected_mime) in [
            ("/favicon.svg", "image/svg+xml"),
            ("/favicon.ico", "image/x-icon"),
            ("/apple-touch-icon.png", "image/png"),
            ("/icon-192.png", "image/png"),
            ("/icon-512.png", "image/png"),
            ("/site.webmanifest", "application/manifest+json"),
        ] {
            let request = axum::http::Request::builder()
                .uri(path)
                .header("x-auth-token", TOKEN)
                .body(axum::body::Body::empty())
                .unwrap();
            let response = crate::api::router(state.clone()).oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK, "{path}");
            let ct = response
                .headers()
                .get(axum::http::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            assert_eq!(ct, expected_mime, "{path}");
        }
    }
