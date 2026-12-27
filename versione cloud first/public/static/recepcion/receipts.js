// Comprobantes: estado del envío a SUNAT, lista, ticket e impresión, anulación.
import { $, api, dayTime, esc, fail, modal, money, onClick, toast } from "/static/common.js";
import { hasSunat, isAdmin, state } from "/static/recepcion/state.js";

const LIST_LIMIT = 200;
const KIND_LABEL = { boleta: "Boleta", factura: "Factura", nota_credito: "Nota de crédito" };
const TICKET_TITLE = { boleta: "BOLETA DE VENTA ELECTRÓNICA", factura: "FACTURA ELECTRÓNICA", nota_credito: "NOTA DE CRÉDITO ELECTRÓNICA" };

export async function renderReceipts(before = "") {
  const { receipts, health } = await api("GET", `/receipts?limit=${LIST_LIMIT + 1}${before ? "&before=" + before : ""}`);
  const view = $("#v-comprobantes");
  view.innerHTML = `<h2 class="sec">Comprobantes · SUNAT</h2>
    ${hasSunat() && health.simulated ? '<div class="note-box bad">Envío simulado: «aceptado» no significa que SUNAT lo recibió.</div>' : ""}
    ${healthCards(health)}
    ${!receipts.length ? '<p>Los comprobantes aparecen al registrar un cobro con el módulo activo.</p>' : ""}
    ${before ? '<button class="dbtn" data-latest>Volver a los más recientes</button>' : ""}
    <div class="panel" style="margin-top:16px;overflow-x:auto"><table class="tbl"><thead><tr><th>Número</th><th>Tipo</th><th>Fecha</th><th>Cliente</th><th class="r">IGV</th><th class="r">Total</th><th>Estado</th><th></th></tr></thead><tbody>
      ${receipts.slice(0, LIST_LIMIT).map(receiptRow).join("")}
    </tbody></table></div>
    ${receipts.length > LIST_LIMIT ? '<button class="dbtn" data-older>Ver anteriores</button>' : ""}`;
  onClick(view, {
    "[data-latest]": () => renderReceipts(),
    "[data-older]": () => renderReceipts(receipts[LIST_LIMIT-1].id),
    "[data-view]": (button) => showReceipt(+button.dataset.view),
    "[data-void]": (button) => voidReceipt(+button.dataset.void),
    "#psetoggle": async () => {
      await api("POST", "/settings/pse", { online: !health.pse_online });
      renderReceipts();
    },
  });
}

const healthCards = (health) => `<div class="kpis">
      <div class="kpi"><span>Envío al PSE</span><b style="color:${health.pse_online ? "var(--ok)" : "var(--warn)"}">${health.pse_online ? "EN LÍNEA" : "EN PAUSA"}</b>
        ${isAdmin() && hasSunat() ? `<button class="dbtn" id="psetoggle" style="margin-top:6px">${health.pse_online ? "Simular corte" : "Reanudar envío"}</button>` : `<small>Cola automática cada 4 s</small>`}</div>
      <div class="kpi ${health.pendiente ? "bad" : ""}"><span>Pendientes</span><b>${health.pendiente}</b><small>${health.oldest_pending ? "desde " + dayTime(health.oldest_pending) : "nada en cola"}</small></div>
      <div class="kpi"><span>Aceptados</span><b>${health.aceptado}</b><small>con CDR</small></div>
      <div class="kpi ${health.rechazado ? "bad" : ""}"><span>Rechazados</span><b>${health.rechazado}</b><small>revisar y corregir</small></div>
      <div class="kpi ${health.at_risk ? "bad" : ""}"><span>En riesgo de plazo</span><b>${health.at_risk}</b><small>boletas ${health.plazo_boleta_dias} d · facturas ${health.plazo_factura_dias} d</small></div>
    </div>`;

const receiptRow = (receipt) => `<tr><td class="mono" style="white-space:nowrap"><button class="dbtn" data-view="${receipt.id}">Ver</button> ${esc(receipt.code)}</td><td>${KIND_LABEL[receipt.kind]}</td><td>${dayTime(receipt.created_at)}</td>
        <td>${esc(receipt.customer_name || receipt.customer_doc || "Cliente varios")}</td><td class="r mono">${money(receipt.igv_cents)}</td><td class="r mono">${money(receipt.total_cents)}</td>
        <td><span class="st-chip ${receipt.voided ? "anulado" : receipt.status}">${receipt.voided ? "anulado" : receipt.status}</span>${receipt.at_risk ? ' <span class="st-chip rechazado">plazo</span>' : ""}</td>
        <td class="r" style="white-space:nowrap">${hasSunat() && receipt.kind !== "nota_credito" && !receipt.voided ? `<button class="dbtn warn" data-void="${receipt.id}">Anular</button>` : ""}</td></tr>`;

// ---------- ticket ----------
function ticketHtml({ receipt, emitter, simulated }) {
  return `<div class="ticket">${simulated ? '<div class="c"><b>DEMO · SIN VALIDEZ FISCAL</b></div><hr>' : ""}${state.me.logo ? `<img class="ticket-logo" src="${esc(state.me.logo)}" alt="">` : ""}<h6>${esc(emitter.razon_social)}</h6><div class="c">${esc(emitter.nombre_comercial || "")}<br>RUC ${esc(emitter.ruc)}</div><hr>
    <div class="c"><b>${TICKET_TITLE[receipt.kind]}</b><br>${esc(receipt.code)}</div><hr>
    Fecha: ${dayTime(receipt.created_at)}<br>${receipt.customer_doc ? `${esc(receipt.customer_doc_type)}: ${esc(receipt.customer_doc)}<br>` : ""}${receipt.customer_name ? `Cliente: ${esc(receipt.customer_name)}<br>` : ""}
    ${receipt.reason ? `Motivo: ${esc(receipt.reason)}<br>` : ""}<hr>
    <table>${receipt.lines.map((line) => `<tr><td>${line.qty} ${esc(line.desc)}</td><td>${money(line.total_cents)}</td></tr>`).join("")}</table><hr>
    <table><tr><td>Op. gravada</td><td>${money(receipt.taxable_cents)}</td></tr>${receipt.exonerated_cents ? `<tr><td>Op. exonerada</td><td>${money(receipt.exonerated_cents)}</td></tr>` : ""}
    <tr><td>IGV 18%</td><td>${money(receipt.igv_cents)}</td></tr><tr><td><b>TOTAL</b></td><td><b>${money(receipt.total_cents)}</b></td></tr></table><hr>
    <div class="c">Estado ${simulated ? "simulado" : "SUNAT"}: ${esc(receipt.status)}${receipt.provider_ref ? `<br>${esc(receipt.provider_ref)}` : ""}<br>${simulated ? "No enviado a SUNAT" : "Representación impresa del comprobante electrónico"}</div></div>`;
}

async function showReceipt(id) {
  const ticket = ticketHtml(await api("GET", `/receipts/${id}`));
  const { el } = modal(`<div style="display:grid;place-items:center;background:#fff;padding:12px;border-radius:8px">${ticket}</div>
      <div class="actions"><button class="btn ghost" data-close>Cerrar</button><button class="btn dark" id="pr">Imprimir / Guardar PDF</button></div>`);
  onClick(el, { "#pr": () => print(ticket) });
}

export async function printReceipt(id) {
  try { await print(ticketHtml(await api("GET", `/receipts/${id}`))); } catch (error) { fail(error); }
}

async function print(ticket) {
  const area = $("#printArea");
  area.innerHTML = ticket;
  // sin esperar, el logo saldría en blanco; si no carga, se imprime igual
  await $("img", area)?.decode().catch(() => {});
  window.print();
}

// ---------- anulación ----------
function voidReceipt(id) {
  const { el, close } = modal(`<h3>Anular comprobante</h3><p>Se emitirá una nota de crédito por el total. Queda en el registro.</p>
    <label class="field"><span>Motivo</span><input id="vr" placeholder="Ej.: error en el RUC"></label>
    <label class="field"><span>Contraseña de administrador</span><input id="vp" type="password" autocomplete="off"></label>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="vok">Emitir nota de crédito</button></div>`);
  onClick(el, {
    "#vok": async () => {
      const { nota_credito } = await api("POST", `/receipts/${id}/void`, { reason: $("#vr", el).value, pin: $("#vp", el).value });
      close();
      toast(`Nota de crédito ${esc(nota_credito.code)} emitida`);
      renderReceipts();
    },
  });
}
