# Llave

[**Prueba Llave en tu navegador**](https://llave-hotel-demo.vercel.app/) · Crea tus habitaciones o explora un hotel de ejemplo. Sin registro. Usa solo datos ficticios.

*Español · [Italiano](README.it.md)*

**Sistema de gestión para hoteles por horas y centros de masajes en el Perú.** Recepción, caja, limpieza, comprobantes SUNAT, consulta RENIEC y análisis del negocio, en una sola aplicación web liviana que se usa desde el celular, la tablet o la PC.

![Tablero de recepción](versione%20cloud%20first/docs/capturas/tablero.jpg)

## Qué hace

- **Tablero de habitaciones en tiempo real.** Libre, ocupada, por limpiar, limpiando o bloqueada, con cuenta regresiva, tiempo excedido y alertas (vencimientos, stock bajo, streaming por renovar).
- **Check-in y check-out con tarifas por bloque o pernocte,** tiempo extra con tolerancia, consumos cargados a la habitación y control de menores de edad.
- **Caja con cierre ciego.** Quien cierra cuenta el efectivo sin ver el monto esperado; la diferencia la ve solo el administrador.
- **Comprobantes electrónicos SUNAT** (boleta, factura, nota de crédito, IGV, RUC) y **consulta de DNI en RENIEC**. Los dos son **opcionales**: muchos hoteles trabajan con un contador externo.
- **App de limpieza** para el celular del personal: cola de habitaciones, checklist con fotos comprimidas, reporte de daños y objetos olvidados.
- **Usuarios con contraseña y roles:** administración, recepción y limpieza. Las acciones sensibles piden la contraseña de un administrador y quedan en un registro que no se puede borrar.
- **Análisis del negocio** con gráficos, problemas detectados, sugerencias y exportación a **Excel con gráficos** o **CSV** para el contador.
- **Liviana:** toda la app de recepción pesa unos 20 KB en la red, se instala como app desde el navegador y no consulta el servidor con la pantalla apagada.

## Análisis del negocio

Ingresos, gastos, resultado, ocupación, ticket medio e IGV, comparados con el periodo anterior. El sistema detecta problemas (diferencias de caja, limpiezas sin turno, comprobantes rechazados…) y da sugerencias concretas: horas y días flojos para promociones, habitaciones poco usadas, productos por reponer, personal que se salta el checklist.

![Resumen del análisis](versione%20cloud%20first/docs/capturas/analisis-resumen.jpg)

![Gráficos del análisis](versione%20cloud%20first/docs/capturas/analisis-graficos.jpg)

<p>
  <img src="versione%20cloud%20first/docs/capturas/analisis-movil.jpg" alt="Análisis en el celular" width="260">
  &nbsp;
  <img src="versione%20cloud%20first/docs/capturas/limpieza-movil.jpg" alt="App de limpieza" width="260">
</p>

*Capturas con datos de prueba.*

## Módulos opcionales

Dos interruptores en la pestaña **Configuración**, donde también se cambian logo, nombre, RUC, habitaciones, tarifas y productos. El archivo `.env` da solo el valor inicial.

| | Activado | Desactivado |
|---|---|---|
| `LLAVE_SUNAT` | Emite boleta o factura y la envía al PSE | Solo registra el cobro; campo opcional para el número del comprobante hecho aparte |
| `LLAVE_RENIEC` | El nombre se completa solo con el DNI | El nombre se escribe a mano |

**El envío a SUNAT todavía es simulado:** hasta conectar un PSE real, SUNAT no se puede activar en un hotel nuevo.

## Tecnología

Un solo proceso **Node.js (≥ 22.13) con SQLite**, sin dependencias en ejecución: base de datos `node:sqlite`, contraseñas scrypt, datos sensibles de huéspedes cifrados con AES-256-GCM, copias de seguridad diarias comprimidas. Interfaz en HTML, CSS y JavaScript sin frameworks. Pensado para un VPS de Hostinger con HTTPS automático.

## Carpetas

| Carpeta | Qué es | Estado |
|---|---|---|
| [`versione cloud first/`](versione%20cloud%20first/) | Servidor Node.js + SQLite para instalar en Hostinger. **Instalación, configuración y pruebas en su [README](versione%20cloud%20first/README.md).** | **En desarrollo: es la versión a usar** |
| [`versione rust/`](versione%20rust/) | Programa único para la PC de recepción, en red local, con PIN. | Prototipo, desarrollo detenido: ver [`ESTADO.md`](versione%20rust/ESTADO.md) |

El diseño sigue las buenas prácticas de *Designing Data-Intensive Applications* (Martin Kleppmann). El plan está en [`versione rust/docs/plan-diseno.md`](versione%20rust/docs/plan-diseno.md).

## Licencia

Todos los derechos reservados. El código es público solo para consulta y no se puede reutilizar sin autorización escrita. Ver [LICENSE](LICENSE).
