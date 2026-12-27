// Tabella delle rotte /api/* e ricerca della rotta per una richiesta.

import * as analytics from "./analytics/index.ts";
import * as board from "./board.ts";
import * as cash from "./cash.ts";
import * as catalog from "./catalog.ts";
import * as cleaning from "./cleaning.ts";
import * as dni from "./dni.ts";
import * as expenses from "./expenses.ts";
import * as incidents from "./incidents.ts";
import * as nubefact from "./nubefact.ts";
import * as orders from "./orders.ts";
import * as photos from "./photos.ts";
import * as pos from "./pos.ts";
import * as providerPayments from "./provider-payments.ts";
import * as providers from "./providers.ts";
import * as report from "./report.ts";
import * as rooms from "./rooms.ts";
import * as settings from "./settings.ts";
import * as streaming from "./streaming.ts";
import * as sunat from "./sunat.ts";
import { configure } from "./wizard.ts";
import * as users from "./users.ts";
import type { Ctx, Module } from "./ctx.ts";

type Handler = (c: Ctx) => unknown;
/** [metodo, percorso, handler, modulo]: una rotta con modulo esiste solo se il modulo è attivo.
 *  Lettura dei comprobantes senza modulo: lo storico emesso quando SUNAT era attivo resta consultabile. */
const ROUTES: [string, string, Handler, Module?][] = [
  ["GET", "/me", users.me],
  ["POST", "/me/password", users.changeOwn],
  // utenti
  ["GET", "/users", users.list],
  ["POST", "/users", users.upsert],
  // configuración (solo admin)
  ["POST", "/settings/wizard", configure],
  ["GET", "/settings", settings.get],
  ["POST", "/settings/hotel", settings.saveHotel],
  ["POST", "/settings/logo", settings.saveLogo],
  ["GET", "/settings/nubefact", nubefact.preview],
  ["POST", "/settings/nubefact", nubefact.probe],
  ["POST", "/settings/sunat", settings.saveSunat],
  ["POST", "/settings/series", settings.saveSeries],
  ["POST", "/settings/reniec", settings.saveReniec],
  ["POST", "/settings/rules", settings.saveRules],
  ["GET", "/catalog", catalog.get],
  ["POST", "/room-types", catalog.saveType],
  ["POST", "/room-types/:id/delete", catalog.removeType],
  ["POST", "/rooms", catalog.createRooms],
  ["POST", "/rooms/:id", catalog.updateRoom],
  ["POST", "/rooms/:id/delete", catalog.removeRoom],
  ["POST", "/tariffs", catalog.saveTariff],
  ["POST", "/tariffs/:id/delete", catalog.removeTariff],
  // tablero e turni
  ["GET", "/board", board.board],
  ["POST", "/rooms/:id/checkin", rooms.checkin],
  ["POST", "/rooms/:id/charge", rooms.charge],
  ["GET", "/rooms/:id/quote", rooms.quote],
  ["POST", "/rooms/:id/checkout", rooms.checkout],
  ["POST", "/rooms/:id/block", rooms.block],
  ["POST", "/rooms/:id/unblock", rooms.unblock],
  // cassa e POS
  ["GET", "/cash", cash.current],
  ["POST", "/cash/open", cash.open],
  ["POST", "/cash/close", cash.close],
  ["GET", "/inventory", pos.inventory],
  ["POST", "/products/:id/count", pos.countStock],
  ["GET", "/products", pos.list],
  ["POST", "/products", pos.upsert],
  ["POST", "/products/:id/stock", pos.adjustStock],
  ["POST", "/sales/direct", pos.directSale],
  // pedidos in stanza e fornitori
  ["GET", "/orders", orders.list],
  ["GET", "/errands", orders.errands],
  ["POST", "/orders/:id/provider", orders.changeProvider],
  ["POST", "/orders/:id/confirm", orders.confirm],
  ["POST", "/orders/:id/pickup", orders.pickup],
  ["POST", "/orders/:id/ready", orders.ready],
  ["POST", "/orders/:id/deliver", orders.deliver],
  ["POST", "/orders/:id/cancel", orders.cancel],
  ["GET", "/providers", providers.list],
  ["POST", "/providers", providers.upsert],
  ["POST", "/providers/:id/pay", providerPayments.pay],
  ["POST", "/provider-payments/:id/void", providerPayments.voidPayment],
  // SUNAT
  ["GET", "/receipts", sunat.list],
  ["GET", "/receipts/:id", sunat.detail],
  ["POST", "/receipts/:id/void", sunat.voidReceipt, "sunat"],
  ["POST", "/settings/pse", sunat.setPseOnline, "sunat"],
  // pulizie
  ["GET", "/cleaning/queue", cleaning.queue],
  ["POST", "/cleaning/start", cleaning.start],
  ["POST", "/cleaning/orphan", cleaning.orphan],
  ["GET", "/cleaning/:id", cleaning.detail],
  ["POST", "/cleaning/:id/photo", photos.upload],
  ["POST", "/cleaning/:id/finish", cleaning.finish],
  ["GET", "/photos/:id", photos.download],
  ["GET", "/incidents", incidents.list],
  ["POST", "/incidents/:id/resolve", incidents.resolve],
  // streaming
  ["GET", "/streaming", streaming.list],
  ["POST", "/streaming", streaming.upsert],
  ["GET", "/streaming/:id/secret", streaming.secret],
  // report
  ["GET", "/report/today", report.today],
  // análisis e gastos (solo admin)
  ["GET", "/analytics", analytics.dashboard],
  ["GET", "/analytics/export", analytics.exportData],
  ["GET", "/expenses/:id/files", expenses.files],
  ["POST", "/expenses/:id/files", expenses.attach],
  ["GET", "/expense-files/:id", expenses.download],
  ["POST", "/expense-files/:id/delete", expenses.removeFile],
  ["GET", "/expenses", expenses.list],
  ["POST", "/expenses", expenses.create],
  ["POST", "/expenses/:id/delete", expenses.remove],
  // RENIEC
  ["GET", "/dni", dni.lookup, "reniec"],
  ["GET", "/audit", report.auditLog],
];

const COMPILED = ROUTES.map(([method, path, handler, module]) => ({
  method, handler, module, pattern: new RegExp(`^${path.replace(/:id/g, "(\\d+)")}$`),
}));

export type RouteMatch = { handler: Handler; module?: Module; params: number[] };

export function findRoute(method: string, path: string): RouteMatch | null {
  for (const route of COMPILED) {
    const match = route.method === method ? route.pattern.exec(path) : null;
    if (match) return { handler: route.handler, module: route.module, params: match.slice(1).map(Number) };
  }
  return null;
}
