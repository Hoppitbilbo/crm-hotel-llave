import { type Ctx, requireRole } from "./ctx.ts";
import { createRooms, saveTariff, saveType } from "./catalog.ts";
import { arr, clean, int, obj } from "./input.ts";
import { bad, conflict } from "./errors.ts";
import { audit, setSetting, setting } from "./sql.ts";
import { freezeEmitter } from "./sunat.ts";

// L'assistente aggiunge stanze senza sostituire quelle esistenti. Un errore annulla anche il cambio nome.
export function configure(c: Ctx) {
  requireRole(c.user, "admin");
  const hotel = clean(c.body.hotel);
  const groups = arr(c.body.groups).map(obj);
  if (!hotel || hotel.length < 2 || hotel.length > 100) throw bad("Escribe un nombre de 2 a 100 caracteres");
  if (!groups.length || groups.length > 10) throw bad("Agrega de 1 a 10 grupos");
  return c.tx(() => {
    if (setting(c.db, "nombre_comercial") !== hotel) {
      freezeEmitter(c.db);
      setSetting(c.db, "nombre_comercial", hotel);
      audit(c.db, c.user.id, "configuracion", null, "nombre_comercial: " + hotel);
    }
    let created = 0;
    for (const group of groups) {
      const name = clean(group.name);
      const hours = int(group.hours);
      const first = int(group.first);
      const count = int(group.count);
      if (hours < 1 || hours > 24) throw bad("Elige una duración de 1 a 24 horas");
      if (first < 1 || first + count > 100000000 || count < 1 || count + created > 100) throw bad("Revisa la numeración y el límite de 100 habitaciones");
      if (c.db.val("SELECT 1 FROM room_types WHERE name=? COLLATE NOCASE", name)) throw conflict("Ya existe ese tipo. Elige otro nombre o usa Habitaciones y tarifas");
      const { id } = saveType({ ...c, body: { name, jacuzzi: group.jacuzzi, has_tv: true } });
      saveTariff({ ...c, body: { type_id: id, name: hours === 1 ? "1 hora" : hours + " horas", kind: "bloque",
        minutes: hours * 60, price_cents: group.price, extra_block_min: 30, extra_price_cents: 1000, tolerance_min: 10 } });
      const numbers = Array.from({ length: count }, (_, i) => String(first + i));
      created += createRooms({ ...c, body: { numbers, type_id: id } }).created;
    }
    return { created };
  });
}
