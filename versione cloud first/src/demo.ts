// Dati demo (LLAVE_DEMO=1): cassa aperta, turni in corso e avvisi visibili sul tablero.

import { recordPayment } from "./billing.ts";
import type { Features } from "./ctx.ts";
import { seedHistory } from "./demo-history.ts";
import type { RoomState } from "./room-state.ts";
import type { Db } from "./sql.ts";
import { ANON, lodgingLine } from "./sunat.ts";
import { MIN, addDays, todayPe, ts } from "./time.ts";

/** Utenti di prova. L'ordine dà gli id usati dai dati demo (vedi DEMO_USER_ID). */
export const DEMO_USERS = [
  { name: "Rosa", username: "rosa", role: "admin", password: "rosa1234" },
  { name: "Carla", username: "carla", role: "recepcion", password: "carla1234" },
  { name: "Doris", username: "doris", role: "limpieza", password: "doris1234" },
  { name: "Juana", username: "juana", role: "limpieza", password: "juana1234" },
];
export const DEMO_USER_ID = { rosa: 1, carla: 2, doris: 3, juana: 4 };
const { carla, doris } = DEMO_USER_ID;

export const DEMO_GUESTS = `[{"name":"Huésped de prueba","doc_type":"DNI","doc":"00000000","birthdate":"1990-01-01","nationality":"PE"}]`;

/** Valori già cifrati: registro ospiti e una password per ogni account streaming. */
export type DemoSecrets = { guests: string; streaming: string[] };

const HISTORY_DAYS = 60;
const SIMPLE = 1, JACUZZI = 2, CABINA = 4;

export function seedDemo(db: Db, secrets: DemoSecrets, features: Features) {
  const now = Date.now();
  const minutesAgo = (minutes: number) => ts(now - minutes * MIN);
  const roomId = (number: string) => db.val<number>("SELECT id FROM rooms WHERE number=?", number);
  const tariff = (typeId: number, name: string) =>
    db.one<{ id: number; name: string; minutes: number; price_cents: number }>(
      "SELECT id, name, minutes, price_cents FROM tariffs WHERE type_id=? AND name=?", typeId, name)!;
  const setState = (id: number, state: RoomState, since: string) => db.run("UPDATE rooms SET state=?, state_since=? WHERE id=?", state, since, id);

  function openStay(number: string, typeId: number, tariffName: string, startedMinutesAgo: number, payMode: string, shift: number) {
    const id = roomId(number);
    const { minutes, price_cents, ...tf } = tariff(typeId, tariffName);
    const startedAt = minutesAgo(startedMinutesAgo);
    const stayId = db.insert(
      `INSERT INTO stays(room_id,tariff_id,started_at,due_at,base_cents,pay_mode,guests_enc,guests_count,user_id)
       VALUES(?,?,?,?,?,?,?,1,?)`,
      id, tf.id, startedAt, minutesAgo(startedMinutesAgo - minutes), price_cents, payMode, secrets.guests, carla);
    setState(id, "ocupada", startedAt);
    if (payMode === "adelantado") {
      recordPayment(db, features, {
        userId: carla, shift, method: "efectivo", lines: [lodgingLine(tf.name, price_cents)], stayId, customer: ANON, externalRef: null,
      }, startedAt);
    }
    return stayId;
  }

  function closedStay(room: number, typeId: number, times: { started: number; due: number; ended: number }) {
    const { id, price_cents } = tariff(typeId, "3 horas");
    return db.insert(
      `INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,status,pay_mode,guests_count,user_id)
       VALUES(?,?,?,?,?,?,'cerrada','al_salir',1,?)`,
      room, id, minutesAgo(times.started), minutesAgo(times.due), minutesAgo(times.ended), price_cents, carla);
  }

  const shift = db.insert("INSERT INTO cash_shifts(user_id,opened_at,opening_cents) VALUES(?,?,10000)", carla, minutesAgo(300));

  openStay("101", SIMPLE, "3 horas", 140, "adelantado", shift);
  openStay("201", JACUZZI, "3 horas", 174, "adelantado", shift);
  const stay203 = openStay("203", JACUZZI, "3 horas", 205, "al_salir", shift);
  openStay("104", SIMPLE, "6 horas", 60, "al_salir", shift);
  openStay("C1", CABINA, "Masaje 60 min", 20, "adelantado", shift);

  // consumo addebitato alla 203: due birre
  const beer = db.one<{ id: number; price_cents: number }>("SELECT id, price_cents FROM products WHERE name='Cerveza lata'")!;
  db.run("INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,?,2,?,'cargo',?,?)",
    stay203, beer.id, beer.price_cents, minutesAgo(90), carla);
  db.run("UPDATE products SET stock=stock-2 WHERE id=?", beer.id);

  // 102 finita 12 min fa → da pulire
  const room102 = roomId("102");
  closedStay(room102, SIMPLE, { started: 200, due: 20, ended: 12 });
  setState(room102, "por_limpiar", minutesAgo(12));

  // 202 in pulizia da 24 min (più del normale)
  const room202 = roomId("202");
  const stay202 = closedStay(room202, JACUZZI, { started: 230, due: 50, ended: 30 });
  db.run("INSERT INTO cleanings(room_id,stay_id,user_id,started_at) VALUES(?,?,?,?)", room202, stay202, doris, minutesAgo(24));
  setState(room202, "limpiando", minutesAgo(24));

  // 205 bloccata per danno
  const room205 = roomId("205");
  const damage = "Lámpara de techo rota";
  setState(room205, "bloqueada", minutesAgo(180));
  db.run("UPDATE rooms SET note=? WHERE id=?", damage, room205);
  db.run("INSERT INTO incidents(room_id,kind,note,created_at,user_id) VALUES(?,'dano',?,?,?)", room205, damage, minutesAgo(180), doris);

  seedStreaming(db, secrets.streaming, roomId);
  seedHistory(db, features, HISTORY_DAYS, DEMO_USER_ID);
  seedMenu(db);
}

/** Due ristoranti vicini: gli anticuchos li fanno entrambi, a costi diversi. Telefoni inventati. */
export function seedMenu(db: Db) {
  const [rosita, chifa] = [["Anticuchos Doña Rosita", "51900000001"], ["Chifa Los Olivos", "51900000002"]]
    .map(([name, phone]) => db.insert("INSERT INTO providers(name,phone,address) VALUES(?,?,?)", name, phone, "Frente al hotel"));
  const dish = (name: string, category: string, price: number, details: string | null, offers: [provider: number, cost: number, orderText: string | null][]) => {
    const id = db.insert("INSERT INTO products(name,category,price_cents,details,room_service) VALUES(?,?,?,?,1)", name, category, price, details);
    offers.forEach(([provider, cost, orderText], i) =>
      db.run("INSERT INTO product_providers(product_id,provider_id,cost_cents,order_text,preferred) VALUES(?,?,?,?,?)", id, provider, cost, orderText, i === 0));
  };
  dish("Anticuchos", "comida", 2000, null, [[rosita, 1300, null], [chifa, 1500, "Anticuchos para llevar"]]);
  dish("Arroz chaufa", "comida", 1800, null, [[chifa, 1200, null]]);
  dish("Cena para 2 + Netflix", "combo", 6500, "2 anticuchos y 2 chichas. Dejar Netflix abierto en la TV.", [[rosita, 3800, "2 anticuchos y 2 chichas"]]);
}

/** Tre account: uno in regola, uno in scadenza, uno scaduto. */
function seedStreaming(db: Db, secretsEnc: string[], roomId: (number: string) => number) {
  const today = todayPe();
  const accounts = [
    { service: "Netflix", login: "tv.sede1@correo.pe", plan: "Premium", screens: 4, renewsOn: addDays(today, 12), monthly: 4490, rooms: ["101", "102", "103", "104"] },
    { service: "Netflix", login: "tv.sede2@correo.pe", plan: "Premium", screens: 4, renewsOn: addDays(today, 2), monthly: 4490, rooms: ["201", "202", "203"] },
    { service: "Disney+", login: "tv.tematicas@correo.pe", plan: "Estándar", screens: 2, renewsOn: addDays(today, -1), monthly: 3290, rooms: ["204", "205"] },
  ];
  accounts.forEach((account, i) => {
    const accountId = db.insert(
      "INSERT INTO streaming_accounts(service,login,secret_enc,plan,screens,renews_on,monthly_cents) VALUES(?,?,?,?,?,?,?)",
      account.service, account.login, secretsEnc[i], account.plan, account.screens, account.renewsOn, account.monthly);
    for (const number of account.rooms) db.run("INSERT INTO room_streaming(room_id,account_id) VALUES(?,?)", roomId(number), accountId);
  });
}
