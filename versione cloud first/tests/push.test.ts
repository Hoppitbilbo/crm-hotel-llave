// Avisos al teléfono: firma válida, solo servicios conocidos, uno por franja, nunca de noche.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

// los módulos del servidor se importan entre sí sin extensión: se empaquetan como en producción
const dir = mkdtempSync(join(tmpdir(), "llave-test-"));
buildSync({ stdin: { contents: 'export * from "./src/push"; export { Db, peAt, todayPe, addDays, ts } from "./src/util"; export { migrate, seed } from "./src/db"; export { importKey } from "./src/crypto";', resolveDir: process.cwd() },
  bundle: true, platform: "node", format: "esm", outfile: join(dir, "m.mjs"), logLevel: "error" });
const M = await import(pathToFileURL(join(dir, "m.mjs")).href);
rmSync(dir, { recursive: true });

const FCM = "https://fcm.googleapis.com/fcm/send/";
const key = await M.importKey(randomBytes(32).toString("hex"));

test("solo direcciones de los servicios de avisos", () => {
  for (const ok of [`${FCM}abc`, "https://web.push.apple.com/Q1", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-by3p.notify.windows.com/w/?token=x"]) assert.equal(M.validEndpoint(ok), ok);
  for (const no of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com.evil.com/x", "https://evil.com/fcm.googleapis.com", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://notify.windows.com.evil/x", "x", 3]) assert.throws(() => M.validEndpoint(no), String(no));
});

test("firma, franjas, noche, reintentos y teléfonos dados de baja", async () => {
  const db = new M.Db(new DatabaseSync(":memory:"));
  M.migrate(db);
  M.seed(db, [["Ana", "ana", "admin", "x"], ["Luz", "luz", "limpieza", "x"], ["Ex", "ex", "limpieza", "x"]]);
  const today = M.todayPe(), rooms = db.all("SELECT id FROM rooms");
  for (let n = 40; n >= 1; n--) for (const r of rooms) {
    db.run("INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,status,pay_mode,guests_count,user_id) VALUES(?,1,?1,?2,?2,0,'cerrada','al_salir',1,1)".replace("VALUES(?,1,?1,?2,?2", "VALUES(?1,1,?2,?3,?3"),
      r.id, M.ts(M.peAt(M.addDays(today, -n), 19)), M.ts(M.peAt(M.addDays(today, -n), 23)));
  }
  const k = await M.vapidKeys(db, key);
  assert.equal((await M.vapidKeys(db, key)).publicKey, k.publicKey, "la misma clave después de reiniciar");
  const add = (user: number, id: string) => db.run("INSERT INTO push_subscriptions(user_id,endpoint,origin,created_at) VALUES(?,?,'https://llave.example','x')", user, FCM + id);
  add(1, "a"); add(2, "b"); add(3, "ex");
  db.run("UPDATE users SET active=0 WHERE id=3");

  const calls: { url: string; init: RequestInit }[] = [];
  const status: Record<string, number> = {};
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: status[url.slice(FCM.length)] ?? 201 }); }) as typeof fetch;
  try {
    const tick = async (h: number) => { calls.length = 0; await M.tick(db, async () => key, M.peAt(today, h)); return calls.map((c) => c.url.slice(FCM.length)).sort().join(); };
    assert.equal(await tick(7.5), "", "de noche no");
    status.b = 500;
    assert.equal(await tick(8), "a,b");
    const h = calls[0].init.headers as Record<string, string>, [, t, pub] = /^vapid t=(.+), k=(.+)$/.exec(h.authorization)!;
    const [head, body, sig] = t.split("."), raw = Buffer.from(pub, "base64url");
    const jwk = { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") };
    assert.ok(verify("sha256", Buffer.from(`${head}.${body}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    assert.equal(claims.aud, "https://fcm.googleapis.com");
    assert.equal(claims.sub, "https://llave.example");
    assert.equal(calls[0].init.body, undefined, "sin contenido");
    assert.equal(await tick(8.1), "", "ni repetir ni insistir enseguida");
    status.b = 201;
    assert.equal(await tick(8.5), "b", "reintento solo al que falló");
    assert.equal(await tick(12), "", "una por franja");
    status.a = 410;
    assert.equal(await tick(24 + 9), "a,b", "al día siguiente, otra franja");
    assert.deepEqual(db.all("SELECT endpoint FROM push_subscriptions").map((x: { endpoint: string }) => x.endpoint), [`${FCM}b`], "fuera el teléfono dado de baja y quien ya no tiene acceso");
  } finally { globalThis.fetch = real; }
});
