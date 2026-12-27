// Reglas de trabajo: tiempos y conservación de fotos.
import { $, api, toast } from "/static/common.js";
import { errorLine, numberField, onSubmit } from "/static/configuracion/form.js";

export async function renderRules(root) {
  const { rules } = await api("GET", "/settings");
  root.innerHTML = `<div class="panel cfg-panel"><form>
    ${numberField("Tiempo máximo de limpieza (minutos)", "limpieza_max_min", rules.limpieza_max_min, 5, 240, "Si se pasa, sale una alerta en el tablero.")}
    ${numberField("Avisar antes del vencimiento (minutos)", "aviso_vencimiento_min", rules.aviso_vencimiento_min, 1, 120)}
    ${numberField("Guardar las fotos de limpieza (días)", "fotos_dias", rules.fotos_dias, 0, 3650, "Las más antiguas se borran para siempre, salvo si hay un reporte abierto. 0 = no borrar nunca.")}
    ${errorLine}<button type="submit" class="btn dark">Guardar</button></form></div>`;
  onSubmit($("form", root), async (data) => {
    await api("POST", "/settings/rules", Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Number(value)])));
    toast("Reglas guardadas");
  });
}
