// Usuarios: lista y formulario (solo administración).
import { $, api, esc, modal, onClick, toast } from "/static/common.js";

const ROLES = { recepcion: "Recepción", limpieza: "Limpieza", admin: "Administración" };
const DEFAULT_ROLE = "limpieza";

export async function renderUsers() {
  const { users } = await api("GET", "/users");
  const view = $("#v-usuarios");
  view.innerHTML = `<h2 class="sec">Usuarios</h2>
    <p class="dark-muted">Cada persona entra con su usuario y su contraseña. Limpieza solo ve la app de limpieza.</p>
    <div class="panel" style="overflow-x:auto"><table class="tbl"><thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Teléfono</th><th>Estado</th><th></th></tr></thead><tbody>
    ${users.map(userRow).join("")}</tbody></table></div>
    <button class="dbtn go" id="newUser" style="margin-top:12px">+ Nuevo usuario</button>`;
  onClick(view, {
    "[data-user]": (button) => editUser(users.find((user) => user.id === +button.dataset.user)),
    "#newUser": () => editUser(null),
  });
}

const userRow = (user) => `<tr style="${user.active ? "" : "opacity:.55"}"><td>${esc(user.name)}</td><td class="mono">${esc(user.username)}</td><td>${esc(ROLES[user.role] ?? user.role)}</td><td class="mono">${user.phone ? `+${esc(user.phone)}` : "—"}</td>
      <td>${user.active ? "Activo" : "Sin acceso"}</td><td class="r"><button class="dbtn" data-user="${user.id}">Editar</button></td></tr>`;

const activeCheckbox = (user) => `<label style="display:flex;gap:8px;align-items:center;min-height:48px"><input type="checkbox" id="u_a" ${user.active ? "checked" : ""} style="width:24px;height:24px"> Puede entrar</label>`;

/** user null = usuario nuevo. */
function editUser(user) {
  const role = user?.role || DEFAULT_ROLE;
  const { el, close } = modal(`<h3>${user ? "Editar usuario" : "Nuevo usuario"}</h3>
    <div class="row"><label class="field"><span>Nombre</span><input id="u_n" value="${esc(user?.name || "")}" autocomplete="off"></label>
      <label class="field"><span>Usuario</span><input id="u_u" value="${esc(user?.username || "")}" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" placeholder="ej. maria"></label></div>
    <div class="row"><label class="field"><span>Contraseña ${user ? "(vacío = no cambiar)" : "(mínimo 8)"}</span><input id="u_p" type="password" autocomplete="new-password"></label>
      <label class="field"><span>Rol</span><select id="u_r">${Object.entries(ROLES).map(([value, label]) => `<option value="${value}" ${role === value ? "selected" : ""}>${label}</option>`).join("")}</select></label></div>
    <label class="field"><span>Celular con WhatsApp (para escribirle o llamarle)</span><input id="u_t" type="tel" inputmode="tel" autocomplete="off" value="${user?.phone ? `+${esc(user.phone)}` : ""}" placeholder="987 654 321"></label>
    ${user ? activeCheckbox(user) : ""}
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="u_ok">Guardar</button></div>`);
  onClick(el, {
    "#u_ok": async () => {
      await api("POST", "/users", {
        id: user?.id, name: $("#u_n", el).value, username: $("#u_u", el).value.trim().toLowerCase(),
        role: $("#u_r", el).value, phone: $("#u_t", el).value, active: user ? $("#u_a", el).checked : true, password: $("#u_p", el).value || null,
      });
      close();
      toast("Usuario guardado");
      renderUsers();
    },
  });
}
