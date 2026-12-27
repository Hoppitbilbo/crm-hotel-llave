// Comprobantes electrónicos (SUNAT). Llave no es un OSE: arma el comprobante, lo numera y lo deja en cola;
// un proveedor (PSE/OSE) lo firma y lo envía. Aquí va un proveedor simulado, que el servidor envía cada 4 s.

import { type Ctx, adminApproval, checkAdminPin, requireRole } from "./ctx.ts";
import { bad, notFound } from "./errors.ts";
import { bool, clean, obj, optStr, queryLimit, str } from "./input.ts";
import { igvSplit, soles, validDoc, validRuc } from "./logic.ts";
import { audit, type Db, setSetting, setting, settingInt } from "./sql.ts";
import { DAY, nowS, parseTs, ts } from "./time.ts";

export type Line = { desc: string; qty: number; unit_cents: number; total_cents: number; igv: string };
export const makeLine = (desc: string, qty: number, unitCents: number, igv: string): Line =>
  ({ desc, qty, unit_cents: unitCents, total_cents: qty * unitCents, igv });
export const lodgingLine = (tariffName: string, cents: number) => makeLine(`Servicio de alojamiento ${tariffName}`, 1, cents, "gravado");
export const sumLines = (lines: Line[]) => lines.reduce((sum, line) => sum + line.total_cents, 0);

export type Customer = { kind: string; doc_type: string | null; doc: string | null; name: string | null };
export const ANON: Customer = { kind: "boleta", doc_type: null, doc: null, name: null };
export const customer = (v: unknown): Customer => {
  const o = obj(v);
  return { kind: optStr(o.kind) ?? "boleta", doc_type: optStr(o.doc_type), doc: optStr(o.doc), name: optStr(o.name) };
};

const code = (series: string, number: number) => `${series}-${String(number).padStart(8, "0")}`;

type CleanCustomer = { docType: string | null; doc: string | null; name: string | null };
type NewReceipt = {
  userId: number;
  kind: string;
  customer: Customer;
  lines: Line[];
  stayId: number | null;
  /** solo para notas de crédito: comprobante anulado y motivo */
  refReceiptId?: number;
  reason?: string;
};

function facturaSeries(db: Db, { docType, doc, name }: CleanCustomer): string {
  if (docType !== "RUC") throw bad("La factura solo se emite a quien tiene RUC");
  if (!validRuc(doc ?? "")) throw bad("RUC no válido (revisa el dígito verificador)");
  if (!name) throw bad("La factura necesita razón social");
  return setting(db, "serie_factura") ?? "F001";
}

function boletaSeries(db: Db, { docType, doc }: CleanCustomer, total: number): string {
  const limit = settingInt(db, "boleta_identificar_desde", 70000);
  if (total > limit && !doc) throw bad(`Boleta mayor a ${soles(limit)}: identifica al cliente (DNI, CE o pasaporte)`);
  if (docType && doc && !validDoc(docType, doc)) throw bad(`${docType} no válido: ${doc}`);
  return setting(db, "serie_boleta") ?? "B001";
}

/** La nota de crédito usa una serie distinta según el comprobante que anula. */
function creditNoteSeries(db: Db, refReceiptId: number | undefined): string {
  if (refReceiptId == null) throw bad("Falta el comprobante de referencia");
  const refKind = db.val<string>("SELECT kind FROM receipts WHERE id=?", refReceiptId);
  return refKind === "factura" ? setting(db, "serie_nc_factura") ?? "FC01" : setting(db, "serie_nc_boleta") ?? "BC01";
}

/** Valida los datos según el tipo de comprobante y devuelve la serie que le toca. */
function seriesFor(db: Db, receipt: NewReceipt, customer: CleanCustomer, total: number): string {
  switch (receipt.kind) {
    case "factura": return facturaSeries(db, customer);
    case "boleta": return boletaSeries(db, customer, total);
    case "nota_credito": return creditNoteSeries(db, receipt.refReceiptId);
    default: throw bad("Tipo de comprobante desconocido");
  }
}

/** Emite (numera y guarda) un comprobante. Queda 'pendiente' hasta que el PSE lo acepte. */
export function emit(db: Db, receipt: NewReceipt): number {
  const { lines } = receipt;
  if (!lines.length) throw bad("El comprobante no tiene líneas");
  const total = sumLines(lines);
  const gravado = sumLines(lines.filter((line) => line.igv === "gravado"));
  const { taxable, igv } = igvSplit(gravado);
  const customer: CleanCustomer = {
    docType: clean(receipt.customer.doc_type)?.toUpperCase() ?? null,
    doc: clean(receipt.customer.doc),
    name: clean(receipt.customer.name),
  };
  const series = seriesFor(db, receipt, customer, total);
  return db.insert(
    `INSERT INTO receipts(kind,series,number,stay_id,ref_receipt_id,reason,customer_doc_type,customer_doc,customer_name,
       total_cents,taxable_cents,igv_cents,exonerated_cents,lines_json,created_at,user_id)
     VALUES(?,?,(SELECT COALESCE(MAX(number),0)+1 FROM receipts WHERE series=?),?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    receipt.kind, series, series, receipt.stayId, receipt.refReceiptId, receipt.reason, customer.docType, customer.doc, customer.name,
    total, taxable, igv, total - gravado, JSON.stringify(lines), nowS(), receipt.userId);
}

export function receiptBrief(db: Db, id: number) {
  const r = db.one<{ id: number; kind: string; series: string; number: number; total_cents: number; status: string }>(
    "SELECT id,kind,series,number,total_cents,status FROM receipts WHERE id=?", id)!;
  return { id: r.id, kind: r.kind, code: code(r.series, r.number), total_cents: r.total_cents, status: r.status };
}

// ---------- proveedor PSE/OSE ----------

type Outgoing = { id: number; kind: string; series: string; number: number; total_cents: number };

/** Mientras sea true, nada llega a SUNAT: el módulo no se puede activar en un hotel real (settings.ts). */
export const PSE_IS_SIMULATED = true;

/** Proveedor simulado: acepta todo. Reemplazar por la API del PSE elegido (fetch dentro de sendPending). */
function mockPse(r: Outgoing): { ok: true; ref: string } | { ok: false; msg: string } {
  if (r.total_cents <= 0 && r.kind !== "nota_credito") return { ok: false, msg: "Importe total debe ser mayor a cero" };
  return { ok: true, ref: `CDR-${r.series}-${r.number}-0` };
}

export const pseOnline = (db: Db) => setting(db, "pse_online") === "1";
export const pendingCount = (db: Db) => db.val("SELECT COUNT(*) FROM receipts WHERE status='pendiente'");

/** Envía lo pendiente (hasta 50). Si el PSE está en pausa, todo espera en cola. */
export function sendPending(db: Db) {
  if (!pseOnline(db)) return;
  const pending = db.all<Outgoing>(
    "SELECT id,kind,series,number,total_cents FROM receipts WHERE status='pendiente' ORDER BY id LIMIT 50");
  for (const out of pending) {
    const res = mockPse(out);
    if (res.ok) db.run("UPDATE receipts SET status='aceptado', provider_ref=?, sent_at=? WHERE id=?", res.ref, nowS(), out.id);
    else db.run("UPDATE receipts SET status='rechazado', provider_msg=?, sent_at=? WHERE id=?", res.msg, nowS(), out.id);
  }
}

// ---------- API ----------

type ReceiptRow = {
  id: number; kind: string; series: string; number: number; customer_doc: string | null; customer_name: string | null;
  total_cents: number; igv_cents: number; status: string; provider_ref: string | null; provider_msg: string | null;
  voided: number; created_at: string; sent_at: string | null; ref_receipt_id: number | null;
};

/** Días que da SUNAT para enviar cada tipo de comprobante. */
const sendingDays = (db: Db) => ({
  boleta: settingInt(db, "plazo_boleta_dias", 5),
  factura: settingInt(db, "plazo_factura_dias", 1),
});

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const days = sendingDays(db);
  const now = Date.now();
  const receipts = db.all<ReceiptRow>(
    `SELECT id,kind,series,number,customer_doc,customer_name,total_cents,igv_cents,status,provider_ref,provider_msg,
            voided,created_at,sent_at,ref_receipt_id
     FROM receipts WHERE (?1 IS NULL OR status=?1) AND (?2 IS NULL OR id<?2) ORDER BY id DESC LIMIT ?3`,
    c.query.get("status"), c.query.get("before"), queryLimit(c.query, 100, 500),
  ).map(({ series, number, voided, ...receipt }) => {
    const deadline = parseTs(receipt.created_at) + (series.startsWith("F") ? days.factura : days.boleta) * DAY;
    return {
      ...receipt, code: code(series, number), voided: voided === 1,
      deadline: ts(deadline), at_risk: receipt.status === "pendiente" && deadline - now < DAY,
    };
  });
  const count = (status: string) => db.val("SELECT COUNT(*) FROM receipts WHERE status=?", status);
  return {
    receipts,
    health: {
      pse_online: pseOnline(db), simulated: PSE_IS_SIMULATED,
      pendiente: count("pendiente"), aceptado: count("aceptado"), rechazado: count("rechazado"),
      oldest_pending: db.val<string | null>("SELECT MIN(created_at) FROM receipts WHERE status='pendiente'"),
      at_risk: receipts.filter((receipt) => receipt.at_risk).length,
      plazo_boleta_dias: days.boleta, plazo_factura_dias: days.factura,
    },
  };
}

type ReceiptDetail = {
  id: number; kind: string; series: string; number: number; customer_doc_type: string | null; customer_doc: string | null;
  customer_name: string | null; total_cents: number; taxable_cents: number; igv_cents: number; exonerated_cents: number;
  lines_json: string; status: string; provider_ref: string | null; provider_msg: string | null; created_at: string;
  sent_at: string | null; voided: number; reason: string | null; stay_id: number | null; emitter_json: string | null;
};

const currentEmitter = (db: Db) =>
  ({ ruc: setting(db, "ruc"), razon_social: setting(db, "razon_social"), nombre_comercial: setting(db, "nombre_comercial") });

/** Antes de cambiar los datos del hotel: lo ya emitido conserva el RUC y la razón social con que se emitió. */
export const freezeEmitter = (db: Db) =>
  db.run("UPDATE receipts SET emitter_json=? WHERE emitter_json IS NULL", JSON.stringify(currentEmitter(db)));

/** Líneas guardadas, o null si no se pueden leer. */
function parseLines(json: string): Line[] | null {
  try { return JSON.parse(json); } catch { return null; }
}

export function detail(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const row = db.one<ReceiptDetail>(
    `SELECT id,kind,series,number,customer_doc_type,customer_doc,customer_name,total_cents,taxable_cents,igv_cents,
            exonerated_cents,lines_json,status,provider_ref,provider_msg,created_at,sent_at,voided,reason,stay_id,emitter_json
     FROM receipts WHERE id=?`, c.params[0]);
  if (!row) throw notFound("Comprobante no encontrado");
  const { series, number, lines_json, voided, emitter_json, ...receipt } = row;
  return {
    receipt: { ...receipt, code: code(series, number), lines: parseLines(lines_json), voided: voided === 1 },
    simulated: PSE_IS_SIMULATED,
    emitter: emitter_json ? JSON.parse(emitter_json) : currentEmitter(db),
  };
}

/** Anular = emitir una nota de crédito por el total. Solo con contraseña de administrador. */
export async function voidReceipt(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const approval = await adminApproval(c.db, c.body.pin);
  const reason = str(c.body.reason ?? "").trim();
  return c.tx(() => {
    const { db } = c;
    const admin = checkAdminPin(db, approval);
    if (reason.length < 4) throw bad("Escribe el motivo de la anulación");
    const id = c.params[0];
    const voided = db.one<{ kind: string; voided: number; lines_json: string; customer_doc_type: string | null; customer_doc: string | null; customer_name: string | null; stay_id: number | null }>(
      "SELECT kind,voided,lines_json,customer_doc_type,customer_doc,customer_name,stay_id FROM receipts WHERE id=?", id);
    if (!voided) throw notFound("Comprobante no encontrado");
    if (voided.kind === "nota_credito" || voided.voided === 1) throw bad("Este comprobante ya está anulado o es una nota de crédito");
    const creditNote = emit(db, {
      userId: c.user.id, kind: "nota_credito", stayId: voided.stay_id, refReceiptId: id, reason,
      customer: { kind: "nota_credito", doc_type: voided.customer_doc_type, doc: voided.customer_doc, name: voided.customer_name },
      lines: parseLines(voided.lines_json) ?? [], // sin líneas, emit lo rechaza
    });
    db.run("UPDATE receipts SET voided=1 WHERE id=?", id);
    audit(db, c.user.id, "anulacion", null, `comprobante ${id} → NC ${creditNote}; autoriza admin ${admin}; motivo: ${reason}`);
    return { nota_credito: receiptBrief(db, creditNote) };
  });
}

/** Simula caída/regreso de internet o del PSE (para pruebas y para pausar envíos). */
export function setPseOnline(c: Ctx) {
  requireRole(c.user, "admin");
  const online = bool(c.body.online);
  return c.tx(() => {
    setSetting(c.db, "pse_online", online ? "1" : "0");
    audit(c.db, c.user.id, "pse", null, online ? "envío activado" : "envío pausado");
    return { pse_online: online };
  });
}
