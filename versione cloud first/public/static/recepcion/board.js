// Tablero: alertas, filtro por estado, habitaciones y reportes abiertos.
import { $, INCIDENT_LABEL, api, dayTime, esc, minsAgo, money, onClick, toast } from "/static/common.js";
import { paintCountdowns } from "/static/recepcion/clock.js";
import { openRoom, selectedRoomId } from "/static/recepcion/drawer.js";
import { STATE_LABEL, refresh, state } from "/static/recepcion/state.js";

const THEMED_TYPE_ID = 3;
const NOTE_PREVIEW_CHARS = 48;

const icon = (paths) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICON = {
  door: icon('<path d="M5 20V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v15"/><path d="M2 20h20"/><circle cx="15" cy="12" r="1"/>'),
  bath: icon('<path d="M4 12h16v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-4z"/><path d="M6 12V6a2 2 0 0 1 2-2h3"/>'),
  palm: icon('<path d="M12 21V10"/><path d="M12 10c-3-4-7-3-8 0"/><path d="M12 10c3-4 7-3 8 0"/><path d="M12 10c-2-5 2-7 5-5"/>'),
  person: icon('<circle cx="12" cy="7" r="3"/><path d="M5 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2"/>'),
  eye: icon('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  clock: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  doc: icon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
};

/** Estado elegido en la leyenda; null = todos. */
let filter = null;

export function renderBoard() {
  if (!state.board) return;
  renderAlerts(state.board.alerts);
  renderLegend(state.board.rooms);
  renderRooms(state.board.rooms);
  renderIncidents(state.incidents);
  paintCountdowns();
}

const calm = (text) => `<div class="calm">${text}</div>`;

function renderAlerts(alerts) {
  $("#alerts").innerHTML = alerts.map((alert) => `<button type="button" class="alert ${alert.level}" ${alert.room_id ? `data-room="${alert.room_id}"` : "disabled"}>${alert.level === "alta" ? ICON.eye : ICON.clock}<span>${esc(alert.text)}</span></button>`).join("")
    || calm("Sin alertas. Todo en orden.");
  onClick($("#alerts"), { "[data-room]": (alert) => openRoom(+alert.dataset.room) });
}

function renderLegend(rooms) {
  const option = (value, label, count, style = "") => {
    const selected = (filter ?? "") === value;
    return `<button type="button" data-f="${value}" class="${selected ? "on" : ""}" aria-pressed="${selected}"${style}>${label} <b>${count}</b></button>`;
  };
  $("#legend").innerHTML = option("", "Todos", rooms.length) + Object.entries(STATE_LABEL).map(([value, label]) =>
    option(value, `<i></i>${label}`, rooms.filter((room) => room.state === value).length, ` style="--c:var(--${value})"`)).join("");
  onClick($("#legend"), {
    "[data-f]": (button) => {
      filter = button.dataset.f || null;
      renderBoard();
    },
  });
}

function renderRooms(rooms) {
  $("#rack").innerHTML = rooms.filter((room) => !filter || room.state === filter).map(roomCard).join("") || calm("Ninguna habitación en este estado.");
  onClick($("#rack"), { ".fob": (card) => openRoom(+card.dataset.id) });
}

function renderIncidents(incidents) {
  const rows = incidents.map((incident) => `<div class="report-row"><span class="report-icon">${ICON.doc}</span>
        <div class="report-body">${esc(incident.number)} · ${INCIDENT_LABEL[incident.kind] ?? incident.kind}${incident.note ? " · " + esc(incident.note) : ""} · ${esc(incident.by)}<div class="report-time">${dayTime(incident.created_at)}</div></div>
        <button type="button" class="btn-resolve" data-resolve="${incident.id}">Resuelto</button></div>`).join("");
  $("#below").innerHTML = `<h4 class="rail-heading">Reportes abiertos</h4>${rows || calm("No hay reportes abiertos.")}`;
  onClick($("#below"), {
    "[data-resolve]": async (button) => {
      await api("POST", `/incidents/${button.dataset.resolve}/resolve`);
      toast("Reporte cerrado");
      refresh();
    },
  });
}

// ---------- tarjeta de habitación ----------
function typeIcon(room) {
  if (!room.has_tv) return ICON.person;
  if (room.type_id === THEMED_TYPE_ID) return ICON.palm;
  return room.jacuzzi ? ICON.bath : ICON.door;
}

const minutesSince = (iso) => minsAgo(iso, state.clockOffset);

/** Notas y pie de la tarjeta según el estado de la habitación. */
function cardContent(room) {
  const { stay, cleaning } = room;
  if (room.state === "ocupada" && stay) {
    const notes = [esc(stay.tariff || room.name || room.type)];
    if (stay.charges_cents) notes.push(`Consumo +${money(stay.charges_cents)}`);
    const paid = stay.pay_mode === "adelantado";
    return {
      notes,
      bottom: `<span class="countdown" data-due="${stay.due_at}" data-start="${stay.started_at}"></span>
      <span class="pay-status ${paid ? "paid" : "due"}">${paid ? "Pagado" : "Cobrar al salir"}</span>`,
    };
  }
  if (room.state === "por_limpiar") return { notes: [`Espera ${minutesSince(room.state_since)}'`], bottom: "" };
  if (room.state === "limpiando" && cleaning) {
    const minutes = minutesSince(cleaning.started_at);
    return {
      notes: [`${esc(cleaning.by)} · ${minutes}'`],
      bottom: `<span class="countdown small">${minutes} min</span><span class="pay-status due">En limpieza</span>`,
    };
  }
  if (room.state === "bloqueada") return { notes: [esc((room.note || "Bloqueada").slice(0, NOTE_PREVIEW_CHARS))], bottom: "" };
  return { notes: [esc(room.name || room.type)], bottom: "" };
}

function roomCard(room) {
  const { notes, bottom } = cardContent(room);
  if (room.incidents) notes.push(`<span class="alert-note">${room.incidents} ${room.incidents === 1 ? "reporte abierto" : "reportes abiertos"}</span>`);
  const tv = room.has_tv ? `<div class="badges"><span class="badge-stream ${room.streaming}" title="Streaming: ${esc(room.streaming)}">TV</span></div>` : "";
  return `<button type="button" class="fob ${selectedRoomId() === room.id ? "sel" : ""}" data-id="${room.id}" data-state="${room.state}" style="--c:var(--${room.state})">
    <div><div class="card-top"><span class="room-id">${typeIcon(room)}${esc(room.number)}</span><span class="status-pill">${STATE_LABEL[room.state]}</span></div>
    <div class="card-divider"></div>
    <div class="card-notes">${notes.join("<br>")}</div>${tv}</div>
    <div class="card-bottom">${bottom}</div>
  </button>`;
}
