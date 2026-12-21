use crate::auth::{check_admin_pin, User};
use crate::cash::{current_shift, valid_method};
use crate::sunat::{emit, receipt_brief, Customer, Line};
use crate::util::{
    audit, bad, conflict, forbidden, not_found, now, now_s, ok, parse_ts, pe, setting, setting_i64, soles, today_pe, ts,
    AppError, Res,
};
use crate::St;
use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Timelike, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Tiempo extra: dentro de la tolerancia no se cobra; pasada, se cobra por bloque iniciado.
pub fn overtime(due: DateTime<Utc>, at: DateTime<Utc>, block_min: i64, block_cents: i64, tol_min: i64) -> (i64, i64, i64) {
    let over = (at - due).num_seconds();
    if over <= tol_min * 60 {
        return (over.max(0) / 60, 0, 0);
    }
    let blocks = (over + block_min * 60 - 1) / (block_min * 60);
    (over / 60, blocks, blocks * block_cents)
}

struct OpenStay {
    id: i64,
    tariff_name: String,
    started_at: String,
    due_at: String,
    base_cents: i64,
    pay_mode: String,
    extra_block_min: i64,
    extra_price_cents: i64,
    tolerance_min: i64,
}

fn open_stay(conn: &Connection, room_id: i64) -> rusqlite::Result<Option<OpenStay>> {
    conn.query_row(
        "SELECT s.id,t.name,s.started_at,s.due_at,s.base_cents,s.pay_mode,t.extra_block_min,t.extra_price_cents,t.tolerance_min
         FROM stays s JOIN tariffs t ON t.id=s.tariff_id WHERE s.room_id=?1 AND s.status='abierta'",
        [room_id],
        |r| {
            Ok(OpenStay {
                id: r.get(0)?, tariff_name: r.get(1)?, started_at: r.get(2)?, due_at: r.get(3)?,
                base_cents: r.get(4)?, pay_mode: r.get(5)?, extra_block_min: r.get(6)?,
                extra_price_cents: r.get(7)?, tolerance_min: r.get(8)?,
            })
        },
    )
    .optional()
}

/// Consumos cargados a la habitación que aún no tienen comprobante.
fn unbilled_charges(conn: &Connection, stay_id: i64) -> rusqlite::Result<Vec<(i64, String, i64, i64, String)>> {
    let mut q = conn.prepare(
        "SELECT s.id,p.name,s.qty,s.unit_cents,p.igv FROM sales s JOIN products p ON p.id=s.product_id
         WHERE s.stay_id=?1 AND s.mode='cargo' AND s.receipt_id IS NULL ORDER BY s.id",
    )?;
    let rows = q.query_map([stay_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
    rows.collect()
}

fn paid(conn: &Connection, stay_id: i64) -> i64 {
    conn.query_row("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE stay_id=?1", [stay_id], |r| r.get(0))
        .unwrap_or(0)
}

fn room_basic(conn: &Connection, id: i64) -> Result<(String, String, i64), AppError> {
    conn.query_row("SELECT number,state,type_id FROM rooms WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .ok_or_else(|| not_found("Habitación no encontrada"))
}

fn set_state(conn: &Connection, id: i64, state: &str) -> rusqlite::Result<()> {
    conn.execute("UPDATE rooms SET state=?1, state_since=?2 WHERE id=?3", params![state, now_s(), id])?;
    Ok(())
}

// ---------------- tablero ----------------

pub async fn board(State(st): State<St>, u: User) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let t = now();
    let coverage = crate::streaming::coverage(&db)?;
    let warn_min = setting_i64(&db, "aviso_vencimiento_min", 10);
    let max_clean = setting_i64(&db, "limpieza_max_min", 20);
    let mut alerts: Vec<Value> = vec![];

    let mut q = db.prepare(
        "SELECT r.id,r.number,r.name,rt.name,r.type_id,rt.jacuzzi,rt.has_tv,r.state,r.state_since,r.note,
                (SELECT COUNT(*) FROM incidents i WHERE i.room_id=r.id AND i.status='abierta')
         FROM rooms r JOIN room_types rt ON rt.id=r.type_id ORDER BY r.id",
    )?;
    let base: Vec<(i64, Value, String)> = q
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let state: String = r.get(7)?;
            Ok((
                id,
                json!({
                    "id": id, "number": r.get::<_, String>(1)?, "name": r.get::<_, Option<String>>(2)?,
                    "type": r.get::<_, String>(3)?, "type_id": r.get::<_, i64>(4)?,
                    "jacuzzi": r.get::<_, i64>(5)? == 1, "has_tv": r.get::<_, i64>(6)? == 1,
                    "state": state, "state_since": r.get::<_, String>(8)?, "note": r.get::<_, Option<String>>(9)?,
                    "incidents": r.get::<_, i64>(10)?,
                }),
                state,
            ))
        })?
        .filter_map(Result::ok)
        .collect();

    let mut rooms = vec![];
    for (id, mut v, state) in base {
        let number = v["number"].as_str().unwrap_or("").to_string();
        if v["has_tv"] == true {
            v["streaming"] = json!(coverage.get(&id).copied().unwrap_or("rojo"));
        }
        if state == "ocupada" {
            if let Some(s) = open_stay(&db, id)? {
                let due = parse_ts(&s.due_at);
                let (_, _, extra) = overtime(due, t, s.extra_block_min, s.extra_price_cents, s.tolerance_min);
                let charges: i64 = unbilled_charges(&db, s.id)?.iter().map(|c| c.2 * c.3).sum();
                let mins_left = (due - t).num_minutes();
                if mins_left < 0 {
                    alerts.push(json!({"level":"alta","kind":"excedido","room_id":id,
                        "text": format!("{number}: excedida {} min", -mins_left)}));
                } else if mins_left <= warn_min {
                    alerts.push(json!({"level":"media","kind":"vence","room_id":id,
                        "text": format!("{number}: vence en {} min", mins_left)}));
                }
                v["stay"] = json!({
                    "id": s.id, "tariff": s.tariff_name, "started_at": s.started_at, "due_at": s.due_at,
                    "base_cents": s.base_cents, "pay_mode": s.pay_mode, "charges_cents": charges,
                    "extra_cents": extra, "paid_cents": paid(&db, s.id),
                });
            }
        }
        if state == "limpiando" {
            let c: Option<(String, String, i64)> = db
                .query_row(
                    "SELECT u.name,c.started_at,c.orphan FROM cleanings c JOIN users u ON u.id=c.user_id
                     WHERE c.room_id=?1 AND c.finished_at IS NULL ORDER BY c.id DESC LIMIT 1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            if let Some((by, started, orphan)) = c {
                let mins = (t - parse_ts(&started)).num_minutes();
                if mins > max_clean {
                    alerts.push(json!({"level":"media","kind":"limpieza_lenta","room_id":id,
                        "text": format!("{number}: limpieza lleva {mins} min ({by})")}));
                }
                v["cleaning"] = json!({ "by": by, "started_at": started, "orphan": orphan == 1 });
            }
        }
        rooms.push(v);
    }

    // alertas generales
    if current_shift(&db)?.is_none() {
        alerts.insert(0, json!({"level":"alta","kind":"caja","text":"Caja cerrada: ábrela para cobrar"}));
    }
    let (d0, d1) = crate::util::day_range(today_pe());
    let orphans: Vec<String> = {
        let mut q = db.prepare(
            "SELECT r.number FROM cleanings c JOIN rooms r ON r.id=c.room_id WHERE c.orphan=1 AND c.started_at>=?1 AND c.started_at<?2",
        )?;
        let v = q.query_map(params![d0, d1], |r| r.get(0))?.filter_map(Result::ok).collect();
        v
    };
    for n in orphans {
        alerts.push(json!({"level":"alta","kind":"sin_turno","text": format!("{n}: limpieza sin turno registrado")}));
    }
    let stale: i64 = db.query_row(
        "SELECT COUNT(*) FROM receipts WHERE status='pendiente' AND created_at < ?1",
        [ts(t - Duration::minutes(30))],
        |r| r.get(0),
    )?;
    if stale > 0 {
        alerts.push(json!({"level":"media","kind":"sunat","text": format!("{stale} comprobantes sin enviar a SUNAT")}));
    }
    let rejected: i64 = db.query_row("SELECT COUNT(*) FROM receipts WHERE status='rechazado'", [], |r| r.get(0))?;
    if rejected > 0 {
        alerts.push(json!({"level":"alta","kind":"sunat","text": format!("{rejected} comprobantes rechazados")}));
    }
    {
        let mut q = db.prepare("SELECT name,stock FROM products WHERE active=1 AND stock IS NOT NULL AND stock<=min_stock")?;
        let low: Vec<(String, i64)> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.filter_map(Result::ok).collect();
        if !low.is_empty() {
            let names: Vec<String> = low.iter().map(|(n, s)| format!("{n} ({s})")).collect();
            alerts.push(json!({"level":"media","kind":"stock","text": format!("Stock bajo: {}", names.join(", "))}));
        }
    }
    for a in crate::streaming::account_alerts(&db)? {
        alerts.push(a);
    }

    let mut tq = db.prepare(
        "SELECT id,type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min
         FROM tariffs WHERE active=1 ORDER BY type_id, minutes",
    )?;
    let tariffs: Vec<Value> = tq
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "type_id": r.get::<_, i64>(1)?, "name": r.get::<_, String>(2)?,
                "kind": r.get::<_, String>(3)?, "minutes": r.get::<_, i64>(4)?, "price_cents": r.get::<_, i64>(5)?,
                "extra_block_min": r.get::<_, i64>(6)?, "extra_price_cents": r.get::<_, i64>(7)?,
                "tolerance_min": r.get::<_, i64>(8)?,
            }))
        })?
        .filter_map(Result::ok)
        .collect();

    ok(json!({
        "now": ts(t), "sede": setting(&db, "sede_nombre"), "shift_open": current_shift(&db)?.is_some(),
        "registro_obligatorio": setting(&db, "registro_obligatorio").as_deref() == Some("1"),
        "boleta_identificar_desde": setting_i64(&db, "boleta_identificar_desde", 70000),
        "rooms": rooms, "tariffs": tariffs, "alerts": alerts,
    }))
}

// ---------------- check-in ----------------

#[derive(Deserialize, Serialize, Clone)]
pub struct Guest {
    name: String,
    doc_type: String,
    doc: String,
    birthdate: String,
    #[serde(default)]
    nationality: Option<String>,
}

fn age_on(birth: NaiveDate, day: NaiveDate) -> i32 {
    let mut a = day.year() - birth.year();
    if (day.month(), day.day()) < (birth.month(), birth.day()) {
        a -= 1;
    }
    a
}

#[derive(Deserialize)]
pub struct CheckinReq {
    tariff_id: i64,
    #[serde(default)]
    guests: Vec<Guest>,
    pay_mode: String,
    method: Option<String>,
    #[serde(default)]
    receipt: Customer,
}

pub async fn checkin(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<CheckinReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let (number, state, type_id) = room_basic(&db, id)?;
    if state != "libre" {
        return Err(conflict(format!("La {number} no está libre")));
    }
    let (tname, kind, minutes, price, t_type): (String, String, i64, i64, i64) = db
        .query_row(
            "SELECT name,kind,minutes,price_cents,type_id FROM tariffs WHERE id=?1 AND active=1",
            [req.tariff_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?
        .ok_or_else(|| bad("Tarifa no válida"))?;
    if t_type != type_id {
        return Err(bad("La tarifa no corresponde al tipo de habitación"));
    }

    // Registro de huéspedes (Reglamento de Establecimientos de Hospedaje) y bloqueo de menores
    let today = today_pe();
    let registro = setting(&db, "registro_obligatorio").as_deref() == Some("1");
    if registro && req.guests.is_empty() {
        return Err(bad("Registra al menos un huésped (documento y fecha de nacimiento)"));
    }
    for g in &req.guests {
        if g.name.trim().len() < 3 {
            return Err(bad("Falta el nombre completo del huésped"));
        }
        let dt = g.doc_type.to_uppercase();
        let doc_ok = match dt.as_str() {
            "DNI" => g.doc.len() == 8 && g.doc.chars().all(|c| c.is_ascii_digit()),
            "CE" | "PASAPORTE" => (6..=12).contains(&g.doc.len()),
            _ => false,
        };
        if !doc_ok {
            return Err(bad(format!("{dt} no válido: {}", g.doc)));
        }
        let birth = NaiveDate::parse_from_str(&g.birthdate, "%Y-%m-%d").map_err(|_| bad("Fecha de nacimiento no válida"))?;
        if age_on(birth, today) < 18 {
            audit(&db, u.id, "menor_bloqueado", Some(id), "check-in rechazado: huésped menor de edad");
            return Err(forbidden("No se permite el ingreso de menores de edad"));
        }
    }

    if !["adelantado", "al_salir"].contains(&req.pay_mode.as_str()) {
        return Err(bad("Modo de pago no válido"));
    }
    let shift = current_shift(&db)?;
    if req.pay_mode == "adelantado" {
        if shift.is_none() {
            return Err(bad("Abre la caja antes de cobrar"));
        }
        valid_method(req.method.as_deref())?;
    }

    let t = now();
    let due = if kind == "pernocte" {
        // hasta las 08:00 (hora de Perú)
        let local = t.with_timezone(&pe());
        let mut day = local.date_naive();
        if local.hour() >= 8 {
            day += Duration::days(1);
        }
        pe().from_local_datetime(&day.and_hms_opt(8, 0, 0).unwrap()).unwrap().with_timezone(&Utc)
    } else {
        t + Duration::minutes(minutes)
    };

    let guests_enc = if req.guests.is_empty() {
        None
    } else {
        Some(st.key.encrypt(&serde_json::to_string(&req.guests).unwrap()))
    };
    db.execute(
        "INSERT INTO stays(room_id,tariff_id,started_at,due_at,base_cents,pay_mode,guests_enc,guests_count,user_id)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![id, req.tariff_id, ts(t), ts(due), price, req.pay_mode, guests_enc, req.guests.len() as i64, u.id],
    )?;
    let stay_id = db.last_insert_rowid();

    let mut receipt = Value::Null;
    if req.pay_mode == "adelantado" {
        let lines = vec![Line::new(&format!("Servicio de alojamiento {tname}"), 1, price, "gravado")];
        let rid = emit(&db, u.id, &req.receipt.kind, &req.receipt, &lines, Some(stay_id), None, None)?;
        db.execute(
            "INSERT INTO payments(stay_id,receipt_id,shift_id,method,amount_cents,created_at,user_id) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![stay_id, rid, shift.unwrap(), req.method, price, now_s(), u.id],
        )?;
        receipt = receipt_brief(&db, rid)?;
    }
    set_state(&db, id, "ocupada")?;
    audit(&db, u.id, "checkin", Some(id), &format!("{number} · {tname} · {} · {}", soles(price), req.pay_mode));
    ok(json!({ "stay_id": stay_id, "due_at": ts(due), "receipt": receipt }))
}

// ---------------- consumo a la habitación ----------------

#[derive(Deserialize)]
pub struct ChargeReq {
    product_id: i64,
    qty: i64,
}

pub async fn charge(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<ChargeReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    if req.qty < 1 || req.qty > 50 {
        return Err(bad("Cantidad no válida"));
    }
    let db = st.db.lock().unwrap();
    let (number, _, _) = room_basic(&db, id)?;
    let s = open_stay(&db, id)?.ok_or_else(|| conflict(format!("La {number} no tiene turno abierto")))?;
    let (name, price, stock): (String, i64, Option<i64>) = db
        .query_row(
            "SELECT name,price_cents,stock FROM products WHERE id=?1 AND active=1 AND amenity=0",
            [req.product_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| bad("Producto no disponible"))?;
    if let Some(sk) = stock {
        if sk < req.qty {
            return Err(conflict(format!("Solo quedan {sk} de {name}")));
        }
        db.execute("UPDATE products SET stock=stock-?1 WHERE id=?2", params![req.qty, req.product_id])?;
    }
    db.execute(
        "INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?1,?2,?3,?4,'cargo',?5,?6)",
        params![s.id, req.product_id, req.qty, price, now_s(), u.id],
    )?;
    audit(&db, u.id, "cargo", Some(id), &format!("{number} · {} x {name}", req.qty));
    ok(json!({ "ok": true }))
}

// ---------------- check-out ----------------

fn build_quote(conn: &Connection, s: &OpenStay, waive: bool) -> rusqlite::Result<(Value, Vec<Line>, Vec<i64>, i64, i64)> {
    let t = now();
    let (mins_over, blocks, extra) = overtime(parse_ts(&s.due_at), t, s.extra_block_min, s.extra_price_cents, s.tolerance_min);
    let charges = unbilled_charges(conn, s.id)?;
    let mut lines = vec![];
    if s.pay_mode == "al_salir" {
        lines.push(Line::new(&format!("Servicio de alojamiento {}", s.tariff_name), 1, s.base_cents, "gravado"));
    }
    let charged_extra = if waive { 0 } else { extra };
    if charged_extra > 0 {
        lines.push(Line::new(&format!("Tiempo adicional ({} min)", s.extra_block_min), blocks, s.extra_price_cents, "gravado"));
    }
    for c in &charges {
        lines.push(Line::new(&c.1, c.2, c.3, &c.4));
    }
    let due: i64 = lines.iter().map(|l| l.total_cents).sum();
    let q = json!({
        "stay_id": s.id, "tariff": s.tariff_name, "started_at": s.started_at, "due_at": s.due_at,
        "pay_mode": s.pay_mode, "base_cents": s.base_cents, "minutes_over": mins_over, "extra_blocks": blocks,
        "extra_cents": extra, "tolerance_min": s.tolerance_min, "waived": waive,
        "charges": charges.iter().map(|c| json!({"name": c.1, "qty": c.2, "unit_cents": c.3})).collect::<Vec<_>>(),
        "paid_cents": paid(conn, s.id), "to_pay_cents": due, "lines": lines,
    });
    Ok((q, lines, charges.iter().map(|c| c.0).collect(), charged_extra, extra))
}

pub async fn quote(State(st): State<St>, u: User, Path(id): Path<i64>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let (number, _, _) = room_basic(&db, id)?;
    let s = open_stay(&db, id)?.ok_or_else(|| conflict(format!("La {number} no tiene turno abierto")))?;
    let (q, ..) = build_quote(&db, &s, false)?;
    ok(q)
}

#[derive(Deserialize)]
pub struct CheckoutReq {
    method: Option<String>,
    #[serde(default)]
    receipt: Customer,
    #[serde(default)]
    waive: bool,
    waive_pin: Option<String>,
}

pub async fn checkout(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<CheckoutReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let (number, _, _) = room_basic(&db, id)?;
    let s = open_stay(&db, id)?.ok_or_else(|| conflict(format!("La {number} no tiene turno abierto")))?;
    let mut approver = None;
    if req.waive {
        approver = Some(check_admin_pin(&db, req.waive_pin.as_deref())?);
    }
    let (_, lines, sale_ids, charged_extra, full_extra) = build_quote(&db, &s, req.waive)?;
    let total: i64 = lines.iter().map(|l| l.total_cents).sum();

    let mut receipt = Value::Null;
    if total > 0 {
        let shift = current_shift(&db)?.ok_or_else(|| bad("Abre la caja antes de cobrar"))?;
        valid_method(req.method.as_deref())?;
        let rid = emit(&db, u.id, &req.receipt.kind, &req.receipt, &lines, Some(s.id), None, None)?;
        db.execute(
            "INSERT INTO payments(stay_id,receipt_id,shift_id,method,amount_cents,created_at,user_id) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![s.id, rid, shift, req.method, total, now_s(), u.id],
        )?;
        for sid in sale_ids {
            db.execute("UPDATE sales SET receipt_id=?1 WHERE id=?2", params![rid, sid])?;
        }
        receipt = receipt_brief(&db, rid)?;
    }
    let waived = if req.waive { full_extra } else { 0 };
    db.execute(
        "UPDATE stays SET status='cerrada', ended_at=?1, extra_cents=?2, waived_extra_cents=?3 WHERE id=?4",
        params![now_s(), charged_extra, waived, s.id],
    )?;
    set_state(&db, id, "por_limpiar")?;
    if let Some(a) = approver {
        audit(&db, u.id, "condonacion", Some(id), &format!("{number} · tiempo extra {} condonado · autoriza admin {a}", soles(waived)));
    }
    audit(&db, u.id, "checkout", Some(id), &format!("{number} · cobrado {}", soles(total)));
    ok(json!({ "charged_cents": total, "receipt": receipt }))
}

// ---------------- bloqueo / mantenimiento ----------------

#[derive(Deserialize)]
pub struct BlockReq {
    note: String,
}

pub async fn block(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<BlockReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let (number, state, _) = room_basic(&db, id)?;
    if !["libre", "por_limpiar"].contains(&state.as_str()) {
        return Err(conflict(format!("La {number} no se puede bloquear ahora ({state})")));
    }
    if req.note.trim().len() < 3 {
        return Err(bad("Escribe el motivo"));
    }
    db.execute("UPDATE rooms SET note=?1 WHERE id=?2", params![req.note.trim(), id])?;
    db.execute(
        "INSERT INTO incidents(room_id,kind,note,created_at,user_id) VALUES(?1,'otro',?2,?3,?4)",
        params![id, req.note.trim(), now_s(), u.id],
    )?;
    set_state(&db, id, "bloqueada")?;
    audit(&db, u.id, "bloqueo", Some(id), req.note.trim());
    ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
pub struct UnblockReq {
    pin: Option<String>,
}

pub async fn unblock(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<UnblockReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let approver = if u.is_admin() { u.id } else { check_admin_pin(&db, req.pin.as_deref())? };
    let (number, state, _) = room_basic(&db, id)?;
    if state != "bloqueada" {
        return Err(conflict(format!("La {number} no está bloqueada")));
    }
    db.execute(
        "UPDATE incidents SET status='resuelta', resolved_at=?1, resolved_by=?2 WHERE room_id=?3 AND status='abierta'",
        params![now_s(), approver, id],
    )?;
    db.execute("UPDATE rooms SET note=NULL WHERE id=?1", [id])?;
    // tras un mantenimiento siempre se limpia antes de vender
    set_state(&db, id, "por_limpiar")?;
    audit(&db, u.id, "desbloqueo", Some(id), &format!("{number} · autoriza admin {approver}"));
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overtime_rules() {
        let due = Utc::now();
        // dentro de la tolerancia: gratis
        assert_eq!(overtime(due, due + Duration::minutes(9), 30, 1000, 10).2, 0);
        // 11 min: un bloque
        assert_eq!(overtime(due, due + Duration::minutes(11), 30, 1000, 10).2, 1000);
        // 31 min: dos bloques
        assert_eq!(overtime(due, due + Duration::minutes(31), 30, 1000, 10).2, 2000);
        // antes de vencer: nada
        assert_eq!(overtime(due, due - Duration::minutes(5), 30, 1000, 10).2, 0);
    }
    #[test]
    fn ages() {
        let d = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        assert_eq!(age_on(NaiveDate::from_ymd_opt(2008, 12, 8).unwrap(), d), 17);
        assert_eq!(age_on(NaiveDate::from_ymd_opt(2008, 12, 7).unwrap(), d), 18);
    }
}
