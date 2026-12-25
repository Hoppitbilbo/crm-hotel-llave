// Collegamento a Power BI: un solo indirizzo di sola lettura (/api/bi/llave.xlsx) con tutte le tabelle, protetto da una chiave.
// Spento finché l'amministratore non crea la chiave. Power BI la manda con autenticazione "Basic" a ogni aggiornamento.
// Mai dati degli ospiti né testi liberi (le note potrebbero nominarli): vedi biTables in analytics.ts.

import { createHash, timingSafeEqual } from "node:crypto";
import { biTables } from "./analytics";
import { type Ctx, type Features, requireRole } from "./ctx";
import { randomToken } from "./crypto";
import { type Db, audit, nowS, setSetting, setting } from "./util";
import { toXlsx } from "./xlsx";

// la chiave è casuale e lunga: basta un hash veloce, non serve scrypt come per le password
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function status(c: Ctx) {
  requireRole(c.user, "admin");
  const active = !!setting(c.db, "bi_key_hash");
  return { active, created: active ? setting(c.db, "bi_key_at") : null, last_used: active ? setting(c.db, "bi_used_at") || null : null };
}
/** Crea o sostituisce la chiave: quella di prima smette subito di funzionare. Si vede solo questa volta. */
export function createKey(c: Ctx) {
  requireRole(c.user, "admin");
  const key = randomToken();
  return c.tx(() => {
    setSetting(c.db, "bi_key_hash", hash(key));
    setSetting(c.db, "bi_key_at", nowS());
    setSetting(c.db, "bi_used_at", "");
    audit(c.db, c.user.id, "powerbi", null, "clave creada");
    return { key };
  });
}
export function revoke(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => {
    c.db.run("DELETE FROM settings WHERE key IN ('bi_key_hash','bi_key_at','bi_used_at')");
    audit(c.db, c.user.id, "powerbi", null, "conexión desactivada");
    return { ok: true };
  });
}

/** null = nessuna credenziale (Power BI prova prima senza), false = sbagliata, true = giusta. */
export function checkKey(db: Db, authorization: string | null): boolean | null {
  const m = /^Basic\s+(.+)$/i.exec(authorization ?? "");
  if (!m) return null;
  const text = Buffer.from(m[1], "base64").toString("utf8"), key = text.slice(text.indexOf(":") + 1), saved = setting(db, "bi_key_hash");
  return !!saved && timingSafeEqual(Buffer.from(hash(key.trim())), Buffer.from(saved));
}
export const unauthorized = () => new Response("Clave de Power BI incorrecta o conexión desactivada", {
  status: 401, headers: { "www-authenticate": 'Basic realm="Llave", charset="UTF-8"', "content-type": "text/plain; charset=utf-8" },
});
export function feed(db: Db, features: Features): Response {
  setSetting(db, "bi_used_at", nowS());
  return new Response(new Uint8Array(toXlsx(biTables(db, features), { plain: true })), {
    headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="llave.xlsx"' },
  });
}
