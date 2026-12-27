import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { once } from "node:events";

let url = process.argv[2];
let server;
if (!url) {
  const root = resolve("showcase-out");
  const mime = { ".html":"text/html", ".js":"text/javascript", ".wasm":"application/wasm", ".css":"text/css", ".svg":"image/svg+xml" };
  server = createServer(async (req,res) => {
    const file = resolve(root, "." + (req.url === "/" ? "/index.html" : req.url.split("?")[0]));
    try {
      assert.ok(file.startsWith(root + sep));
      const bytes = await readFile(file);
      res.writeHead(200, {"content-type": mime[extname(file)] ?? "application/octet-stream"}).end(bytes);
    } catch { res.writeHead(404).end(); }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + server.address().port;
}
const browser = await chromium.launch();
try {
  const errors = [];
  async function open(width) {
    const page = await browser.newPage({viewport:{width,height:844}});
    page.setDefaultTimeout(15000);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{ if (m.type()==="error") console.log(m.text().slice(0,150)); });
    page.on("request", req => {
      if (req.url().startsWith("http") && (new URL(req.url()).origin !== new URL(url).origin || req.url().includes("/api/")))
        errors.push("Unexpected request " + req.url());
    });
    await page.goto(url);
    await page.waitForSelector(".hotel-wizard");
    return page;
  }
  const page = await open(1280);
  const click = (p,name) => p.getByRole("button",{name,exact:true}).click();
  await page.fill('[name="hotel"]', "Hotel La Palma");
  await click(page,"Continuar →");
  await page.fill('[name=count]', "3");
  await page.fill('[name=price]', "76.50");
  await click(page,"Continuar →");
  await click(page,"+ Añadir otro tipo");
  await page.check("[name=jacuzzi]");
  await click(page,"Continuar →");
  await click(page,"Abrir mi hotel");
  await click(page,"Siguiente");
  await click(page,"Probar entrada ahora ↗");
  assert.equal(await page.locator(".fob").count(),7);
  assert.match(await page.locator("#drawer").innerText(),/76\.50/);
  const dni = page.locator('[data-dni="guests.0"]');
  const name = page.locator('[data-k="guests.0.name"]');
  await dni.fill("00000001");
  assert.equal(await name.inputValue(),"Luis Prueba");
  await dni.fill("0000000");
  assert.equal(await name.inputValue(),"");
  await dni.fill("00000002");
  assert.equal(await name.inputValue(),"María Demo");
  await page.selectOption('[data-k="guests.0.doc_type"]', "CE");
  assert.equal(await name.inputValue(),"");
  await page.selectOption('[data-k="guests.0.doc_type"]', "DNI");
  assert.equal(await name.inputValue(),"María Demo");
  await page.click('[data-act="checkin"]');
  await page.waitForSelector(".fob[data-state=ocupada]");
  await page.reload();
  await page.waitForSelector(".fob[data-state=ocupada]");
  await page.click("[data-tab=caja]");
  await page.waitForSelector("#cartPanel");
  assert.match(await page.locator("#v-caja").innerText(),/76\.50/);
  await page.click("[data-tab=configuracion]");
  await click(page,"Asistente");
  await click(page,"Configurar habitaciones");
  await click(page,"Continuar →");
  await click(page,"Continuar →");
  await click(page,"Guardar y abrir");
  await page.waitForSelector(".hotel-wizard",{state:"detached"});
  assert.equal(await page.locator(".fob").count(),11);
  await page.click("[data-tab=configuracion]");
  await click(page,"Ver tutorial");
  await click(page,"Salir");
  assert.equal(await page.locator(".trial-bar a").getAttribute("href"),"https://wa.me/51910816017?s=t");
  const phone = await open(390);
  await click(phone,"Explorar un hotel de ejemplo");
  for (let i=0;i<4;i++) await click(phone,"Siguiente");
  await click(phone,"Al tablero");
  await phone.waitForSelector(".fob");
  assert.equal(await phone.locator(".fob").count(),12);
  assert.doesNotMatch(await phone.locator("body").innerText(),/Hotel La Palma/);
  await phone.click("[data-tab=analisis]");
  await phone.waitForSelector("#anXlsx");
  const download = phone.waitForEvent("download");
  await phone.click("#anXlsx");
  assert.match((await download).suggestedFilename(),/\.xlsx$/);
  assert.deepEqual(errors,[]);
  console.log("OK",url,"· wizard, check-in, caja, recarga, asistente, aislamiento, tutorial móvil, Excel y WhatsApp");
} finally {
  await browser.close();
  server?.close();
}
