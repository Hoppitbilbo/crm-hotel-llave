import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Hotel } from "../src/hotel.ts";
import { Db } from "../src/sql.ts";

const config = {
  LLAVE_KEY: "aa".repeat(32), LLAVE_DEMO: "1", LLAVE_ADMIN_PASSWORD: "admin-test",
  NUBEFACT_TEST_URL: "https://api.nubefact.com/api/v1/prueba-local",
  NUBEFACT_TEST_TOKEN: "solo-prueba", NUBEFACT_TEST_BOLETA: "BBB1-42",
};
const path = "/settings/nubefact";
const send = { action: "generate", code: "BBB1-42", confirm_test: true };
const consult = { action: "consult", code: send.code };
const result = { serie: "BBB1", numero: 42, tipo_de_comprobante: 2, enlace_del_pdf: "privado" };

async function setup(env = config, db = new Db(new DatabaseSync(":memory:"))) {
  const hotel = new Hotel(db, env);
  await hotel.init();
  let cookie = "";
  async function call(body?: unknown, status = 200, route = path) {
    const req = new Request("http://local/api" + route, {
      method: body ? "POST" : "GET", headers: { cookie }, body: JSON.stringify(body),
    });
    const response = await hotel.handle(req, { ip: "local", secure: false });
    cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  const login = (username: string, password: string) => call({ username, password }, 200, "/login");
  if (env.LLAVE_DEMO === "1") await login("rosa", "rosa1234");
  else await login("admin", "admin-test");
  return { db, call, login };
}

test("NUBEFACT: solo admin demo, anteprima senza credenziali e destinazione vincolata", async (t) => {
  const network = t.mock.method(globalThis, "fetch", async () => Response.json(result));
  const real = await setup({ ...config, LLAVE_DEMO: "0" });
  await real.call(undefined, 404);
  await real.call(send, 404);
  const { call, login } = await setup({ ...config, NUBEFACT_TEST_URL: "https://api.nubefact.com.ejemplo.com/api/v1/prueba-local" });
  assert.equal((await call()).configured, false);
  await call(send, 409);
  await login("carla", "carla1234");
  await call(undefined, 403);
  await call(send, 403);
  assert.equal(network.mock.callCount(), 0);
});

test("NUBEFACT: genera solo la boleta fittizia e separa la consultazione dalla coda", async (t) => {
  const { db, call } = await setup();
  const before = db.val("SELECT count(*) FROM receipts");
  const preview = await call();
  assert.equal(preview.configured, true);
  assert.equal(preview.attempted, false);
  assert.equal(preview.payload.total_gravada, 100);
  assert.equal(preview.payload.total_igv, 18);
  assert.equal(preview.payload.total, 118);
  assert.equal(preview.payload.enviar_automaticamente_a_la_sunat, false);
  assert.equal(preview.payload.enviar_automaticamente_al_cliente, false);
  assert.doesNotMatch(JSON.stringify(preview), /solo-prueba|prueba-local/);
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    return Response.json(result);
  });
  await call({ ...send, confirm_test: false }, 400);
  await call({ ...send, code: "B001-1" }, 409);
  await call({ ...send, action: "otro" }, 400);
  const data = await call({ ...send, payload: { total: 1 }, url: "http://localhost" });
  assert.deepEqual(data, { code: send.code, pdf: true, xml: false, cdr: false });
  assert.equal((await call()).attempted, true);
  await call(consult);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, config.NUBEFACT_TEST_URL);
  assert.equal(requests[0].redirect, "error");
  assert.equal(requests[0].headers.get("authorization"), "Token token=solo-prueba");
  assert.deepEqual(await requests[0].json(), preview.payload);
  assert.deepEqual(await requests[1].json(), { operacion: "consultar_comprobante", tipo_de_comprobante: 2, serie: "BBB1", numero: 42 });
  assert.equal(db.val("SELECT count(*) FROM receipts"), before);
  assert.doesNotMatch(JSON.stringify(db.all("SELECT * FROM audit")), /solo-prueba|prueba-local/);
});

test("NUBEFACT: timeout, doppio clic, riavvio ed esito non corrispondente", async (t) => {
  const { db, call } = await setup();
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("solo-prueba"); });
  const [failure] = await Promise.all([call(send, 502), call(send, 409)]);
  assert.doesNotMatch(failure.error, /solo-prueba/);
  const restart = await setup(config, db);
  await restart.call(send, 409);
  assert.equal(network.mock.callCount(), 1);
  network.mock.mockImplementation(async () => Response.json({ ...result, numero: 41 }));
  await restart.call(consult, 502);
  network.mock.mockImplementation(async () => Response.json({ errors: "solo-prueba" }, { status: 401 }));
  assert.doesNotMatch((await restart.call(consult, 502)).error, /solo-prueba/);
});

test("NUBEFACT: una boleta già trovata sul portale non si rigenera", async (t) => {
  const { call } = await setup();
  const network = t.mock.method(globalThis, "fetch", async () => Response.json(result));
  await call(consult);
  await call(send, 409);
  assert.equal(network.mock.callCount(), 1);
});
