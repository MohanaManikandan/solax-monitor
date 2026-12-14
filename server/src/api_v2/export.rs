use std::fmt::Write as _;

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use chrono::{Duration, NaiveDate};
use serde::Deserialize;

use crate::api::{ApiError, AppState};
use crate::api_v1::{self, DaysQuery};
use crate::{analytics, clock};

use super::count_fault_events_by_day;

const MAX_RAW_EXPORT_DAYS: i64 = 31;

#[derive(Deserialize)]
pub(super) struct ExportQuery {
    date: Option<String>,
    from: Option<String>,
    to: Option<String>,
    format: Option<String>,
    resolution: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    refresh: Option<bool>,
}

pub(super) async fn export_v2_handler(
    State(state): State<AppState>,
    Query(query): Query<ExportQuery>,
) -> Result<Response, ApiError> {
    if let Some(ref format) = query.format {
        if !format.eq_ignore_ascii_case("csv") {
            return Err(ApiError::BadRequest(format!(
                "unsupported export format {format:?}; only \"csv\" is supported"
            )));
        }
    }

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
    let today = clock::today(timezone);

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

                let fault_counts = match count_fault_events_by_day(
                    &state.store,
                    timezone,
                    start,
                    batch_end,
                    &summaries,
                )
                .await
                {
                    Ok(counts) => counts,
                    Err(err) => return Some((Err(err), (None, false, state))),
                };

                let yield_dec = state.registry.daily_yield().decimals as usize;
                let hero_dec = state.registry.hero().decimals as usize;
                let life_dec = state.registry.lifetime_yield().decimals as usize;

                for row in summaries {
                    let fault_events = if row.fault_readings == 0 {
                        0
                    } else if let Ok(date) = NaiveDate::parse_from_str(&row.date, "%Y-%m-%d") {
                        fault_counts.get(&date).copied().unwrap_or(0)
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
                let snapshots = match state.store.history_range(d_from, d_to).await {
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
