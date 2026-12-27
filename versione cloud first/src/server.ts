// Server Node per Llave (Hostinger VPS o hosting Node.js): un processo, un file SQLite, nessuna dipendenza esterna.
// Serve le pagine da ./public e le API /api/*, e lancia i lavori periodici.

import { mkdirSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { loadAssets, serveAsset } from "./assets.ts";
import { backup } from "./backup.ts";
import { BACKUPS_TO_KEEP, DATA_DIR, HOST, PORT, PUBLIC_DIR, TRUST_PROXY } from "./config.ts";
import { Hotel, bodyLimit, type ReqInfo } from "./hotel.ts";
import { SECURITY_HEADERS, brotli, pickEncoding } from "./http.ts";
import { Db } from "./sql.ts";
import { DAY, MIN } from "./time.ts";

const SUNAT_QUEUE_INTERVAL = 4000;
const MIN_COMPRESSED_BYTES = 1024;

mkdirSync(DATA_DIR, { recursive: true });
const sqlite = new DatabaseSync(join(DATA_DIR, "llave.db"));
sqlite.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`);
const db = new Db(sqlite);
const hotel = new Hotel(db, process.env);
const assets = loadAssets(PUBLIC_DIR);

// ---------- API ----------

/** Dietro un proxy fidato, IP e protocollo del cliente stanno nelle intestazioni x-forwarded-*. */
function clientInfo(req: IncomingMessage): ReqInfo {
  const forwarded = (name: string) => (TRUST_PROXY ? String(req.headers[name] ?? "") : "");
  const ip = forwarded("x-forwarded-for").split(",")[0].trim();
  return {
    ip: ip || req.socket.remoteAddress || "local",
    secure: forwarded("x-forwarded-proto") === "https" || "encrypted" in req.socket,
  };
}

/** Corpo della richiesta, o null se supera il limite della rotta. */
async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const limit = bodyLimit((req.url ?? "").split("?")[0]);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function toRequest(req: IncomingMessage, body: Buffer | undefined): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value != null) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return new Request(`http://${req.headers.host ?? "localhost"}${req.url}`, { method: req.method, headers, body });
}

const sendError = (res: ServerResponse, status: number, error: string) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error }));

async function sendResponse(req: IncomingMessage, res: ServerResponse, response: Response) {
  const headers: Record<string, string> = { ...SECURITY_HEADERS, "cache-control": "no-store" };
  response.headers.forEach((value, name) => { headers[name] = value; });
  let data = Buffer.from(await response.arrayBuffer());
  // JSON del tablero e degli elenchi, CSV esportati: compressi (5–10 volte più piccoli sui dati mobili).
  // Gli .xlsx no: sono già uno zip.
  const encoding = pickEncoding(req);
  if (encoding && data.length > MIN_COMPRESSED_BYTES && /json|text\/csv/.test(headers["content-type"] ?? "")) {
    data = encoding === "br" ? brotli(data, 4) : gzipSync(data, { level: 6 });
    headers["content-encoding"] = encoding;
    headers.vary = "accept-encoding";
  }
  headers["content-length"] = String(data.length);
  res.writeHead(response.status, headers).end(data);
}

async function serveApi(req: IncomingMessage, res: ServerResponse) {
  let body: Buffer | undefined;
  if (req.method === "POST") {
    const received = await readBody(req);
    if (received == null) {
      sendError(res, 413, "Datos demasiado grandes");
      req.destroy();
      return;
    }
    body = received;
  }
  await sendResponse(req, res, await hotel.handle(toRequest(req, body), clientInfo(req)));
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const path = (req.url ?? "/").split("?")[0];
  if (path.startsWith("/api/")) return serveApi(req, res);
  if (path === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain" }).end("ok");
    return;
  }
  const asset = req.method === "GET" || req.method === "HEAD" ? assets.get(path) : undefined;
  if (asset) return serveAsset(req, res, asset);
  res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" }).end("No encontrado");
}

const server = createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch (e) {
    console.error(e);
    if (res.headersSent) res.end();
    else sendError(res, 500, "Error interno");
  }
});

// ---------- lavori periodici ----------

async function dailyMaintenance() {
  try {
    const { photos } = hotel.maintain();
    const file = await backup(db, join(DATA_DIR, "backups"), BACKUPS_TO_KEEP);
    console.log(`Mantenimiento: ${photos} fotos antiguas borradas · copia ${file}`);
  } catch (e) {
    console.error("Mantenimiento fallido:", e);
  }
}

function sendSunatQueue() {
  try { hotel.tickPse(); } catch (e) { console.error("Cola SUNAT:", e); }
}

// ---------- avvio e arresto ----------

try {
  console.log(await hotel.init());
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
setInterval(sendSunatQueue, SUNAT_QUEUE_INTERVAL);
setTimeout(dailyMaintenance, MIN);
setInterval(dailyMaintenance, DAY);

server.listen(PORT, HOST, () => console.log(`Llave escuchando en http://${HOST}:${PORT} · datos en ${DATA_DIR}`));

function stop() {
  server.close();
  try { sqlite.close(); } catch { /* già chiuso */ }
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
