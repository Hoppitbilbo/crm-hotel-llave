//! Productos, stock y venta directa. Sin frigobar: todo pasa por la caja.

use crate::auth::User;
use crate::cash::{current_shift, valid_method};
use crate::sunat::{emit, receipt_brief, Customer, Line};
use crate::util::{audit, bad, conflict, now_s, ok, soles, Res};
use crate::St;
use axum::{
    extract::{Path, State},
    Json,
};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

pub async fn list(State(st): State<St>, u: User) -> Res {
    u.require(&["admin", "recepcion", "limpieza"])?;
    let db = st.db.lock().unwrap();
    let mut q = db.prepare(
        "SELECT id,name,category,price_cents,stock,min_stock,igv,amenity,active FROM products ORDER BY category,name",
    )?;
    let rows: Vec<Value> = q
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "category": r.get::<_, String>(2)?,
                "price_cents": r.get::<_, i64>(3)?, "stock": r.get::<_, Option<i64>>(4)?,
                "min_stock": r.get::<_, i64>(5)?, "igv": r.get::<_, String>(6)?,
                "amenity": r.get::<_, i64>(7)? == 1, "active": r.get::<_, i64>(8)? == 1,
            }))
        })?
        .filter_map(Result::ok)
        .collect();
    ok(json!({ "products": rows }))
}

#[derive(Deserialize)]
pub struct ProductReq {
    id: Option<i64>,
    name: String,
    category: String,
    price_cents: i64,
    stock: Option<i64>,
    min_stock: i64,
    igv: String,
    #[serde(default)]
    amenity: bool,
    #[serde(default = "yes")]
    active: bool,
}
fn yes() -> bool {
    true
}

pub async fn upsert(State(st): State<St>, u: User, Json(p): Json<ProductReq>) -> Res {
    u.require(&["admin"])?;
    if p.name.trim().is_empty() || p.price_cents < 0 || !["gravado", "exonerado"].contains(&p.igv.as_str()) {
        return Err(bad("Datos del producto no válidos"));
    }
    let db = st.db.lock().unwrap();
    let id = match p.id {
        Some(id) => {
            db.execute(
                "UPDATE products SET name=?1,category=?2,price_cents=?3,min_stock=?4,igv=?5,amenity=?6,active=?7 WHERE id=?8",
                params![p.name.trim(), p.category, p.price_cents, p.min_stock, p.igv, p.amenity as i64, p.active as i64, id],
            )?;
            id
        }
        None => {
            db.execute(
                "INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity,active) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![p.name.trim(), p.category, p.price_cents, p.stock, p.min_stock, p.igv, p.amenity as i64, p.active as i64],
            )?;
            db.last_insert_rowid()
        }
    };
    audit(&db, u.id, "producto", None, &format!("{} · {}", p.name.trim(), soles(p.price_cents)));
    ok(json!({ "id": id }))
}

#[derive(Deserialize)]
pub struct StockReq {
    delta: i64,
    reason: String,
}

/// Ingreso por compra (+) o merma (−). Siempre con motivo y en auditoría.
pub async fn adjust_stock(State(st): State<St>, u: User, Path(id): Path<i64>, Json(r): Json<StockReq>) -> Res {
    u.require(&["admin"])?;
    if r.delta == 0 || r.reason.trim().len() < 3 {
        return Err(bad("Indica cantidad y motivo"));
    }
    let db = st.db.lock().unwrap();
    let (name, stock): (String, Option<i64>) = db
        .query_row("SELECT name,stock FROM products WHERE id=?1", [id], |x| Ok((x.get(0)?, x.get(1)?)))
        .optional()?
        .ok_or_else(|| bad("Producto no encontrado"))?;
    let Some(s) = stock else { return Err(bad("Este producto no controla stock")) };
    if s + r.delta < 0 {
        return Err(conflict("El stock no puede quedar negativo"));
    }
    db.execute("UPDATE products SET stock=stock+?1 WHERE id=?2", params![r.delta, id])?;
    audit(&db, u.id, "stock", None, &format!("{name} {:+} · {}", r.delta, r.reason.trim()));
    ok(json!({ "stock": s + r.delta }))
}

#[derive(Deserialize)]
pub struct Item {
    product_id: i64,
    qty: i64,
}

#[derive(Deserialize)]
pub struct DirectSaleReq {
    items: Vec<Item>,
    method: Option<String>,
    #[serde(default)]
    receipt: Customer,
}

pub async fn direct_sale(State(st): State<St>, u: User, Json(req): Json<DirectSaleReq>) -> Res {
    u.require(&["admin", "recepcion"])?;
    if req.items.is_empty() {
        return Err(bad("El carrito está vacío"));
    }
    let mut db = st.db.lock().unwrap();
    let shift = current_shift(&db)?.ok_or_else(|| bad("Abre la caja antes de cobrar"))?;
    valid_method(req.method.as_deref())?;
    let tx = db.transaction()?;
    let mut lines = vec![];
    let mut rows = vec![];
    for it in &req.items {
        if it.qty < 1 || it.qty > 100 {
            return Err(bad("Cantidad no válida"));
        }
        let (name, price, stock, igv): (String, i64, Option<i64>, String) = tx
            .query_row(
                "SELECT name,price_cents,stock,igv FROM products WHERE id=?1 AND active=1 AND amenity=0",
                [it.product_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or_else(|| bad("Producto no disponible"))?;
        if let Some(s) = stock {
            if s < it.qty {
                return Err(conflict(format!("Solo quedan {s} de {name}")));
            }
            tx.execute("UPDATE products SET stock=stock-?1 WHERE id=?2", params![it.qty, it.product_id])?;
        }
        lines.push(Line::new(&name, it.qty, price, &igv));
        rows.push((it.product_id, it.qty, price));
    }
    let total: i64 = lines.iter().map(|l| l.total_cents).sum();
    let rid = emit(&tx, u.id, &req.receipt.kind, &req.receipt, &lines, None, None, None)?;
    for (pid, qty, price) in rows {
        tx.execute(
            "INSERT INTO sales(product_id,qty,unit_cents,mode,receipt_id,created_at,user_id) VALUES(?1,?2,?3,'directa',?4,?5,?6)",
            params![pid, qty, price, rid, now_s(), u.id],
        )?;
    }
    tx.execute(
        "INSERT INTO payments(receipt_id,shift_id,method,amount_cents,created_at,user_id) VALUES(?1,?2,?3,?4,?5,?6)",
        params![rid, shift, req.method, total, now_s(), u.id],
    )?;
    audit(&tx, u.id, "venta_directa", None, &format!("{} ítems · {}", lines.len(), soles(total)));
    let brief = receipt_brief(&tx, rid)?;
    tx.commit()?;
    ok(json!({ "receipt": brief }))
}
