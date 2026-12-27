// Tipos de habitación, cada uno con sus habitaciones y sus tarifas.
import { api, esc, money, onClick, toCents, toast } from "/static/common.js";
import { checkField, confirmModal, field, formModal, moneyField, numberField, selectField } from "/static/configuracion/form.js";
import { refresh } from "/static/recepcion/state.js";

const DEFAULT_TARIFF = { kind: "bloque", minutes: 180, extra_block_min: 30, extra_price_cents: 1000, tolerance_min: 10 };
const MAX_RANGE = 100;

/** "101-105, 201, C1" → ["101", …, "105", "201", "C1"] */
function parseNumbers(text) {
  return text.split(/[\s,;]+/).filter(Boolean).flatMap((part) => {
    const range = /^(\d+)-(\d+)$/.exec(part);
    if (!range) return [part];
    const from = +range[1], to = +range[2];
    if (to < from || to - from >= MAX_RANGE) throw new Error(`Rango no válido: ${part}`);
    return Array.from({ length: to - from + 1 }, (_, i) => String(from + i).padStart(range[1].length, "0"));
  });
}

const duration = ({ kind, minutes }) => (kind === "pernocte" ? "hasta las 08:00" : minutes % 60 ? `${minutes} min` : `${minutes / 60} h`);

const roomChip = (room) => `<button type="button" class="dbtn" data-room="${room.id}" aria-label="Editar habitación ${esc(room.number)}">${esc(room.number)}${room.name ? ` · ${esc(room.name)}` : ""}</button>`;
const tariffRow = (tariff) => `<tr><td>${esc(tariff.name)}</td><td>${duration(tariff)}</td><td class="r mono">${money(tariff.price_cents)}</td>
  <td>${money(tariff.extra_price_cents)} cada ${tariff.extra_block_min} min</td><td class="r"><button type="button" class="dbtn" data-tariff="${tariff.id}" aria-label="Editar tarifa ${esc(tariff.name)}">Editar</button></td></tr>`;

function typePanel(type, rooms, tariffs) {
  const traits = [type.jacuzzi && "jacuzzi", type.has_tv && "TV"].filter(Boolean).join(" · ");
  return `<div class="panel" data-type="${type.id}"><div class="cfg-head"><h3>${esc(type.name)}</h3><span class="muted">${traits}</span>
      <button type="button" class="dbtn" data-edit-type="${type.id}">Editar tipo</button></div>
    <h4 class="sub">Habitaciones</h4><div class="cfg-chips">${rooms.map(roomChip).join("") || '<span class="muted">Ninguna todavía.</span>'}
      <button type="button" class="dbtn go" data-new-room="${type.id}">+ Habitaciones</button></div>
    <h4 class="sub">Tarifas</h4>${tariffs.length
      ? `<table class="tbl"><thead><tr><th>Nombre</th><th>Duración</th><th class="r">Precio</th><th>Tiempo extra</th><th></th></tr></thead><tbody>${tariffs.map(tariffRow).join("")}</tbody></table>`
      : '<div class="note-box bad">Sin tarifas: no se puede vender ninguna habitación de este tipo.</div>'}
    <button type="button" class="dbtn go" data-new-tariff="${type.id}" style="margin-top:12px">+ Tarifa</button></div>`;
}

export async function renderRooms(root) {
  const { types, rooms, tariffs } = await api("GET", "/catalog");
  const inactive = rooms.filter((room) => !room.active);
  root.innerHTML = `<div class="cfg-stack">${types.map((type) => typePanel(type,
      rooms.filter((room) => room.active && room.type_id === type.id), tariffs.filter((tariff) => tariff.type_id === type.id))).join("")}
    <div><button type="button" class="dbtn go" id="newType">+ Tipo de habitación</button></div>
    ${inactive.length ? `<div class="panel"><h4 class="sub">Habitaciones desactivadas</h4><p class="muted">Toca una para volver a usarla.</p><div class="cfg-chips">${inactive.map(roomChip).join("")}</div></div>` : ""}</div>`;

  const reload = async (message) => { toast(message); await Promise.all([renderRooms(root), refresh()]); };
  const byId = (list, id) => list.find((item) => item.id === +id);
  const typeOptions = types.map((type) => [type.id, type.name]);
  const remove = (title, text, path, message) => confirmModal(title, text, "Quitar", async () => { await api("POST", path); await reload(message); });

  onClick(root, {
    "[data-room]": ({ dataset }) => editRoom(byId(rooms, dataset.room), typeOptions, reload, remove),
    "[data-new-room]": ({ dataset }) => newRooms(byId(types, dataset.newRoom), reload),
    "[data-tariff]": ({ dataset }) => editTariff(byId(tariffs, dataset.tariff), reload, remove),
    "[data-new-tariff]": ({ dataset }) => editTariff({ ...DEFAULT_TARIFF, type_id: +dataset.newTariff }, reload, remove),
    "[data-edit-type]": ({ dataset }) => editType(byId(types, dataset.editType), reload, remove),
    "#newType": () => editType({ has_tv: true }, reload, remove),
  });
}

/** Botón «Quitar» dentro de un formulario de edición: cierra y pide confirmación. */
const removeButton = (what) => `<button type="button" class="btn danger cfg-remove" data-close data-remove>Quitar ${what}</button>`;
function onRemove(ask) {
  document.querySelector(".modal [data-remove]")?.addEventListener("click", ask);
}

function newRooms(type, reload) {
  formModal(`Nuevas habitaciones · ${type.name}`, `${field("Números", "numbers", "", 'required placeholder="101-110, 201"', "Una, varias separadas por comas, o un rango.")}
    ${field("Nombre (opcional)", "name", "", 'maxlength="40" placeholder="ej. Selva"')}`, async ({ numbers, name }) => {
    const { created } = await api("POST", "/rooms", { numbers: parseNumbers(numbers), name: name || null, type_id: type.id });
    await reload(created === 1 ? "Habitación creada" : `${created} habitaciones creadas`);
  });
}

function editRoom(room, typeOptions, reload, remove) {
  formModal(room.active ? `Habitación ${room.number}` : `Reactivar ${room.number}`, `<div class="row">${field("Número", "number", room.number, 'required maxlength="8"')}
    ${selectField("Tipo", "type_id", typeOptions, room.type_id)}</div>${field("Nombre (opcional)", "name", room.name, 'maxlength="40"')}${room.active ? removeButton("habitación") : ""}`, async ({ number, type_id, name }) => {
    await api("POST", `/rooms/${room.id}`, { number, type_id: +type_id, name: name || null });
    await reload("Habitación guardada");
  });
  onRemove(() => remove(`Quitar ${room.number}`, "Deja de aparecer en el tablero. Su historial se conserva y puedes reactivarla.", `/rooms/${room.id}/delete`, "Habitación quitada"));
}

function editTariff(tariff, reload, remove) {
  formModal(tariff.id ? "Editar tarifa" : "Nueva tarifa", `<div class="row">${field("Nombre", "name", tariff.name, 'required maxlength="40" placeholder="ej. 3 horas"')}
      ${selectField("Tipo", "kind", [["bloque", "Por horas"], ["pernocte", "Pernocte (hasta las 08:00)"]], tariff.kind)}</div>
    <div class="row">${numberField("Duración (minutos)", "minutes", tariff.minutes, 5, 10080)}${moneyField("Precio (S/)", "price", tariff.price_cents)}</div>
    <div class="row">${numberField("Tiempo extra: cada (min)", "extra_block_min", tariff.extra_block_min, 5, 1440)}${moneyField("Precio de cada bloque extra (S/)", "extra_price", tariff.extra_price_cents)}</div>
    ${numberField("Tolerancia sin cobrar (min)", "tolerance_min", tariff.tolerance_min, 0, 120)}
    ${tariff.id ? '<p class="muted">Quien ya está dentro paga la tarifa con la que entró.</p>' + removeButton("tarifa") : ""}`, async (data) => {
    await api("POST", "/tariffs", {
      id: tariff.id, type_id: tariff.type_id, name: data.name, kind: data.kind, minutes: +(data.minutes ?? tariff.minutes), price_cents: toCents(data.price),
      extra_block_min: +data.extra_block_min, extra_price_cents: toCents(data.extra_price), tolerance_min: +data.tolerance_min,
    });
    await reload("Tarifa guardada");
  });
  // un pernocte no tiene duración: el campo se apaga (y no viaja en el formulario)
  const { kind, minutes } = document.querySelector(".modal form").elements;
  const syncKind = () => { minutes.disabled = kind.value === "pernocte"; };
  kind.addEventListener("change", syncKind);
  syncKind();
  onRemove(() => remove(`Quitar ${tariff.name}`, "Ya no se podrá elegir al entregar una llave.", `/tariffs/${tariff.id}/delete`, "Tarifa quitada"));
}

function editType(type, reload, remove) {
  formModal(type.id ? "Editar tipo" : "Nuevo tipo de habitación", `${field("Nombre", "name", type.name, 'required maxlength="40" placeholder="ej. Suite"')}
    ${checkField("Tiene jacuzzi", "jacuzzi", type.jacuzzi)}${checkField("Tiene TV", "has_tv", type.has_tv)}
    <p class="muted">Cambian los puntos de la limpieza y el control de streaming.</p>${type.id ? removeButton("tipo") : ""}`, async ({ name, jacuzzi, has_tv }) => {
    await api("POST", "/room-types", { id: type.id, name, jacuzzi: !!jacuzzi, has_tv: !!has_tv });
    await reload("Tipo guardado");
  });
  onRemove(() => remove(`Quitar ${type.name}`, "Se quitan también sus tarifas. Solo se puede si no tiene habitaciones ni turnos.", `/room-types/${type.id}/delete`, "Tipo quitado"));
}
