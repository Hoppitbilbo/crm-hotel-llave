// Registro de acciones, solo lectura.
import { $, api, dayTime, esc } from "/static/common.js";

const LIST_LIMIT = 300;
/** Acciones que el dueño debería mirar: salen en rojo. */
const SENSITIVE_ACTIONS = ["menor_bloqueado", "limpieza_sin_turno", "anulacion", "condonacion"];

export async function renderAudit() {
  const { audit } = await api("GET", `/audit?limit=${LIST_LIMIT}`);
  $("#v-registro").innerHTML = `<h2 class="sec">Registro</h2><p class="dark-muted">Cada acción con usuario, hora y habitación. No se puede editar ni borrar.</p>
    <div class="panel" style="overflow-x:auto"><table class="tbl"><thead><tr><th>Hora</th><th>Usuario</th><th>Acción</th><th>Hab.</th><th>Detalle</th></tr></thead><tbody>
    ${audit.map(auditRow).join("")}</tbody></table></div>`;
}

const auditRow = ({ at, user, action, room, detail }) => `<tr><td class="mono">${dayTime(at)}</td><td>${esc(user)}</td>
      <td><span class="st-chip ${SENSITIVE_ACTIONS.includes(action) ? "rechazado" : "aceptado"}">${esc(action.replaceAll("_", " "))}</span></td>
      <td class="mono">${esc(room || "")}</td><td>${esc(detail)}</td></tr>`;
