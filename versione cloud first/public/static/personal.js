// Llave — Personal: equipo, pagos, llaves y recordatorios (administración). Recepción solo ve Llaves y Quejas.
// Se carga solo al abrir la pestaña. La sección va en la dirección: #personal/pagos
import { api, esc, money, toCents, dayTime, toast, fail, modal, todayISO, docTypes } from "/static/common.js";
import { act, actions, amount, chip, field, form, input, select, table } from "/static/forms.js";

const $ = (s, el = document) => el.querySelector(s);
const SECTIONS = { equipo: ["Equipo", team], pagos: ["Pagos", payroll], premios: ["Premios", awards], quejas: ["Quejas", complaints], llaves: ["Llaves", keys], recordatorios: ["Recordatorios", reminders] };
const ROLE = { admin: "Administración", recepcion: "Recepción", limpieza: "Limpieza" };
const CONTRACT = [["planilla", "Planilla"], ["honorarios", "Recibo por honorarios"], ["otro", "Otro"]];
const METHOD = [["efectivo", "Efectivo"], ["yape", "Yape"], ["plin", "Plin"], ["transferencia", "Transferencia"]];
const CONCEPT = [["horas", "Jornales y horas extra (+)"], ["bono", "Bono (+)"], ["gratificacion", "Gratificación (+)"], ["cts", "CTS (+)"], ["liquidacion", "Liquidación (+)"], ["descuento", "Descuento (−)"]];
const KIND = { ...Object.fromEntries(CONCEPT.map(([k, l]) => [k, l.replace(/ \(.\)$/, "")])), pago: "Pago", adelanto: "Adelanto" };
const CATEGORY = [["sunat", "SUNAT"], ["planilla", "Planilla"], ["municipal", "Municipalidad y licencias"], ["seguros", "Seguros"], ["otros", "Otros"]];
const REPEAT = [["nunca", "No se repite"], ["mensual", "Cada mes"], ["trimestral", "Cada 3 meses"], ["semestral", "Cada 6 meses"], ["anual", "Cada año"]];
const KEY_STATUS = [["activa", "Activa"], ["perdida", "Perdida"], ["baja", "De baja"]];
const SEVERITY = [["leve", "Leve"], ["grave", "Grave"]];
const label = (list, k) => (list.find(([x]) => x === k) || [k, k])[1];

let month = todayISO().slice(0, 7);
let admin = false;

export async function render(root, section, role) {
  admin = role === "admin";
  const mine = admin ? Object.keys(SECTIONS) : ["llaves", "quejas"];
  const cur = mine.includes(section) ? section : mine[0];
  root.innerHTML = `<h2 class="sec">${admin ? "Personal" : "Llaves y quejas"}</h2>
    <nav class="tabs ps-nav" aria-label="Secciones de Personal">${mine.map((k) =>
      `<button type="button" data-sec="${k}" class="${k === cur ? "on" : ""}" ${k === cur ? 'aria-current="page"' : ""}>${SECTIONS[k][0]}</button>`).join("")}</nav>
    <div data-body></div>`;
  $(".ps-nav", root).onclick = (e) => { const b = e.target.closest("[data-sec]"); if (b) location.hash = `personal/${b.dataset.sec}`; };
  const body = $("[data-body]", root);
  const load = () => SECTIONS[cur][1](body, load).catch(fail);
  await load();
}

// ---------- equipo ----------
async function team(root, reload) {
  const d = await api("GET", "/staff");
  const by = (id) => d.employees.find((e) => e.id === id);
  root.innerHTML = `<p class="dark-muted">La ficha es de la persona; el usuario es su acceso a Llave. Al cesar a alguien, su acceso se cierra al momento.</p>
    ${table("Equipo", ["Nombre", "Contrato", ">Sueldo", "Acceso", ">Llaves", ""], d.employees.map((e) => `<tr style="${e.ended_on ? "opacity:.6" : ""}">
      <td><b>${esc(e.name)}</b><br><small class="dark-muted">${esc(e.position)}${e.phone ? ` · ${esc(e.phone)}` : ""}</small></td>
      <td>${esc(label(CONTRACT, e.contract))}<br><small class="dark-muted">${e.ended_on ? `cesó el ${e.ended_on}` : `desde ${e.hired_on}${e.contract_ends_on ? ` · hasta ${e.contract_ends_on}` : ""}`}</small></td>
      <td class="r">${money(e.salary_cents)}</td>
      <td>${e.username ? `<span class="mono">${esc(e.username)}</span> · ${esc(ROLE[e.role] || e.role)}<br><small class="dark-muted">${e.access ? (e.last_login ? `último ingreso ${dayTime(e.last_login)}` : "nunca ha entrado") : "sin acceso"}</small>` : `<span class="dark-muted">sin usuario</span>`}</td>
      <td class="r">${e.keys || ""}</td>
      <td class="r ps-acts">${act("edit", "Editar", e.id)} ${e.ended_on ? act("undo", "Anular cese", e.id) : act("end", "Cesar", e.id, "warn")}</td></tr>`), "Todavía no hay fichas.")}
    <p>${act("new", "+ Nueva ficha", "", "go")} <a class="btn" href="#usuarios">Usuarios y roles</a></p>
    ${d.unlinked.length ? `<div class="note-box">Pueden entrar a Llave y no tienen ficha: ${d.unlinked.map((u) => `<b>${esc(u.name)}</b> (${esc(ROLE[u.role] || u.role)})`).join(", ")}.</div>` : ""}`;
  actions(root, {
    new: () => editEmployee(null, {}, d, reload),
    edit: async (id) => editEmployee(by(id), await api("GET", `/staff/${id}/private`), d, reload),
    end: (id) => {
      const e = by(id);
      form(`Cesar a ${e.name}`, `<p>${e.access ? `Su usuario <b>${esc(e.username)}</b> deja de funcionar ahora mismo.` : "No tiene acceso activo."} El sueldo del mes se calcula hasta la fecha de cese.</p>
        ${e.keys ? `<div class="note-box bad">Tiene ${e.keys} ${e.keys === 1 ? "llave" : "llaves"} sin devolver.</div>` : ""}
        ${field("Último día de trabajo", input("day", todayISO(), `type="date" required min="${e.hired_on}" max="${todayISO()}"`))}`, {
        ok: "Cesar", danger: true, reload, save: (v) => api("POST", `/staff/${id}/end`, { ended_on: v.day }),
        done: (r) => `Cese registrado${r.access_revoked ? " · acceso cerrado" : ""}${r.keys.length ? ` · faltan llaves: ${esc(r.keys.join(", "))}` : ""}`,
      });
    },
    undo: (id) => form(`Anular el cese de ${by(id).name}`, `<p>La ficha vuelve a estar activa. Su acceso no se abre solo: actívalo en Usuarios.</p>`, {
      ok: "Anular cese", done: "Cese anulado", reload, save: () => api("POST", `/staff/${id}/end`, { ended_on: null }),
    }),
  });
}

function editEmployee(e, priv, d, reload) {
  const users = [["", "Sin usuario"], ...d.unlinked.map((u) => [u.id, `${u.name} · ${ROLE[u.role] || u.role}`])];
  if (e?.user_id && !users.some(([k]) => k === e.user_id)) users.push([e.user_id, `${e.username} · ${ROLE[e.role] || e.role}`]);
  const hired = e?.hired_on ?? todayISO();
  const now = todayISO().slice(0, 7);
  form(e ? "Editar ficha" : "Nueva ficha", `
    <div class="row">${field("Nombre completo", input("name", e?.name, "required maxlength=80"))}${field("Cargo", input("position", e?.position, "required maxlength=60"))}</div>
    <div class="row">${field("Usuario de Llave", select("user_id", users, e?.user_id))}${field("Teléfono", input("phone", e?.phone, `type="tel" maxlength=20`))}</div>
    <div class="row">${field("Fecha de ingreso", input("hired_on", hired, `type="date" required`))}${field("Contrato", select("contract", CONTRACT, e?.contract))}</div>
    ${field("Fin de contrato (vacío = indefinido)", input("contract_ends_on", e?.contract_ends_on, `type="date"`))}
    <div class="row">${field("Sueldo mensual (S/)", amount("salary", e?.salary_cents))}${field("Retención ONP/AFP (%)", input("pension", e ? e.pension_bp / 100 : "0", `inputmode="decimal" required pattern="\\d{1,2}([.,]\\d{1,2})?" title="Ej. 13 para ONP; en AFP, el total de tu boleta"`))}</div>
    ${field("Sueldo y retención valen desde el mes", input("pay_from", hired.slice(0, 7) > now ? hired.slice(0, 7) : now, `type="month" required pattern="\\d{4}-\\d{2}" title="AAAA-MM"`))}
    <p class="dark-muted">Los meses anteriores conservan el sueldo que tenían.</p>
    <span class="lbl">Datos privados (se guardan cifrados)</span>
    <div class="row">${field("Documento", select("doc_type", docTypes.map((x) => [x, x]), priv.doc_type))}${field("Número", input("doc", priv.doc, "maxlength=12"))}</div>
    ${field("Banco y cuenta", input("bank", priv.bank, "maxlength=80"))}
    ${field("Contacto de emergencia", input("emergency", priv.emergency, "maxlength=120"))}
    ${field("Nota", input("note", e?.note, "maxlength=300"))}`, {
    done: "Ficha guardada", reload,
    save: (v) => api("POST", "/staff", {
      id: e?.id ?? null, name: v.name, position: v.position, user_id: v.user_id ? +v.user_id : null, phone: v.phone, hired_on: v.hired_on,
      contract: v.contract, contract_ends_on: v.contract_ends_on || null, salary_cents: toCents(v.salary), pension_bp: toCents(v.pension),
      pay_from: v.pay_from, note: v.note, private: { doc_type: v.doc_type, doc: v.doc, bank: v.bank, emergency: v.emergency },
    }),
  });
}

// ---------- pagos ----------
async function payroll(root, reload) {
  const d = await api("GET", `/payroll?month=${month}`);
  const by = (id) => d.rows.find((r) => r.id === id);
  const sum = (k) => d.rows.reduce((s, r) => s + r[k], 0);
  const items = d.rows.flatMap((r) => r.items.map((i) => ({ ...i, name: r.name })));
  root.innerHTML = `<div class="ps-month">${field("Mes", `<input class="inp" type="month" name="month" value="${month}" required>`)}</div>
    <p>Se paga el <b>${d.pay_on}</b> · avisa ${d.payday.notice_days} d antes ${act("payday", "Cambiar día de pago")}</p>
    <div class="kpis"><div class="kpi"><span>A pagar</span><b>${money(sum("due_cents"))}</b><small>neto del mes</small></div>
      <div class="kpi"><span>Pagado</span><b>${money(sum("paid_cents"))}</b><small>pagos y adelantos</small></div>
      <div class="kpi ${sum("pending_cents") > 0 ? "bad" : ""}"><span>Pendiente</span><b>${money(sum("pending_cents"))}</b><small>${d.rows.filter((r) => r.pending_cents > 0).length} personas</small></div>
      <div class="kpi"><span>Retención ONP/AFP</span><b>${money(sum("pension_cents"))}</b><small>por declarar y pagar aparte</small></div></div>
    <div class="ps-gap">${table("Pagos del mes", ["Persona", ">Sueldo", ">Extras", ">Descuentos", ">Pensión", ">Neto", ">Pagado", ">Pendiente", ""], d.rows.map((r) => `<tr>
      <td><b>${esc(r.name)}</b><br><small class="dark-muted">${esc(r.position)}${r.ended_on ? ` · cesó el ${r.ended_on}` : ""}</small></td>
      <td class="r">${money(r.salary_cents)}</td><td class="r">${money(r.extras_cents)}</td><td class="r">${money(r.discounts_cents)}</td><td class="r">${money(r.pension_cents)}</td>
      <td class="r"><b>${money(r.due_cents)}</b></td><td class="r">${money(r.paid_cents)}</td>
      <td class="r">${r.pending_cents > 0 ? `<b style="color:var(--bad)">${money(r.pending_cents)}</b>` : r.pending_cents < 0 ? `${money(-r.pending_cents)} de más` : chip("aceptado", "Pagado")}</td>
      <td class="r ps-acts">${r.pending_cents > 0 ? act("pay", "Pagar", r.id, "go") : ""} ${act("concept", "+ Concepto", r.id)}</td></tr>`), "Nadie tiene sueldo registrado en este mes. Crea las fichas en Equipo.")}</div>
    <h4 class="sub">Movimientos del mes</h4>
    ${table("Movimientos del mes", ["Fecha", "Persona", "Concepto", ">Monto", "Medio", "Registró", ""], items.map((i) => `<tr><td class="mono">${i.day}</td><td>${esc(i.name)}</td>
      <td>${esc(KIND[i.kind])}${i.note ? `<br><small class="dark-muted">${esc(i.note)}</small>` : ""}</td><td class="r">${i.kind === "descuento" ? "− " : ""}${money(i.amount_cents)}</td><td>${i.method ? esc(label(METHOD, i.method)) : ""}</td>
      <td>${esc(i.by)}</td><td class="r">${act("del", "Borrar", i.id, "warn")}</td></tr>`), "Sin movimientos.")}
    <p class="dark-muted">Cálculo orientativo: sueldo por días sobre 30, más extras, menos descuentos y retención de pensión (sobre sueldo, horas y bonos). No calcula renta de quinta, EsSalud, gratificación ni CTS: esos montos los da tu contador.
      Cada pago entra solo en los gastos de Análisis. No toca la caja: si pagas con efectivo del cajón, explícalo en el cierre.</p>`;
  $("[name=month]", root).onchange = (e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) { month = e.target.value; reload(); } };
  const post = (r, v, kind) => api("POST", "/payroll", { employee_id: r.id, month: d.month, kind, amount_cents: toCents(v.amount), day: v.day, method: v.method ?? null, note: v.note });
  const common = `${field("Fecha", input("day", todayISO(), `type="date" required max="${todayISO()}"`))}${field("Nota", input("note", "", "maxlength=120"))}`;
  actions(root, {
    payday: () => form("Día de pago", `<p>El aviso sale en las Alertas del Tablero mientras falte pagar a alguien.</p>
      <div class="row">${field("Día del mes (31 = último)", input("day", d.payday.day, `type="number" min="1" max="31" required`))}${field("Avisar (días antes)", input("notice_days", d.payday.notice_days, `type="number" min="0" max="30" required`))}</div>`, {
      done: "Día de pago guardado", reload, save: (v) => api("POST", "/payroll/payday", { day: +v.day, notice_days: +v.notice_days }),
    }),
    pay: (id) => {
      const r = by(id);
      form(`Pagar a ${r.name} · ${d.month}`, `<p>Pendiente: <b>${money(r.pending_cents)}</b></p>
        <div class="row">${field("Tipo", select("kind", [["pago", "Pago de sueldo"], ["adelanto", "Adelanto"]]))}${field("Medio de pago", select("method", METHOD))}</div>
        ${field("Monto (S/)", amount("amount", r.pending_cents))}${common}`, { ok: "Registrar pago", done: "Pago registrado", reload, save: (v) => post(r, v, v.kind) });
    },
    concept: (id) => {
      const r = by(id);
      form(`Concepto de ${r.name} · ${d.month}`, `<p>Cambia lo que se le debe este mes. Todavía no es un pago.</p>
        ${field("Concepto", select("kind", CONCEPT))}${field("Monto (S/)", amount("amount"))}${common}`, { done: "Concepto registrado", reload, save: (v) => post(r, v, v.kind) });
    },
    del: (id) => {
      const i = items.find((x) => x.id === id);
      form("¿Borrar este movimiento?", `<p>${esc(KIND[i.kind])} · ${esc(i.name)} · ${money(i.amount_cents)}</p><p class="dark-muted">${i.method ? "Se borra también su gasto. " : ""}Queda anotado en el Registro.</p>`,
        { ok: "Borrar", danger: true, done: "Movimiento borrado", reload, save: () => api("POST", `/payroll/${id}/delete`) });
    },
  });
}

// ---------- premios de limpieza ----------
async function awards(root, reload) {
  const d = await api("GET", `/awards?month=${month}`);
  const by = (id) => d.rows.find((r) => r.id === id);
  const off = !d.rules.bonus_cents && !d.rules.best_cents;
  const prize = (r, k, cents, text) => r.given[k] ? chip("aceptado", `${text} ${money(r.given[k])}`) : cents > 0 ? act(k, `Dar ${text.toLowerCase()} ${money(cents)}`, r.id, "go") : "";
  root.innerHTML = `<div class="ps-month">${field("Mes", `<input class="inp" type="month" name="month" value="${month}" required>`)}</div>
    <p>Bono <b>${money(d.rules.bonus_cents)}</b> · mejor del mes <b>${money(d.rules.best_cents)}</b> · mínimo ${d.rules.min_cleanings} limpiezas ${act("rules", "Cambiar reglas")}</p>
    ${off ? `<div class="note-box">Los puntos ya se calculan. Para proponer premios, pon los montos en «Cambiar reglas».</div>` : ""}
    ${d.closed ? "" : `<p class="dark-muted">El mes sigue abierto: los puntos pueden cambiar. Lo que ya se dio no cambia.</p>`}
    ${table("Premios de limpieza", ["Persona", ">Puntos", ">Limpiezas", ">Promedio", ">Lentas", ">Incompletas", ">Quejas", ">Reportes", ""], d.rows.map((r) => `<tr>
      <td><b>${esc(r.name)}</b>${r.best ? ` ${chip("activa", "Mejor del mes")}` : ""}</td>
      <td class="r"><b style="${r.score < 75 ? "color:var(--bad)" : ""}">${r.cleanings ? r.score : "–"}</b></td><td class="r">${r.cleanings}</td><td class="r">${r.avg_min == null ? "–" : `${r.avg_min} min`}</td>
      <td class="r">${r.slow}</td><td class="r">${r.incomplete}</td>
      <td class="r">${r.leve + r.grave ? `${r.leve} leves · ${r.grave} graves` : "0"}${r.pending ? `<br><a href="#personal/quejas">${r.pending} por revisar</a>` : ""}</td><td class="r">${r.reports}</td>
      <td class="r ps-acts">${r.enough ? `${prize(r, "bono", r.bonus_cents, "Bono")} ${prize(r, "premio", r.best_cents, "Premio")}` : `<small class="dark-muted">faltan ${d.rules.min_cleanings - r.cleanings} limpiezas</small>`}</td></tr>`), "Nadie de limpieza con ficha y usuario en este mes.")}
    <div class="note-box"><b>Cómo se calcula.</b> Se empieza con 100 puntos. Lentas (más de ${d.limit_min} min): hasta −20 según qué parte del total son. Incompletas (algún punto «no hecho»): hasta −20 igual.
      Queja confirmada: −10 leve, −25 grave. Reportes de daños u objetos: +1 cada uno, hasta +5. Desde 90 puntos, bono entero; desde 75, la mitad. El premio es para la mejor con 90 o más.</div>`;
  $("[name=month]", root).onchange = (e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) { month = e.target.value; reload(); } };
  const give = (award, key, text) => (id) => {
    const r = by(id);
    form(`${text} para ${r.name}`, `<p><b>${money(r[key])}</b> · ${r.score}/100 puntos en ${d.month}. Se suma a lo que se le debe en Pagos.</p>${d.closed ? "" : `<p class="dark-muted">El mes aún no termina.</p>`}`, {
      ok: `Dar ${money(r[key])}`, done: `${text} registrado en Pagos`, reload,
      save: () => api("POST", "/awards", { employee_id: id, month: d.month, award, amount_cents: r[key] }),
    });
  };
  actions(root, {
    bono: give("bono", "bonus_cents", "Bono"), premio: give("premio", "best_cents", "Premio"),
    rules: () => form("Reglas de premios", `<p>Con 0 no se propone ese premio.</p>
      <div class="row">${field("Bono entero (S/)", amount("bonus", d.rules.bonus_cents))}${field("Mejor del mes (S/)", amount("best", d.rules.best_cents))}</div>
      ${field("Limpiezas mínimas en el mes", input("min", d.rules.min_cleanings, `type="number" min="1" max="1000" required`))}`, {
      done: "Reglas guardadas", reload, save: (v) => api("POST", "/awards/rules", { bonus_cents: toCents(v.bonus), best_cents: toCents(v.best), min_cleanings: +v.min }),
    }),
  });
}

// ---------- quejas ----------
async function complaints(root, reload) {
  const d = await api("GET", "/complaints");
  const STATUS = { pendiente: ["pendiente", "Por revisar"], confirmada: ["rechazado", "Confirmada"], descartada: ["anulado", "Descartada"] };
  root.innerHTML = `<p class="dark-muted">${admin ? "Solo las quejas que confirmas quitan puntos." : "Registra lo que dice el huésped. El administrador la revisa. Aquí ves las que registraste tú."}</p>
    ${table("Quejas", ["Fecha", "Persona", "Queja", "Estado", ...(admin ? [""] : [])], d.complaints.map((q) => `<tr><td class="mono">${q.day}</td><td>${esc(q.person)}${q.room ? `<br><small class="dark-muted">habitación ${esc(q.room)}</small>` : ""}</td>
      <td>${esc(q.note)}<br><small class="dark-muted">${esc(label(SEVERITY, q.severity))} · registró ${esc(q.by)}</small></td><td>${chip(...STATUS[q.status])}</td>
      ${admin ? `<td class="r ps-acts">${q.status !== "confirmada" ? act("yes", "Confirmar", q.id, "warn") : ""} ${q.status !== "descartada" ? act("no", "Descartar", q.id) : ""}</td>` : ""}</tr>`), "Sin quejas.")}
    <p>${act("new", "+ Registrar queja", "", "go")}</p>`;
  const review = (status, text) => async (id) => { await api("POST", `/complaints/${id}/review`, { status }); toast(text); await reload(); };
  actions(root, {
    yes: review("confirmada", "Queja confirmada"), no: review("descartada", "Queja descartada"),
    new: () => form("Registrar queja de limpieza", `
      <div class="row">${field("Habitación", select("room_id", [["", "Sin habitación"], ...d.rooms.map((r) => [r.id, r.number])]))}${field("Fecha", input("day", todayISO(), `type="date" required max="${todayISO()}"`))}</div>
      ${field("Persona", select("employee_id", [["", "Quien limpió esa habitación"], ...d.people.map((p) => [p.id, p.name])]))}
      ${field("Gravedad", select("severity", SEVERITY))}
      ${field("Qué pasó (sin datos del huésped)", input("note", "", "required minlength=3 maxlength=300"))}`, {
      ok: "Registrar", reload, done: (r) => `Queja registrada · ${esc(r.person)}`,
      save: (v) => api("POST", "/complaints", { room_id: v.room_id ? +v.room_id : null, employee_id: v.employee_id ? +v.employee_id : null, day: v.day, severity: v.severity, note: v.note }),
    }),
  });
}

// ---------- llaves ----------
async function keys(root, reload) {
  const d = await api("GET", "/keys");
  const by = (id) => d.keys.find((k) => k.id === id);
  const out = d.keys.filter((k) => k.holder).length;
  root.innerHTML = `<p class="dark-muted">Una fila por cada llave física: dos copias son dos códigos. ${out} entregadas de ${d.keys.filter((k) => k.status === "activa").length} activas.</p>
    ${table("Llaves", ["Código", "Abre", "La tiene", ""], d.keys.map((k) => `<tr style="${k.status === "baja" ? "opacity:.6" : ""}"><td class="mono"><b>${esc(k.code)}</b></td>
      <td>${esc(k.label)}${k.room ? `<br><small class="dark-muted">habitación ${esc(k.room)}</small>` : ""}</td>
      <td>${k.holder ? `${esc(k.holder)}${k.holder_ended ? ` ${chip("rechazado", "ya no trabaja aquí")}` : ""}<br><small class="dark-muted">desde ${dayTime(k.given_at)}</small>`
        : k.status === "activa" ? chip("aceptado", "En su sitio") : chip(k.status === "perdida" ? "rechazado" : "anulado", label(KEY_STATUS, k.status))}</td>
      <td class="r ps-acts">${k.holder ? `${act("back", "Devuelta", k.id, "go")} ${act("lost", "Perdida", k.id, "warn")}` : k.status === "activa" ? act("give", "Entregar", k.id, "go") : ""}
        ${admin ? `${act("hist", "Historial", k.id)} ${act("edit", "Editar", k.id)}` : ""}</td></tr>`), "Todavía no hay llaves registradas.")}
    ${admin ? `<p>${act("new", "+ Nueva llave", "", "go")}</p>` : ""}`;
  const edit = (k) => form(k ? `Editar llave ${k.code}` : "Nueva llave", `
    <div class="row">${field("Código (el de la etiqueta)", input("code", k?.code, "required maxlength=20 autocapitalize=characters spellcheck=false"))}
      ${field("Habitación", select("room_id", [["", "Ninguna"], ...d.rooms.map((r) => [r.id, r.number])], k?.room_id))}</div>
    ${field("Qué abre", input("label", k?.label, "required maxlength=80"))}
    ${k && !k.holder ? field("Estado", select("status", KEY_STATUS, k.status)) : ""}`, {
    done: "Llave guardada", reload,
    save: (v) => api("POST", "/keys", { id: k?.id ?? null, code: v.code, label: v.label, room_id: v.room_id ? +v.room_id : null, status: v.status ?? k?.status ?? "activa" }),
  });
  actions(root, {
    new: () => edit(null),
    edit: (id) => edit(by(id)),
    give: (id) => {
      if (!d.people.length) return toast("Crea antes la ficha de la persona en Equipo", true);
      form(`Entregar llave ${by(id).code}`, field("A quién", select("employee_id", d.people.map((p) => [p.id, p.name]))), {
        ok: "Entregar", done: "Entrega registrada", reload, save: (v) => api("POST", `/keys/${id}/give`, { employee_id: +v.employee_id }),
      });
    },
    back: async (id) => { await api("POST", `/keys/${id}/return`, { lost: false }); toast("Devolución registrada"); await reload(); },
    lost: (id) => form(`¿Llave ${by(id).code} perdida?`, `<p>Queda escrito que la tenía ${esc(by(id).holder)}. Valora cambiar la cerradura.</p>`, {
      ok: "Marcar perdida", danger: true, done: "Pérdida registrada", reload, save: () => api("POST", `/keys/${id}/return`, { lost: true }),
    }),
    hist: async (id) => {
      const h = await api("GET", `/keys/${id}/history`);
      modal(`<h3>Historial de ${esc(h.code)}</h3>${table("Historial", ["Persona", "Entregada", "Devuelta"], h.loans.map((l) => `<tr><td>${esc(l.name)}</td><td class="mono">${dayTime(l.given_at)}</td>
        <td class="mono">${l.returned_at ? `${dayTime(l.returned_at)}${l.outcome === "perdida" ? " · perdida" : ""}` : "la tiene"}</td></tr>`), "Nunca se ha entregado.")}
        <div class="actions"><button type="button" class="btn dark" data-close>Listo</button></div>`);
    },
  });
}

// ---------- recordatorios ----------
/** Próxima fecha entre las indicadas ("MM-DD"). */
const upcoming = (...days) => {
  const t = todayISO(), y = +t.slice(0, 4);
  return [y, y + 1].flatMap((yy) => days.map((d) => `${yy}-${d}`)).filter((d) => d >= t).sort()[0];
};
// Sin fecha donde depende del RUC, de la AFP o del local: la pone el administrador.
const TEMPLATES = [
  ["Declaración mensual IGV y Renta", "sunat", "mensual", "", 5, "Fecha según el último dígito del RUC (cronograma SUNAT)."],
  ["PLAME: planilla electrónica, ONP y EsSalud", "planilla", "mensual", "", 5, "Mismo cronograma SUNAT que la declaración mensual."],
  ["Pago de AFP (AFPnet)", "planilla", "mensual", "", 4, "Primeros 5 días hábiles del mes siguiente."],
  // julio → diciembre no son 6 meses: dos recordatorios anuales
  ["Gratificación de julio", "planilla", "anual", upcoming("07-15"), 15, "Hasta el 15 de julio. Confirma con tu contador si tu régimen (p. ej. microempresa) la exige."],
  ["Gratificación de diciembre", "planilla", "anual", upcoming("12-15"), 15, "Hasta el 15 de diciembre. Confirma con tu contador si tu régimen (p. ej. microempresa) la exige."],
  ["Depósito de CTS", "planilla", "semestral", upcoming("05-15", "11-15"), 15, "Hasta el 15 de mayo y el 15 de noviembre. Confirma con tu contador si tu régimen la exige."],
  ["Declaración anual de Renta", "sunat", "anual", "", 30, "Fecha según el cronograma anual de SUNAT."],
  ["Arbitrios e impuesto predial", "municipal", "trimestral", "", 10, "Fechas de tu municipalidad."],
  ["Renovar certificado ITSE", "municipal", "nunca", "", 45, "Fecha escrita en el certificado."],
];

async function reminders(root, reload) {
  const d = await api("GET", "/reminders");
  const by = (id) => d.reminders.find((r) => r.id === id);
  const state = (r) => r.days_left < 0 ? chip("vencida", `venció hace ${-r.days_left} d`) : r.days_left === 0 ? chip("vencida", "vence hoy")
    : chip(r.days_left <= r.notice_days ? "por_vencer" : "activa", `en ${r.days_left} d`);
  root.innerHTML = `<p class="dark-muted">Cuando se acerca la fecha, el aviso aparece en las Alertas del Tablero de los administradores.</p>
    ${table("Recordatorios", ["Vence", "Qué", "Se repite", ""], d.reminders.map((r) => `<tr><td class="mono">${r.due_on}<br>${state(r)}</td>
      <td><b>${esc(r.title)}</b><br><small class="dark-muted">${esc(label(CATEGORY, r.category))}${r.note ? ` · ${esc(r.note)}` : ""}</small></td>
      <td>${esc(label(REPEAT, r.repeat))}<br><small class="dark-muted">avisa ${r.notice_days} d antes</small></td>
      <td class="r ps-acts">${act("done", "Hecho", r.id, "go")} ${act("edit", "Editar", r.id)} ${act("del", "Quitar", r.id, "warn")}</td></tr>`), "Todavía no hay recordatorios.")}
    <p>${act("new", "+ Nuevo recordatorio", "", "go")}</p>
    ${d.done.length ? `<h4 class="sub">Hechos</h4>${table("Recordatorios hechos", ["Vencía", "Qué", "Hecho", "Por"], d.done.map((x) => `<tr><td class="mono">${x.due_on}</td><td>${esc(x.title)}</td><td class="mono">${dayTime(x.done_at)}</td><td>${esc(x.by)}</td></tr>`), "")}` : ""}`;
  const edit = (r) => {
    const f = form(r ? "Editar recordatorio" : "Nuevo recordatorio", `
      ${r ? "" : field("Empezar desde", select("tpl", [["", "En blanco"], ...TEMPLATES.map((t, i) => [i, t[0]])]))}
      ${field("Título", input("title", r?.title, "required maxlength=100"))}
      <div class="row">${field("Categoría", select("category", CATEGORY, r?.category))}${field("Se repite", select("repeat", REPEAT, r?.repeat))}</div>
      <div class="row">${field("Vence el", input("due_on", r?.due_on, `type="date" required`))}${field("Avisar (días antes)", input("notice_days", r?.notice_days ?? 5, `type="number" min="0" max="90" required`))}</div>
      ${field("Nota", input("note", r?.note, "maxlength=300"))}`, {
      done: "Recordatorio guardado", reload,
      save: (v) => api("POST", "/reminders", { id: r?.id ?? null, title: v.title, category: v.category, repeat: v.repeat, due_on: v.due_on, notice_days: +v.notice_days, note: v.note }),
    });
    if (!r) f.tpl.onchange = () => {
      const t = TEMPLATES[f.tpl.value];
      if (t) ["title", "category", "repeat", "due_on", "notice_days", "note"].forEach((k, i) => { f.elements[k].value = t[i]; });
    };
  };
  actions(root, {
    new: () => edit(null),
    edit: (id) => edit(by(id)),
    done: (id) => {
      const r = by(id);
      form(`Hecho: ${r.title}`, r.next_due ? `<p>Vencía el ${r.due_on}. Revisa la próxima fecha: SUNAT y otros la cambian cada mes.</p>${field("Próximo vencimiento", input("next", r.next_due, `type="date" required`))}`
        : `<p>Vencía el ${r.due_on}. No se repite: pasa a Hechos.</p>`, {
        ok: "Marcar hecho", done: (o) => o.next_due ? `Hecho · próximo ${o.next_due}` : "Hecho", reload,
        save: (v) => api("POST", `/reminders/${id}/done`, { due_on: r.due_on, next_on: v.next || null }),
      });
    },
    del: (id) => form("¿Quitar este recordatorio?", `<p>${esc(by(id).title)}</p><p class="dark-muted">Ya no avisará. Los vencimientos hechos se conservan.</p>`, {
      ok: "Quitar", danger: true, done: "Recordatorio quitado", reload, save: () => api("POST", `/reminders/${id}/delete`),
    }),
  });
}
