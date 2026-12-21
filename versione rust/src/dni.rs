//! Consulta del nombre de un DNI en RENIEC, a través de Decolecta (https://decolecta.com).
//! El token vive solo en el servidor (variable DECOLECTA_TOKEN): el navegador nunca lo ve.

use crate::auth::User;
use crate::util::{audit, bad, not_found, ok, AppError, Res};
use crate::St;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{json, Value};

const URL_RENIEC: &str = "https://api.decolecta.com/v1/reniec/dni?numero=";

#[derive(Deserialize)]
pub struct Q {
    numero: Option<String>,
}

fn upstream(msg: &str) -> AppError {
    AppError(StatusCode::BAD_GATEWAY, msg.into())
}

pub async fn lookup(State(st): State<St>, u: User, Query(q): Query<Q>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let numero = q.numero.unwrap_or_default().trim().to_string();
    if numero.len() != 8 || !numero.chars().all(|c| c.is_ascii_digit()) {
        return Err(bad("El DNI tiene 8 dígitos"));
    }
    let token = st.decolecta.as_deref().ok_or_else(|| {
        AppError(StatusCode::SERVICE_UNAVAILABLE, "Consulta RENIEC no configurada: falta el token de Decolecta".into())
    })?;

    let r = st
        .http
        .get(format!("{URL_RENIEC}{numero}"))
        .bearer_auth(token)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| upstream("RENIEC no responde: escribe el nombre a mano"))?;
    let status = r.status();
    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err(upstream("Token de Decolecta no válido"));
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(upstream("Se acabaron las consultas RENIEC del plan"));
    }
    if status.is_server_error() {
        return Err(upstream("RENIEC no responde: escribe el nombre a mano"));
    }
    let d: Value = r.json().await.unwrap_or(Value::Null);
    let name = d["full_name"].as_str().map(str::trim).unwrap_or("").to_string();
    if !status.is_success() || name.is_empty() {
        return Err(not_found("DNI no encontrado en RENIEC"));
    }

    audit(&st.db.lock().unwrap(), u.id, "consulta_dni", None, &numero);
    ok(json!({ "dni": numero, "name": name }))
}
