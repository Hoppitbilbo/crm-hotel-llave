// Comprobantes electrónicos (SUNAT). Llave no es un OSE: arma el comprobante, lo numera y lo deja en cola;
// un proveedor (PSE/OSE) lo firma y lo envía. Aquí va un proveedor simulado, que el servidor envía cada 4 s.

import { type Ctx, adminApproval, checkAdminPin, requireRole } from "./ctx";
import { igvSplit, validDoc, validRuc } from "./logic";
import {
  DAY, type Db, audit, bad, bool, clean, notFound, nowS, obj, optStr, parseTs, setSetting, setting, settingInt, soles, str, ts,
} from "./util";

export type Line = { desc: string; qty: number; unit_cents: number; total_cents: number; igv: string };
export const Line = (desc: string, qty: number, unit: number, igv: string): Line => ({ desc, qty, unit_cents: unit, total_cents: qty * unit, igv });

export type Customer = { kind: string; doc_type: string | null; doc: string | null; name: string | null };
export const ANON: Customer = { kind: "boleta", doc_type: null, doc: null, name: null };
export const customer = (v: unknown): Customer => {
  const o = obj(v);
  return { kind: optStr(o.kind) ?? "boleta", doc_type: optStr(o.doc_type), doc: optStr(o.doc), name: optStr(o.name) };
};

const code = (series: string, number: number) => `${series}-${String(number).padStart(8, "0")}`;

/** Emite (numera y guarda) un comprobante. Queda 'pendiente' hasta que el PSE lo acepte. */
export function emit(
  db: Db, userId: number, kind: string, cust: Customer, lines: Line[],
  stayId: number | null, refReceiptId: number | null, reason: string | null,
): number {
  if (!lines.length) throw bad("El comprobante no tiene líneas");
  const total = lines.reduce((s, l) => s + l.total_cents, 0);
  const gravado = lines.filter((l) => l.igv === "gravado").reduce((s, l) => s + l.total_cents, 0);
  const exonerado = total - gravado;
  const { taxable, igv } = igvSplit(gravado);

  const docType = clean(cust.doc_type)?.toUpperCase() ?? null;
  const doc = clean(cust.doc);
  const name = clean(cust.name);

  let series: string;
  if (kind === "factura") {
    if (docType !== "RUC") throw bad("La factura solo se emite a quien tiene RUC");
    if (!validRuc(doc ?? "")) throw bad("RUC no válido (revisa el dígito verificador)");
    if (!name) throw bad("La factura necesita razón social");
    series = setting(db, "serie_factura") ?? "F001";
  } else if (kind === "boleta") {
    const limit = settingInt(db, "boleta_identificar_desde", 70000);
    if (total > limit && !doc) throw bad(`Boleta mayor a ${soles(limit)}: identifica al cliente (DNI, CE o pasaporte)`);
    if (docType && doc && !validDoc(docType, doc)) throw bad(`${docType} no válido: ${doc}`);
    series = setting(db, "serie_boleta") ?? "B001";
  } else if (kind === "nota_credito") {
    if (refReceiptId == null) throw bad("Falta el comprobante de referencia");
    const refk = db.val<string>("SELECT kind FROM receipts WHERE id=?", refReceiptId);
    series = refk === "factura" ? setting(db, "serie_nc_factura") ?? "FC01" : setting(db, "serie_nc_boleta") ?? "BC01";
  } else {
    throw bad("Tipo de comprobante desconocido");
  }

  return db.insert(
    `INSERT INTO receipts(kind,series,number,stay_id,ref_receipt_id,reason,customer_doc_type,customer_doc,customer_name,
       total_cents,taxable_cents,igv_cents,exonerated_cents,lines_json,created_at,user_id)
     VALUES(?,?,(SELECT COALESCE(MAX(number),0)+1 FROM receipts WHERE series=?),?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    kind, series, series, stayId, refReceiptId, reason, docType, doc, name,
    total, taxable, igv, exonerado, JSON.stringify(lines), nowS(), userId);
}

export function receiptBrief(db: Db, id: number) {
  const r = db.one<{ id: number; kind: string; series: string; number: number; total_cents: number; status: string }>(
    "SELECT id,kind,series,number,total_cents,status FROM receipts WHERE id=?", id)!;
  return { id: r.id, kind: r.kind, code: code(r.series, r.number), total_cents: r.total_cents, status: r.status };
}

// ---------- proveedor PSE/OSE ----------

type Outgoing = { id: number; kind: string; series: string; number: number; total_cents: number };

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

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const plazoB = settingInt(db, "plazo_boleta_dias", 5);
  const plazoF = settingInt(db, "plazo_factura_dias", 1);
  const status = c.query.get("status");
  const lim = Math.min(Math.max(Number.parseInt(c.query.get("limit") ?? "100", 10) || 100, 1), 500);
  const t = Date.now();
  type R = {
    id: number; kind: string; series: string; number: number; customer_doc: string | null; customer_name: string | null;
    total_cents: number; igv_cents: number; status: string; provider_ref: string | null; provider_msg: string | null;
    voided: number; created_at: string; sent_at: string | null; ref_receipt_id: number | null;
  };
  const rows = db.all<R>(
    `SELECT id,kind,series,number,customer_doc,customer_name,total_cents,igv_cents,status,provider_ref,provider_msg,
            voided,created_at,sent_at,ref_receipt_id
     FROM receipts WHERE (?1 IS NULL OR status=?1) ORDER BY id DESC LIMIT ?2`, status, lim,
  ).map((r) => {
    const days = r.series.startsWith("F") ? plazoF : plazoB;
    const deadline = parseTs(r.created_at) + days * DAY;
    const hoursLeft = Math.trunc((deadline - t) / 60_000) / 60;
    return {
      id: r.id, kind: r.kind, code: code(r.series, r.number), customer_doc: r.customer_doc, customer_name: r.customer_name,
      total_cents: r.total_cents, igv_cents: r.igv_cents, status: r.status, provider_ref: r.provider_ref,
      provider_msg: r.provider_msg, voided: r.voided === 1, created_at: r.created_at, sent_at: r.sent_at,
      ref_receipt_id: r.ref_receipt_id, deadline: ts(deadline), at_risk: r.status === "pendiente" && hoursLeft < 24,
    };
  });
  const count = (s: string) => db.val("SELECT COUNT(*) FROM receipts WHERE status=?", s);
  return {
    receipts: rows,
    health: {
      pse_online: pseOnline(db),
      pendiente: count("pendiente"), aceptado: count("aceptado"), rechazado: count("rechazado"),
      oldest_pending: db.val<string | null>("SELECT MIN(created_at) FROM receipts WHERE status='pendiente'"),
      at_risk: rows.filter((r) => r.at_risk).length,
      plazo_boleta_dias: plazoB, plazo_factura_dias: plazoF,
    },
  };
}

export function detail(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  type R = {
    id: number; kind: string; series: string; number: number; customer_doc_type: string | null; customer_doc: string | null;
    customer_name: string | null; total_cents: number; taxable_cents: number; igv_cents: number; exonerated_cents: number;
    lines_json: string; status: string; provider_ref: string | null; provider_msg: string | null; created_at: string;
    sent_at: string | null; voided: number; reason: string | null; stay_id: number | null;
  };
  const r = db.one<R>(
    `SELECT id,kind,series,number,customer_doc_type,customer_doc,customer_name,total_cents,taxable_cents,igv_cents,
            exonerated_cents,lines_json,status,provider_ref,provider_msg,created_at,sent_at,voided,reason,stay_id
     FROM receipts WHERE id=?`, c.params[0]);
  if (!r) throw notFound("Comprobante no encontrado");
  let lines: unknown = null;
  try { lines = JSON.parse(r.lines_json); } catch { /* líneas ilegibles: null, como en Rust */ }
  const { series, number, lines_json, voided, ...rest } = r;
  return {
    receipt: { ...rest, code: code(series, number), lines, voided: voided === 1 },
    emitter: { ruc: setting(db, "ruc"), razon_social: setting(db, "razon_social"), nombre_comercial: setting(db, "nombre_comercial") },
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
    const r = db.one<{ kind: string; voided: number; lines_json: string; customer_doc_type: string | null; customer_doc: string | null; customer_name: string | null; stay_id: number | null }>(
      "SELECT kind,voided,lines_json,customer_doc_type,customer_doc,customer_name,stay_id FROM receipts WHERE id=?", id);
    if (!r) throw notFound("Comprobante no encontrado");
    if (r.kind === "nota_credito" || r.voided === 1) throw bad("Este comprobante ya está anulado o es una nota de crédito");
    let lines: Line[] = [];
    try { lines = JSON.parse(r.lines_json); } catch { /* sin líneas: emit lo rechaza */ }
    const cust: Customer = { kind: "nota_credito", doc_type: r.customer_doc_type, doc: r.customer_doc, name: r.customer_name };
    const nc = emit(db, c.user.id, "nota_credito", cust, lines, r.stay_id, id, reason);
    db.run("UPDATE receipts SET voided=1 WHERE id=?", id);
    audit(db, c.user.id, "anulacion", null, `comprobante ${id} → NC ${nc}; autoriza admin ${admin}; motivo: ${reason}`);
    return { nota_credito: receiptBrief(db, nc) };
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
