// Lettura e cambio di stato delle stanze: l'unico punto che scrive rooms.state.

import { notFound } from "./errors.ts";
import type { Db } from "./sql.ts";
import { nowS } from "./time.ts";

export type RoomState = "libre" | "ocupada" | "por_limpiar" | "limpiando" | "bloqueada";
export type Room = { number: string; state: RoomState; type_id: number };

/** Ordine in cui si mostrano le stanze (alias r): prima i numeri, poi le sigle come C1. */
export const ROOM_ORDER = "CAST(r.number AS INTEGER)=0, CAST(r.number AS INTEGER), r.number";

/** Stanza in uso; una disattivata non esiste per nessuna operazione. */
export function getRoom(db: Db, id: number): Room {
  const room = db.one<Room>("SELECT number,state,type_id FROM rooms WHERE id=? AND active=1", id);
  if (!room) throw notFound("Habitación no encontrada");
  return room;
}

export const setRoomState = (db: Db, id: number, state: RoomState) =>
  db.run("UPDATE rooms SET state=?, state_since=? WHERE id=?", state, nowS(), id);

/** Motivo del blocco, visibile sul tablero; null lo toglie. */
export const setRoomNote = (db: Db, id: number, note: string | null) => db.run("UPDATE rooms SET note=? WHERE id=?", note, id);
