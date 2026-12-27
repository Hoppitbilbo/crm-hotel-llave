// Schema del database e migrazioni con versione (PRAGMA user_version).

import type { Db } from "./sql.ts";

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
  // v4 · configuración: stanze disattivate, e dati di chi ha emesso un comprobante se poi l'hotel li cambia
  `ALTER TABLE rooms ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE receipts ADD COLUMN emitter_json TEXT;`,
  // v5 · pedidos in stanza: fornitori esterni, chi vende cosa, e il percorso di ogni pedido
  `ALTER TABLE users ADD COLUMN phone TEXT;
   ALTER TABLE products ADD COLUMN details TEXT;
   ALTER TABLE products ADD COLUMN room_service INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE providers(
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, note TEXT, active INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE product_providers(
     product_id INTEGER NOT NULL REFERENCES products(id), provider_id INTEGER NOT NULL REFERENCES providers(id),
     cost_cents INTEGER NOT NULL, order_text TEXT, preferred INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(product_id, provider_id));
   CREATE TABLE orders(
     id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), stay_id INTEGER NOT NULL REFERENCES stays(id),
     sale_id INTEGER REFERENCES sales(id), product_id INTEGER NOT NULL REFERENCES products(id),
     qty INTEGER NOT NULL, price_cents INTEGER NOT NULL, note TEXT,
     provider_id INTEGER REFERENCES providers(id), cost_cents INTEGER NOT NULL DEFAULT 0, order_text TEXT,
     status TEXT NOT NULL CHECK(status IN ('nuevo','pedido','por_subir','entregado','cancelado')),
     assigned_to INTEGER REFERENCES users(id), delivered_by INTEGER REFERENCES users(id),
     created_at TEXT NOT NULL, status_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id));
   CREATE INDEX ix_orders_status ON orders(status);
   CREATE INDEX ix_orders_at ON orders(created_at);`,
  // v6 · pagamenti ai fornitori, ritiro da parte del personale, WhatsApp e indirizzo del fornitore
  `ALTER TABLE providers ADD COLUMN whatsapp TEXT;
   ALTER TABLE providers ADD COLUMN address TEXT;
   CREATE TABLE provider_payments(
     id INTEGER PRIMARY KEY, provider_id INTEGER NOT NULL REFERENCES providers(id),
     shift_id INTEGER REFERENCES cash_shifts(id), method TEXT NOT NULL CHECK(method IN ('efectivo','yape','plin')),
     amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), note TEXT, created_at TEXT NOT NULL,
     user_id INTEGER NOT NULL REFERENCES users(id), CHECK((method='efectivo') = (shift_id IS NOT NULL)));
   ALTER TABLE orders ADD COLUMN pickup INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE orders ADD COLUMN cost_adjust_cents INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE orders ADD COLUMN payment_id INTEGER REFERENCES provider_payments(id);
   CREATE INDEX ix_provider_payments_shift ON provider_payments(shift_id);
   CREATE INDEX ix_provider_payments_at ON provider_payments(created_at);
   CREATE INDEX ix_orders_payment ON orders(payment_id);`,
  // v7 · compras, archivo de gastos y ficha laboral
  `ALTER TABLE expenses ADD COLUMN provider_id INTEGER REFERENCES providers(id);
   ALTER TABLE expenses ADD COLUMN product_id INTEGER REFERENCES products(id);
   ALTER TABLE expenses ADD COLUMN quantity INTEGER CHECK(quantity > 0);
   ALTER TABLE expenses ADD COLUMN reference TEXT;
   CREATE TABLE expense_files(
     id INTEGER PRIMARY KEY AUTOINCREMENT, expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
     filename TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id));
   CREATE INDEX ix_files_expense ON expense_files(expense_id);
   ALTER TABLE users ADD COLUMN position TEXT;
   ALTER TABLE users ADD COLUMN hired_on TEXT;
   ALTER TABLE users ADD COLUMN work_shift TEXT;
   ALTER TABLE users ADD COLUMN salary_cents INTEGER CHECK(salary_cents >= 0);`,
  // v8 · conteos físicos
  `CREATE TABLE stock_counts(
     id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
     product TEXT NOT NULL, expected INTEGER NOT NULL, counted INTEGER NOT NULL CHECK(counted >= 0),
     note TEXT, created_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id));
   CREATE INDEX ix_stock_counts_at ON stock_counts(created_at);`,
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
