// File statici: letti e compressi una volta sola all'avvio, poi serviti dalla memoria.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { SECURITY_HEADERS, brotli, pickEncoding } from "./http.ts";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json", ".png": "image/png",
};
const COMPRESSIBLE = new Set([".html", ".css", ".js", ".svg", ".webmanifest"]);

export type Asset = { type: string; raw: Buffer; br?: Buffer; gzip?: Buffer; etag: string };

function readAsset(file: string, extension: string): Asset {
  const raw = readFileSync(file);
  const asset: Asset = {
    type: CONTENT_TYPES[extension], raw,
    etag: `"${createHash("sha1").update(raw).digest("base64url").slice(0, 16)}"`,
  };
  if (COMPRESSIBLE.has(extension)) {
    asset.br = brotli(raw, 11);
    asset.gzip = gzipSync(raw, { level: 9 });
  }
  return asset;
}

/** Percorso senza estensione per le pagine: /index.html → /, /recepcion.html → /recepcion. */
const pagePath = (path: string) => (path === "/index.html" ? "/" : path.slice(0, -".html".length));

/** Mappa percorso → file per tutta la cartella, sottocartelle comprese. */
export function loadAssets(dir: string, prefix = "", assets = new Map<string, Asset>()): Map<string, Asset> {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    const path = `${prefix}/${name}`;
    if (statSync(file).isDirectory()) { loadAssets(file, path, assets); continue; }
    const extension = extname(name);
    if (!CONTENT_TYPES[extension]) continue;
    const asset = readAsset(file, extension);
    assets.set(path, asset);
    if (extension === ".html") assets.set(pagePath(path), asset);
  }
  return assets;
}

export function serveAsset(req: IncomingMessage, res: ServerResponse, asset: Asset) {
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS, "content-type": asset.type, etag: asset.etag, vary: "accept-encoding",
    // nomi dei file senza hash: il browser riusa la copia ma chiede sempre se è cambiata (risposta 304, pochi byte)
    "cache-control": asset.type.startsWith("font/") ? "public, max-age=31536000, immutable" : "no-cache",
  };
  if (req.headers["if-none-match"] === asset.etag) { res.writeHead(304, headers).end(); return; }
  const encoding = pickEncoding(req);
  let body = asset.raw;
  if (encoding === "br" && asset.br) { body = asset.br; headers["content-encoding"] = "br"; }
  else if (encoding && asset.gzip) { body = asset.gzip; headers["content-encoding"] = "gzip"; }
  headers["content-length"] = String(body.length);
  res.writeHead(200, headers).end(req.method === "HEAD" ? undefined : body);
}
