use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Duration, FixedOffset, NaiveDate, SecondsFormat, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

#[derive(Debug)]
pub struct AppError(pub StatusCode, pub String);

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        eprintln!("db error: {e}");
        AppError(StatusCode::INTERNAL_SERVER_ERROR, "Error interno de base de datos".into())
    }
}

pub type Res = Result<Json<Value>, AppError>;

pub fn bad(msg: impl Into<String>) -> AppError {
    AppError(StatusCode::BAD_REQUEST, msg.into())
}
pub fn forbidden(msg: impl Into<String>) -> AppError {
    AppError(StatusCode::FORBIDDEN, msg.into())
}
pub fn not_found(msg: impl Into<String>) -> AppError {
    AppError(StatusCode::NOT_FOUND, msg.into())
}
pub fn conflict(msg: impl Into<String>) -> AppError {
    AppError(StatusCode::CONFLICT, msg.into())
}

pub fn ok(v: Value) -> Res {
    Ok(Json(v))
}

/// Hora de Perú: UTC−5 todo el año (sin horario de verano).
pub fn pe() -> FixedOffset {
    FixedOffset::west_opt(5 * 3600).unwrap()
}

pub fn now() -> DateTime<Utc> {
    Utc::now()
}

pub fn ts(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn now_s() -> String {
    ts(now())
}

pub fn parse_ts(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| now())
}

pub fn today_pe() -> NaiveDate {
    now().with_timezone(&pe()).date_naive()
}

/// Límites UTC [inicio, fin) de un día calendario peruano.
pub fn day_range(d: NaiveDate) -> (String, String) {
    let start = pe()
        .from_local_datetime(&d.and_hms_opt(0, 0, 0).unwrap())
        .unwrap()
        .with_timezone(&Utc);
    (ts(start), ts(start + Duration::days(1)))
}

pub fn setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}

pub fn setting_i64(conn: &Connection, key: &str, default: i64) -> i64 {
    setting(conn, key).and_then(|v| v.parse().ok()).unwrap_or(default)
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// Registro inmutable: quién, cuándo, qué, en qué habitación.
pub fn audit(conn: &Connection, user_id: i64, action: &str, room_id: Option<i64>, detail: &str) {
    let _ = conn.execute(
        "INSERT INTO audit(at,user_id,action,room_id,detail) VALUES(?1,?2,?3,?4,?5)",
        params![now_s(), user_id, action, room_id, detail],
    );
}

pub fn soles(cents: i64) -> String {
    format!("S/ {}.{:02}", cents / 100, (cents % 100).abs())
}
