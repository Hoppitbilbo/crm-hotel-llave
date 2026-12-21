// Incasso: l'unico punto che decide cosa succede quando entra denaro.
// - Modulo SUNAT attivo: si emette il comprobante (numerato, in coda per il PSE) e il pagamento vi si collega.
// - Modulo SUNAT spento: si registra solo il pagamento, con il numero facoltativo del comprobante fatto
//   con un altro sistema (contador esterno, SUNAT SOL, boleta fisica). Cassa e report funzionano uguale.
// Va chiamato dentro una transazione: comprobante, pagamento e vendite si salvano insieme o per niente.

import { type Features } from "./ctx";
import { type Customer, type Line, emit, receiptBrief } from "./sunat";
import { type Db, bad, nowS, optStr } from "./util";

/** Numero del comprobante esterno: facoltativo, testo breve (es. "B001-245" o "boleta física 0153"). */
export function externalRef(v: unknown): string | null {
  const s = optStr(v)?.trim();
  if (!s) return null;
  if (s.length > 40) throw bad("N° de comprobante externo demasiado largo (máximo 40 caracteres)");
  return s;
}

export type Payment = {
  userId: number;
  shift: number;
  method: string;
  lines: Line[];
  stayId: number | null;
  /** consumi addebitati alla stanza che questo incasso salda */
  saleIds?: number[];
  /** dati del cliente per il comprobante (solo con SUNAT) */
  customer: Customer;
  /** comprobante fatto altrove (solo senza SUNAT) */
  externalRef: string | null;
};

/** Registra l'incasso. Restituisce il comprobante emesso (o null) e l'id del pagamento. */
export function recordPayment(db: Db, features: Features, p: Payment, createdAt = nowS()) {
  const total = p.lines.reduce((s, l) => s + l.total_cents, 0);
  const receiptId = features.sunat ? emit(db, p.userId, p.customer.kind, p.customer, p.lines, p.stayId, null, null) : null;
  const paymentId = db.insert(
    `INSERT INTO payments(stay_id,receipt_id,shift_id,method,amount_cents,external_ref,created_at,user_id)
     VALUES(?,?,?,?,?,?,?,?)`,
    p.stayId, receiptId, p.shift, p.method, total, features.sunat ? null : p.externalRef, createdAt, p.userId);
  if (receiptId != null) for (const sid of p.saleIds ?? []) db.run("UPDATE sales SET receipt_id=? WHERE id=?", receiptId, sid);
  return {
    receiptId,
    paymentId,
    total,
    /** per la risposta API: il comprobante o null */
    receipt: receiptId != null ? receiptBrief(db, receiptId) : null,
  };
}
