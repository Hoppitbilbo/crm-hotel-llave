# Llave · versión servidor (Hostinger)

[**Prueba Llave en tu navegador**](https://llave-hotel-demo.vercel.app/) · Crea tus habitaciones o explora un hotel de ejemplo. Sin registro. Usa solo datos ficticios.

*Español · [Italiano](README.it.md)*

Sistema de gestión para hoteles por horas y centros de masajes. Un solo proceso Node.js que contiene la API, la interfaz web y una base de datos SQLite. Funciona en un servidor Hostinger (VPS o hosting Node.js) y tiene una dirección fija, por ejemplo `https://llave.tudominio.com`. Recepción y limpieza lo abren desde cualquier celular o tablet.

- **Acceso con usuario y contraseña.** Tres roles: administración, recepción y limpieza. Quien tiene el rol de limpieza, al ingresar, ve solo la app de limpieza.
- **Sin dependencias en ejecución.** Solo necesita Node ≥ 22.13: la base de datos es `node:sqlite` y las contraseñas usan scrypt de `node:crypto`. `npm install` sirve solo para compilar.
- **Liviano.** Las páginas se comprimen con brotli al arrancar: toda la app de recepción pesa unos 20 KB en la red. El JSON de la API va comprimido (el tablero pasa de 5,8 KB a 1,2 KB) y los archivos sin cambios no se vuelven a descargar (respuesta 304). Con la pantalla apagada o la app en otra pestaña no consulta el servidor.
- **Ocupa poco espacio.** El celular reduce las fotos a 1024 px en WEBP (JPG en Safari): unos 60–120 KB en vez de 3–5 MB. Las fotos de limpiezas terminadas hace más de 60 días y sin reportes abiertos se borran solas (los días se cambian en Configuración) y el espacio vuelve al disco. Las copias de seguridad diarias van comprimidas con gzip: la base de prueba con 60 días de actividad (unos 1.100 turnos y 1.600 pagos) ocupa 1,3 MB, y 260 KB comprimida.
- **Se instala como app.** Desde el celular: menú del navegador → "Agregar a pantalla de inicio".

![Tablero de recepción](docs/capturas/tablero.jpg)

## Configuración desde la interfaz

En el primer ingreso, el administrador ve un asistente de tres pasos: nombre del hotel, datos de la empresa y logo. Después todo se cambia en la pestaña **Configuración**, solo para administración, y vale al instante, sin reiniciar:

| Sección | Qué se ajusta |
|---|---|
| Hotel | logo, nombre, sede, razón social, RUC (se comprueba el dígito verificador) |
| Habitaciones y tarifas | tipos, habitaciones (también muchas a la vez: `101-110, 201`), precios, tiempo extra, tolerancia |
| Productos | precio, categoría, aviso de stock, IGV; el stock se corrige en Caja, con motivo |
| SUNAT y RENIEC | interruptores, series de los comprobantes, token de Decolecta (cifrado, no se vuelve a mostrar) |
| Reglas | minutos máximos de limpieza, aviso antes del vencimiento, días que se guardan las fotos |

Una habitación o una tarifa con historial no se borra: se desactiva. Una tarifa cambiada vale para los turnos nuevos; quien ya está dentro paga la tarifa con la que entró. Los comprobantes ya emitidos conservan el RUC y la razón social con que se emitieron.

> **SUNAT: el envío todavía es simulado.** Mientras no se conecte un PSE real (`mockPse` en `src/sunat.ts`), ningún comprobante llega a SUNAT. Por eso un hotel nuevo arranca con SUNAT desactivado, sea cual sea `LLAVE_SUNAT`, y el interruptor no se puede activar. Con `LLAVE_DEMO=1` sí se puede probar.

## Pedidos: comida y servicios a la habitación

Para hostales sin cocina, que compran a restaurantes vecinos y revenden con un recargo.

1. **Configuración → Proveedores**: nombre y teléfono de cada restaurante.
2. **Configuración → Productos y menú**: el plato, el precio para el huésped y, por cada proveedor, cuánto cobra y cómo pedirlo. El mismo plato puede tener varios proveedores; uno es al que se llama primero. Una cena para dos con Netflix es un producto con «Qué incluye».
3. **Desde la habitación ocupada** se elige el plato, la cantidad y una nota: va a la cuenta y abre un pedido.
4. **Pestaña Pedidos**: llama o escribe por WhatsApp al proveedor (mensaje listo). Si no puede, se pasa a otro. Cuando llega la comida, se elige quién la sube: le aparece en la app de limpieza, también durante una limpieza, y se le puede llamar o escribir.
5. **Si el restaurante no trae el pedido**, «Mandar a recoger»: quien va ve la dirección, qué pedir y cuánto dinero llevar, y luego sube directo a la habitación.
6. **Pagar al proveedor**: efectivo de la caja, Yape o Plin, por un pedido o por toda la deuda. El efectivo se descuenta del cierre. Si el monto no es el acordado hace falta una nota (ej. «+ mototaxi»).

Al final de la pestaña, **Contactos** abre WhatsApp o la llamada con cada proveedor y empleado. En celular y tablet se abre la app; en la PC, la app de escritorio o WhatsApp Web, donde se vincula una vez el WhatsApp del hotel. Los números se ponen en Configuración → Proveedores y en Personal · RR. HH.

No se puede cerrar la cuenta con pedidos sin entregar. Cancelar uno lo quita de la cuenta; si el proveedor ya aceptó, hace falta la contraseña de un administrador. El costo de los proveedores entra solo en los gastos de Análisis: no hay que registrarlo a mano.

Un pago se anula con la contraseña de un administrador, mientras la caja de ese turno siga abierta. Yape y Plin solo se registran: el pago se hace desde el celular.

**Límites:** WhatsApp se abre con el mensaje escrito, pero el envío lo confirma una persona. La app avisa con sonido y vibración solo si está abierta en pantalla: con el celular bloqueado hace falta WhatsApp o una llamada. Un pedido tiene un solo proveedor: un combo de dos restaurantes se carga como dos productos.

## Módulos: SUNAT y RENIEC

No todos los hoteles quieren que Llave emita los comprobantes: muchos tienen un contador externo. Por eso SUNAT y RENIEC son dos interruptores independientes, en **Configuración**. El archivo `.env` solo da el valor inicial: desde el primer uso del interruptor vale ese. El programa es uno solo para las cuatro combinaciones.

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

El módulo de la interfaz (`public/static/analisis.js` y la carpeta `analisis/`, sin librerías) se descarga solo cuando un administrador abre la pestaña.

## Estructura

- `src/server.ts`: servidor HTTP y arranque. Archivos estáticos precomprimidos (`assets.ts`), cola SUNAT cada 4 s, mantenimiento y copias de seguridad diarias (`backup.ts`). Las variables de entorno del servidor están en `config.ts`.
- `src/hotel.ts`: sesiones, inicio de sesión y atención de las peticiones de la API. Cada cambio es una transacción: se completa entero o no deja rastro. La lista de rutas está en `routes.ts`, el primer arranque en `install.ts` y el freno a los intentos de acceso en `login-throttle.ts`.
- `src/settings.ts`: datos del hotel, logo, módulos, series y reglas. `src/catalog.ts`: habitaciones, tipos y tarifas.
- `src/orders.ts`: el recorrido de los pedidos. `src/providers.ts`: proveedores y qué vende cada uno. `src/provider-payments.ts`: pagos y deudas.
- `src/users.ts`: gestión de usuarios (solo administrador) y cambio de la propia contraseña.
- `src/billing.ts`: el cobro. Es el único punto que decide si se emite un comprobante (SUNAT) o se registra solo el pago.
- `src/board.ts`, `rooms.ts`, `stay.ts`, `cash.ts`, `pos.ts`, `sunat.ts`, `cleaning.ts`, `incidents.ts`, `photos.ts`, `streaming.ts`, `report.ts`, `expenses.ts`: las funciones del sistema. `room-state.ts` es el único punto que cambia el estado de una habitación.
- `src/analytics/`: periodo, indicadores, problemas, sugerencias y hojas exportadas. `src/export/`: CSV y Excel con gráficos, sin dependencias.
- `src/schema.ts`: esquema con versión (`PRAGMA user_version`). Los cambios futuros se agregan al final de `MIGRATIONS`. `seed.ts`: datos iniciales. `demo.ts` y `demo-history.ts`: datos de prueba.
- `src/sql.ts`, `input.ts`, `errors.ts`, `time.ts`, `logic.ts`, `crypto.ts`: bases comunes (base de datos, validación, errores, horas del Perú, reglas de cálculo, cifrado).
- `public/`: interfaz (HTML, CSS y JS sin frameworks). `static/recepcion/` tiene un módulo por pestaña; `static/analisis/`, los gráficos; `static/configuracion/`, las secciones de configuración.
- `data/` (o `LLAVE_DATA_DIR`): `llave.db` y `backups/llave-AAAA-MM-DD.db.gz`.

## Demo local con Docker Compose

Desde esta carpeta, con Docker Desktop actualizado, inicia la demo sin configurar un archivo `.env`. La compilación verifica TypeScript y ejecuta las pruebas automáticas.

```bash
docker compose up --build --wait
```

Abre http://127.0.0.1:3000 e ingresa con `rosa` / `rosa1234` (administración), `carla` / `carla1234` (recepción) o `juana` / `juana1234` (limpieza). Si el puerto está ocupado, antepone `LLAVE_DEMO_PORT=3001` al comando y usa el puerto 3001.

Usa solo datos ficticios. SUNAT es simulado y RENIEC está desactivado. La base, la clave y las copias se conservan en el volumen Docker después de `docker compose down`. Para borrar **todos los datos de la demo** y empezar de cero, ejecuta `docker compose down -v` antes del siguiente arranque.

Para probar la API con una base nueva e independiente, incluso mientras usas la demo, ejecuta

```bash
docker compose -f compose.yaml -f compose.smoke.yaml up --build --force-recreate --exit-code-from smoke
docker compose -f compose.yaml -f compose.smoke.yaml down
```

### Prueba manual de NUBEFACT

En la demo ingresa como Rosa y abre **Configuración → SUNAT y RENIEC → NUBEFACT · Pruebas**. Sin credenciales puedes revisar el JSON de una boleta ficticia de S/ 118. La cola de cobros sigue usando el simulador.

Para probar el servicio externo confirma con NUBEFACT que la cuenta sea de pruebas y la serie esté habilitada. La URL por sí sola no identifica el ambiente. En un archivo local `.env` junto a `compose.yaml` define `NUBEFACT_TEST_URL` (ruta HTTPS asignada bajo `https://api.nubefact.com/api/v1/`), `NUBEFACT_TEST_TOKEN` (solo el token) y `NUBEFACT_TEST_BOLETA` (ej. `B001-1`, número libre sin ceros iniciales). Reinicia con `docker compose up --build --wait`. No compartas el archivo ni la salida de `docker compose config`.

**Nunca uses credenciales reales.** La demo tiene contraseñas públicas. Generar hace una solicitud externa con el envío automático desactivado. Después de un intento, incluso si se pierde la respuesta, usa **Consultar en NUBEFACT**. La protección contra duplicados se aplica a la misma ruta y número dentro del volumen local. Si borras el volumen, verifica primero el número en el portal. El formato de la API se probó con respuestas simuladas y requiere verificación con el proveedor.

## Primer arranque en local

```bash
npm install
cp .env.example .env      # luego completa LLAVE_KEY (openssl rand -hex 32) y LLAVE_ADMIN_PASSWORD
npm run build
npm start                 # http://localhost:3000
```

Para probar con datos de prueba: `LLAVE_DEMO=1` sobre una base nueva. Los usuarios de prueba son `rosa` / `rosa1234` (administración), `carla` / `carla1234` (recepción), `doris` / `doris1234` y `juana` / `juana1234` (limpieza).

## Publicar en Hostinger

### A. VPS de Hostinger (recomendado)

Es la opción más simple de mantener: la base de datos queda en una carpeta fija y una actualización no la toca.

```bash
# en el VPS (Ubuntu), una sola vez
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
sudo apt install -y nodejs caddy
sudo useradd -m -s /bin/bash llave
sudo -u llave mkdir -p /home/llave/app /home/llave/data
```

Copia la carpeta del proyecto en `/home/llave/app` (sin `node_modules`, `dist` ni `data`), por ejemplo con `scp` o `git clone`. Luego:

```bash
cd /home/llave/app
sudo -u llave cp .env.example .env && sudo -u llave nano .env   # LLAVE_KEY, LLAVE_ADMIN_PASSWORD, LLAVE_HOST=127.0.0.1, PORT=3000
sudo -u llave npm ci && sudo -u llave npm run build
```

Servicio que se reinicia solo, `/etc/systemd/system/llave.service`:

```ini
[Unit]
Description=Llave
After=network.target

[Service]
User=llave
WorkingDirectory=/home/llave/app
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning dist/server.mjs
Restart=always

[Install]
WantedBy=multi-user.target
```

HTTPS automático con Caddy, `/etc/caddy/Caddyfile` (el dominio ya debe apuntar a la IP del VPS):

```
llave.tudominio.com {
    reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo systemctl enable --now llave
sudo systemctl reload caddy
journalctl -u llave -f        # registro: en el primer arranque escribe "Base nueva: entra con el usuario «admin»"
```

Para actualizar: haz antes una copia de la base de datos, copia los archivos nuevos y luego `npm ci && npm run build && sudo systemctl restart llave`. La base se actualiza sola al arrancar; después, una versión anterior de Llave ya no arranca con ella.

### B. Hosting Node.js de Hostinger (planes Business / Cloud)

En hPanel: *Websites → Add website → Node.js app*. Sube la carpeta (zip o GitHub) y luego:

- Versión de Node: **22.x** o superior (hace falta al menos 22.13 por `node:sqlite`).
- Build: `npm run build`. Start: `npm start`.
- Variables de entorno: las mismas de `.env.example`. `PORT` la define Hostinger: no la pongas.
- `LLAVE_DATA_DIR`: una ruta absoluta **fuera** de la carpeta de la app, por ejemplo `/home/uXXXXXXX/llave-data`.

**Revisar antes de usarlo con datos reales:** después de un segundo despliegue, verifica que los usuarios creados y los turnos sigan ahí. Si la carpeta de datos se borra en cada despliegue, usa el VPS.

## Usuarios

1. Ingresa con el administrador de `LLAVE_ADMIN_USER` / `LLAVE_ADMIN_PASSWORD`.
2. Menú arriba a la derecha → **Cambiar contraseña**.
3. Pestaña **Personal · RR. HH.** → **+ Nuevo empleado**: nombre, usuario (minúsculas, sin espacios), contraseña de al menos 8 caracteres, rol.
4. Para quitarle el acceso a alguien: **Editar** → desmarca "Puede entrar". Sus sesiones abiertas se cierran de inmediato.

Las acciones sensibles (condonar tiempo extra, anular un comprobante, desbloquear una habitación) piden la contraseña de un administrador. Tras 5 intentos fallidos con el mismo usuario, o 10 desde la misma dirección, el acceso se bloquea 60 segundos.

## Copias de seguridad

Cada día el servidor guarda una copia coherente y comprimida en `LLAVE_DATA_DIR/backups/` y conserva las últimas `LLAVE_BACKUPS`. Pero las copias quedan en el mismo servidor: descarga una de vez en cuando a otro lugar, junto con la clave `LLAVE_KEY` guardada por separado. Sin la clave no se pueden leer el registro de huéspedes ni las contraseñas de streaming.

Restaurar: detén el servicio, luego `gunzip -c backups/llave-AAAA-MM-DD.db.gz > llave.db` (borra también `llave.db-wal` y `llave.db-shm`) y vuelve a arrancar.

## Pruebas

```bash
npm test                                          # reglas de cálculo, freno a los accesos, avisos del análisis, CSV/Excel
npm run check                                     # TypeScript
LLAVE_DEMO=1 npm start                            # sobre una base nueva, luego en otra terminal:
python3 tests/api_smoke.py http://127.0.0.1:3000  # prueba completa de la API, con análisis y exportación (se adapta a los módulos activos)
```

Con `LLAVE_DEMO=1` la base nueva incluye también 60 días de historial inventado pero realista (siempre el mismo), para que el análisis tenga algo que mostrar. El historial trae a propósito los casos por descubrir: martes flojo, mañanas vacías, la 105 poco usada, fallas repetidas en la 203, una persona de limpieza más lenta y algunas diferencias de caja.

## Licencia

Todos los derechos reservados: el código es público solo para consulta y no se puede reutilizar sin autorización escrita. Ver [LICENSE](../LICENSE).


## Demo pública en Vercel

La demo usa el motor de Llave con SQLite WebAssembly. La base temporal permanece en la pestaña del visitante (sessionStorage). Evita datos de huéspedes, contraseñas reales y credenciales fiscales. SUNAT y RENIEC no reciben datos. En el registro, los DNI ficticios `00000001` y `00000002` completan el nombre localmente. Para consultar DNI reales en el sistema con inicio de sesión, activa RENIEC con un token de Decolecta en **Configuración → SUNAT y RENIEC**. El enlace a WhatsApp abre una conversación y tú decides si envías el mensaje.

En **Configuración → Asistente** puedes repetir el tutorial, añadir habitaciones sin borrar las existentes o reiniciar la prueba. La versión del servidor incluye el tutorial y el asistente para agregar habitaciones, sin reinicio de datos.

Con Node 22.13 o superior, ejecuta `npm ci`, `npx playwright install chromium` y `npm run test:demo` para compilar y probar la demo local. Para publicar manualmente usa `npm run build:demo` y desde la carpeta `showcase-out` ejecuta `vercel link --project llave-hotel-demo` y `vercel deploy --prod`. Verifica el sitio con `node showcase/test.mjs https://llave-hotel-demo.vercel.app` desde la carpeta del proyecto.

## Compras, documentos y personal

En **Gastos e inventario → Registrar gasto** selecciona un proveedor o registra uno nuevo. Para comprar 24 rollos por S/ 48, elige **Nuevo insumo de limpieza**, escribe «Papel higiénico (rollos)», cantidad 24 y costo total 48. Se registra el gasto una sola vez. Al terminar una limpieza se descuentan las unidades usadas. Cada gasto admite un producto. Si una factura incluye varios artículos, distribuye el total entre los registros sin duplicarlo.

**Tomar foto** guarda imágenes de hasta 3000 px de lado mayor. **Adjuntos** permite añadir y descargar varias fotos y PDF incluso después de registrar la compra (5 MB por archivo en el servidor). Los documentos quedan en la base y sus copias, separados de las fotos temporales de limpieza. Usa tu contraseña de administrador para eliminar cada adjunto y después, si corresponde, el gasto. La reversión de stock no puede dejar cantidades negativas.

**Personal · RR. HH.** reúne cargo, fecha de ingreso, turno habitual, sueldo de referencia y acceso. Desmarca «Puede entrar» para registrar a alguien sin acceso. Al reactivarlo asigna una nueva contraseña. El sueldo no genera gastos ni pagos automáticos.

En la demo elige **Probar la app de limpieza** para abrir la lista de tareas y **Volver a recepción** para regresar. Usa solo archivos ficticios pequeños porque el espacio de la pestaña es limitado.

### Conteos y comprobantes de prueba

En **Gastos e inventario**, elige **Hoy**, **Este mes** o un intervalo. Las ventas, el consumo registrado en limpieza y las diferencias son del periodo elegido. El stock esperado es el actual. Al cierre usa **Contar** por producto. Si esperabas 23 rollos y cuentas 21, se registran dos faltantes y el siguiente conteo parte de 21. Los sobrantes se muestran por separado. Revisa los movimientos antes de atribuir una causa.

En la demo pública, abre **Comprobantes → Ver → Imprimir / Guardar PDF** después de cobrar o explora el hotel de ejemplo. Los documentos son simulados y solo se guardan en la pestaña de prueba. Para conservar una copia, selecciona Guardar como PDF en el diálogo de impresión.
