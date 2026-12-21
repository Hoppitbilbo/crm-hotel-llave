// AES-256-GCM per i dati sensibili (registro ospiti, password streaming) e hash delle password (scrypt).
// Formato dei dati cifrati: base64(nonce 12 byte ‖ testo cifrato + tag), uguale alla versione Rust.
// La chiave vive fuori dal database: variabile LLAVE_KEY (64 caratteri esadecimali) nel file .env.

import { randomBytes, scrypt, timingSafeEqual, type webcrypto } from "node:crypto";
import { HttpError } from "./util";

export type CryptoKey = webcrypto.CryptoKey;

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function importKey(hexKey: string | undefined): Promise<CryptoKey> {
  const h = (hexKey ?? "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(h)) {
    throw new HttpError(500, "Falta la clave de cifrado LLAVE_KEY (64 caracteres hex) en el archivo .env del servidor");
  }
  const raw = Uint8Array.from(h.match(/../g)!.map((x) => Number.parseInt(x, 16)));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(key: CryptoKey, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plain)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64(out);
}

export async function decrypt(key: CryptoKey, data: string): Promise<string | null> {
  try {
    const raw = unb64(data);
    if (raw.length < 13) return null;
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, key, raw.slice(12));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

// ---------- password: scrypt con salt casuale, formato "scrypt$N$salt$hash" ----------
const N = 16384;
const scryptP = (pw: string, salt: Buffer, n: number) =>
  new Promise<Buffer>((ok, ko) =>
    scrypt(pw.normalize("NFKC"), salt, 32, { N: n, r: 8, p: 1 }, (e, k) => (e ? ko(e) : ok(k))));

export const MIN_PASSWORD = 8;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const k = await scryptP(pw, salt, N);
  return ["scrypt", N, salt.toString("base64"), k.toString("base64")].join("$");
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash || !(Number(n) >= 1024)) return false;
  const want = Buffer.from(hash, "base64");
  const got = await scryptP(pw, Buffer.from(salt, "base64"), Number(n));
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Hash che non corrisponde a nessuna password: se l'utente non esiste si spende lo stesso tempo. */
export const DUMMY_HASH = ["scrypt", N, Buffer.alloc(16).toString("base64"), Buffer.alloc(32).toString("base64")].join("$");

export function randomToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(24)).buffer as ArrayBuffer);
}
