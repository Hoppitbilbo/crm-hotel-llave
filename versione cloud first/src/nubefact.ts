// Prova manuale isolata. Non legge né modifica i comprobantes dell'hotel.
import { createHash } from "node:crypto";
import { type Ctx, requireRole } from "./ctx.ts";
import { bad, conflict, HttpError, notFound } from "./errors.ts";
import { obj } from "./input.ts";
import { igvSplit } from "./logic.ts";
import { audit, setting, setSetting } from "./sql.ts";
import { lodgingLine } from "./sunat.ts";
import { todayPe } from "./time.ts";

export type SandboxEnv = {
  NUBEFACT_TEST_URL?: string;
  NUBEFACT_TEST_TOKEN?: string;
  NUBEFACT_TEST_BOLETA?: string;
};

function credentials(env: SandboxEnv) {
  const url = env.NUBEFACT_TEST_URL?.trim();
  const token = env.NUBEFACT_TEST_TOKEN?.trim();
  // L'URL è assegnato dal provider. Non accettare host, percorsi o redirect dal browser.
  if (!url || !/^https:\/\/api\.nubefact\.com\/api\/v1\/[a-zA-Z0-9_-]{8,128}$/.test(url)
    || !token || !/^[!-~]{8,512}$/.test(token)) return null;
  return { url, token };
}

function sample(serie: string, numero: number) {
  const line = lodgingLine("PRUEBA", 11800);
  const { taxable, igv } = igvSplit(line.total_cents);
  const total = line.total_cents / 100;
  return {
    operacion: "generar_comprobante", tipo_de_comprobante: 2, serie, numero,
    sunat_transaction: 1, cliente_tipo_de_documento: "-", cliente_numero_de_documento: "",
    cliente_denominacion: "CLIENTE DE PRUEBA", cliente_direccion: "",
    fecha_de_emision: todayPe().split("-").reverse().join("-"), moneda: 1,
    porcentaje_de_igv: 18, total_gravada: taxable / 100, total_igv: igv / 100, total,
    enviar_automaticamente_a_la_sunat: false, enviar_automaticamente_al_cliente: false,
    items: [{ unidad_de_medida: "ZZ", codigo: "DEMO", descripcion: line.desc, cantidad: line.qty,
      valor_unitario: taxable / 100, precio_unitario: total, subtotal: taxable / 100,
      tipo_de_igv: 1, igv: igv / 100, total }],
  };
}

function trial(c: Ctx) {
  requireRole(c.user, "admin");
  if (!c.demo) throw notFound("Solo disponible en la demo");
  const env = c.secrets.nubefact ?? {};
  const match = /^(B[A-Z0-9]{3})-([1-9]\d{0,7})$/.exec(env.NUBEFACT_TEST_BOLETA ?? "");
  const auth = match ? credentials(env) : null;
  const payload = sample(match?.[1] ?? "B001", Number(match?.[2] ?? 1));
  const code = payload.serie + "-" + payload.numero;
  const key = "nubefact_test_" + createHash("sha256").update(JSON.stringify([auth?.url, code])).digest("hex");
  return { auth, key, code, payload };
}

export function preview(c: Ctx) {
  const { auth, key, code, payload } = trial(c);
  return { configured: !!auth, code, payload, attempted: setting(c.db, key) !== null };
}

export async function probe(c: Ctx) {
  const { auth, key, code, payload } = trial(c);
  if (!auth) throw conflict("Configura la ruta, el token y la boleta de prueba en el servidor");
  const { serie, numero, tipo_de_comprobante } = payload;
  const action = c.body.action;
  if (action !== "generate" && action !== "consult") throw bad("Acción desconocida");
  if (c.body.code !== code) throw conflict("Cambió la boleta de prueba. Actualiza la página");
  const generate = action === "generate";
  if (generate && c.body.confirm_test !== true) throw bad("Confirma que la cuenta es de prueba");
  // Riserva prima della rete, anche se al riavvio l'esito è ignoto. Mai reinviare alla cieca.
  c.tx(() => {
    if (generate) {
      if (setting(c.db, key) !== null) throw conflict("Ya se intentó generar esta boleta. Consulta su estado");
      setSetting(c.db, key, "1");
    }
    audit(c.db, c.user.id, "nubefact_test", null, action + " " + code);
  });
  const body = generate ? payload : { operacion: "consultar_comprobante", tipo_de_comprobante, serie, numero };
  try {
    const response = await fetch(auth.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { Authorization: "Token token=" + auth.token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403) throw new HttpError(502, "NUBEFACT no autorizó la solicitud. Revisa las credenciales de prueba");
    const data = obj(await response.json());
    if (!response.ok || data.errors) throw new HttpError(502, "NUBEFACT devolvió un error. Revisa la boleta en el portal de pruebas");
    if (data.serie !== serie || Number(data.numero) !== numero || Number(data.tipo_de_comprobante) !== tipo_de_comprobante)
      throw new HttpError(502, "La respuesta no identifica la boleta solicitada");
    if (!generate) c.tx(() => setSetting(c.db, key, "1"));
    // Non propagare URL firmati, informazioni del cliente o errori grezzi.
    return { code, pdf: !!data.enlace_del_pdf, xml: !!data.enlace_del_xml, cdr: !!data.enlace_del_cdr };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "Sin respuesta válida de NUBEFACT. Consulta el estado antes de continuar");
  }
}
