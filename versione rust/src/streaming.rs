//! Cuentas de streaming por habitación: vencimientos, bloqueos y habitaciones sin cuenta.

use crate::auth::User;
use crate::util::{audit, bad, not_found, ok, today_pe, AppError, Res};
use crate::St;
use axum::{
    extract::{Path, State},
    Json,
};
use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

const WARN_DAYS: i64 = 5;

fn status_of(renews_on: &str, blocked: bool) -> (&'static str, i64) {
    let today = today_pe();
    let d = NaiveDate::parse_from_str(renews_on, "%Y-%m-%d").unwrap_or(today);
    let days = (d - today).num_days();
    let s = if blocked {
        "bloqueada"
    } else if days < 0 {
        "vencida"
    } else if days <= WARN_DAYS {
        "por_vencer"
    } else {
        "activa"
    };
    (s, days)
}

struct Acct {
    id: i64,
    service: String,
    login: String,
    plan: Option<String>,
    screens: i64,
    renews_on: String,
    monthly_cents: i64,
    blocked: bool,
    has_secret: bool,
    note: Option<String>,
    rooms: Vec<(i64, String)>,
}

fn accounts(conn: &Connection) -> rusqlite::Result<Vec<Acct>> {
    let mut q = conn.prepare(
        "SELECT id,service,login,plan,screens,renews_on,monthly_cents,blocked,secret_enc IS NOT NULL,note
         FROM streaming_accounts ORDER BY renews_on",
    )?;
    let mut out: Vec<Acct> = q
        .query_map([], |r| {
            Ok(Acct {
                id: r.get(0)?, service: r.get(1)?, login: r.get(2)?, plan: r.get(3)?, screens: r.get(4)?,
                renews_on: r.get(5)?, monthly_cents: r.get(6)?, blocked: r.get::<_, i64>(7)? == 1,
                has_secret: r.get::<_, i64>(8)? == 1, note: r.get(9)?, rooms: vec![],
            })
        })?
        .filter_map(Result::ok)
        .collect();
    let mut q = conn.prepare(
        "SELECT rs.account_id, r.id, r.number FROM room_streaming rs JOIN rooms r ON r.id=rs.room_id ORDER BY r.id",
    )?;
    let links: Vec<(i64, i64, String)> =
        q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.filter_map(Result::ok).collect();
    for a in out.iter_mut() {
        a.rooms = links.iter().filter(|l| l.0 == a.id).map(|l| (l.1, l.2.clone())).collect();
    }
    Ok(out)
}

/// verde = cuenta al día · amarillo = por vencer o TV reportada · rojo = vencida, bloqueada o sin cuenta.
pub fn coverage(conn: &Connection) -> rusqlite::Result<HashMap<i64, &'static str>> {
    let accts = accounts(conn)?;
    let mut tv_issue: Vec<i64> = vec![];
    {
        let mut q = conn.prepare("SELECT DISTINCT room_id FROM incidents WHERE kind='tv' AND status='abierta'")?;
        tv_issue.extend(q.query_map([], |r| r.get::<_, i64>(0))?.filter_map(Result::ok));
    }
    let mut q = conn.prepare("SELECT r.id FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE t.has_tv=1")?;
    let tv_rooms: Vec<i64> = q.query_map([], |r| r.get(0))?.filter_map(Result::ok).collect();
    let mut out = HashMap::new();
    for rid in tv_rooms {
        let mut best = 0; // 0 rojo, 1 amarillo, 2 verde
        for a in accts.iter().filter(|a| a.rooms.iter().any(|(id, _)| *id == rid)) {
            let lvl = match status_of(&a.renews_on, a.blocked).0 {
                "activa" => 2,
                "por_vencer" => 1,
                _ => 0,
            };
            best = best.max(lvl);
        }
        if best == 2 && tv_issue.contains(&rid) {
            best = 1;
        }
        out.insert(rid, ["rojo", "amarillo", "verde"][best]);
    }
    Ok(out)
}

pub fn account_alerts(conn: &Connection) -> rusqlite::Result<Vec<Value>> {
    let mut out = vec![];
    for a in accounts(conn)? {
        let (s, days) = status_of(&a.renews_on, a.blocked);
        let rooms: Vec<&str> = a.rooms.iter().map(|r| r.1.as_str()).collect();
        match s {
            "vencida" | "bloqueada" => out.push(json!({"level":"alta","kind":"streaming",
                "text": format!("{} {} {s}: {} sin streaming", a.service, a.login, rooms.join(", "))})),
            "por_vencer" => out.push(json!({"level":"media","kind":"streaming",
                "text": format!("{} {} vence en {days} días", a.service, a.login)})),
            _ => {}
        }
    }
    let cov = coverage(conn)?;
    let mut q = conn.prepare(
        "SELECT r.id,r.number FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE t.has_tv=1
         AND NOT EXISTS(SELECT 1 FROM room_streaming rs WHERE rs.room_id=r.id)",
    )?;
    let none: Vec<String> = q
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .filter_map(Result::ok)
        .filter(|(id, _)| cov.get(id) == Some(&"rojo"))
        .map(|(_, n)| n)
        .collect();
    if !none.is_empty() {
        out.push(json!({"level":"media","kind":"streaming","text": format!("Sin cuenta de streaming: {}", none.join(", "))}));
    }
    Ok(out)
}

pub async fn list(State(st): State<St>, u: User) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let cov = coverage(&db)?;
    let accts = accounts(&db)?;
    let total: i64 = accts.iter().map(|a| a.monthly_cents).sum();
    let list: Vec<Value> = accts
        .iter()
        .map(|a| {
            let (s, days) = status_of(&a.renews_on, a.blocked);
            json!({
                "id": a.id, "service": a.service, "login": a.login, "plan": a.plan, "screens": a.screens,
                "renews_on": a.renews_on, "days_left": days, "monthly_cents": a.monthly_cents, "blocked": a.blocked,
                "status": s, "has_secret": a.has_secret, "note": a.note,
                "rooms": a.rooms.iter().map(|r| json!({"id": r.0, "number": r.1})).collect::<Vec<_>>(),
                "over_screens": a.rooms.len() as i64 > a.screens,
            })
        })
        .collect();
    let mut q = db.prepare("SELECT r.id,r.number FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE t.has_tv=1 ORDER BY r.id")?;
    let rooms: Vec<Value> = q
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .filter_map(Result::ok)
        .map(|(id, n)| json!({"id": id, "number": n, "coverage": cov.get(&id).copied().unwrap_or("rojo")}))
        .collect();
    let per_room = if rooms.is_empty() { 0 } else { total / rooms.len() as i64 };
    ok(json!({ "accounts": list, "rooms": rooms, "monthly_total_cents": total, "per_room_cents": per_room, "warn_days": WARN_DAYS }))
}

#[derive(Deserialize)]
pub struct AcctReq {
    id: Option<i64>,
    service: String,
    login: String,
    #[serde(default)]
    secret: Option<String>,
    plan: Option<String>,
    screens: i64,
    renews_on: String,
    monthly_cents: i64,
    #[serde(default)]
    blocked: bool,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    rooms: Vec<i64>,
}

pub async fn upsert(State(st): State<St>, u: User, Json(a): Json<AcctReq>) -> Res {
    u.require(&["admin"])?;
    if a.service.trim().is_empty() || a.login.trim().is_empty() || a.screens < 1 {
        return Err(bad("Completa servicio, usuario y pantallas"));
    }
    NaiveDate::parse_from_str(&a.renews_on, "%Y-%m-%d").map_err(|_| bad("Fecha de renovación no válida"))?;
    let mut db = st.db.lock().unwrap();
    let tx = db.transaction()?;
    let secret = a.secret.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| st.key.encrypt(s));
    let id = match a.id {
        Some(id) => {
            tx.execute(
                "UPDATE streaming_accounts SET service=?1,login=?2,plan=?3,screens=?4,renews_on=?5,monthly_cents=?6,blocked=?7,note=?8
                 WHERE id=?9",
                params![a.service.trim(), a.login.trim(), a.plan, a.screens, a.renews_on, a.monthly_cents, a.blocked as i64, a.note, id],
            )?;
            if let Some(s) = &secret {
                tx.execute("UPDATE streaming_accounts SET secret_enc=?1 WHERE id=?2", params![s, id])?;
            }
            id
        }
        None => {
            tx.execute(
                "INSERT INTO streaming_accounts(service,login,secret_enc,plan,screens,renews_on,monthly_cents,blocked,note)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![a.service.trim(), a.login.trim(), secret, a.plan, a.screens, a.renews_on, a.monthly_cents, a.blocked as i64, a.note],
            )?;
            tx.last_insert_rowid()
        }
    };
    tx.execute("DELETE FROM room_streaming WHERE account_id=?1", [id])?;
    for r in &a.rooms {
        tx.execute("INSERT OR IGNORE INTO room_streaming(room_id,account_id) VALUES(?1,?2)", params![r, id])?;
    }
    audit(&tx, u.id, "streaming", None, &format!("{} {} · renueva {}", a.service.trim(), a.login.trim(), a.renews_on));
    tx.commit()?;
    ok(json!({ "id": id }))
}

pub async fn secret(State(st): State<St>, u: User, Path(id): Path<i64>) -> Result<Json<Value>, AppError> {
    u.require(&["admin"])?;
    let db = st.db.lock().unwrap();
    let (enc, login): (Option<String>, String) = db
        .query_row("SELECT secret_enc,login FROM streaming_accounts WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| not_found("Cuenta no encontrada"))?;
    let plain = enc.and_then(|e| st.key.decrypt(&e)).ok_or_else(|| not_found("Sin clave guardada"))?;
    audit(&db, u.id, "streaming_ver_clave", None, &login);
    ok(json!({ "secret": plain }))
}
