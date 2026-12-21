// Regole pure, senza database: le stesse della versione Rust, coperte da tests/logic.test.ts.

/** Tempo extra: entro la tolleranza non si paga; oltre, si paga ogni blocco iniziato.
 *  Ritorna [minuti oltre, blocchi, importo in centesimi]. */
export function overtime(dueMs: number, atMs: number, blockMin: number, blockCents: number, tolMin: number): [number, number, number] {
  const over = Math.trunc((atMs - dueMs) / 1000);
  if (over <= tolMin * 60) return [Math.trunc(Math.max(over, 0) / 60), 0, 0];
  const blocks = Math.trunc((over + blockMin * 60 - 1) / (blockMin * 60));
  return [Math.trunc(over / 60), blocks, blocks * blockCents];
}

/** Età compiuta in un giorno ("YYYY-MM-DD"). */
export function ageOn(birth: string, day: string): number {
  const [by, bm, bd] = birth.split("-").map(Number);
  const [y, m, d] = day.split("-").map(Number);
  let a = y - by;
  if (m < bm || (m === bm && d < bd)) a -= 1;
  return a;
}

/** Cifra di controllo del RUC (modulo 11). */
export function validRuc(ruc: string): boolean {
  if (!/^\d{11}$/.test(ruc)) return false;
  if (!["10", "15", "17", "20"].includes(ruc.slice(0, 2))) return false;
  const d = [...ruc].map(Number);
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = w.reduce((s, x, i) => s + x * d[i], 0);
  const r = 11 - (sum % 11);
  const check = r === 10 ? 0 : r === 11 ? 1 : r;
  return check === d[10];
}

/** Documento del cliente sullo scontrino. */
export function validDoc(docType: string, doc: string): boolean {
  switch (docType) {
    case "DNI": return /^\d{8}$/.test(doc);
    case "CE":
    case "PASAPORTE": return /^[A-Za-z0-9]{6,12}$/.test(doc);
    case "RUC": return validRuc(doc);
    default: return false;
  }
}

/** Documento dell'ospite al check-in (CE e passaporto: solo lunghezza, come in Rust). */
export function validGuestDoc(docType: string, doc: string): boolean {
  if (docType === "DNI") return /^\d{8}$/.test(doc);
  if (docType === "CE" || docType === "PASAPORTE") return doc.length >= 6 && doc.length <= 12;
  return false;
}

/** IGV 18 % scorporato da prezzi che lo includono. */
export function igvSplit(gravadoCents: number): { taxable: number; igv: number } {
  const taxable = Math.round((gravadoCents * 100) / 118);
  return { taxable, igv: gravadoCents - taxable };
}
