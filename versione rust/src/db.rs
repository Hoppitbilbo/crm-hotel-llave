use crate::crypto::Key;
use crate::util::{now, ts};
use chrono::Duration;
use rusqlite::{params, Connection};

const SCHEMA: &str = r#"
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','recepcion','limpieza')),
  pin_hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1);

CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS room_types(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, jacuzzi INTEGER NOT NULL DEFAULT 0, has_tv INTEGER NOT NULL DEFAULT 1);

CREATE TABLE IF NOT EXISTS rooms(
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, name TEXT,
  type_id INTEGER NOT NULL REFERENCES room_types(id),
  state TEXT NOT NULL DEFAULT 'libre'
    CHECK(state IN ('libre','ocupada','por_limpiar','limpiando','bloqueada')),
  state_since TEXT NOT NULL, note TEXT);

CREATE TABLE IF NOT EXISTS tariffs(
  id INTEGER PRIMARY KEY, type_id INTEGER NOT NULL REFERENCES room_types(id),
  name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'bloque' CHECK(kind IN ('bloque','pernocte')),
  minutes INTEGER NOT NULL, price_cents INTEGER NOT NULL,
  extra_block_min INTEGER NOT NULL, extra_price_cents INTEGER NOT NULL,
  tolerance_min INTEGER NOT NULL DEFAULT 10, active INTEGER NOT NULL DEFAULT 1);

CREATE TABLE IF NOT EXISTS stays(
  id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id),
  tariff_id INTEGER NOT NULL REFERENCES tariffs(id),
  started_at TEXT NOT NULL, due_at TEXT NOT NULL, ended_at TEXT,
  base_cents INTEGER NOT NULL, extra_cents INTEGER NOT NULL DEFAULT 0,
  waived_extra_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'abierta' CHECK(status IN ('abierta','cerrada')),
  pay_mode TEXT NOT NULL CHECK(pay_mode IN ('adelantado','al_salir')),
  guests_enc TEXT, guests_count INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL REFERENCES users(id));

CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'producto',
  price_cents INTEGER NOT NULL, stock INTEGER, min_stock INTEGER NOT NULL DEFAULT 0,
  igv TEXT NOT NULL DEFAULT 'gravado' CHECK(igv IN ('gravado','exonerado')),
  amenity INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);

CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY, stay_id INTEGER REFERENCES stays(id), product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL, unit_cents INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('cargo','directa','interno')),
  receipt_id INTEGER, created_at TEXT NOT NULL, user_id INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS cash_shifts(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, opened_at TEXT NOT NULL, opening_cents INTEGER NOT NULL,
  closed_at TEXT, closed_by INTEGER, counted_cents INTEGER, expected_cents INTEGER);

CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY, stay_id INTEGER REFERENCES stays(id), receipt_id INTEGER,
  shift_id INTEGER NOT NULL REFERENCES cash_shifts(id),
  method TEXT NOT NULL CHECK(method IN ('efectivo','yape','plin','tarjeta')),
  amount_cents INTEGER NOT NULL, created_at TEXT NOT NULL, user_id INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS receipts(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('boleta','factura','nota_credito')),
  series TEXT NOT NULL, number INTEGER NOT NULL,
  stay_id INTEGER, ref_receipt_id INTEGER, reason TEXT,
  customer_doc_type TEXT, customer_doc TEXT, customer_name TEXT,
  total_cents INTEGER NOT NULL, taxable_cents INTEGER NOT NULL, igv_cents INTEGER NOT NULL,
  exonerated_cents INTEGER NOT NULL DEFAULT 0, lines_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendiente' CHECK(status IN ('pendiente','aceptado','rechazado')),
  provider_ref TEXT, provider_msg TEXT, voided INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, sent_at TEXT, user_id INTEGER NOT NULL,
  UNIQUE(series, number));

CREATE TABLE IF NOT EXISTS checklist_items(
  id INTEGER PRIMARY KEY, label TEXT NOT NULL, critical INTEGER NOT NULL DEFAULT 0,
  photo INTEGER NOT NULL DEFAULT 0, scope TEXT NOT NULL DEFAULT 'todas'
    CHECK(scope IN ('todas','jacuzzi','tv')), sort INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS cleanings(
  id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), stay_id INTEGER REFERENCES stays(id),
  user_id INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  result TEXT CHECK(result IN ('libre','bloqueada')), orphan INTEGER NOT NULL DEFAULT 0, note TEXT);

CREATE TABLE IF NOT EXISTS cleaning_results(
  cleaning_id INTEGER NOT NULL REFERENCES cleanings(id), item_id INTEGER NOT NULL REFERENCES checklist_items(id),
  status TEXT NOT NULL CHECK(status IN ('hecho','no_hecho','no_aplica')), reason TEXT,
  PRIMARY KEY(cleaning_id, item_id));

CREATE TABLE IF NOT EXISTS photos(
  id INTEGER PRIMARY KEY, cleaning_id INTEGER NOT NULL REFERENCES cleanings(id), item_id INTEGER,
  mime TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS incidents(
  id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), cleaning_id INTEGER,
  kind TEXT NOT NULL CHECK(kind IN ('dano','faltante','objeto','tv','limpieza','otro')),
  note TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'abierta' CHECK(status IN ('abierta','resuelta')),
  created_at TEXT NOT NULL, user_id INTEGER NOT NULL, resolved_at TEXT, resolved_by INTEGER);

CREATE TABLE IF NOT EXISTS streaming_accounts(
  id INTEGER PRIMARY KEY, service TEXT NOT NULL, login TEXT NOT NULL, secret_enc TEXT,
  plan TEXT, screens INTEGER NOT NULL DEFAULT 1, renews_on TEXT NOT NULL,
  monthly_cents INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, note TEXT);

CREATE TABLE IF NOT EXISTS room_streaming(
  room_id INTEGER NOT NULL REFERENCES rooms(id), account_id INTEGER NOT NULL REFERENCES streaming_accounts(id) ON DELETE CASCADE,
  PRIMARY KEY(room_id, account_id));

CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, user_id INTEGER NOT NULL, action TEXT NOT NULL,
  room_id INTEGER, detail TEXT NOT NULL DEFAULT '');

CREATE INDEX IF NOT EXISTS ix_stays_room ON stays(room_id, status);
CREATE INDEX IF NOT EXISTS ix_receipts_status ON receipts(status);
CREATE INDEX IF NOT EXISTS ix_payments_shift ON payments(shift_id);
CREATE INDEX IF NOT EXISTS ix_audit_at ON audit(at);

-- El registro de auditoría no se edita ni se borra.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit es inmutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit es inmutable'); END;
"#;

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(SCHEMA)
}

pub fn is_empty(conn: &Connection) -> bool {
    conn.query_row("SELECT COUNT(*) FROM users", [], |r| r.get::<_, i64>(0)).unwrap_or(0) == 0
}

pub fn seed(conn: &Connection) -> rusqlite::Result<()> {
    let n = crate::util::now_s();
    let settings = [
        ("sede_nombre", "Sede Centro"),
        ("razon_social", "INVERSIONES DEMO S.A.C."),
        ("nombre_comercial", "Hotel Casa Alameda"),
        ("ruc", "20601234565"),
        ("serie_boleta", "B001"),
        ("serie_factura", "F001"),
        ("serie_nc_boleta", "BC01"),
        ("serie_nc_factura", "FC01"),
        ("pse_online", "1"),
        ("plazo_boleta_dias", "5"),
        ("plazo_factura_dias", "1"),
        ("limpieza_max_min", "20"),
        ("aviso_vencimiento_min", "10"),
        ("registro_obligatorio", "1"),
        ("boleta_identificar_desde", "70000"),
    ];
    for (k, v) in settings {
        conn.execute("INSERT OR IGNORE INTO settings(key,value) VALUES(?1,?2)", params![k, v])?;
    }

    let users = [
        ("Rosa", "admin", "1234"),
        ("Carla", "recepcion", "1111"),
        ("Doris", "limpieza", "2222"),
        ("Juana", "limpieza", "3333"),
    ];
    for (name, role, pin) in users {
        conn.execute(
            "INSERT INTO users(name,role,pin_hash) VALUES(?1,?2,?3)",
            params![name, role, crate::auth::hash_pin(pin)],
        )?;
    }

    // tipos: 1 simple, 2 jacuzzi, 3 temática, 4 cabina de masaje (sin TV)
    for (name, jac, tv) in [("Simple", 0, 1), ("Jacuzzi", 1, 1), ("Temática", 1, 1), ("Cabina", 0, 0)] {
        conn.execute("INSERT INTO room_types(name,jacuzzi,has_tv) VALUES(?1,?2,?3)", params![name, jac, tv])?;
    }
    let rooms: [(&str, Option<&str>, i64); 12] = [
        ("101", None, 1), ("102", None, 1), ("103", None, 1), ("104", None, 1), ("105", None, 1),
        ("201", None, 2), ("202", None, 2), ("203", None, 2),
        ("204", Some("Selva"), 3), ("205", Some("Andes"), 3),
        ("C1", Some("Cabina 1"), 4), ("C2", Some("Cabina 2"), 4),
    ];
    for (num, name, t) in rooms {
        conn.execute(
            "INSERT INTO rooms(number,name,type_id,state,state_since) VALUES(?1,?2,?3,'libre',?4)",
            params![num, name, t, n],
        )?;
    }

    // (tipo, nombre, kind, minutos, precio, bloque extra, precio extra, tolerancia)
    let tariffs = [
        (1, "3 horas", "bloque", 180, 4000, 30, 1000, 10),
        (1, "6 horas", "bloque", 360, 6000, 30, 1000, 10),
        (1, "Pernocte", "pernocte", 600, 8000, 30, 1000, 10),
        (2, "3 horas", "bloque", 180, 7000, 30, 1500, 10),
        (2, "6 horas", "bloque", 360, 11000, 30, 1500, 10),
        (2, "Pernocte", "pernocte", 600, 14000, 30, 1500, 10),
        (3, "3 horas", "bloque", 180, 9000, 30, 2000, 10),
        (3, "Pernocte", "pernocte", 600, 16000, 30, 2000, 10),
        (4, "Masaje 30 min", "bloque", 30, 5000, 15, 2000, 5),
        (4, "Masaje 60 min", "bloque", 60, 8000, 15, 2000, 5),
    ];
    for t in tariffs {
        conn.execute(
            "INSERT INTO tariffs(type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![t.0, t.1, t.2, t.3, t.4, t.5, t.6, t.7],
        )?;
    }

    // (nombre, categoría, precio, stock, mínimo, igv, amenity)
    let products: [(&str, &str, i64, Option<i64>, i64, &str, i64); 11] = [
        ("Agua 625 ml", "bebida", 300, Some(48), 12, "gravado", 0),
        ("Gaseosa 500 ml", "bebida", 450, Some(36), 12, "gravado", 0),
        ("Cerveza lata", "bebida", 700, Some(30), 12, "gravado", 0),
        ("Energizante", "bebida", 600, Some(5), 6, "gravado", 0),
        ("Snack salado", "snack", 350, Some(25), 8, "gravado", 0),
        ("Chocolate", "snack", 400, Some(20), 8, "gravado", 0),
        ("Preservativos x3", "cuidado", 900, Some(40), 10, "gravado", 0),
        ("Lubricante", "cuidado", 1500, Some(12), 4, "gravado", 0),
        ("Toalla extra", "servicio", 500, None, 0, "gravado", 0),
        ("Decoración romántica", "servicio", 3500, None, 0, "gravado", 0),
        ("Kit amenities (cortesía)", "insumo", 0, Some(120), 30, "gravado", 1),
    ];
    for p in products {
        conn.execute(
            "INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![p.0, p.1, p.2, p.3, p.4, p.5, p.6],
        )?;
    }

    // (texto, crítica, foto, alcance)
    let items = [
        ("Sábanas y fundas cambiadas", 1, 1, "todas"),
        ("Baño y ducha desinfectados", 1, 1, "todas"),
        ("Jacuzzi vaciado y desinfectado", 1, 0, "jacuzzi"),
        ("Basura retirada", 1, 0, "todas"),
        ("Toallas limpias puestas", 1, 0, "todas"),
        ("Amenities repuestos", 0, 0, "todas"),
        ("Piso barrido y trapeado", 0, 0, "todas"),
        ("TV y control funcionan, sesión de huésped cerrada", 0, 0, "tv"),
        ("Ventilación / aire", 0, 0, "todas"),
        ("Revisado por objetos olvidados", 0, 0, "todas"),
    ];
    for (i, (label, crit, photo, scope)) in items.iter().enumerate() {
        conn.execute(
            "INSERT INTO checklist_items(label,critical,photo,scope,sort) VALUES(?1,?2,?3,?4,?5)",
            params![label, crit, photo, scope, i as i64],
        )?;
    }
    Ok(())
}

/// Datos de demostración: caja abierta, turnos en curso, alertas visibles.
pub fn seed_demo(conn: &Connection, key: &Key) -> rusqlite::Result<()> {
    let t = now();
    let ago = |m: i64| ts(t - Duration::minutes(m));
    let room_id = |num: &str| -> i64 {
        conn.query_row("SELECT id FROM rooms WHERE number=?1", [num], |r| r.get(0)).unwrap()
    };
    let tariff = |type_id: i64, name: &str| -> (i64, i64, i64) {
        conn.query_row(
            "SELECT id, minutes, price_cents FROM tariffs WHERE type_id=?1 AND name=?2",
            params![type_id, name],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
    };

    conn.execute(
        "INSERT INTO cash_shifts(user_id,opened_at,opening_cents) VALUES(2,?1,10000)",
        [ago(300)],
    )?;
    let guests = key.encrypt(r#"[{"name":"Huésped de prueba","doc_type":"DNI","doc":"00000000","birthdate":"1990-01-01","nationality":"PE"}]"#);

    // (habitación, tipo, tarifa, minutos transcurridos, modo de pago)
    let open = [
        ("101", 1, "3 horas", 140, "adelantado"),
        ("201", 2, "3 horas", 174, "adelantado"),
        ("203", 2, "3 horas", 205, "al_salir"),
        ("104", 1, "6 horas", 60, "al_salir"),
        ("C1", 4, "Masaje 60 min", 20, "adelantado"),
    ];
    for (num, ty, tname, mins, mode) in open {
        let rid = room_id(num);
        let (tid, tmin, price) = tariff(ty, tname);
        conn.execute(
            "INSERT INTO stays(room_id,tariff_id,started_at,due_at,base_cents,pay_mode,guests_enc,guests_count,user_id)
             VALUES(?1,?2,?3,?4,?5,?6,?7,1,2)",
            params![rid, tid, ago(mins), ts(t - Duration::minutes(mins) + Duration::minutes(tmin)), price, mode, guests],
        )?;
        let sid = conn.last_insert_rowid();
        conn.execute("UPDATE rooms SET state='ocupada', state_since=?1 WHERE id=?2", params![ago(mins), rid])?;
        if mode == "adelantado" {
            let lines = vec![crate::sunat::Line::new(&format!("Servicio de alojamiento {tname}"), 1, price, "gravado")];
            let rec = crate::sunat::emit(conn, 2, "boleta", &crate::sunat::Customer::anon(), &lines, Some(sid), None, None)
                .expect("boleta demo");
            conn.execute(
                "INSERT INTO payments(stay_id,receipt_id,shift_id,method,amount_cents,created_at,user_id) VALUES(?1,?2,1,'efectivo',?3,?4,2)",
                params![sid, rec, price, ago(mins)],
            )?;
        }
    }
    // consumo cargado a la 203
    let r203 = room_id("203");
    let s203: i64 = conn.query_row("SELECT id FROM stays WHERE room_id=?1 AND status='abierta'", [r203], |r| r.get(0))?;
    conn.execute(
        "INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?1,3,2,700,'cargo',?2,2)",
        params![s203, ago(90)],
    )?;
    conn.execute("UPDATE products SET stock=stock-2 WHERE id=3", [])?;

    // 102 terminó hace 12 min → por limpiar
    let r102 = room_id("102");
    let (tid, _, price) = tariff(1, "3 horas");
    conn.execute(
        "INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,status,pay_mode,guests_count,user_id)
         VALUES(?1,?2,?3,?4,?5,?6,'cerrada','al_salir',1,2)",
        params![r102, tid, ago(200), ago(20), ago(12), price],
    )?;
    conn.execute("UPDATE rooms SET state='por_limpiar', state_since=?1 WHERE id=?2", params![ago(12), r102])?;

    // 202 en limpieza hace 24 min (más de lo normal)
    let r202 = room_id("202");
    let (tid, _, price) = tariff(2, "3 horas");
    conn.execute(
        "INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,status,pay_mode,guests_count,user_id)
         VALUES(?1,?2,?3,?4,?5,?6,'cerrada','al_salir',1,2)",
        params![r202, tid, ago(230), ago(50), ago(30), price],
    )?;
    let s202 = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO cleanings(room_id,stay_id,user_id,started_at) VALUES(?1,?2,3,?3)",
        params![r202, s202, ago(24)],
    )?;
    conn.execute("UPDATE rooms SET state='limpiando', state_since=?1 WHERE id=?2", params![ago(24), r202])?;

    // 205 bloqueada por daño
    let r205 = room_id("205");
    conn.execute("UPDATE rooms SET state='bloqueada', state_since=?1, note='Lámpara de techo rota' WHERE id=?2", params![ago(180), r205])?;
    conn.execute(
        "INSERT INTO incidents(room_id,kind,note,created_at,user_id) VALUES(?1,'dano','Lámpara de techo rota',?2,3)",
        params![r205, ago(180)],
    )?;

    // cuentas de streaming: una al día, una por vencer, una vencida
    let today = crate::util::today_pe();
    let accts = [
        ("Netflix", "tv.sede1@correo.pe", "Premium", 4, today + Duration::days(12), 4490, vec!["101", "102", "103", "104"]),
        ("Netflix", "tv.sede2@correo.pe", "Premium", 4, today + Duration::days(2), 4490, vec!["201", "202", "203"]),
        ("Disney+", "tv.tematicas@correo.pe", "Estándar", 2, today - Duration::days(1), 3290, vec!["204", "205"]),
    ];
    for (svc, login, plan, screens, renews, cost, rs) in accts {
        conn.execute(
            "INSERT INTO streaming_accounts(service,login,secret_enc,plan,screens,renews_on,monthly_cents) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![svc, login, key.encrypt("clave-demo"), plan, screens, renews.to_string(), cost],
        )?;
        let aid = conn.last_insert_rowid();
        for r in rs {
            conn.execute("INSERT INTO room_streaming(room_id,account_id) VALUES(?1,?2)", params![room_id(r), aid])?;
        }
    }
    Ok(())
}
