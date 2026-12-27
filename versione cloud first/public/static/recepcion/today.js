// Resumen del día para el dueño.
import { $, METHODS, api, dayTime, esc, money } from "/static/common.js";

export async function renderToday() {
  const report = await api("GET", "/report/today");
  $("#v-hoy").innerHTML = `<h2 class="sec">Hoy · ${esc(report.date)}</h2>
    ${summaryCards(report)}
    ${activityCharts(report)}
    ${detailTables(report)}`;
}

const summaryCards = (report) => `<div class="kpis">
      <div class="kpi"><span>Ingresos</span><b>${money(report.income_cents)}</b><small>${METHODS.filter(([k]) => report.by_method[k]).map(([k, l]) => `${l} ${money(report.by_method[k].cents)}`).join(" · ") || "sin cobros"}</small></div>
      <div class="kpi"><span>Turnos</span><b>${report.stays}</b><small>rotación ${report.rotation} por habitación</small></div>
      <div class="kpi"><span>Ticket medio</span><b>${money(report.avg_ticket_cents)}</b><small>productos ${money(report.products_cents)}</small></div>
      <div class="kpi"><span>Limpieza promedio</span><b>${report.avg_clean_min ?? "–"}<small style="font-size:16px"> min</small></b><small>${report.cleanings} limpiezas</small></div>
      <div class="kpi ${report.orphan_cleanings ? "bad" : ""}"><span>Limpiezas sin turno</span><b>${report.orphan_cleanings}</b><small>posibles turnos no registrados</small></div>
      <div class="kpi ${report.waived_cents ? "bad" : ""}"><span>Tiempo extra condonado</span><b>${money(report.waived_cents)}</b><small>cobrado ${money(report.extra_cents)}</small></div>
      <div class="kpi ${report.voids ? "bad" : ""}"><span>Anulaciones</span><b>${report.voids}</b><small>notas de crédito</small></div>
      <div class="kpi"><span>Menores bloqueados</span><b>${report.minors_blocked}</b><small>en el check-in</small></div>
    </div>`;

function activityCharts(report) {
  const busiestHour = Math.max(1, ...report.hours);
  const busiestRoom = Math.max(1, ...report.per_room.map((room) => room.stays));
  return `<div class="grid2" style="margin-top:16px">
      <div class="panel"><h4 class="sub" style="margin-top:0">Turnos por hora</h4><div class="bars">${report.hours.map((h) => `<div class="${h ? "" : "zero"}" style="height:${(h / busiestHour) * 100}%" title="${h}"></div>`).join("")}</div>
        <div class="bars-x">${report.hours.map((_, i) => `<span>${i % 3 === 0 ? i : ""}</span>`).join("")}</div></div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Turnos por habitación</h4>${report.per_room.map((x) => `<div class="hbar"><span class="mono">${esc(x.number)}</span><i style="width:${(x.stays / busiestRoom) * 100}%;${x.stays ? "" : "background:var(--line)"}"></i><span class="mono">${x.stays}</span></div>`).join("")}</div>
    </div>`;
}

const detailTables = (report) => `<div class="grid3" style="margin-top:16px">
      <div class="panel"><h4 class="sub" style="margin-top:0">Limpieza</h4><table class="tbl"><thead><tr><th>Persona</th><th class="r">Hab.</th><th class="r">Prom.</th><th class="r">Saltados</th></tr></thead><tbody>
        ${report.cleaners.map((c) => `<tr><td>${esc(c.name)}</td><td class="r mono">${c.count}</td><td class="r mono">${c.avg_min ?? "–"}'</td><td class="r mono" style="${c.skipped ? "color:var(--bad)" : ""}">${c.skipped}</td></tr>`).join("") || `<tr><td colspan="4" class="dark-muted">Sin limpiezas cerradas</td></tr>`}</tbody></table></div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Cierres de caja</h4><table class="tbl"><thead><tr><th>Cerró</th><th class="r">Esperado</th><th class="r">Diferencia</th></tr></thead><tbody>
        ${report.shifts.map((s) => `<tr><td>${esc(s.by)} · ${dayTime(s.closed_at)}</td><td class="r mono">${money(s.expected_cents)}</td><td class="r mono" style="${s.difference_cents ? "color:var(--bad)" : "color:var(--ok)"}">${money(s.difference_cents)}</td></tr>`).join("") || `<tr><td colspan="3" class="dark-muted">Ningún cierre hoy</td></tr>`}</tbody></table></div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Más vendidos</h4><table class="tbl"><tbody>
        ${report.top_products.map((p) => `<tr><td>${esc(p.name)}</td><td class="r mono">${p.qty}</td><td class="r mono">${money(p.cents)}</td></tr>`).join("") || `<tr><td class="dark-muted">Sin ventas</td></tr>`}</tbody></table></div>
    </div>`;
