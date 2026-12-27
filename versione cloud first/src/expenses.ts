// Gastos: le uscite che Llave non vede da solo (insumos, lavandería, luz, sueldos…). Solo amministrazione.
// Non toccano la cassa: chi paga un fornitore dal cassetto lo registra qui e lo spiega nella chiusura.

import { verifyPassword } from "./crypto.ts";
import { type Ctx, requireRole } from "./ctx.ts";
import { bad, conflict, forbidden, notFound } from "./errors.ts";
import { bool, clean, int, optInt, str } from "./input.ts";
import { soles } from "./logic.ts";
import { EXPENSE_CATEGORIES } from "./schema.ts";
import { adjustStock, upsert as saveProduct } from "./pos.ts";
import { upsert as saveProvider } from "./providers.ts";
import { audit } from "./sql.ts";
import { addDays, isDate, nowS, todayPe } from "./time.ts";

const DEFAULT_DAYS = 30;
const MAX_AMOUNT_CENTS = 100_000_000;

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  const to = c.query.get("to") ?? todayPe();
  const from = c.query.get("from") ?? addDays(to, -DEFAULT_DAYS);
  if (!isDate(from) || !isDate(to)) throw bad("Fechas no válidas");
  const expenses = c.db.all(
    `SELECT e.id, e.day, e.category, e.description, e.amount_cents, e.invoice, u.name AS by,
       e.reference, e.quantity, e.product_id, e.provider_id, p.name AS product, v.name AS provider,
       (SELECT COUNT(*) FROM expense_files f WHERE f.expense_id=e.id) AS file_count
     FROM expenses e JOIN users u ON u.id=e.user_id LEFT JOIN products p ON e.product_id=p.id
     LEFT JOIN providers v ON e.provider_id=v.id WHERE e.day>=? AND e.day<=? ORDER BY e.day DESC, e.id DESC`, from, to);
  return { expenses, categories: EXPENSE_CATEGORIES };
}

export function create(c: Ctx) {
  requireRole(c.user, "admin");
  const day = c.body.day ?? todayPe();
  if (!isDate(day) || day > todayPe()) throw bad("Fecha no válida");
  const category = c.body.category;
  if (typeof category !== "string" || !(EXPENSE_CATEGORIES as readonly string[]).includes(category)) throw bad("Elige la categoría");
  const description = str(c.body.description, "Escribe el concepto").trim().slice(0, 120);
  if (!description) throw bad("Escribe el concepto");
  const amount = int(c.body.amount_cents, "Monto no válido");
  if (amount <= 0 || amount > MAX_AMOUNT_CENTS) throw bad("Monto no válido");
  const invoice = bool(c.body.invoice);
  const reference = clean(c.body.reference);
  const quantity = optInt(c.body.quantity);
  const newProduct = clean(c.body.new_product);
  const newProvider = clean(c.body.new_provider);
  if (reference && reference.length > 80) throw bad("Número de comprobante demasiado largo");
  return c.tx(() => {
    let provider = optInt(c.body.provider_id);
    let product = optInt(c.body.product_id);
    if (newProvider) {
      if (provider != null) throw bad("Elige un solo proveedor");
      provider = saveProvider({ ...c, body: {name:newProvider, phone:c.body.phone} }).id;
    }
    if (provider != null && !c.db.val("SELECT 1 FROM providers WHERE id=? AND active=1", provider)) throw bad("Proveedor no válido");
    if (newProduct) {
      if (product != null || newProduct.length > 80) throw bad("Revisa el insumo");
      if (c.db.val("SELECT 1 FROM products WHERE name=? COLLATE NOCASE",newProduct)) throw conflict("El producto ya existe. Selecciónalo en Inventario");
      product = saveProduct({ ...c, body: { name:newProduct, category:"insumo", price_cents:0, stock:0,
        min_stock:0, igv:"gravado", amenity:true } }).id;
    }
    if (product != null) {
      if (!quantity || quantity < 1 || quantity > 1000000) throw bad("Indica la cantidad comprada");
      if (!c.db.val("SELECT 1 FROM products WHERE id=? AND active=1 AND stock IS NOT NULL", product)) throw bad("Elige un producto activo con stock");
    } else if (quantity != null) throw bad("Elige un producto para el inventario");
    const id = c.db.insert(
      `INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id,provider_id,product_id,quantity,reference)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`, day, category, description, amount, invoice, nowS(), c.user.id, provider, product, quantity, reference);
    if (product != null) adjustStock({ ...c, params:[product], body:{delta:quantity,reason:"Compra #" + id} });
    audit(c.db, c.user.id, "gasto", null, `${category} · ${description} · ${soles(amount)}`);
    return { id };
  });
}

/** Cancellare un gasto sbagliato: la riga sparisce, il registro di audit conserva cosa era. */
export async function remove(c: Ctx) {
  return approvedDelete(c, () => {
    const expense = c.db.one<{ day: string; category: string; description: string; amount_cents: number }>(
      "SELECT day, category, description, amount_cents FROM expenses WHERE id=?", c.params[0]);
    if (!expense) throw notFound("Gasto no encontrado");
    const id = c.params[0];
    if (c.db.val("SELECT 1 FROM expense_files WHERE expense_id=?", id)) throw conflict("Retira primero los documentos con autorización");
    const item = c.db.one<{product_id:number; quantity:number}>("SELECT product_id,quantity FROM expenses WHERE id=? AND product_id IS NOT NULL",id);
    if (item) adjustStock({ ...c, params:[item.product_id], body:{delta:-item.quantity,reason:"Anulación de compra #" + id} });
    c.db.run("DELETE FROM expenses WHERE id=?", id);
    audit(c.db, c.user.id, "gasto_borrado", null, `${expense.day} · ${expense.category} · ${expense.description} · ${soles(expense.amount_cents)}`);
    return { ok: true };
  });
}

// No hay borrado en cascada. El administrador confirma cada documento por separado.
async function approvedDelete(c: Ctx, action: () => {ok:boolean}) {
  requireRole(c.user, "admin");
  const hash = c.db.val<string>("SELECT pass_hash FROM users WHERE id=?",c.user.id);
  if (typeof c.body.pin !== "string" || !await verifyPassword(c.body.pin,hash)) throw forbidden("Confirma con tu contraseña de administrador");
  return c.tx(() => {
    if (!c.db.val(`SELECT 1 FROM users u JOIN sessions s ON u.id=s.user_id
      WHERE u.id=? AND s.token=? AND u.role='admin' AND u.active=1 AND u.pass_hash=?`,c.user.id,c.token,hash)) throw forbidden("Sesión no válida");
    return action();
  });
}

function requireExpense(c: Ctx) {
  requireRole(c.user,"admin");
  if (!c.db.val("SELECT 1 FROM expenses WHERE id=?",c.params[0])) throw notFound("Gasto no encontrado");
}

export function files(c: Ctx) {
  requireExpense(c);
  return { files:c.db.all(`SELECT f.id,filename,mime,length(data) AS bytes,f.created_at,u.name AS author
    FROM expense_files f JOIN users u ON u.id=f.user_id WHERE expense_id=? ORDER BY f.id`,c.params[0]) };
}

const formats = [
  ["application/pdf","%PDF-","pdf"], ["image/jpeg","\xff\xd8\xff","jpg"],
  ["image/png","\x89PNG\r\n\x1a\n","png"], ["image/webp","RIFF","webp"],
];
export function attach(c: Ctx) {
  requireExpense(c);
  const filename = str(c.body.filename).trim();
  if (!filename || filename.length > 160 || /[\x00-\x1f/\\]/.test(filename)) throw bad("Nombre de archivo no válido");
  const match = /^data:([^;]+);base64,([a-zA-Z0-9+/]+=*)$/.exec(str(c.body.data));
  const format = formats.find(([mime]) => mime === match?.[1]);
  if (!match || !format) throw bad("Adjunta una foto o un PDF");
  let raw: string;
  try { raw = atob(match[2]); } catch { throw bad("Archivo dañado"); }
  const [mime, magic] = format;
  if (raw.length > 5*1024*1024 || !raw.startsWith(magic) || (mime==="image/webp" && raw.slice(8,12)!=="WEBP"))
    throw bad("Archivo no válido o mayor de 5 MB");
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return c.tx(() => {
    const id = c.db.insert("INSERT INTO expense_files(expense_id,filename,mime,data,created_at,user_id) VALUES(?,?,?,?,?,?)",
      c.params[0],filename,mime,bytes,nowS(),c.user.id);
    audit(c.db,c.user.id,"documento_gasto",null,`Gasto #${c.params[0]} · adjunto #${id}`);
    return {id};
  });
}

export function download(c:Ctx) {
  requireRole(c.user,"admin");
  const file = c.db.one<{mime:string;data:Uint8Array<ArrayBuffer>}>("SELECT mime,data FROM expense_files WHERE id=?",c.params[0]);
  if (!file) throw notFound("Documento no encontrado");
  const ext = formats.find(([mime]) => mime === file.mime)?.[2];
  return new Response(file.data,{headers:{"content-type":file.mime,"cache-control":"private, no-store",
    "content-disposition":`attachment; filename="documento-${c.params[0]}.${ext}"`}});
}

export async function removeFile(c:Ctx) {
  return approvedDelete(c, () => {
    const expenseId = c.db.val("DELETE FROM expense_files WHERE id=? RETURNING expense_id",c.params[0]);
    if (!expenseId) throw notFound("Documento no encontrado");
    audit(c.db,c.user.id,"documento_borrado",null,`Gasto #${expenseId} · adjunto #${c.params[0]}`);
    return {ok:true};
  });
}
