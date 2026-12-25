# Llave · versión servidor (Hostinger)

*Español · [Italiano](README.it.md)*

Sistema de gestión para hoteles por horas y centros de masajes. Un solo proceso Node.js que contiene la API, la interfaz web y una base de datos SQLite. Funciona en un servidor Hostinger (VPS o hosting Node.js) y tiene una dirección fija, por ejemplo `https://llave.tudominio.com`. Recepción y limpieza lo abren desde cualquier celular o tablet.

- **Acceso con usuario y contraseña.** Tres roles: administración, recepción y limpieza. Quien tiene el rol de limpieza, al ingresar, ve solo la app de limpieza.
- **Sin dependencias en ejecución.** Solo necesita Node ≥ 22.13: la base de datos es `node:sqlite` y las contraseñas usan scrypt de `node:crypto`. `npm install` sirve solo para compilar.
- **Liviano.** Las páginas se comprimen con brotli al arrancar: toda la app de recepción pesa unos 20 KB en la red. El JSON de la API va comprimido (el tablero pasa de 5,8 KB a 1,2 KB) y los archivos sin cambios no se vuelven a descargar (respuesta 304). Con la pantalla apagada o la app en otra pestaña no consulta el servidor.
- **Ocupa poco espacio.** El celular reduce las fotos a 1024 px en WEBP (JPG en Safari): unos 60–120 KB en vez de 3–5 MB. Las fotos de limpiezas terminadas hace más de 60 días y sin reportes abiertos se borran solas (ajuste `fotos_dias`) y el espacio vuelve al disco. Las copias de seguridad diarias van comprimidas con gzip: la base de prueba con 60 días de actividad (unos 1.100 turnos y 1.600 pagos) ocupa 1,3 MB, y 260 KB comprimida.
- **Se instala como app.** Desde el celular: menú del navegador → "Agregar a pantalla de inicio".

![Tablero de recepción](docs/capturas/tablero.jpg)

## Módulos: SUNAT y RENIEC

No todos los hoteles quieren que Llave emita los comprobantes: muchos tienen un contador externo. Por eso SUNAT y RENIEC son dos interruptores independientes en el archivo `.env`, que se eligen al instalar. El programa es uno solo para las cuatro combinaciones.

| | `LLAVE_SUNAT=1` (predeterminado) | `LLAVE_SUNAT=0` |
|---|---|---|
| Cobro | Emite boleta o factura (serie, IGV, RUC, límite S/ 700) | Solo registra el pago y el medio |
| Comprobante | Numerado y enviado al PSE | Campo opcional "N° de boleta o factura hecha aparte" |
| Pestaña Comprobantes, anulación, PSE | Sí | No (la pestaña queda solo si hay historial) |
| Caja, reporte Hoy, registro | Sí | Sí, iguales |

| | `LLAVE_RENIEC=1` | `LLAVE_RENIEC=0` (predeterminado) |
|---|---|---|
| Nombre desde el DNI | Se completa solo (necesita `DECOLECTA_TOKEN`) | Se escribe a mano |

**Reglas, tomadas de *Designing Data-Intensive Applications*:**
- **Un solo punto de decisión** (cap. 1, simplicidad). El cobro pasa siempre por `src/billing.ts`. Las rutas de un módulo desactivado responden 404 "Módulo … desactivado". En la interfaz deciden `billing()`, `receiptBlock()` y `lookupDni()`.
- **Los datos duran más que el código** (cap. 4). Un interruptor cambia solo las escrituras nuevas: los comprobantes emitidos con SUNAT activo siguen consultables. El número externo es una columna nueva que admite vacío (`payments.external_ref`, migración v2), así que ningún dato antiguo se reescribe.
- **La cola se vacía hasta el final** (cap. 11). Si se desactiva SUNAT con comprobantes ya numerados y pendientes, el servidor los sigue enviando y lo avisa al arrancar. Ya no se pueden anular desde Llave: para las notas de crédito hará falta el sistema del contador o reactivar el módulo.
- **Configuración predecible** (cap. 1, operabilidad). Valores distintos de `0`/`1`, o `LLAVE_RENIEC=1` sin token, detienen el arranque con un mensaje claro. El registro de arranque indica qué módulos están activos.

**Nota:** con SUNAT desactivado la obligación de emitir los comprobantes sigue siendo del hotel, que los hace con el otro sistema. Llave solo registra la referencia.

## Análisis (inteligencia de negocio)

Pestaña **Análisis**, solo para administración. Se elige un periodo (7, 30 o 90 días, este mes, el mes anterior, 12 meses, o fechas libres de hasta 366 días). Cada número se compara con el periodo anterior de la misma duración.

| Parte | Qué muestra |
|---|---|
| Indicadores | ingresos, gastos (registrados + streaming prorrateado), resultado, turnos, ticket medio, ocupación, venta de productos, IGV |
| Problemas | diferencias de caja, limpiezas sin turno, tiempo extra condonado, comprobantes rechazados o pendientes, limpiezas fuera de la meta, puntos críticos del checklist sin hacer, incidencias abiertas hace más de 2 días, streaming por renovar |
| Sugerencias | horas y días flojos (promociones), hora pico, habitaciones poco usadas frente a las de su tipo, habitaciones con fallas repetidas, productos por reponer o que no se venden, tarifa intermedia si muchos turnos se pasan del tiempo, personal con muchos puntos sin hacer, demasiado efectivo, gastos altos, cuánto reservar para el IGV |
| Gráficos | ingresos por día (por semana con más de 62 días) con el promedio, ingresos y gastos acumulados, turnos por día, mapa de calor día × hora, medios de pago, productos, habitaciones, limpieza por persona frente a la meta, gastos por categoría, incidencias |
| Tablas | tarifas, impuestos, cierres de caja con diferencias, gastos registrados. Cada gráfico tiene además **Ver tabla** con los mismos números |

Las sugerencias son reglas simples y cada una indica el número en que se basa: no hay inteligencia artificial y ningún dato sale del servidor.

![Resumen del análisis](docs/capturas/analisis-resumen.jpg)

![Gráficos del análisis](docs/capturas/analisis-graficos.jpg)

**Gastos.** Los egresos que Llave no ve por sí solo (insumos, lavandería, luz/agua/internet, personal, mantenimiento, alquiler, impuestos, otros) se registran con **+ Registrar gasto**. Si se marca "Con factura", el IGV de ese gasto cuenta como crédito fiscal estimado. Un gasto borrado queda anotado en el Registro. Los gastos no tocan la caja: si se le paga a un proveedor con dinero del cajón, la diferencia se explica en el cierre.

**Exportación.**
- **Excel con gráficos**: un archivo `.xlsx` con 14–15 hojas (Resumen, Por día, Por hora, Pagos, Ventas, Turnos, Productos, Habitaciones, Tarifas, Limpiezas, Incidencias, Caja, Gastos, Comprobantes si los hay, Alertas) y 5 gráficos nativos de Excel. Los montos son números en soles, así que se pueden sumar y filtrar.
- **CSV**: una hoja a la vez, en UTF-8 para Excel. El texto que Excel ejecutaría como fórmula (`=`, `+`, `-`, `@`) se neutraliza.
- Los datos personales de los huéspedes nunca se exportan, solo su número. La hoja Comprobantes incluye el documento del cliente, porque el contador lo necesita.

**IGV.** Con SUNAT activo se calcula desde los comprobantes (las notas de crédito restan, los rechazados no cuentan). Con SUNAT desactivado es una estimación desde los cobros: todo gravado salvo los productos exonerados. Es solo una orientación: el cálculo oficial lo hace el contador.

**Decisiones de diseño** (DDIA cap. 3 "Transaction Processing or Analytics?", cap. 7):
- **Sin data warehouse aparte.** El libro señala que las empresas pequeñas tienen pocos datos, "lo bastante pocos para consultarlos en una base SQL normal". Un hotel genera algunos miles de filas al año: el análisis lee el mismo SQLite, solo en lectura (30 días en unos 15 ms, el Excel de un año en menos de 0,1 s con los datos de prueba).
- **Hechos sin resumir, agregados al momento.** Pagos, ventas, turnos, limpiezas y gastos son la tabla de hechos; día y hora del Perú, habitación, tarifa, producto, persona y medio de pago son las dimensiones (esquema en estrella). No hay tablas resumen que mantener sincronizadas: el libro advierte que los cubos precalculados quitan flexibilidad y conviene usarlos solo por velocidad, y aquí no hace falta.
- **Números coherentes entre sí.** Todas las consultas de una petición se ejecutan seguidas, sin esperas, así que ninguna escritura se mete en medio. Es la misma garantía que el libro pide para las lecturas largas (snapshot, cap. 7). La prueba de humo comprueba que la serie diaria, el mapa de calor y los medios de pago sumen los mismos totales.
- **El periodo máximo (366 días) limita la carga de una petición.** La exportación es la "E" (extract) del ETL: la hoja de Excel del contador se vuelve su almacén de datos.
- **Migración v3 compatible.** Se agregan una tabla nueva (`expenses`) y tres índices por fecha; ningún dato existente se toca.

El módulo de la interfaz (`public/static/analisis.js`, sin librerías) se descarga solo cuando un administrador abre la pestaña.

## Personal, llaves y recordatorios

Pestaña **Personal**, para la administración. Recepción ve solo **Llaves** (entrega y recibe) y **Quejas** (registra), sin ver sueldos ni puntos.

| Sección | Qué hace |
|---|---|
| Equipo | Ficha de cada persona (cargo, contrato, sueldo), vinculada a su usuario de Llave. **Cesar** cierra su acceso y sus sesiones al momento y avisa si tiene llaves sin devolver. Documento, cuenta bancaria y contacto de emergencia se guardan cifrados; verlos queda en el Registro |
| Pagos | Cuenta de cada mes: sueldo por días sobre 30, más extras, menos descuentos y retención ONP/AFP. Pagos y adelantos no pueden superar lo pendiente |
| Llaves | Quién tiene cada llave física, desde cuándo, historial y pérdidas |
| Premios | Puntos de cada persona de limpieza por mes, bono propuesto y mejor del mes |
| Quejas | Quejas de huéspedes sobre la limpieza; solo cuentan las que confirma el administrador |
| Recordatorios | Vencimientos de SUNAT, planilla, municipalidad y otros, con repetición y plantillas |

El día de pago y los días de aviso se eligen en Pagos (de fábrica: día 30, 3 días antes). El aviso de sueldos sigue hasta pagar a todos.

Los avisos (sueldos, vencimientos, contratos por terminar, sueldos del mes anterior pendientes, llaves no devueltas) salen en las Alertas del Tablero, solo para administradores. Llave no envía correos ni WhatsApp.

- **Un pago, un gasto.** Cada pago crea su gasto «personal» en la misma transacción; se borra solo desde Pagos. No registres los mismos sueldos también a mano en Análisis.
- **Premios de limpieza.** 100 puntos, menos limpiezas lentas (hasta −20) e incompletas (hasta −20) según su proporción, −10 por queja leve y −25 por grave, +1 por reporte (hasta +5). Desde 90, bono entero; desde 75, la mitad; el premio es para la mejor con 90 o más. Los montos empiezan en 0 y se ponen en «Cambiar reglas». Nada se paga solo: el administrador lo da y pasa a Pagos como bono.
- **Un aumento no cambia el pasado.** El sueldo vale desde un mes; los anteriores conservan el suyo.
- **Cálculo orientativo.** No calcula renta de quinta, EsSalud, gratificación ni CTS: esos montos los da el contador y se registran como concepto.
- **Las fechas de SUNAT las pone el administrador**, porque dependen del último dígito del RUC. Al marcar «Hecho», Llave propone la siguiente y se puede corregir.
- Los roles siguen siendo tres (administración, recepción, limpieza) y se cambian en **Usuarios**.

## Almacén

Pestaña **Almacén**, solo para la administración: bebidas, comida, snacks, preservativos, servicios extra e insumos.

- **Productos:** precio, costo promedio, margen, stock, mínimo y cuánto pedir. Un servicio extra no lleva stock.
- **Importar de Excel** (.xlsx o .csv): costo unitario o de paquete, en soles, dólares o euros, y precio de venta. Reconoce las columnas, muestra todo antes de guardar y puede calcular precios por margen. El archivo se lee en el navegador; «Descargar mis productos» da el formato listo para editar.
- **Tipo de cambio:** se escribe a mano o con «Traer de internet» (mercado, una vez al día, [Exchange Rate API](https://www.exchangerate-api.com)); no es el oficial SUNAT y solo se guarda al confirmar.
- **Costo de lista y costo pagado** son distintos: el de lista (Excel o ficha) da margen y proyecciones; el promedio de las compras valora el stock.
- **Proyecciones:** ventas, compras, IGV y ganancia hasta 24 meses, probando precios, cantidades, dólar y alza de costos.
- **Compras:** varios productos a la vez, con proveedor y vencimiento. Cada compra crea su gasto «insumos»; se anula solo desde Almacén.
- **Inventario:** se escribe lo contado y Llave registra la diferencia, sin perder las ventas hechas mientras se contaba.
- **Salidas:** vencido, roto, cortesía… con motivo. Cuentan como pérdida.
- **Un solo registro.** Ventas, cargos a habitación y uso de limpieza pasan por `moveStock()` en `src/stock.ts`: la suma de los movimientos es siempre el stock.
- **Avisos** en el Tablero: stock bajo y productos que vencen en 30 días (se supone que sale primero lo más antiguo).
- Anular un comprobante no devuelve productos al stock: si vuelven, corrígelo contando el inventario.

## Demanda prevista

- **Aviso:** un triángulo amarillo parpadea en recepción y en el teléfono de limpieza cuando se espera alta demanda en las próximas 12 horas. «Entendido» detiene el parpadeo.
- **Notificación con el teléfono bloqueado:** cada persona la activa en su teléfono: menú del hotel → **Avisos en este teléfono** → Activar → Probar. Necesita https; en iPhone (iOS 16.4 o más) primero hay que agregar Llave a la pantalla de inicio. Una por franja, nunca entre las 22:00 y las 8:00. Google, Apple o Mozilla reciben solo una señal sin texto.
- **Pestaña Demanda:** próximos 7 días por hora y 12 meses por día, con el motivo de cada nivel.
- **Cómo decide** (`src/forecast.ts`, sin machine learning): mismo día y hora de las últimas 8 semanas → feriado, víspera o día de pago → mismas fechas del año pasado → 85 % crítica; 70 %, o entre el 10 % de horas más llenas de este hotel, alta. Necesita unas 3 semanas de turnos.
- La pestaña muestra cuántos avisos habrían acertado en las últimas 4 semanas.

## Power BI

En **Análisis → Power BI** la administración crea una clave y descarga `llave.pbids`. Power BI Desktop pide usuario (`llave`) y contraseña (la clave), con autenticación básica, y muestra las tablas de los últimos 12 meses.

- Solo lectura. Sin datos de huéspedes ni notas. La clave se cambia o desactiva cuando quieras.
- Dentro de la red del hotel basta Power BI Desktop.
- **Actualización automática en línea** (Llave publicada con https, ver «Publicar en Hostinger»): publica el informe → en app.powerbi.com abre la configuración del modelo semántico → *Credenciales del origen de datos*: Básico, usuario `llave` y la clave → *Actualización programada* (hasta 8 al día con Pro). No necesita puerta de enlace. Sin https público, instala la puerta de enlace de datos de Microsoft en una PC del hotel.

## Estructura

- `src/server.ts`: servidor HTTP. Archivos estáticos precomprimidos, API, cola SUNAT cada 4 s, mantenimiento y copias de seguridad diarias.
- `src/hotel.ts`: sesiones, inicio de sesión, enrutador de la API. Cada cambio es una transacción: se completa entero o no deja rastro.
- `src/users.ts`: gestión de usuarios (solo administrador) y cambio de la propia contraseña.
- `src/billing.ts`: el cobro. Es el único punto que decide si se emite un comprobante (SUNAT) o se registra solo el pago.
- `src/rooms.ts`, `cash.ts`, `pos.ts`, `sunat.ts`, `cleaning.ts`, `streaming.ts`, `report.ts`: las funciones del sistema.
- `src/analytics.ts`: análisis, problemas, sugerencias y exportación. `src/expenses.ts`: gastos. `src/xlsx.ts`: CSV y Excel con gráficos, sin dependencias.
- `src/staff.ts`: fichas, cese y pagos. `src/keys.ts`: llaves físicas. `src/reminders.ts`: recordatorios. `src/awards.ts`: quejas y premios. `src/stock.ts`: almacén. `src/catalog.ts`: importación, precios y tipo de cambio. `public/static/hoja.js`: lectura de Excel y cálculo de proyecciones.
- `src/db.ts`: esquema con versión (`PRAGMA user_version`). Los cambios futuros se agregan al final de `MIGRATIONS`.
- `public/`: interfaz (HTML, CSS y JS sin frameworks).
- `data/` (o `LLAVE_DATA_DIR`): `llave.db` y `backups/llave-AAAA-MM-DD.db.gz`.

## Primer arranque en local

```bash
npm install
cp .env.example .env      # opcional: sin .env se instala desde el navegador, con el código que aparece en la terminal
npm run build
npm start                 # http://localhost:3000
```

Para probar con datos de prueba: `LLAVE_DEMO=1` sobre una base nueva. Los usuarios de prueba son `rosa` / `rosa1234` (administración), `carla` / `carla1234` (recepción), `doris` / `doris1234` y `juana` / `juana1234` (limpieza).

## Publicar en Hostinger

### A. VPS de Hostinger (recomendado)

La configuración se hace en el navegador. En la terminal del VPS (Ubuntu o Debian) solo se ejecuta el instalador, una vez:

```bash
sudo bash deploy/instalar.sh      # dentro de la carpeta del proyecto, copiada con scp o git clone
```

Instala Node y Caddy, crea el servicio que arranca solo y termina mostrando una dirección y un **código de instalación**. Luego, en el navegador:

1. **Dirección segura.** En la web donde compraste el dominio, crea un registro A hacia la IP del servidor. Escribe el dominio en Llave y pulsa **Verificar**: el certificado https se obtiene solo.
2. **Hotel y primer administrador.** Llave crea su propia clave de cifrado y muestra una copia una sola vez: guárdala fuera del servidor.
3. **Configuración** (pestaña solo para administración): datos fiscales, tipos de habitación, habitaciones, tarifas, módulos, dominio, Power BI y avisos.

Lo elegido en Configuración vale más que `LLAVE_SUNAT`, `LLAVE_RENIEC` y `DECOLECTA_TOKEN` del `.env`. **El envío a SUNAT es todavía una simulación**: deja apagado ese módulo hasta conectar un PSE.

Para actualizar, copia la versión nueva y ejecuta otra vez el mismo comando: antes de cambiar nada guarda una copia de los datos en `/home/llave/copias`. Si Caddy ya se usaba para otra web, el instalador no toca su configuración e indica qué agregar. Registro del servidor: `journalctl -u llave -f`.

### B. Hosting Node.js de Hostinger (planes Business / Cloud)

En hPanel: *Websites → Add website → Node.js app*. Sube la carpeta (zip o GitHub) y luego:

- Versión de Node: **22.x** o superior (hace falta al menos 22.13 por `node:sqlite`).
- Build: `npm run build`. Start: `npm start`.
- Variables de entorno: solo `LLAVE_TRUST_PROXY=1` y `LLAVE_DATA_DIR`. `PORT` la define Hostinger: no la pongas. Lo demás se configura en el navegador, con el código de instalación que aparece en el registro de la app.
- `LLAVE_DATA_DIR`: una ruta absoluta **fuera** de la carpeta de la app, por ejemplo `/home/uXXXXXXX/llave-data`.

**Revisar antes de usarlo con datos reales:** después de un segundo despliegue, verifica que los usuarios creados y los turnos sigan ahí. Si la carpeta de datos se borra en cada despliegue, usa el VPS.

## Usuarios

1. Ingresa con el administrador que creaste en la instalación.
2. Menú arriba a la derecha → **Cambiar contraseña**.
3. Pestaña **Usuarios** → **+ Nuevo usuario**: nombre, usuario (minúsculas, sin espacios), contraseña de al menos 8 caracteres, rol.
4. Para quitarle el acceso a alguien: **Editar** → desmarca "Puede entrar". Sus sesiones abiertas se cierran de inmediato.

Las acciones sensibles (condonar tiempo extra, anular un comprobante, desbloquear una habitación) piden la contraseña de un administrador. Tras 5 intentos fallidos con el mismo usuario, o 10 desde la misma dirección, el acceso se bloquea 60 segundos.

## Copias de seguridad

Cada día el servidor guarda una copia coherente y comprimida en `LLAVE_DATA_DIR/backups/` y conserva las últimas `LLAVE_BACKUPS`. Pero las copias quedan en el mismo servidor: descarga una de vez en cuando a otro lugar, junto con la clave `LLAVE_KEY` guardada por separado. Sin la clave no se pueden leer el registro de huéspedes ni las contraseñas de streaming.

Restaurar: detén el servicio, luego `gunzip -c backups/llave-AAAA-MM-DD.db.gz > llave.db` (borra también `llave.db-wal` y `llave.db-shm`) y vuelve a arrancar.

## Pruebas

```bash
npm test                                          # reglas puras (tiempo extra, edad, RUC, IGV) y exportación CSV/Excel
npm run check                                     # TypeScript
LLAVE_DEMO=1 npm start                            # sobre una base nueva, luego en otra terminal:
python3 tests/api_smoke.py http://127.0.0.1:3000  # prueba completa de la API, con análisis y exportación (se adapta a los módulos activos)
python3 tests/setup_smoke.py                      # instalación y Configuración
```

Con `LLAVE_DEMO=1` la base nueva incluye también 60 días de historial inventado pero realista (siempre el mismo), para que el análisis tenga algo que mostrar. El historial trae a propósito los casos por descubrir: martes flojo, mañanas vacías, la 105 poco usada, fallas repetidas en la 203, una persona de limpieza más lenta y algunas diferencias de caja.

## Licencia

Todos los derechos reservados: el código es público solo para consulta y no se puede reutilizar sin autorización escrita. Ver [LICENSE](../LICENSE).
