// Suggerimenti: regole semplici e spiegabili, ognuna dice su quale numero si basa.

import { soles } from "../logic.ts";
import { weekday } from "../time.ts";
import { type Alert, type Rule, applyRules } from "./alert.ts";
import { WEEKDAYS, hourLabel, joinList, percent, plural } from "./labels.ts";
import type { Metrics } from "./metrics.ts";

type Product = Metrics["products"][number];

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
/** Prodotti attivi e a pagamento, dal più venduto. */
const sellable = ({ products }: Metrics) => products.filter((p) => p.active && !p.amenity && p.price_cents > 0);

// ---------- andamento e orari ----------

const incomeTrend: Rule<Metrics> = ({ totals, prev }) => {
  if (prev.income_cents <= 0) return null;
  const change = percent(totals.income_cents - prev.income_cents, prev.income_cents);
  const comparison = `${soles(totals.income_cents)} contra ${soles(prev.income_cents)}.`;
  if (change >= 10) return { level: "good", title: `Ingresos +${change}% frente al periodo anterior`, detail: comparison };
  if (change > -10) return null;
  return {
    level: "warning", title: `Ingresos ${change}% frente al periodo anterior`,
    detail: `${comparison} Mira qué días y horas bajaron en el mapa de calor.`,
  };
};

const SLOT_HOURS = 3;

/** La fascia di tre ore con meno arrivi, tra le 10:00 e le 23:00. */
function quietestSlot(hours: number[]): { start: number; stays: number } {
  let quietest = { start: 10, stays: Infinity };
  for (let start = 10; start <= 20; start++) {
    const stays = sum(hours.slice(start, start + SLOT_HOURS));
    if (stays < quietest.stays) quietest = { start, stays };
  }
  return quietest;
}

const arrivalHours: Rule<Metrics> = ({ heatmap }) => {
  const hours = Array.from({ length: 24 }, (_, hour) => sum(heatmap.map((day) => day[hour])));
  const total = sum(hours);
  if (total < 30) return null;
  const alerts: Alert[] = [];
  const quiet = quietestSlot(hours);
  const share = percent(quiet.stays, total);
  if (share <= 8) {
    alerts.push({
      level: "info", title: `Horas flojas: ${hourLabel(quiet.start)}–${hourLabel(quiet.start + SLOT_HOURS)}`,
      detail: `Solo el ${share}% de los turnos empieza en esa franja. Prueba una tarifa promocional o un combo con bebida.`,
    });
  }
  alerts.push({
    level: "info", title: `Hora pico: ${hourLabel(hours.indexOf(Math.max(...hours)))}`,
    detail: "Ten habitaciones limpias y personal de limpieza disponible antes de esa hora.",
  });
  return alerts;
};

const weakestWeekday: Rule<Metrics> = ({ range, series }) => {
  if (range.days < 14) return null;
  const averages = WEEKDAYS.map((_, day) => {
    const incomes = series.filter((s) => weekday(s.date) === day).map((s) => s.income_cents);
    return sum(incomes) / incomes.length;
  });
  const mean = sum(averages) / WEEKDAYS.length;
  const lowest = Math.min(...averages);
  if (mean <= 0 || lowest >= mean * 0.75) return null;
  return {
    level: "info", title: `El ${WEEKDAYS[averages.indexOf(lowest)]} es el día más bajo`,
    detail: `Promedio ${soles(Math.round(lowest))} contra ${soles(Math.round(mean))} de un día normal. Una promoción ese día puede subir la ocupación.`,
  };
};

// ---------- stanze e tariffe ----------

/** Si confronta ogni stanza con quelle del suo tipo: una cabina da 30 minuti non è una suite da pernocte. */
const underusedRooms: Rule<Metrics> = ({ rooms }) => {
  const underused = rooms.filter((room) => {
    const others = rooms.filter((other) => other.type === room.type && other !== room).map((other) => other.stays);
    if (!others.length) return false;
    const average = sum(others) / others.length;
    return average >= 5 && room.stays < average / 2;
  }).map((room) => room.number);
  if (!underused.length) return null;
  return {
    level: "info", title: `Habitaciones poco usadas: ${joinList(underused.slice(0, 4))}`,
    detail: "Menos de la mitad de turnos que las otras de su tipo. Revisa su estado, precio o cómo se ofrecen.",
  };
};

const troubledRooms: Rule<Metrics> = ({ rooms }) => {
  const troubled = rooms.filter((room) => room.incidents >= 3).map((room) => `${room.number} (${room.incidents})`);
  if (!troubled.length) return null;
  return { level: "warning", title: "Habitaciones con incidencias repetidas", detail: `${joinList(troubled)}: conviene un mantenimiento a fondo.` };
};

const frequentOvertime: Rule<Metrics> = ({ totals }) => {
  const share = percent(totals.stays_with_extra, totals.stays);
  if (totals.stays < 20 || share < 30) return null;
  return {
    level: "info", title: `${share}% de los turnos pasa del tiempo`,
    detail: "Una tarifa intermedia (por ejemplo 4 horas) puede cobrar mejor lo que hoy se cobra como extra o se condona.",
  };
};

// ---------- prodotti ----------

const lowStock: Rule<Metrics> = (metrics) => {
  const low = sellable(metrics).filter((p) => p.stock != null && p.stock <= p.min_stock);
  if (!low.length) return null;
  return { level: "warning", title: "Reponer stock", detail: low.map((p) => `${p.name} (quedan ${p.stock})`).join(" · ") };
};

/** Giorni di scorta al ritmo di vendita del periodo; null se il prodotto non ha scorte o vendite. */
const daysOfStock = (p: Product, days: number) => (p.stock != null && p.qty > 0 ? p.stock / (p.qty / days) : null);

const stockRunningOut: Rule<Metrics> = (metrics) => {
  const soon = sellable(metrics).flatMap((p) => {
    const daysLeft = daysOfStock(p, metrics.range.days);
    const alreadyLow = p.stock != null && p.stock <= p.min_stock;
    return daysLeft != null && !alreadyLow && daysLeft < 7 ? [`${p.name} (~${Math.floor(daysLeft)} días)`] : [];
  });
  return soon.length ? { level: "info", title: "Stock para menos de una semana", detail: soon.join(" · ") } : null;
};

const bestSeller: Rule<Metrics> = (metrics) => {
  const products = sellable(metrics);
  const share = percent(products[0]?.revenue_cents ?? 0, sum(products.map((p) => p.revenue_cents)));
  if (share < 35) return null;
  return { level: "info", title: `${products[0].name}: ${share}% de la venta de productos`, detail: "Que nunca falte: es el producto que más deja." };
};

const unsoldProducts: Rule<Metrics> = (metrics) => {
  const unsold = sellable(metrics).filter((p) => p.qty === 0).map((p) => p.name);
  if (metrics.range.days < 14 || !unsold.length) return null;
  return {
    level: "info", title: "Productos sin ventas en el periodo",
    detail: `${joinList(unsold.slice(0, 5))}. Cambia precio, ubicación o retíralos.`,
  };
};

const fewProductSales: Rule<Metrics> = ({ totals }) => {
  if (totals.income_cents <= 0 || totals.products_cents >= totals.income_cents * 0.1 || totals.stays < 20) return null;
  return {
    level: "info", title: `Productos: solo ${percent(totals.products_cents, totals.income_cents)}% de los ingresos`,
    detail: "Ofrece un combo en el check-in (bebida + snack) o deja una carta en la habitación.",
  };
};

// ---------- pulizia ----------

const slowAverageCleaning: Rule<Metrics> = ({ cleaning }) => {
  if (cleaning.avg_min == null || cleaning.avg_min <= cleaning.limit_min) return null;
  return {
    level: "warning", title: `Limpieza promedio ${cleaning.avg_min} min (meta ${cleaning.limit_min})`,
    detail: "Las habitaciones tardan en volver a estar libres: revisa turnos del personal en la hora pico.",
  };
};

const skippedChecklist: Rule<Metrics> = ({ cleaning }) => {
  const [worst] = [...cleaning.cleaners].sort((a, b) => b.skipped - a.skipped);
  if (!worst || worst.skipped < 3) return null;
  return {
    level: "warning", title: `${worst.name}: ${plural(worst.skipped, "punto", "puntos")} del checklist sin hacer`,
    detail: "Conviene repasar el checklist con esa persona.",
  };
};

// ---------- denaro ----------

const mostlyCash: Rule<Metrics> = ({ methods, totals }) => {
  const share = percent(methods.find((m) => m.method === "efectivo")?.cents ?? 0, totals.income_cents);
  if (totals.income_cents <= 0 || share < 70) return null;
  return {
    level: "info", title: `${share}% se cobra en efectivo`,
    detail: "Más Yape/Plin/tarjeta = menos dinero en caja y menos diferencias al cierre.",
  };
};

const repeatedCashDifferences: Rule<Metrics> = ({ shifts }) => {
  if (shifts.filter((shift) => shift.difference_cents !== 0).length < 2) return null;
  return { level: "warning", title: "Diferencias de caja repetidas", detail: "Cierra caja en cada cambio de turno y revisa el registro de quien cobró." };
};

const spending: Rule<Metrics> = ({ totals, expense_categories }) => {
  if (totals.expenses_cents === 0) {
    return {
      level: "info", title: "Registra tus gastos",
      detail: "Sin gastos el resultado es solo ingresos. Anota insumos, lavandería, luz, sueldos en Análisis → Gastos.",
    };
  }
  if (totals.income_cents <= 0 || totals.outflow_cents <= totals.income_cents * 0.7) return null;
  const highest = joinList(expense_categories.slice(0, 3).map((c) => `${c.category} ${soles(c.cents)}`));
  return {
    level: "warning", title: `Los gastos son el ${percent(totals.outflow_cents, totals.income_cents)}% de los ingresos`,
    detail: `Las categorías más altas: ${highest}.`,
  };
};

const taxReserve: Rule<Metrics> = ({ taxes }) => {
  if (taxes.source !== "estimado" || taxes.igv_net_cents <= 0) return null;
  return {
    level: "info", title: `Reserva para IGV: ~${soles(taxes.igv_net_cents)}`,
    detail: "Estimado desde los cobros menos el IGV de gastos con factura. Confírmalo con tu contador.",
  };
};

const RULES: Rule<Metrics>[] = [
  incomeTrend, arrivalHours, weakestWeekday,
  underusedRooms, troubledRooms, frequentOvertime,
  lowStock, stockRunningOut, bestSeller, unsoldProducts, fewProductSales,
  slowAverageCleaning, skippedChecklist,
  mostlyCash, repeatedCashDifferences, spending, taxReserve,
];

export const suggest = (metrics: Metrics): Alert[] => applyRules(RULES, metrics);
