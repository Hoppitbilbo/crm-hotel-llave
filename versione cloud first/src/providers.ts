// Fornitori esterni (ristoranti vicini) e cosa vende ognuno. Lo stesso piatto può averne più di uno:
// se il primo non può, si chiama il successivo.

import { type Ctx, requireRole } from "./ctx.ts";
import { bad, notFound } from "./errors.ts";
import { bool, clean, int, obj, optInt } from "./input.ts";
import { parsePhone } from "./logic.ts";
import { type Db, audit } from "./sql.ts";

const MAX_TEXT = 200;
const MAX_COST_CENTS = 10_000_000;

export type Offer = {
  product_id: number; provider_id: number; provider: string; cost_cents: number;
  /** come chiedere il piatto a questo fornitore; null = col nome del prodotto */
  order_text: string | null;
  preferred: number;
};

/** Offerte attive, l'abituale per prima e poi dalla più economica. */
export const offersFor = (db: Db, productId: number | null = null) =>
  db.all<Offer>(
    `SELECT o.product_id, o.provider_id, p.name AS provider, o.cost_cents, o.order_text, o.preferred
     FROM product_providers o JOIN providers p ON p.id=o.provider_id
     WHERE p.active=1 AND (?1 IS NULL OR o.product_id=?1) ORDER BY o.product_id, o.preferred DESC, o.cost_cents, p.id`, productId);

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  return {
    providers: c.db.all<{ active: number }>("SELECT id,name,phone,whatsapp,address,note,active FROM providers ORDER BY active DESC, name")
      .map((provider) => ({ ...provider, active: provider.active === 1 })),
    offers: offersFor(c.db),
  };
}

export function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const id = optInt(c.body.id);
  const name = clean(c.body.name), note = clean(c.body.note);
  const phone = parsePhone(clean(c.body.phone) ?? "");
  const address = clean(c.body.address), whatsappText = clean(c.body.whatsapp);
  const whatsapp = whatsappText && parsePhone(whatsappText);
  const active = bool(c.body.active, true);
  if (!name || name.length > 60) throw bad("Escribe el nombre del proveedor");
  if (!phone) throw bad("Teléfono no válido: escribe 9 dígitos (celular) o el fijo con su código, ej. 01 4567890");
  if (whatsappText && !whatsapp) throw bad("WhatsApp no válido: escribe los 9 dígitos del celular");
  if ([note, address].some((text) => text && text.length > MAX_TEXT)) throw bad(`Dirección y nota: máximo ${MAX_TEXT} caracteres`);
  return c.tx(() => {
    const { db } = c;
    audit(db, c.user.id, "proveedor", null, `${name} · ${phone}${active ? "" : " · desactivado"}`);
    if (id == null) return { id: db.insert("INSERT INTO providers(name,phone,whatsapp,address,note,active) VALUES(?,?,?,?,?,?)", name, phone, whatsapp, address, note, active) };
    if (!db.run("UPDATE providers SET name=?,phone=?,whatsapp=?,address=?,note=?,active=? WHERE id=?", name, phone, whatsapp, address, note, active, id)) throw notFound("Proveedor no encontrado");
    return { id };
  });
}

export type NewOffer = { providerId: number; cost: number; orderText: string | null; preferred: boolean };

export function parseOffer(value: unknown): NewOffer {
  const o = obj(value);
  const offer = { providerId: int(o.provider_id), cost: int(o.cost_cents, "Escribe el costo del proveedor"), orderText: clean(o.order_text), preferred: bool(o.preferred) };
  if (offer.cost < 0 || offer.cost > MAX_COST_CENTS) throw bad("Costo del proveedor no válido");
  if (offer.orderText && offer.orderText.length > MAX_TEXT) throw bad("Texto del pedido demasiado largo");
  return offer;
}

/** Sostituisce le offerte di un prodotto. Quelle di fornitori disattivati restano: tornano utili se si riattivano. */
export function saveOffers(db: Db, productId: number, offers: NewOffer[]) {
  db.run("DELETE FROM product_providers WHERE product_id=? AND provider_id IN (SELECT id FROM providers WHERE active=1)", productId);
  for (const { providerId, cost, orderText, preferred } of offers) {
    if (!db.val("SELECT EXISTS(SELECT 1 FROM providers WHERE id=? AND active=1)", providerId)) throw bad("Proveedor no válido");
    db.run("INSERT OR REPLACE INTO product_providers(product_id,provider_id,cost_cents,order_text,preferred) VALUES(?,?,?,?,?)",
      productId, providerId, cost, orderText, preferred);
  }
}
