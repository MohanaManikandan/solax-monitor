//! SQLite-backed household settings, tariff slabs, meter ledger, and cleaning log.
//!
//! Each Settings section maps to its own normalized table while sharing one
//! optimistic-concurrency `etag` in `settings_meta`. On a fresh database, tables
//! are seeded from `config.toml` and sensible TNEB defaults; thereafter SQLite
//! values take precedence.

use anyhow::Result;
use chrono::{Datelike, NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use rusqlite::{params, Connection, OptionalExtension};
use solax_api::v2::{
    Cleaning, CloseCycleRequest, ClosedCycle, ImpactPageSettings, LedgerData, LedgerDraft,
    LimitSource, LocationPageSettings, MeterReading, SavingsSettings, SettingsState, SiteSettings,
    Slab, SystemPageSettings, TariffKind, TariffPageSettings, ValidationError,
};

use crate::clock;
use crate::config::Config;

pub const CREATE_TABLES: &str = "
CREATE TABLE IF NOT EXISTS settings_meta (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    version    INTEGER NOT NULL DEFAULT 1,
    etag       INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
    id                    INTEGER PRIMARY KEY CHECK (id = 1),
    rating_w              REAL,
    array_kw              REAL,
    limit_source          TEXT CHECK (limit_source IN ('array', 'rating')),
    system_cost           REAL NOT NULL,
    commissioned_on       TEXT,
    snooze_until          TEXT,
    inverter_serial       TEXT,
    max_output_kw         REAL,
    derated_output_kw     REAL,
    poll_interval_seconds INTEGER
);

CREATE TABLE IF NOT EXISTS tariff_settings (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    provider_name  TEXT,
    tariff_type    TEXT NOT NULL CHECK (tariff_type IN ('slabs', 'flat')),
    flat_rate      REAL NOT NULL,
    cycle_months   INTEGER NOT NULL CHECK (cycle_months IN (1, 2)),
    cycle_start    TEXT NOT NULL,
    banked0        REAL NOT NULL,
    capacity_kw    REAL,
    cuf            REAL NOT NULL,
    network_rate   REAL NOT NULL,
    domestic_share REAL NOT NULL,
    gst            REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS tariff_slabs (
    position INTEGER PRIMARY KEY,
    up_to    REAL,
    rate     REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS impact_settings (
    id               INTEGER PRIMARY KEY CHECK (id = 1),
    grid_kg_per_kwh  REAL NOT NULL,
    tree_kg_per_year REAL NOT NULL,
    car_kg_per_km    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS location_settings (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    latitude  REAL,
    longitude REAL
);

CREATE TABLE IF NOT EXISTS cleanings (
    date       TEXT PRIMARY KEY,
    note       TEXT,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS meter_readings (
    at  TEXT PRIMARY KEY,
    imp REAL NOT NULL CHECK (imp >= 0),
    exp REAL NOT NULL CHECK (exp >= 0)
);

CREATE TABLE IF NOT EXISTS closed_cycles (
    start      TEXT PRIMARY KEY,
    end        TEXT NOT NULL,
    days       INTEGER NOT NULL,
    base_at    TEXT NOT NULL,
    imp0       REAL NOT NULL,
    exp0       REAL NOT NULL,
    imp_end    REAL,
    exp_end    REAL,
    banked_in  REAL NOT NULL,
    banked_out REAL NOT NULL,
    solar      REAL NOT NULL,
    used       REAL NOT NULL,
    gross      REAL NOT NULL,
    network    REAL NOT NULL,
    saved      REAL NOT NULL,
    eff        REAL
);

CREATE TABLE IF NOT EXISTS ledger_draft (
    id  INTEGER PRIMARY KEY CHECK (id = 1),
    at  TEXT NOT NULL,
    imp TEXT NOT NULL,
    exp TEXT NOT NULL
);
";

pub enum SettingsError {
    PreconditionFailed(Box<SettingsState>),
    Validation(Vec<ValidationError>),
    NotFound(String),
    Internal(anyhow::Error),
}

impl From<anyhow::Error> for SettingsError {
    fn from(err: anyhow::Error) -> Self {
        Self::Internal(err)
    }
}

impl From<rusqlite::Error> for SettingsError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Internal(err.into())
    }
}

/// Effective runtime configuration resolved from SQLite settings overlaid on `config.toml`.
#[derive(Debug, Clone)]
pub struct EffectiveConfig {
    pub latitude: f64,
    pub longitude: f64,
    pub rating_kw: f64,
    pub max_output_kw: f64,
    pub derated_output_kw: f64,
    pub panel_kwp: Option<f64>,
    pub co2_kg_per_kwh: f64,
    pub commissioned_on: Option<String>,
    pub provider_name: Option<String>,
    pub inverter_serial: String,
    pub poll_interval_seconds: u64,
}

const DEFAULT_SLABS: [(Option<f64>, f64); 8] = [
    (Some(100.0), 0.0),
    (Some(200.0), 2.35),
    (Some(400.0), 4.5),
    (Some(500.0), 6.3),
    (Some(600.0), 8.4),
    (Some(800.0), 9.45),
    (Some(1000.0), 10.5),
    (None, 11.55),
];

fn default_cycle_start(today: NaiveDate) -> String {
    let start_month = ((today.month() - 1) / 2) * 2 + 1;
    format!("{:04}-{:02}-01", today.year(), start_month)
}

/// Add newer optional columns to existing `settings` tables cleanly.
pub fn add_missing_columns(connection: &Connection) -> Result<()> {
    let existing: Vec<String> = {
        let mut stmt = connection.prepare("PRAGMA table_info(closed_cycles)")?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for (name, def) in [("imp_end", "imp_end REAL"), ("exp_end", "exp_end REAL")] {
        if !existing.iter().any(|col| col == name) {
            connection.execute_batch(&format!("ALTER TABLE closed_cycles ADD COLUMN {def};"))?;
        }
    }
    Ok(())
}

/// Seed settings tables on first boot if `settings_meta` is empty.
/// Does zero writes when already initialized (preserving read-only DB support).
pub fn seed_if_empty(connection: &Connection, config: &Config, timezone: Tz) -> Result<()> {
    let initialized: bool = connection.query_row(
        "SELECT COUNT(*) > 0 FROM settings_meta WHERE id = 1",
        [],
        |row| row.get(0),
    )?;
    if initialized {
        return Ok(());
    }

    let now = chrono::Utc::now().timestamp();
    let today = clock::today(timezone);
    let cycle_start = default_cycle_start(today);

    connection.execute(
        "INSERT INTO settings_meta (id, version, etag, updated_at) VALUES (1, 1, 1, ?1)",
        params![now],
    )?;
    connection.execute(
        "INSERT INTO system_settings (
            id, rating_w, array_kw, limit_source, system_cost, commissioned_on, snooze_until,
            inverter_serial, max_output_kw, derated_output_kw, poll_interval_seconds
         ) VALUES (1, NULL, NULL, NULL, 185000.0, ?1, NULL, NULL, NULL, NULL, NULL)",
        params![config.site.commissioned_on],
    )?;
    connection.execute(
        "INSERT INTO tariff_settings (
            id, provider_name, tariff_type, flat_rate, cycle_months, cycle_start,
            banked0, capacity_kw, cuf, network_rate, domestic_share, gst
         ) VALUES (1, ?1, 'slabs', 6.5, 2, ?2, 0.0, NULL, 0.21, 1.6, 0.2, 0.0)",
        params![config.site.provider_name, cycle_start],
    )?;
    for (idx, (up_to, rate)) in DEFAULT_SLABS.iter().enumerate() {
        connection.execute(
            "INSERT INTO tariff_slabs (position, up_to, rate) VALUES (?1, ?2, ?3)",
            params![idx as i64, up_to, rate],
        )?;
    }
    connection.execute(
        "INSERT INTO impact_settings (id, grid_kg_per_kwh, tree_kg_per_year, car_kg_per_km)
         VALUES (1, ?1, 21.0, 0.12)",
        params![config.site.co2_kg_per_kwh],
    )?;
    connection.execute(
        "INSERT INTO location_settings (id, latitude, longitude) VALUES (1, ?1, ?2)",
        params![Some(config.weather.latitude), Some(config.weather.longitude)],
    )?;
    Ok(())
}

/// Resolve effective runtime config from SQLite, falling back to `config.toml`.
pub fn load_effective_config(connection: &Connection, base: &Config) -> Result<EffectiveConfig> {
    let sys: Option<(
        Option<f64>,
        Option<f64>,
        Option<String>,
        Option<String>,
        Option<f64>,
    )> = connection
        .query_row(
            "SELECT rating_w, array_kw, limit_source, commissioned_on, max_output_kw
             FROM system_settings WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?;

    let provider_name: Option<String> = connection
        .query_row(
            "SELECT provider_name FROM tariff_settings WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .optional()?
        .flatten();

    let co2: Option<f64> = connection
        .query_row(
            "SELECT grid_kg_per_kwh FROM impact_settings WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;

    let loc: Option<(Option<f64>, Option<f64>)> = connection
        .query_row(
            "SELECT latitude, longitude FROM location_settings WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;

    let (rating_w, array_kw, limit_source, commissioned_on, max_out) =
        sys.unwrap_or((None, None, None, None, None));

    let rating_kw = rating_w.map(|w| w / 1000.0).unwrap_or(base.inverter.rating_kw);
    let panel_kwp = array_kw.or(base.site.panel_kwp);
    let base_max = max_out.unwrap_or(base.inverter.max_output_kw).max(rating_kw);
    let max_output_kw = match limit_source.as_deref() {
        Some("array") => panel_kwp.unwrap_or(base_max),
        Some("rating") => rating_kw,
        _ => base_max,
    };
    let derated_output_kw = if max_out.is_none()
        && limit_source.is_none()
        && base.inverter.derated_output_kw > 0.0
        && base.inverter.derated_output_kw < max_output_kw
    {
        base.inverter.derated_output_kw
    } else {
        (0.75 * max_output_kw * 1000.0).round() / 1000.0
    };
    let (lat, lon) = loc.unwrap_or((None, None));

    Ok(EffectiveConfig {
        latitude: lat.unwrap_or(base.weather.latitude),
        longitude: lon.unwrap_or(base.weather.longitude),
        rating_kw,
        max_output_kw,
        derated_output_kw,
        panel_kwp,
        co2_kg_per_kwh: co2.unwrap_or(base.site.co2_kg_per_kwh),
        commissioned_on: commissioned_on.or_else(|| base.site.commissioned_on.clone()),
        provider_name: provider_name.or_else(|| base.site.provider_name.clone()),
        inverter_serial: base.inverter.inverter_serial.clone(),
        poll_interval_seconds: base.inverter.poll_interval.as_secs(),
    })
}

fn parse_limit_source(raw: Option<&str>) -> Option<LimitSource> {
    match raw {
        Some("array") => Some(LimitSource::Array),
        Some("rating") => Some(LimitSource::Rating),
        _ => None,
    }
}

fn limit_source_str(src: Option<LimitSource>) -> Option<&'static str> {
    match src {
        Some(LimitSource::Array) => Some("array"),
        Some(LimitSource::Rating) => Some("rating"),
        None => None,
    }
}

fn parse_tariff_kind(raw: &str) -> TariffKind {
    match raw {
        "flat" => TariffKind::Flat,
        _ => TariffKind::Slabs,
    }
}

fn tariff_kind_str(kind: TariffKind) -> &'static str {
    match kind {
        TariffKind::Slabs => "slabs",
        TariffKind::Flat => "flat",
    }
}

pub fn load_cleanings(connection: &Connection) -> Result<Vec<Cleaning>> {
    let mut stmt = connection.prepare("SELECT date, note FROM cleanings ORDER BY date DESC")?;
    let rows = stmt.query_map([], |row| {
        Ok(Cleaning {
            date: row.get(0)?,
            note: row.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn load_ledger(connection: &Connection) -> Result<LedgerData> {
    let mut r_stmt =
        connection.prepare("SELECT at, imp, exp FROM meter_readings ORDER BY at ASC")?;
    let readings = r_stmt
        .query_map([], |row| {
            Ok(MeterReading {
                at: row.get(0)?,
                imp: row.get(1)?,
                exp: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut c_stmt = connection.prepare(
        "SELECT start, end, days, base_at, imp0, exp0, imp_end, exp_end, banked_in, banked_out,
                solar, used, gross, network, saved, eff
         FROM closed_cycles ORDER BY start ASC",
    )?;
    let closed = c_stmt
        .query_map([], |row| {
            Ok(ClosedCycle {
                start: row.get(0)?,
                end: row.get(1)?,
                days: row.get(2)?,
                base_at: row.get(3)?,
                imp0: row.get(4)?,
                exp0: row.get(5)?,
                imp_end: row.get(6)?,
                exp_end: row.get(7)?,
                banked_in: row.get(8)?,
                banked_out: row.get(9)?,
                solar: row.get(10)?,
                used: row.get(11)?,
                gross: row.get(12)?,
                network: row.get(13)?,
                saved: row.get(14)?,
                eff: row.get(15)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let draft = connection
        .query_row(
            "SELECT at, imp, exp FROM ledger_draft WHERE id = 1",
            [],
            |row| {
                Ok(LedgerDraft {
                    at: row.get(0)?,
                    imp: row.get(1)?,
                    exp: row.get(2)?,
                })
            },
        )
        .optional()?;

    Ok(LedgerData {
        readings,
        closed,
        draft,
    })
}

pub fn load_settings_state(connection: &Connection, base: &Config) -> Result<SettingsState> {
    let (version, etag): (u32, u64) = connection.query_row(
        "SELECT version, etag FROM settings_meta WHERE id = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let (rating_w, array_kw, limit_source_raw, system_cost, commissioned, snooze_until, max_output_kw): (
        Option<f64>,
        Option<f64>,
        Option<String>,
        f64,
        Option<String>,
        Option<String>,
        Option<f64>,
    ) = connection.query_row(
        "SELECT rating_w, array_kw, limit_source, system_cost, commissioned_on, snooze_until, max_output_kw
         FROM system_settings WHERE id = 1",
        [],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
            ))
        },
    )?;

    let (
        provider_name,
        tariff_type_raw,
        flat_rate,
        cycle_months,
        cycle_start,
        banked0,
        capacity_kw_opt,
        cuf,
        network_rate,
        domestic_share,
        gst,
    ): (
        Option<String>,
        String,
        f64,
        u8,
        String,
        f64,
        Option<f64>,
        f64,
        f64,
        f64,
        f64,
    ) = connection.query_row(
        "SELECT provider_name, tariff_type, flat_rate, cycle_months, cycle_start, banked0, capacity_kw,
                cuf, network_rate, domestic_share, gst
         FROM tariff_settings WHERE id = 1",
        [],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
                row.get(7)?,
                row.get(8)?,
                row.get(9)?,
                row.get(10)?,
            ))
        },
    )?;

    let mut slab_stmt =
        connection.prepare("SELECT up_to, rate FROM tariff_slabs ORDER BY position ASC")?;
    let slabs = slab_stmt
        .query_map([], |row| {
            Ok(Slab {
                up_to: row.get(0)?,
                rate: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let (grid_kg_per_kwh, tree_kg_per_year, car_kg_per_km): (f64, f64, f64) = connection.query_row(
        "SELECT grid_kg_per_kwh, tree_kg_per_year, car_kg_per_km
         FROM impact_settings WHERE id = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;

    let (lat, lon): (Option<f64>, Option<f64>) = connection.query_row(
        "SELECT latitude, longitude FROM location_settings WHERE id = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let cleanings = load_cleanings(connection)?;
    let latest_cleaned = cleanings.first().map(|c| c.date.clone());
    let ledger = load_ledger(connection)?;

    let fallback_kw = array_kw
        .or(base.site.panel_kwp)
        .unwrap_or(base.inverter.rating_kw);
    let capacity_kw = capacity_kw_opt.unwrap_or(fallback_kw);

    Ok(SettingsState {
        version,
        etag: etag.to_string(),
        site: SiteSettings {
            rating_w,
            array_kw,
            limit_source: parse_limit_source(limit_source_raw.as_deref()),
            commissioned,
            cleaned: latest_cleaned,
            snooze_until,
            lat,
            lon,
        },
        savings: SavingsSettings {
            tariff: parse_tariff_kind(&tariff_type_raw),
            flat_rate,
            slabs,
            cycle_months,
            cycle_start,
            banked0,
            capacity_kw,
            cuf,
            network_rate,
            domestic_share,
            gst,
            system_cost,
            grid_kg_per_kwh,
            tree_kg_per_year,
            car_kg_per_km,
        },
        ledger,
        cleanings,
        provider_name,
        max_output_kw: max_output_kw
            .or_else(|| (!base.inverter.limit_is_the_rating).then_some(base.inverter.max_output_kw)),
    })
}

fn check_etag(connection: &Connection, base: &Config, expected_etag: u64) -> Result<(), SettingsError> {
    let current: u64 = connection.query_row(
        "SELECT etag FROM settings_meta WHERE id = 1",
        [],
        |row| row.get(0),
    )?;
    if current != expected_etag {
        let state = load_settings_state(connection, base)?;
        return Err(SettingsError::PreconditionFailed(Box::new(state)));
    }
    Ok(())
}

fn bump_etag(tx: &Connection) -> rusqlite::Result<()> {
    let now = chrono::Utc::now().timestamp();
    tx.execute(
        "UPDATE settings_meta SET etag = etag + 1, updated_at = ?1 WHERE id = 1",
        params![now],
    )?;
    Ok(())
}

// ---- Validation helpers --------------------------------------------------

fn check_range(errors: &mut Vec<ValidationError>, field: &str, value: f64, low: f64, high: f64, label: &str) {
    if !value.is_finite() || value < low || value > high {
        errors.push(ValidationError {
            field: field.into(),
            message: format!("{label} must be a number between {low} and {high}."),
        });
    }
}

fn check_date(
    errors: &mut Vec<ValidationError>,
    field: &str,
    value: &str,
    max_date: Option<NaiveDate>,
) {
    let Ok(parsed) = NaiveDate::parse_from_str(value, "%Y-%m-%d") else {
        errors.push(ValidationError {
            field: field.into(),
            message: "Must be a valid YYYY-MM-DD date.".into(),
        });
        return;
    };
    if value.len() != 10 {
        errors.push(ValidationError {
            field: field.into(),
            message: "Must be a valid YYYY-MM-DD date.".into(),
        });
        return;
    }
    if let Some(today) = max_date {
        if parsed > today {
            errors.push(ValidationError {
                field: field.into(),
                message: "That date has not come yet.".into(),
            });
        }
    }
}

fn check_coords(errors: &mut Vec<ValidationError>, lat: Option<f64>, lon: Option<f64>) {
    match (lat, lon) {
        (Some(la), Some(lo)) => {
            check_range(errors, "lat", la, -90.0, 90.0, "Latitude");
            check_range(errors, "lon", lo, -180.0, 180.0, "Longitude");
        }
        (None, None) => {}
        (Some(_), None) => errors.push(ValidationError {
            field: "lon".into(),
            message: "Longitude is required when latitude is set.".into(),
        }),
        (None, Some(_)) => errors.push(ValidationError {
            field: "lat".into(),
            message: "Latitude is required when longitude is set.".into(),
        }),
    }
}

fn check_slabs(errors: &mut Vec<ValidationError>, slabs: &[Slab]) {
    if slabs.is_empty() || slabs.len() > 12 {
        errors.push(ValidationError {
            field: "slabs".into(),
            message: "Must have between 1 and 12 slabs.".into(),
        });
        return;
    }
    let mut previous = 0.0;
    for (idx, slab) in slabs.iter().enumerate() {
        let field = format!("slab{idx}");
        if !slab.rate.is_finite() || slab.rate < 0.0 || slab.rate > 1000.0 {
            errors.push(ValidationError {
                field: field.clone(),
                message: format!("Slab {} needs a rate between 0 and 1,000.", idx + 1),
            });
        }
        if idx == slabs.len() - 1 {
            if slab.up_to.is_some() {
                errors.push(ValidationError {
                    field,
                    message: "The last slab must not have an upper bound.".into(),
                });
            }
        } else {
            match slab.up_to {
                Some(up_to) if up_to.is_finite() && up_to > previous && up_to <= 1e7 => {
                    previous = up_to;
                }
                _ => errors.push(ValidationError {
                    field,
                    message: format!("Slab {} has to end above the one before it.", idx + 1),
                }),
            }
        }
    }
}

fn check_system_common(
    errors: &mut Vec<ValidationError>,
    rating_w: Option<f64>,
    array_kw: Option<f64>,
    commissioned: Option<&str>,
    cleaned: Option<&str>,
    snooze_until: Option<&str>,
    today: NaiveDate,
) {
    if let Some(v) = rating_w {
        check_range(errors, "ratingW", v, 1.0, 1e6, "Inverter rating");
    }
    if let Some(v) = array_kw {
        check_range(errors, "arrayKw", v, 0.1, 10_000.0, "Array size");
    }
    if let Some(d) = commissioned {
        check_date(errors, "commissioned", d, Some(today));
    }
    if let Some(d) = cleaned {
        check_date(errors, "cleaned", d, Some(today));
    }
    if let Some(d) = snooze_until {
        check_date(errors, "snoozeUntil", d, None);
    }
}

#[allow(clippy::too_many_arguments)]
fn check_tariff_common(
    errors: &mut Vec<ValidationError>,
    tariff: TariffKind,
    flat_rate: f64,
    slabs: &[Slab],
    cycle_months: u8,
    cycle_start: &str,
    banked0: f64,
    capacity_kw: Option<f64>,
    cuf: f64,
    network_rate: f64,
    domestic_share: f64,
    gst: f64,
) {
    check_range(errors, "flatRate", flat_rate, 0.0, 1000.0, "Flat rate");
    if cycle_months != 1 && cycle_months != 2 {
        errors.push(ValidationError {
            field: "cycleMonths".into(),
            message: "Billing cycle length must be 1 or 2 months.".into(),
        });
    }
    check_date(errors, "cycleStart", cycle_start, None);
    check_range(errors, "banked0", banked0, 0.0, 1e7, "Banked units");
    if let Some(v) = capacity_kw {
        check_range(errors, "capacityKw", v, 0.1, 10_000.0, "Plant capacity");
    }
    check_range(errors, "cuf", cuf, 0.01, 1.0, "CUF");
    check_range(errors, "networkRate", network_rate, 0.0, 1000.0, "Network charge rate");
    check_range(errors, "domesticShare", domestic_share, 0.0, 1.0, "Domestic share");
    check_range(errors, "gst", gst, 0.0, 1.0, "GST");
    if tariff == TariffKind::Slabs {
        check_slabs(errors, slabs);
    }
}

fn check_impact_common(
    errors: &mut Vec<ValidationError>,
    grid_kg_per_kwh: f64,
    tree_kg_per_year: f64,
    car_kg_per_km: f64,
) {
    check_range(errors, "gridKgPerKwh", grid_kg_per_kwh, 0.001, 10.0, "Grid emissions");
    check_range(errors, "treeKgPerYear", tree_kg_per_year, 0.1, 10_000.0, "Tree absorption");
    check_range(errors, "carKgPerKm", car_kg_per_km, 0.001, 10.0, "Car emissions");
}

fn check_finite(errors: &mut Vec<ValidationError>, field: &str, value: f64, label: &str) {
    if !value.is_finite() {
        errors.push(ValidationError {
            field: field.into(),
            message: format!("{label} must be a finite number."),
        });
    }
}

fn check_closed_cycle(errors: &mut Vec<ValidationError>, cycle: &ClosedCycle) {
    let before = errors.len();
    check_date(errors, "closed.start", &cycle.start, None);
    check_date(errors, "closed.end", &cycle.end, None);
    if errors.len() == before && cycle.start > cycle.end {
        errors.push(ValidationError {
            field: "closed.end".into(),
            message: "Closed cycle end date cannot be before start date.".into(),
        });
    }
    if cycle.days < 0 {
        errors.push(ValidationError {
            field: "closed.days".into(),
            message: "Closed cycle days cannot be negative.".into(),
        });
    }
    if !validate_stamp(&cycle.base_at) {
        errors.push(ValidationError {
            field: "closed.baseAt".into(),
            message: "Closed cycle baseAt must be YYYY-MM-DDTHH:MM.".into(),
        });
    }
    check_range(errors, "closed.imp0", cycle.imp0, 0.0, 1e9, "Initial import");
    check_range(errors, "closed.exp0", cycle.exp0, 0.0, 1e9, "Initial export");
    if let Some(imp_end) = cycle.imp_end {
        check_range(errors, "closed.impEnd", imp_end, 0.0, 1e9, "Final import");
    }
    if let Some(exp_end) = cycle.exp_end {
        check_range(errors, "closed.expEnd", exp_end, 0.0, 1e9, "Final export");
    }
    check_range(errors, "closed.bankedIn", cycle.banked_in, 0.0, 1e7, "Banked in");
    check_range(errors, "closed.bankedOut", cycle.banked_out, 0.0, 1e7, "Banked out");
    check_range(errors, "closed.solar", cycle.solar, 0.0, 1e8, "Cycle solar");
    check_range(errors, "closed.network", cycle.network, 0.0, 1e8, "Network charge");
    check_finite(errors, "closed.used", cycle.used, "Cycle usage");
    check_finite(errors, "closed.gross", cycle.gross, "Gross savings");
    check_finite(errors, "closed.saved", cycle.saved, "Net savings");
    if let Some(eff) = cycle.eff {
        check_finite(errors, "closed.eff", eff, "Effective rate");
    }
}

pub fn validate_site_settings(site: &SiteSettings, today: NaiveDate) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    check_system_common(
        &mut errors,
        site.rating_w,
        site.array_kw,
        site.commissioned.as_deref(),
        site.cleaned.as_deref(),
        site.snooze_until.as_deref(),
        today,
    );
    check_coords(&mut errors, site.lat, site.lon);
    errors
}

pub fn validate_savings_settings(s: &SavingsSettings) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    check_tariff_common(
        &mut errors,
        s.tariff,
        s.flat_rate,
        &s.slabs,
        s.cycle_months,
        &s.cycle_start,
        s.banked0,
        Some(s.capacity_kw),
        s.cuf,
        s.network_rate,
        s.domestic_share,
        s.gst,
    );
    check_range(&mut errors, "systemCost", s.system_cost, 1.0, 1e9, "System cost");
    check_impact_common(&mut errors, s.grid_kg_per_kwh, s.tree_kg_per_year, s.car_kg_per_km);
    errors
}

fn validate_system_page(
    s: &SystemPageSettings,
    base: &Config,
    today: NaiveDate,
) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    check_system_common(
        &mut errors,
        s.rating_w,
        s.array_kw,
        s.commissioned.as_deref(),
        s.cleaned.as_deref(),
        s.snooze_until.as_deref(),
        today,
    );
    if let Some(v) = s.max_output_kw {
        check_range(&mut errors, "maxOutputKw", v, 0.001, 1000.0, "Max output");
        let eff_rating_kw = s.rating_w.map(|w| w / 1000.0).unwrap_or(base.inverter.rating_kw);
        if v.is_finite() && v < eff_rating_kw {
            errors.push(ValidationError {
                field: "maxOutputKw".into(),
                message: format!(
                    "Max output ({v:.2} kW) cannot be below inverter rating ({eff_rating_kw:.2} kW)."
                ),
            });
        }
    }
    check_range(&mut errors, "systemCost", s.system_cost, 1.0, 1e9, "System cost");
    errors
}

fn validate_tariff_page(t: &TariffPageSettings) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    if let Some(ref p) = t.provider_name {
        if p.trim().is_empty() {
            errors.push(ValidationError {
                field: "providerName".into(),
                message: "Provider name cannot be blank.".into(),
            });
        }
    }
    check_tariff_common(
        &mut errors,
        t.tariff,
        t.flat_rate,
        &t.slabs,
        t.cycle_months,
        &t.cycle_start,
        t.banked0,
        t.capacity_kw,
        t.cuf,
        t.network_rate,
        t.domestic_share,
        t.gst,
    );
    errors
}

fn validate_impact_page(i: &ImpactPageSettings) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    check_impact_common(&mut errors, i.grid_kg_per_kwh, i.tree_kg_per_year, i.car_kg_per_km);
    errors
}

fn validate_stamp(at: &str) -> bool {
    at.len() == 16 && NaiveDateTime::parse_from_str(at, "%Y-%m-%dT%H:%M").is_ok()
}

fn check_reading_shape(reading: &MeterReading) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    if !validate_stamp(&reading.at) {
        errors.push(ValidationError {
            field: "at".into(),
            message: "Enter the date and time as YYYY-MM-DDTHH:MM.".into(),
        });
    }
    if !reading.imp.is_finite() || reading.imp < 0.0 {
        errors.push(ValidationError {
            field: "imp".into(),
            message: "Import must be a non-negative number.".into(),
        });
    }
    if !reading.exp.is_finite() || reading.exp < 0.0 {
        errors.push(ValidationError {
            field: "exp".into(),
            message: "Export must be a non-negative number.".into(),
        });
    }
    errors
}

fn check_reading_against_neighbours(
    existing: &[MeterReading],
    reading: &MeterReading,
) -> Vec<ValidationError> {
    let mut errors = check_reading_shape(reading);
    if !errors.is_empty() {
        return errors;
    }
    if existing.iter().any(|item| item.at == reading.at) {
        errors.push(ValidationError {
            field: "at".into(),
            message: "There is already a reading at that time.".into(),
        });
        return errors;
    }
    let pos = existing.partition_point(|item| item.at < reading.at);
    if pos > 0 {
        let before = &existing[pos - 1];
        if reading.imp < before.imp {
            errors.push(ValidationError {
                field: "imp".into(),
                message: format!(
                    "Import cannot be lower than the earlier reading ({:.2}).",
                    before.imp
                ),
            });
        }
        if reading.exp < before.exp {
            errors.push(ValidationError {
                field: "exp".into(),
                message: format!(
                    "Export cannot be lower than the earlier reading ({:.2}).",
                    before.exp
                ),
            });
        }
    }
    if pos < existing.len() {
        let after = &existing[pos];
        if reading.imp > after.imp {
            errors.push(ValidationError {
                field: "imp".into(),
                message: format!(
                    "Import cannot be higher than the later reading ({:.2}).",
                    after.imp
                ),
            });
        }
        if reading.exp > after.exp {
            errors.push(ValidationError {
                field: "exp".into(),
                message: format!(
                    "Export cannot be higher than the later reading ({:.2}).",
                    after.exp
                ),
            });
        }
    }
    errors
}

fn seed_cleaning_if_given(tx: &Connection, cleaned: Option<&str>) -> rusqlite::Result<()> {
    if let Some(date) = cleaned {
        let now = chrono::Utc::now().timestamp();
        tx.execute(
            "INSERT INTO cleanings (date, note, created_at) VALUES (?1, NULL, ?2)
             ON CONFLICT(date) DO NOTHING",
            params![date, now],
        )?;
    }
    Ok(())
}

// ---- Transactional updates -----------------------------------------------

#[derive(Debug)]
pub struct SettingsCommit {
    pub state: SettingsState,
    pub effective: EffectiveConfig,
    pub next_base: Option<std::sync::Arc<Config>>,
    pub rendered_config: Option<String>,
}

fn finish_settings_tx(
    tx: rusqlite::Transaction<'_>,
    config_sync: Option<(&std::path::Path, &crate::config::ConfigPatch)>,
) -> Result<(Option<std::sync::Arc<Config>>, Option<String>), SettingsError> {
    let (next_base, rendered) = match config_sync {
        Some((path, patch)) => {
            let (parsed, text) = crate::config::render_overrides(path, patch)
                .map_err(SettingsError::Internal)?;
            (Some(std::sync::Arc::new(parsed)), Some(text))
        }
        None => (None, None),
    };
    bump_etag(&tx)?;
    tx.commit()?;
    Ok((next_base, rendered))
}

fn load_committed(
    connection: &Connection,
    base: &Config,
    next_base: Option<std::sync::Arc<Config>>,
    rendered_config: Option<String>,
) -> Result<SettingsCommit, SettingsError> {
    let effective_base = next_base.as_deref().unwrap_or(base);
    Ok(SettingsCommit {
        state: load_settings_state(connection, effective_base)?,
        effective: load_effective_config(connection, effective_base)?,
        next_base,
        rendered_config,
    })
}

pub fn update_site(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    site: SiteSettings,
    today: NaiveDate,
    config_sync: Option<(&std::path::Path, &crate::config::ConfigPatch)>,
) -> Result<SettingsCommit, SettingsError> {
    let errors = validate_site_settings(&site, today);
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;

    tx.execute(
        "UPDATE system_settings
         SET rating_w = ?1, array_kw = ?2, limit_source = ?3,
             commissioned_on = ?4, snooze_until = ?5
         WHERE id = 1",
        params![
            site.rating_w,
            site.array_kw,
            limit_source_str(site.limit_source),
            site.commissioned,
            site.snooze_until,
        ],
    )?;
    tx.execute(
        "UPDATE location_settings SET latitude = ?1, longitude = ?2 WHERE id = 1",
        params![site.lat, site.lon],
    )?;
    seed_cleaning_if_given(&tx, site.cleaned.as_deref())?;
    let (next_base, rendered) = finish_settings_tx(tx, config_sync)?;
    load_committed(connection, base, next_base, rendered)
}

pub fn update_savings(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    savings: SavingsSettings,
    config_sync: Option<(&std::path::Path, &crate::config::ConfigPatch)>,
) -> Result<SettingsCommit, SettingsError> {
    let errors = validate_savings_settings(&savings);
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;

    let array_kw: Option<f64> = tx.query_row(
        "SELECT array_kw FROM system_settings WHERE id = 1",
        [],
        |row| row.get(0),
    )?;
    let fallback_kw = array_kw
        .or(base.site.panel_kwp)
        .unwrap_or(base.inverter.rating_kw);
    // Share `system_settings.array_kw` when `capacityKw` matches it; store an
    // explicit override otherwise (e.g. TNEB-sanctioned 3 kW vs 3.65 kWp array).
    let stored_capacity = if (savings.capacity_kw - fallback_kw).abs() < 1e-6 {
        None
    } else {
        Some(savings.capacity_kw)
    };

    tx.execute(
        "UPDATE tariff_settings
         SET tariff_type = ?1, flat_rate = ?2, cycle_months = ?3, cycle_start = ?4,
             banked0 = ?5, capacity_kw = ?6, cuf = ?7, network_rate = ?8,
             domestic_share = ?9, gst = ?10
         WHERE id = 1",
        params![
            tariff_kind_str(savings.tariff),
            savings.flat_rate,
            savings.cycle_months,
            savings.cycle_start,
            savings.banked0,
            stored_capacity,
            savings.cuf,
            savings.network_rate,
            savings.domestic_share,
            savings.gst,
        ],
    )?;
    if savings.tariff == TariffKind::Slabs {
        tx.execute("DELETE FROM tariff_slabs", [])?;
        for (idx, slab) in savings.slabs.iter().enumerate() {
            tx.execute(
                "INSERT INTO tariff_slabs (position, up_to, rate) VALUES (?1, ?2, ?3)",
                params![idx as i64, slab.up_to, slab.rate],
            )?;
        }
    }
    tx.execute(
        "UPDATE system_settings SET system_cost = ?1 WHERE id = 1",
        params![savings.system_cost],
    )?;
    tx.execute(
        "UPDATE impact_settings
         SET grid_kg_per_kwh = ?1, tree_kg_per_year = ?2, car_kg_per_km = ?3
         WHERE id = 1",
        params![
            savings.grid_kg_per_kwh,
            savings.tree_kg_per_year,
            savings.car_kg_per_km,
        ],
    )?;
    let (next_base, rendered) = finish_settings_tx(tx, config_sync)?;
    load_committed(connection, base, next_base, rendered)
}

pub fn update_system_page(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    page: SystemPageSettings,
    today: NaiveDate,
    config_sync: Option<(&std::path::Path, &crate::config::ConfigPatch)>,
) -> Result<SettingsCommit, SettingsError> {
    let errors = validate_system_page(&page, base, today);
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;

    tx.execute(
        "UPDATE system_settings
         SET rating_w = ?1, array_kw = ?2, limit_source = ?3, system_cost = ?4,
             commissioned_on = ?5, snooze_until = ?6, max_output_kw = ?7
         WHERE id = 1",
        params![
            page.rating_w,
            page.array_kw,
            limit_source_str(page.limit_source),
            page.system_cost,
            page.commissioned,
            page.snooze_until,
            page.max_output_kw,
        ],
    )?;
    seed_cleaning_if_given(&tx, page.cleaned.as_deref())?;
    let (next_base, rendered) = finish_settings_tx(tx, config_sync)?;
    load_committed(connection, base, next_base, rendered)
}

pub fn update_tariff_page(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    page: TariffPageSettings,
    config_sync: Option<(&std::path::Path, &crate::config::ConfigPatch)>,
) -> Result<SettingsCommit, SettingsError> {
    let errors = validate_tariff_page(&page);
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;

    tx.execute(
        "UPDATE tariff_settings
         SET provider_name = ?1,
             tariff_type = ?2, flat_rate = ?3, cycle_months = ?4, cycle_start = ?5,
             banked0 = ?6, capacity_kw = ?7, cuf = ?8, network_rate = ?9,
             domestic_share = ?10, gst = ?11
         WHERE id = 1",
        params![
            page.provider_name.map(|s| s.trim().to_string()),
            tariff_kind_str(page.tariff),
            page.flat_rate,
            page.cycle_months,
            page.cycle_start,
            page.banked0,
            page.capacity_kw,
            page.cuf,
            page.network_rate,
            page.domestic_share,
            page.gst,
        ],
    )?;
    if page.tariff == TariffKind::Slabs {
        tx.execute("DELETE FROM tariff_slabs", [])?;
        for (idx, slab) in page.slabs.iter().enumerate() {
            tx.execute(
                "INSERT INTO tariff_slabs (position, up_to, rate) VALUES (?1, ?2, ?3)",
                params![idx as i64, slab.up_to, slab.rate],
            )?;
        }
    }
    let (next_base, rendered) = finish_settings_tx(tx, config_sync)?;
    load_committed(connection, base, next_base, rendered)
}

pub fn update_impact_page(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    page: ImpactPageSettings,
    config_sync: Option<(&std::path::Path, &crate::config::ConfigPatch)>,
) -> Result<SettingsCommit, SettingsError> {
    let errors = validate_impact_page(&page);
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;

    tx.execute(
        "UPDATE impact_settings
         SET grid_kg_per_kwh = ?1, tree_kg_per_year = ?2, car_kg_per_km = ?3
         WHERE id = 1",
        params![page.grid_kg_per_kwh, page.tree_kg_per_year, page.car_kg_per_km],
    )?;
    let (next_base, rendered) = finish_settings_tx(tx, config_sync)?;
    load_committed(connection, base, next_base, rendered)
}

pub fn update_location_page(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    page: LocationPageSettings,
    config_sync: Option<(&std::path::Path, &crate::config::ConfigPatch)>,
) -> Result<SettingsCommit, SettingsError> {
    let mut errors = Vec::new();
    check_coords(&mut errors, page.lat, page.lon);
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;

    tx.execute(
        "UPDATE location_settings SET latitude = ?1, longitude = ?2 WHERE id = 1",
        params![page.lat, page.lon],
    )?;
    let (next_base, rendered) = finish_settings_tx(tx, config_sync)?;
    load_committed(connection, base, next_base, rendered)
}

pub fn replace_ledger(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    ledger: LedgerData,
) -> Result<SettingsState, SettingsError> {
    let mut sorted = ledger.readings.clone();
    sorted.sort_by(|a, b| a.at.cmp(&b.at));
    let mut errors = Vec::new();
    let mut acc: Vec<MeterReading> = Vec::with_capacity(sorted.len());
    for r in &sorted {
        let mut errs = check_reading_against_neighbours(&acc, r);
        if !errs.is_empty() {
            errors.append(&mut errs);
            break;
        }
        acc.push(r.clone());
    }
    let mut cycle_starts = std::collections::HashSet::new();
    for cycle in &ledger.closed {
        if !cycle_starts.insert(cycle.start.as_str()) {
            errors.push(ValidationError {
                field: "closed.start".into(),
                message: format!("Duplicate closed cycle start date {}.", cycle.start),
            });
        }
        check_closed_cycle(&mut errors, cycle);
    }
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }

    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;
    tx.execute("DELETE FROM meter_readings", [])?;
    for r in &sorted {
        tx.execute(
            "INSERT INTO meter_readings (at, imp, exp) VALUES (?1, ?2, ?3)",
            params![r.at, r.imp, r.exp],
        )?;
    }
    tx.execute("DELETE FROM closed_cycles", [])?;
    for c in &ledger.closed {
        tx.execute(
            "INSERT INTO closed_cycles (
                start, end, days, base_at, imp0, exp0, imp_end, exp_end, banked_in, banked_out,
                solar, used, gross, network, saved, eff
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                c.start, c.end, c.days, c.base_at, c.imp0, c.exp0, c.imp_end, c.exp_end, c.banked_in, c.banked_out,
                c.solar, c.used, c.gross, c.network, c.saved, c.eff
            ],
        )?;
    }
    tx.execute("DELETE FROM ledger_draft", [])?;
    if let Some(d) = &ledger.draft {
        tx.execute(
            "INSERT INTO ledger_draft (id, at, imp, exp) VALUES (1, ?1, ?2, ?3)",
            params![d.at, d.imp, d.exp],
        )?;
    }
    bump_etag(&tx)?;
    tx.commit()?;
    Ok(load_settings_state(connection, base)?)
}

pub fn add_reading(
    connection: &mut Connection,
    reading: MeterReading,
) -> Result<LedgerData, SettingsError> {
    let tx = connection.transaction()?;
    let current = load_ledger(&tx)?;
    let errors = check_reading_against_neighbours(&current.readings, &reading);
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    tx.execute(
        "INSERT INTO meter_readings (at, imp, exp) VALUES (?1, ?2, ?3)",
        params![reading.at, reading.imp, reading.exp],
    )?;
    bump_etag(&tx)?;
    tx.commit()?;
    Ok(load_ledger(connection)?)
}

pub fn delete_reading(connection: &mut Connection, at: &str) -> Result<LedgerData, SettingsError> {
    let tx = connection.transaction()?;
    let deleted = tx.execute("DELETE FROM meter_readings WHERE at = ?1", params![at])?;
    if deleted == 0 {
        return Err(SettingsError::NotFound(format!(
            "no meter reading at {at:?}"
        )));
    }
    bump_etag(&tx)?;
    tx.commit()?;
    Ok(load_ledger(connection)?)
}

pub fn close_cycle(
    connection: &mut Connection,
    base: &Config,
    expected_etag: u64,
    req: CloseCycleRequest,
) -> Result<SettingsState, SettingsError> {
    let tx = connection.transaction()?;
    check_etag(&tx, base, expected_etag)?;
    let current = load_ledger(&tx)?;

    let mut errors = Vec::new();
    check_closed_cycle(&mut errors, &req.closed);
    if current.closed.iter().any(|c| c.start == req.closed.start) {
        errors.push(ValidationError {
            field: "closed.start".into(),
            message: format!("A closed cycle starting on {} already exists.", req.closed.start),
        });
    }
    if let Some(ref start) = req.next_cycle_start {
        check_date(&mut errors, "nextCycleStart", start, None);
    }
    if let Some(banked) = req.next_banked0 {
        check_range(&mut errors, "nextBanked0", banked, 0.0, 1e7, "Next banked units");
    }

    let mut readings = current.readings;
    let final_errs = check_reading_against_neighbours(&readings, &req.final_reading);
    let final_ok = final_errs.is_empty();
    errors.extend(final_errs);
    if let Some(ref next_reading) = req.next {
        if final_ok {
            readings.push(req.final_reading.clone());
            readings.sort_by(|a, b| a.at.cmp(&b.at));
        }
        let next_errs = check_reading_against_neighbours(&readings, next_reading);
        errors.extend(next_errs);
    }
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }

    tx.execute(
        "INSERT INTO meter_readings (at, imp, exp) VALUES (?1, ?2, ?3)",
        params![req.final_reading.at, req.final_reading.imp, req.final_reading.exp],
    )?;
    if let Some(ref next_reading) = req.next {
        tx.execute(
            "INSERT INTO meter_readings (at, imp, exp) VALUES (?1, ?2, ?3)",
            params![next_reading.at, next_reading.imp, next_reading.exp],
        )?;
    }
    let c = &req.closed;
    let imp_end = c.imp_end.or(Some(req.final_reading.imp));
    let exp_end = c.exp_end.or(Some(req.final_reading.exp));
    tx.execute(
        "INSERT INTO closed_cycles (
            start, end, days, base_at, imp0, exp0, imp_end, exp_end, banked_in, banked_out,
            solar, used, gross, network, saved, eff
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            c.start, c.end, c.days, c.base_at, c.imp0, c.exp0, imp_end, exp_end, c.banked_in, c.banked_out,
            c.solar, c.used, c.gross, c.network, c.saved, c.eff
        ],
    )?;
    tx.execute("DELETE FROM ledger_draft", [])?;

    if req.next_cycle_start.is_some() || req.next_banked0.is_some() {
        tx.execute(
            "UPDATE tariff_settings
             SET cycle_start = COALESCE(?1, cycle_start),
                 banked0 = COALESCE(?2, banked0)
             WHERE id = 1",
            params![req.next_cycle_start, req.next_banked0],
        )?;
    }

    bump_etag(&tx)?;
    tx.commit()?;
    Ok(load_settings_state(connection, base)?)
}

pub fn upsert_cleaning(
    connection: &mut Connection,
    cleaning: Cleaning,
    today: NaiveDate,
) -> Result<Vec<Cleaning>, SettingsError> {
    let mut errors = Vec::new();
    check_date(&mut errors, "date", &cleaning.date, Some(today));
    if !errors.is_empty() {
        return Err(SettingsError::Validation(errors));
    }
    let now = chrono::Utc::now().timestamp();
    let tx = connection.transaction()?;
    tx.execute(
        "INSERT INTO cleanings (date, note, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(date) DO UPDATE SET note = excluded.note",
        params![cleaning.date, cleaning.note, now],
    )?;
    bump_etag(&tx)?;
    tx.commit()?;
    Ok(load_cleanings(connection)?)
}

pub fn delete_cleaning(connection: &mut Connection, date: &str) -> Result<Vec<Cleaning>, SettingsError> {
    let tx = connection.transaction()?;
    let deleted = tx.execute("DELETE FROM cleanings WHERE date = ?1", params![date])?;
    if deleted == 0 {
        return Err(SettingsError::NotFound(format!(
            "no cleaning entry on {date:?}"
        )));
    }
    bump_etag(&tx)?;
    tx.commit()?;
    Ok(load_cleanings(connection)?)
}
