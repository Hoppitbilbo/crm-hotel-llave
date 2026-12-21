// Consulta del nombre de un DNI en RENIEC, a través de Decolecta (https://decolecta.com).
// El token vive solo en el servidor (secreto DECOLECTA_TOKEN): el navegador nunca lo ve.

import { type Ctx, requireRole } from "./ctx";
import { HttpError, audit } from "./util";

const URL_RENIEC = "https://api.decolecta.com/v1/reniec/dni?numero=";

export async function lookup(c: Ctx) {
  const token = c.secrets.decolecta;
  requireRole(c.user, "admin", "recepcion");
  const numero = (c.query.get("numero") ?? "").trim();
  if (!/^\d{8}$/.test(numero)) throw new HttpError(400, "El DNI tiene 8 dígitos");
  if (!token) throw new HttpError(503, "Consulta RENIEC no configurada: falta el token de Decolecta");

  let r: Response;
  try {
    r = await fetch(URL_RENIEC + numero, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
  } catch {
    throw new HttpError(502, "RENIEC no responde: escribe el nombre a mano");
  }
  if (r.status === 401 || r.status === 403) throw new HttpError(502, "Token de Decolecta no válido");
  if (r.status === 429) throw new HttpError(502, "Se acabaron las consultas RENIEC del plan");
  if (r.status >= 500) throw new HttpError(502, "RENIEC no responde: escribe el nombre a mano");
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  const name = typeof d.full_name === "string" ? d.full_name.trim() : "";
  if (!r.ok || !name) throw new HttpError(404, "DNI no encontrado en RENIEC");

  c.tx(() => audit(c.db, c.user.id, "consulta_dni", null, numero));
  return { dni: numero, name };
}
