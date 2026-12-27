// Copia di sicurezza giornaliera del database.

import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type { Db } from "./sql.ts";

const BACKUP_FILE = /^llave-\d{4}-\d{2}-\d{2}\.db\.gz$/;

function deleteOldBackups(dir: string, keep: number) {
  const backups = readdirSync(dir).filter((name) => BACKUP_FILE.test(name)).sort();
  for (const name of backups.slice(0, Math.max(0, backups.length - keep))) unlinkSync(join(dir, name));
}

/** Copia coerente (VACUUM INTO), compressa con gzip; restano le ultime `keep`. Restituisce il file creato. */
export async function backup(db: Db, dir: string, keep: number): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const copy = join(dir, `llave-${day}.tmp.db`);
  const compressed = join(dir, `llave-${day}.db.gz`);
  if (existsSync(copy)) unlinkSync(copy);
  db.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
  await pipeline(createReadStream(copy), createGzip({ level: 9 }), createWriteStream(compressed));
  unlinkSync(copy);
  deleteOldBackups(dir, keep);
  return compressed;
}
