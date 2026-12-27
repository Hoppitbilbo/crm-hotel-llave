// Foto delle pulizie: caricamento, lettura e cancellazione di quelle vecchie.

import { type Ctx, isAdmin, requireRole } from "./ctx.ts";
import { bad, forbidden, notFound } from "./errors.ts";
import { optInt, str } from "./input.ts";
import { type Db, settingInt } from "./sql.ts";
import { DAY, nowS, ts } from "./time.ts";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
/** Il telefono la riduce a ~100 KB (WEBP o JPG): oltre 1 MB qualcosa non va. */
const MAX_PHOTO_BYTES = 1_000_000;

export function parseImage(dataUrl: string, maxBytes: number): { mime: string; bytes: Uint8Array<ArrayBuffer> } {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw bad("Formato de imagen no válido");
  const [, mime, base64] = match;
  if (!IMAGE_TYPES.includes(mime)) throw bad("Solo imágenes JPG, PNG o WEBP");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    throw bad("Imagen dañada");
  }
  if (bytes.length > maxBytes) throw bad("Imagen demasiado grande");
  return { mime, bytes };
}

export function upload(c: Ctx) {
  requireRole(c.user, "admin", "limpieza");
  const cleaningId = c.params[0];
  const itemId = optInt(c.body.item_id);
  const { mime, bytes } = parseImage(str(c.body.data), MAX_PHOTO_BYTES);
  return c.tx(() => {
    const { db } = c;
    const cleaning = db.one<{ user_id: number; finished_at: string | null }>("SELECT user_id,finished_at FROM cleanings WHERE id=?", cleaningId);
    if (!cleaning) throw notFound("Limpieza no encontrada");
    const isOwner = cleaning.user_id === c.user.id || isAdmin(c.user);
    if (cleaning.finished_at != null || !isOwner) throw forbidden("Esta limpieza no está abierta a tu nombre");
    const photoId = db.insert("INSERT INTO photos(cleaning_id,item_id,mime,data,created_at) VALUES(?,?,?,?,?)", cleaningId, itemId, mime, bytes, nowS());
    return { photo_id: photoId };
  });
}

export function download(c: Ctx): Response {
  requireRole(c.user, "admin", "limpieza", "recepcion");
  const photo = c.db.one<{ mime: string; data: Uint8Array }>("SELECT mime,data FROM photos WHERE id=?", c.params[0]);
  if (!photo) throw notFound("Foto no encontrada");
  // una foto non cambia mai: il browser la tiene in cache e non la riscarica
  return new Response(photo.data, { headers: { "content-type": photo.mime, "cache-control": "private, max-age=31536000, immutable" } });
}

/** Cancella le foto delle pulizie chiuse da più di `fotos_dias` giorni, tranne quelle con segnalazioni ancora aperte. */
export function purgeOld(db: Db): number {
  const days = settingInt(db, "fotos_dias", 60);
  if (days <= 0) return 0;
  return db.run(
    `DELETE FROM photos WHERE cleaning_id IN (
       SELECT c.id FROM cleanings c WHERE c.finished_at IS NOT NULL AND c.finished_at < ?
         AND NOT EXISTS (SELECT 1 FROM incidents i WHERE i.cleaning_id=c.id AND i.status='abierta'))`,
    ts(Date.now() - days * DAY));
}
