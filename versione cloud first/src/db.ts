// Schema (con versione), dati iniziali e dati demo.

import { recordPayment } from "./billing";
import { type Features } from "./ctx";
import { moveStock } from "./stock";
import { Line, ANON } from "./sunat";
import { Db, MIN, addDays, nowS, peAt, todayPe, ts } from "./util";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK(role IN ('admin','recepcion','limpieza')),
  pass_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);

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
CREATE INDEX IF NOT EXISTS ix_photos_cleaning ON photos(cleaning_id);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);
-- report "Hoy": filtri per data
CREATE INDEX IF NOT EXISTS ix_payments_at ON payments(created_at);
CREATE INDEX IF NOT EXISTS ix_stays_started ON stays(started_at);
CREATE INDEX IF NOT EXISTS ix_sales_at ON sales(created_at);
CREATE INDEX IF NOT EXISTS ix_cleanings_started ON cleanings(started_at);

-- Invarianti garantiti dal database, non solo dal codice.
CREATE UNIQUE INDEX IF NOT EXISTS ux_stays_open_room ON stays(room_id) WHERE status='abierta';
CREATE UNIQUE INDEX IF NOT EXISTS ux_cash_open ON cash_shifts((1)) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_clean_open_room ON cleanings(room_id) WHERE finished_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_clean_open_user ON cleanings(user_id) WHERE finished_at IS NULL;

-- Il registro di audit non si modifica né si cancella.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit es inmutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit es inmutable'); END;
`;

/** Categorie dei gastos: le stesse del CHECK nella migrazione v3 (il testo di una migrazione non si cambia mai;
 *  una categoria nuova richiede una migrazione nuova che ricrea il vincolo). */
export const EXPENSE_CATEGORIES = ["insumos", "lavanderia", "servicios", "personal", "mantenimiento", "alquiler", "impuestos", "otros"] as const;

const OPENING_STOCK = `INSERT INTO stock_moves(product_id,delta,kind,at,user_id)
     SELECT id, stock, 'inicial', strftime('%Y-%m-%dT%H:%M:%SZ','now'), (SELECT MIN(id) FROM users) FROM products WHERE stock>0`;

/** Migrazioni in ordine: la posizione + 1 è il PRAGMA user_version raggiunto. Aggiungere solo in fondo.
 *  Solo modifiche compatibili ("data outlives code"): colonne nuove nullable, mai riscrivere i dati vecchi. */
const MIGRATIONS = [
  SCHEMA,
  // v2 · modulo SUNAT spento: numero del comprobante fatto con un altro sistema (facoltativo)
  "ALTER TABLE payments ADD COLUMN external_ref TEXT;",
  // v3 · análisis: gastos (le uscite che Llave non vede da solo) e indici per i filtri per data
  `CREATE TABLE expenses(
     id INTEGER PRIMARY KEY, day TEXT NOT NULL,
     category TEXT NOT NULL CHECK(category IN ('insumos','lavanderia','servicios','personal','mantenimiento','alquiler','impuestos','otros')),
     description TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
     invoice INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id));
   CREATE INDEX ix_expenses_day ON expenses(day);
   CREATE INDEX ix_receipts_at ON receipts(created_at);
   CREATE INDEX ix_incidents_at ON incidents(created_at);`,
  // v4 · personale, chiavi fisiche e recordatorios (solo tabelle nuove)
  `CREATE TABLE employees(
     id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), name TEXT NOT NULL, position TEXT NOT NULL, phone TEXT,
     contract TEXT NOT NULL CHECK(contract IN ('planilla','honorarios','otro')),
     hired_on TEXT NOT NULL, ended_on TEXT, contract_ends_on TEXT, note TEXT, private_enc TEXT, created_at TEXT NOT NULL,
     CHECK(ended_on IS NULL OR ended_on>=hired_on));
   CREATE UNIQUE INDEX ux_employee_user ON employees(user_id) WHERE ended_on IS NULL;
   CREATE TABLE employee_pay(
     employee_id INTEGER NOT NULL REFERENCES employees(id), from_month TEXT NOT NULL,
     salary_cents INTEGER NOT NULL CHECK(salary_cents>=0), pension_bp INTEGER NOT NULL CHECK(pension_bp BETWEEN 0 AND 3000),
     PRIMARY KEY(employee_id, from_month));
   CREATE TABLE staff_items(
     id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id), month TEXT NOT NULL,
     kind TEXT NOT NULL CHECK(kind IN ('pago','adelanto','horas','bono','gratificacion','cts','liquidacion','descuento')),
     amount_cents INTEGER NOT NULL CHECK(amount_cents>0), day TEXT NOT NULL,
     method TEXT CHECK(method IN ('efectivo','yape','plin','transferencia')), note TEXT,
     expense_id INTEGER UNIQUE REFERENCES expenses(id), created_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
     CHECK((kind IN ('pago','adelanto')) = (expense_id IS NOT NULL)));
   CREATE INDEX ix_staff_items_month ON staff_items(month, employee_id);
   CREATE TABLE keys(
     id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, label TEXT NOT NULL,
     room_id INTEGER REFERENCES rooms(id), status TEXT NOT NULL DEFAULT 'activa' CHECK(status IN ('activa','perdida','baja')));
   CREATE TABLE key_loans(
     id INTEGER PRIMARY KEY, key_id INTEGER NOT NULL REFERENCES keys(id), employee_id INTEGER NOT NULL REFERENCES employees(id),
     given_at TEXT NOT NULL, given_by INTEGER NOT NULL REFERENCES users(id),
     returned_at TEXT, returned_to INTEGER REFERENCES users(id), outcome TEXT CHECK(outcome IN ('devuelta','perdida')));
   CREATE UNIQUE INDEX ux_key_loan_open ON key_loans(key_id) WHERE returned_at IS NULL;
   CREATE INDEX ix_key_loans_employee ON key_loans(employee_id);
   CREATE TABLE reminders(
     id INTEGER PRIMARY KEY, title TEXT NOT NULL,
     category TEXT NOT NULL CHECK(category IN ('sunat','planilla','municipal','seguros','otros')),
     due_on TEXT NOT NULL, day INTEGER NOT NULL CHECK(day BETWEEN 1 AND 31),
     repeat TEXT NOT NULL CHECK(repeat IN ('nunca','mensual','trimestral','semestral','anual')),
     notice_days INTEGER NOT NULL DEFAULT 5, note TEXT, active INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE reminder_done(
     id INTEGER PRIMARY KEY, reminder_id INTEGER NOT NULL REFERENCES reminders(id), due_on TEXT NOT NULL,
     done_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id));`,
  // v5 · quejas e premi della limpieza: un bono per persona e un solo premio al mese
  `CREATE TABLE complaints(
     id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id), room_id INTEGER REFERENCES rooms(id),
     day TEXT NOT NULL, severity TEXT NOT NULL CHECK(severity IN ('leve','grave')), note TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'pendiente' CHECK(status IN ('pendiente','confirmada','descartada')),
     created_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), reviewed_at TEXT, reviewed_by INTEGER REFERENCES users(id));
   CREATE INDEX ix_complaints_employee ON complaints(employee_id, day);
   ALTER TABLE staff_items ADD COLUMN award TEXT CHECK(award IN ('bono','premio'));
   CREATE UNIQUE INDEX ux_award_bono ON staff_items(employee_id, month) WHERE award='bono';
   CREATE UNIQUE INDEX ux_award_premio ON staff_items(month) WHERE award='premio';`,
  // v6 · almacén: acquisti e registro dei movimenti; le scorte già presenti entrano come saldo iniziale
  `ALTER TABLE products ADD COLUMN cost_cents INTEGER;
   CREATE TABLE purchases(
     id INTEGER PRIMARY KEY, day TEXT NOT NULL, supplier TEXT, invoice INTEGER NOT NULL DEFAULT 0, total_cents INTEGER NOT NULL CHECK(total_cents>=0),
     expense_id INTEGER UNIQUE REFERENCES expenses(id), cancelled INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id));
   CREATE TABLE stock_moves(
     id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), delta INTEGER NOT NULL CHECK(delta<>0),
     kind TEXT NOT NULL CHECK(kind IN ('inicial','venta','interno','compra','compra_anulada','merma','ajuste','conteo')),
     note TEXT, purchase_id INTEGER REFERENCES purchases(id), cost_cents INTEGER, expires_on TEXT,
     at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id));
   CREATE INDEX ix_stock_moves_product ON stock_moves(product_id, id);
   CREATE INDEX ix_stock_moves_purchase ON stock_moves(purchase_id) WHERE purchase_id IS NOT NULL;
   UPDATE products SET stock=0 WHERE stock<0;
   ${OPENING_STOCK};`,
  // v7 · listino (costo d'acquisto per unità o confezione, anche in dollari o euro) e vendite mensili previste
  `ALTER TABLE products ADD COLUMN ref_cost_e4 INTEGER;
   ALTER TABLE products ADD COLUMN ref_units INTEGER;
   ALTER TABLE products ADD COLUMN ref_currency TEXT;
   ALTER TABLE products ADD COLUMN plan_units INTEGER;`,
  // v8 · telefoni che ricevono gli avvisi di alta domanda. notified_until: fine dell'ultima fascia già avvisata
  `CREATE TABLE push_subscriptions(
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), endpoint TEXT NOT NULL UNIQUE, origin TEXT NOT NULL,
     notified_until TEXT, created_at TEXT NOT NULL);
   CREATE INDEX ix_push_user ON push_subscriptions(user_id);`,
];

export function migrate(db: Db) {
  const v = db.val<number>("PRAGMA user_version");
  if (v > MIGRATIONS.length) throw new Error(`La base de datos es de una versión más nueva (${v}): actualiza Llave`);
  // su un file nuovo: lo spazio delle righe cancellate (foto vecchie) si può restituire al disco
  if (v === 0) db.exec("PRAGMA auto_vacuum=INCREMENTAL");
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.tx(() => {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version=${i + 1}`);
    });
  }
}
export const isEmpty = (db: Db) => db.val("SELECT COUNT(*) FROM users") === 0;

/** Utenti di prova (solo con LLAVE_DEMO=1): [nome, utente, ruolo, password]. L'ordine conta: i dati demo usano gli id 2 e 3. */
export const DEMO_USERS: [string, string, string, string][] = [
  ["Rosa", "rosa", "admin", "rosa1234"],
  ["Carla", "carla", "recepcion", "carla1234"],
  ["Doris", "doris", "limpieza", "doris1234"],
  ["Juana", "juana", "limpieza", "juana1234"],
];

/** users: [nome, utente, ruolo, hash della password] (l'hash è asincrono, si calcola prima). */
export function seed(db: Db, users: [string, string, string, string][]) {
  const n = nowS();
  const settings: [string, string][] = [
    ["sede_nombre", "Sede Centro"],
    ["razon_social", "INVERSIONES DEMO S.A.C."],
    ["nombre_comercial", "Hotel Casa Alameda"],
    ["ruc", "20601234565"],
    ["serie_boleta", "B001"],
    ["serie_factura", "F001"],
    ["serie_nc_boleta", "BC01"],
    ["serie_nc_factura", "FC01"],
    ["pse_online", "1"],
    ["plazo_boleta_dias", "5"],
    ["plazo_factura_dias", "1"],
    ["limpieza_max_min", "20"],
    ["aviso_vencimiento_min", "10"],
    ["registro_obligatorio", "1"],
    ["boleta_identificar_desde", "70000"],
    // le foto delle pulizie senza segnalazioni aperte si cancellano dopo questi giorni
    ["fotos_dias", "60"],
  ];
  for (const [k, v] of settings) db.run("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)", k, v);

  for (const [name, username, role, hash] of users) {
    db.run("INSERT INTO users(name,username,role,pass_hash) VALUES(?,?,?,?)", name, username, role, hash);
  }

  // tipi: 1 semplice, 2 jacuzzi, 3 tematica, 4 cabina massaggi (senza TV)
  for (const [name, jac, tv] of [["Simple", 0, 1], ["Jacuzzi", 1, 1], ["Temática", 1, 1], ["Cabina", 0, 0]] as const) {
    db.run("INSERT INTO room_types(name,jacuzzi,has_tv) VALUES(?,?,?)", name, jac, tv);
  }
  const rooms: [string, string | null, number][] = [
    ["101", null, 1], ["102", null, 1], ["103", null, 1], ["104", null, 1], ["105", null, 1],
    ["201", null, 2], ["202", null, 2], ["203", null, 2],
    ["204", "Selva", 3], ["205", "Andes", 3],
    ["C1", "Cabina 1", 4], ["C2", "Cabina 2", 4],
  ];
  for (const [num, name, t] of rooms) {
    db.run("INSERT INTO rooms(number,name,type_id,state,state_since) VALUES(?,?,?,'libre',?)", num, name, t, n);
  }

  // (tipo, nome, kind, minuti, prezzo, blocco extra, prezzo extra, tolleranza)
  const tariffs: [number, string, string, number, number, number, number, number][] = [
    [1, "3 horas", "bloque", 180, 4000, 30, 1000, 10],
    [1, "6 horas", "bloque", 360, 6000, 30, 1000, 10],
    [1, "Pernocte", "pernocte", 600, 8000, 30, 1000, 10],
    [2, "3 horas", "bloque", 180, 7000, 30, 1500, 10],
    [2, "6 horas", "bloque", 360, 11000, 30, 1500, 10],
    [2, "Pernocte", "pernocte", 600, 14000, 30, 1500, 10],
    [3, "3 horas", "bloque", 180, 9000, 30, 2000, 10],
    [3, "Pernocte", "pernocte", 600, 16000, 30, 2000, 10],
    [4, "Masaje 30 min", "bloque", 30, 5000, 15, 2000, 5],
    [4, "Masaje 60 min", "bloque", 60, 8000, 15, 2000, 5],
  ];
  for (const t of tariffs) {
    db.run(
      "INSERT INTO tariffs(type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min) VALUES(?,?,?,?,?,?,?,?)",
      ...t,
    );
  }

  // (nome, categoria, prezzo, stock, minimo, igv, amenity)
  const products: [string, string, number, number | null, number, string, number][] = [
    ["Agua 625 ml", "bebida", 300, 48, 12, "gravado", 0],
    ["Gaseosa 500 ml", "bebida", 450, 36, 12, "gravado", 0],
    ["Cerveza lata", "bebida", 700, 30, 12, "gravado", 0],
    ["Energizante", "bebida", 600, 5, 6, "gravado", 0],
    ["Snack salado", "snack", 350, 25, 8, "gravado", 0],
    ["Chocolate", "snack", 400, 20, 8, "gravado", 0],
    ["Preservativos x3", "cuidado", 900, 40, 10, "gravado", 0],
    ["Lubricante", "cuidado", 1500, 12, 4, "gravado", 0],
    ["Toalla extra", "servicio", 500, null, 0, "gravado", 0],
    ["Decoración romántica", "servicio", 3500, null, 0, "gravado", 0],
    ["Kit amenities (cortesía)", "insumo", 0, 120, 30, "gravado", 1],
  ];
  for (const p of products) {
    db.run("INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity) VALUES(?,?,?,?,?,?,?)", ...p);
  }
  db.exec(OPENING_STOCK);

  // (testo, critico, foto, ambito)
  const items: [string, number, number, string][] = [
    ["Sábanas y fundas cambiadas", 1, 1, "todas"],
    ["Baño y ducha desinfectados", 1, 1, "todas"],
    ["Jacuzzi vaciado y desinfectado", 1, 0, "jacuzzi"],
    ["Basura retirada", 1, 0, "todas"],
    ["Toallas limpias puestas", 1, 0, "todas"],
    ["Amenities repuestos", 0, 0, "todas"],
    ["Piso barrido y trapeado", 0, 0, "todas"],
    ["TV y control funcionan, sesión de huésped cerrada", 0, 0, "tv"],
    ["Ventilación / aire", 0, 0, "todas"],
    ["Revisado por objetos olvidados", 0, 0, "todas"],
  ];
  items.forEach(([label, crit, photo, scope], i) =>
    db.run("INSERT INTO checklist_items(label,critical,photo,scope,sort) VALUES(?,?,?,?,?)", label, crit, photo, scope, i));
}

export const DEMO_GUESTS = `[{"name":"Huésped de prueba","doc_type":"DNI","doc":"00000000","birthdate":"1990-01-01","nationality":"PE"}]`;

/** Dati demo: cassa aperta, turni in corso, alert visibili. enc = valori già cifrati (ospiti + 3 password streaming). */
export function seedDemo(db: Db, enc: { guests: string; secrets: string[] }, features: Features) {
  const t = Date.now();
  const ago = (m: number) => ts(t - m * MIN);
  const roomId = (num: string) => db.val<number>("SELECT id FROM rooms WHERE number=?", num);
  const tariff = (typeId: number, name: string) =>
    db.one<{ id: number; minutes: number; price_cents: number }>(
      "SELECT id, minutes, price_cents FROM tariffs WHERE type_id=? AND name=?", typeId, name)!;

  db.run("INSERT INTO cash_shifts(user_id,opened_at,opening_cents) VALUES(2,?,10000)", ago(300));

  // (stanza, tipo, tariffa, minuti trascorsi, modalità di pagamento)
  const open: [string, number, string, number, string][] = [
    ["101", 1, "3 horas", 140, "adelantado"],
    ["201", 2, "3 horas", 174, "adelantado"],
    ["203", 2, "3 horas", 205, "al_salir"],
    ["104", 1, "6 horas", 60, "al_salir"],
    ["C1", 4, "Masaje 60 min", 20, "adelantado"],
  ];
  for (const [num, ty, tname, mins, mode] of open) {
    const rid = roomId(num);
    const tf = tariff(ty, tname);
    const sid = db.insert(
      `INSERT INTO stays(room_id,tariff_id,started_at,due_at,base_cents,pay_mode,guests_enc,guests_count,user_id)
       VALUES(?,?,?,?,?,?,?,1,2)`,
      rid, tf.id, ago(mins), ts(t - mins * MIN + tf.minutes * MIN), tf.price_cents, mode, enc.guests);
    db.run("UPDATE rooms SET state='ocupada', state_since=? WHERE id=?", ago(mins), rid);
    if (mode === "adelantado") {
      const lines = [Line(`Servicio de alojamiento ${tname}`, 1, tf.price_cents, "gravado")];
      recordPayment(db, features, {
        userId: 2, shift: 1, method: "efectivo", lines, stayId: sid, customer: ANON, externalRef: null,
      }, ago(mins));
    }
  }
  // consumo addebitato alla 203
  const s203 = db.val<number>("SELECT id FROM stays WHERE room_id=? AND status='abierta'", roomId("203"));
  db.run("INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,3,2,700,'cargo',?,2)", s203, ago(90));
  moveStock(db, 2, 3, -2, "venta", { note: "habitación 203" }, ago(90));

  // 102 finita 12 min fa → da pulire
  const r102 = roomId("102");
  let tf = tariff(1, "3 horas");
  db.run(
    `INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,status,pay_mode,guests_count,user_id)
     VALUES(?,?,?,?,?,?,'cerrada','al_salir',1,2)`,
    r102, tf.id, ago(200), ago(20), ago(12), tf.price_cents);
  db.run("UPDATE rooms SET state='por_limpiar', state_since=? WHERE id=?", ago(12), r102);

  // 202 in pulizia da 24 min (più del normale)
  const r202 = roomId("202");
  tf = tariff(2, "3 horas");
  const s202 = db.insert(
    `INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,status,pay_mode,guests_count,user_id)
     VALUES(?,?,?,?,?,?,'cerrada','al_salir',1,2)`,
    r202, tf.id, ago(230), ago(50), ago(30), tf.price_cents);
  db.run("INSERT INTO cleanings(room_id,stay_id,user_id,started_at) VALUES(?,?,3,?)", r202, s202, ago(24));
  db.run("UPDATE rooms SET state='limpiando', state_since=? WHERE id=?", ago(24), r202);

  // 205 bloccata per danno
  const r205 = roomId("205");
  db.run("UPDATE rooms SET state='bloqueada', state_since=?, note='Lámpara de techo rota' WHERE id=?", ago(180), r205);
  db.run("INSERT INTO incidents(room_id,kind,note,created_at,user_id) VALUES(?,'dano','Lámpara de techo rota',?,3)", r205, ago(180));

  // account streaming: uno in regola, uno in scadenza, uno scaduto
  const today = todayPe();
  const accts: [string, string, string, number, string, number, string[]][] = [
    ["Netflix", "tv.sede1@correo.pe", "Premium", 4, addDays(today, 12), 4490, ["101", "102", "103", "104"]],
    ["Netflix", "tv.sede2@correo.pe", "Premium", 4, addDays(today, 2), 4490, ["201", "202", "203"]],
    ["Disney+", "tv.tematicas@correo.pe", "Estándar", 2, addDays(today, -1), 3290, ["204", "205"]],
  ];
  accts.forEach(([svc, login, plan, screens, renews, cost, rs], i) => {
    const aid = db.insert(
      "INSERT INTO streaming_accounts(service,login,secret_enc,plan,screens,renews_on,monthly_cents) VALUES(?,?,?,?,?,?,?)",
      svc, login, enc.secrets[i], plan, screens, renews, cost);
    for (const r of rs) db.run("INSERT INTO room_streaming(room_id,account_id) VALUES(?,?)", roomId(r), aid);
  });
  seedStaff(db, today);
  // costi e un acquisto con scadenza vicina, per vedere margini e avvisi
  for (const [name, cost] of [["Agua 625 ml", 110], ["Gaseosa 500 ml", 220], ["Cerveza lata", 380], ["Energizante", 330], ["Snack salado", 160], ["Chocolate", 210], ["Preservativos x3", 420], ["Lubricante", 800], ["Kit amenities (cortesía)", 250]]) {
    db.run("UPDATE products SET cost_cents=? WHERE name=?", cost, name);
  }
  const expense = db.insert("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'insumos','Compra de almacén · Distribuidora Demo',1600,1,?,1)", today, nowS());
  const purchase = db.insert("INSERT INTO purchases(day,supplier,invoice,total_cents,expense_id,created_at,user_id) VALUES(?,'Distribuidora Demo',1,1600,?,?,1)", today, expense, nowS());
  moveStock(db, 1, db.val<number>("SELECT id FROM products WHERE name='Snack salado'"), 10, "compra", { note: "Distribuidora Demo", purchaseId: purchase, costCents: 1600, expiresOn: addDays(today, 15) });
  seedHistory(db, features, 60);
}

/** Personale, chiavi e scadenze di prova. I pagamenti si gestiscono dal mese corrente. */
function seedStaff(db: Db, today: string) {
  const month = today.slice(0, 7);
  const people: [number | null, string, string, string, string | null, number, number][] = [
    [1, "Rosa", "Administradora", "planilla", null, 250000, 1300],
    [2, "Carla", "Recepcionista", "planilla", addDays(today, 20), 150000, 1300],
    [3, "Doris", "Limpieza", "planilla", null, 120000, 1300],
    [4, "Juana", "Limpieza", "planilla", null, 120000, 1300],
    [null, "Pedro", "Vigilante", "honorarios", null, 130000, 0],
  ];
  for (const [user, name, position, contract, ends, salary, pension] of people) {
    const id = db.insert("INSERT INTO employees(user_id,name,position,contract,hired_on,contract_ends_on,created_at) VALUES(?,?,?,?,?,?,?)",
      user, name, position, contract, addDays(today, -400), ends, nowS());
    db.run("INSERT INTO employee_pay(employee_id,from_month,salary_cents,pension_bp) VALUES(?,?,?,?)", id, month, salary, pension);
  }
  const keys: [string, string, string | null, number | null][] = [
    ["M-1", "Llave maestra", null, 1], ["M-2", "Llave maestra (copia)", null, null], ["ALM", "Almacén de limpieza", null, 3],
    ["CAJA", "Caja fuerte", null, 1], ["101-A", "Habitación 101", "101", null], ["PUERTA", "Puerta principal", null, 5],
  ];
  for (const [code, label, room, holder] of keys) {
    const id = db.insert("INSERT INTO keys(code,label,room_id) VALUES(?,?,(SELECT id FROM rooms WHERE number=?))", code, label, room);
    if (holder) db.run("INSERT INTO key_loans(key_id,employee_id,given_at,given_by) VALUES(?,?,?,1)", id, holder, nowS());
  }
  const reminders: [string, string, string, string, number][] = [
    ["Declaración mensual IGV y Renta", "sunat", addDays(today, 3), "mensual", 5],
    ["Pago de AFP / ONP", "planilla", addDays(today, 12), "mensual", 5],
    ["Renovar certificado ITSE", "municipal", addDays(today, 45), "nunca", 30],
  ];
  for (const [title, cat, due, repeat, notice] of reminders) {
    db.run("INSERT INTO reminders(title,category,due_on,day,repeat,notice_days) VALUES(?,?,?,?,?,?)", title, cat, due, Number(due.slice(8)), repeat, notice);
  }
  for (const [k, v] of [["premio_bono_cents", "10000"], ["premio_mejor_cents", "5000"]]) db.run("INSERT INTO settings(key,value) VALUES(?,?)", k, v);
  db.run("INSERT INTO complaints(employee_id,room_id,day,severity,note,created_at,user_id) VALUES(4,2,?,'leve','El huésped encontró cabellos en la ducha',?,2)", today, nowS());
}

/** Storico demo dei giorni passati (mai oggi), per vedere l'analisi con dati. Deterministico: stesso seme,
 *  stessi numeri. Contiene di proposito i casi che l'analisi deve scoprire: martedì debole, ore morte al
 *  mattino, una stanza poco usata (105), una con guasti ripetuti (203), una addetta lenta, differenze di cassa. */
function seedHistory(db: Db, features: Features, days: number) {
  let seed = 42;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x ^= x + Math.imul(x ^ (x >>> 7), 61 | x); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const pick = <T>(xs: [T, number][]): T => { let r = rnd() * xs.reduce((s, x) => s + x[1], 0); for (const [v, w] of xs) { r -= w; if (r <= 0) return v; } return xs[xs.length - 1][0]; };
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));

  const rooms = db.all<{ id: number; number: string; type_id: number }>("SELECT id, number, type_id FROM rooms");
  const tariffs = db.all<{ id: number; type_id: number; name: string; minutes: number; price_cents: number; extra_block_min: number; extra_price_cents: number }>(
    "SELECT id, type_id, name, minutes, price_cents, extra_block_min, extra_price_cents FROM tariffs");
  const products = db.all<{ id: number; name: string; price_cents: number; igv: string }>("SELECT id, name, price_cents, igv FROM products WHERE amenity=0");
  const amenity = db.val<number>("SELECT id FROM products WHERE amenity=1");
  const items = db.all<{ id: number; critical: number }>("SELECT id, critical FROM checklist_items");
  // peso delle stanze (la 105 quasi non si usa) e dei prodotti (birra, acqua, preservativi i più venduti)
  const roomW: [typeof rooms[number], number][] = rooms.map((r) => [r, r.number === "105" ? 0.15 : r.type_id === 4 ? 0.5 : r.type_id === 3 ? 0.8 : 1]);
  const prodW: [typeof products[number], number][] = products.map((p) => [p, ({ "Cerveza lata": 6, "Agua 625 ml": 5, "Preservativos x3": 4, "Gaseosa 500 ml": 3, "Snack salado": 2, "Chocolate": 2, "Energizante": 1.5, "Lubricante": 1, "Toalla extra": 0.6, "Decoración romántica": 0.3 } as Record<string, number>)[p.name] ?? 0.2]);
  // ora d'inizio: mattino quasi vuoto, picco 20–23
  const hourW: [number, number][] = Array.from({ length: 24 }, (_, h) => [h, h < 6 ? 0.8 : h < 10 ? 0.15 : h < 13 ? 0.25 : h < 16 ? 0.7 : h < 19 ? 1.4 : h < 24 ? 3 : 1]);
  const methodW: [string, number][] = [["efectivo", 55], ["yape", 25], ["plin", 8], ["tarjeta", 12]];
  const t = (day: string, min: number) => ts(peAt(day, 0) + min * MIN);

  const today = todayPe();
  for (let back = days; back >= 1; back--) {
    const day = addDays(today, -back);
    const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
    const shift = db.insert("INSERT INTO cash_shifts(user_id,opened_at,opening_cents,closed_at,closed_by,counted_cents,expected_cents) VALUES(2,?,10000,?,2,0,0)", t(day, 7 * 60), t(day, 23 * 60 + 50));
    const busyUntil = new Map<number, number>();
    const n = Math.round(({ 0: 20, 1: 15, 2: 9, 3: 15, 4: 17, 5: 26, 6: 30 } as Record<number, number>)[wd] * (0.85 + rnd() * 0.3));
    const starts = Array.from({ length: n }, () => pick(hourW) * 60 + int(0, 59)).sort((a, b) => a - b);
    for (const start of starts) {
      const free = roomW.filter(([r]) => (busyUntil.get(r.id) ?? 0) <= start);
      if (!free.length) continue;
      const room = pick(free);
      const opts = tariffs.filter((x) => x.type_id === room.type_id);
      const tf = opts.length > 1 && start >= 21 * 60 && rnd() < 0.35 ? opts.find((x) => x.name === "Pernocte") ?? opts[0] : opts[int(0, Math.min(1, opts.length - 1))];
      const blocks = rnd() < 0.32 ? int(1, 2) : 0;
      const extra = blocks * tf.extra_price_cents;
      const waived = extra && rnd() < 0.2 ? extra : 0;
      let dur = tf.minutes + blocks * tf.extra_block_min - int(0, Math.min(40, tf.minutes / 3));
      // l'ultimo giorno finisce prima di mezzanotte: lo storico non tocca il report di oggi
      if (back === 1) dur = Math.min(dur, 24 * 60 - 45 - start);
      if (dur < 20) continue;
      const end = start + dur;
      busyUntil.set(room.id, end + 30);
      const mode = rnd() < 0.6 ? "adelantado" : "al_salir";
      const sid = db.insert(
        `INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,extra_cents,waived_extra_cents,status,pay_mode,guests_count,user_id)
         VALUES(?,?,?,?,?,?,?,?,'cerrada',?,2,2)`,
        room.id, tf.id, t(day, start), t(day, start + tf.minutes), t(day, end), tf.price_cents, extra - waived, waived, mode);
      const roomLine = Line(`Servicio de alojamiento ${tf.name}`, 1, tf.price_cents, "gravado");
      const sales: number[] = [];
      const lines: Line[] = [];
      if (rnd() < 0.45) {
        for (let k = int(1, 2); k > 0; k--) {
          const p = pick(prodW), q = int(1, 2), at = start + int(10, Math.max(11, dur - 10));
          sales.push(db.insert("INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,?,?,?,'cargo',?,2)", sid, p.id, q, p.price_cents, t(day, at)));
          lines.push(Line(p.name, q, p.price_cents, p.igv));
        }
      }
      if (extra - waived > 0) lines.push(Line("Tiempo adicional", 1, extra - waived, "gravado"));
      const pay = (ls: typeof lines, at: number, saleIds: number[]) => recordPayment(db, features,
        { userId: 2, shift, method: pick(methodW), lines: ls, stayId: sid, saleIds, customer: ANON, externalRef: null }, t(day, at));
      if (mode === "adelantado") {
        pay([roomLine], start, []);
        if (lines.length) pay(lines, end, sales);
      } else {
        pay([roomLine, ...lines], end, sales);
      }
      // pulizia: Juana (4) più lenta e a volte salta punti
      const cleaner = rnd() < 0.5 ? 3 : 4;
      const c0 = end + int(3, 15), c1 = c0 + (cleaner === 4 ? int(16, 30) : int(10, 19));
      const cid = db.insert("INSERT INTO cleanings(room_id,stay_id,user_id,started_at,finished_at,result) VALUES(?,?,?,?,?,'libre')", room.id, sid, cleaner, t(day, c0), t(day, c1));
      if (cleaner === 4 && rnd() < 0.12) {
        db.run("INSERT INTO cleaning_results(cleaning_id,item_id,status,reason) VALUES(?,?,'no_hecho','Faltó tiempo')", cid, items[int(0, items.length - 1)].id);
      }
      db.run("INSERT INTO sales(product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,1,0,'interno',?,?)", amenity, t(day, c1), cleaner);
    }
    // vendite al banco
    for (let k = int(0, 3); k > 0; k--) {
      const p = pick(prodW), at = int(9 * 60, 22 * 60);
      const sid = db.insert("INSERT INTO sales(product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,1,?,'directa',?,2)", p.id, p.price_cents, t(day, at));
      recordPayment(db, features, { userId: 2, shift, method: pick(methodW), lines: [Line(p.name, 1, p.price_cents, p.igv)], stayId: null, saleIds: [sid], customer: ANON, externalRef: null }, t(day, at));
    }
    // chiusura di cassa: di solito esatta, a volte manca qualcosa
    const cash = db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE shift_id=? AND method='efectivo'", shift);
    const diff = rnd() < 0.12 ? -int(1, 4) * 500 : rnd() < 0.05 ? 200 : 0;
    db.run("UPDATE cash_shifts SET expected_cents=?, counted_cents=? WHERE id=?", 10000 + cash, 10000 + cash + diff, shift);

    // incidenze: la 203 si guasta spesso
    if (rnd() < 0.22 || (day.endsWith("5") && rnd() < 0.8)) {
      const r = day.endsWith("5") ? rooms.find((x) => x.number === "203")! : rooms[int(0, rooms.length - 1)];
      const [kind, note] = pick<[string, string]>([[["tv", "Control remoto no funciona"], 3], [["dano", "Grifo de la ducha gotea"], 3], [["faltante", "Falta toalla"], 2], [["objeto", "Celular olvidado"], 1]]);
      const at = int(10 * 60, 22 * 60);
      db.run("INSERT INTO incidents(room_id,kind,note,status,created_at,user_id,resolved_at,resolved_by) VALUES(?,?,?,'resuelta',?,3,?,1)",
        r.id, kind, note, t(day, at), ts(peAt(day, 0) + (at + int(4, 30) * 60) * MIN));
    }
    // gastos
    if (wd === 1) db.run("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'lavanderia','Lavandería semanal',?,1,?,1)", day, int(160, 220) * 100, t(day, 600));
    if (wd === 4) db.run("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'insumos','Bebidas y snacks (reposición)',?,1,?,1)", day, int(250, 420) * 100, t(day, 600));
    if (day.endsWith("-01")) {
      db.run("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'personal','Sueldos del mes',600000,0,?,1)", day, t(day, 600));
      db.run("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'alquiler','Alquiler del local',450000,1,?,1)", day, t(day, 600));
    }
    if (day.endsWith("-10")) db.run("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'servicios','Luz, agua e internet',?,1,?,1)", day, int(900, 1200) * 100, t(day, 600));
    if (rnd() < 0.05) db.run("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'mantenimiento','Gasfitero',?,0,?,1)", day, int(80, 200) * 100, t(day, 600));
  }
  // due pulizie senza turno e un minore bloccato nello storico
  for (const back of [9, 23]) {
    const day = addDays(today, -back);
    db.run("INSERT INTO cleanings(room_id,user_id,started_at,finished_at,result,orphan) VALUES(?,4,?,?,'libre',1)", rooms[2].id, t(day, 15 * 60), t(day, 15 * 60 + 18));
  }
  db.run("INSERT INTO audit(at,user_id,action,room_id,detail) VALUES(?,2,'menor_bloqueado',?,'demo')", t(addDays(today, -12), 22 * 60), rooms[0].id);
  // i comprobantes dello storico: data del pagamento (emit usa l'ora attuale) e già accettati dal PSE
  db.run(`UPDATE receipts SET created_at=(SELECT p.created_at FROM payments p WHERE p.receipt_id=receipts.id),
            status='aceptado', provider_ref='DEMO'
          WHERE id IN (SELECT receipt_id FROM payments WHERE receipt_id IS NOT NULL AND created_at<?)`, ts(peAt(today, 0)));
  db.run("UPDATE receipts SET sent_at=created_at WHERE provider_ref='DEMO'");
}
