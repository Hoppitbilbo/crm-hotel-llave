// Reloj de la cabecera y cuentas regresivas: todo elemento con data-due muestra lo que falta.
import { $, clockTime, countdown } from "/static/common.js";
import { now } from "/static/recepcion/state.js";

export const paintClock = () => { $("#clock").textContent = clockTime(new Date(now())); };

export function paintCountdowns() {
  document.querySelectorAll("[data-due]").forEach((el) => {
    const left = new Date(el.dataset.due) - now();
    el.textContent = countdown(left);
    el.classList.toggle("over", left < 0);
  });
}
