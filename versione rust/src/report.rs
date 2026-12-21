//! Resumen del día para el dueño y registro de auditoría.

use crate::auth::User;
use crate::util::{day_range, ok, parse_ts, pe, today_pe, Res};
use crate::St;
use axum::extract::{Query, State};
use chrono::{NaiveDate, Timelike};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
pub struct DayQ {
    date: Option<String>,
}

pub async fn today(State(st): State<St>, u: User, Query(q): Query<DayQ>) -> Res {
    u.require(&["admin"])?;
    let day = q
        .date
        .and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok())
        .unwrap_or_else(today_pe);
    let (d0, d1) = day_range(day);
    let db = st.db.lock().unwrap();
    let one = |sql: &str| -> i64 { db.query_row(sql, params![d0, d1], |r| r.get(0)).unwrap_or(0) };

    let mut by_method = serde_json::Map::new();
    {
        let mut s = db.prepare(
            "SELECT method, SUM(amount_cents), COUNT(*) FROM payments WHERE created_at>=?1 AND created_at<?2 GROUP BY method",
        )?;
        for r in s.query_map(params![d0, d1], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
            let (m, c, n) = r?;
            by_method.insert(m, json!({"cents": c, "count": n}));
        }
    }
    let income = one("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE created_at>=?1 AND created_at<?2");
    let products = one(
        "SELECT COALESCE(SUM(qty*unit_cents),0) FROM sales WHERE mode IN ('cargo','directa') AND created_at>=?1 AND created_at<?2",
    );
    let stays = one("SELECT COUNT(*) FROM stays WHERE started_at>=?1 AND started_at<?2");
    let rooms: i64 = db.query_row("SELECT COUNT(*) FROM rooms", [], |r| r.get(0))?;

    // turnos por hora (hora de Perú) → curva de demanda
    let mut hours = vec![0i64; 24];
    {
        let mut s = db.prepare("SELECT started_at FROM stays WHERE started_at>=?1 AND started_at<?2")?;
        for r in s.query_map(params![d0, d1], |r| r.get::<_, String>(0))? {
            let h = parse_ts(&r?).with_timezone(&pe()).hour() as usize;
            hours[h] += 1;
        }
    }

    let mut per_room = vec![];
    {
        let mut s = db.prepare(
            "SELECT r.number, COUNT(s.id) FROM rooms r LEFT JOIN stays s ON s.room_id=r.id AND s.started_at>=?1 AND s.started_at<?2
             GROUP BY r.id ORDER BY r.id",
        )?;
        for r in s.query_map(params![d0, d1], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (n, c) = r?;
            per_room.push(json!({"number": n, "stays": c}));
        }
    }

    let mut cleaners = vec![];
    {
        let mut s = db.prepare(
            "SELECT u.name, COUNT(c.id),
                    AVG((julianday(c.finished_at)-julianday(c.started_at))*1440),
                    (SELECT COUNT(*) FROM cleaning_results cr JOIN cleanings c2 ON c2.id=cr.cleaning_id
                      WHERE c2.user_id=u.id AND cr.status='no_hecho' AND c2.started_at>=?1 AND c2.started_at<?2)
             FROM cleanings c JOIN users u ON u.id=c.user_id
             WHERE c.finished_at IS NOT NULL AND c.started_at>=?1 AND c.started_at<?2 GROUP BY u.id",
        )?;
        for r in s.query_map(params![d0, d1], |r| {
            Ok(json!({"name": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?,
                      "avg_min": r.get::<_, Option<f64>>(2)?.map(|x| x.round()), "skipped": r.get::<_, i64>(3)?}))
        })? {
            cleaners.push(r?);
        }
    }
    let avg_clean: Option<f64> = db.query_row(
        "SELECT AVG((julianday(finished_at)-julianday(started_at))*1440) FROM cleanings
         WHERE finished_at IS NOT NULL AND started_at>=?1 AND started_at<?2",
        params![d0, d1],
        |r| r.get(0),
    )?;

    let mut shifts = vec![];
    {
        let mut s = db.prepare(
            "SELECT u.name, c.opened_at, c.closed_at, c.expected_cents, c.counted_cents FROM cash_shifts c
             JOIN users u ON u.id=COALESCE(c.closed_by,c.user_id) WHERE c.closed_at>=?1 AND c.closed_at<?2 ORDER BY c.id",
        )?;
        for r in s.query_map(params![d0, d1], |r| {
            let e: i64 = r.get(3)?;
            let c: i64 = r.get(4)?;
            Ok(json!({"by": r.get::<_, String>(0)?, "opened_at": r.get::<_, String>(1)?, "closed_at": r.get::<_, String>(2)?,
                      "expected_cents": e, "counted_cents": c, "difference_cents": c - e}))
        })? {
            shifts.push(r?);
        }
    }

    let mut top = vec![];
    {
        let mut s = db.prepare(
            "SELECT p.name, SUM(s.qty), SUM(s.qty*s.unit_cents) FROM sales s JOIN products p ON p.id=s.product_id
             WHERE s.mode IN ('cargo','directa') AND s.created_at>=?1 AND s.created_at<?2 GROUP BY p.id ORDER BY 3 DESC LIMIT 5",
        )?;
        for r in s.query_map(params![d0, d1], |r| {
            Ok(json!({"name": r.get::<_, String>(0)?, "qty": r.get::<_, i64>(1)?, "cents": r.get::<_, i64>(2)?}))
        })? {
            top.push(r?);
        }
    }

    ok(json!({
        "date": day.to_string(),
        "income_cents": income, "products_cents": products, "by_method": Value::Object(by_method),
        "stays": stays, "rooms": rooms,
        "rotation": if rooms > 0 { (stays as f64 / rooms as f64 * 10.0).round() / 10.0 } else { 0.0 },
        "avg_ticket_cents": if stays > 0 { income / stays } else { 0 },
        "hours": hours, "per_room": per_room,
        "cleanings": one("SELECT COUNT(*) FROM cleanings WHERE finished_at IS NOT NULL AND started_at>=?1 AND started_at<?2"),
        "avg_clean_min": avg_clean.map(|x| x.round()),
        "cleaners": cleaners,
        "orphan_cleanings": one("SELECT COUNT(*) FROM cleanings WHERE orphan=1 AND started_at>=?1 AND started_at<?2"),
        "waived_cents": one("SELECT COALESCE(SUM(waived_extra_cents),0) FROM stays WHERE ended_at>=?1 AND ended_at<?2"),
        "extra_cents": one("SELECT COALESCE(SUM(extra_cents),0) FROM stays WHERE ended_at>=?1 AND ended_at<?2"),
        "voids": one("SELECT COUNT(*) FROM receipts WHERE kind='nota_credito' AND created_at>=?1 AND created_at<?2"),
        "minors_blocked": one("SELECT COUNT(*) FROM audit WHERE action='menor_bloqueado' AND at>=?1 AND at<?2"),
        "receipts_pending": one("SELECT COUNT(*) FROM receipts WHERE status='pendiente' AND created_at>=?1 AND created_at<?2"),
        "receipts_total": one("SELECT COUNT(*) FROM receipts WHERE created_at>=?1 AND created_at<?2"),
        "shifts": shifts, "top_products": top,
    }))
}

#[derive(Deserialize)]
pub struct AuditQ {
    action: Option<String>,
    limit: Option<i64>,
}

pub async fn audit_log(State(st): State<St>, u: User, Query(q): Query<AuditQ>) -> Res {
    u.require(&["admin"])?;
    let db = st.db.lock().unwrap();
    let mut s = db.prepare(
        "SELECT a.id,a.at,u.name,a.action,r.number,a.detail FROM audit a JOIN users u ON u.id=a.user_id
         LEFT JOIN rooms r ON r.id=a.room_id WHERE (?1 IS NULL OR a.action=?1) ORDER BY a.id DESC LIMIT ?2",
    )?;
    let rows: Vec<Value> = s
        .query_map(params![q.action, q.limit.unwrap_or(150).clamp(1, 1000)], |r| {
            Ok(json!({"id": r.get::<_, i64>(0)?, "at": r.get::<_, String>(1)?, "user": r.get::<_, String>(2)?,
                      "action": r.get::<_, String>(3)?, "room": r.get::<_, Option<String>>(4)?, "detail": r.get::<_, String>(5)?}))
        })?
        .filter_map(Result::ok)
        .collect();
    ok(json!({ "audit": rows }))
}
