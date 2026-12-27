// Regole pure, senza database: le stesse della versione Rust, coperte da tests/logic.test.ts.

import { MIN, addDays, datePe, hourPe, peAt } from "./time.ts";

export type Overtime = { minutesOver: number; blocks: number; cents: number };

/** Tempo extra: entro la tolleranza non si paga; oltre, si paga ogni blocco iniziato. */
export function overtime(dueMs: number, atMs: number, blockMin: number, blockCents: number, toleranceMin: number): Overtime {
  const secondsOver = Math.max(0, Math.trunc((atMs - dueMs) / 1000));
  const minutesOver = Math.trunc(secondsOver / 60);
  if (secondsOver <= toleranceMin * 60) return { minutesOver, blocks: 0, cents: 0 };
  const blocks = Math.ceil(secondsOver / (blockMin * 60));
  return { minutesOver, blocks, cents: blocks * blockCents };
}

/** Il pernottamento finisce sempre alle 08:00, ora del Perù. */
const OVERNIGHT_END_HOUR = 8;

/** Scadenza di un turno: a blocchi dopo i minuti della tariffa, il pernottamento alle prossime 08:00. */
export function dueTime(kind: string, minutes: number, startMs: number): number {
  if (kind !== "pernocte") return startMs + minutes * MIN;
  const today = datePe(startMs);
  return peAt(hourPe(startMs) >= OVERNIGHT_END_HOUR ? addDays(today, 1) : today, OVERNIGHT_END_HOUR);
}

/** Età compiuta in un giorno ("YYYY-MM-DD"). */
export function ageOn(birth: string, day: string): number {
  const [birthYear, birthMonth, birthDay] = birth.split("-").map(Number);
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  const hadBirthday = month > birthMonth || (month === birthMonth && dayOfMonth >= birthDay);
  return year - birthYear - (hadBirthday ? 0 : 1);
}

const RUC_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

/** RUC con prefisso ammesso e cifra di controllo corretta (modulo 11: 10 vale 0, 11 vale 1). */
export function validRuc(ruc: string): boolean {
  if (!/^(10|15|17|20)\d{9}$/.test(ruc)) return false;
  const digits = [...ruc].map(Number);
  const sum = RUC_WEIGHTS.reduce((total, weight, i) => total + weight * digits[i], 0);
  return (11 - (sum % 11)) % 10 === digits[10];
}

/** Telefono in formato internazionale senza "+" (tel: e WhatsApp), o null. Senza prefisso si intende il Perù. */
export function parsePhone(text: string): string | null {
  const digits = text.replace(/[\s().-]/g, "");
  if (/^9\d{8}$/.test(digits)) return `51${digits}`; // cellulare
  if (/^0\d{8}$/.test(digits)) return `51${digits.slice(1)}`; // fisso con codice di città: 01 4567890
  return /^\+?[1-9]\d{9,14}$/.test(digits) ? digits.replace("+", "") : null;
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

/** "S/ 12.50" */
export const soles = (cents: number) => `S/ ${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, "0")}`;
