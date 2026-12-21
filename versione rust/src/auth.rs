use crate::util::{audit, bad, forbidden, now_s, ok, AppError, Res};
use crate::St;
use axum::{
    extract::{FromRequestParts, State},
    http::{header, request::Parts, HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub fn hash_pin(pin: &str) -> String {
    hex::encode(Sha256::digest(format!("llave:pin:{pin}").as_bytes()))
}

#[derive(Clone, Debug)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub role: String,
}

impl User {
    pub fn require(&self, roles: &[&str]) -> Result<(), AppError> {
        if roles.contains(&self.role.as_str()) {
            Ok(())
        } else {
            Err(forbidden("Tu usuario no tiene permiso para esta acción"))
        }
    }
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

fn token_from(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .map(str::trim)
        .find_map(|kv| kv.strip_prefix("llave_s=").map(String::from))
}

impl FromRequestParts<St> for User {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, st: &St) -> Result<Self, Self::Rejection> {
        let unauth = || AppError(StatusCode::UNAUTHORIZED, "Sesión vencida: ingresa tu PIN".into());
        let token = token_from(&parts.headers).ok_or_else(unauth)?;
        let db = st.db.lock().unwrap();
        db.query_row(
            "SELECT u.id,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?1 AND u.active=1",
            [token],
            |r| Ok(User { id: r.get(0)?, name: r.get(1)?, role: r.get(2)? }),
        )
        .map_err(|_| unauth())
    }
}

/// Freno a la adivinación de PIN: 5 intentos fallidos → 60 s de espera (por IP de origen no disponible aquí: global).
static FAILS: Mutex<Option<HashMap<&'static str, (u32, Instant)>>> = Mutex::new(None);

fn locked() -> bool {
    let g = FAILS.lock().unwrap();
    g.as_ref()
        .and_then(|m| m.get("pin"))
        .map(|(n, t)| *n >= 5 && t.elapsed() < Duration::from_secs(60))
        .unwrap_or(false)
}

fn note_fail(success: bool) {
    let mut g = FAILS.lock().unwrap();
    let m = g.get_or_insert_with(HashMap::new);
    if success {
        m.remove("pin");
        return;
    }
    let e = m.entry("pin").or_insert((0, Instant::now()));
    if e.1.elapsed() > Duration::from_secs(60) {
        *e = (0, Instant::now());
    }
    e.0 += 1;
    e.1 = Instant::now();
}

#[derive(Deserialize)]
pub struct LoginReq {
    pin: String,
}

pub async fn login(State(st): State<St>, Json(req): Json<LoginReq>) -> Result<impl IntoResponse, AppError> {
    if locked() {
        return Err(AppError(StatusCode::TOO_MANY_REQUESTS, "Demasiados intentos. Espera un minuto.".into()));
    }
    let db = st.db.lock().unwrap();
    let user = db
        .query_row(
            "SELECT id,name,role FROM users WHERE pin_hash=?1 AND active=1",
            [hash_pin(req.pin.trim())],
            |r| Ok(User { id: r.get(0)?, name: r.get(1)?, role: r.get(2)? }),
        )
        .optional()?;
    note_fail(user.is_some());
    let user = user.ok_or_else(|| bad("PIN incorrecto"))?;
    let mut raw = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut raw);
    let token = hex::encode(raw);
    db.execute(
        "INSERT INTO sessions(token,user_id,created_at) VALUES(?1,?2,?3)",
        params![token, user.id, now_s()],
    )?;
    audit(&db, user.id, "ingreso", None, "");
    let cookie = format!("llave_s={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=57600");
    Ok((
        [(header::SET_COOKIE, cookie)],
        Json(json!({ "id": user.id, "name": user.name, "role": user.role })),
    ))
}

pub async fn logout(State(st): State<St>, headers: HeaderMap) -> impl IntoResponse {
    if let Some(t) = token_from(&headers) {
        let _ = st.db.lock().unwrap().execute("DELETE FROM sessions WHERE token=?1", [t]);
    }
    ([(header::SET_COOKIE, "llave_s=; Path=/; Max-Age=0")], Json(json!({ "ok": true })))
}

pub async fn me(State(st): State<St>, u: User) -> Res {
    let db = st.db.lock().unwrap();
    ok(json!({
        "id": u.id, "name": u.name, "role": u.role,
        "sede": crate::util::setting(&db, "sede_nombre"),
        "hotel": crate::util::setting(&db, "nombre_comercial"),
    }))
}

/// Acciones sensibles (condonar, anular, desbloquear) piden el PIN de un administrador.
pub fn check_admin_pin(conn: &Connection, pin: Option<&str>) -> Result<i64, AppError> {
    let pin = pin.filter(|p| !p.is_empty()).ok_or_else(|| forbidden("Se necesita el PIN de un administrador"))?;
    conn.query_row(
        "SELECT id FROM users WHERE pin_hash=?1 AND role='admin' AND active=1",
        [hash_pin(pin)],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| forbidden("PIN de administrador incorrecto"))
}
