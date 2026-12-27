import { EXAMPLE_RUC } from "../src/seed.ts";
import { setRoomState } from "../src/room-state.ts";
import { Hotel } from "../src/hotel.ts";
import { setting, setSetting } from "../src/sql.ts";
import { seedMenu } from "../src/demo.ts";
import { openDatabase } from "./database.js";
import { api, toast } from "/static/common.js";
import { wizard, contact } from "/static/configuracion/guide.js";

const storage = "llave:demo:1";
function reset() {
  sessionStorage.removeItem(storage);
  for (const k of Object.keys(sessionStorage)) if (k.startsWith("llave-limpieza-")) sessionStorage.removeItem(k);
  history.replaceState(null, "", "/");
  location.reload();
}

async function start(saved, sample = false) {
  const store = await openDatabase(saved?.snapshot);
  const { db } = store;
  const key = saved?.key ?? Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const env = { LLAVE_KEY: key, LLAVE_DEMO: "1", LLAVE_SUNAT: "1",
    LLAVE_ADMIN_USER: "rosa", LLAVE_ADMIN_PASSWORD: "rosa1234" };
  // El asistente necesita una instalación vacía. Ambas variantes operan en modo demo.
  if (!saved && !sample) await new Hotel(db, { ...env, LLAVE_DEMO: "0" }).init();
  const hotel = new Hotel(db, env);
  await hotel.init();
  if (!setting(db, "showcase_receipts")) db.tx(() => {
    if (!setting(db, "ruc")) setSetting(db, "ruc", EXAMPLE_RUC);
    if (!setting(db, "razon_social")) setSetting(db, "razon_social", "INVERSIONES DEMO S.A.C.");
    setSetting(db, "modulo_sunat", "1");
    setSetting(db, "showcase_receipts", "1");
  });
  let cookie = saved?.cookie;
  let running = !!saved;
  function persist() {
    try { sessionStorage.setItem(storage, JSON.stringify({ key, cookie, sample, snapshot: store.snapshot() })); }
    catch {
      toast("Sin espacio en la pestaña. Al recargar solo verás la última copia guardada.",true);
    }
  }
  async function request(path, options = {}) {
    const url = new URL(path, location.origin);
    if (["/api/settings/reniec", "/api/settings/nubefact", "/api/dni"].includes(url.pathname))
      return Response.json({error:"Las conexiones externas están desactivadas en esta demo"}, {status:403});
    if (/^\/api\/(expenses\/\d+\/files|cleaning\/\d+\/photo)$/.test(url.pathname) && options.method === "POST" &&
        (sessionStorage.getItem(storage)?.length ?? 0) + options.body.length > 4000000) {
      return Response.json({error:"Espacio limitado en la demo. Usa un archivo de prueba más pequeño."},{status:413});
    }
    if (url.pathname === "/api/logout") {
      if (!confirm("¿Salir y borrar los datos de esta prueba?")) return Response.json({error:"La prueba continúa"}, {status:409});
      reset();
      return Response.json({});
    }
    // No hay transporte HTTP. El navegador reserva Cookie y Set-Cookie para la red.
    const req = { method: options.method ?? "GET", url: url.href, text: async () => options.body ?? "",
      headers: new Headers({ cookie: cookie ?? "" }) };
    const result = await hotel.handle(req, { ip: "demo", secure: false });
    if (result.status === 401) sessionStorage.removeItem(storage);
    if (result.ok && req.method === "POST") {
      if (url.pathname === "/api/login") cookie = "llave_s=" + db.val("SELECT token FROM sessions ORDER BY rowid DESC LIMIT 1");
      hotel.tickPse();
      if (running) persist();
    }
    if (result.ok && ["/api/me", "/api/settings/logo", "/api/settings"].includes(url.pathname)) {
      const data = await result.json();
      const logo = setting(db, "logo") || null;
      if (data.hotel && url.pathname === "/api/settings") {
        data.hotel.logo = logo;
        data.sunat.can_test_nubefact = false;
      } else data.logo = logo;
      return Response.json(data);
    }
    return result;
  }
  window.llaveDemo = { request, reset,
    prepareCleaning() {
      const id = db.val("SELECT id FROM rooms WHERE active=1 AND state='libre' ORDER BY id LIMIT 1");
      if (!id) throw Error("No hay habitaciones libres");
      setRoomState(db,id,"por_limpiar");
      persist();
    },
    photo(id) {
      const row = db.one("SELECT mime,data FROM photos WHERE id=?",id);
      return row ? "data:" + row.mime + ";base64," + Buffer.from(row.data).toString("base64") : "";
    },
    names: new Map([
    ["00000000", "Ana Ejemplo"],
    ["00000001", "Luis Prueba"],
    ["00000002", "María Demo"],
  ]) };
  if (!saved) {
    await api("POST", "/login", { username: "rosa", password: "rosa1234" });
    if (!sample) {
      // Solo en una base nueva y vacía, antes de abrir la demo al visitante.
      db.tx(() => {
        db.exec("DELETE FROM rooms; DELETE FROM tariffs; DELETE FROM room_types;");
        seedMenu(db);
        setSetting(db, "sede_nombre", "");
      });
      await api("POST", "/cash/open", { opening_cents: 0 });
    }
    db.run("UPDATE providers SET phone=?,whatsapp=?", "51910816017", "51910816017");
  }
  return () => { running = true; persist(); };
}

async function enter(first) {
  document.querySelector("#starting")?.remove();
  if (document.querySelector("#app")) {
    document.body.insertAdjacentHTML("afterbegin", '<div class="trial-bar"><strong>Demo · Limpieza</strong><a href="/#tablero">← Volver a recepción</a></div>');
    return import("/static/limpieza.js");
  }
  document.querySelector(".top").insertAdjacentHTML("afterbegin", `<div class="trial-bar">
    <strong>Demo · Solo datos ficticios</strong><a class="try-clean" href="/limpieza.html">Probar la app de limpieza</a><button id="trial-guide">Tutorial</button>${contact}</div>`);
  if (first) history.replaceState(null, "", "/#tablero");
  window.llaveDemo.first = first;
  await import("/static/recepcion.js");
}

async function boot() {
  const saved = JSON.parse(sessionStorage.getItem(storage) || "null");
  if (saved) {
    await start(saved, saved.sample);
    return enter(false);
  }
  if (document.querySelector("#app")) {
    const finish = await start(null,true);
    finish();
    return enter(false);
  }
  let prepare;
  wizard({ initial: true, async save(data) {
    prepare ??= start(null, !data).catch(error => { prepare = null; throw error; });
    const finish = await prepare;
    if (data) await api("POST", "/settings/wizard", data);
    finish();
    await enter(true);
  }});
}
boot().catch(error => {
  console.error(error);
  document.querySelector("#starting").innerHTML = 'No se pudo abrir la demo. <button>Empezar de cero</button>';
  document.querySelector("#starting button").onclick = reset;
});
