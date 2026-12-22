# Plan de mejora del diseño de Llave

*Español · [Italiano](piano-system-design.md)*

Fuente: *Designing Data-Intensive Applications* de Martin Kleppmann (O'Reilly, 2017). Se leyeron el índice, los resúmenes de los capítulos y las partes sobre confiabilidad, codificación, transacciones, sistemas distribuidos, consenso y streams. Luego se leyó el código Rust (`src/`) y se compararon los principios con lo que el sistema hace realmente.

El plan está ordenado por **riesgo sobre los datos y el dinero**, no por elegancia. Cada punto indica el principio del libro, dónde está el problema en el código, qué cambiar y cómo verificarlo.

> Escrito sobre la versión Rust. Varios puntos (transacciones, invariantes, migraciones, copias de seguridad, contraseñas) ya están aplicados en la versión servidor de `../versione cloud first/`.

---

## 0. Lo que ya está bien (no tocar)

El libro insiste en un punto: si se puede evitar abrir la caja de Pandora y mantener todo en una sola máquina, normalmente conviene (cap. 8). Llave ya lo hace, y bien:

- **Un solo nodo, un solo escritor.** Un binario, un archivo SQLite, un `Mutex<Connection>`. Es la *actual serial execution* del cap. 7: las transacciones van una a la vez, así que no hay dirty write, lost update ni write skew, *siempre que cada operación sea una transacción* (ver punto 1).
- **El registro de auditoría no se modifica.** Los triggers `audit_no_update` y `audit_no_delete` lo vuelven un log solo de agregado, la idea base del event sourcing (cap. 11).
- **La cola SUNAT es un outbox.** El comprobante se escribe en la base como `pendiente` en la misma operación de la venta, y un worker lo envía después. Si falta internet se sigue trabajando. Es el patrón correcto (cap. 11, "Keeping systems in sync"): no hay doble escritura entre la base y el PSE.
- **El tiempo está en UTC con desfase fijo del Perú** (`util::pe`), y el dinero en céntimos enteros.
- **La versión cloud usa un solo nodo por hotel**: también ahí un solo líder, sin réplica multi-líder.

**Qué no hacer:** no introducir réplica multi-líder, colas externas (Kafka/RabbitMQ), microservicios ni sharding. La carga de un hotel (decenas de habitaciones, pocas peticiones por segundo) no los justifica, y cada uno trae los problemas de los cap. 5, 8 y 9 sin dar beneficios.

---

## Fase 1: integridad de los datos (prioridad máxima)

### 1.1 Cada handler que escribe debe ser una sola transacción

**Principio (cap. 7, atomicidad):** una operación compuesta por varias escrituras se completa entera o no deja rastro. Sin transacción, cualquier error a mitad deja datos incoherentes.

**Problema concreto.** Solo `pos::direct_sale`, `cleaning::finish` y `streaming` usan `db.transaction()`. Los demás handlers hacen varios `execute` en autocommit:

- `rooms::checkin` (`src/rooms.rs:258`): inserta el `stay` (línea 333) **antes** de llamar a `emit` (línea 342), que puede fallar la validación (RUC erróneo, boleta sobre S/ 700 sin documento). Resultado: la respuesta es 400, la habitación sigue `libre`, pero en la base queda un `stay` `abierta` huérfano. En el siguiente check-in en la misma habitación hay **dos** stays abiertos, y `open_stay` (`query_row` sin orden) puede tomar el viejo. El check-out entonces cierra y cobra el turno equivocado.
- `rooms::checkout` (`src/rooms.rs:439`): emit, pago, actualización de `sales`, cierre del stay y cambio de estado de la habitación son 5+ escrituras separadas. Un crash o un error a mitad deja, por ejemplo, un comprobante emitido sin pago o un stay pagado pero todavía abierto.
- `rooms::charge`: descuenta el stock y luego inserta la venta en dos pasos.
- `rooms::block` / `unblock`, `cleaning::start` / `orphan`, `cash::open` / `close`, `sunat::void` (emite la NC y luego marca `voided`).
- `seed` / `seed_demo` al arrancar.

**Qué hacer.** Abrir una transacción al inicio de cada handler que escribe y hacer `commit` solo al final, como ya hace la versión cloud. En la práctica:

```rust
let mut db = st.db.lock().unwrap();
let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
// ... todas las lecturas y escrituras sobre &tx ...
tx.commit()?;
```

Las funciones de dominio (`emit`, `set_state`, `audit`, `current_shift`) ya reciben `&Connection`, y `Transaction` hace deref a `Connection`: el cambio es mecánico. Un helper `fn write_tx<T>(st, |tx| -> Result<T, AppError>)` evita repetir el código en cada handler.

**Verificación.** Una prueba de integración: check-in con `receipt.kind = "factura"` y RUC no válido, luego `SELECT COUNT(*) FROM stays WHERE status='abierta' AND room_id=?` debe dar 0.

### 1.2 Poner las invariantes en el esquema, no solo en el código

**Principio (cap. 7 write skew y phantom, cap. 9 "uniqueness constraint"):** las reglas del tipo "como máximo uno" las debe hacer cumplir la base de datos. Un control `SELECT` seguido de un `INSERT` solo aguanta mientras todo el código pase por ahí y siga siendo serial.

Índices y restricciones por agregar (con una migración, ver 2.1):

```sql
-- como máximo un turno abierto por habitación
CREATE UNIQUE INDEX ux_stays_open_room ON stays(room_id) WHERE status='abierta';
-- como máximo una caja abierta
CREATE UNIQUE INDEX ux_cash_open ON cash_shifts((1)) WHERE closed_at IS NULL;
-- como máximo una limpieza en curso por habitación y por persona
CREATE UNIQUE INDEX ux_clean_open_room ON cleanings(room_id) WHERE finished_at IS NULL;
CREATE UNIQUE INDEX ux_clean_open_user ON cleanings(user_id) WHERE finished_at IS NULL;
```

Además, `CHECK` sobre los valores: `stock >= 0`, `qty > 0`, `amount_cents >= 0`, `price_cents >= 0`. Para poner `CHECK` en tablas existentes, en SQLite hay que recrear la tabla: se hace en la misma migración.

Antes de crear los índices, la migración debe encontrar y señalar los duplicados ya presentes (por ejemplo los stays huérfanos del punto 1.1), sin borrarlos en silencio.

### 1.3 Los documentos fiscales y los pagos no se modifican

**Principio (cap. 11, "State, streams, and immutability"):** los hechos contables son eventos. Se corrigen con un evento nuevo (la nota de crédito), no reescribiendo el anterior. La auditoría ya lo hace; comprobantes y pagos no.

Triggers por agregar:

- `receipts`: solo se admiten `UPDATE` de `status`, `provider_ref`, `provider_msg`, `sent_at`, `voided` (de 0 a 1). Montos, líneas, serie, número y cliente no cambian nunca. Ningún `DELETE`.
- `payments`: ningún `UPDATE` ni `DELETE`.

### 1.4 La auditoría no debe fallar en silencio

`util::audit` (`src/util.rs:101`) hace `let _ = conn.execute(...)`. Si la escritura de la auditoría falla, la acción queda y el rastro desaparece: justo lo contrario de lo que se necesita para una condonación o una anulación. Debe devolver `rusqlite::Result<()>`, llamarse con `?` y estar dentro de la transacción del punto 1.1, para que acción y auditoría vayan juntas o fallen juntas.

### 1.5 La clave de cifrado nunca se regenera sola sobre una base existente

**Principio (cap. 1, errores humanos y fallas de hardware):** el sistema debe proteger los datos de los errores previsibles del operador.

**Problema.** `Key::load_or_create` (`src/crypto.rs:13`) genera una clave nueva y **sobrescribe** `llave.key` cada vez que la clave no se puede leer o no es válida. Basta un `LLAVE_KEY` con un carácter equivocado, un archivo truncado o un archivo ausente tras una restauración: la clave buena se sobrescribe, y el registro de huéspedes y las contraseñas de streaming quedan ilegibles para siempre.

**Qué hacer.**
1. Crear la clave solo si la base es nueva (`db::is_empty`). Si no, y la clave falta o no es válida, el programa se detiene con un mensaje claro.
2. No escribir nunca sobre un archivo que ya existe.
3. Guardar en `settings` una huella de la clave (por ejemplo `HMAC(key, "llave-key-check")`) y comprobarla al arrancar. Una clave equivocada pero bien formada detiene el arranque en vez de producir datos ilegibles.

---

## Fase 2: evolución y operación

### 2.1 Migraciones con versión

**Principio (cap. 4):** el esquema va a cambiar. El código nuevo debe leer los datos viejos, y cada cambio debe ser repetible y quedar registrado.

**Problema.** `db::migrate` solo ejecuta `CREATE TABLE IF NOT EXISTS`. Una columna o restricción nueva nunca llega a un `llave.db` existente, y la base de un hotel en producción se queda atrás respecto del código.

**Qué hacer.** Una lista ordenada de migraciones, y `PRAGMA user_version` como número de versión:

```rust
const MIGRATIONS: &[&str] = &[SCHEMA_V1, V2_INVARIANTES, V3_TRIGGER_COMPROBANTES /* ... */];
// al arrancar: leer user_version, aplicar las que faltan, cada una en una transacción con su user_version
```

Reglas:
- Antes de migrar, hacer una copia de seguridad automática (`VACUUM INTO 'llave-pre-vN.db'`, ver 2.2).
- Solo migraciones aditivas o con copia de la tabla. Nunca `DROP COLUMN` sobre datos fiscales.
- Si `user_version` es mayor que el que conoce el binario, el programa no arranca: protege de un downgrade accidental.
- `lines_json` en los comprobantes: agregar un campo `"v": 1` para poder cambiar el formato de las líneas sin romper la lectura de los comprobantes antiguos.

### 2.2 Copias de seguridad coherentes y restauración probada

**Principio (cap. 1 y cap. 5, "Setting up new followers"):** una copia solo vale si es una foto coherente y si la restauración fue probada.

**Problema.** El README dice "copiar `llave.db` y `llave.key`". Con la base en modo WAL, copiar el archivo mientras el programa corre puede dar una base incoherente (faltan las páginas que siguen en `-wal`).

**Qué hacer.**
- Una copia interna periódica (por ejemplo cada hora y al cerrar caja) con `VACUUM INTO` o la backup API de SQLite (`rusqlite::backup`), en un archivo con fecha y hora, con rotación (por ejemplo 48 por hora y 30 diarias).
- Un endpoint para el administrador para descargar la última copia.
- En el README, el procedimiento de restauración y un comando `llave --verify-backup archivo.db` que abre el archivo, ejecuta `PRAGMA integrity_check` y comprueba la huella de la clave (1.5).
- Recordar que la copia de la base sin la clave no sirve: guardarlas separadas, pero las dos.

### 2.3 Visibilidad del estado del sistema

**Principio (cap. 1, operability):** quien administra el sistema debe ver enseguida si algo anda mal.

- `GET /api/health` (sin datos sensibles): versión, `user_version`, cuántos comprobantes en cola, el más antiguo sin enviar, último envío exitoso al PSE, fecha de la última copia de seguridad, tamaño de la base.
- Logs estructurados (una línea JSON por evento) en lugar de `eprintln!`: endpoint, usuario, duración, resultado. `tracing` + `tower-http::TraceLayer` lo hacen con pocas líneas.
- En las alertas del tablero, agregar "copia de seguridad fallida hace más de 24 h" y "último envío al PSE hace más de N minutos con la cola llena".

### 2.4 No bloquear todo por un panic

**Problema.** Hay decenas de `st.db.lock().unwrap()`. Si un handler entra en panic mientras tiene el lock, el `Mutex` queda *poisoned* y desde ese momento **toda** petición entra en panic, hasta que alguien reinicie el programa. En una PC de recepción sin técnico eso significa hotel parado.

**Qué hacer.** Una función `st.db()` que recupere el lock aunque esté poisoned (`lock().unwrap_or_else(|e| e.into_inner())`). La transacción del punto 1.1 ya garantiza que un panic a mitad haga rollback, así que la base queda coherente. Quitar los `unwrap()` en las rutas de petición y en el worker SUNAT (`prepare(...).unwrap()`), reemplazándolos por `?` o un log.

---

## Fase 3: comunicación con el exterior y peticiones repetidas

### 3.1 Distinguir "rechazado" de "no sé"

**Principio (cap. 8):** si una petición de red no recibe respuesta, no se sabe si llegó. Un timeout no es un rechazo.

**Problema.** El trait `Pse::send` devuelve `Result<String, String>`, y el worker (`src/sunat.rs:216`) trata **todo** `Err` como `rechazado` definitivo (línea 245). Con un PSE real, un timeout o un error 503 volvería `rechazado` un comprobante válido. Además `send` es síncrono y corre dentro de una tarea tokio: con un cliente HTTP real bloquearía el runtime.

**Qué hacer.**

```rust
enum SendOutcome { Accepted(String), Rejected(String), Retry(String) }
#[async_trait] trait Pse { async fn send(&self, r: &Outgoing) -> SendOutcome; }
```

- `Retry` deja el comprobante `pendiente`, aumenta `attempts` y fija `next_attempt_at` con backoff exponencial y jitter (por ejemplo 4 s, 8 s… hasta 5 min). Dos columnas nuevas en `receipts`.
- `Rejected` solo cuando el PSE responde con un código de error de validación SUNAT.
- Las alertas "en riesgo de vencer" ya existen: usan `attempts` para mostrar el motivo.

### 3.2 Envío idempotente al PSE

**Principio (cap. 11, exactly-once y escrituras idempotentes):** si el envío tiene éxito pero el programa se detiene antes de escribir `aceptado`, al reiniciar el comprobante sale de nuevo.

**Qué hacer.** Usar `serie-número` como clave de idempotencia ante el PSE (la propia SUNAT lo considera único). La respuesta "documento ya registrado" se trata como `Accepted` y se sigue con una consulta del CDR. Debe documentarse en la implementación real del trait `Pse`, y el `MockPse` debe simular también este caso en las pruebas.

### 3.3 Peticiones repetidas desde el navegador (idempotency key)

**Principio (cap. 11, tolerancia a fallas de punta a punta):** en una red Wi-Fi inestable el cliente reenvía la petición. Sin protección, una venta enviada dos veces son dos cobros y dos comprobantes.

**Problema.** `check-in` y `finish` están protegidos por casualidad (la segunda petición recibe 409 porque el estado ya cambió). Otros no: `sales/direct`, `rooms/{id}/charge`, `cleaning/{id}/photo` y `stock` crean un duplicado cada vez que se repiten.

**Qué hacer.**
- El cliente genera un `Idempotency-Key` (UUID) por cada acción del usuario y lo reenvía idéntico en los reintentos.
- El servidor tiene una tabla `idempotency(key PRIMARY KEY, user_id, response_json, created_at)`. En la misma transacción de la operación: si la clave existe, devuelve la respuesta guardada; si no, ejecuta y guarda. Las claves de más de 48 h se borran.
- En `limpieza.js`, que ya guarda las respuestas en el celular, si `finish` responde 409 "ya se cerró" debe tratarse como éxito.

### 3.4 Reloj de la PC de recepción

**Principio (cap. 8, relojes poco confiables):** el reloj de la computadora puede estar mal o saltar hacia atrás. Aquí el reloj decide cuánto paga el cliente (tiempo extra) y los plazos SUNAT.

**Qué hacer (poco código):**
- Al arrancar y cada hora, comparar `now()` con el `MAX(at)` de la auditoría. Si la hora actual es *anterior* al último evento registrado, mostrar una alerta alta "Reloj de la PC atrasado: revisa fecha y hora" y anotarlo en la auditoría.
- Cuando hay internet, comparar la hora local con el header `Date` de la respuesta del PSE (o de Decolecta). Una diferencia de más de 2 minutos genera una alerta.
- `util::parse_ts` (`src/util.rs:62`) con un timestamp no válido devuelve `now()` en silencio, así un dato corrupto se vuelve "ahora". Debe devolver un error (o al menos anotarlo en el log).

---

## Fase 4: seguridad del acceso

No es el tema principal del libro, pero el cap. 1 cuenta la seguridad entre los requisitos no funcionales.

1. **Hash de los PIN.** `hash_pin` (`src/auth.rs:18`) es un SHA-256 sin sal de un PIN de 4 dígitos: quien copia `llave.db` encuentra todos los PIN probando 10.000 combinaciones en menos de un segundo. Pasar a Argon2id con una sal por usuario. La columna `pin_hash UNIQUE` debe quitarse: impide que dos personas tengan el mismo PIN, y si un día hay una pantalla para crear usuarios, un PIN rechazado como "ya usado" revelará el de otra persona. Para el ingreso sin nombre de usuario, recorrer los usuarios activos (son pocos) y verificar el hash de cada uno.
2. **Sesiones con vencimiento en el servidor.** La cookie dura 16 h (`Max-Age=57600`), pero la fila en `sessions` no vence nunca: un token copiado sigue válido para siempre. Agregar `expires_at`, comprobarlo en el extractor `User` y borrar periódicamente las sesiones vencidas.
3. **Límite de intentos.** El bloqueo tras 5 errores es global (`static FAILS`): cualquiera en el Wi-Fi puede bloquear el ingreso de todos por 60 s. Además `check_admin_pin`, usado para condonaciones y anulaciones, no tiene ningún límite. Usar un contador por IP (con `ConnectInfo`) y aplicarlo también al PIN de administrador.

---

## Fase 5: mantenibilidad

### 5.1 Dos implementaciones del mismo sistema

**Principio (cap. 1, simplicity):** toda duplicación es complejidad accidental.

Existían la versión Rust (`src/`) y la versión TypeScript (`versione cloud first/src/`) con las mismas reglas, y cada regla nueva había que escribirla dos veces, con el riesgo de que las versiones divergieran. **Decisión tomada:** se conserva solo la versión servidor como producto, y la versión Rust queda congelada como referencia. Las pruebas nuevas de las fases 1 y 3 (stay huérfano, doble envío, reintento del PSE) van en `tests/api_smoke.py`.

### 5.2 Cálculos de dinero solo con enteros

`emit` calcula la base imponible con `f64` (`src/sunat.rs:109`). Con estos montos el resultado es correcto, pero para el dinero es mejor un cálculo entero y determinista: `taxable = (gravado * 100 + 59) / 118` (redondeo al más cercano). Con una prueba que compare los dos métodos en todos los montos de 0 a S/ 10.000.

### 5.3 Índices para los reportes

El resumen "Hoy" filtra por fecha sobre `payments.created_at`, `stays.started_at`, `sales.created_at` y `cleanings.started_at`, pero no hay índices en esas columnas. Hoy las tablas son pequeñas. En un año de turnos el recorrido completo se nota, y lo hace mientras tiene el único lock de la base, así que bloquea también la recepción. Agregar los índices en la migración V2.

### 5.4 Fotos en la base de datos

Las fotos son BLOB dentro de `llave.db` (hasta 2 MB cada una). La base y las copias crecen rápido. Opciones simples: una política de conservación (por ejemplo borrar las fotos de limpiezas terminadas sin incidencias a los 90 días), o guardar las fotos en una carpeta junto a la base y dejar en la base solo la ruta y el hash. La primera es suficiente y no cambia el formato de las copias.

---

## Orden de trabajo recomendado

| # | Intervención | Riesgo cubierto | Esfuerzo |
|---|---|---|---|
| 1 | 1.1 transacciones en cada handler + prueba de stay huérfano | stays dobles, cobros sin comprobante | medio |
| 2 | 1.5 clave nunca regenerada + huella | pérdida definitiva de los datos cifrados | bajo |
| 3 | 2.1 migraciones con `user_version` + copia previa a la migración | esquema congelado, actualizaciones riesgosas | medio |
| 4 | 1.2 índices únicos y CHECK, 1.3 triggers, 1.4 auditoría con `?` | invariantes violadas, historia contable modificable | bajo |
| 5 | 2.2 copias coherentes + verificación | copias inservibles | bajo |
| 6 | 3.1 / 3.2 resultados del PSE e idempotencia | comprobantes válidos marcados como rechazados, envíos dobles | medio |
| 7 | 3.3 idempotency key en el POS | ventas dobles con Wi-Fi inestable | medio |
| 8 | Fase 4: hash de los PIN, sesiones, límites | acceso no autorizado | medio |
| 9 | 2.3, 2.4, 3.4: health, logs, poison, reloj | fallas invisibles, bloqueos | bajo |
| 10 | Fase 5 | costo de mantenimiento | variable |

Los puntos 1–5 no cambian la API ni la interfaz: se pueden publicar sin tocar el frontend. Los puntos 6–8 cambian el trait `Pse`, el cliente JS (idempotency key) y el formato de los PIN.

## Cómo verificar cada fase

- `cargo test` para las reglas puras (ya existe para tiempo extra, edad y RUC): agregar IGV entero y migraciones (base vacía → última versión; base v1 con datos de prueba → última versión sin perder filas).
- `python3 tests/api_smoke.py` sobre un servidor nuevo con `LLAVE_DEMO=1`, ampliado con: check-in con factura no válida (ningún stay huérfano), doble `sales/direct` con la misma clave (una sola venta), PSE en modo "timeout" (el comprobante queda `pendiente`).
- Una prueba de falla: interrumpir el proceso (`kill -9`) durante un ciclo de check-in y check-out repetidos, reiniciar y ejecutar una consulta de coherencia (`habitaciones ocupada` = `stay abierta`, todo pago tiene comprobante, `PRAGMA integrity_check` = `ok`).
