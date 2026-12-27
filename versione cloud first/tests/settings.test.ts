// Configuración di un hotel vero (senza demo): avvio, blocco di SUNAT, stanze, tariffe e comprobantes già emessi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Hotel } from "../src/hotel.ts";
import { Db, setSetting } from "../src/sql.ts";
import { todayPe, addDays } from "../src/time.ts";
import { emit } from "../src/sunat.ts";

const RUC = "20100070970";
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function open(env = {}, db = new Db(new DatabaseSync(":memory:"))) {
  db.exec("PRAGMA foreign_keys=ON");
  const hotel = new Hotel(db, { LLAVE_KEY: "ab".repeat(32), LLAVE_ADMIN_PASSWORD: "clave-larga", ...env });
  await hotel.init();
  let cookie = "";
  /** Chiama l'API e controlla il codice; restituisce il JSON. */
  const call = async (method: string, path: string, body?: unknown, status = 200) => {
    const request = new Request(`http://x/api${path}`, { method, headers: { cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await hotel.handle(request, { ip: "1", secure: false });
    const data = await response.json() as any;
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
    cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return data;
  };
  await call("POST", "/login", { username: "admin", password: "clave-larga" });
  return { db, call, hotel };
}
const HOTEL = { nombre_comercial: "Hotel Prueba", sede_nombre: "", razon_social: "PRUEBA S.A.C.", ruc: RUC };
const guest = { name: "Ana Prueba", doc_type: "DNI", doc: "12345678", birthdate: "1990-01-01" };

test("un hotel vero parte senza SUNAT e chiede i suoi dati", async () => {
  const { call } = await open({ LLAVE_SUNAT: "1" });
  assert.equal((await call("GET", "/me")).needs_setup, true);
  assert.equal((await call("GET", "/me")).features.sunat, false);
  assert.equal((await call("GET", "/brand")).hotel, null, "il nome di esempio non si mostra");
  await call("POST", "/settings/hotel", { ...HOTEL, ruc: "20601234565" }, 400);
  await call("POST", "/settings/hotel", { ...HOTEL, ruc: "20100070971" }, 400);
  await call("POST", "/settings/hotel", HOTEL);
  assert.equal((await call("GET", "/me")).needs_setup, false);
  assert.equal((await call("GET", "/brand")).hotel, "Hotel Prueba");
  // anche con il RUC giusto: senza un PSE vero non si attiva
  await call("POST", "/settings/sunat", { active: true }, 409);
});

test("il token RENIEC si salva cifrato e non torna mai", async () => {
  const { db, call } = await open();
  await call("POST", "/settings/reniec", { active: true }, 400);
  await call("POST", "/settings/reniec", { active: true, token: "sk_segreto_123" });
  assert.equal((await call("GET", "/me")).features.reniec, true);
  assert.ok(!JSON.stringify(await call("GET", "/settings")).includes("segreto"));
  assert.ok(!JSON.stringify(db.all("SELECT * FROM settings")).includes("segreto"));
  assert.ok(!JSON.stringify(db.all("SELECT * FROM audit")).includes("segreto"));
  // riavvio con LLAVE_RENIEC=1 e senza token nel file .env: vale quello salvato
  await open({ LLAVE_RENIEC: "1" }, db);
});

test("logo: solo immagini, pubblico e con indirizzo nuovo a ogni cambio", async () => {
  const { call, hotel } = await open();
  await call("POST", "/settings/logo", { data: "data:image/svg+xml;base64,PHN2Zy8+" }, 400);
  const { logo } = await call("POST", "/settings/logo", { data: PNG });
  const response = await hotel.handle(new Request(`http://x${logo}`), { ip: "1", secure: false });
  assert.equal(response.headers.get("content-type"), "image/png");
  await call("POST", "/settings/logo", { data: null });
  assert.equal((await call("GET", "/me")).logo, null);
});

test("i comprobantes già emessi restano con il RUC di chi li ha emessi", async () => {
  const { db, call } = await open();
  const id = emit(db, { userId: 1, kind: "boleta", customer: { kind: "boleta", doc_type: null, doc: null, name: null }, stayId: null,
    lines: [{ desc: "x", qty: 1, unit_cents: 100, total_cents: 100, igv: "gravado" }] });
  const before = (await call("GET", `/receipts/${id}`)).emitter;
  await call("POST", "/settings/hotel", HOTEL);
  assert.deepEqual((await call("GET", `/receipts/${id}`)).emitter, before);
});

test("tariffa cambiata: chi è dentro mantiene il tempo extra con cui è entrato", async () => {
  const { db, call } = await open();
  await call("POST", "/rooms/1/checkin", { tariff_id: 1, guests: [guest], pay_mode: "al_salir" });
  db.run("UPDATE stays SET due_at='2020-01-01T00:00:00Z'");
  const before = await call("GET", "/rooms/1/quote");
  const tariff = { id: 1, name: "3 horas", kind: "bloque", minutes: 180, price_cents: 9900, extra_block_min: 30, extra_price_cents: 9900, tolerance_min: 0 };
  const { id } = await call("POST", "/tariffs", tariff);
  assert.equal((await call("GET", "/rooms/1/quote")).lines.at(-1).unit_cents, before.lines.at(-1).unit_cents);
  const offered = (await call("GET", "/board")).tariffs.filter((t: any) => t.type_id === 1 && t.name === "3 horas");
  assert.deepEqual(offered.map((t: any) => [t.id, t.price_cents]), [[id, 9900]]);
  await call("POST", "/tariffs", { ...tariff, id, price_cents: 0 }, 400);
});

test("stanze: mai usata si cancella, con storico si disattiva, occupata non si tocca", async () => {
  const { call } = await open();
  const numbers = async () => (await call("GET", "/board")).rooms.map((r: any) => r.number);
  await call("POST", "/rooms", { numbers: ["106", "107"], type_id: 1 });
  await call("POST", "/rooms", { numbers: ["108", "101"], type_id: 1 }, 409);
  assert.deepEqual((await numbers()).slice(4, 8), ["105", "106", "107", "201"], "in ordine di numero; il lotto rifiutato non lascia nulla");
  assert.equal((await call("POST", "/rooms/2/delete")).deleted, true);
  await call("POST", "/rooms/1/checkin", { tariff_id: 1, guests: [guest], pay_mode: "al_salir" });
  await call("POST", "/rooms/1/delete", undefined, 409);
  await call("POST", "/cash/open", { opening_cents: 0 });
  await call("POST", "/rooms/1/checkout", { method: "efectivo" });
  assert.equal((await call("POST", "/rooms/1/delete")).deleted, false);
  assert.ok(!(await numbers()).includes("101"));
  await call("POST", "/cleaning/start", { room_id: 1 }, 404);
  await call("POST", "/rooms/1", { number: "101", type_id: 1 });
  assert.ok((await numbers()).includes("101"));
  await call("POST", "/room-types/1/delete", undefined, 409);
});

test("installazione esistente: SUNAT già attivo resta attivo, spegnerlo è consentito", async () => {
  const { db, call } = await open();
  db.run("DELETE FROM settings WHERE key='modulo_sunat'");
  assert.equal((await call("GET", "/me")).features.sunat, true);
  await call("POST", "/settings/hotel", { ...HOTEL, ruc: "" }, 400);
  await call("POST", "/settings/sunat", { active: false });
  assert.equal((await call("GET", "/me")).features.sunat, false);
  setSetting(db, "ruc", RUC);
  await call("POST", "/settings/series", { serie_boleta: "B001", serie_factura: "F001", serie_nc_boleta: "B001", serie_nc_factura: "FC01" }, 400);
  await call("POST", "/settings/rules", { limpieza_max_min: 30, aviso_vencimiento_min: 0, fotos_dias: 60 }, 400);
});

test("solo l'amministratore entra in Configuración", async () => {
  const { call } = await open();
  await call("POST", "/users", { name: "Rita", username: "rita", role: "recepcion", password: "clave-rita" });
  await call("POST", "/login", { username: "rita", password: "clave-rita" });
  assert.equal((await call("GET", "/me")).needs_setup, false);
  await call("GET", "/settings", undefined, 403);
  await call("GET", "/catalog", undefined, 403);
  for (const path of ["/settings/wizard", "/settings/hotel", "/settings/logo", "/settings/sunat", "/settings/series", "/settings/reniec", "/settings/rules", "/room-types", "/room-types/1/delete", "/rooms", "/rooms/1", "/rooms/1/delete", "/tariffs", "/tariffs/1/delete"]) {
    await call("POST", path, { type_id: 1, number: "1", kind: "bloque" }, 403);
  }
});

test("wizard: crea gruppi, prezzi e nome insieme, senza sovrascrivere camere esistenti", async () => {
  const { call } = await open();
  const before = await call("GET", "/catalog");
  const first = { name: "Suite", first: 501, count: 2, price: 6550, hours: 4, jacuzzi: true };
  const other = { ...first, name: "Doble", first: 101 };
  const save = (groups: unknown[], status = 200) => call("POST", "/settings/wizard", {hotel:"Hotel Azul", groups}, status);
  await save([first, other], 409);
  await save([{ ...first, price: 0 }], 400);
  await save([{ ...first, count: 101 }], 400);
  assert.deepEqual(await call("GET", "/catalog"), before);
  assert.notEqual((await call("GET", "/me")).hotel, "Hotel Azul");
  assert.equal((await save([first, {...other, first: 601}])).created, 4);
  const after = await call("GET", "/catalog");
  assert.equal(after.rooms.length, before.rooms.length + 4);
  assert.equal((await call("GET", "/me")).hotel, "Hotel Azul");
  const suite = after.types.find(t => t.name === "Suite");
  assert.equal(suite.jacuzzi, true);
  const tariff = after.tariffs.find(t => t.type_id === suite.id);
  assert.equal(tariff.price_cents, 6550);
  assert.equal(tariff.minutes, 240);
});

test("DNI: consulta autenticata, verifica del documento ed errori Decolecta", async t => {
  const { call, db } = await open();
  const dni = "00000001";
  const path = "/dni?numero=" + dni;
  const fetcher = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ document_number: dni, full_name: "PRUEBA ANA" }));
  await call("GET", path, undefined, 404);
  await call("POST", "/settings/reniec", { active: true, token: "token-solo-test" });
  await call("GET", "/dni?numero=123", undefined, 400);
  assert.equal(fetcher.mock.callCount(), 0);
  assert.deepEqual(await call("GET", path), { dni, name: "PRUEBA ANA" });
  const [url, options] = fetcher.mock.calls[0].arguments;
  assert.equal(url, "https://api.decolecta.com/v1/reniec/dni?numero=" + dni);
  assert.equal(options.headers.authorization, "Bearer token-solo-test");
  assert.ok(!JSON.stringify(db.all("SELECT * FROM audit")).includes(dni));
  fetcher.mock.mockImplementation(async () => Response.json({
    document_number: dni, first_name: "ANA", first_last_name: "PRUEBA", second_last_name: "DEMO",
  }));
  assert.equal((await call("GET", path)).name, "PRUEBA DEMO ANA");
  fetcher.mock.mockImplementation(async () => Response.json({document_number: "00000002", full_name:"Otra persona"}));
  await call("GET", path, undefined, 502);
  for (const status of [401, 404, 429, 503]) {
    fetcher.mock.mockImplementation(async () => new Response(null, {status}));
    await call("GET", path, undefined, status === 404 ? 404 : 502);
  }
});

test("acquisto, documenti e storno protetto senza scorte negative", async () => {
  const {db,call} = await open();
  const purchase = {category:"insumos",description:"Papel",amount_cents:4800,invoice:true,reference:"F001-123",
    new_product:"Papel higiénico",quantity:24,new_provider:"Almacén",phone:"910816017"};
  await call("POST","/expenses",{...purchase,quantity:-1},400);
  assert.equal(db.val("SELECT count(*) FROM providers"),0);
  const {id} = await call("POST","/expenses",purchase);
  const path = "/expenses/" + id;
  const stock = () => db.val("SELECT stock FROM products WHERE name='Papel higiénico'");
  assert.equal(stock(),24);
  const file = {filename:"factura.pdf",data:"data:application/pdf;base64,"+Buffer.from("%PDF-1.7\n%%EOF").toString("base64")};
  await call("POST",path+"/files",{...file,data:"data:application/pdf;base64,QUJD"},400);
  const a = await call("POST",path+"/files",file);
  const b = await call("POST",path+"/files",file);
  const row = (await call("GET","/expenses")).expenses[0];
  assert.equal(row.provider,"Almacén");
  assert.equal(row.file_count,2);
  assert.equal(row.reference,"F001-123");
  const remove = (fileId:number,pin:string,status=200) => call("POST","/expense-files/"+fileId+"/delete",{pin},status);
  await call("POST",path+"/delete",{},403);
  await call("POST",path+"/delete",{pin:"clave-larga"},409);
  await remove(a.id,"incorrecta",403);
  assert.equal((await call("GET",path+"/files")).files.length,2);
  await remove(a.id,"clave-larga");
  await remove(b.id,"clave-larga");
  db.run("UPDATE products SET stock=23 WHERE name='Papel higiénico'");
  await call("POST",path+"/delete",{pin:"clave-larga"},409);
  assert.equal(stock(),23);
  db.run("UPDATE products SET stock=24 WHERE name='Papel higiénico'");
  await call("POST",path+"/delete",{pin:"clave-larga"});
  assert.equal(stock(),0);
});

test("personale senza accesso, attivazione e permessi su documenti",async()=>{
  const {call} = await open();
  const employee = {name:"Eva Demo",position:"Supervisora",work_shift:"Mañana",hired_on:"2026-01-01",salary_cents:150000,role:"limpieza"};
  const {id} = await call("POST","/users",{...employee,active:false});
  const row = (await call("GET","/users")).users.find(u=>u.id===id);
  assert.equal(row.active,false);
  assert.equal(row.salary_cents,150000);
  assert.equal(row.pass_hash,undefined);
  const access = {...employee,id,username:"eva",active:true};
  await call("POST","/users",access,400);
  await call("POST","/users",{...access,password:"clave-eva"});
  await call("POST","/login",{username:"eva",password:"clave-eva"});
  await call("GET","/users",undefined,403);
  await call("GET","/expense-files/1",undefined,403);
  await call("GET","/expenses/1/files",undefined,403);
  await call("POST","/expenses/1/files",{},403);
  await call("POST","/expense-files/1/delete",{pin:"clave-larga"},403);
});

test("conteggio fisico, rettifica unica, storico in ora peruviana e accesso admin", async () => {
  const {call,db} = await open();
  const {id} = await call("POST","/products",{name:"Rollos", category:"insumo", price_cents:0,
    stock:23,min_stock:2,amenity:true,igv:"gravado"});
  const path = `/products/${id}/count`;
  for (const counted of [-1, 1.5, null]) await call("POST",path,{expected:23,counted},400);
  await call("POST",path,{expected:23,counted:21,note:"Cierre"});
  await call("POST",path,{expected:23,counted:20},409);
  await call("POST",path,{expected:21,counted:21});
  await call("POST",path,{expected:21,counted:22});
  const day = todayPe();
  const {products,counts} = await call("GET",`/inventory?from=${day}&to=${day}`);
  assert.equal(products.find(p=>p.id===id).stock,22);
  assert.deepEqual(counts.map(c=>c.counted-c.expected),[1,0,-2]);
  assert.equal(counts[2].note,"Cierre");
  assert.equal(db.val("SELECT COUNT(*) FROM expenses"),0);
  const yesterday = addDays(day,-1);
  assert.deepEqual((await call("GET",`/inventory?from=${yesterday}&to=${yesterday}`)).counts,[]);
  await call("POST","/users",{name:"Rita",username:"rita",role:"recepcion",password:"clave-rita"});
  await call("POST","/login",{username:"rita",password:"clave-rita"});
  await call("GET","/inventory",undefined,403);
  await call("POST",path,{expected:22,counted:0},403);
});
