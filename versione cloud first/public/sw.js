// Llave — avisos con la app cerrada. No guarda páginas ni datos: solo muestra la notificación.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const time = (t) => new Date(t).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Lima" });
async function show() {
  // el aviso llega vacío: el texto se pide a Llave. Sin sesión o sin red, un texto general
  let title = "⚠️ Prevista alta demanda", body = "Abre Llave para ver a qué hora.";
  try {
    const r = await fetch("/api/demand/alert", { credentials: "same-origin" });
    if (r.ok) {
      const { alert: a } = await r.json();
      if (a) { if (a.level === "critica") title = "⚠️ Prevista demanda muy alta"; body = `De ${time(a.start)} a ${time(a.end)}. Ten las habitaciones listas antes.`; }
      else { title = "Llave"; body = "Los avisos funcionan. Ahora no se prevé alta demanda."; }
    }
  } catch { /* texto general */ }
  await self.registration.showNotification(title, { body, icon: "/icon-192.png", badge: "/icon-192.png", tag: "demanda", renotify: true, vibrate: [200, 100, 200], lang: "es" });
}
self.addEventListener("push", (e) => e.waitUntil(show()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((l) => (l[0] ? l[0].focus() : self.clients.openWindow("/"))));
});
