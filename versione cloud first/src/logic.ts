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

// ---------- personale e scadenze (mesi "YYYY-MM") ----------

/** Ultimo giorno del mese (28–31). month: 1–12, anche oltre: 13 = gennaio dell'anno dopo. */
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Data di pagamento del mese: il giorno 31 (o 30 a febbraio) diventa l'ultimo del mese. */
export function payDate(month: string, day: number): string {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(Math.min(day, lastDay(y, m))).padStart(2, "0")}`;
}

/** Sueldo del mese in proporzione ai giorni lavorati, con il mese di 30 giorni usato in planilla. */
export function monthSalary(salaryCents: number, hired: string, ended: string | null, month: string): number {
  if (hired.slice(0, 7) > month || (ended && ended.slice(0, 7) < month)) return 0;
  const [y, m] = month.split("-").map(Number);
  const from = hired.startsWith(month) ? Math.min(Number(hired.slice(8)), 30) : 1;
  let to = 30;
  if (ended?.startsWith(month)) {
    const d = Number(ended.slice(8));
    to = d >= lastDay(y, m) ? 30 : d;
  }
  return Math.round((salaryCents * Math.max(0, to - from + 1)) / 30);
}

/** Concetti che cambiano quanto si deve; "pago" e "adelanto" invece sono denaro già consegnato. */
export const STAFF_CONCEPTS = ["horas", "bono", "gratificacion", "cts", "liquidacion", "descuento"] as const;
export const STAFF_PAYOUTS = ["pago", "adelanto"] as const;
/** Oltre al sueldo, solo questi entrano nella base della ritenuta di pensione. */
const PENSIONABLE = ["horas", "bono"];

/** Conto di un mese per una persona. pensionBp: ritenuta ONP/AFP in centesimi di punto (13 % = 1300). */
export function payrollMonth(salaryCents: number, pensionBp: number, items: { kind: string; amount_cents: number }[]) {
  const sum = (kinds: readonly string[]) => items.filter((i) => kinds.includes(i.kind)).reduce((s, i) => s + i.amount_cents, 0);
  const discounts = sum(["descuento"]);
  const extras = sum(STAFF_CONCEPTS) - discounts;
  const pension = Math.round(((salaryCents + sum(PENSIONABLE)) * pensionBp) / 10_000);
  const due = salaryCents + extras - discounts - pension;
  const paid = sum(STAFF_PAYOUTS);
  return { salary_cents: salaryCents, extras_cents: extras, discounts_cents: discounts, pension_cents: pension, due_cents: due, paid_cents: paid, pending_cents: due - paid };
}

/** Punteggio 0–100 di chi pulisce. Conta la proporzione, non il numero: chi lavora di più non perde più punti.
 *  Segnalare danni e oggetti aggiunge fino a 5 punti; le quejas sono solo quelle confermate. */
export function cleaningScore(s: { cleanings: number; slow: number; incomplete: number; reports: number; leve: number; grave: number }): number {
  const share = (n: number) => (s.cleanings ? Math.round((20 * n) / s.cleanings) : 0);
  const raw = 100 - share(s.slow) - share(s.incomplete) - 10 * s.leve - 25 * s.grave + Math.min(5, s.reports);
  return Math.max(0, Math.min(100, raw));
}
/** Da 90 punti il bono intero, da 75 la metà. */
export const bonusFor = (score: number, fullCents: number) => (score >= 90 ? fullCents : score >= 75 ? Math.round(fullCents / 2) : 0);

// ---------- almacén ----------

/** Costo medio per unità dopo un acquisto (o il suo annullamento, con quantità e costo negativi). */
export function averageCost(stock: number, unitCents: number | null, qty: number, totalCents: number): number {
  // scorta senza costo noto: vale il costo di questo acquisto
  if (unitCents == null) return Math.max(0, Math.round(totalCents / qty));
  return Math.max(0, Math.round((stock * unitCents + totalCents) / (stock + qty)));
}

/** Tipi di cambio e costi di listino: interi in decimillesimi (3.75 → 37500), così un costo di 0.5208 $ non si arrotonda. */
export const E4 = 10_000;
/** Costo di un'unità in centesimi di sol, con decimali: confezione / unità × cambio. Stessa formula in hoja.js. */
export const unitCostCents = (costE4: number, units: number, rateE4: number) => (costE4 * rateE4) / units / 1e6;

/** Cosa resta degli acquisti (dal più recente), se si consuma sempre prima il più vecchio. */
export function remainingLots<T extends { qty: number }>(stock: number, newestFirst: T[]): T[] {
  let left = stock;
  return newestFirst.flatMap((l) => {
    const qty = Math.min(left, l.qty);
    left -= qty;
    return qty > 0 ? [{ ...l, qty }] : [];
  });
}

/** Quanto ordinare: solo sotto il minimo o con meno di 7 giorni di scorta, per arrivare a 14 giorni (o al doppio del minimo). */
export function reorderQty(stock: number, min: number, used30: number): number {
  if (stock > min && stock * 30 >= used30 * 7) return 0;
  return Math.max(0, Math.max(min * 2, Math.ceil((used30 * 14) / 30)) - stock);
}

const REPEAT_MONTHS: Record<string, number> = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };
export const REPEATS = ["nunca", ...Object.keys(REPEAT_MONTHS)];

/** Scadenza successiva. day = giorno voluto del mese: il 31 diventa 28 a febbraio e torna 31 a marzo. */
export function nextDue(due: string, repeat: string, day: number): string | null {
  const step = REPEAT_MONTHS[repeat];
  if (!step) return null;
  const [y, m] = due.split("-").map(Number);
  const idx = y * 12 + (m - 1) + step;
  const ny = Math.floor(idx / 12), nm = (idx % 12) + 1;
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(day, lastDay(ny, nm))).padStart(2, "0")}`;
}
