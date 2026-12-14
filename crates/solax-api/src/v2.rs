//! API v2 wire types. These extend the v1 types (which remain unchanged) and
//! export TypeScript bindings into `bindings/v2/`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{Day as V1Day, DaySummary as V1DaySummary, Metric, Now as V1Now, Roles, Site as V1Site, WeatherHour};

/// Discovery response from `GET /api/v2/version`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct ApiVersion {
    pub api: u32,
    pub build: String,
    pub features: Vec<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub weather: Option<WeatherStatus>,
}

/// Weather ingestion scheduler state for `WeatherStatus`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "v2/")]
pub enum WeatherIngestState {
    IdleNight,
    Waiting,
    Ok,
    Error,
}

/// Weather ingestion observability exposed on `/api/v2/version` and `/api/v2/health/status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct WeatherStatus {
    #[ts(type = "number | null")]
    pub last_pull_at: Option<i64>,
    #[ts(type = "number | null")]
    pub next_pull_at: Option<i64>,
    pub state: WeatherIngestState,
}

/// Response from `GET /api/v2/health/status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct HealthStatus {
    pub weather: WeatherStatus,
}

/// How far back the readings history goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct HistorySpan {
    /// Local date (YYYY-MM-DD) of the earliest stored reading, if any.
    pub since: Option<String>,
    #[ts(type = "number")]
    pub readings: u64,
}

/// Site facts for v2, extending v1 `Site` with location, commissioning, provider
/// and history span.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct Site {
    #[serde(flatten)]
    pub v1: V1Site,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub latitude: Option<f64>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub longitude: Option<f64>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub commissioned_on: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub provider_name: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<HistorySpan>,
}

/// Everything a v2 screen needs to know before showing data.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct Registry {
    pub roles: Roles,
    pub metrics: Vec<Metric>,
    pub site: Site,
}

/// Present state for v2, extending v1 `Now` with `history`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct Now {
    #[serde(flatten)]
    pub v1: V1Now,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<HistorySpan>,
}

/// One local day of readings for v2, extending v1 `Day` with sun times.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct Day {
    #[serde(flatten)]
    pub v1: V1Day,
    #[serde(default)]
    #[ts(type = "number | null", optional)]
    pub sunrise_at: Option<i64>,
    #[serde(default)]
    #[ts(type = "number | null", optional)]
    pub sunset_at: Option<i64>,
}

/// One local day's summary for v2, extending v1 `DaySummary` with `fault_events`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct DaySummary {
    #[serde(flatten)]
    pub v1: V1DaySummary,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fault_events: Option<u32>,
}

/// One day of hourly weather in a range or forecast response.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct WeatherDay {
    pub date: String,
    pub hours: Vec<WeatherHour>,
    pub missing: bool,
}

/// Response from `GET /api/v2/weather/days`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct WeatherDaysResponse {
    pub days: Vec<WeatherDay>,
}

/// Response from `GET /api/v2/forecast`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct ForecastResponse {
    #[ts(type = "number | null")]
    pub fetched_at: Option<i64>,
    pub days: Vec<WeatherDay>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "v2/")]
pub enum FaultSeverity {
    Info,
    Warning,
    Error,
}

/// Grouped fault event from `GET /api/v2/faults`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct FaultEvent {
    #[ts(type = "number")]
    pub started_at: i64,
    #[ts(type = "number | null")]
    pub ended_at: Option<i64>,
    pub code: String,
    pub label: String,
    pub severity: FaultSeverity,
    pub readings: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "v2/")]
pub enum LimitSource {
    Array,
    Rating,
}

/// Household/site overrides stored on the server (`AppSettings` minus local-only
/// `theme` and `hour24`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct SiteSettings {
    #[serde(default)]
    pub rating_w: Option<f64>,
    #[serde(default)]
    pub array_kw: Option<f64>,
    #[serde(default)]
    pub limit_source: Option<LimitSource>,
    #[serde(default)]
    pub commissioned: Option<String>,
    /// Latest cleaning date; when supplied on `PUT /settings/site` it seeds
    /// the cleanings log if not already recorded.
    #[serde(default)]
    pub cleaned: Option<String>,
    #[serde(default)]
    pub snooze_until: Option<String>,
    #[serde(default)]
    pub lat: Option<f64>,
    #[serde(default)]
    pub lon: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "v2/")]
pub enum TariffKind {
    Slabs,
    Flat,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct Slab {
    pub up_to: Option<f64>,
    pub rate: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct SavingsSettings {
    pub tariff: TariffKind,
    pub flat_rate: f64,
    pub slabs: Vec<Slab>,
    pub cycle_months: u8,
    pub cycle_start: String,
    pub banked0: f64,
    pub capacity_kw: f64,
    pub cuf: f64,
    pub network_rate: f64,
    pub domestic_share: f64,
    pub gst: f64,
    pub system_cost: f64,
    pub grid_kg_per_kwh: f64,
    pub tree_kg_per_year: f64,
    pub car_kg_per_km: f64,
}

/// Per-page payload for `PUT /api/v2/settings/system`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct SystemPageSettings {
    #[serde(default)]
    pub rating_w: Option<f64>,
    #[serde(default)]
    pub array_kw: Option<f64>,
    #[serde(default)]
    pub limit_source: Option<LimitSource>,
    pub system_cost: f64,
    #[serde(default)]
    pub commissioned: Option<String>,
    #[serde(default)]
    pub cleaned: Option<String>,
    #[serde(default)]
    pub snooze_until: Option<String>,
    #[serde(default)]
    pub max_output_kw: Option<f64>,
}

/// Per-page payload for `PUT /api/v2/settings/tariff`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct TariffPageSettings {
    #[serde(default)]
    pub provider_name: Option<String>,
    pub tariff: TariffKind,
    pub flat_rate: f64,
    pub slabs: Vec<Slab>,
    pub cycle_months: u8,
    pub cycle_start: String,
    pub banked0: f64,
    /// When `None`, inherits from `system_settings.array_kw` / configured array size.
    #[serde(default)]
    pub capacity_kw: Option<f64>,
    pub cuf: f64,
    pub network_rate: f64,
    pub domestic_share: f64,
    pub gst: f64,
}

/// Per-page payload for `PUT /api/v2/settings/impact`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct ImpactPageSettings {
    pub grid_kg_per_kwh: f64,
    pub tree_kg_per_year: f64,
    pub car_kg_per_km: f64,
}

/// Per-page payload for `PUT /api/v2/settings/location`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct LocationPageSettings {
    #[serde(default)]
    pub lat: Option<f64>,
    #[serde(default)]
    pub lon: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct MeterReading {
    /// Local timestamp `YYYY-MM-DDTHH:MM`.
    pub at: String,
    pub imp: f64,
    pub exp: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct ClosedCycle {
    pub start: String,
    pub end: String,
    #[ts(type = "number")]
    pub days: i64,
    pub base_at: String,
    pub imp0: f64,
    pub exp0: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub imp_end: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub exp_end: Option<f64>,
    pub banked_in: f64,
    pub banked_out: f64,
    pub solar: f64,
    pub used: f64,
    pub gross: f64,
    pub network: f64,
    pub saved: f64,
    pub eff: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct LedgerDraft {
    pub at: String,
    pub imp: String,
    pub exp: String,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct LedgerData {
    pub readings: Vec<MeterReading>,
    pub closed: Vec<ClosedCycle>,
    pub draft: Option<LedgerDraft>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "v2/")]
pub struct CloseCycleRequest {
    pub closed: ClosedCycle,
    #[serde(rename = "final")]
    pub final_reading: MeterReading,
    #[serde(default)]
    pub next: Option<MeterReading>,
    #[serde(default)]
    pub next_cycle_start: Option<String>,
    #[serde(default)]
    pub next_banked0: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct Cleaning {
    pub date: String,
    #[serde(default)]
    pub note: Option<String>,
}

/// Full server-stored settings snapshot returned by `GET /api/v2/settings`
/// and in `412` conflict responses.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct SettingsState {
    pub version: u32,
    pub etag: String,
    pub site: SiteSettings,
    pub savings: SavingsSettings,
    pub ledger: LedgerData,
    pub cleanings: Vec<Cleaning>,
    #[serde(rename = "providerName", default)]
    #[ts(optional)]
    pub provider_name: Option<String>,
    #[serde(rename = "maxOutputKw", default)]
    #[ts(optional)]
    pub max_output_kw: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct ValidationError {
    pub field: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct ValidationErrors {
    pub errors: Vec<ValidationError>,
}

/// Source cycle used to compute `SavingsSummary`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "v2/")]
pub enum SavingsBasis {
    CurrentCycle,
    LastClosedCycle,
}

/// Lifetime savings estimate returned by `GET /api/v2/savings/summary`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "v2/")]
pub struct SavingsSummary {
    pub lifetime_saved_inr: Option<f64>,
    pub effective_rate_inr_per_kwh: Option<f64>,
    pub basis: Option<SavingsBasis>,
    #[ts(type = "number")]
    pub as_of: i64,
}
