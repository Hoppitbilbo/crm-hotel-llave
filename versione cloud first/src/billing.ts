// Incasso: l'unico punto che decide cosa succede quando entra denaro.
// - Modulo SUNAT attivo: si emette il comprobante (numerato, in coda per il PSE) e il pagamento vi si collega.
// - Modulo SUNAT spento: si registra solo il pagamento, con il numero facoltativo del comprobante fatto
//   con un altro sistema (contador esterno, SUNAT SOL, boleta fisica). Cassa e report funzionano uguale.
// Va chiamato dentro una transazione: comprobante, pagamento e vendite si salvano insieme o per niente.

import { type Features } from "./ctx.ts";
import { type Customer, type Line, emit, receiptBrief, sumLines } from "./sunat.ts";
import { bad } from "./errors.ts";
import { clean } from "./input.ts";
import { type Db } from "./sql.ts";
import { nowS } from "./time.ts";

const MAX_REF_LENGTH = 40;

/** Numero del comprobante esterno: facoltativo, testo breve (es. "B001-245" o "boleta física 0153"). */
export function externalRef(v: unknown): string | null {
  const ref = clean(v);
  if (ref && ref.length > MAX_REF_LENGTH) throw bad(`N° de comprobante externo demasiado largo (máximo ${MAX_REF_LENGTH} caracteres)`);
  return ref;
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

/** Registra l'incasso. Restituisce il comprobante emesso (o null) e il totale incassato. */
export function recordPayment(db: Db, features: Features, payment: Payment, createdAt = nowS()) {
  const total = sumLines(payment.lines);
  const receiptId = features.sunat
    ? emit(db, { userId: payment.userId, kind: payment.customer.kind, customer: payment.customer, lines: payment.lines, stayId: payment.stayId })
    : null;
  db.run(
    `INSERT INTO payments(stay_id,receipt_id,shift_id,method,amount_cents,external_ref,created_at,user_id)
     VALUES(?,?,?,?,?,?,?,?)`,
    payment.stayId, receiptId, payment.shift, payment.method, total, features.sunat ? null : payment.externalRef, createdAt, payment.userId);
  if (receiptId != null) {
    for (const saleId of payment.saleIds ?? []) db.run("UPDATE sales SET receipt_id=? WHERE id=?", receiptId, saleId);
  }
  return {
    receiptId,
    total,
    /** per la risposta API: il comprobante o null */
    receipt: receiptId != null ? receiptBrief(db, receiptId) : null,
  };
}
