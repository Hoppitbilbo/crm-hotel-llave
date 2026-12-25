// Llave — demanda prevista: aviso con triángulo (todas las pantallas) y calendario de la semana y del año.
import { sync } from "/static/avisos.js";
import { api, esc, fail, modal } from "/static/common.js";

const TZ = "America/Lima";
const WORD = { sin_datos: "Sin datos", normal: "Normal", alta: "Alta", critica: "Crítica" };
const MARK = { sin_datos: "", normal: "", alta: "▲", critica: "‼" };
const hh = (h) => `${String(h % 24).padStart(2, "0")}:00`;
const pct = (x) => `${Math.round(x * 100)} %`;
const triangle = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 23 21.5H1z" fill="#fbc02d" stroke="#0b0b0b" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 9v6" stroke="#0b0b0b" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="18" r="1.3" fill="#0b0b0b"/></svg>`;
const date = (d, o) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-PE", { timeZone: "UTC", ...o });

// ---------- aviso ----------
const seen = { get: () => { try { return localStorage.getItem("llave_demanda"); } catch { return null; } }, set: (v) => { try { localStorage.setItem("llave_demanda", v); } catch { /* sin almacenamiento */ } } };
function when(a) {
  const f = (t, o) => new Date(t).toLocaleString("es-PE", { timeZone: TZ, ...o });
  const day = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
  const time = (t) => f(t, { hour: "2-digit", minute: "2-digit", hour12: false }).replace(/^24/, "00");
  return a.now ? `ahora, hasta las ${time(a.end)}` : `${day(a.start) === day(Date.now()) ? "hoy" : "mañana"} de ${time(a.start)} a ${time(a.end)}`;
}
/** Triángulo amarillo que parpadea hasta «Entendido»; luego queda fijo mientras dure la franja. */
export function watch(root, open) {
  let last = "";
  const load = async () => {
    const { alert: a } = await api("GET", "/demand/alert");
    const html = a ? `<div class="demand ${a.level} ${seen.get() === a.start ? "" : "blink"}" role="status">${triangle}
      <button type="button" class="demand-text"><b>${a.level === "critica" ? "Prevista demanda muy alta" : "Prevista alta demanda"}</b><span>${esc(when(a))} · hasta ${pct(a.occupancy)} ocupado</span></button>
      ${seen.get() === a.start ? "" : `<button type="button" class="btn" data-ok>Entendido</button>`}</div>` : "";
    if (html === last) return;
    root.innerHTML = last = html;
    if (!a) return;
    root.querySelector(".demand-text").onclick = () => (open ? open() : modal(`<h3>Prevista alta demanda</h3><p>${esc(when(a))}. Conviene tener las habitaciones limpias antes de esa hora.</p>${a.why.map((w) => `<p>${esc(w)}</p>`).join("")}<div class="actions"><button type="button" class="btn dark" data-close>Listo</button></div>`));
    const ok = root.querySelector("[data-ok]");
    if (ok) ok.onclick = () => { seen.set(a.start); load().catch(fail); };
  };
  const quiet = () => !document.hidden && load().catch(() => {});
  quiet();
  sync().catch(() => {}); // si falla, se reintenta al abrir otra vez
  setInterval(quiet, 5 * 60_000);
  document.addEventListener("visibilitychange", quiet);
}

// ---------- calendario ----------
export async function render(root) {
  const d = await api("GET", "/demand");
  const cell = (day, h, x) => `<td><button type="button" class="dm ${x.level}" data-day="${day}" data-h="${h}" aria-label="${date(day, { weekday: "long", day: "numeric" })} ${hh(h)}: ${WORD[x.level]}">${MARK[x.level]}</button></td>`;
  const list = d.year.filter((x) => x.level === "critica" || x.level === "alta" || x.special).slice(0, 20);
  const months = [...new Set(d.year.map((x) => x.day.slice(0, 7)))];
  const a = d.accuracy;
  const ranges = (x) => x.windows.map(([f, t]) => `${hh(f)}–${hh(t)}`).join(", ");
  root.innerHTML = `<h2 class="sec">Demanda prevista</h2>
    <div class="dm-legend">${["critica", "alta", "normal", "sin_datos"].map((l) => `<span><i class="dm ${l}">${MARK[l]}</i>${WORD[l]}</span>`).join("")}</div>
    ${d.history_days < 22 ? `<div class="panel"><p>Hay ${d.history_days} días de historial. Se necesitan unas 3 semanas de turnos registrados para empezar a prever.</p></div>` : ""}
    <h4 class="sub">Próximos 7 días, hora por hora</h4>
    <div class="panel" role="region" tabindex="0" aria-label="Demanda por hora"><table class="dm-week"><thead><tr><th></th>${Array.from({ length: 24 }, (_, h) => `<th>${h}</th>`).join("")}</tr></thead>
      <tbody>${d.week.map((x) => `<tr><th>${date(x.day, { weekday: "short", day: "numeric" })}${x.special ? `<small>${esc(x.special.name)}</small>` : ""}</th>${x.hours.map((h, i) => cell(x.day, i, h)).join("")}</tr>`).join("")}</tbody></table></div>
    <p data-why class="dm-why" aria-live="polite">Toca una hora o un día para ver el porqué.</p>
    <h4 class="sub">Próximos 12 meses</h4>
    <div class="dm-year">${months.map((m) => { const days = d.year.filter((x) => x.day.startsWith(m)); const pad = (new Date(`${days[0].day}T12:00:00Z`).getUTCDay() + 6) % 7;
      return `<div class="panel"><b>${date(`${m}-01`, { month: "long", year: "numeric" })}</b><div class="dm-month">${["L", "M", "X", "J", "V", "S", "D"].map((w) => `<span>${w}</span>`).join("")}${"<span></span>".repeat(pad)}${days.map((x) =>
        `<button type="button" class="dm ${x.level} ${x.special ? "sp" : ""}" data-day="${x.day}" aria-label="${date(x.day, { day: "numeric", month: "long" })}: ${WORD[x.level]}${x.special ? `, ${esc(x.special)}` : ""}">${+x.day.slice(8)}</button>`).join("")}</div></div>`; }).join("")}</div>
    <h4 class="sub">Próximas fechas para prepararse</h4>
    <div class="panel" role="region" tabindex="0" aria-label="Próximas fechas"><table class="tbl"><thead><tr><th>Día</th><th>Nivel</th><th>Horas</th><th>Motivo</th></tr></thead><tbody>${list.map((x) => `<tr><td>${date(x.day, { weekday: "short", day: "numeric", month: "short" })}</td><td><b>${MARK[x.level]} ${WORD[x.level]}</b></td><td>${ranges(x) || "–"}</td><td>${esc([x.special, ...x.why.slice(1).filter((w) => !x.special || !w.startsWith(x.special))].filter(Boolean).join(" · ") || "patrón de la semana")}</td></tr>`).join("") || `<tr><td colspan="4">Nada fuera de lo normal.</td></tr>`}</tbody></table></div>
    <p class="dark-muted">${a.days ? `Prueba con las últimas ${a.days} jornadas: avisó ${a.warned} horas y ${a.right} fueron de verdad altas; hubo ${a.real} horas altas en total. ` : ""}Son reglas simples: mismo día y hora en las últimas 8 semanas, feriados, días de pago y el año anterior. No conoce conciertos, clima ni obras.</p>`;
  root.onclick = (e) => {
    const b = e.target.closest("[data-day]");
    if (!b) return;
    const y = d.year.find((x) => x.day === b.dataset.day), h = b.dataset.h, x = h == null ? y : d.week.find((w) => w.day === y.day).hours[+h];
    const text = `${date(y.day, { weekday: "long", day: "numeric", month: "long" })}${h == null ? "" : `, ${hh(+h)}`} — ${WORD[x.level]}${x.occupancy == null ? "" : ` (${h == null ? "máximo " : ""}${pct(x.occupancy)} ocupado)`}. ${h == null && ranges(y) ? `Horas: ${ranges(y)}. ` : ""}${[h == null && y.special, ...x.why.map((w) => (h == null ? w.replace("a esta hora", "en su mejor hora") : w))].filter(Boolean).join(" · ")}`;
    if (h != null) root.querySelector("[data-why]").textContent = text;
    else modal(`<p>${esc(text)}</p><div class="actions"><button type="button" class="btn dark" data-close>Listo</button></div>`);
  };
}
