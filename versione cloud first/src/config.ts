// Configurazione: file .env accanto a package.json, poi variabili d'ambiente (che hanno la precedenza).

import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Cartella del progetto: sia da src/ sia da dist/ è quella superiore. */
export const ROOT_DIR = resolve(fileURLToPath(new URL("..", import.meta.url)));
try { process.loadEnvFile(join(ROOT_DIR, ".env")); } catch { /* nessun .env: solo variabili d'ambiente */ }

const { env } = process;
export const PORT = Number(env.PORT ?? 3000);
export const HOST = env.LLAVE_HOST ?? "0.0.0.0";
export const DATA_DIR = resolve(ROOT_DIR, env.LLAVE_DATA_DIR ?? "data");
export const PUBLIC_DIR = join(ROOT_DIR, "public");
export const TRUST_PROXY = env.LLAVE_TRUST_PROXY === "1";
export const BACKUPS_TO_KEEP = Math.max(1, Number(env.LLAVE_BACKUPS ?? 7));
