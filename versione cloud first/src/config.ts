// Configurazione dall'interfaccia (solo amministrazione): dati dell'hotel, stanze, tariffe, moduli e indirizzo https.
// I moduli scelti qui valgono più del file .env, che resta il valore di partenza.

import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { type CryptoKey, decrypt, encrypt } from "./crypto";
import { type Ctx, type Features, parseFeatures, requireRole } from "./ctx";
import { validRuc } from "./logic";
import { type Db, HttpError, type Json, audit, bad, bool, clean, conflict, int, notFound, nowS, optInt, setSetting, setting, settingInt, soles, str } from "./util";

type ModuleEnv = Parameters<typeof parseFeatures>[0];
export type Modules = { features: Features; decolecta?: string };

/** Moduli attivi: .env come base, poi le scelte fatte nell'interfaccia. */
export async function loadModules(db: Db, env: ModuleEnv, key: () => Promise<CryptoKey>): Promise<Modules> {
  const features = parseFeatures(env);
  const saved = setting(db, "decolecta_enc");
  const decolecta = (saved && await decrypt(await key(), saved)) || env.DECOLECTA_TOKEN?.trim() || undefined;
  for (const m of ["sunat", "reniec"] as const) {
    const v = setting(db, `mod_${m}`);
    if (v != null) features[m] = v === "1";
  }
  if (!decolecta) features.reniec = false;
  return { features, decolecta };
}

// ---------- hotel ----------
const text = (v: unknown, what: string, max: number, required = false) => {
  const s = clean(v) ?? "";
  if (required && !s) throw bad(`Escribe ${what}`);
  if (s.length > max) throw bad(`${what}: máximo ${max} caracteres`);
  return s;
};
const SERIES = [["serie_boleta", /^B[A-Z0-9]{3}$/, "Serie de boletas: B y 3 letras o números (B001)"], ["serie_factura", /^F[A-Z0-9]{3}$/, "Serie de facturas: F y 3 letras o números (F001)"],
  ["serie_nc_boleta", /^B[A-Z0-9]{3}$/, "Serie de notas de crédito de boletas: empieza con B (BC01)"], ["serie_nc_factura", /^F[A-Z0-9]{3}$/, "Serie de notas de crédito de facturas: empieza con F (FC01)"]] as const;
const LIMITS = [["limpieza_max_min", 5, 240, "Minutos de limpieza", 20], ["aviso_vencimiento_min", 1, 120, "Aviso antes del fin del turno", 10], ["fotos_dias", 7, 730, "Días que se guardan las fotos", 60]] as const;

/** Nome, sede e dati fiscali. Usata anche dalla prima installazione. */
export function writeHotel(db: Db, b: Json, sunat: boolean) {
  const ruc = text(b.ruc, "RUC", 11), legal = text(b.legal, "Razón social", 120);
  if (ruc && !validRuc(ruc)) throw bad("RUC no válido (revisa los 11 dígitos)");
  if (sunat && (!ruc || !legal)) throw bad("Con comprobantes electrónicos hacen falta RUC y razón social");
  for (const [k, v] of [["nombre_comercial", text(b.name, "el nombre del hotel", 60, true)], ["sede_nombre", text(b.site, "Sede", 60)], ["razon_social", legal], ["ruc", ruc]]) setSetting(db, k, v);
}

export function saveHotel(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body;
  const series = SERIES.map(([k, re, msg]) => { const v = str(b[k], msg).trim().toUpperCase(); if (!re.test(v)) throw bad(msg); return [k, v]; });
  if (new Set(series.map(([, v]) => v)).size < series.length) throw bad("Cada tipo de comprobante necesita una serie distinta");
  const limits = LIMITS.map(([k, lo, hi, what]) => { const n = int(b[k], `${what}: número no válido`); if (n < lo || n > hi) throw bad(`${what}: de ${lo} a ${hi}`); return [k, String(n)]; });
  return c.tx(() => {
    writeHotel(c.db, b, c.features.sunat);
    for (const [k, v] of [...series, ...limits]) setSetting(c.db, k, v);
    audit(c.db, c.user.id, "configuracion", null, `datos del hotel · RUC ${setting(c.db, "ruc") || "sin definir"}`);
    return { ok: true };
  });
}

export async function saveModules(c: Ctx) {
  requireRole(c.user, "admin");
  const sunat = bool(c.body.sunat), reniec = bool(c.body.reniec), token = clean(c.body.token);
  if (token && token.length > 300) throw bad("Token no válido");
  if (sunat && !(validRuc(setting(c.db, "ruc") ?? "") && setting(c.db, "razon_social"))) throw bad("Primero guarda el RUC y la razón social");
  if (reniec && !token && !c.secrets.decolecta) throw bad("Para consultar el DNI escribe el token de Decolecta");
  const enc = token ? await encrypt(await c.key(), token) : null;
  c.tx(() => {
    setSetting(c.db, "mod_sunat", sunat ? "1" : "0");
    setSetting(c.db, "mod_reniec", reniec ? "1" : "0");
    if (enc) setSetting(c.db, "decolecta_enc", enc);
    audit(c.db, c.user.id, "configuracion", null, `módulos: SUNAT ${sunat ? "sí" : "no"} · RENIEC ${reniec ? "sí" : "no"}${enc ? " · token nuevo" : ""}`);
  });
  await c.reload();
  return { ok: true };
}

// ---------- stanze, tipi e tariffe ----------
export function saveType(c: Ctx) {
  requireRole(c.user, "admin");
  const id = optInt(c.body.id), name = text(c.body.name, "el nombre del tipo", 30, true), jacuzzi = bool(c.body.jacuzzi), tv = bool(c.body.has_tv);
  return c.tx(() => {
    if (c.db.val("SELECT COUNT(*) FROM room_types WHERE name=? COLLATE NOCASE AND id IS NOT ?", name, id)) throw conflict(`El tipo ${name} ya existe`);
    if (id == null) c.db.run("INSERT INTO room_types(name,jacuzzi,has_tv) VALUES(?,?,?)", name, jacuzzi, tv);
    else if (!c.db.run("UPDATE room_types SET name=?,jacuzzi=?,has_tv=? WHERE id=?", name, jacuzzi, tv, id)) throw notFound("Tipo no encontrado");
    audit(c.db, c.user.id, "configuracion", null, `tipo de habitación ${name}`);
    return { ok: true };
  });
}

const ROOM = /^[\p{L}\d-]{1,8}$/u;
/** Senza id crea una o più stanze ("101, 102, 103"); con id modifica quella. */
export function saveRoom(c: Ctx) {
  requireRole(c.user, "admin");
  const id = optInt(c.body.id), type = int(c.body.type_id, "Elige el tipo"), name = text(c.body.name, "Nombre", 30) || null;
  const numbers = [...new Set(str(c.body.number).split(/[\s,;]+/).filter(Boolean))];
  if (!numbers.length || numbers.length > 200 || numbers.some((n) => !ROOM.test(n))) throw bad("Número de habitación: hasta 8 letras o números, separados por comas");
  if (id != null && numbers.length > 1) throw bad("Escribe un solo número");
  return c.tx(() => {
    const { db } = c;
    if (!db.val("SELECT COUNT(*) FROM room_types WHERE id=?", type)) throw notFound("Tipo no encontrado");
    for (const n of numbers) if (db.val("SELECT COUNT(*) FROM rooms WHERE number=? COLLATE NOCASE AND id IS NOT ?", n, id)) throw conflict(`La habitación ${n} ya existe`);
    if (id == null) {
      for (const n of numbers) db.run("INSERT INTO rooms(number,name,type_id,state,state_since) VALUES(?,?,?,'libre',?)", n, numbers.length === 1 ? name : null, type, nowS());
    } else {
      const cur = db.one<{ type_id: number; state: string }>("SELECT type_id,state FROM rooms WHERE id=?", id);
      if (!cur) throw notFound("Habitación no encontrada");
      if (cur.type_id !== type && cur.state === "ocupada") throw conflict("Está ocupada: cambia el tipo cuando se libere");
      db.run("UPDATE rooms SET number=?,name=?,type_id=? WHERE id=?", numbers[0], name, type, id);
    }
    audit(db, c.user.id, "configuracion", null, `habitación ${numbers.join(", ")}`);
    return { count: numbers.length };
  });
}
/** Solo se mai usata: lo storico (turni, pulizie, registro) deve restare leggibile. */
export function deleteRoom(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => {
    const r = c.db.one<{ number: string }>("SELECT number FROM rooms WHERE id=?", c.params[0]);
    if (!r) throw notFound("Habitación no encontrada");
    if (c.db.val("SELECT EXISTS(SELECT 1 FROM audit WHERE room_id=?)", c.params[0])) throw conflict(`La ${r.number} ya tiene historial: bloquéala desde el Tablero`);
    try { c.db.run("DELETE FROM rooms WHERE id=?", c.params[0]); } catch { throw conflict(`La ${r.number} ya tiene historial: bloquéala desde el Tablero`); }
    audit(c.db, c.user.id, "configuracion", null, `habitación ${r.number} eliminada`);
    return { ok: true };
  });
}

export function saveTariff(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body, id = optInt(b.id), active = bool(b.active, true), name = text(b.name, "el nombre de la tarifa", 40, true), kind = str(b.kind);
  const num = (v: unknown, what: string, lo: number, hi: number) => { const n = int(v, `${what}: número no válido`); if (n < lo || n > hi) throw bad(`${what}: de ${lo} a ${hi}`); return n; };
  const type = int(b.type_id, "Elige el tipo"), minutes = num(b.minutes, "Duración en minutos", 10, 2880), extraMin = num(b.extra_block_min, "Minutos de cada bloque extra", 5, 720), tol = num(b.tolerance_min, "Tolerancia", 0, 120);
  const price = int(b.price_cents, "Precio no válido"), extra = int(b.extra_price_cents, "Precio extra no válido");
  if (price < 0 || price > 10_000_000 || extra < 0 || extra > 10_000_000) throw bad("Precio no válido");
  if (!["bloque", "pernocte"].includes(kind)) throw bad("Elige bloque o pernocte");
  return c.tx(() => {
    const { db } = c;
    if (!db.val("SELECT COUNT(*) FROM room_types WHERE id=?", type)) throw notFound("Tipo no encontrado");
    const insert = () => db.run("INSERT INTO tariffs(type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min,active) VALUES(?,?,?,?,?,?,?,?,?)", type, name, kind, minutes, price, extraMin, extra, tol, active);
    if (id == null) insert();
    else {
      if (!db.val("SELECT COUNT(*) FROM tariffs WHERE id=?", id)) throw notFound("Tarifa no encontrada");
      // già usata: i turni aperti e lo storico tengono le condizioni di allora, la nuova versione vale da adesso
      const used = db.val("SELECT EXISTS(SELECT 1 FROM stays WHERE tariff_id=?)", id) === 1;
      if (used) { db.run("UPDATE tariffs SET active=0 WHERE id=?", id); if (active) insert(); }
      else db.run("UPDATE tariffs SET type_id=?,name=?,kind=?,minutes=?,price_cents=?,extra_block_min=?,extra_price_cents=?,tolerance_min=?,active=? WHERE id=?", type, name, kind, minutes, price, extraMin, extra, tol, active, id);
    }
    audit(db, c.user.id, "configuracion", null, `tarifa ${name} · ${soles(price)}${active ? "" : " · desactivada"}`);
    return { ok: true };
  });
}

// ---------- indirizzo https ----------
/** Identifica questo processo: così la verifica sa se il dominio arriva davvero qui. */
const INSTANCE = randomBytes(12).toString("hex");
const DOMAIN = /^(?=.{4,190}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/** Risposta a Caddy, che la chiede prima di ottenere un certificato: solo per il dominio scritto in Configuración. */
export function tlsCheck(db: Db, domain: string | null): string | null {
  return domain && domain === setting(db, "dominio") ? INSTANCE : null;
}
export function writeDomain(db: Db, v: unknown): string {
  const d = str(v, "Escribe el dominio").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!DOMAIN.test(d)) throw bad("Dominio no válido. Ejemplo: llave.mihotel.com");
  if (d !== setting(db, "dominio")) { setSetting(db, "dominio", d); setSetting(db, "dominio_ok", "0"); }
  return d;
}
/** Dominio già verificato: chi ci arriva senza https viene rimandato su https. */
export const httpsDomain = (db: Db) => setting(db, "dominio_ok") === "1" ? setting(db, "dominio") : null;
/** Chiama se stesso passando da internet. La prima volta il certificato può richiedere qualche secondo. */
export async function verifyDomain(db: Db, d: string): Promise<{ ok: boolean; message: string }> {
  let ok = false;
  try {
    const r = await fetch(`https://${d}/tls-check?domain=${d}`, { redirect: "error", signal: AbortSignal.timeout(40_000) });
    ok = r.ok && (await r.text()) === INSTANCE;
  } catch { /* sotto si spiega perché */ }
  if (setting(db, "dominio") === d) setSetting(db, "dominio_ok", ok ? "1" : "0");
  if (ok) return { ok, message: `Listo: Llave responde en https://${d}` };
  const ip = await lookup(d).then((x) => x.address, () => null);
  return { ok, message: ip ? `${d} apunta a ${ip}, pero todavía no llega a este Llave con https. Revisa que esa sea la IP del servidor y que los puertos 80 y 443 estén abiertos; luego verifica otra vez.`
    : `${d} todavía no apunta a ningún servidor. Crea el registro A y espera unos minutos (a veces horas).` };
}
export async function saveDomain(c: Ctx) {
  requireRole(c.user, "admin");
  const d = c.tx(() => {
    const before = setting(c.db, "dominio"), now = writeDomain(c.db, c.body.domain);
    if (before !== now) audit(c.db, c.user.id, "configuracion", null, `dominio ${now}`);
    return now;
  });
  return verifyDomain(c.db, d);
}

// ---------- lettura ----------
export function view(c: Ctx) {
  requireRole(c.user, "admin");
  const { db } = c;
  const s = (k: string) => setting(db, k) ?? "";
  return {
    hotel: { name: s("nombre_comercial"), site: s("sede_nombre"), legal: s("razon_social"), ruc: s("ruc"),
      ...Object.fromEntries(SERIES.map(([k]) => [k, s(k)])), ...Object.fromEntries(LIMITS.map(([k, , , , def]) => [k, settingInt(db, k, def)])) },
    modules: { ...c.features, has_token: !!c.secrets.decolecta },
    domain: { name: s("dominio"), ok: s("dominio_ok") === "1" },
    types: db.all<{ jacuzzi: number; has_tv: number }>("SELECT id,name,jacuzzi,has_tv FROM room_types ORDER BY id").map((t) => ({ ...t, jacuzzi: t.jacuzzi === 1, has_tv: t.has_tv === 1 })),
    rooms: db.all("SELECT id,number,name,type_id,state FROM rooms ORDER BY id"),
    tariffs: db.all("SELECT id,type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min FROM tariffs WHERE active=1 ORDER BY type_id,minutes"),
    users: db.val("SELECT COUNT(*) FROM users WHERE active=1"),
    bi: !!setting(db, "bi_key_hash"),
  };
}

// ---------- prima installazione ----------
/** Codice da scrivere nella pagina di installazione: si vede solo nel registro del server, così nessun altro può farla per primo. */
export function setupCode(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...randomBytes(8)].map((x) => abc[x % 32]).join("").replace(/(.{4})/, "$1-");
}
export const wrongCode = () => new HttpError(403, "Código de instalación incorrecto. Está en el registro del servidor.");
