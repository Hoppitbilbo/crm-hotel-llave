// Consulta del nombre de un DNI en RENIEC, a través de Decolecta (https://decolecta.com).
// El token vive solo en el servidor (cifrado en Configuración, o DECOLECTA_TOKEN en .env): el navegador nunca lo ve.

import { type Ctx, requireRole } from "./ctx.ts";
import { HttpError } from "./errors.ts";
import { obj } from "./input.ts";
import { reniecToken } from "./settings.ts";
import { audit } from "./sql.ts";

const RENIEC_URL = "https://api.decolecta.com/v1/reniec/dni?numero=";

export async function lookup(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const numero = (c.query.get("numero") ?? "").trim();
  if (!/^\d{8}$/.test(numero)) throw new HttpError(400, "El DNI tiene 8 dígitos");
  const token = await reniecToken(c);
  if (!token) throw new HttpError(503, "Consulta RENIEC no configurada: falta el token de Decolecta");

  const name = await fetchName(numero, token);
  c.tx(() => audit(c.db, c.user.id, "consulta_dni", null, "DNI ••••••" + numero.slice(-2)));
  return { dni: numero, name };
}

async function fetchName(numero: string, token: string): Promise<string> {
  const unavailable = new HttpError(502, "RENIEC no responde: escribe el nombre a mano");
  const response = await fetch(RENIEC_URL + numero, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    signal: AbortSignal.timeout(8000), redirect: "error",
  })
    .catch(() => { throw unavailable; });
  if (response.status === 401 || response.status === 403) throw new HttpError(502, "Token de Decolecta no válido");
  if (response.status === 429) throw new HttpError(502, "Se acabaron las consultas RENIEC del plan");
  if (response.status === 404) throw new HttpError(404, "DNI no encontrado en RENIEC");
  if (!response.ok) throw unavailable;
  const data = obj(await response.json().catch(() => null));
  if (data.document_number !== numero) throw unavailable;
  const full = typeof data.full_name === "string" ? data.full_name.trim() : "";
  if (full) return full;
  const { first_last_name, second_last_name, first_name } = data;
  if (typeof first_name !== "string" || !first_name.trim() ||
      typeof first_last_name !== "string" || !first_last_name.trim()) throw unavailable;
  return [first_last_name, second_last_name, first_name]
    .filter((part): part is string => typeof part === "string" && !!part.trim())
    .map(part => part.trim()).join(" ");
}
