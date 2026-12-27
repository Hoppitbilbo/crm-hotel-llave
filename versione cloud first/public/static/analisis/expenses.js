// Gastos del periodo: tabla, alta y borrado.
import { $, api, esc, modal, money, onClick, toCents, toast, todayISO } from "/static/common.js";

export const CATEGORY_LABEL = { insumos: "Insumos", lavanderia: "Lavandería", servicios: "Luz, agua, internet", personal: "Personal y sueldos", mantenimiento: "Mantenimiento", alquiler: "Alquiler", impuestos: "Impuestos y tasas", otros: "Otros" };

export const expensesTable = (expenses) => (expenses.length
  ? `<div class="tv-wrap"><table class="tbl"><thead><tr><th>Fecha</th><th>Categoría</th><th>Concepto</th><th class="r">Monto</th><th>Factura</th><th></th></tr></thead><tbody>
        ${expenses.map(expenseRow).join("")}</tbody></table></div>`
  : `<p class="dark-muted">No hay gastos en este periodo. Usa «+ Registrar gasto» para que el resultado sea real.</p>`);

const expenseRow = ({ id, day, category, description, amount_cents, invoice }) => `<tr><td class="mono">${esc(day)}</td><td>${esc(CATEGORY_LABEL[category] ?? category)}</td><td>${esc(description)}</td><td class="r mono">${money(amount_cents)}</td><td>${invoice ? "Sí" : ""}</td>
          <td class="r"><button class="dbtn warn" data-del-exp="${id}" data-label="${esc(`${description} · ${money(amount_cents)}`)}">Borrar</button></td></tr>`;

export function addExpense(onSaved) {
  const { el, close } = modal(`<h3>Registrar gasto</h3>
    <div class="row"><label class="field"><span>Fecha</span><input id="g_d" type="date" value="${todayISO()}" max="${todayISO()}"></label>
      <label class="field"><span>Categoría</span><select id="g_c">${Object.entries(CATEGORY_LABEL).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label></div>
    <label class="field"><span>Concepto</span><input id="g_t" maxlength="120" placeholder="ej. Lavandería semana 12" autocomplete="off"></label>
    <div class="row"><label class="field"><span>Monto (S/)</span><input id="g_m" inputmode="decimal" placeholder="0.00" autocomplete="off"></label>
      <label style="display:flex;gap:8px;align-items:center;min-height:48px;margin-top:18px"><input type="checkbox" id="g_f" style="width:24px;height:24px"> Con factura (IGV recuperable)</label></div>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="g_ok">Guardar</button></div>`);
  onClick(el, {
    "#g_ok": async () => {
      await api("POST", "/expenses", {
        day: $("#g_d", el).value, category: $("#g_c", el).value, description: $("#g_t", el).value,
        amount_cents: toCents($("#g_m", el).value), invoice: $("#g_f", el).checked,
      });
      close();
      toast("Gasto registrado");
      onSaved();
    },
  });
}

export function deleteExpense(id, label, onDeleted) {
  const { el, close } = modal(`<h3>¿Borrar este gasto?</h3><p>${esc(label)}</p><p class="dark-muted">Queda anotado en el Registro.</p>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn danger" id="g_del">Borrar</button></div>`);
  onClick(el, {
    "#g_del": async () => {
      await api("POST", `/expenses/${id}/delete`);
      close();
      toast("Gasto borrado");
      onDeleted();
    },
  });
}
