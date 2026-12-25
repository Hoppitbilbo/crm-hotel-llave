// L'hotel: database, sessioni, router delle API e coda SUNAT.
// Node esegue una richiesta alla volta tra due await; ogni modifica gira dentro db.tx(),
// quindi o va a buon fine tutta o non lascia traccia.

import * as analytics from "./analytics";
import * as awards from "./awards";
import * as cash from "./cash";
import * as catalog from "./catalog";
import * as cleaning from "./cleaning";
import * as config from "./config";
import { type Ctx, type Features, type Module, type User, parseFeatures } from "./ctx";
import { type CryptoKey, DUMMY_HASH, MIN_PASSWORD, encrypt, hashPassword, importKey, randomToken, verifyPassword } from "./crypto";
import { DEMO_GUESTS, DEMO_USERS, isEmpty, migrate, seed, seedDemo } from "./db";
import * as demand from "./demand";
import * as dni from "./dni";
import * as expenses from "./expenses";
import * as keys from "./keys";
import * as pos from "./pos";
import * as powerbi from "./powerbi";
import * as push from "./push";
import * as reminders from "./reminders";
import * as report from "./report";
import * as rooms from "./rooms";
import * as staff from "./staff";
import * as stock from "./stock";
import * as streaming from "./streaming";
import * as sunat from "./sunat";
import * as users from "./users";
import { type Db, HttpError, type Json, audit, bad, clean, conflict, nowS, obj, setSetting, setting, ts } from "./util";

export interface Env {
  LLAVE_KEY?: string;
  LLAVE_DEMO?: string;
  /** moduli: 1 attivo, 0 spento (vedi .env.example) */
  LLAVE_SUNAT?: string;
  LLAVE_RENIEC?: string;
  /** solo alla prima installazione (senza demo): primo amministratore */
  LLAVE_ADMIN_USER?: string;
  LLAVE_ADMIN_PASSWORD?: string;
  /** token de Decolecta para consultar RENIEC */
  DECOLECTA_TOKEN?: string;
}

type Handler = (c: Ctx) => unknown;
/** [metodo, percorso, handler, modulo]: una rotta con modulo esiste solo se il modulo è attivo.
 *  Lettura dei comprobantes senza modulo: lo storico emesso quando SUNAT era attivo resta consultabile. */
const ROUTES: [string, string, Handler, Module?][] = [
  ["GET", "/me", (c) => me(c)],
  ["POST", "/me/password", users.changeOwn],
  // utenti
  ["GET", "/users", users.list],
  ["POST", "/users", users.upsert],
  // configurazione dall'interfaccia
  ["GET", "/config", config.view],
  ["POST", "/config/hotel", config.saveHotel],
  ["POST", "/config/modules", config.saveModules],
  ["POST", "/config/domain", config.saveDomain],
  ["POST", "/config/types", config.saveType],
  ["POST", "/config/rooms", config.saveRoom],
  ["POST", "/config/rooms/:id/delete", config.deleteRoom],
  ["POST", "/config/tariffs", config.saveTariff],
  // tablero e turni
  ["GET", "/board", rooms.board],
  ["POST", "/rooms/:id/checkin", rooms.checkin],
  ["POST", "/rooms/:id/charge", rooms.charge],
  ["GET", "/rooms/:id/quote", rooms.quote],
  ["POST", "/rooms/:id/checkout", rooms.checkout],
  ["POST", "/rooms/:id/block", rooms.block],
  ["POST", "/rooms/:id/unblock", rooms.unblock],
  // cassa e POS
  ["GET", "/cash", cash.current],
  ["POST", "/cash/open", cash.open],
  ["POST", "/cash/close", cash.close],
  ["GET", "/products", pos.list],
  ["POST", "/products", pos.upsert],
  ["POST", "/products/:id/stock", stock.adjust],
  // almacén (solo admin)
  ["GET", "/products/:id/moves", stock.moves],
  ["GET", "/warehouse", stock.warehouse],
  ["POST", "/warehouse/count", stock.count],
  ["GET", "/products/export", catalog.exportProducts],
  ["POST", "/products/import", catalog.importProducts],
  ["POST", "/warehouse/plan", catalog.savePlan],
  ["POST", "/warehouse/rates", catalog.setRates],
  ["GET", "/warehouse/rates/online", catalog.onlineRates],
  ["POST", "/purchases", stock.buy],
  ["POST", "/purchases/:id/cancel", stock.cancelPurchase],
  ["POST", "/sales/direct", pos.directSale],
  // SUNAT
  ["GET", "/receipts", sunat.list],
  ["GET", "/receipts/:id", sunat.detail],
  ["POST", "/receipts/:id/void", sunat.voidReceipt, "sunat"],
  ["POST", "/settings/pse", sunat.setPseOnline, "sunat"],
  // pulizie
  ["GET", "/cleaning/queue", cleaning.queue],
  ["POST", "/cleaning/start", cleaning.start],
  ["POST", "/cleaning/orphan", cleaning.orphan],
  ["GET", "/cleaning/:id", cleaning.detail],
  ["POST", "/cleaning/:id/photo", cleaning.photo],
  ["POST", "/cleaning/:id/finish", cleaning.finish],
  ["GET", "/photos/:id", cleaning.getPhoto],
  ["GET", "/incidents", cleaning.incidents],
  ["POST", "/incidents/:id/resolve", cleaning.resolveIncident],
  // streaming
  ["GET", "/streaming", streaming.list],
  ["POST", "/streaming", streaming.upsert],
  ["GET", "/streaming/:id/secret", streaming.secret],
  // report
  ["GET", "/report/today", report.today],
  // análisis e gastos (solo admin)
  ["GET", "/analytics", analytics.dashboard],
  ["GET", "/analytics/export", analytics.exportData],
  // domanda prevista: l'avviso è per tutti, il calendario per admin e reception
  ["GET", "/demand", demand.detail],
  ["GET", "/demand/alert", demand.alert],
  // avvisi sul telefono: ognuno gestisce i propri
  ["GET", "/push/key", push.publicKey],
  ["POST", "/push", push.subscribe],
  ["POST", "/push/off", push.unsubscribe],
  ["POST", "/push/test", push.test],
  // Power BI: la lettura dei dati (/bi/llave.xlsx) non usa la sessione, vedi biFeed
  ["GET", "/bi", powerbi.status],
  ["POST", "/bi/key", powerbi.createKey],
  ["POST", "/bi/off", powerbi.revoke],
  ["GET", "/expenses", expenses.list],
  ["POST", "/expenses", expenses.create],
  ["POST", "/expenses/:id/delete", expenses.remove],
  // personale e recordatorios: solo admin; chiavi: la reception vede, consegna e riceve
  ["GET", "/staff", staff.list],
  ["POST", "/staff", staff.upsert],
  ["GET", "/staff/:id/private", staff.privateData],
  ["POST", "/staff/:id/end", staff.end],
  ["GET", "/payroll", staff.payroll],
  ["POST", "/payroll", staff.addItem],
  ["POST", "/payroll/payday", staff.setPayday],
  ["POST", "/payroll/:id/delete", staff.removeItem],
  ["GET", "/keys", keys.list],
  ["POST", "/keys", keys.upsert],
  ["GET", "/keys/:id/history", keys.history],
  ["POST", "/keys/:id/give", keys.give],
  ["POST", "/keys/:id/return", keys.giveBack],
  ["GET", "/reminders", reminders.list],
  ["POST", "/reminders", reminders.upsert],
  ["POST", "/reminders/:id/done", reminders.done],
  ["POST", "/reminders/:id/delete", reminders.remove],
  // quejas (reception registra, admin decide) e premi della limpieza
  ["GET", "/complaints", awards.complaints],
  ["POST", "/complaints", awards.complain],
  ["POST", "/complaints/:id/review", awards.review],
  ["GET", "/awards", awards.list],
  ["POST", "/awards", awards.give],
  ["POST", "/awards/rules", awards.setRules],
  // RENIEC
  ["GET", "/dni", dni.lookup, "reniec"],
  ["GET", "/audit", report.auditLog],
];
const COMPILED = ROUTES.map(([method, path, h, module]) => ({
  method, h, module, re: new RegExp(`^${path.replace(/:id/g, "(\\d+)")}$`),
}));
const MODULE_NAME: Record<Module, string> = { sunat: "SUNAT (comprobantes electrónicos)", reniec: "RENIEC (consulta de DNI)" };

const SESSION_HOURS = 16;
export const MAX_BODY = 2 * 1024 * 1024;
/** Freno a indovinare le password: per IP e per nome utente, poi 60 s di attesa. */
const MAX_FAILS_IP = 10;
const MAX_FAILS_USER = 5;
const LOCK_MS = 60_000;

function me(c: Ctx) {
  return {
    id: c.user.id, name: c.user.name, role: c.user.role,
    sede: setting(c.db, "sede_nombre"), hotel: setting(c.db, "nombre_comercial"),
    features: c.features,
    // con SUNAT spento la scheda Comprobantes resta visibile solo se c'è uno storico da consultare
    has_receipts: c.db.val("SELECT EXISTS(SELECT 1 FROM receipts)") === 1,
  };
}

const tokenFrom = (req: Request) =>
  (req.headers.get("cookie") ?? "").split(";").map((s) => s.trim()).find((kv) => kv.startsWith("llave_s="))?.slice(8) || null;

const err = (status: number, error: string) => Response.json({ error }, { status });

/** Dati della connessione che solo il server HTTP conosce. */
export type ReqInfo = { ip: string; secure: boolean };

export class Hotel {
  private db: Db;
  private env: Env;
  private features: Features = { sunat: true, reniec: false };
  private decolecta?: string;
  /** presente solo finché Llave aspetta la prima installazione dal browser */
  private code: string | null = null;
  private newKey?: string;
  private keyP: Promise<CryptoKey> | null = null;
  private fails = new Map<string, { n: number; t: number }>();

  /** newKey: chiave creata da Llave in questa installazione, da mostrare una volta a chi installa. */
  constructor(db: Db, env: Env, newKey?: string) {
    this.db = db;
    this.newKey = newKey;
    this.env = env;
  }

  private key(): Promise<CryptoKey> {
    this.keyP ??= importKey(this.env.LLAVE_KEY).catch((e) => { this.keyP = null; throw e; });
    return this.keyP;
  }

  /** Schema e, se il database è vuoto, dati iniziali: con LLAVE_DEMO=1 utenti e turni di prova,
   *  un amministratore se c'è LLAVE_ADMIN_PASSWORD, altrimenti si installa dal browser (/instalar). */
  async init(): Promise<string> {
    parseFeatures(this.env); // un .env sbagliato si scopre prima di toccare il database
    migrate(this.db);
    await this.reload();
    await this.key(); // senza chiave valida il server non parte: meglio subito che al primo check-in
    if (!isEmpty(this.db)) return `Base de datos existente · ${this.describeModules()}`;
    const demo = this.env.LLAVE_DEMO === "1";
    if (!demo && !this.env.LLAVE_ADMIN_PASSWORD) {
      this.code = config.setupCode();
      return `Llave espera la instalación: ábrelo en el navegador.\nCódigo de instalación: ${this.code}`;
    }
    let seedUsers: [string, string, string, string][];
    if (demo) {
      seedUsers = await Promise.all(DEMO_USERS.map(async ([n, u, r, pw]) => [n, u, r, await hashPassword(pw)] as [string, string, string, string]));
    } else {
      const user = (this.env.LLAVE_ADMIN_USER ?? "admin").trim().toLowerCase();
      const pw = this.env.LLAVE_ADMIN_PASSWORD ?? "";
      if (pw.length < MIN_PASSWORD) {
        throw new Error(`Primera instalación: define LLAVE_ADMIN_PASSWORD (mínimo ${MIN_PASSWORD} caracteres) en el archivo .env`);
      }
      seedUsers = [["Administrador", user, "admin", await hashPassword(pw)]];
    }
    let enc: { guests: string; secrets: string[] } | null = null;
    if (demo) {
      const k = await this.key();
      enc = { guests: await encrypt(k, DEMO_GUESTS), secrets: await Promise.all([1, 2, 3].map(() => encrypt(k, "clave-demo"))) };
    }
    this.db.tx(() => {
      if (!isEmpty(this.db)) return;
      seed(this.db, seedUsers);
      if (enc) seedDemo(this.db, enc, this.features);
    });
    const msg = demo ? "Base nueva con datos de prueba" : `Base nueva: entra con el usuario «${seedUsers[0][1]}»`;
    return `${msg} · ${this.describeModules()}`;
  }

  private async reload() {
    const m = await config.loadModules(this.db, this.env, () => this.key());
    this.features = m.features;
    this.decolecta = m.decolecta;
  }

  tlsCheck(domain: string | null) { return config.tlsCheck(this.db, domain); }
  httpsDomain() { return config.httpsDomain(this.db); }

  /** Prima installazione dal browser: senza sessione, ma con il codice scritto nel registro del server. */
  private async setup(path: string, body: Json, info: ReqInfo): Promise<Response> {
    const k = `setup:${info.ip}`, t = Date.now();
    if (!this.code) throw conflict("Llave ya está instalado");
    if (this.locked(k, MAX_FAILS_IP, t)) return err(429, "Demasiados intentos. Espera un minuto.");
    if ((clean(body.code) ?? "").toUpperCase() !== this.code) { this.noteFail(k, t); throw config.wrongCode(); }
    if (path === "/setup/domain") {
      const domain = this.db.tx(() => config.writeDomain(this.db, body.domain));
      return Response.json({ domain, ...await config.verifyDomain(this.db, domain) });
    }
    const name = clean(body.admin), username = (clean(body.username) ?? "").toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    users.checkNew(name, username, password);
    const hash = await hashPassword(password);
    this.db.tx(() => {
      if (!isEmpty(this.db)) throw conflict("Llave ya está instalado");
      seed(this.db, [[name!, username, "admin", hash]]);
      config.writeHotel(this.db, body, false);
      // i comprobantes si attivano dopo, in Configuración, con RUC e ragione sociale
      setSetting(this.db, "mod_sunat", "0");
    });
    this.code = null;
    await this.reload();
    console.log(`Instalado: entra con el usuario «${username}» · ${this.describeModules()}`);
    return Response.json({ ok: true, key: this.newKey ?? null });
  }

  /** Quali moduli sono attivi, per il log di avvio. Avvisa se SUNAT è spento con comprobantes ancora in coda. */
  private describeModules(): string {
    const on = (m: Module) => `${m.toUpperCase()} ${this.features[m] ? "activo" : "desactivado"}`;
    let s = `${on("sunat")} · ${on("reniec")}`;
    const pending = sunat.pendingCount(this.db);
    if (!this.features.sunat && pending > 0) {
      s += `\nAVISO: SUNAT desactivado con ${pending} comprobantes ya emitidos en cola: se siguen enviando hasta vaciarla.`;
    }
    return s;
  }

  /** Coda verso il PSE: il server la chiama ogni 4 s; lavora solo se c'è qualcosa da inviare.
   *  Anche con SUNAT spento: i comprobantes già numerati sono documenti fiscali e la coda va svuotata. */
  tickPse() {
    if (sunat.pseOnline(this.db) && sunat.pendingCount(this.db) > 0) this.db.tx(() => sunat.sendPending(this.db));
  }

  /** Avvisi di alta domanda ai telefoni iscritti: il server la chiama ogni minuto. */
  tickPush() {
    return push.tick(this.db, () => this.key());
  }

  /** Manutenzione giornaliera: sessioni scadute, foto vecchie, spazio libero restituito al disco. */
  maintain(): { photos: number } {
    const photos = this.db.tx(() => {
      this.db.run("DELETE FROM sessions WHERE created_at<=?", ts(Date.now() - SESSION_HOURS * 3600_000));
      return cleaning.purgeOldPhotos(this.db);
    });
    this.db.exec("PRAGMA incremental_vacuum");
    this.db.exec("PRAGMA optimize");
    return { photos };
  }

  private userFrom(token: string | null): User | null {
    if (!token) return null;
    const since = ts(Date.now() - SESSION_HOURS * 3600_000);
    return this.db.one<User>(
      `SELECT u.id, u.name, u.role FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token=? AND s.created_at>? AND u.active=1`, token, since) ?? null;
  }

  private locked(k: string, max: number, t: number) {
    const f = this.fails.get(k);
    return !!f && f.n >= max && t - f.t < LOCK_MS;
  }
  private noteFail(k: string, t: number) {
    const f = this.fails.get(k);
    const cur = f && t - f.t <= LOCK_MS ? f : { n: 0, t };
    this.fails.set(k, { n: cur.n + 1, t });
    if (this.fails.size > 5000) {
      for (const [key, v] of this.fails) if (t - v.t > LOCK_MS) this.fails.delete(key);
    }
  }

  private async login(body: Json, info: ReqInfo): Promise<Response> {
    const username = (typeof body.username === "string" ? body.username : "").trim().toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const kIp = `ip:${info.ip}`, kUser = `u:${username}`;
    const t = Date.now();
    if (this.locked(kIp, MAX_FAILS_IP, t) || this.locked(kUser, MAX_FAILS_USER, t)) {
      return err(429, "Demasiados intentos. Espera un minuto.");
    }
    if (!username || !password) throw bad("Escribe usuario y contraseña");
    const row = this.db.one<User & { pass_hash: string }>(
      "SELECT id,name,role,pass_hash FROM users WHERE username=? AND active=1", username);
    // si verifica sempre un hash, anche se l'utente non esiste: il tempo di risposta non lo rivela
    const ok = await verifyPassword(password, row?.pass_hash ?? DUMMY_HASH);
    if (!row || !ok) {
      this.noteFail(kIp, t);
      this.noteFail(kUser, t);
      throw bad("Usuario o contraseña incorrectos");
    }
    this.fails.delete(kUser);
    const user: User = { id: row.id, name: row.name, role: row.role };
    const token = randomToken();
    this.db.tx(() => {
      this.db.run("INSERT INTO sessions(token,user_id,created_at) VALUES(?,?,?)", token, user.id, nowS());
      audit(this.db, user.id, "ingreso", null, "");
    });
    const secure = info.secure ? "; Secure" : "";
    return Response.json(user, {
      headers: { "set-cookie": `llave_s=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure}` },
    });
  }

  /** Dati per Power BI: solo lettura, con la chiave al posto della sessione e lo stesso freno ai tentativi del login. */
  private biFeed(req: Request, info: ReqInfo): Response {
    const k = `bi:${info.ip}`, t = Date.now();
    if (this.locked(k, MAX_FAILS_IP, t)) return err(429, "Demasiados intentos. Espera un minuto.");
    const ok = powerbi.checkKey(this.db, req.headers.get("authorization"));
    if (ok) return powerbi.feed(this.db, this.features);
    if (ok === false) this.noteFail(k, t);
    return powerbi.unauthorized();
  }

  private logout(req: Request): Response {
    const token = tokenFrom(req);
    if (token) this.db.run("DELETE FROM sessions WHERE token=?", token);
    return Response.json({ ok: true }, { headers: { "set-cookie": "llave_s=; Path=/; Max-Age=0" } });
  }

  /** Una richiesta /api/*: body JSON già letto dal server (al massimo MAX_BODY). */
  async handle(req: Request, info: ReqInfo): Promise<Response> {
    try {
      const url = new URL(req.url);
      const path = url.pathname.replace(/^\/api/, "");

      let body: Json = {};
      if (req.method === "POST") {
        const text = await req.text();
        if (text.length > MAX_BODY) return err(413, "Datos demasiado grandes");
        if (text) {
          try { body = obj(JSON.parse(text)); } catch { return err(400, "Datos no válidos"); }
        }
      }

      if (req.method === "POST" && path === "/login") return await this.login(body, info);
      if (req.method === "POST" && path === "/logout") return this.logout(req);

      if (req.method === "GET" && path === "/setup") return Response.json({ needed: !!this.code, domain: this.code ? setting(this.db, "dominio") ?? "" : "" });
      if (req.method === "POST" && (path === "/setup" || path === "/setup/domain")) return await this.setup(path, body, info);

      if (req.method === "GET" && path === "/bi/llave.xlsx") return this.biFeed(req, info);

      let params: number[] = [];
      const route = COMPILED.find((r) => {
        if (r.method !== req.method) return false;
        const m = r.re.exec(path);
        if (m) params = m.slice(1).map(Number);
        return !!m;
      });
      if (!route) return err(404, "No encontrado");
      if (route.module && !this.features[route.module]) {
        return err(404, `Módulo ${MODULE_NAME[route.module]} desactivado en esta instalación`);
      }

      const token = tokenFrom(req);
      const user = this.userFrom(token);
      if (!user || !token) return err(401, "Sesión vencida: ingresa de nuevo");

      const c: Ctx = {
        db: this.db, user, token, features: this.features, body, params, query: url.searchParams,
        tx: (fn) => this.db.tx(fn),
        key: () => this.key(),
        origin: `https://${url.host}`,
        secrets: { decolecta: this.decolecta },
        reload: () => this.reload(),
      };
      const out = await route.h(c);
      return out instanceof Response ? out : Response.json(out);
    } catch (e) {
      if (e instanceof HttpError) return err(e.status, e.message);
      console.error(e);
      return err(500, "Error interno");
    }
  }
}
