# Versión Rust de Llave: estado, nivel, características y problemas

*Español · [Italiano](STATO.md)*

Actualizado al 21 de diciembre de 2026.

**En breve:** es un prototipo completo y funcional, pensado para correr en una PC de recepción sin internet. No está lista para uso real: la parte fiscal es simulada y hay dos problemas que pueden perder o corromper datos, ambos reproducidos. El desarrollo continúa en la versión servidor de `../versione cloud first/`, que ya corrigió la mayoría de estos problemas. Esta carpeta queda como referencia.

---

## 1. Características

### Qué hace
- **Tablero:** cuadrícula de habitaciones con cuenta regresiva, filtros por estado y alertas (turno por vencer, tiempo excedido, limpieza lenta, comprobantes no enviados, stock bajo, streaming vencido, caja cerrada, limpieza sin turno).
- **Check-in y check-out:** tarifas por bloque o pernocte hasta las 08:00, registro de huéspedes obligatorio y cifrado, bloqueo de menores, tiempo extra con tolerancia, consumos cargados a la habitación, condonación del extra con PIN de administrador.
- **Caja y POS:** venta directa o a la habitación, stock con mínimo, pago en efectivo, Yape, Plin o tarjeta, cierre "ciego" de caja.
- **SUNAT:** boleta, factura y nota de crédito con numeración por serie, IGV 18% desglosado, validación del RUC y cola de envío al PSE que sigue funcionando sin conexión.
- **Limpieza (celular):** cola, checklist con motivo para cada "No", fotos, reportes, insumos usados, alerta "habitación libre encontrada usada".
- **Streaming:** cuentas, renovaciones, pantallas y semáforo por habitación; contraseñas cifradas.
- **Reporte "Hoy"** para el administrador y **registro de auditoría** que no se puede modificar.

### Cómo está hecha
| | |
|---|---|
| Forma | Un solo binario: API, interfaz web incorporada y base de datos |
| Lenguaje | Rust 2024, axum 0.8, tokio |
| Base de datos | SQLite (rusqlite, incluido en el binario), modo WAL |
| Interfaz | HTML/CSS/JS sin frameworks en `web/`, incorporada con `include_str!` |
| Cifrado | AES-256-GCM, clave en `llave.key` fuera de la base de datos |
| Acceso | PIN numérico (4 dígitos en los datos de prueba) |
| Red | Funciona en red local sin internet; internet solo hace falta para el PSE y la consulta RENIEC |
| Tamaño | 14 módulos, unas 2.900 líneas de Rust; en total unas 4.500 líneas con la interfaz |

### Puntos fuertes (para conservar si se retoma)
- **Un solo nodo y un solo escritor** (`Mutex<Connection>`): sin problemas de réplica ni de concurrencia distribuida.
- **Auditoría solo de agregado** garantizada por triggers de SQLite.
- **Cola SUNAT en la base de datos:** el comprobante se guarda como `pendiente` y un worker lo envía después, así que no hay dos escrituras separadas entre la base y el PSE.
- **Dinero en céntimos enteros**, hora en UTC con huso fijo del Perú.
- **Se instala en un minuto:** se copia el binario y se arranca.

---

## 2. Nivel y estado

| Aspecto | Estado |
|---|---|
| Madurez | **Prototipo completo (MVP demostrativo)**: todas las funciones existen y se pueden probar |
| Compila | Sí (`cargo build --release`, verificado el 21/12/2026) |
| Pruebas | 3 pruebas unitarias (tiempo extra, edad, RUC) ok; prueba de punta a punta `tests/api_smoke.py` ok |
| SUNAT | **Simulada** (`MockPse` acepta todo): no emite comprobantes válidos |
| En producción | No |
| Desarrollo | **Detenido.** Continúa en `../versione cloud first/` (Node.js + SQLite, para Hostinger) |

### Diferencias con la versión servidor
| | Rust (esta) | Versión servidor |
|---|---|---|
| Dónde corre | PC de recepción, en red local | Servidor Hostinger, accesible desde cualquier lugar |
| Acceso | PIN compartido de 4 dígitos | Usuario y contraseña, scrypt, gestión de usuarios |
| Transacciones | Solo en 3 de las ~20 operaciones que escriben | En toda operación de escritura |
| Invariantes en la base | No | Un solo turno abierto por habitación, una sola caja abierta, etc. |
| Migraciones | No (`CREATE IF NOT EXISTS`) | Con versión (`PRAGMA user_version`) |
| Clave ausente o errónea | **Crea una nueva y sobrescribe** | El servidor no arranca |
| Copias de seguridad | Copia manual de los archivos | Automáticas cada día, comprimidas |
| Fotos | JPEG calidad 0,72 (en general 100–200 KB), guardadas para siempre | WebP de unos 60–120 KB, borradas a los 60 días |

---

## 3. Problemas

La gravedad mide el daño posible sobre datos, dinero o seguridad. Los detalles y las soluciones están en [`docs/plan-diseno.md`](docs/plan-diseno.md), que aplica los principios de *Designing Data-Intensive Applications*.

### Críticos: reproducidos el 21/12/2026

**1. Un check-in fallido deja un turno "fantasma" (`src/rooms.rs`, `checkin`)**
El turno se guarda antes de validar el comprobante, sin transacción. Prueba hecha: check-in de la 105 con factura y RUC no válido. La respuesta es 400 y la habitación sigue `libre`, pero en la base hay **1 turno abierto**. En el check-in siguiente los turnos abiertos pasan a ser **2**. El check-out puede cerrar y cobrar el equivocado, y el otro queda abierto para siempre.
El mismo esquema (varias escrituras sin transacción) está en `checkout`, `charge`, `block`, `unblock`, `cleaning::start`, `cleaning::orphan`, `cash::open`, `cash::close` y `sunat::void`.

**2. La clave de cifrado se sobrescribe (`src/crypto.rs`, `load_or_create`)**
Prueba hecha sobre una copia: arranque con `LLAVE_KEY=equivocada`. El programa creó una clave nueva y **sobrescribió el archivo de la clave** (la huella cambió). El registro de huéspedes y las contraseñas de streaming quedan ilegibles para siempre. Basta un error de tipeo, un archivo dañado o una restauración incompleta.

### Graves: por lectura del código

3. **Todo error del PSE se vuelve un rechazo definitivo** (`src/sunat.rs`, worker). Un timeout o un 503 de un PSE real marcaría como `rechazado` un comprobante válido. Además `Pse::send` es síncrono dentro de tokio.
4. **Las peticiones repetidas crean duplicados.** `sales/direct`, `charge` y `photo` no tienen protección: con un Wi-Fi inestable, un reenvío significa venta doble y comprobante doble.
5. **PIN débiles.** SHA-256 sin sal de 4 dígitos: quien copia `llave.db` obtiene todos los PIN en menos de un segundo. El bloqueo tras 5 errores es global (cualquiera puede bloquear a todos) y no se aplica al PIN de administrador.
6. **Las sesiones no vencen en el servidor.** La cookie dura 16 horas, pero el token sigue válido para siempre en la base.
7. **Sin migraciones del esquema.** Una columna o restricción nueva nunca llega a un `llave.db` ya en uso.
8. **Copias de seguridad no seguras.** El README dice copiar `llave.db`, pero en modo WAL una copia hecha con el programa encendido puede ser incoherente.

### Medios
9. **Un panic bloquea todo.** Los `lock().unwrap()` dejan el Mutex *poisoned*: después de un solo panic toda petición falla hasta reiniciar.
10. **La auditoría puede fallar en silencio** (`util::audit` ignora el error).
11. **Fechas no válidas se vuelven "ahora"** (`util::parse_ts`), y un reloj de PC equivocado cambia los montos del tiempo extra sin ningún aviso.
12. **Comprobantes y pagos se pueden modificar** con un `UPDATE`: no hay un trigger que lo impida, como sí lo hay para la auditoría.
13. **Faltan índices para los reportes** (`payments.created_at`, `stays.started_at`, …): con los meses el reporte "Hoy" se vuelve lento y mantiene ocupado el lock.

### Menores
14. IGV calculado con `f64` (hoy correcto, pero mejor con enteros).
15. Las fotos quedan en la base para siempre (JPEG de 100–200 KB cada una).
16. `pin_hash UNIQUE`: dos personas no pueden tener el mismo PIN.

---

## 4. Si se quiere retomar

En este orden:
1. Una transacción en cada handler que escribe, más una prueba del turno fantasma.
2. Crear la clave solo sobre una base nueva; si no, detenerse, y guardar una huella de la clave en la base.
3. Migraciones con `PRAGMA user_version` e índices únicos para las invariantes.
4. Copias de seguridad con `VACUUM INTO`.
5. Conectar un PSE real, con resultados `Accepted` / `Rejected` / `Retry` y envío idempotente.
6. Contraseñas con sal (Argon2/scrypt) y vencimiento de sesiones.

Todos estos puntos salvo el 5 ya están hechos en la versión servidor, que sirve de referencia.

## 5. Arranque (para probarla)

```bash
cd "versione rust"
cargo build --release
LLAVE_DEMO=1 ./target/release/llave          # http://localhost:8080 · PIN 1234 / 1111 / 2222 / 3333
python3 tests/api_smoke.py http://127.0.0.1:8080   # sobre una base nueva con LLAVE_DEMO=1
```

`llave.db` y `llave.key` en esta carpeta son los datos locales de pruebas anteriores (no se publican en el repositorio). Siempre van juntos.
