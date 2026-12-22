# Llave · versión Rust

*Español · [Italiano](README.it.md)*

> **Prototipo, desarrollo detenido.** Estado, nivel y problemas conocidos: [ESTADO.md](ESTADO.md). La versión en desarrollo está en [`../versione cloud first/`](../versione%20cloud%20first/).

Sistema de gestión para hoteles por horas y centros de masajes en el Perú. Un solo binario Rust que contiene la API, la interfaz web y la base de datos SQLite: se copia en una PC de recepción y se arranca. No hacen falta internet ni un servidor externo para trabajar. Internet solo se necesita para enviar los comprobantes al PSE.

La interfaz está en español (Perú), con un estilo sobrio (marfil, azul noche, filete dorado) pensado primero para el tacto: cada control mide al menos 48 px, para tablet y celular en recepción. Cada habitación es una tarjeta: la franja de color a la izquierda es el estado, la barra inferior es el tiempo que queda. El nombre del hotel (`nombre_comercial` en los ajustes) aparece arriba a la derecha.

## Arranque

```bash
cargo build --release
LLAVE_DEMO=1 ./target/release/llave      # con datos de prueba
# o bien ./target/release/llave          # base vacía con habitaciones, tarifas y productos de ejemplo
```

Abre `http://localhost:8080`. PIN de prueba:

| Rol | Nombre | PIN |
| --- | --- | --- |
| Administración | Rosa | 1234 |
| Recepción | Carla | 1111 |
| Limpieza | Doris / Juana | 2222 / 3333 |

El personal de limpieza abre la misma dirección desde el celular, en la red Wi-Fi interna: con su PIN llega a la app de limpieza (`/limpieza`).

| Variable | Predeterminado | Para qué sirve |
| --- | --- | --- |
| `LLAVE_ADDR` | `0.0.0.0:8080` | Dirección y puerto |
| `LLAVE_DB` | `llave.db` | Archivo de la base de datos |
| `LLAVE_KEY` / `LLAVE_KEY_FILE` | `llave.key` | Clave AES-256 para los datos de huéspedes y las contraseñas de streaming |
| `LLAVE_DEMO` | — | `1` = carga turnos, caja y alertas de prueba en la primera apertura |

**Copia de seguridad**: copia juntos `llave.db` y `llave.key`, con el programa detenido. Sin la clave, los datos cifrados no se pueden leer.

## Qué hace

**Tablero**: cuadrícula de habitaciones con cuenta regresiva y filtros por estado. Arriba, una franja de alertas: turno por vencer, tiempo excedido, limpieza lenta, comprobantes no enviados, stock bajo, streaming vencido, caja cerrada, limpieza sin turno. Un indicador dice cuántas habitaciones están libres, o "Completo".

**Check-in** ("Entregar llave"): tarifa por bloque o pernocte hasta las 08:00, registro de huéspedes obligatorio (cifrado) con bloqueo automático de menores, pago inmediato o a la salida, boleta o factura.

**Check-out** ("Recibir llave"): tiempo extra calculado con tolerancia y bloques, consumos cargados a la habitación, condonación del extra solo con PIN de administrador. La habitación pasa sola a "Por limpiar".

**Caja y POS**: venta directa o cargo a la habitación, stock con mínimo y motivo de cada ajuste, pago con efectivo, Yape, Plin o tarjeta. Cierre ciego: quien cierra cuenta el efectivo sin ver el esperado, y la diferencia la ve solo el administrador.

**SUNAT**: numeración por serie (B001, F001, BC01, FC01). IGV 18% desglosado de los precios. RUC validado con el dígito verificador. La boleta sobre S/ 700 pide el documento del cliente. Una cola envía al PSE cada 4 segundos: si falta internet se sigue emitiendo y todo sale al volver. El panel muestra pendientes, aceptados, rechazados y los documentos cerca del plazo. La anulación emite una nota de crédito con PIN de administrador. El ticket se imprime en 80 mm.

**Limpieza** (celular): cola por tiempo de espera, con prioridad si no hay habitaciones libres. Checklist con Hecho / No / No aplica: cada "No" pide el motivo, y un punto obligatorio no hecho bloquea la habitación. Fotos reducidas en el celular antes de enviarlas, reportes (daño, faltante, objeto olvidado, TV), insumos usados que descuentan stock. Las respuestas quedan guardadas en el celular si la página se recarga. El botón "Encontré usada una habitación libre" crea una alerta de **limpieza sin turno**, la señal principal de un turno vendido por fuera.

**Streaming**: cuentas con fecha de renovación, pantallas y habitaciones asignadas. Semáforo por habitación: verde, amarillo si está por vencer o con TV reportada, rojo si está vencida, bloqueada o sin cuenta. Contraseñas cifradas, visibles solo para el administrador y anotadas en la auditoría.

**Hoy** (administrador): ingresos por medio de pago, turnos, rotación, ticket medio, turnos por hora y por habitación, tiempos de limpieza por persona, cierres de caja con diferencia, condonaciones, anulaciones, menores bloqueados.

**Registro**: auditoría de cada acción. La propia base de datos impide modificarla o borrarla (triggers).

## Estructura

```
src/
  main.rs       rutas y arranque
  db.rs         esquema, datos iniciales y de prueba
  auth.rs       PIN, sesiones, roles, PIN de administrador para acciones sensibles
  rooms.rs      tablero, check-in/out, tiempo extra, bloqueos
  pos.rs        productos, stock, venta directa
  cash.rs       turnos de caja con cierre ciego
  sunat.rs      comprobantes, IGV, RUC, cola hacia el PSE (trait Pse)
  cleaning.rs   cola, checklist, fotos, reportes
  streaming.rs  cuentas, cobertura por habitación, alertas
  report.rs     resumen del día y auditoría
  crypto.rs     AES-256-GCM
web/            HTML/CSS/JS sin build, fuentes incluidas (OFL)
tests/          prueba de punta a punta de la API
```

## Pruebas

```bash
cargo test                                   # tiempo extra, edad, RUC
LLAVE_DEMO=1 LLAVE_ADDR=127.0.0.1:8099 ./target/release/llave &
python3 tests/api_smoke.py http://127.0.0.1:8099   # 26 controles sobre el flujo completo
```

## Antes de pasar a producción

Ver primero los problemas críticos de [ESTADO.md](ESTADO.md). Además:

- **PSE real**: implementar el trait `Pse` en `sunat.rs` con la API del proveedor elegido (Nubefact, Efact, Bizlinks…). Normalmente es el PSE quien genera el XML UBL 2.1, lo firma con el certificado digital y devuelve CDR y QR. `MockPse` acepta todo.
- **Plazos y reglas fiscales**: `plazo_boleta_dias` y `plazo_factura_dias` están en la tabla `settings`. Deben confirmarse con el contador del cliente.
- **PIN**: hoy usan SHA-256 y un freno a los intentos. Para producción, pasar a Argon2 y a un freno por dispositivo.
- **HTTPS**: poner un proxy inverso (por ejemplo Caddy) delante si el acceso llega desde fuera de la red local.
- **Registro de extranjeros**: para el sistema de Migraciones faltan todavía el campo nacionalidad en el formulario de check-in (la API ya lo acepta) y el envío.
- **Streaming**: los términos de Netflix solo permiten uso personal y no comercial. El modo "huésped" (el cliente usa su propia cuenta y quien limpia cierra la sesión) ya está previsto en el checklist.
