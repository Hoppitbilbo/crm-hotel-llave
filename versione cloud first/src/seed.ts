// Dati iniziali di un database nuovo: impostazioni, utenti, stanze, tariffe, prodotti e checklist.

import type { Db } from "./sql.ts";
import { nowS } from "./time.ts";

/** L'hash della password è asincrono: si calcola prima della transazione. */
export type SeedUser = { name: string; username: string; role: string; passHash: string };

/** RUC di esempio: finché c'è questo, i dati dell'hotel sono da completare. */
export const EXAMPLE_RUC = "20601234565";

const SETTINGS: [key: string, value: string][] = [
  ["sede_nombre", "Sede Centro"],
  ["razon_social", "INVERSIONES DEMO S.A.C."],
  ["nombre_comercial", "Hotel Casa Alameda"],
  ["ruc", EXAMPLE_RUC],
  ["serie_boleta", "B001"],
  ["serie_factura", "F001"],
  ["serie_nc_boleta", "BC01"],
  ["serie_nc_factura", "FC01"],
  ["pse_online", "1"],
  ["plazo_boleta_dias", "5"],
  ["plazo_factura_dias", "1"],
  ["limpieza_max_min", "20"],
  ["aviso_vencimiento_min", "10"],
  ["registro_obligatorio", "1"],
  ["boleta_identificar_desde", "70000"],
  // le foto delle pulizie senza segnalazioni aperte si cancellano dopo questi giorni
  ["fotos_dias", "60"],
];

/** L'ordine conta: gli id sono 1 semplice, 2 jacuzzi, 3 tematica, 4 cabina massaggi (senza TV). */
const ROOM_TYPES: [name: string, jacuzzi: 0 | 1, hasTv: 0 | 1][] = [["Simple", 0, 1], ["Jacuzzi", 1, 1], ["Temática", 1, 1], ["Cabina", 0, 0]];

const ROOMS: [number: string, name: string | null, typeId: number][] = [
  ["101", null, 1], ["102", null, 1], ["103", null, 1], ["104", null, 1], ["105", null, 1],
  ["201", null, 2], ["202", null, 2], ["203", null, 2],
  ["204", "Selva", 3], ["205", "Andes", 3],
  ["C1", "Cabina 1", 4], ["C2", "Cabina 2", 4],
];

const TARIFFS: [typeId: number, name: string, kind: string, minutes: number, priceCents: number, extraBlockMin: number, extraPriceCents: number, toleranceMin: number][] = [
  [1, "3 horas", "bloque", 180, 4000, 30, 1000, 10],
  [1, "6 horas", "bloque", 360, 6000, 30, 1000, 10],
  [1, "Pernocte", "pernocte", 600, 8000, 30, 1000, 10],
  [2, "3 horas", "bloque", 180, 7000, 30, 1500, 10],
  [2, "6 horas", "bloque", 360, 11000, 30, 1500, 10],
  [2, "Pernocte", "pernocte", 600, 14000, 30, 1500, 10],
  [3, "3 horas", "bloque", 180, 9000, 30, 2000, 10],
  [3, "Pernocte", "pernocte", 600, 16000, 30, 2000, 10],
  [4, "Masaje 30 min", "bloque", 30, 5000, 15, 2000, 5],
  [4, "Masaje 60 min", "bloque", 60, 8000, 15, 2000, 5],
];

const PRODUCTS: [name: string, category: string, priceCents: number, stock: number | null, minStock: number, igv: string, amenity: 0 | 1][] = [
  ["Agua 625 ml", "bebida", 300, 48, 12, "gravado", 0],
  ["Gaseosa 500 ml", "bebida", 450, 36, 12, "gravado", 0],
  ["Cerveza lata", "bebida", 700, 30, 12, "gravado", 0],
  ["Energizante", "bebida", 600, 5, 6, "gravado", 0],
  ["Snack salado", "snack", 350, 25, 8, "gravado", 0],
  ["Chocolate", "snack", 400, 20, 8, "gravado", 0],
  ["Preservativos x3", "cuidado", 900, 40, 10, "gravado", 0],
  ["Lubricante", "cuidado", 1500, 12, 4, "gravado", 0],
  ["Toalla extra", "servicio", 500, null, 0, "gravado", 0],
  ["Decoración romántica", "servicio", 3500, null, 0, "gravado", 0],
  ["Kit amenities (cortesía)", "insumo", 0, 120, 30, "gravado", 1],
];

const CHECKLIST: [label: string, critical: 0 | 1, photo: 0 | 1, scope: string][] = [
  ["Sábanas y fundas cambiadas", 1, 1, "todas"],
  ["Baño y ducha desinfectados", 1, 1, "todas"],
  ["Jacuzzi vaciado y desinfectado", 1, 0, "jacuzzi"],
  ["Basura retirada", 1, 0, "todas"],
  ["Toallas limpias puestas", 1, 0, "todas"],
  ["Amenities repuestos", 0, 0, "todas"],
  ["Piso barrido y trapeado", 0, 0, "todas"],
  ["TV y control funcionan, sesión de huésped cerrada", 0, 0, "tv"],
  ["Ventilación / aire", 0, 0, "todas"],
  ["Revisado por objetos olvidados", 0, 0, "todas"],
];

export function seed(db: Db, users: SeedUser[]) {
  const createdAt = nowS();
  for (const setting of SETTINGS) db.run("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)", ...setting);
  for (const { name, username, role, passHash } of users) {
    db.run("INSERT INTO users(name,username,role,pass_hash) VALUES(?,?,?,?)", name, username, role, passHash);
  }
  for (const type of ROOM_TYPES) db.run("INSERT INTO room_types(name,jacuzzi,has_tv) VALUES(?,?,?)", ...type);
  for (const room of ROOMS) db.run("INSERT INTO rooms(number,name,type_id,state,state_since) VALUES(?,?,?,'libre',?)", ...room, createdAt);
  for (const tariff of TARIFFS) {
    db.run("INSERT INTO tariffs(type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min) VALUES(?,?,?,?,?,?,?,?)", ...tariff);
  }
  for (const product of PRODUCTS) {
    db.run("INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity) VALUES(?,?,?,?,?,?,?)", ...product);
  }
  CHECKLIST.forEach((item, position) =>
    db.run("INSERT INTO checklist_items(label,critical,photo,scope,sort) VALUES(?,?,?,?,?)", ...item, position));
}
