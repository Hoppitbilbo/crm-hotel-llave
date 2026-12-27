// AES-256-GCM per i dati sensibili (registro ospiti, password streaming) e hash delle password (scrypt).
// Formato dei dati cifrati: base64(nonce 12 byte ‖ testo cifrato + tag), uguale alla versione Rust.
// La chiave vive fuori dal database: variabile LLAVE_KEY (64 caratteri esadecimali) nel file .env.

import { randomBytes, scrypt, timingSafeEqual, type webcrypto } from "node:crypto";
import { HttpError } from "./errors.ts";

export type CryptoKey = webcrypto.CryptoKey;

/** Lunghezza del nonce AES-GCM, in testa a ogni dato cifrato. */
const NONCE_BYTES = 12;
const SESSION_TOKEN_BYTES = 24;

export async function importKey(hexKey: string | undefined): Promise<CryptoKey> {
  const digits = (hexKey ?? "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(digits)) {
    throw new HttpError(500, "Falta la clave de cifrado LLAVE_KEY (64 caracteres hex) en el archivo .env del servidor");
  }
  return crypto.subtle.importKey("raw", Buffer.from(digits, "hex"), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(key: CryptoKey, plain: string): Promise<string> {
  const iv = randomBytes(NONCE_BYTES);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, Buffer.from(plain, "utf8"));
  return Buffer.concat([iv, Buffer.from(encrypted)]).toString("base64");
}

/** null se il dato è rovinato o cifrato con un'altra chiave. */
export async function decrypt(key: CryptoKey, data: string): Promise<string | null> {
  try {
    const raw = Buffer.from(data, "base64");
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, NONCE_BYTES) }, key, raw.subarray(NONCE_BYTES));
    return Buffer.from(plain).toString("utf8");
  } catch {
    return null;
  }
}

// ---------- password: scrypt con salt casuale, formato "scrypt$N$salt$hash" ----------
const SCRYPT_COST = 16384;
const MIN_SCRYPT_COST = 1024;
const HASH_BYTES = 32;
const SALT_BYTES = 16;

const derive = (password: string, salt: Buffer, cost: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, HASH_BYTES, { N: cost, r: 8, p: 1 }, (error, hash) => (error ? reject(error) : resolve(hash))));

const formatHash = (salt: Buffer, hash: Buffer) => ["scrypt", SCRYPT_COST, salt.toString("base64"), hash.toString("base64")].join("$");

export const MIN_PASSWORD = 8;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  return formatHash(salt, await derive(password, salt, SCRYPT_COST));
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, cost, salt, hash] = stored.split("$");
  if (algorithm !== "scrypt" || !salt || !hash || !(Number(cost) >= MIN_SCRYPT_COST)) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), Number(cost));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Hash che non corrisponde a nessuna password: se l'utente non esiste si spende lo stesso tempo. */
export const DUMMY_HASH = formatHash(Buffer.alloc(SALT_BYTES), Buffer.alloc(HASH_BYTES));

export const randomToken = (): string => randomBytes(SESSION_TOKEN_BYTES).toString("hex");
