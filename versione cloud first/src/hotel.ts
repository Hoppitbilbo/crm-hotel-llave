// L'hotel: database, sessioni, risposta alle API e coda SUNAT.
// Node esegue una richiesta alla volta tra due await; ogni modifica gira dentro db.tx(),
// quindi o va a buon fine tutta o non lascia traccia.

import { type CryptoKey, DUMMY_HASH, importKey, randomToken, verifyPassword } from "./crypto.ts";
import type { EnvModules, Features, Module, User } from "./ctx.ts";
import { HttpError, bad } from "./errors.ts";
import { type Json, obj } from "./input.ts";
import { type InstallEnv, install, isEmpty } from "./install.ts";
import type { SandboxEnv } from "./nubefact.ts";
import { LoginThrottle } from "./login-throttle.ts";
import { purgeOld as purgeOldPhotos } from "./photos.ts";
import { type RouteMatch, findRoute } from "./routes.ts";
import { migrate } from "./schema.ts";
import { activeFeatures, brand, logoImage } from "./settings.ts";
import { type Db, audit } from "./sql.ts";
import { pendingCount, pseOnline, sendPending } from "./sunat.ts";
import { HOUR, nowS, ts } from "./time.ts";

export type Env = InstallEnv & EnvModules & SandboxEnv & { LLAVE_KEY?: string };

/** Dati della connessione che solo il server HTTP conosce. */
export type ReqInfo = { ip: string; secure: boolean };

export const bodyLimit = (path: string) =>
  /^\/api\/expenses\/\d+\/files$/.test(path) ? 7 * 1024 * 1024 : 2 * 1024 * 1024;
const SESSION_HOURS = 16;
const SESSION_COOKIE = "llave_s";
const MODULE_NAME: Record<Module, string> = { sunat: "SUNAT (comprobantes electrónicos)", reniec: "RENIEC (consulta de DNI)" };

/** Le sessioni create prima di questo istante sono scadute. */
const sessionCutoff = () => ts(Date.now() - SESSION_HOURS * HOUR);

function tokenFrom(req: Request): string | null {
  const cookies = (req.headers.get("cookie") ?? "").split(";").map((s) => s.trim());
  const prefix = `${SESSION_COOKIE}=`;
  return cookies.find((cookie) => cookie.startsWith(prefix))?.slice(prefix.length) || null;
}

function parseBody(text: string, path: string): Json {
  if (text.length > bodyLimit(path)) throw new HttpError(413, "Datos demasiado grandes");
  if (!text) return {};
  try { return obj(JSON.parse(text)); } catch { throw bad("Datos no válidos"); }
}

const errorResponse = (status: number, error: string) => Response.json({ error }, { status });

export class Hotel {
  private db: Db;
  private env: Env;
  private demo: boolean;
  private keyPromise: Promise<CryptoKey> | null = null;
  private throttle = new LoginThrottle();

  constructor(db: Db, env: Env) {
    this.db = db;
    this.env = env;
    this.demo = env.LLAVE_DEMO === "1";
  }

  /** Letti a ogni richiesta: un interruttore cambiato in Configuración vale subito. */
  private features(): Features {
    return activeFeatures(this.db, this.env);
  }

  private key(): Promise<CryptoKey> {
    this.keyPromise ??= importKey(this.env.LLAVE_KEY).catch((e) => { this.keyPromise = null; throw e; });
    return this.keyPromise;
  }

  /** Schema e, se il database è vuoto, dati iniziali. Restituisce il messaggio per il log di avvio. */
  async init(): Promise<string> {
    migrate(this.db);
    const features = this.features(); // un valore sbagliato nel file .env ferma qui l'avvio
    const key = await this.key(); // senza chiave valida il server non parte: meglio subito che al primo check-in
    const message = isEmpty(this.db) ? await install(this.db, this.env, features, key) : "Base de datos existente";
    return `${message} · ${this.describeModules()}`;
  }

  /** Quali moduli sono attivi, per il log di avvio. Avvisa se SUNAT è spento con comprobantes ancora in coda. */
  private describeModules(): string {
    const features = this.features();
    const describe = (m: Module) => `${m.toUpperCase()} ${features[m] ? "activo" : "desactivado"}`;
    const modules = `${describe("sunat")} · ${describe("reniec")}`;
    const pending = pendingCount(this.db);
    if (features.sunat || pending === 0) return modules;
    return `${modules}\nAVISO: SUNAT desactivado con ${pending} comprobantes ya emitidos en cola: se siguen enviando hasta vaciarla.`;
  }

  /** Coda verso il PSE: il server la chiama a intervalli; lavora solo se c'è qualcosa da inviare.
   *  Anche con SUNAT spento: i comprobantes già numerati sono documenti fiscali e la coda va svuotata. */
  tickPse() {
    if (pseOnline(this.db) && pendingCount(this.db) > 0) this.db.tx(() => sendPending(this.db));
  }

  /** Manutenzione giornaliera: sessioni scadute, foto vecchie, spazio libero restituito al disco. */
  maintain(): { photos: number } {
    const photos = this.db.tx(() => {
      this.db.run("DELETE FROM sessions WHERE created_at<=?", sessionCutoff());
      return purgeOldPhotos(this.db);
    });
    this.db.exec("PRAGMA incremental_vacuum");
    this.db.exec("PRAGMA optimize");
    return { photos };
  }

  // ---------- sessioni ----------

  private userFrom(token: string): User | null {
    return this.db.one<User>(
      `SELECT u.id, u.name, u.role FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token=? AND s.created_at>? AND u.active=1`, token, sessionCutoff()) ?? null;
  }

  private async login(body: Json, info: ReqInfo): Promise<Response> {
    const username = (typeof body.username === "string" ? body.username : "").trim().toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const now = Date.now();
    if (this.throttle.isLocked(info.ip, username, now)) throw new HttpError(429, "Demasiados intentos. Espera un minuto.");
    if (!username || !password) throw bad("Escribe usuario y contraseña");
    const row = this.db.one<User & { pass_hash: string }>(
      "SELECT id,name,role,pass_hash FROM users WHERE username=? AND active=1", username);
    // si verifica sempre un hash, anche se l'utente non esiste: il tempo di risposta non lo rivela
    const passwordOk = await verifyPassword(password, row?.pass_hash ?? DUMMY_HASH);
    if (!row || !passwordOk) {
      this.throttle.noteFailure(info.ip, username, now);
      throw bad("Usuario o contraseña incorrectos");
    }
    this.throttle.noteSuccess(username);
    const user: User = { id: row.id, name: row.name, role: row.role };
    const secure = info.secure ? "; Secure" : "";
    return Response.json(user, {
      headers: {
        "set-cookie": `${SESSION_COOKIE}=${this.openSession(user)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure}`,
      },
    });
  }

  private openSession(user: User): string {
    const token = randomToken();
    this.db.tx(() => {
      this.db.run("INSERT INTO sessions(token,user_id,created_at) VALUES(?,?,?)", token, user.id, nowS());
      audit(this.db, user.id, "ingreso", null, "");
    });
    return token;
  }

  private logout(req: Request): Response {
    const token = tokenFrom(req);
    if (token) this.db.run("DELETE FROM sessions WHERE token=?", token);
    return Response.json({ ok: true }, { headers: { "set-cookie": `${SESSION_COOKIE}=; Path=/; Max-Age=0` } });
  }

  // ---------- richieste ----------

  /** Una richiesta /api/*: ogni errore previsto diventa una risposta JSON con il suo codice. */
  async handle(req: Request, info: ReqInfo): Promise<Response> {
    try {
      return await this.dispatch(req, info);
    } catch (e) {
      if (e instanceof HttpError) return errorResponse(e.status, e.message);
      console.error(e);
      return errorResponse(500, "Error interno");
    }
  }

  private async dispatch(req: Request, info: ReqInfo): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api/, "");
    const isPost = req.method === "POST";
    const body = isPost ? parseBody(await req.text(), url.pathname) : {};

    if (isPost && path === "/login") return this.login(body, info);
    if (isPost && path === "/logout") return this.logout(req);
    if (req.method === "GET" && path === "/brand") return Response.json(brand(this.db, this.demo));
    if (req.method === "GET" && path === "/logo") return logoImage(this.db);

    const features = this.features();
    const route = this.activeRoute(req.method, path, features);
    const token = tokenFrom(req);
    const user = token ? this.userFrom(token) : null;
    if (!user || !token) throw new HttpError(401, "Sesión vencida: ingresa de nuevo");

    const result = await route.handler({
      db: this.db, user, token, features, demo: this.demo, body, params: route.params, query: url.searchParams,
      tx: (fn) => this.db.tx(fn),
      key: () => this.key(),
      secrets: {
        decolecta: this.env.DECOLECTA_TOKEN,
        nubefact: {
          NUBEFACT_TEST_URL: this.env.NUBEFACT_TEST_URL,
          NUBEFACT_TEST_TOKEN: this.env.NUBEFACT_TEST_TOKEN,
          NUBEFACT_TEST_BOLETA: this.env.NUBEFACT_TEST_BOLETA,
        },
      },
    });
    return result instanceof Response ? result : Response.json(result);
  }

  /** La rotta richiesta, se esiste e il suo modulo è attivo. */
  private activeRoute(method: string, path: string, features: Features): RouteMatch {
    const route = findRoute(method, path);
    if (!route) throw new HttpError(404, "No encontrado");
    if (route.module && !features[route.module]) {
      throw new HttpError(404, `Módulo ${MODULE_NAME[route.module]} desactivado en esta instalación`);
    }
    return route;
  }
}
