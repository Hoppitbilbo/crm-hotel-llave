"""Prueba de humo de la API completa. Uso: python3 tests/api_smoke.py http://127.0.0.1:8099
Requiere un servidor recién creado con LLAVE_DEMO=1. Funciona con cualquier combinación de LLAVE_SUNAT y LLAVE_RENIEC:
lee los módulos activos de /api/me. Opcional: LLAVE_DB_FILE=ruta/llave.db para comprobar también lo guardado en la base."""
import json
import os
import sqlite3
import sys
import time
import urllib.request
from http.cookiejar import CookieJar

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8099"


class Client:
    def __init__(self, username, password, expect=200):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
        self.call("POST", "/api/login", {"username": username, "password": password}, expect)

    def call(self, method, path, body=None, expect=200):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(BASE + path, data=data, method=method, headers={"content-type": "application/json"})
        try:
            with self.op.open(req) as r:
                status, payload = r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            status, payload = e.code, json.loads(e.read() or b"null")
        assert status == expect, f"{method} {path} → {status} (esperado {expect}): {payload}"
        return payload


def room(board, number):
    return next(r for r in board["rooms"] if r["number"] == number)


def tariff(board, type_id, name):
    return next(t for t in board["tariffs"] if t["type_id"] == type_id and t["name"] == name)


ok = lambda msg: print("  ✓", msg)

print("Acceso con usuario y contraseña")
Client("carla", "equivocada", expect=400)
Client("nadie", "carla1234", expect=400)
ok("contraseña o usuario equivocado rechazado")
rec = Client("Carla", "carla1234")
adm = Client("rosa", "rosa1234")
cl = Client("juana", "juana1234")
ok("ingreso de recepción, admin y limpieza (usuario sin distinguir mayúsculas)")
rec.call("GET", "/api/users", expect=403)
adm.call("POST", "/api/users", {"name": "Nueva", "username": "nueva", "role": "limpieza", "password": "corta"}, 400)
nid = adm.call("POST", "/api/users", {"name": "Lucía Ramos", "username": "lucia", "role": "limpieza", "password": "lucia-2026"})["id"]
adm.call("POST", "/api/users", {"name": "Otra", "username": "lucia", "role": "limpieza", "password": "otra-2026x"}, 409)
lu = Client("lucia", "lucia-2026")
assert lu.call("GET", "/api/me")["role"] == "limpieza"
lu.call("GET", "/api/board", expect=403)
ok("admin crea usuario de limpieza; entra y solo ve su parte")
lu.call("POST", "/api/me/password", {"current": "mal", "password": "lucia-nueva-1"}, 403)
lu.call("POST", "/api/me/password", {"current": "lucia-2026", "password": "lucia-nueva-1"})
Client("lucia", "lucia-2026", expect=400)
lu = Client("lucia", "lucia-nueva-1")
ok("cambio de la propia contraseña")
adm.call("POST", "/api/users", {"id": nid, "name": "Lucía Ramos", "username": "lucia", "role": "limpieza", "active": False})
lu.call("GET", "/api/me", expect=401)
Client("lucia", "lucia-nueva-1", expect=400)
ok("usuario desactivado: sesión cerrada y sin acceso")
me_adm = adm.call("GET", "/api/me")
adm.call("POST", "/api/users", {"id": me_adm["id"], "name": "Rosa", "username": "rosa", "role": "recepcion"}, 403)
ok("el admin no puede quitarse el rol a sí mismo")

feat = rec.call("GET", "/api/me")["features"]
SUNAT, RENIEC = feat["sunat"], feat["reniec"]
print(f"Módulos: SUNAT {'activo' if SUNAT else 'desactivado'} · RENIEC {'activo' if RENIEC else 'desactivado'}")
if RENIEC:
    rec.call("GET", "/api/dni?numero=123", expect=400)
    ok("RENIEC activo: la consulta existe (DNI corto rechazado sin llamar a Decolecta)")
else:
    err = rec.call("GET", "/api/dni?numero=45678912", expect=404)
    assert "desactivado" in err["error"], err
    ok("RENIEC desactivado: la consulta no existe")
DB = os.environ.get("LLAVE_DB_FILE")
def db_val(sql, *args):
    with sqlite3.connect(DB) as con:
        return con.execute(sql, args).fetchone()[0]

b = rec.call("GET", "/api/board")
r103, r105, r203 = room(b, "103"), room(b, "105"), room(b, "203")
adult = {"name": "Juan Pérez Quispe", "doc_type": "DNI", "doc": "45678912", "birthdate": "1992-03-14"}
minor = {"name": "Menor de Prueba", "doc_type": "DNI", "doc": "78945612", "birthdate": "2010-05-01"}

print("Check-in")
rec.call("POST", f"/api/rooms/{r103['id']}/checkin",
         {"tariff_id": tariff(b, 1, "3 horas")["id"], "guests": [adult, minor], "pay_mode": "adelantado", "method": "yape"}, 403)
ok("menor de edad bloqueado")
rec.call("POST", f"/api/rooms/{r103['id']}/checkin", {"tariff_id": tariff(b, 1, "3 horas")["id"], "guests": [], "pay_mode": "al_salir"}, 400)
ok("registro de huéspedes obligatorio")
rec.call("POST", f"/api/rooms/{r103['id']}/checkin", {"tariff_id": tariff(b, 2, "3 horas")["id"], "guests": [adult], "pay_mode": "al_salir"}, 400)
ok("tarifa de otro tipo rechazada")
res = rec.call("POST", f"/api/rooms/{r103['id']}/checkin",
               {"tariff_id": tariff(b, 1, "3 horas")["id"], "guests": [adult], "pay_mode": "adelantado", "method": "yape",
                "external_ref": "B777-0001"})
if SUNAT:
    assert res["receipt"]["code"].startswith("B001-") and res["receipt"]["total_cents"] == 4000
    ok(f"check-in 103 con boleta {res['receipt']['code']}")
    if DB:
        assert db_val("SELECT external_ref FROM payments WHERE stay_id=?", res["stay_id"]) is None
        ok("con SUNAT la referencia externa se ignora")
else:
    assert res["receipt"] is None, res
    ok("check-in 103 cobrado sin comprobante electrónico")
    if DB:
        assert db_val("SELECT external_ref FROM payments WHERE stay_id=?", res["stay_id"]) == "B777-0001"
        assert db_val("SELECT COUNT(*) FROM receipts") == 0
        ok("pago guardado con el N° de comprobante externo; ningún comprobante emitido")
rec.call("POST", f"/api/rooms/{r103['id']}/checkin", {"tariff_id": tariff(b, 1, "3 horas")["id"], "guests": [adult], "pay_mode": "al_salir"}, 409)
ok("doble check-in bloqueado")

print("Consumos y check-out")
prods = rec.call("GET", "/api/products")["products"]
beer = next(p for p in prods if p["name"] == "Cerveza lata")
rec.call("POST", f"/api/rooms/{r203['id']}/charge", {"product_id": beer["id"], "qty": 1})
q = rec.call("GET", f"/api/rooms/{r203['id']}/quote")
assert q["extra_blocks"] == 1 and q["extra_cents"] == 1500, q
ok(f"cotización 203: extra {q['extra_cents']} · total {q['to_pay_cents']}")
rec.call("POST", f"/api/rooms/{r203['id']}/checkout", {"method": "efectivo", "waive": True, "waive_pin": "no-es-esta"}, 403)
ok("condonar sin contraseña de admin válida rechazado")
if SUNAT:
    rec.call("POST", f"/api/rooms/{r203['id']}/checkout",
             {"method": "tarjeta", "receipt": {"kind": "factura", "doc_type": "RUC", "doc": "20601234566", "name": "X SAC"}}, 400)
    ok("RUC con dígito verificador malo rechazado")
    res = rec.call("POST", f"/api/rooms/{r203['id']}/checkout",
                   {"method": "tarjeta", "receipt": {"kind": "factura", "doc_type": "RUC", "doc": "20601234565", "name": "EMPRESA CLIENTE SAC"}})
    assert res["receipt"]["code"].startswith("F001-") and res["charged_cents"] == 7000 + 1500 + 2100
    ok(f"check-out 203 con factura {res['receipt']['code']} por {res['charged_cents']}")
else:
    rec.call("POST", f"/api/rooms/{r203['id']}/checkout", {"method": "tarjeta", "external_ref": "x" * 41}, 400)
    ok("N° externo demasiado largo rechazado")
    res = rec.call("POST", f"/api/rooms/{r203['id']}/checkout", {"method": "tarjeta", "external_ref": "F001-99"})
    assert res["receipt"] is None and res["charged_cents"] == 7000 + 1500 + 2100, res
    ok(f"check-out 203 cobrado {res['charged_cents']} con N° externo, sin comprobante electrónico")

print("Venta directa y límite S/ 700")
dec = next(p for p in prods if p["name"] == "Decoración romántica")
if SUNAT:
    rec.call("POST", "/api/sales/direct", {"items": [{"product_id": dec["id"], "qty": 21}], "method": "efectivo"}, 400)
    ok("boleta > S/ 700 sin DNI rechazada")
res = rec.call("POST", "/api/sales/direct", {"items": [{"product_id": beer["id"], "qty": 2}], "method": "plin"})
ok(f"venta directa {res['receipt']['code'] if SUNAT else 'sin comprobante electrónico'}")
assert (res["receipt"] is not None) == SUNAT
energ = next(p for p in prods if p["name"] == "Energizante")
rec.call("POST", "/api/sales/direct", {"items": [{"product_id": energ["id"], "qty": 99}], "method": "plin"}, 409)
ok("sin stock suficiente rechazado")

print("Limpieza")
qq = cl.call("GET", "/api/cleaning/queue")
r203_clean = next(x for x in qq["to_clean"] if x["number"] == "203")
cid = cl.call("POST", "/api/cleaning/start", {"room_id": r203_clean["id"]})["cleaning_id"]
cl.call("POST", "/api/cleaning/start", {"room_id": r203_clean["id"]}, 409)
ok("una limpieza a la vez")
det = cl.call("GET", f"/api/cleaning/{cid}")
assert any("Jacuzzi" in i["label"] for i in det["items"])
png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
cl.call("POST", f"/api/cleaning/{cid}/photo", {"item_id": det["items"][0]["id"], "data": png})
results = [{"item_id": i["id"], "status": "hecho"} for i in det["items"]]
cl.call("POST", f"/api/cleaning/{cid}/finish", {"results": results[:-1]}, 400)
ok("checklist incompleta rechazada")
results[1] = {"item_id": det["items"][1]["id"], "status": "no_hecho"}
cl.call("POST", f"/api/cleaning/{cid}/finish", {"results": results}, 400)
ok("'no hecho' sin motivo rechazado")
results[1]["reason"] = "Sin desinfectante"
amen = det["amenities"][0]
res = cl.call("POST", f"/api/cleaning/{cid}/finish",
              {"results": results, "incidents": [{"kind": "tv", "note": "Control remoto sin pilas"}], "used": [{"product_id": amen["id"], "qty": 2}]})
assert res["result"] == "bloqueada"
ok("ítem crítico no hecho → habitación bloqueada")

free = cl.call("GET", "/api/cleaning/queue")["free_rooms"]
r204 = next(x for x in free if x["number"] == "204")
cid2 = cl.call("POST", "/api/cleaning/orphan", {"room_id": r204["id"], "note": "Cama deshecha"})["cleaning_id"]
det2 = cl.call("GET", f"/api/cleaning/{cid2}")
res = cl.call("POST", f"/api/cleaning/{cid2}/finish", {"results": [{"item_id": i["id"], "status": "hecho"} for i in det2["items"]]})
assert res["result"] == "libre"
b = rec.call("GET", "/api/board")
assert any(a["kind"] == "sin_turno" for a in b["alerts"])
ok("limpieza sin turno → alerta al dueño")

rec.call("POST", f"/api/rooms/{r203['id']}/unblock", {"pin": "carla1234"}, 403)
rec.call("POST", f"/api/rooms/{r203['id']}/unblock", {"pin": "rosa1234"})
ok("desbloqueo con contraseña de admin → por limpiar")

print("SUNAT")
if not SUNAT:
    assert "desactivado" in adm.call("POST", "/api/settings/pse", {"online": False}, 404)["error"]
    rec.call("POST", "/api/receipts/1/void", {"pin": "rosa1234", "reason": "Prueba de anulación"}, 404)
    lst = rec.call("GET", "/api/receipts")
    assert lst["receipts"] == [] and not rec.call("GET", "/api/me")["has_receipts"]
    ok("SUNAT desactivado: sin anulación ni PSE; historial vacío y consultable")
else:
    adm.call("POST", "/api/settings/pse", {"online": False})
    rec.call("POST", "/api/sales/direct", {"items": [{"product_id": beer["id"], "qty": 1}], "method": "efectivo"})
    time.sleep(5)
    h = rec.call("GET", "/api/receipts")["health"]
    assert h["pendiente"] >= 1 and not h["pse_online"]
    ok(f"sin conexión: {h['pendiente']} en cola")
    adm.call("POST", "/api/settings/pse", {"online": True})
    time.sleep(5)
    lst = rec.call("GET", "/api/receipts")
    assert lst["health"]["pendiente"] == 0, lst["health"]
    ok(f"reconexión: todo aceptado ({lst['health']['aceptado']})")
    fact = next(x for x in lst["receipts"] if x["code"].startswith("F001"))
    d = rec.call("GET", f"/api/receipts/{fact['id']}")["receipt"]
    assert d["taxable_cents"] + d["igv_cents"] == d["total_cents"]
    ok(f"IGV: base {d['taxable_cents']} + IGV {d['igv_cents']} = {d['total_cents']}")
    nc = rec.call("POST", f"/api/receipts/{fact['id']}/void", {"pin": "rosa1234", "reason": "Error en razón social"})
    assert nc["nota_credito"]["code"].startswith("FC01")
    ok(f"anulación → {nc['nota_credito']['code']}")

print("Streaming, caja y reporte")
s = adm.call("GET", "/api/streaming")
assert any(r["coverage"] == "rojo" for r in s["rooms"])
adm.call("GET", f"/api/streaming/{s['accounts'][0]['id']}/secret")
rec.call("GET", f"/api/streaming/{s['accounts'][0]['id']}/secret", expect=403)
ok("clave visible solo para admin")
c = rec.call("GET", "/api/cash")
assert "expected_cash_cents" not in c
ok("recepción no ve el efectivo esperado (cierre ciego)")
res = rec.call("POST", "/api/cash/close", {"counted_cents": 12345})
assert "difference_cents" not in res
rep = adm.call("GET", "/api/report/today")
assert rep["shifts"] and rep["minors_blocked"] == 1 and rep["orphan_cleanings"] == 1 and rep["voids"] == (1 if SUNAT else 0)
ok(f"reporte: {rep['stays']} turnos · ingreso {rep['income_cents']} · diferencia caja {rep['shifts'][0]['difference_cents']}")
au = adm.call("GET", "/api/audit")["audit"]
assert any(a["action"] == "menor_bloqueado" for a in au)
cl.call("GET", "/api/board", expect=403)
ok("limpieza no accede al tablero de recepción")

print("Análisis, gastos y exportación")
import datetime, io, zipfile, xml.dom.minidom
hoy = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-5))).date()
desde = (hoy - datetime.timedelta(days=29)).isoformat()
q = f"from={desde}&to={hoy.isoformat()}"
an = adm.call("GET", f"/api/analytics?{q}")
t = an["totals"]
assert len(an["series"]) == 30 and t["stays"] == sum(d["stays"] for d in an["series"]), "la serie diaria suma el total"
assert t["income_cents"] == sum(d["income_cents"] for d in an["series"]) and t["income_cents"] > 0
assert sum(map(sum, an["heatmap"])) == t["stays"], "el mapa de calor suma los turnos"
assert sum(m["cents"] for m in an["methods"]) == t["income_cents"], "los medios de pago suman los ingresos"
assert t["result_cents"] == t["income_cents"] - t["outflow_cents"]
assert an["taxes"]["source"] == ("comprobantes" if SUNAT else "estimado")
assert an["problems"] and an["suggestions"], "con el historial demo hay problemas y sugerencias"
ok(f"análisis 30 días: {t['stays']} turnos · ingresos {t['income_cents']} · {len(an['problems'])} problemas · {len(an['suggestions'])} sugerencias")
rec.call("GET", f"/api/analytics?{q}", expect=403)
rec.call("GET", "/api/expenses", expect=403)
adm.call("GET", "/api/analytics?from=2020-01-01&to=2026-01-01", expect=400)
ok("análisis solo para admin y con rango máximo")
g = adm.call("POST", "/api/expenses", {"category": "insumos", "description": "=1+1 prueba", "amount_cents": 1000, "invoice": True})
adm.call("POST", "/api/expenses", {"category": "inventada", "description": "x", "amount_cents": 1}, expect=400)
an2 = adm.call("GET", f"/api/analytics?{q}")
assert an2["totals"]["expenses_cents"] == t["expenses_cents"] + 1000
ok("gasto registrado entra en el resultado")

def raw(client, path):
    req = urllib.request.Request(BASE + path)
    with client.op.open(req) as r:
        return r.headers, r.read()
h, body = raw(adm, f"/api/analytics/export?format=csv&dataset=gastos&{q}")
txt = body.decode("utf-8")
assert txt.startswith("\ufeffFecha,") and "'=1+1 prueba" in txt, "CSV con BOM y fórmulas neutralizadas"
h, body = raw(adm, f"/api/analytics/export?format=xlsx&{q}")
z = zipfile.ZipFile(io.BytesIO(body))
assert z.testzip() is None
for n in z.namelist():
    xml.dom.minidom.parseString(z.read(n))
wb = z.read("xl/workbook.xml").decode()
for sheet in ["Resumen", "Por día", "Pagos", "Ventas", "Turnos", "Gastos", "Alertas"]:
    assert f'name="{sheet}"' in wb, sheet
assert ('name="Comprobantes"' in wb) == SUNAT
assert sum(1 for n in z.namelist() if n.startswith("xl/charts/")) == 5
ok(f"Excel: {len(body)} bytes, {wb.count('<sheet ')} hojas, 5 gráficos, XML válido")
adm.call("POST", f"/api/expenses/{g['id']}/delete", {"pin":"rosa1234"})
assert any(a["action"] == "gasto_borrado" for a in adm.call("GET", "/api/audit")["audit"])
ok("gasto borrado y anotado en el registro")
print("TODO OK")
