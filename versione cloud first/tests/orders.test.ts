// Pedidos in stanza: percorso completo, cambio di fornitore, annullamento e conto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Hotel } from "../src/hotel.ts";
import { parsePhone } from "../src/logic.ts";
import { Db } from "../src/sql.ts";

const guest = { name: "Ana Prueba", doc_type: "DNI", doc: "12345678", birthdate: "1990-01-01" };

async function open() {
  const db = new Db(new DatabaseSync(":memory:"));
  db.exec("PRAGMA foreign_keys=ON");
  const hotel = new Hotel(db, { LLAVE_KEY: "ab".repeat(32), LLAVE_ADMIN_PASSWORD: "clave-larga" });
  await hotel.init();
  const as = async (username: string, password: string) => {
    let cookie = "";
    const call = async (method: string, path: string, body?: unknown, status = 200) => {
      const response = await hotel.handle(new Request(`http://x/api${path}`, { method, headers: { cookie }, body: body === undefined ? undefined : JSON.stringify(body) }), { ip: "1", secure: false });
      const data = await response.json() as any;
      assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
      cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return data;
    };
    await call("POST", "/login", { username, password });
    return call;
  };
  const admin = await as("admin", "clave-larga");
  await admin("POST", "/users", { name: "Rita", username: "rita", role: "recepcion", password: "clave-rita" });
  const lia = (await admin("POST", "/users", { name: "Lía", username: "lia", role: "limpieza", password: "clave-lia1", phone: "987 654 321" })).id;
  const eva = (await admin("POST", "/users", { name: "Eva", username: "eva", role: "limpieza", password: "clave-eva1" })).id;
  const near = (await admin("POST", "/providers", { name: "Rosita", phone: "900000001" })).id;
  const far = (await admin("POST", "/providers", { name: "Chifa", phone: "01 4567890" })).id;
  const product = { name: "Anticuchos", category: "comida", price_cents: 2000, min_stock: 0, igv: "gravado", room_service: true, details: "con papa" };
  const dish = (await admin("POST", "/products", { ...product, offers: [
    { provider_id: far, cost_cents: 1100, order_text: "Anticuchos para llevar" }, { provider_id: near, cost_cents: 1300, preferred: true }] })).id;
  const reception = await as("rita", "clave-rita");
  await reception("POST", "/cash/open", { opening_cents: 0 });
  await reception("POST", "/rooms/1/checkin", { tariff_id: 1, guests: [guest], pay_mode: "al_salir" });
  const only = async () => { const { orders } = await reception("GET", "/orders"); assert.equal(orders.length, 1); return orders[0]; };
  return { db, admin, reception, lia: await as("lia", "clave-lia1"), eva: await as("eva", "clave-eva1"), ids: { lia, eva, near, far, dish }, product, only };
}

test("telefono: formato peruano e internazionale", () => {
  assert.equal(parsePhone("987 654 321"), "51987654321");
  assert.equal(parsePhone("01-456-7890"), "5114567890");
  assert.equal(parsePhone("+51 987654321"), "51987654321");
  for (const wrong of ["", "12345", "abc987654321", "javascript:1"]) assert.equal(parsePhone(wrong), null, wrong);
});

test("dal pedido alla consegna: fornitore abituale, cambio, avviso solo a chi tocca, conto e margine", async () => {
  const { admin, reception, lia, eva, ids, only } = await open();
  await reception("POST", "/rooms/1/charge", { product_id: ids.dish, qty: 2, note: "sin ají" });
  let order = await only();
  assert.deepEqual([order.status, order.provider, order.cost_cents, order.note], ["nuevo", "Rosita", 1300, "sin ají"]);
  await reception("POST", `/orders/${order.id}/ready`, { user_id: ids.lia }, 409); // non ancora chiesto
  await reception("POST", `/orders/${order.id}/provider`, { provider_id: ids.far });
  order = await only();
  assert.deepEqual([order.provider, order.cost_cents, order.order_text], ["Chifa", 1100, "Anticuchos para llevar"]);
  await reception("POST", `/orders/${order.id}/confirm`, {});
  assert.deepEqual((await lia("GET", "/errands")).errands, []);
  await reception("POST", `/orders/${order.id}/ready`, { user_id: ids.lia });
  assert.deepEqual((await eva("GET", "/errands")).errands, []);
  const [errand] = (await lia("GET", "/errands")).errands;
  assert.deepEqual([errand.room, errand.qty, errand.product, errand.note, errand.mine], ["101", 2, "Anticuchos", "sin ají", true]);
  assert.ok(!("cost_cents" in errand) && !("phone" in errand));
  await reception("POST", "/rooms/1/checkout", { method: "efectivo" }, 409); // non si incassa quello che non è arrivato
  await lia("POST", `/orders/${order.id}/deliver`, {});
  await lia("POST", `/orders/${order.id}/deliver`, {}, 409);
  const { today } = await reception("GET", "/orders");
  assert.deepEqual([today[0].cost_cents, today[0].sold_cents], [2200, 4000]);
  assert.equal((await reception("POST", "/rooms/1/checkout", { method: "efectivo" })).charged_cents, 4000 + 4000);
  const { totals } = await admin("GET", "/analytics");
  assert.equal(totals.providers_cents, 2200);
  assert.equal(totals.result_cents, 8000 - 2200);
});

test("annullare toglie il pedido dal conto; se il fornitore ha accettato serve un amministratore", async () => {
  const { db, reception, ids, only } = await open();
  await reception("POST", "/rooms/1/charge", { product_id: ids.dish, qty: 1 });
  let { id } = await only();
  await reception("POST", `/orders/${id}/cancel`, { reason: "" }, 400);
  await reception("POST", `/orders/${id}/cancel`, { reason: "cambió de idea" });
  assert.equal((await reception("GET", "/rooms/1/quote")).to_pay_cents, 4000);
  await reception("POST", "/rooms/1/charge", { product_id: ids.dish, qty: 1 });
  ({ id } = await only());
  await reception("POST", `/orders/${id}/confirm`, {});
  await reception("POST", `/orders/${id}/cancel`, { reason: "cambió de idea" }, 403);
  await reception("POST", `/orders/${id}/cancel`, { reason: "cambió de idea", pin: "clave-larga" });
  assert.equal(db.val("SELECT COUNT(*) FROM sales"), 0);
  assert.equal(db.val("SELECT COUNT(*) FROM audit WHERE detail LIKE '%cancelado%'"), 2);
});

test("servizio dell'hotel senza fornitore: subito da portare, scorte rese se si annulla", async () => {
  const { admin, reception, eva, product, only } = await open();
  const { id: kit } = await admin("POST", "/products", { ...product, name: "Kit romántico", stock: 3 });
  await reception("POST", "/rooms/1/charge", { product_id: kit, qty: 2 });
  assert.equal((await only()).status, "por_subir");
  assert.equal((await eva("GET", "/errands")).errands.length, 1); // senza nome: lo vedono tutti
  await reception("POST", `/orders/${(await only()).id}/cancel`, { reason: "se arrepintió" });
  assert.equal((await admin("GET", "/products")).products.find((p: any) => p.id === kit).stock, 3);
  await reception("POST", "/sales/direct", { items: [{ product_id: kit, qty: 1 }], method: "efectivo" }, 400);
});

test("permessi e dati sbagliati", async () => {
  const { admin, reception, lia, ids, product } = await open();
  await lia("GET", "/orders", undefined, 403);
  await reception("GET", "/providers", undefined, 403);
  await reception("POST", "/providers", { name: "X", phone: "900000003" }, 403);
  for (const action of ["provider", "confirm", "ready", "cancel"]) await lia("POST", `/orders/1/${action}`, { provider_id: 1, reason: "xxx" }, 403);
  await admin("POST", "/providers", { name: "X", phone: "123" }, 400);
  await admin("POST", "/products", { ...product, offers: [{ provider_id: 99, cost_cents: 1 }] }, 400);
  // fornitore disattivato: non si propone più
  await admin("POST", "/providers", { id: ids.near, name: "Rosita", phone: "900000001", active: false });
  await reception("POST", "/rooms/1/charge", { product_id: ids.dish, qty: 1 });
  assert.equal((await reception("GET", "/orders")).orders[0].provider, "Chifa");
});

test("pagare il fornitore: i contanti escono dalla cassa, Yape no; niente doppi pagamenti", async () => {
  const { db, admin, reception, lia, ids, only } = await open();
  await reception("POST", "/rooms/1/charge", { product_id: ids.dish, qty: 2 });
  const { id } = await only();
  const pay = (body: object, status?: number) => reception("POST", `/providers/${ids.near}/pay`, { order_ids: [id], method: "efectivo", amount_cents: 2600, ...body }, status);
  await pay({}, 409); // non ancora accettato: non si deve nulla
  await reception("POST", `/orders/${id}/confirm`, {});
  assert.deepEqual((await reception("GET", "/orders")).debts.map((d: any) => [d.provider, d.cost_cents, d.order_ids]), [["Rosita", 2600, [id]]]);
  await pay({ method: "tarjeta" }, 400);
  await pay({ amount_cents: 0 }, 400);
  await pay({ amount_cents: 3000 }, 400); // altro importo senza spiegazione
  await reception("POST", `/providers/${ids.far}/pay`, { order_ids: [id], method: "yape", amount_cents: 2600 }, 409);
  await lia("POST", `/providers/${ids.near}/pay`, { order_ids: [id], method: "yape", amount_cents: 2600 }, 403);
  await pay({ amount_cents: 3000, note: "+ mototaxi" });
  await pay({}, 409);
  await reception("POST", `/orders/${id}/provider`, { provider_id: ids.far }, 409);
  assert.equal((await admin("GET", "/cash")).expected_cash_cents, -3000);
  assert.equal((await admin("GET", "/analytics")).totals.providers_cents, 3000); // il costo segue quanto pagato
  // annullare il pagamento
  const [payment] = (await reception("GET", "/orders")).payments;
  await reception("POST", `/provider-payments/${payment.id}/void`, {}, 403);
  await reception("POST", `/provider-payments/${payment.id}/void`, { pin: "clave-larga" });
  assert.equal((await reception("GET", "/orders")).debts[0].cost_cents, 2600);
  await pay({ method: "yape" });
  assert.equal((await admin("GET", "/cash")).expected_cash_cents, 0);
  // pedido annullato dopo il pagamento: la vendita sparisce, il costo resta
  await reception("POST", `/orders/${id}/cancel`, { reason: "se fue", pin: "clave-larga" });
  assert.equal((await admin("GET", "/analytics")).totals.providers_cents, 2600);
  assert.equal(db.val("SELECT COUNT(*) FROM sales"), 0);
});

test("chiusura: conta i contanti usciti e poi il pagamento non si annulla; senza cassa si paga solo con Yape", async () => {
  const { admin, reception, ids } = await open();
  for (let i = 0; i < 2; i++) await reception("POST", "/rooms/1/charge", { product_id: ids.dish, qty: 1 });
  const [a, b] = (await reception("GET", "/orders")).orders.map((o: any) => o.id);
  for (const id of [a, b]) await reception("POST", `/orders/${id}/confirm`, {});
  const { id } = await reception("POST", `/providers/${ids.near}/pay`, { order_ids: [a], method: "efectivo", amount_cents: 1300 });
  const closed = await admin("POST", "/cash/close", { counted_cents: 0 });
  assert.deepEqual([closed.expected_cents, closed.difference_cents], [-1300, 1300]);
  await admin("POST", `/provider-payments/${id}/void`, {}, 409);
  await reception("POST", `/providers/${ids.near}/pay`, { order_ids: [b], method: "efectivo", amount_cents: 1300 }, 400);
  await reception("POST", `/providers/${ids.near}/pay`, { order_ids: [b], method: "plin", amount_cents: 1300 });
});

test("ritiro: chi va vede dove, cosa chiedere e i soldi, poi consegna direttamente", async () => {
  const { admin, reception, lia, eva, ids, only } = await open();
  await admin("POST", "/providers", { id: ids.near, name: "Rosita", phone: "014567890", whatsapp: "900 000 009", address: "Jr. Lima 245" });
  await admin("POST", "/providers", { name: "Y", phone: "900000003", whatsapp: "12" }, 400);
  await reception("POST", "/rooms/1/charge", { product_id: ids.dish, qty: 1 });
  const { id } = await only();
  await reception("POST", `/orders/${id}/pickup`, { user_id: ids.lia }, 409); // prima deve accettare
  await reception("POST", `/orders/${id}/confirm`, {});
  await lia("POST", `/orders/${id}/deliver`, {}, 409);
  await lia("POST", `/orders/${id}/pickup`, {}, 403);
  await reception("POST", `/providers/${ids.near}/pay`, { order_ids: [id], method: "efectivo", amount_cents: 1300 });
  await reception("POST", `/orders/${id}/pickup`, { user_id: ids.lia });
  assert.deepEqual((await eva("GET", "/errands")).errands, []);
  const [errand] = (await lia("GET", "/errands")).errands;
  assert.deepEqual(errand.pickup, { provider: "Rosita", address: "Jr. Lima 245", phone: "5114567890", whatsapp: "51900000009", order_text: null, paid_method: "efectivo", cost_cents: 1300 });
  await lia("POST", `/orders/${id}/deliver`, {});
  assert.equal((await reception("GET", "/orders")).orders.length, 0);
});
