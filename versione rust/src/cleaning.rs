//! Limpieza: la habitación vuelve a la venta solo con la checklist cerrada.

use crate::auth::User;
use crate::util::{audit, bad, conflict, forbidden, not_found, now, now_s, ok, parse_ts, AppError, Res};
use crate::St;
use axum::{
    extract::{Path, Query, State},
    http::header,
    response::IntoResponse,
    Json,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

pub async fn queue(State(st): State<St>, u: User) -> Res {
    u.require(&["admin", "limpieza", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let t = now();
    let free: i64 = db.query_row("SELECT COUNT(*) FROM rooms WHERE state='libre'", [], |r| r.get(0))?;
    let mut q = db.prepare(
        "SELECT r.id,r.number,r.name,rt.name,rt.jacuzzi,r.state_since FROM rooms r JOIN room_types rt ON rt.id=r.type_id
         WHERE r.state='por_limpiar' ORDER BY r.state_since",
    )?;
    let to_clean: Vec<Value> = q
        .query_map([], |r| {
            let since: String = r.get(5)?;
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "number": r.get::<_, String>(1)?, "name": r.get::<_, Option<String>>(2)?,
                "type": r.get::<_, String>(3)?, "jacuzzi": r.get::<_, i64>(4)? == 1,
                "waiting_min": (t - parse_ts(&since)).num_minutes(), "priority": free == 0,
            }))
        })?
        .filter_map(Result::ok)
        .collect();
    let mut q = db.prepare(
        "SELECT c.id,r.number,u.name,c.user_id,c.started_at,c.orphan FROM cleanings c
         JOIN rooms r ON r.id=c.room_id JOIN users u ON u.id=c.user_id WHERE c.finished_at IS NULL ORDER BY c.started_at",
    )?;
    let in_progress: Vec<Value> = q
        .query_map([], |r| {
            let started: String = r.get(4)?;
            Ok(json!({
                "cleaning_id": r.get::<_, i64>(0)?, "number": r.get::<_, String>(1)?, "by": r.get::<_, String>(2)?,
                "mine": r.get::<_, i64>(3)? == u.id, "minutes": (t - parse_ts(&started)).num_minutes(),
                "orphan": r.get::<_, i64>(5)? == 1,
            }))
        })?
        .filter_map(Result::ok)
        .collect();
    let mut q = db.prepare("SELECT id,number FROM rooms WHERE state='libre' ORDER BY id")?;
    let free_rooms: Vec<Value> = q
        .query_map([], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "number": r.get::<_, String>(1)?})))?
        .filter_map(Result::ok)
        .collect();
    ok(json!({ "free_count": free, "to_clean": to_clean, "in_progress": in_progress, "free_rooms": free_rooms }))
}

fn has_active(conn: &rusqlite::Connection, user_id: i64) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT id FROM cleanings WHERE user_id=?1 AND finished_at IS NULL LIMIT 1",
        [user_id],
        |r| r.get(0),
    )
    .optional()
}

#[derive(Deserialize)]
pub struct StartReq {
    room_id: i64,
}

pub async fn start(State(st): State<St>, u: User, Json(req): Json<StartReq>) -> Res {
    u.require(&["admin", "limpieza"])?;
    let db = st.db.lock().unwrap();
    if let Some(c) = has_active(&db, u.id)? {
        return Err(conflict(format!("Ya tienes una limpieza en curso (#{c})")));
    }
    let (number, state): (String, String) = db
        .query_row("SELECT number,state FROM rooms WHERE id=?1", [req.room_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| not_found("Habitación no encontrada"))?;
    if state != "por_limpiar" {
        return Err(conflict(format!("La {number} no está por limpiar")));
    }
    let stay: Option<i64> = db
        .query_row(
            "SELECT s.id FROM stays s WHERE s.room_id=?1 AND s.status='cerrada'
               AND NOT EXISTS (SELECT 1 FROM cleanings c WHERE c.stay_id=s.id) ORDER BY s.ended_at DESC LIMIT 1",
            [req.room_id],
            |r| r.get(0),
        )
        .optional()?;
    db.execute(
        "INSERT INTO cleanings(room_id,stay_id,user_id,started_at) VALUES(?1,?2,?3,?4)",
        params![req.room_id, stay, u.id, now_s()],
    )?;
    let id = db.last_insert_rowid();
    db.execute("UPDATE rooms SET state='limpiando', state_since=?1 WHERE id=?2", params![now_s(), req.room_id])?;
    audit(&db, u.id, "limpieza_inicio", Some(req.room_id), &number);
    ok(json!({ "cleaning_id": id }))
}

#[derive(Deserialize)]
pub struct OrphanReq {
    room_id: i64,
    #[serde(default)]
    note: String,
}

/// Una habitación "libre" que se encuentra usada = posible turno no registrado.
pub async fn orphan(State(st): State<St>, u: User, Json(req): Json<OrphanReq>) -> Res {
    u.require(&["admin", "limpieza"])?;
    let db = st.db.lock().unwrap();
    if let Some(c) = has_active(&db, u.id)? {
        return Err(conflict(format!("Ya tienes una limpieza en curso (#{c})")));
    }
    let (number, state): (String, String) = db
        .query_row("SELECT number,state FROM rooms WHERE id=?1", [req.room_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| not_found("Habitación no encontrada"))?;
    if state != "libre" {
        return Err(conflict(format!("La {number} no figura como libre")));
    }
    db.execute(
        "INSERT INTO cleanings(room_id,user_id,started_at,orphan,note) VALUES(?1,?2,?3,1,?4)",
        params![req.room_id, u.id, now_s(), req.note.trim()],
    )?;
    let id = db.last_insert_rowid();
    db.execute("UPDATE rooms SET state='limpiando', state_since=?1 WHERE id=?2", params![now_s(), req.room_id])?;
    audit(&db, u.id, "limpieza_sin_turno", Some(req.room_id), &format!("{number} figuraba libre y estaba usada. {}", req.note.trim()));
    ok(json!({ "cleaning_id": id }))
}

pub async fn detail(State(st): State<St>, u: User, Path(id): Path<i64>) -> Res {
    u.require(&["admin", "limpieza", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let (room_id, number, name, jac, tv, started, finished, orphan, owner): (i64, String, Option<String>, i64, i64, String, Option<String>, i64, i64) = db
        .query_row(
            "SELECT r.id,r.number,r.name,rt.jacuzzi,rt.has_tv,c.started_at,c.finished_at,c.orphan,c.user_id
             FROM cleanings c JOIN rooms r ON r.id=c.room_id JOIN room_types rt ON rt.id=r.type_id WHERE c.id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?)),
        )
        .optional()?
        .ok_or_else(|| not_found("Limpieza no encontrada"))?;
    let mut q = db.prepare(
        "SELECT i.id,i.label,i.critical,i.photo,i.scope,cr.status,cr.reason FROM checklist_items i
         LEFT JOIN cleaning_results cr ON cr.item_id=i.id AND cr.cleaning_id=?1 ORDER BY i.sort",
    )?;
    let items: Vec<Value> = q
        .query_map([id], |r| {
            Ok((
                r.get::<_, String>(4)?,
                json!({
                    "id": r.get::<_, i64>(0)?, "label": r.get::<_, String>(1)?, "critical": r.get::<_, i64>(2)? == 1,
                    "photo": r.get::<_, i64>(3)? == 1, "status": r.get::<_, Option<String>>(5)?,
                    "reason": r.get::<_, Option<String>>(6)?,
                }),
            ))
        })?
        .filter_map(Result::ok)
        .filter(|(scope, _)| match scope.as_str() {
            "jacuzzi" => jac == 1,
            "tv" => tv == 1,
            _ => true,
        })
        .map(|(_, v)| v)
        .collect();
    let mut q = db.prepare("SELECT id,item_id FROM photos WHERE cleaning_id=?1 ORDER BY id")?;
    let photos: Vec<Value> = q
        .query_map([id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "item_id": r.get::<_, Option<i64>>(1)?})))?
        .filter_map(Result::ok)
        .collect();
    let mut q = db.prepare("SELECT id,name,stock FROM products WHERE amenity=1 AND active=1")?;
    let amenities: Vec<Value> = q
        .query_map([], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "stock": r.get::<_, Option<i64>>(2)?})))?
        .filter_map(Result::ok)
        .collect();
    ok(json!({
        "id": id, "room_id": room_id, "number": number, "name": name, "jacuzzi": jac == 1,
        "started_at": started, "finished_at": finished, "orphan": orphan == 1, "mine": owner == u.id,
        "items": items, "photos": photos, "amenities": amenities,
    }))
}

#[derive(Deserialize)]
pub struct PhotoReq {
    item_id: Option<i64>,
    data: String,
}

pub async fn photo(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<PhotoReq>) -> Res {
    u.require(&["admin", "limpieza"])?;
    let (mime, b64) = req
        .data
        .strip_prefix("data:")
        .and_then(|s| s.split_once(";base64,"))
        .ok_or_else(|| bad("Formato de imagen no válido"))?;
    if !["image/jpeg", "image/png", "image/webp"].contains(&mime) {
        return Err(bad("Solo fotos JPG, PNG o WEBP"));
    }
    let bytes = B64.decode(b64).map_err(|_| bad("Imagen dañada"))?;
    if bytes.len() > 2_000_000 {
        return Err(bad("Foto demasiado grande"));
    }
    let db = st.db.lock().unwrap();
    let (owner, finished): (i64, Option<String>) = db
        .query_row("SELECT user_id,finished_at FROM cleanings WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| not_found("Limpieza no encontrada"))?;
    if finished.is_some() || (owner != u.id && !u.is_admin()) {
        return Err(forbidden("Esta limpieza no está abierta a tu nombre"));
    }
    db.execute(
        "INSERT INTO photos(cleaning_id,item_id,mime,data,created_at) VALUES(?1,?2,?3,?4,?5)",
        params![id, req.item_id, mime, bytes, now_s()],
    )?;
    ok(json!({ "photo_id": db.last_insert_rowid() }))
}

pub async fn get_photo(State(st): State<St>, u: User, Path(id): Path<i64>) -> Result<impl IntoResponse, AppError> {
    u.require(&["admin", "limpieza", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let (mime, data): (String, Vec<u8>) = db
        .query_row("SELECT mime,data FROM photos WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| not_found("Foto no encontrada"))?;
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=86400".into())], data))
}

#[derive(Deserialize)]
pub struct ResultIn {
    item_id: i64,
    status: String,
    #[serde(default)]
    reason: Option<String>,
}
#[derive(Deserialize)]
pub struct IncidentIn {
    kind: String,
    note: String,
}
#[derive(Deserialize)]
pub struct UsedIn {
    product_id: i64,
    qty: i64,
}
#[derive(Deserialize)]
pub struct FinishReq {
    results: Vec<ResultIn>,
    #[serde(default)]
    incidents: Vec<IncidentIn>,
    #[serde(default)]
    used: Vec<UsedIn>,
}

pub async fn finish(State(st): State<St>, u: User, Path(id): Path<i64>, Json(req): Json<FinishReq>) -> Res {
    u.require(&["admin", "limpieza"])?;
    let mut db = st.db.lock().unwrap();
    let (room_id, number, jac, tv, owner, finished): (i64, String, i64, i64, i64, Option<String>) = db
        .query_row(
            "SELECT r.id,r.number,rt.jacuzzi,rt.has_tv,c.user_id,c.finished_at FROM cleanings c
             JOIN rooms r ON r.id=c.room_id JOIN room_types rt ON rt.id=r.type_id WHERE c.id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?
        .ok_or_else(|| not_found("Limpieza no encontrada"))?;
    if finished.is_some() {
        return Err(conflict("Esta limpieza ya se cerró"));
    }
    if owner != u.id && !u.is_admin() {
        return Err(forbidden("Esta limpieza la empezó otra persona"));
    }

    // ítems que aplican a esta habitación
    let applicable: Vec<(i64, String, bool)> = {
        let mut q = db.prepare("SELECT id,label,critical,scope FROM checklist_items ORDER BY sort")?;
        let v = q
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? == 1, r.get::<_, String>(3)?)))?
            .filter_map(Result::ok)
            .filter(|(_, _, _, s)| match s.as_str() {
                "jacuzzi" => jac == 1,
                "tv" => tv == 1,
                _ => true,
            })
            .map(|(a, b, c, _)| (a, b, c))
            .collect();
        v
    };
    let mut failed_critical = vec![];
    for (item, label, critical) in &applicable {
        let r = req
            .results
            .iter()
            .find(|r| r.item_id == *item)
            .ok_or_else(|| bad(format!("Falta responder: {label}")))?;
        if !["hecho", "no_hecho", "no_aplica"].contains(&r.status.as_str()) {
            return Err(bad("Estado no válido"));
        }
        if r.status == "no_hecho" {
            if r.reason.as_deref().map(str::trim).unwrap_or("").len() < 3 {
                return Err(bad(format!("Explica por qué no se hizo: {label}")));
            }
            if *critical {
                failed_critical.push(label.clone());
            }
        }
    }
    for inc in &req.incidents {
        if !["dano", "faltante", "objeto", "tv", "otro"].contains(&inc.kind.as_str()) || inc.note.trim().len() < 3 {
            return Err(bad("Revisa los reportes: tipo y descripción"));
        }
    }

    let tx = db.transaction()?;
    for r in &req.results {
        if applicable.iter().any(|(i, ..)| *i == r.item_id) {
            tx.execute(
                "INSERT OR REPLACE INTO cleaning_results(cleaning_id,item_id,status,reason) VALUES(?1,?2,?3,?4)",
                params![id, r.item_id, r.status, r.reason.as_deref().map(str::trim)],
            )?;
        }
    }
    for inc in &req.incidents {
        tx.execute(
            "INSERT INTO incidents(room_id,cleaning_id,kind,note,created_at,user_id) VALUES(?1,?2,?3,?4,?5,?6)",
            params![room_id, id, inc.kind, inc.note.trim(), now_s(), u.id],
        )?;
    }
    for used in &req.used {
        if used.qty < 1 {
            continue;
        }
        let ok_amenity: Option<i64> = tx
            .query_row("SELECT id FROM products WHERE id=?1 AND amenity=1", [used.product_id], |r| r.get(0))
            .optional()?;
        if ok_amenity.is_some() {
            tx.execute("UPDATE products SET stock=MAX(COALESCE(stock,0)-?1,0) WHERE id=?2", params![used.qty, used.product_id])?;
            tx.execute(
                "INSERT INTO sales(product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?1,?2,0,'interno',?3,?4)",
                params![used.product_id, used.qty, now_s(), u.id],
            )?;
        }
    }
    let result = if failed_critical.is_empty() { "libre" } else { "bloqueada" };
    if result == "bloqueada" {
        let note = format!("Limpieza incompleta: {}", failed_critical.join(", "));
        tx.execute(
            "INSERT INTO incidents(room_id,cleaning_id,kind,note,created_at,user_id) VALUES(?1,?2,'limpieza',?3,?4,?5)",
            params![room_id, id, note, now_s(), u.id],
        )?;
        tx.execute("UPDATE rooms SET note=?1 WHERE id=?2", params![note, room_id])?;
    }
    tx.execute("UPDATE cleanings SET finished_at=?1, result=?2 WHERE id=?3", params![now_s(), result, id])?;
    tx.execute("UPDATE rooms SET state=?1, state_since=?2 WHERE id=?3", params![result, now_s(), room_id])?;
    audit(&tx, u.id, "limpieza_fin", Some(room_id), &format!("{number} → {result}"));
    tx.commit()?;
    ok(json!({ "result": result, "failed_critical": failed_critical }))
}

#[derive(Deserialize)]
pub struct IncQ {
    status: Option<String>,
}

pub async fn incidents(State(st): State<St>, u: User, Query(q): Query<IncQ>) -> Res {
    u.require(&["admin", "recepcion", "limpieza"])?;
    let db = st.db.lock().unwrap();
    let status = q.status.unwrap_or_else(|| "abierta".into());
    let mut s = db.prepare(
        "SELECT i.id,r.number,i.kind,i.note,i.created_at,u.name,i.cleaning_id,i.room_id FROM incidents i
         JOIN rooms r ON r.id=i.room_id JOIN users u ON u.id=i.user_id WHERE i.status=?1 ORDER BY i.id DESC LIMIT 200",
    )?;
    let rows: Vec<Value> = s
        .query_map([status], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "number": r.get::<_, String>(1)?, "kind": r.get::<_, String>(2)?,
                "note": r.get::<_, String>(3)?, "created_at": r.get::<_, String>(4)?, "by": r.get::<_, String>(5)?,
                "cleaning_id": r.get::<_, Option<i64>>(6)?, "room_id": r.get::<_, i64>(7)?,
            }))
        })?
        .filter_map(Result::ok)
        .collect();
    ok(json!({ "incidents": rows }))
}

pub async fn resolve_incident(State(st): State<St>, u: User, Path(id): Path<i64>) -> Res {
    u.require(&["admin", "recepcion"])?;
    let db = st.db.lock().unwrap();
    let n = db.execute(
        "UPDATE incidents SET status='resuelta', resolved_at=?1, resolved_by=?2 WHERE id=?3 AND status='abierta'",
        params![now_s(), u.id, id],
    )?;
    if n == 0 {
        return Err(not_found("Reporte no encontrado o ya resuelto"));
    }
    audit(&db, u.id, "reporte_resuelto", None, &format!("reporte {id}"));
    ok(json!({ "ok": true }))
}
