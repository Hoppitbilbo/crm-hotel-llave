// Solo per la demo Docker. La chiave resta nel volume insieme ai dati fittizi.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.LLAVE_DATA_DIR;
const key = join(dir, "llave.key");
if (!existsSync(key)) {
  if (existsSync(join(dir, "llave.db"))) throw new Error("Database demo presente ma manca llave.key");
  writeFileSync(key, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
}
process.env.LLAVE_KEY = readFileSync(key, "utf8").trim();
await import("./dist/server.mjs");
