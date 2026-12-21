//! Turnos de caja con cierre ciego: quien cierra cuenta el efectivo sin ver lo esperado.

use crate::auth::User;
use crate::util::{audit, bad, conflict, now_s, ok, soles, AppError, Res};
use crate::St;
use axum::{extract::State, Json};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

pub const METHODS: [&str; 4] = ["efectivo", "yape", "plin", "tarjeta"];

pub fn valid_method(m: Option<&str>) -> Result<(), AppError> {
    match m {
        Some(x) if METHODS.contains(&x) => Ok(()),
        _ => Err(bad("Elige el medio de pago")),
    }
}

pub fn current_shift(conn: &Connection) -> rusqlite::Result<Option<i64>> {
    conn.query_row("SELECT id FROM cash_shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1", [], |r| r.get(0))
        .optional()
}

fn totals(conn: &Connection, shift: i64) -> rusqlite::Result<Value> {
    let mut q = conn.prepare(
        "SELECT method, COALESCE(SUM(amount_cents),0), COUNT(*) FROM payments WHERE shift_id=?1 GROUP BY method",
    )?;
    let mut by = serde_json::Map::new();
    for m in METHODS {
        by.insert(m.into(), json!({"cents": 0, "count": 0}));
    }
    for row in q.query_map([shift], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
        let (m, c, n) = row?;
        by.insert(m, json!({"cents": c, "count": n}));
    }
    Ok(Value::Object(by))
}

pub async fn current(State(st): State<St>, u: User) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let Some(id) = current_shift(&db)? else {
        return ok(json!({ "open": false }));
    };
    let (opened_at, by, opening): (String, String, i64) = db.query_row(
        "SELECT c.opened_at,u.name,c.opening_cents FROM cash_shifts c JOIN users u ON u.id=c.user_id WHERE c.id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let tx: i64 = db.query_row("SELECT COUNT(*) FROM payments WHERE shift_id=?1", [id], |r| r.get(0))?;
    let mut v = json!({ "open": true, "id": id, "opened_at": opened_at, "opened_by": by, "transactions": tx });
    if u.is_admin() {
        let t = totals(&db, id)?;
        let cash = t["efectivo"]["cents"].as_i64().unwrap_or(0);
        v["opening_cents"] = json!(opening);
        v["by_method"] = t;
        v["expected_cash_cents"] = json!(opening + cash);
    }
    ok(v)
}

#[derive(Deserialize)]
pub struct OpenReq {
    opening_cents: i64,
}

pub async fn open(State(st): State<St>, u: User, Json(req): Json<OpenReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    if req.opening_cents < 0 {
        return Err(bad("Fondo no válido"));
    }
    let db = st.db.lock().unwrap();
    if current_shift(&db)?.is_some() {
        return Err(conflict("Ya hay una caja abierta"));
    }
    db.execute(
        "INSERT INTO cash_shifts(user_id,opened_at,opening_cents) VALUES(?1,?2,?3)",
        params![u.id, now_s(), req.opening_cents],
    )?;
    audit(&db, u.id, "caja_apertura", None, &format!("fondo {}", soles(req.opening_cents)));
    ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
pub struct CloseReq {
    counted_cents: i64,
}

pub async fn close(State(st): State<St>, u: User, Json(req): Json<CloseReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    if req.counted_cents < 0 {
        return Err(bad("Monto no válido"));
    }
    let db = st.db.lock().unwrap();
    let id = current_shift(&db)?.ok_or_else(|| conflict("No hay caja abierta"))?;
    let opening: i64 = db.query_row("SELECT opening_cents FROM cash_shifts WHERE id=?1", [id], |r| r.get(0))?;
    let cash: i64 = db.query_row(
        "SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE shift_id=?1 AND method='efectivo'",
        [id],
        |r| r.get(0),
    )?;
    let expected = opening + cash;
    db.execute(
        "UPDATE cash_shifts SET closed_at=?1, closed_by=?2, counted_cents=?3, expected_cents=?4 WHERE id=?5",
        params![now_s(), u.id, req.counted_cents, expected, id],
    )?;
    let diff = req.counted_cents - expected;
    audit(&db, u.id, "caja_cierre", None, &format!("contado {} · diferencia {}", soles(req.counted_cents), soles(diff)));
    let mut v = json!({ "closed": true });
    if u.is_admin() {
        v["expected_cents"] = json!(expected);
        v["difference_cents"] = json!(diff);
    }
    ok(v)
}
