// Usuarios: lista y formulario (solo administración).
import { $, api, esc, modal, money, toCents, onClick, toast } from "/static/common.js";

import { state } from "/static/recepcion/state.js";
const ROLES = { recepcion: "Recepción", limpieza: "Limpieza", admin: "Administración" };
const DEFAULT_ROLE = "limpieza";

export async function renderUsers() {
  const { users } = await api("GET", "/users");
  const view = $("#v-usuarios");
  view.innerHTML = `<h2 class="sec">Personal · RR. HH.</h2>
    <p class="dark-muted">Registra a tu equipo con o sin acceso. El cargo describe el trabajo y el rol controla los permisos. El sueldo es informativo, sin cargos automáticos en gastos.</p>
    <div class="panel staff-table" style="overflow-x:auto"><table class="tbl"><thead><tr><th>Nombre y cargo</th><th>Ingreso</th><th>Turno</th><th>Sueldo mensual</th><th>Usuario</th><th>Rol</th><th>Teléfono</th><th>Estado</th><th></th></tr></thead><tbody>
    ${users.map(userRow).join("")}</tbody></table></div>
    <button class="dbtn go" id="newUser" style="margin-top:12px">+ Nuevo empleado</button>`;
  onClick(view, {
    "[data-user]": (button) => editUser(users.find((user) => user.id === +button.dataset.user)),
    "#newUser": () => editUser(null),
  });
}

const userRow = (user) => `<tr style="${user.active ? "" : "opacity:.55"}"><td><b>${esc(user.name)}</b><br>${esc(user.position || "")}</td><td>${esc(user.hired_on || "—")}</td><td>${esc(user.work_shift || "—")}</td>
      <td>${user.salary_cents == null ? "—" : money(user.salary_cents)}</td><td class="mono">${esc(user.username)}</td><td>${esc(ROLES[user.role] ?? user.role)}</td><td class="mono">${user.phone ? `+${esc(user.phone)}` : "—"}</td>
      <td>${user.active ? "Activo" : "Sin acceso"}</td><td class="r"><button class="dbtn" data-user="${user.id}">Editar</button></td></tr>`;

const activeCheckbox = (user) => `<label style="display:flex;gap:8px;align-items:center;min-height:48px"><input type="checkbox" id="u_a" ${user.active ? "checked" : ""} style="width:24px;height:24px"> Puede entrar</label>`;

/** user null = usuario nuevo. */
function editUser(user) {
  const role = user?.role || DEFAULT_ROLE;
  const { el, close } = modal(`<h3>${user ? "Editar empleado" : "Nuevo empleado"}</h3>
    <div class="row"><label class="field"><span>Nombre</span><input id="u_n" value="${esc(user?.name || "")}" autocomplete="off"></label>
      <label class="field"><span>Usuario</span><input id="u_u" value="${esc(user?.username || "")}" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" placeholder="ej. maria"></label></div>
    <div class="row"><label class="field"><span>Contraseña ${user?.active ? "(vacío = no cambiar)" : "(mínimo 8 al dar acceso)"}</span><input id="u_p" ${user?.id === state.me.id ? 'disabled placeholder="Cambia tu clave en el menú personal"' : ""} type="password" autocomplete="new-password"></label>
      <label class="field"><span>Rol</span><select id="u_r">${Object.entries(ROLES).map(([value, label]) => `<option value="${value}" ${role === value ? "selected" : ""}>${label}</option>`).join("")}</select></label></div>
    <label class="field"><span>Celular con WhatsApp (para escribirle o llamarle)</span><input id="u_t" type="tel" inputmode="tel" autocomplete="off" value="${user?.phone ? `+${esc(user.phone)}` : ""}" placeholder="987 654 321"></label>
    <div class="row"><label class="field"><span>Cargo</span><input id="u_position" maxlength="80" value="${esc(user?.position || "")}" placeholder="Ej. Gobernanta"></label>
      <label class="field"><span>Fecha de ingreso</span><input type="date" id="u_hired" value="${esc(user?.hired_on || "")}"></label></div>
    <div class="row"><label class="field"><span>Turno habitual</span><input id="u_shift" maxlength="80" value="${esc(user?.work_shift || "")}" placeholder="Lun–sáb 8:00–16:00"></label>
      <label class="field"><span>Sueldo mensual (S/)</span><input id="u_salary" type="number" min="0" step="0.01" value="${user?.salary_cents == null ? "" : user.salary_cents/100}"></label></div>
    ${activeCheckbox(user ?? {active:true})}
    <small>Desmarca «Puede entrar» para registrar sin acceso. Puedes asignar usuario y contraseña más adelante.</small>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="u_ok">Guardar</button></div>`);
  onClick(el, {
    "#u_ok": async () => {
      if (!$("#u_salary",el).reportValidity()) return;
      await api("POST", "/users", {
        position: $("#u_position",el).value, hired_on: $("#u_hired",el).value, work_shift: $("#u_shift",el).value,
        salary_cents: $("#u_salary",el).value === "" ? null : toCents($("#u_salary",el).value),
        id: user?.id, name: $("#u_n", el).value, username: $("#u_u", el).value.trim().toLowerCase(),
        role: $("#u_r", el).value, phone: $("#u_t", el).value, active: $("#u_a", el).checked, password: $("#u_p", el).value || null,
      });
      close();
      toast("Ficha guardada");
      renderUsers();
    },
  });
}
