// Configuración: dati e logo dell'hotel, moduli SUNAT e RENIEC, serie dei comprobantes e regole.
// Tutto sta nella tabella settings: una modifica vale subito, senza riavviare.

import { decrypt, encrypt } from "./crypto.ts";
import { type Ctx, type EnvModules, type Features, parseFeatures, requireRole } from "./ctx.ts";
import { bad, conflict, notFound } from "./errors.ts";
import { bool, clean, int, optStr, str } from "./input.ts";
import { validRuc } from "./logic.ts";
import { parseImage } from "./photos.ts";
import { EXAMPLE_RUC } from "./seed.ts";
import { type Db, audit, setSetting, setting, settingInt } from "./sql.ts";
import { PSE_IS_SIMULATED, freezeEmitter } from "./sunat.ts";

// ---------------- moduli ----------------

const storedFlag = (db: Db, key: string): boolean | null => {
  const value = setting(db, key);
  return value == null ? null : value === "1";
};

/** Il file .env dà il valore iniziale; da quando si usa l'interruttore in Configuración vale quello. */
export function activeFeatures(db: Db, env: EnvModules): Features {
  const reniec = storedFlag(db, "modulo_reniec");
  // con l'interruttore salvato, LLAVE_RENIEC e il suo token nel file .env non servono più
  const initial = parseFeatures(reniec == null ? env : { ...env, LLAVE_RENIEC: "0" });
  return { sunat: storedFlag(db, "modulo_sunat") ?? initial.sunat, reniec: reniec ?? initial.reniec };
}

const hasStoredToken = (db: Db) => setting(db, "decolecta_token_enc") != null;

/** Token de Decolecta: quello salvato (cifrato) in Configuración, altrimenti quello del file .env. */
export async function reniecToken(c: Ctx): Promise<string | null> {
  const stored = setting(c.db, "decolecta_token_enc");
  return (stored ? await decrypt(await c.key(), stored) : c.secrets.decolecta?.trim()) || null;
}

/** Perché SUNAT non si può attivare adesso, o null se si può. In demo il PSE simulato va bene. */
function sunatBlocker(db: Db, demo: boolean): string | null {
  if (demo) return null;
  if (PSE_IS_SIMULATED) return "Falta conectar un proveedor (PSE): sin él ningún comprobante llega a SUNAT";
  const ruc = setting(db, "ruc") ?? "";
  if (ruc === EXAMPLE_RUC || !validRuc(ruc)) return "Primero guarda el RUC del hotel";
  return null;
}

// ---------------- identità dell'hotel ----------------

/** Finché il RUC è quello di esempio, i dati dell'hotel non sono ancora stati scritti. */
export const needsSetup = (db: Db, demo: boolean) => !demo && setting(db, "ruc") === EXAMPLE_RUC;

/** La versione nell'indirizzo cambia a ogni caricamento: il browser può tenere il logo in cache. */
const logoUrl = (db: Db) => (setting(db, "logo") ? `/api/logo?v=${setting(db, "logo_version")}` : null);

/** Nome e logo: gli unici dati pubblici, servono alla pagina di accesso. */
export const brand = (db: Db, demo: boolean) => ({
  hotel: needsSetup(db, demo) ? null : setting(db, "nombre_comercial"),
  logo: logoUrl(db),
});

export function logoImage(db: Db): Response {
  const logo = setting(db, "logo");
  if (!logo) throw notFound("Sin logo");
  const { mime, bytes } = parseImage(logo, MAX_LOGO_BYTES);
  return new Response(bytes, { headers: { "content-type": mime, "cache-control": "public, max-age=31536000, immutable" } });
}

// ---------------- API ----------------

const SERIES = {
  serie_boleta: { label: "Boleta", letter: "B" },
  serie_factura: { label: "Factura", letter: "F" },
  serie_nc_boleta: { label: "Nota de crédito de boleta", letter: "B" },
  serie_nc_factura: { label: "Nota de crédito de factura", letter: "F" },
};
const RULES = {
  limpieza_max_min: { label: "Minutos máximos de limpieza", min: 5, max: 240, byDefault: 20 },
  aviso_vencimiento_min: { label: "Aviso antes del vencimiento", min: 1, max: 120, byDefault: 10 },
  fotos_dias: { label: "Días que se guardan las fotos", min: 0, max: 3650, byDefault: 60 },
};
type SeriesKey = keyof typeof SERIES;
type RuleKey = keyof typeof RULES;
const seriesKeys = Object.keys(SERIES) as SeriesKey[];
const ruleKeys = Object.keys(RULES) as RuleKey[];

const HOTEL_KEYS = ["nombre_comercial", "sede_nombre", "razon_social", "ruc"] as const;
const MAX_TEXT = 100;
/** Il browser lo riduce a 512 px: molto sotto questo limite. */
const MAX_LOGO_BYTES = 300_000;

export function get(c: Ctx) {
  requireRole(c.user, "admin");
  const { db, demo } = c;
  return {
    hotel: { ...Object.fromEntries(HOTEL_KEYS.map((key) => [key, setting(db, key) ?? ""])), logo: logoUrl(db) },
    needs_setup: needsSetup(db, demo),
    sunat: {
      can_test_nubefact: demo, active: c.features.sunat, blocker: sunatBlocker(db, demo), simulated: PSE_IS_SIMULATED,
      series: Object.fromEntries(seriesKeys.map((key) => [key, setting(db, key) ?? ""])),
    },
    // il token non esce mai dal server: si sa solo se c'è
    reniec: { active: c.features.reniec, has_token: hasStoredToken(db) || !!c.secrets.decolecta?.trim() },
    rules: Object.fromEntries(ruleKeys.map((key) => [key, settingInt(db, key, RULES[key].byDefault)])),
  };
}

export function saveHotel(c: Ctx) {
  requireRole(c.user, "admin");
  const text = (key: string) => clean(c.body[key]) ?? "";
  const hotel = { nombre_comercial: text("nombre_comercial"), sede_nombre: text("sede_nombre"), razon_social: text("razon_social"), ruc: text("ruc") };
  if (hotel.nombre_comercial.length < 2) throw bad("Escribe el nombre del hotel");
  if (Object.values(hotel).some((value) => value.length > MAX_TEXT)) throw bad(`Máximo ${MAX_TEXT} caracteres por campo`);
  if (hotel.ruc && !validRuc(hotel.ruc)) throw bad("RUC no válido (revisa el dígito verificador)");
  if (hotel.ruc === EXAMPLE_RUC && !c.demo) throw bad("Ese es el RUC de ejemplo: escribe el de tu hotel");
  if (c.features.sunat && (!hotel.ruc || !hotel.razon_social)) throw bad("Con SUNAT activo hacen falta el RUC y la razón social");
  return c.tx(() => {
    const { db } = c;
    const changed = HOTEL_KEYS.filter((key) => setting(db, key) !== hotel[key]);
    // i comprobantes già emessi restano con i dati di chi li ha emessi
    if (changed.some((key) => key !== "sede_nombre")) freezeEmitter(db);
    for (const key of changed) setSetting(db, key, hotel[key]);
    if (changed.length) audit(db, c.user.id, "configuracion", null, changed.map((key) => `${key}: ${hotel[key] || "(vacío)"}`).join(" · "));
    return { ok: true };
  });
}

/** data null toglie il logo. */
export function saveLogo(c: Ctx) {
  requireRole(c.user, "admin");
  const data = optStr(c.body.data);
  if (data != null) parseImage(data, MAX_LOGO_BYTES);
  return c.tx(() => {
    setSetting(c.db, "logo", data ?? "");
    setSetting(c.db, "logo_version", Date.now().toString(36));
    audit(c.db, c.user.id, "configuracion", null, data ? "logo cambiado" : "logo quitado");
    return { logo: logoUrl(c.db) };
  });
}

export function saveSunat(c: Ctx) {
  requireRole(c.user, "admin");
  const active = bool(c.body.active);
  return c.tx(() => {
    const blocker = active && !c.features.sunat ? sunatBlocker(c.db, c.demo) : null;
    if (blocker) throw conflict(blocker);
    setSetting(c.db, "modulo_sunat", active ? "1" : "0");
    audit(c.db, c.user.id, "configuracion", null, `SUNAT ${active ? "activado" : "desactivado"}`);
    return { active };
  });
}

export function saveSeries(c: Ctx) {
  requireRole(c.user, "admin");
  const series = seriesKeys.map((key): [SeriesKey, string] => {
    const { label, letter } = SERIES[key];
    const value = str(c.body[key]).trim().toUpperCase();
    if (!new RegExp(`^${letter}[A-Z0-9]{3}$`).test(value)) throw bad(`${label}: la serie es ${letter} y 3 letras o números (ej. ${letter}001)`);
    return [key, value];
  });
  if (new Set(series.map(([, value]) => value)).size < series.length) throw bad("Cada tipo de comprobante necesita una serie distinta");
  return c.tx(() => {
    for (const [key, value] of series) setSetting(c.db, key, value);
    audit(c.db, c.user.id, "configuracion", null, `series ${series.map(([, value]) => value).join(", ")}`);
    return { ok: true };
  });
}

/** token vuoto = resta quello che c'è. */
export async function saveReniec(c: Ctx) {
  requireRole(c.user, "admin");
  const active = bool(c.body.active);
  const token = clean(c.body.token);
  if (token && !/^[\x21-\x7e]{8,300}$/.test(token)) throw bad("El token no parece válido: cópialo completo, sin espacios");
  const encrypted = token ? await encrypt(await c.key(), token) : null;
  return c.tx(() => {
    const { db } = c;
    if (active && !encrypted && !hasStoredToken(db) && !c.secrets.decolecta?.trim()) throw bad("Para activar RENIEC pega el token de Decolecta");
    if (encrypted) setSetting(db, "decolecta_token_enc", encrypted);
    setSetting(db, "modulo_reniec", active ? "1" : "0");
    audit(db, c.user.id, "configuracion", null, `RENIEC ${active ? "activado" : "desactivado"}${encrypted ? " · token cambiado" : ""}`);
    return { active };
  });
}

export function saveRules(c: Ctx) {
  requireRole(c.user, "admin");
  const rules = ruleKeys.map((key): [RuleKey, number] => {
    const { label, min, max } = RULES[key];
    const value = int(c.body[key], `${label}: escribe un número entero`);
    if (value < min || value > max) throw bad(`${label}: entre ${min} y ${max}`);
    return [key, value];
  });
  return c.tx(() => {
    for (const [key, value] of rules) setSetting(c.db, key, String(value));
    audit(c.db, c.user.id, "configuracion", null, rules.map(([key, value]) => `${key}: ${value}`).join(" · "));
    return { ok: true };
  });
}
