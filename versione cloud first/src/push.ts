// Notifiche sul telefono (Web Push) per l'alta domanda prevista, anche con Llave chiusa.
// Senza contenuto: Google/Apple/Mozilla ricevono solo un segnale firmato (VAPID, RFC 8292); il telefono poi chiede il testo a Llave.
// Una notifica per fascia, mai tra le 22 e le 8. Il preavviso è di 12 ore, quindi la pausa notturna non ne fa perdere nessuna.

import { type KeyObject, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import type { Ctx } from "./ctx";
import { type CryptoKey, decrypt, encrypt } from "./crypto";
import { forecast } from "./demand";
import { type Db, HttpError, bad, hourPe, notFound, nowS, setSetting, setting, str, ts } from "./util";

const NOTICE = 12 * 3600_000, QUIET_FROM = 22, QUIET_TO = 8, RETRY = 15 * 60_000, MAX_PER_USER = 10;
/** Solo i servizi di notifica dei browser: l'indirizzo arriva dal telefono e il server non deve chiamare altro. */
const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)$/;

export function validEndpoint(v: unknown): string {
  const s = str(v, "Suscripción no válida");
  let u: URL;
  try { u = new URL(s); } catch { throw bad("Suscripción no válida"); }
  if (s.length > 1000 || u.protocol !== "https:" || u.port || u.username || !HOSTS.test(u.hostname)) throw bad("Este navegador no permite avisos de Llave");
  return u.href;
}

type Keys = { publicKey: string; privateKey: KeyObject };
/** Chiavi VAPID dell'installazione: create al primo uso, la privata cifrata con LLAVE_KEY. */
export async function vapidKeys(db: Db, key: CryptoKey): Promise<Keys> {
  const pub = setting(db, "push_public"), saved = setting(db, "push_private_enc");
  const der = saved ? await decrypt(key, saved) : null;
  if (pub && der) return { publicKey: pub, privateKey: createPrivateKey({ key: Buffer.from(der, "base64"), format: "der", type: "pkcs8" }) };
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
  const enc = await encrypt(key, pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"));
  return db.tx(() => {
    // due richieste insieme: vale la prima coppia salvata
    if (!saved && setting(db, "push_public")) return null;
    setSetting(db, "push_public", publicKey);
    setSetting(db, "push_private_enc", enc);
    db.run("DELETE FROM push_subscriptions"); // legate alla chiave di prima
    return { publicKey, privateKey: pair.privateKey };
  }) ?? vapidKeys(db, key);
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
export function vapidHeader(endpoint: string, origin: string, k: Keys, now = Date.now()): string {
  const body = `${b64({ typ: "JWT", alg: "ES256" })}.${b64({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: origin })}`;
  return `vapid t=${body}.${sign("sha256", Buffer.from(body), { key: k.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}, k=${k.publicKey}`;
}

type Sub = { id: number; endpoint: string; origin: string };
/** true = consegnata al servizio, false = da riprovare, "gone" = il telefono ha tolto gli avvisi. */
async function send(sub: Sub, k: Keys, ttl: number): Promise<true | false | "gone"> {
  try {
    const r = await fetch(sub.endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { authorization: vapidHeader(sub.endpoint, sub.origin, k), ttl: String(ttl), urgency: "high", topic: "demanda", "content-length": "0" },
    });
    if (r.status === 404 || r.status === 410) return "gone";
    if (!r.ok) console.error(`Aviso al teléfono rechazado: ${new URL(sub.endpoint).hostname} ${r.status}`);
    return r.ok;
  } catch {
    return false;
  }
}

export async function publicKey(c: Ctx) {
  return { key: (await vapidKeys(c.db, await c.key())).publicKey };
}
export function subscribe(c: Ctx) {
  const endpoint = validEndpoint(c.body.endpoint);
  return c.tx(() => {
    // stesso telefono, altra persona: passa a chi è entrato adesso
    c.db.run(`INSERT INTO push_subscriptions(user_id,endpoint,origin,created_at) VALUES(?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, origin=excluded.origin`, c.user.id, endpoint, c.origin, nowS());
    c.db.run("DELETE FROM push_subscriptions WHERE user_id=?1 AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id=?1 ORDER BY id DESC LIMIT ?2)", c.user.id, MAX_PER_USER);
    return { ok: true };
  });
}
export function unsubscribe(c: Ctx) {
  c.db.run("DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?", str(c.body.endpoint), c.user.id);
  return { ok: true };
}
export async function test(c: Ctx) {
  const sub = c.db.one<Sub>("SELECT id,endpoint,origin FROM push_subscriptions WHERE endpoint=? AND user_id=?", str(c.body.endpoint), c.user.id);
  if (!sub) throw notFound("Activa primero los avisos en este teléfono");
  const r = await send(sub, await vapidKeys(c.db, await c.key()), 300);
  if (r !== true) throw new HttpError(502, "El servicio de avisos no respondió: intenta de nuevo");
  return { ok: true };
}

const retryAt = new Map<number, number>();
let sending = false;
/** Il server la chiama ogni minuto. */
export async function tick(db: Db, key: () => Promise<CryptoKey>, now = Date.now()): Promise<number> {
  const h = hourPe(now);
  if (sending || h >= QUIET_FROM || h < QUIET_TO) return 0;
  if (!db.val("SELECT EXISTS(SELECT 1 FROM push_subscriptions)")) return 0;
  const w = forecast(db).windows.find((x) => x.start > now && x.start <= now + NOTICE);
  if (!w) return 0;
  // chi non ha più accesso a Llave non riceve avvisi
  db.run("DELETE FROM push_subscriptions WHERE user_id IN (SELECT id FROM users WHERE active=0)");
  const subs = db.all<Sub>("SELECT id,endpoint,origin FROM push_subscriptions WHERE notified_until IS NULL OR notified_until<=?", ts(w.start)).filter((s) => (retryAt.get(s.id) ?? 0) <= now);
  if (!subs.length) return 0;
  sending = true;
  try {
    const k = await vapidKeys(db, await key());
    const done = await Promise.all(subs.map(async (s) => {
      const r = await send(s, k, Math.ceil((w.end - now) / 1000));
      if (r === "gone") db.run("DELETE FROM push_subscriptions WHERE id=?", s.id);
      else if (r) { db.run("UPDATE push_subscriptions SET notified_until=? WHERE id=?", ts(w.end), s.id); retryAt.delete(s.id); }
      else retryAt.set(s.id, now + RETRY);
      return r === true;
    }));
    return done.filter(Boolean).length;
  } finally { sending = false; }
}
