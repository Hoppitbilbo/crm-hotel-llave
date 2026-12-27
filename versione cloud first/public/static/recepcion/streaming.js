// Streaming: habitaciones con TV, cuentas y costo.
import { $, api, esc, modal, money, onClick, toCents, toast } from "/static/common.js";
import { isAdmin, refresh } from "/static/recepcion/state.js";

const STATUS_LABEL = { activa: "al día", por_vencer: "por vencer", vencida: "vencida", bloqueada: "bloqueada" };
const STATUS_COLOR = { activa: "var(--libre)", por_vencer: "var(--por_limpiar)" };
const BILLING_DAYS = 30;
const MIN_BAR_PCT = 4;

export async function renderStreaming() {
  const data = await api("GET", "/streaming");
  const { rooms, accounts } = data;
  const view = $("#v-streaming");
  view.innerHTML = `<h2 class="sec">Streaming</h2>
    <div class="grid2"><div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Habitaciones con TV</h4><div class="minirack">${rooms.map((room) => `<div class="minifob ${room.coverage}" title="${room.coverage}">${esc(room.number)}</div>`).join("")}</div>
        <p class="dark-muted" style="margin-top:12px">Verde: cuenta al día · Amarillo: por vencer o TV reportada · Rojo: vencida, bloqueada o sin cuenta.</p></div>
      <h4 class="sub">Cuentas</h4>
      ${accounts.map(accountCard).join("")}
      ${isAdmin() ? `<button class="dbtn go" id="newAcct">+ Nueva cuenta</button>` : ""}
    </div>${costPanel(data)}</div>`;
  onClick(view, {
    "[data-edit]": (button) => editAccount(rooms, accounts.find((account) => account.id === +button.dataset.edit)),
    "[data-secret]": (button) => showSecret(button.dataset.secret),
    "#newAcct": () => editAccount(rooms, null),
  });
}

/** Cuánto queda del mes pagado; vencida = barra llena en rojo. */
const lifePct = (daysLeft) => (daysLeft < 0 ? 100 : Math.max(MIN_BAR_PCT, Math.min(100, (daysLeft / BILLING_DAYS) * 100)));

function accountCard(account) {
  const { id, status, days_left, rooms } = account;
  const actions = isAdmin() ? ` <button class="dbtn" data-edit="${id}">Editar</button>${account.has_secret ? ` <button class="dbtn" data-secret="${id}">Ver clave</button>` : ""}` : "";
  return `<div class="acct"><div><h5>${esc(account.service)}</h5><div class="dark-muted">${esc(account.login)} · ${esc(account.plan || "")} · ${rooms.length}/${account.screens} pantallas${account.over_screens ? ' · <span style="color:var(--bad)">más TVs que pantallas</span>' : ""}</div></div>
          <div style="text-align:right"><span class="st-chip ${status}">${STATUS_LABEL[status]}</span><div class="mono" style="margin-top:4px">${money(account.monthly_cents)}/mes</div></div>
          <div class="life"><i style="width:${lifePct(days_left)}%;background:${STATUS_COLOR[status] ?? "var(--bad)"}"></i></div>
          <div class="chips">${rooms.map((room) => `<span>${esc(room.number)}</span>`).join("") || "<span>sin habitaciones</span>"}</div>
          <div style="text-align:right;white-space:nowrap" class="dark-muted">${days_left < 0 ? `venció hace ${-days_left} d` : `renueva en ${days_left} d`} · ${account.renews_on}
            ${actions}</div></div>`;
}

const costPanel = ({ monthly_total_cents, per_room_cents }) => `<div class="panel paper"><span class="lbl">Costo</span><table class="lines"><tbody>
      <tr><td>Total mensual</td><td>${money(monthly_total_cents)}</td></tr><tr><td>Por habitación con TV</td><td>${money(per_room_cents)}</td></tr></tbody></table>
      <div class="note-box">Las cuentas personales de Netflix son para uso personal y no comercial. Con la modalidad “huésped”, el cliente entra con su cuenta y limpieza cierra la sesión al salir.</div></div>`;

async function showSecret(accountId) {
  const { secret } = await api("GET", `/streaming/${accountId}/secret`);
  modal(`<h3>Clave</h3><p class="mono" style="font-size:22px">${esc(secret)}</p><p class="muted">Consulta registrada en auditoría.</p><div class="actions"><button class="btn dark" data-close>Listo</button></div>`);
}

/** account null = cuenta nueva. */
function editAccount(rooms, account) {
  const selected = new Set(account?.rooms.map((room) => room.id));
  const { el, close } = modal(`<h3>${account ? "Editar cuenta" : "Nueva cuenta"}</h3>
    <div class="row"><label class="field"><span>Servicio</span><input id="a_s" value="${esc(account?.service || "Netflix")}"></label><label class="field"><span>Usuario / correo</span><input id="a_l" value="${esc(account?.login || "")}"></label></div>
    <div class="row"><label class="field"><span>Clave ${account?.has_secret ? "(vacío = no cambiar)" : ""}</span><input id="a_p" type="password" autocomplete="new-password"></label><label class="field"><span>Plan</span><input id="a_pl" value="${esc(account?.plan || "")}"></label></div>
    <div class="row"><label class="field"><span>Pantallas</span><input id="a_sc" inputmode="numeric" value="${account?.screens || 4}"></label><label class="field"><span>Renueva el</span><input id="a_r" type="date" value="${esc(account?.renews_on || "")}"></label></div>
    <div class="row"><label class="field"><span>Costo mensual (S/)</span><input id="a_c" inputmode="decimal" value="${account ? (account.monthly_cents / 100).toFixed(2) : ""}"></label>
      <label class="field"><span>Estado</span><select id="a_b"><option value="0">Funciona</option><option value="1" ${account?.blocked ? "selected" : ""}>Bloqueada / clave cambiada</option></select></label></div>
    <span class="lbl">Habitaciones</span><div class="tiles" id="a_rooms">${rooms.map((room) => `<button class="tile ${selected.has(room.id) ? "on" : ""}" data-r="${room.id}"><b>${esc(room.number)}</b></button>`).join("")}</div>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="a_ok">Guardar</button></div>`);
  const value = (id) => $(`#${id}`, el).value;
  onClick(el, {
    "[data-r]": (button) => {
      const roomId = +button.dataset.r;
      if (!selected.delete(roomId)) selected.add(roomId);
      button.classList.toggle("on");
    },
    "#a_ok": async () => {
      await api("POST", "/streaming", {
        id: account?.id ?? null, service: value("a_s"), login: value("a_l"), secret: value("a_p") || null, plan: value("a_pl") || null,
        screens: parseInt(value("a_sc"), 10) || 1, renews_on: value("a_r"), monthly_cents: toCents(value("a_c") || "0"),
        blocked: value("a_b") === "1", rooms: [...selected],
      });
      close();
      toast("Cuenta guardada");
      renderStreaming();
      refresh();
    },
  });
}
