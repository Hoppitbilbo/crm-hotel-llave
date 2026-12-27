// Contesto di una richiesta API e controlli di ruolo.

import { type CryptoKey, verifyPassword } from "./crypto.ts";
import { forbidden } from "./errors.ts";
import type { SandboxEnv } from "./nubefact.ts";
import type { Json } from "./input.ts";
import type { Db } from "./sql.ts";

export type User = { id: number; name: string; role: string };

/** Moduli attivi (Configuración; valore iniziale dal file .env). Valgono per le scritture nuove: i dati già salvati restano leggibili. */
export type Features = {
  /** comprobantes elettronici (serie, IGV, coda PSE, note di credito) */
  sunat: boolean;
  /** nome del cliente dal DNI tramite Decolecta */
  reniec: boolean;
};
export type Module = keyof Features;

function parseFlag(name: string, value: string | undefined, byDefault: boolean): boolean {
  switch (value?.trim() ?? "") {
    case "": return byDefault;
    case "1": return true;
    case "0": return false;
    default: throw new Error(`${name} debe ser 0 o 1 (ahora: «${value}»)`);
  }
}

export type EnvModules = { LLAVE_SUNAT?: string; LLAVE_RENIEC?: string; DECOLECTA_TOKEN?: string };

/** Legge LLAVE_SUNAT (predefinito 1) e LLAVE_RENIEC (predefinito 0). Un valore diverso da 0/1 ferma l'avvio. */
export function parseFeatures(env: EnvModules): Features {
  const features = {
    sunat: parseFlag("LLAVE_SUNAT", env.LLAVE_SUNAT, true),
    reniec: parseFlag("LLAVE_RENIEC", env.LLAVE_RENIEC, false),
  };
  if (features.reniec && !env.DECOLECTA_TOKEN?.trim()) {
    throw new Error("LLAVE_RENIEC=1 necesita DECOLECTA_TOKEN en el archivo .env (o pon LLAVE_RENIEC=0)");
  }
  return features;
}

export interface Ctx {
  db: Db;
  user: User;
  /** token della sessione corrente */
  token: string;
  features: Features;
  /** installazione di prova (LLAVE_DEMO=1) */
  demo: boolean;
  body: Json;
  /** id numerici del percorso, nell'ordine (es. /rooms/{id}/checkin → [id]) */
  params: number[];
  query: URLSearchParams;
  /** Esegue fn in una transazione SQLite: o tutto o niente. fn deve essere sincrona. */
  tx<T>(fn: () => T): T;
  key(): Promise<CryptoKey>;
  /** credenciales de servicios externos, solo del lado del servidor */
  secrets: { decolecta?: string; nubefact?: SandboxEnv };
}

export function requireRole(user: User, ...roles: string[]) {
  if (!roles.includes(user.role)) throw forbidden("Tu usuario no tiene permiso para esta acción");
}
export const isAdmin = (user: User) => user.role === "admin";

/** Password scritta ma di nessun amministratore: non è l'id di nessun utente. */
const NO_ADMIN = 0;

/** Le azioni sensibili (condonare, annullare, sbloccare) chiedono la password di un amministratore.
 *  La verifica (scrypt) è asincrona: si fa prima della transazione e restituisce l'id dell'amministratore;
 *  dentro la transazione checkAdminPin conferma che è ancora un amministratore attivo. */
export async function adminApproval(db: Db, password: unknown): Promise<number | null> {
  if (typeof password !== "string" || password === "") return null;
  const admins = db.all<{ id: number; pass_hash: string }>("SELECT id,pass_hash FROM users WHERE role='admin' AND active=1");
  for (const admin of admins) if (await verifyPassword(password, admin.pass_hash)) return admin.id;
  return NO_ADMIN;
}
export function checkAdminPin(db: Db, approval: number | null): number {
  if (approval == null) throw forbidden("Se necesita la contraseña de un administrador");
  const id = db.val<number | null>("SELECT id FROM users WHERE id=? AND role='admin' AND active=1", approval);
  if (id == null) throw forbidden("Contraseña de administrador incorrecta");
  return id;
}
