//! Comprobantes de pago electrónicos (SUNAT).
//! Llave no es un OSE: arma el comprobante, lo numera y lo deja en cola;
//! un proveedor (PSE/OSE) lo firma y lo envía. Aquí va un proveedor simulado.

use crate::auth::{check_admin_pin, User};
use crate::util::{audit, bad, not_found, now, now_s, ok, parse_ts, setting, setting_i64, AppError, Res};
use crate::St;
use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::Duration;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Line {
    pub desc: String,
    pub qty: i64,
    pub unit_cents: i64,
    pub total_cents: i64,
    pub igv: String,
}

impl Line {
    pub fn new(desc: &str, qty: i64, unit_cents: i64, igv: &str) -> Self {
        Line { desc: desc.into(), qty, unit_cents, total_cents: qty * unit_cents, igv: igv.into() }
    }
}

fn default_kind() -> String {
    "boleta".into()
}

#[derive(Deserialize, Clone, Debug)]
pub struct Customer {
    #[serde(default = "default_kind")]
    pub kind: String,
    pub doc_type: Option<String>,
    pub doc: Option<String>,
    pub name: Option<String>,
}

impl Default for Customer {
    fn default() -> Self {
        Self::anon()
    }
}

impl Customer {
    pub fn anon() -> Self {
        Customer { kind: "boleta".into(), doc_type: None, doc: None, name: None }
    }
}

/// Dígito verificador del RUC (módulo 11).
pub fn valid_ruc(ruc: &str) -> bool {
    if ruc.len() != 11 || !ruc.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if !["10", "15", "17", "20"].contains(&&ruc[0..2]) {
        return false;
    }
    let d: Vec<u32> = ruc.chars().map(|c| c.to_digit(10).unwrap()).collect();
    let w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let sum: u32 = (0..10).map(|i| d[i] * w[i]).sum();
    let check = match 11 - (sum % 11) {
        10 => 0,
        11 => 1,
        x => x,
    };
    check == d[10]
}

fn validate_doc(doc_type: &str, doc: &str) -> Result<(), AppError> {
    let ok = match doc_type {
        "DNI" => doc.len() == 8 && doc.chars().all(|c| c.is_ascii_digit()),
        "CE" | "PASAPORTE" => (6..=12).contains(&doc.len()) && doc.chars().all(|c| c.is_ascii_alphanumeric()),
        "RUC" => valid_ruc(doc),
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(bad(format!("{doc_type} no válido: {doc}")))
    }
}

/// Emite (numera y guarda) un comprobante. Queda 'pendiente' hasta que el PSE lo acepte.
#[allow(clippy::too_many_arguments)]
pub fn emit(
    conn: &Connection,
    user_id: i64,
    kind: &str,
    cust: &Customer,
    lines: &[Line],
    stay_id: Option<i64>,
    ref_receipt_id: Option<i64>,
    reason: Option<&str>,
) -> Result<i64, AppError> {
    if lines.is_empty() {
        return Err(bad("El comprobante no tiene líneas"));
    }
    let total: i64 = lines.iter().map(|l| l.total_cents).sum();
    let gravado: i64 = lines.iter().filter(|l| l.igv == "gravado").map(|l| l.total_cents).sum();
    let exonerado = total - gravado;
    // precios con IGV incluido (18 %)
    let taxable = (gravado as f64 * 100.0 / 118.0).round() as i64;
    let igv = gravado - taxable;

    let doc_type = cust.doc_type.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_uppercase);
    let doc = cust.doc.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let name = cust.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from);

    let series = match kind {
        "factura" => {
            if doc_type.as_deref() != Some("RUC") {
                return Err(bad("La factura solo se emite a quien tiene RUC"));
            }
            let d = doc.as_deref().unwrap_or("");
            if !valid_ruc(d) {
                return Err(bad("RUC no válido (revisa el dígito verificador)"));
            }
            if name.is_none() {
                return Err(bad("La factura necesita razón social"));
            }
            setting(conn, "serie_factura").unwrap_or_else(|| "F001".into())
        }
        "boleta" => {
            let limit = setting_i64(conn, "boleta_identificar_desde", 70000);
            if total > limit && doc.is_none() {
                return Err(bad(format!(
                    "Boleta mayor a {}: identifica al cliente (DNI, CE o pasaporte)",
                    crate::util::soles(limit)
                )));
            }
            if let (Some(t), Some(d)) = (doc_type.as_deref(), doc.as_deref()) {
                validate_doc(t, d)?;
            }
            setting(conn, "serie_boleta").unwrap_or_else(|| "B001".into())
        }
        "nota_credito" => {
            let refk: String = conn.query_row(
                "SELECT kind FROM receipts WHERE id=?1",
                [ref_receipt_id.ok_or_else(|| bad("Falta el comprobante de referencia"))?],
                |r| r.get(0),
            )?;
            if refk == "factura" {
                setting(conn, "serie_nc_factura").unwrap_or_else(|| "FC01".into())
            } else {
                setting(conn, "serie_nc_boleta").unwrap_or_else(|| "BC01".into())
            }
        }
        _ => return Err(bad("Tipo de comprobante desconocido")),
    };

    let number: i64 = conn.query_row(
        "SELECT COALESCE(MAX(number),0)+1 FROM receipts WHERE series=?1",
        [&series],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO receipts(kind,series,number,stay_id,ref_receipt_id,reason,customer_doc_type,customer_doc,customer_name,
           total_cents,taxable_cents,igv_cents,exonerated_cents,lines_json,created_at,user_id)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
        params![
            kind, series, number, stay_id, ref_receipt_id, reason, doc_type, doc, name,
            total, taxable, igv, exonerado, serde_json::to_string(lines).unwrap(), now_s(), user_id
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn receipt_brief(conn: &Connection, id: i64) -> rusqlite::Result<Value> {
    conn.query_row(
        "SELECT id,kind,series,number,total_cents,status FROM receipts WHERE id=?1",
        [id],
        |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?,
                "code": format!("{}-{:08}", r.get::<_, String>(2)?, r.get::<_, i64>(3)?),
                "total_cents": r.get::<_, i64>(4)?, "status": r.get::<_, String>(5)?,
            }))
        },
    )
}

// ---------- proveedor PSE/OSE ----------

pub struct Outgoing {
    pub kind: String,
    pub series: String,
    pub number: i64,
    pub total_cents: i64,
}

pub trait Pse {
    /// Devuelve la referencia del CDR si fue aceptado, o el motivo del rechazo.
    fn send(&self, r: &Outgoing) -> Result<String, String>;
}

/// Proveedor simulado: acepta todo. Reemplazar por la API del PSE elegido.
pub struct MockPse;

impl Pse for MockPse {
    fn send(&self, r: &Outgoing) -> Result<String, String> {
        if r.total_cents <= 0 && r.kind != "nota_credito" {
            return Err("Importe total debe ser mayor a cero".into());
        }
        Ok(format!("CDR-{}-{}-0", r.series, r.number))
    }
}

/// Envía en segundo plano lo pendiente. Si no hay internet (o el PSE no responde), todo espera en cola.
pub fn spawn_worker(st: St) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(4));
        loop {
            tick.tick().await;
            let pending: Vec<(i64, Outgoing)> = {
                let db = st.db.lock().unwrap();
                if setting(&db, "pse_online").as_deref() != Some("1") {
                    continue;
                }
                let mut q = db
                    .prepare("SELECT id,kind,series,number,total_cents FROM receipts WHERE status='pendiente' ORDER BY id LIMIT 50")
                    .unwrap();
                q.query_map([], |r| {
                    Ok((r.get(0)?, Outgoing { kind: r.get(1)?, series: r.get(2)?, number: r.get(3)?, total_cents: r.get(4)? }))
                })
                .unwrap()
                .filter_map(Result::ok)
                .collect()
            };
            for (id, out) in pending {
                let res = st.pse.send(&out);
                let db = st.db.lock().unwrap();
                let _ = match res {
                    Ok(cdr) => db.execute(
                        "UPDATE receipts SET status='aceptado', provider_ref=?1, sent_at=?2 WHERE id=?3",
                        params![cdr, now_s(), id],
                    ),
                    Err(msg) => db.execute(
                        "UPDATE receipts SET status='rechazado', provider_msg=?1, sent_at=?2 WHERE id=?3",
                        params![msg, now_s(), id],
                    ),
                };
            }
        }
    });
}

// ---------- API ----------

#[derive(Deserialize)]
pub struct ListQ {
    status: Option<String>,
    limit: Option<i64>,
}

pub async fn list(State(st): State<St>, u: User, Query(q): Query<ListQ>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let plazo_b = setting_i64(&db, "plazo_boleta_dias", 5);
    let plazo_f = setting_i64(&db, "plazo_factura_dias", 1);
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let mut stmt = db.prepare(
        "SELECT id,kind,series,number,customer_doc,customer_name,total_cents,igv_cents,status,provider_ref,provider_msg,
                voided,created_at,sent_at,ref_receipt_id
         FROM receipts WHERE (?1 IS NULL OR status=?1) ORDER BY id DESC LIMIT ?2",
    )?;
    let t = now();
    let rows: Vec<Value> = stmt
        .query_map(params![q.status, limit], |r| {
            let series: String = r.get(2)?;
            let created: String = r.get(12)?;
            let status: String = r.get(8)?;
            let days = if series.starts_with('F') { plazo_f } else { plazo_b };
            let deadline = parse_ts(&created) + Duration::days(days);
            let hours_left = (deadline - t).num_minutes() as f64 / 60.0;
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?,
                "code": format!("{}-{:08}", series, r.get::<_, i64>(3)?),
                "customer_doc": r.get::<_, Option<String>>(4)?, "customer_name": r.get::<_, Option<String>>(5)?,
                "total_cents": r.get::<_, i64>(6)?, "igv_cents": r.get::<_, i64>(7)?,
                "status": status, "provider_ref": r.get::<_, Option<String>>(9)?,
                "provider_msg": r.get::<_, Option<String>>(10)?, "voided": r.get::<_, i64>(11)? == 1,
                "created_at": created, "sent_at": r.get::<_, Option<String>>(13)?,
                "ref_receipt_id": r.get::<_, Option<i64>>(14)?,
                "deadline": crate::util::ts(deadline),
                "at_risk": status == "pendiente" && hours_left < 24.0,
            }))
        })?
        .filter_map(Result::ok)
        .collect();

    let count = |s: &str| -> i64 {
        db.query_row("SELECT COUNT(*) FROM receipts WHERE status=?1", [s], |r| r.get(0)).unwrap_or(0)
    };
    let oldest: Option<String> = db
        .query_row("SELECT MIN(created_at) FROM receipts WHERE status='pendiente'", [], |r| r.get(0))
        .optional()?
        .flatten();
    let at_risk = rows.iter().filter(|r| r["at_risk"] == true).count();
    ok(json!({
        "receipts": rows,
        "health": {
            "pse_online": setting(&db, "pse_online").as_deref() == Some("1"),
            "pendiente": count("pendiente"), "aceptado": count("aceptado"), "rechazado": count("rechazado"),
            "oldest_pending": oldest, "at_risk": at_risk,
            "plazo_boleta_dias": plazo_b, "plazo_factura_dias": plazo_f,
        }
    }))
}

pub async fn detail(State(st): State<St>, u: User, Path(id): Path<i64>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let v = db
        .query_row(
            "SELECT id,kind,series,number,customer_doc_type,customer_doc,customer_name,total_cents,taxable_cents,igv_cents,
                    exonerated_cents,lines_json,status,provider_ref,provider_msg,created_at,sent_at,voided,reason,stay_id
             FROM receipts WHERE id=?1",
            [id],
            |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?,
                    "code": format!("{}-{:08}", r.get::<_, String>(2)?, r.get::<_, i64>(3)?),
                    "customer_doc_type": r.get::<_, Option<String>>(4)?, "customer_doc": r.get::<_, Option<String>>(5)?,
                    "customer_name": r.get::<_, Option<String>>(6)?,
                    "total_cents": r.get::<_, i64>(7)?, "taxable_cents": r.get::<_, i64>(8)?,
                    "igv_cents": r.get::<_, i64>(9)?, "exonerated_cents": r.get::<_, i64>(10)?,
                    "lines": serde_json::from_str::<Value>(&r.get::<_, String>(11)?).unwrap_or(Value::Null),
                    "status": r.get::<_, String>(12)?, "provider_ref": r.get::<_, Option<String>>(13)?,
                    "provider_msg": r.get::<_, Option<String>>(14)?, "created_at": r.get::<_, String>(15)?,
                    "sent_at": r.get::<_, Option<String>>(16)?, "voided": r.get::<_, i64>(17)? == 1,
                    "reason": r.get::<_, Option<String>>(18)?, "stay_id": r.get::<_, Option<i64>>(19)?,
                }))
            },
        )
        .optional()?
        .ok_or_else(|| not_found("Comprobante no encontrado"))?;
    let emitter = json!({
        "ruc": setting(&db, "ruc"), "razon_social": setting(&db, "razon_social"),
        "nombre_comercial": setting(&db, "nombre_comercial"),
    });
    ok(json!({ "receipt": v, "emitter": emitter }))
}

#[derive(Deserialize)]
pub struct VoidReq {
    pin: Option<String>,
    reason: String,
}

/// Anular = emitir una nota de crédito por el total. Solo con PIN de administrador.
pub async fn void(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<VoidReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let admin = check_admin_pin(&db, req.pin.as_deref())?;
    if req.reason.trim().len() < 4 {
        return Err(bad("Escribe el motivo de la anulación"));
    }
    let (kind, voided, lines_json, dt, d, n, stay): (String, i64, String, Option<String>, Option<String>, Option<String>, Option<i64>) = db
        .query_row(
            "SELECT kind,voided,lines_json,customer_doc_type,customer_doc,customer_name,stay_id FROM receipts WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()?
        .ok_or_else(|| not_found("Comprobante no encontrado"))?;
    if kind == "nota_credito" || voided == 1 {
        return Err(bad("Este comprobante ya está anulado o es una nota de crédito"));
    }
    let lines: Vec<Line> = serde_json::from_str(&lines_json).unwrap_or_default();
    let cust = Customer { kind: "nota_credito".into(), doc_type: dt, doc: d, name: n };
    let nc = emit(&db, u.id, "nota_credito", &cust, &lines, stay, Some(id), Some(req.reason.trim()))?;
    db.execute("UPDATE receipts SET voided=1 WHERE id=?1", [id])?;
    audit(&db, u.id, "anulacion", None, &format!("comprobante {id} → NC {nc}; autoriza admin {admin}; motivo: {}", req.reason.trim()));
    ok(json!({ "nota_credito": receipt_brief(&db, nc)? }))
}

#[derive(Deserialize)]
pub struct PseReq {
    online: bool,
}

/// Simula caída/regreso de internet o del PSE (para pruebas y para pausar envíos).
pub async fn set_pse_online(State(st): State<St>, u: User, Json(req): Json<PseReq>) -> Res {
    u.require(&["admin"])?;
    let db = st.db.lock().unwrap();
    crate::util::set_setting(&db, "pse_online", if req.online { "1" } else { "0" })?;
    audit(&db, u.id, "pse", None, if req.online { "envío activado" } else { "envío pausado" });
    ok(json!({ "pse_online": req.online }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ruc_check_digit() {
        assert!(valid_ruc("20601234565"));
        assert!(!valid_ruc("20601234566"));
        assert!(!valid_ruc("30601234565"));
    }
}
