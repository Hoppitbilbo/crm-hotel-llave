import { api, esc, toast, fail, modal, minsAgo, countdown, keyLogo, hotelMenu } from "/static/common.js";
import { watch } from "/static/demanda.js";

const app = document.getElementById("app");
const S = { me: null, view: "home", cid: null, data: null, ans: {}, incidents: [], used: {}, poll: null, clock: null };
const REASONS = ["Falta insumo", "Daño", "No hubo tiempo"];
const KINDS = [["dano", "Daño"], ["faltante", "Falta algo"], ["objeto", "Objeto olvidado"], ["tv", "TV / streaming"], ["otro", "Otro"]];
const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* sin almacenamiento */ } },
};

async function init() {
  S.me = await api("GET", "/me");
  document.getElementById("logo").innerHTML = keyLogo;
  hotelMenu(document.getElementById("hotelMenu"), S.me);
  watch(document.getElementById("demand"));
  home();
}

// ---------- cola ----------
async function home() {
  S.view = "home";
  clearInterval(S.clock);
  const q = await api("GET", "/cleaning/queue");
  const mine = q.in_progress.find((c) => c.mine);
  const others = q.in_progress.filter((c) => !c.mine);
  const greet = new Date().getHours() < 12 ? "Buen día" : new Date().getHours() < 19 ? "Buenas tardes" : "Buenas noches";
  app.innerHTML = `
    <p class="hello">${greet}, ${esc(S.me.name)}</p>
    <p class="sub">${q.to_clean.length ? `${q.to_clean.length} por limpiar · ${q.free_count} libres` : `${q.free_count} habitaciones libres`}</p>
    ${mine ? `<div class="card mine"><div class="n ${mine.number.length > 3 ? "long" : ""}">${esc(mine.number)}</div><div><b>Tu limpieza en curso</b><div class="t">${mine.minutes} min</div></div>
      <button class="mid go" data-go="${mine.cleaning_id}">Seguir</button></div>` : ""}
    ${q.free_count === 0 && q.to_clean.length ? `<div class="banner"><b>No hay cuartos libres</b>Hay clientes esperando: empieza por la que lleva más tiempo.</div>` : ""}
    ${q.to_clean.length ? q.to_clean.map((r, i) => `<div class="card ${i === 0 && r.priority ? "hot" : ""}">
        <div class="n ${r.number.length > 3 ? "long" : ""}">${esc(r.number)}</div>
        <div><div>${r.jacuzzi ? '<span class="badge j">jacuzzi</span>' : ""}<span class="t">${esc(r.name || r.type)}</span></div><div class="w">espera ${r.waiting_min} min</div></div>
        <button class="mid ${mine ? "" : "go"}" data-start="${r.id}" ${mine ? "disabled" : ""}>Empezar</button></div>`).join("")
      : `<div class="empty"><b>TODO LIMPIO</b>No hay habitaciones por limpiar.</div>`}
    ${others.length ? `<h3 class="sec">Limpiando ahora</h3><p class="others">${others.map((o) => `${esc(o.number)} · ${esc(o.by)} (${o.minutes}')`).join("<br>")}</p>` : ""}
    <h3 class="sec">¿Algo raro?</h3>
    <button class="mid" id="orphan" ${mine ? "disabled" : ""} style="width:100%">Encontré usada una habitación “libre”</button>`;
  app.onclick = async (e) => {
    const s = e.target.closest("[data-start]"), g = e.target.closest("[data-go]");
    try {
      if (s) { s.disabled = true; const r = await api("POST", "/cleaning/start", { room_id: +s.dataset.start }); openChecklist(r.cleaning_id); }
      if (g) openChecklist(+g.dataset.go);
      if (e.target.id === "orphan") orphanFlow(q.free_rooms);
    } catch (err) { fail(err); home(); }
  };
  clearInterval(S.poll);
  // con la pantalla apagada no se consulta el servidor (ahorra datos y batería)
  S.poll = setInterval(() => S.view === "home" && !document.hidden && home().catch(() => {}), 10000);
}

function orphanFlow(rooms) {
  let pick = null;
  const m = modal(`<h3>Habitación usada</h3><p>Si una habitación figura libre pero alguien la usó, avísalo aquí. Le llega al dueño como posible turno no registrado.</p>
    <div class="pick">${rooms.map((r) => `<button data-r="${r.id}">${esc(r.number)}</button>`).join("")}</div>
    <input id="on" placeholder="Qué encontraste (opcional)">
    <div class="actions"><button class="btn ghost mid" data-close>Cancelar</button><button class="mid go" id="ook">Avisar y limpiar</button></div>`);
  m.el.querySelector(".pick").onclick = (e) => {
    const b = e.target.closest("[data-r]");
    if (!b) return;
    pick = +b.dataset.r;
    m.el.querySelectorAll(".pick button").forEach((x) => x.classList.toggle("on", x === b));
  };
  m.el.querySelector("#ook").onclick = async () => {
    if (!pick) return toast("Elige la habitación", true);
    try { const r = await api("POST", "/cleaning/orphan", { room_id: pick, note: m.el.querySelector("#on").value }); m.close(); openChecklist(r.cleaning_id); } catch (e) { fail(e); }
  };
}

// ---------- checklist ----------
async function openChecklist(id) {
  S.view = "check";
  clearInterval(S.poll);
  S.cid = id;
  S.data = await api("GET", `/cleaning/${id}`);
  const saved = store.get("llave-limpieza-" + id) || {};
  S.ans = saved.ans || {};
  S.incidents = saved.incidents || [];
  S.used = saved.used || {};
  drawChecklist();
  clearInterval(S.clock);
  S.clock = setInterval(() => {
    const c = document.getElementById("clk");
    if (c) c.textContent = countdown(Date.now() - new Date(S.data.started_at)).replace("+", "");
  }, 1000);
}
const save = () => store.set("llave-limpieza-" + S.cid, { ans: S.ans, incidents: S.incidents, used: S.used });

function drawChecklist() {
  const d = S.data;
  const items = d.items;
  const done = items.filter((i) => answered(i)).length;
  app.innerHTML = `
    <div class="head"><div><div class="n">${esc(d.number)}</div><div class="sub" style="margin:4px 0 0">${esc([d.name || d.type, d.jacuzzi ? "jacuzzi" : ""].filter(Boolean).join(" · "))}</div></div>
      <div style="text-align:right"><div class="clock" id="clk">${minsAgo(d.started_at)}:00</div><div class="sub" style="margin:0">limpiando</div></div></div>
    ${d.orphan ? `<div class="banner"><b>Aviso enviado</b>El dueño ya sabe que esta habitación estaba usada sin turno.</div>` : ""}
    ${items.map(itemHtml).join("")}
    <h3 class="sec">Reportar algo</h3>
    ${S.incidents.map((x, i) => `<div class="inc"><span><b>${KINDS.find((k) => k[0] === x.kind)[1]}:</b> ${esc(x.note)}</span><button class="link" data-rminc="${i}">quitar</button></div>`).join("")}
    <button class="mid" id="addinc" style="width:100%">+ Daño, faltante u objeto olvidado</button>
    ${d.amenities.length ? `<h3 class="sec">Insumos que usaste</h3>${d.amenities.map((a) => `<div class="inc"><span>${esc(a.name)}</span>
      <span class="stepper"><button data-u="${a.id}" data-d="-1">−</button><b>${S.used[a.id] || 0}</b><button data-u="${a.id}" data-d="1">+</button></span></div>`).join("")}` : ""}
    <p style="text-align:center"><button class="link" id="back">Volver a la lista</button></p>
    <div class="foot"><div class="inner"><div class="progress"><i style="width:${(done / items.length) * 100}%"></i></div>
      <button class="big go" id="finish" ${done < items.length ? "disabled" : ""}>Terminar · ${done}/${items.length}</button>
      <small>${done < items.length ? "Responde todos los puntos para terminar" : "Listo para devolver la habitación"}</small></div></div>`;
  app.onclick = onCheckClick;
  app.oninput = (e) => {
    const r = e.target.closest("[data-reason]");
    if (r) { const id = +r.dataset.reason; S.ans[id] = { ...S.ans[id], reason: r.value }; save(); refreshFoot(); }
  };
  app.onchange = (e) => { const f = e.target.closest("[data-file]"); if (f) uploadPhoto(+f.dataset.file, f.files[0]); };
}

const answered = (i) => {
  const a = S.ans[i.id];
  if (!a?.status) return false;
  return a.status !== "no_hecho" || (a.reason || "").trim().length >= 3;
};

function refreshFoot() {
  const items = S.data.items, done = items.filter(answered).length;
  const b = document.getElementById("finish");
  b.disabled = done < items.length;
  b.textContent = `Terminar · ${done}/${items.length}`;
  document.querySelector(".progress i").style.width = (done / items.length) * 100 + "%";
}

function itemHtml(i) {
  const a = S.ans[i.id] || {};
  const photos = S.data.photos.filter((p) => p.item_id === i.id);
  const btn = (st, label) => `<button class="${st} ${a.status === st ? "on" : ""}" data-ans="${i.id}" data-st="${st}">${label}</button>`;
  return `<div class="item ${a.status || ""}">
    <div class="q">${i.critical ? '<span class="badge c">obligatorio</span>' : ""}${esc(i.label)}</div>
    <div class="tri">${btn("hecho", "Hecho")}${btn("no_hecho", "No")}${btn("no_aplica", "No aplica")}</div>
    ${a.status === "no_hecho" ? `<div class="why"><div class="chips">${REASONS.map((r) => `<button data-qr="${i.id}" class="${a.reason === r ? "on" : ""}">${r}</button>`).join("")}</div>
      <input class="inp" data-reason="${i.id}" placeholder="¿Por qué no se hizo?" value="${esc(a.reason || "")}">
      ${i.critical ? `<small style="color:#d64a3a">Punto obligatorio: la habitación quedará bloqueada hasta resolverlo.</small>` : ""}</div>` : ""}
    ${i.photo ? `<div class="photo-row">${photos.map((p) => `<img src="/api/photos/${p.id}" alt="foto" loading="lazy" decoding="async">`).join("")}
      <label class="photo-btn">Foto<input type="file" accept="image/*" capture="environment" data-file="${i.id}" hidden></label></div>` : ""}
  </div>`;
}

async function onCheckClick(e) {
  const t = e.target;
  const ans = t.closest("[data-ans]"), qr = t.closest("[data-qr]"), u = t.closest("[data-u]"), rm = t.closest("[data-rminc]");
  if (ans) { const id = +ans.dataset.ans; S.ans[id] = { ...S.ans[id], status: ans.dataset.st }; save(); return drawChecklist(); }
  if (qr) { const id = +qr.dataset.qr; S.ans[id] = { ...S.ans[id], reason: qr.textContent }; save(); return drawChecklist(); }
  if (u) { const id = +u.dataset.u; S.used[id] = Math.max(0, (S.used[id] || 0) + +u.dataset.d); save(); return drawChecklist(); }
  if (rm) { S.incidents.splice(+rm.dataset.rminc, 1); save(); return drawChecklist(); }
  if (t.id === "back") return home();
  if (t.id === "addinc") return addIncident();
  if (t.id === "finish") return finish(t);
}

function addIncident() {
  let kind = "dano";
  const m = modal(`<h3>Reportar</h3><div class="chips" id="kinds">${KINDS.map(([k, l]) => `<button data-k="${k}" class="${k === kind ? "on" : ""}">${l}</button>`).join("")}</div>
    <p></p><input id="inote" placeholder="Ej.: lámpara del velador no prende">
    <div class="actions"><button class="mid" data-close>Cancelar</button><button class="mid go" id="iok">Agregar</button></div>`);
  m.el.querySelector("#kinds").onclick = (e) => {
    const b = e.target.closest("[data-k]");
    if (!b) return;
    kind = b.dataset.k;
    m.el.querySelectorAll("#kinds button").forEach((x) => x.classList.toggle("on", x === b));
  };
  m.el.querySelector("#iok").onclick = () => {
    const note = m.el.querySelector("#inote").value.trim();
    if (note.length < 3) return toast("Describe qué pasó", true);
    S.incidents.push({ kind, note }); save(); m.close(); drawChecklist();
  };
}

/** Reduce la foto en el teléfono antes de subirla: lado mayor 1024 px, WEBP (o JPG si el navegador
 *  no sabe crear WEBP, como Safari). Una foto de 3–5 MB queda en unos 60–120 KB. */
function shrink(file, max = 1024) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      const webp = c.toDataURL("image/webp", 0.6);
      resolve(webp.startsWith("data:image/webp") ? webp : c.toDataURL("image/jpeg", 0.65));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

async function uploadPhoto(itemId, file) {
  if (!file) return;
  try {
    const data = await shrink(file);
    const r = await api("POST", `/cleaning/${S.cid}/photo`, { item_id: itemId, data });
    S.data.photos.push({ id: r.photo_id, item_id: itemId });
    toast("Foto guardada");
    drawChecklist();
  } catch (e) { fail(e); }
}

async function finish(btn) {
  btn.disabled = true;
  try {
    const results = S.data.items.map((i) => ({ item_id: i.id, status: S.ans[i.id].status, reason: S.ans[i.id].reason || null }));
    const used = Object.entries(S.used).filter(([, q]) => q > 0).map(([id, qty]) => ({ product_id: +id, qty }));
    const r = await api("POST", `/cleaning/${S.cid}/finish`, { results, incidents: S.incidents, used });
    store.del("llave-limpieza-" + S.cid);
    clearInterval(S.clock);
    const ok = r.result === "libre";
    app.onclick = null;
    app.innerHTML = `<div class="result ${ok ? "ok" : "bad"}"><div class="n">${esc(S.data.number)}</div>
      <p>${ok ? "Lista para vender. ¡Gracias!" : "Quedó bloqueada: avisamos a recepción."}</p>
      ${!ok ? `<p class="sub">${r.failed_critical.map(esc).join("<br>")}</p>` : ""}
      <button class="big" id="next">Siguiente habitación</button></div>`;
    document.getElementById("next").onclick = home;
  } catch (e) { fail(e); btn.disabled = false; }
}

init().catch(fail);
