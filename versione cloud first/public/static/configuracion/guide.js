import { $, api, esc, keyLogo, money, toast } from "/static/common.js";
import { refresh, reloadMe, state } from "/static/recepcion/state.js";
import { openRoom, closeDrawer } from "/static/recepcion/drawer.js";

export const contact = '<a class="trial-contact" href="https://wa.me/51910816017?s=t" target="_blank" rel="noopener noreferrer">WhatsApp ↗</a>';

const group = (first, index) => ({ first, name: ["Estándar", "Superior", "Suite"][index] || "Tipo " + (index+1),
  hours: 3, price: 5000 + index * 2000, count: 4, jacuzzi: false });

export function wizard({initial = false, save, first = 101, types = []} = {}) {
  const dialog = document.createElement("dialog");
  dialog.className = "hotel-wizard";
  dialog.setAttribute("aria-labelledby", "wizardTitle");
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  if (initial) dialog.oncancel = e => e.preventDefault();
  let hotel = initial ? "" : state.me.hotel;
  const groups = [];
  function addGroup(number) {
    const item = group(number, groups.length);
    const used = [...types, ...groups].map(type => type.name.toLowerCase());
    const base = item.name;
    for (let i = 2; used.includes(item.name.toLowerCase()); i++) item.name = base + " " + i;
    groups.push(item);
  }
  addGroup(first);
  let index = 0;
  const range = g => g.count === 1 ? g.first : g.first + " – " + (g.first + g.count - 1);
  function step(n) {
    const g = groups[index];
    const summary = groups.map((item,i) => `<div class="wiz-summary"><span><b>${esc(item.name)} · ${range(item)}</b><br>${item.count} hab. · ${item.hours} h · ${money(item.price)} ${item.jacuzzi ? "· Jacuzzi" : ""}</span>
      <button type="button" data-edit="${i}">Editar</button>${groups.length > 1 ? `<button type="button" data-remove="${i}" aria-label="Quitar ${esc(item.name)}">×</button>` : ""}</div>`).join("");
    dialog.innerHTML = `<aside><div class="wiz-brand">${keyLogo} Llave</div><div class="wiz-art"></div>
      <div class="wiz-caption">${initial ? "Tu hotel, a tu manera." : "Configura tu hotel."}</div></aside>
      <form><div class="wiz-progress">${initial ? "Demo interactiva" : "Asistente"} · ${n+1} de 3</div>
      <progress value="${n+1}" max="3" aria-label="Progreso"></progress>
      <h2 id="wizardTitle">${["¿Cómo se llama tu hotel?", "Arma tus habitaciones", "Todo listo para abrir"][n]}</h2>
      ${n===0 ? `<p>${initial ? "Prueba la recepción, registra cobros y revisa tu caja. Sin crear una cuenta." : "Cambia el nombre comercial y añade habitaciones sin reemplazar las que ya tienes."}</p>
        <label>Nombre del hotel<input name="hotel" placeholder="Ej. Hotel Miraflores" value="${esc(hotel)}" required minlength="2" maxlength="100" autocomplete="off"></label>` : ""}
      ${n===1 ? `<label>Tipo de habitación<input name="type" value="${esc(g.name)}" maxlength="40" required></label>
        <div class="wiz-grid"><label>Primer número<input name="first" type="number" value="${g.first}" required min="1" max="99999999"></label>
        <label>Cantidad<input name="count" type="number" value="${g.count}" required min="1" max="100"></label>
        <label>Duración (horas)<input name="hours" type="number" min="1" max="24" required value="${g.hours}"></label>
        <label>Precio (S/)<input name="price" type="number" min="0.01" max="100000" step="0.01" required value="${g.price/100}"></label></div>
        <label class="wiz-check"><input type="checkbox" name="jacuzzi" ${g.jacuzzi?"checked":""}> Con jacuzzi</label>` : ""}
      ${n===2 ? `<p><b>${esc(hotel)}</b> · ${groups.reduce((sum,x)=>sum+x.count,0)} habitaciones nuevas</p>
        ${summary}${groups.length<10 ? '<button type="button" data-more>+ Añadir otro tipo</button>' : ""}
        <small>TV incluida. Tolerancia de 10 min y S/ 10 por cada 30 min extra. Puedes modificarlo en Configuración.</small>` : ""}
      <div role="alert"></div>
      <div class="wiz-controls">${n ? '<button type="button" data-back>Atrás</button>' : ""}
        <button class="wiz-primary" type="submit">${n===2 ? (initial ? "Abrir mi hotel" : "Guardar y abrir") : "Continuar →"}</button></div>
      ${n===0 && initial ? '<button type="button" data-sample>Explorar un hotel de ejemplo</button><a class="try-clean" href="/limpieza.html">Probar la app de limpieza →</a><small>Usa datos ficticios. La prueba se guarda solo en esta pestaña.</small>' : ""}
      ${!initial ? '<button type="button" data-close>Cancelar</button>' : n===0 ? `<div class="wiz-chat">¿Tienes dudas? ${contact}</div>` : ""}</form>`;
    const form = $("form", dialog);
    const error = $('[role="alert"]', form);
    const commit = async data => {
      for (const el of form.elements) el.disabled = true;
      error.textContent = "Preparando tu hotel…";
      try {
        await save(data);
        dialog.close();
      } catch (e) {
        for (const el of form.elements) el.disabled = false;
        error.textContent = e.message;
      }
    };
    form.onclick = e => {
      const d = e.target.dataset;
      if ("back" in d) {
        if (n === 1 && index > 0 && !groups[index].saved) { groups.pop(); index = 0; step(2); }
        else step(n-1);
      }
      if ("close" in d) dialog.close();
      if ("sample" in d) commit(null);
      if ("edit" in d) { index = Number(d.edit); step(1); }
      if ("remove" in d) { groups.splice(Number(d.remove),1); index = 0; step(2); }
      if ("more" in d) {
        index = groups.length;
        addGroup(Math.max(...groups.map(item => item.first+item.count)));
        step(1);
      }
    };
    form.onsubmit = e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (!n) {
        hotel = data.hotel.trim();
        if (hotel.length < 2) { error.textContent = "Escribe al menos dos caracteres."; return; }
        step(1);
      } else if (n===1) {
        const next = {name:data.type.trim(),first:+data.first,count:+data.count,hours:+data.hours,price:Math.round(+data.price*100),jacuzzi:!!data.jacuzzi};
        const others = groups.filter(item => item!==g);
        if (!next.name || others.some(item => item.name.toLowerCase()===next.name.toLowerCase())) error.textContent = "Elige un nombre de tipo único.";
        else if (others.some(item => item.first < next.first+next.count && next.first < item.first+item.count)) error.textContent = "Hay números repetidos. Revisa el primer número.";
        else if (others.reduce((sum,x)=>sum+x.count,next.count)>100) error.textContent = "Máximo 100 habitaciones por vez.";
        else { groups[index] = { ...next, saved: true }; step(2); }
      } else commit({ hotel, groups: groups.map(({saved, ...fields}) => fields) });
    };
    dialog.scrollTop = 0;
    if (dialog.open) $("input, .wiz-primary",form).focus();
  }
  step(0);
  dialog.showModal();
}

export function renderGuide(root) {
  root.innerHTML = `<div class="panel cfg-panel"><h3>Asistente de inicio</h3>
    <p>Agrega grupos de habitaciones con su precio y duración. Las habitaciones actuales se conservan.</p>
    <button class="btn dark" data-wizard>Configurar habitaciones</button>
    <h3>Recorrido guiado</h3><p>Conoce el tablero, la caja y los informes paso a paso.</p>
    <button class="btn dark" data-tour>Ver tutorial</button>
    ${window.llaveDemo ? `<p>La prueba se guarda en esta pestaña. Clave de administración de ejemplo: rosa1234.</p>
      ${contact} <button class="btn ghost" data-reset>Reiniciar demo</button>` : ""}</div>`;
  $("[data-wizard]",root).onclick = async () => {
    const {rooms, types} = await api("GET","/catalog");
    const first = Math.max(100,...rooms.map(r=>Number(r.number)||0))+1;
    wizard({first, types, save: async data => {
      await api("POST","/settings/wizard",data);
      await reloadMe();
      await refresh();
      location.hash = "tablero";
      toast("Habitaciones agregadas");
    }});
  };
  $("[data-tour]",root).onclick = tour;
  if(window.llaveDemo) $("[data-reset]",root).onclick = () => {
    if(confirm("¿Borrar esta prueba y empezar de nuevo?")) window.llaveDemo.reset();
  };
}

export function tour() {
  if (document.querySelector(".tour-card")) return;
  closeDrawer();
  const card = document.createElement("dialog");
  card.className = "tour-card";
  card.setAttribute("aria-labelledby","tourTitle");
  const spot = document.createElement("div");
  spot.className = "tour-spot";
  card.append(spot);
  document.body.append(card);
  const free = state.board.rooms.find(r => r.state === "libre");
  const steps = [
    ["tablero", "#legend", "Tu recepción de un vistazo", "Los colores indican el estado de cada habitación. Filtra las disponibles o las que necesitan limpieza."],
    ["tablero", free ? `.fob[data-id="${free.id}"]` : ".fob", "Abre una habitación", free
      ? `Selecciona la ${free.number} para elegir una tarifa y registrar la entrada. ${window.llaveDemo ? "Ya tienes un huésped ficticio para probar." : ""}`
      : "Abre una tarjeta para revisar el estado y las acciones disponibles."],
    ["caja", "[data-tab=caja]", "Controla tus cobros", "Revisa ingresos por efectivo, Yape, Plin o tarjeta. Al terminar el turno, cuenta el efectivo y cierra la caja."],
    ["analisis", "[data-tab=analisis]", "Descubre qué funciona", "Compara ingresos y ocupación por periodo. Si acabas de crear el hotel, registra un cobro para ver tus primeros resultados."],
    ["configuracion", "[data-tab=configuracion]", "Ajusta tu hotel", "En Asistente puedes repetir el recorrido. En Gastos e inventario registra compras y facturas. En Personal asigna turnos, roles y accesos."],
  ];
  let index = 0;
  const position = () => {
    const el = $(steps[index][1]);
    const r = (el || $("#tabs")).getBoundingClientRect();
    const pad = 6;
    Object.assign(spot.style, {left:r.left-pad+"px",top:r.top-pad+"px",width:r.width+2*pad+"px",height:r.height+2*pad+"px"});
    const h = card.offsetHeight;
    const y = r.bottom+h+26 < innerHeight ? r.bottom+18 : r.top-h-18;
    card.style.top = Math.max(10, Math.min(innerHeight-h-10,y))+"px";
    card.style.left = Math.max(12, Math.min(innerWidth-card.offsetWidth-12,r.left+r.width/2-card.offsetWidth/2))+"px";
  };
  function show() {
    const [tab,selector,title,body] = steps[index];
    location.hash = tab;
    card.innerHTML = `<div class="wiz-progress">Recorrido · ${index+1} de ${steps.length}</div>
      <h2 id="tourTitle">${title}</h2><p>${esc(body)}</p>
      ${index===1 && free ? '<button data-try>Probar entrada ahora ↗</button>' : ""}
      ${index===4 && window.llaveDemo ? contact : ""}
      <div class="wiz-controls"><button data-skip>Salir</button>${index ? '<button data-prev>Atrás</button>' : ""}
      <button class="wiz-primary" data-next>${index===4 ? "Al tablero" : "Siguiente"}</button></div>`;
    card.append(spot);
    $("[data-next]",card).focus();
    requestAnimationFrame(() => {
      const target = $(selector);
      if (target?.matches(".fob")) target.scrollIntoView({block:"center"});
      else {
        window.scrollTo(0,0);
        target?.scrollIntoView({block:"nearest",inline:"center"});
      }
      position();
    });
  }
  card.onclick = e => {
    const d = e.target.dataset;
    if ("skip" in d) card.close();
    if ("try" in d) { card.close(); openRoom(free.id); }
    if ("prev" in d) { index--; show(); }
    if ("next" in d) {
      if (index === steps.length-1) { card.close(); location.hash = "tablero"; }
      else { index++; show(); }
    }
  };
  window.addEventListener("resize",position);
  window.addEventListener("scroll",position,true);
  card.onclose = () => {
    window.removeEventListener("resize",position);
    window.removeEventListener("scroll",position,true);
    card.remove();
  };
  card.showModal();
  show();
}
