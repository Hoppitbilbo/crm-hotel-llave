// Cose andate storte nel periodo: fatti, non opinioni.

import type { Features } from "../ctx.ts";
import { soles } from "../logic.ts";
import { todayPe } from "../time.ts";
import { type Alert, type Rule, applyRules } from "./alert.ts";
import { joinList, percent, plural } from "./labels.ts";
import type { Metrics } from "./metrics.ts";

/** Da questa somma (S/ 20) le differenze di cassa sono critiche. */
const CRITICAL_CASH_DIFFERENCE = 2000;
const SLOW_CLEANINGS_WARNING_PCT = 25;

const cashDifferences: Rule<Metrics> = ({ shifts }) => {
  const wrong = shifts.filter((shift) => shift.difference_cents !== 0);
  if (!wrong.length) return null;
  const total = wrong.reduce((sum, shift) => sum + Math.abs(shift.difference_cents), 0);
  const latest = joinList(wrong.slice(-3).map((shift) => `${shift.by} ${soles(shift.difference_cents)}`));
  return {
    level: total >= CRITICAL_CASH_DIFFERENCE ? "critical" : "warning",
    title: `Diferencias de caja en ${wrong.length} de ${plural(shifts.length, "cierre", "cierres")}`,
    detail: `Suman ${soles(total)} en valor absoluto. ${latest}.`,
  };
};

const orphanCleanings: Rule<Metrics> = ({ cleaning }) => (cleaning.orphan ? {
  level: "critical",
  title: `${plural(cleaning.orphan, "limpieza", "limpiezas")} sin turno registrado`,
  detail: "Una habitación limpiada sin turno previo puede ser un turno cobrado y no registrado.",
} : null);

const waivedExtra: Rule<Metrics> = ({ issues }) => (issues.waived_cents ? {
  level: issues.waived_cents > issues.extra_cents ? "warning" : "info",
  title: `Tiempo extra condonado: ${soles(issues.waived_cents)}`,
  detail: `Cobrado por tiempo extra: ${soles(issues.extra_cents)}.`,
} : null);

const rejectedReceipts: Rule<Metrics> = ({ issues }) => (issues.rejected ? {
  level: "critical",
  title: `${plural(issues.rejected, "comprobante rechazado", "comprobantes rechazados")} por el PSE`,
  detail: issues.rejected_list.map((receipt) => `${receipt.code}: ${receipt.msg ?? "sin detalle"}`).join(" · "),
} : null);

const pendingReceipts: Rule<Metrics> = ({ issues }) => (issues.pending_now ? {
  level: "warning",
  title: `${plural(issues.pending_now, "comprobante pendiente", "comprobantes pendientes")} de envío`,
  detail: "Revisa la conexión con el PSE en Comprobantes.",
} : null);

const voidedReceipts: Rule<Metrics> = ({ issues }) => (issues.voids ? {
  level: "info",
  title: `${plural(issues.voids, "anulación", "anulaciones")} (notas de crédito)`,
  detail: "Detalle en Comprobantes y en Registro.",
} : null);

const slowCleanings: Rule<Metrics> = ({ cleaning }) => {
  if (!cleaning.over_limit) return null;
  const share = percent(cleaning.over_limit, cleaning.count);
  return {
    level: share > SLOW_CLEANINGS_WARNING_PCT ? "warning" : "info",
    title: `${plural(cleaning.over_limit, "limpieza pasó", "limpiezas pasaron")} de ${cleaning.limit_min} min`,
    detail: `${share}% de ${cleaning.count} limpiezas.`,
  };
};

const skippedCriticalItems: Rule<Metrics> = ({ cleaning }) => {
  const critical = cleaning.skipped_items.filter((item) => item.critical);
  return critical.length ? {
    level: "warning",
    title: "Puntos críticos de limpieza no hechos",
    detail: critical.map((item) => `${item.label} (${item.count})`).join(" · "),
  } : null;
};

const oldIncidents: Rule<Metrics> = ({ incidents: { old_open } }) => (old_open.length ? {
  level: "warning",
  title: `${plural(old_open.length, "incidencia abierta", "incidencias abiertas")} hace más de 2 días`,
  detail: old_open.slice(0, 3).map((incident) => `${incident.room}: ${incident.note}`).join(" · "),
} : null);

const blockedMinors: Rule<Metrics> = ({ issues: { minors_blocked } }) => (minors_blocked ? {
  level: "info",
  title: `${plural(minors_blocked, "intento", "intentos")} de ingreso con menores, bloqueado${minors_blocked === 1 ? "" : "s"}`,
  detail: "El sistema los rechazó en el check-in.",
} : null);

const streamingRenewals: Rule<Metrics> = ({ issues }) =>
  issues.streaming_due.map(({ service, login, renews_on }) => ({
    level: renews_on < todayPe() ? "critical" : "warning",
    title: `Streaming ${service}: renovación ${renews_on}`,
    detail: login,
  }));

export function findProblems(metrics: Metrics, features: Features): Alert[] {
  return applyRules([
    cashDifferences,
    orphanCleanings,
    waivedExtra,
    // con SUNAT spento i rifiuti sono storia vecchia; la coda invece si continua a inviare
    ...(features.sunat ? [rejectedReceipts] : []),
    pendingReceipts,
    voidedReceipts,
    slowCleanings,
    skippedCriticalItems,
    oldIncidents,
    blockedMinors,
    streamingRenewals,
  ], metrics);
}
