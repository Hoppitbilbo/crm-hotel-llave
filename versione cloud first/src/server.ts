// Server Node per Llave (Hostinger VPS o hosting Node.js): un processo, un file SQLite, nessuna dipendenza esterna.
// Serve le pagine da ./public (già compresse in memoria all'avvio) e le API /api/*.

import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zc, createGzip, gzipSync } from "node:zlib";
import { createHash, randomBytes } from "node:crypto";
import { Hotel, MAX_BODY } from "./hotel";
import { Db } from "./util";

// ---------- configurazione (file .env accanto a package.json, poi variabili d'ambiente) ----------
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
try { process.loadEnvFile(join(ROOT, ".env")); } catch { /* nessun .env: solo variabili d'ambiente */ }
const env = process.env;
const PORT = Number(env.PORT ?? 3000);
const HOST = env.LLAVE_HOST ?? "0.0.0.0";
const DATA = resolve(ROOT, env.LLAVE_DATA_DIR ?? "data");
const TRUST_PROXY = env.LLAVE_TRUST_PROXY === "1";
const KEEP_BACKUPS = Math.max(1, Number(env.LLAVE_BACKUPS ?? 7));

// ---------- database ----------
mkdirSync(join(DATA, "backups"), { recursive: true });
/** Chiave di cifratura: LLAVE_KEY, oppure il file llave.key creato alla prima installazione.
 *  Con un database già esistente non se ne crea mai una nuova: i dati cifrati diventerebbero illeggibili. */
function fileKey(): string | undefined {
  if (env.LLAVE_KEY?.trim()) return undefined;
  const file = join(DATA, "llave.key");
  if (!existsSync(file)) {
    if (existsSync(join(DATA, "llave.db"))) return undefined;
    writeFileSync(file, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
  }
  return readFileSync(file, "utf8").trim();
}
const KEY = fileKey();
const sqlite = new DatabaseSync(join(DATA, "llave.db"));
sqlite.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`);
const db = new Db(sqlite);
const hotel = new Hotel(db, KEY ? { ...env, LLAVE_KEY: KEY } : env, KEY);

// ---------- file statici: letti e compressi una volta sola ----------
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json", ".png": "image/png",
};
const COMPRESSIBLE = new Set([".html", ".css", ".js", ".svg", ".webmanifest"]);
type Asset = { type: string; raw: Buffer; br?: Buffer; gz?: Buffer; etag: string };
const ASSETS = new Map<string, Asset>();

function loadAssets(dir: string, prefix = "") {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { loadAssets(full, `${prefix}/${name}`); continue; }
    const ext = extname(name);
    if (!TYPES[ext]) continue;
    const raw = readFileSync(full);
    const a: Asset = { type: TYPES[ext], raw, etag: `"${createHash("sha1").update(raw).digest("base64url").slice(0, 16)}"` };
    if (COMPRESSIBLE.has(ext)) {
      a.br = brotliCompressSync(raw, { params: { [zc.BROTLI_PARAM_QUALITY]: 11 } });
      a.gz = gzipSync(raw, { level: 9 });
    }
    const path = `${prefix}/${name}`;
    ASSETS.set(path, a);
    if (ext === ".html") ASSETS.set(path === "/index.html" ? "/" : path.slice(0, -5), a); // /recepcion → recepcion.html
  }
}
loadAssets(join(ROOT, "public"));

const SECURITY = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
};

/** brotli se il browser lo accetta, poi gzip, altrimenti niente. */
const pickEncoding = (req: IncomingMessage) => {
  const ae = String(req.headers["accept-encoding"] ?? "");
  return /\bbr\b/.test(ae) ? "br" : /\bgzip\b/.test(ae) ? "gzip" : null;
};

function serveAsset(req: IncomingMessage, res: ServerResponse, a: Asset) {
  const headers: Record<string, string> = {
    ...SECURITY, "content-type": a.type, etag: a.etag, vary: "accept-encoding",
    // nomi dei file senza hash: il browser riusa la copia ma chiede sempre se è cambiata (risposta 304, pochi byte)
    "cache-control": a.type.startsWith("font/") ? "public, max-age=31536000, immutable" : "no-cache",
  };
  if (req.headers["if-none-match"] === a.etag) { res.writeHead(304, headers).end(); return; }
  const enc = pickEncoding(req);
  let body = a.raw;
  if (enc === "br" && a.br) { body = a.br; headers["content-encoding"] = "br"; }
  else if (enc && a.gz) { body = a.gz; headers["content-encoding"] = "gzip"; }
  headers["content-length"] = String(body.length);
  res.writeHead(200, headers).end(req.method === "HEAD" ? undefined : body);
}

// ---------- API ----------
function clientInfo(req: IncomingMessage) {
  const fwd = TRUST_PROXY ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
  const proto = TRUST_PROXY ? String(req.headers["x-forwarded-proto"] ?? "") : "";
  return { ip: fwd || req.socket.remoteAddress || "local", secure: proto === "https" || "encrypted" in req.socket };
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function serveApi(req: IncomingMessage, res: ServerResponse) {
  let body: Buffer | undefined;
  if (req.method === "POST") {
    const b = await readBody(req);
    if (b == null) {
      res.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ error: "Datos demasiado grandes" }));
      req.destroy();
      return;
    }
    body = b;
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url}`, { method: req.method, headers, body });
  const out = await hotel.handle(request, clientInfo(req));

  const h: Record<string, string> = { ...SECURITY, "cache-control": "no-store" };
  out.headers.forEach((v, k) => { h[k] = v; });
  let data = Buffer.from(await out.arrayBuffer());
  if (out.headers.get("cache-control")) h["cache-control"] = out.headers.get("cache-control")!;
  // JSON del tablero e degli elenchi, CSV esportati: compressi (5–10 volte più piccoli sui dati mobili).
  // Gli .xlsx no: sono già uno zip.
  const enc = pickEncoding(req);
  if (enc && data.length > 1024 && /json|text\/csv/.test(h["content-type"] ?? "")) {
    data = enc === "br" ? brotliCompressSync(data, { params: { [zc.BROTLI_PARAM_QUALITY]: 4 } }) : gzipSync(data, { level: 6 });
    h["content-encoding"] = enc;
    h.vary = "accept-encoding";
  }
  h["content-length"] = String(data.length);
  res.writeHead(out.status, h).end(data);
}

const server = createServer(async (req, res) => {
  try {
    const path = (req.url ?? "/").split("?")[0];
    if (path.startsWith("/api/")) return await serveApi(req, res);
    if (path === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (path === "/tls-check") {
      const id = hotel.tlsCheck(new URLSearchParams((req.url ?? "").split("?")[1]).get("domain"));
      res.writeHead(id ? 200 : 404, { ...SECURITY, "content-type": "text/plain", "cache-control": "no-store" }).end(id ?? "");
      return;
    }
    if (TRUST_PROXY && req.headers["x-forwarded-proto"] === "http" && req.method === "GET" && req.headers.host === hotel.httpsDomain()) {
      res.writeHead(302, { location: `https://${req.headers.host}${req.url}`, "cache-control": "no-store" }).end();
      return;
    }
    const a = (req.method === "GET" || req.method === "HEAD") && ASSETS.get(path);
    if (a) return serveAsset(req, res, a);
    res.writeHead(404, { ...SECURITY, "content-type": "text/plain; charset=utf-8" }).end("No encontrado");
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "Error interno" }));
    else res.end();
  }
});

// ---------- lavori periodici ----------
/** Copia coerente del database (VACUUM INTO), compressa con gzip; restano le ultime KEEP_BACKUPS. */
async function backup() {
  const day = new Date().toISOString().slice(0, 10);
  const dir = join(DATA, "backups");
  const tmp = join(dir, `llave-${day}.tmp.db`);
  const out = join(dir, `llave-${day}.db.gz`);
  if (existsSync(tmp)) unlinkSync(tmp);
  db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
  await pipeline(createReadStream(tmp), createGzip({ level: 9 }), createWriteStream(out));
  unlinkSync(tmp);
  const all = readdirSync(dir).filter((f) => /^llave-\d{4}-\d{2}-\d{2}\.db\.gz$/.test(f)).sort();
  for (const f of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) unlinkSync(join(dir, f));
  return out;
}

async function daily() {
  try {
    const { photos } = hotel.maintain();
    const file = await backup();
    console.log(`Mantenimiento: ${photos} fotos antiguas borradas · copia ${file}`);
  } catch (e) {
    console.error("Mantenimiento fallido:", e);
  }
}

// ---------- avvio ----------
try {
  console.log(await hotel.init());
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
setInterval(() => { try { hotel.tickPse(); } catch (e) { console.error("Cola SUNAT:", e); } }, 4000);
setInterval(() => { hotel.tickPush().catch((e) => console.error("Avisos:", e)); }, 60_000);
setTimeout(daily, 60_000);
setInterval(daily, 24 * 3600_000);

server.listen(PORT, HOST, () => console.log(`Llave escuchando en http://${HOST}:${PORT} · datos en ${DATA}`));

const stop = () => {
  server.close();
  try { sqlite.close(); } catch { /* già chiuso */ }
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
