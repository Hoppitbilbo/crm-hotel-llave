// Il turno aperto di una stanza e il suo conto.

import { conflict } from "./errors.ts";
import { overtime } from "./logic.ts";
import { getRoom } from "./room-state.ts";
import type { Db } from "./sql.ts";
import { type Line, lodgingLine, makeLine, sumLines } from "./sunat.ts";
import { parseTs } from "./time.ts";

export type OpenStay = {
  id: number; tariff_name: string; started_at: string; due_at: string; base_cents: number; pay_mode: string;
  extra_block_min: number; extra_price_cents: number; tolerance_min: number;
};

export const openStay = (db: Db, roomId: number) =>
  db.one<OpenStay>(
    `SELECT s.id, t.name AS tariff_name, s.started_at, s.due_at, s.base_cents, s.pay_mode,
            t.extra_block_min, t.extra_price_cents, t.tolerance_min
     FROM stays s JOIN tariffs t ON t.id=s.tariff_id WHERE s.room_id=? AND s.status='abierta'`, roomId);

export function requireOpenStay(db: Db, roomId: number): { number: string; stay: OpenStay } {
  const { number } = getRoom(db, roomId);
  const stay = openStay(db, roomId);
  if (!stay) throw conflict(`La ${number} no tiene turno abierto`);
  return { number, stay };
}

export const stayOvertime = (stay: OpenStay, now: number) =>
  overtime(parseTs(stay.due_at), now, stay.extra_block_min, stay.extra_price_cents, stay.tolerance_min);

type Charge = { id: number; name: string; qty: number; unit_cents: number; igv: string };

/** Consumi addebitati alla stanza ancora senza scontrino. */
export const unbilledCharges = (db: Db, stayId: number) =>
  db.all<Charge>(
    `SELECT s.id, p.name, s.qty, s.unit_cents, p.igv FROM sales s JOIN products p ON p.id=s.product_id
     WHERE s.stay_id=? AND s.mode='cargo' AND s.receipt_id IS NULL ORDER BY s.id`, stayId);

export const paidCents = (db: Db, stayId: number) =>
  db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE stay_id=?", stayId);

/** Conto da saldare al check-out. Con waiveExtra il tempo extra si mostra ma non si fa pagare. */
export function buildBill(db: Db, stay: OpenStay, waiveExtra: boolean) {
  const extra = stayOvertime(stay, Date.now());
  const charges = unbilledCharges(db, stay.id);
  const chargedExtra = waiveExtra ? 0 : extra.cents;

  const lines: Line[] = [];
  if (stay.pay_mode === "al_salir") lines.push(lodgingLine(stay.tariff_name, stay.base_cents));
  if (chargedExtra > 0) lines.push(makeLine(`Tiempo adicional (${stay.extra_block_min} min)`, extra.blocks, stay.extra_price_cents, "gravado"));
  for (const charge of charges) lines.push(makeLine(charge.name, charge.qty, charge.unit_cents, charge.igv));

  return { extra, charges, chargedExtra, waivedExtra: extra.cents - chargedExtra, lines, total: sumLines(lines) };
}
