// Primo avvio su un database vuoto: con LLAVE_DEMO=1 utenti e turni di prova,
// altrimenti un solo amministratore da LLAVE_ADMIN_USER / LLAVE_ADMIN_PASSWORD.

import { type CryptoKey, MIN_PASSWORD, encrypt, hashPassword } from "./crypto.ts";
import type { Features } from "./ctx.ts";
import { DEMO_GUESTS, DEMO_USERS, type DemoSecrets, seedDemo } from "./demo.ts";
import { type SeedUser, seed } from "./seed.ts";
import { type Db, setSetting } from "./sql.ts";

export type InstallEnv = {
  LLAVE_DEMO?: string;
  /** solo alla prima installazione (senza demo): primo amministratore */
  LLAVE_ADMIN_USER?: string;
  LLAVE_ADMIN_PASSWORD?: string;
};

export const isEmpty = (db: Db) => db.val("SELECT COUNT(*) FROM users") === 0;

const demoUsers = (): Promise<SeedUser[]> =>
  Promise.all(DEMO_USERS.map(async ({ password, ...user }) => ({ ...user, passHash: await hashPassword(password) })));

async function firstAdmin(env: InstallEnv): Promise<SeedUser> {
  const password = env.LLAVE_ADMIN_PASSWORD ?? "";
  if (password.length < MIN_PASSWORD) {
    throw new Error(`Primera instalación: define LLAVE_ADMIN_PASSWORD (mínimo ${MIN_PASSWORD} caracteres) en el archivo .env`);
  }
  const username = (env.LLAVE_ADMIN_USER ?? "admin").trim().toLowerCase();
  return { name: "Administrador", username, role: "admin", passHash: await hashPassword(password) };
}

const demoSecrets = async (key: CryptoKey): Promise<DemoSecrets> => ({
  guests: await encrypt(key, DEMO_GUESTS),
  streaming: await Promise.all([1, 2, 3].map(() => encrypt(key, "clave-demo"))),
});

/** Riempie il database vuoto e restituisce il messaggio per il log. Hash e cifratura sono asincroni: si
 *  calcolano prima, così la transazione resta sincrona. */
export async function install(db: Db, env: InstallEnv, features: Features, key: CryptoKey): Promise<string> {
  const demo = env.LLAVE_DEMO === "1";
  const users = demo ? await demoUsers() : [await firstAdmin(env)];
  const secrets = demo ? await demoSecrets(key) : null;
  db.tx(() => {
    if (!isEmpty(db)) return;
    seed(db, users);
    if (secrets) seedDemo(db, secrets, features);
    // il PSE è ancora simulato: un hotel vero parte senza SUNAT, qualunque sia LLAVE_SUNAT, per non dare
    // ai clienti boletas che SUNAT non riceve mai
    else setSetting(db, "modulo_sunat", "0");
  });
  return demo ? "Base nueva con datos de prueba" : `Base nueva: entra con el usuario «${users[0].username}»`;
}
