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
adm.call("POST", f"/api/expenses/{g['id']}/delete")
assert any(a["action"] == "gasto_borrado" for a in adm.call("GET", "/api/audit")["audit"])
ok("gasto borrado y anotado en el registro")

print("Personal, pagos, llaves y recordatorios")
mes = hoy.isoformat()[:7]
for path in ["/api/staff", "/api/payroll", "/api/keys", "/api/reminders"]:
    if path != "/api/keys":
        rec.call("GET", path, expect=403)
    cl.call("GET", path, expect=403)
assert not any(a["kind"] == "personal" for a in rec.call("GET", "/api/board")["alerts"])
assert any(a["kind"] == "personal" for a in adm.call("GET", "/api/board")["alerts"])
ok("solo el administrador ve el personal y sus avisos")
uid = adm.call("POST", "/api/users", {"name": "Marta Prueba", "username": "marta", "role": "limpieza", "password": "marta-2026"})["id"]
ma = Client("marta", "marta-2026")
ficha = {"name": "Marta Prueba", "position": "Limpieza", "user_id": uid, "contract": "planilla", "hired_on": f"{mes}-01",
         "salary_cents": 100000, "pension_bp": 1000, "pay_from": mes, "private": {"doc_type": "DNI", "doc": "45671234", "bank": "BCP 123"}}
adm.call("POST", "/api/staff", {**ficha, "private": {"doc_type": "DNI", "doc": "12"}}, 400)
eid = adm.call("POST", "/api/staff", ficha)["id"]
adm.call("POST", "/api/staff", ficha, 409)
assert adm.call("GET", f"/api/staff/{eid}/private")["doc"] == "45671234"
assert "45671234" not in json.dumps(adm.call("GET", "/api/staff")) + json.dumps(adm.call("GET", "/api/audit"))
if DB:
    assert "45671234" not in db_val("SELECT private_enc FROM employees WHERE id=?", eid)
ok("ficha creada; documento cifrado y fuera de listas y registro")
fila = lambda: next(r for r in adm.call("GET", f"/api/payroll?month={mes}")["rows"] if r["id"] == eid)
assert fila()["due_cents"] == 90000, fila()
pago = lambda kind, cents, expect=200, **k: adm.call("POST", "/api/payroll", {"employee_id": eid, "month": mes, "kind": kind, "amount_cents": cents, **k}, expect)
g0 = adm.call("GET", f"/api/analytics?{q}")["totals"]["expenses_cents"]
pago("pago", 90001, 409, method="yape")
pago("pago", 1000, 400)
ade = pago("adelanto", 20000, method="yape")["id"]
pago("bono", 10000)
assert fila()["pending_cents"] == 100000 + 10000 - 11000 - 20000, fila()
assert adm.call("GET", f"/api/analytics?{q}")["totals"]["expenses_cents"] == g0 + 20000
gasto = next(x for x in adm.call("GET", "/api/expenses")["expenses"] if "Marta" in x["description"])
adm.call("POST", f"/api/expenses/{gasto['id']}/delete", expect=409)
adm.call("POST", f"/api/payroll/{ade}/delete")
assert adm.call("GET", f"/api/analytics?{q}")["totals"]["expenses_cents"] == g0
ok("pagos: sin pago doble, el gasto se crea y se borra junto con el pago")
sig = (hoy.replace(day=1) + datetime.timedelta(days=32)).isoformat()[:7]
adm.call("POST", "/api/staff", {**ficha, "id": eid, "salary_cents": 200000, "pay_from": sig})
assert fila()["salary_cents"] == 100000
sueldos = lambda: [a["text"] for a in adm.call("GET", "/api/board")["alerts"] if a["text"].startswith("Sueldos de ")]
rec.call("POST", "/api/payroll/payday", {"day": 30, "notice_days": 3}, 403)
adm.call("POST", "/api/payroll/payday", {"day": 32, "notice_days": 3}, 400)
adm.call("POST", "/api/payroll/payday", {"day": hoy.day, "notice_days": 0})
assert len(sueldos()) == 1 and "se pagan hoy" in sueldos()[0], sueldos()
if (hoy + datetime.timedelta(days=1)).month == hoy.month:
    adm.call("POST", "/api/payroll/payday", {"day": hoy.day + 1, "notice_days": 0})
    assert sueldos() == []
    adm.call("POST", "/api/payroll/payday", {"day": hoy.day + 1, "notice_days": 1})
    assert "en 1 d" in sueldos()[0]
adm.call("POST", "/api/payroll/payday", {"day": hoy.day, "notice_days": 0})
for r in adm.call("GET", f"/api/payroll?month={mes}")["rows"]:
    if r["pending_cents"] > 0:
        adm.call("POST", "/api/payroll", {"employee_id": r["id"], "month": mes, "kind": "pago", "amount_cents": r["pending_cents"], "method": "yape"})
assert sueldos() == []
ok("aviso de sueldos: sale según el día de pago y desaparece al pagar a todos")
ok("el aumento vale desde su mes y no cambia los anteriores")
kid = adm.call("POST", "/api/keys", {"code": "z-9", "label": "Lavandería"})["id"]
adm.call("POST", "/api/keys", {"code": "Z-9", "label": "Otra"}, 409)
rec.call("POST", "/api/keys", {"code": "R-1", "label": "No"}, 403)
rec.call("GET", f"/api/keys/{kid}/history", expect=403)
assert "salary" not in json.dumps(rec.call("GET", "/api/keys"))
rec.call("POST", f"/api/keys/{kid}/give", {"employee_id": eid})
rec.call("POST", f"/api/keys/{kid}/return", {"lost": False})
ok("recepción entrega y recibe llaves; no las crea ni ve sueldos")
adm.call("POST", f"/api/keys/{kid}/give", {"employee_id": eid})
adm.call("POST", f"/api/keys/{kid}/give", {"employee_id": eid}, 409)
res = adm.call("POST", f"/api/staff/{eid}/end", {"ended_on": hoy.isoformat()})
assert res["access_revoked"] and res["keys"] == ["Z-9"]
ma.call("GET", "/api/me", expect=401)
Client("marta", "marta-2026", expect=400)
assert any("Z-9" in a["text"] for a in adm.call("GET", "/api/board")["alerts"])
adm.call("POST", f"/api/keys/{kid}/return", {"lost": True})
assert adm.call("GET", f"/api/keys/{kid}/history")["loans"][0]["outcome"] == "perdida"
adm.call("POST", f"/api/keys/{kid}/give", {"employee_id": eid}, 409)
ok("cese: sesión cerrada, sin acceso y aviso de la llave no devuelta")
yo = next(e for e in adm.call("GET", "/api/staff")["employees"] if e["user_id"] == me_adm["id"])
adm.call("POST", f"/api/staff/{yo['id']}/end", {"ended_on": hoy.isoformat()}, 403)
assert next(e for e in adm.call("GET", "/api/staff")["employees"] if e["id"] == yo["id"])["ended_on"] is None
ok("el admin no puede cesarse a sí mismo")
rid = adm.call("POST", "/api/reminders", {"title": "IGV", "category": "sunat", "due_on": "2027-01-31", "repeat": "mensual", "notice_days": 5})["id"]
assert adm.call("POST", f"/api/reminders/{rid}/done", {"due_on": "2027-01-31"})["next_due"] == "2027-02-28"
adm.call("POST", f"/api/reminders/{rid}/done", {"due_on": "2027-01-31"}, 409)
assert adm.call("POST", f"/api/reminders/{rid}/done", {"due_on": "2027-02-28"})["next_due"] == "2027-03-31"
ok("recordatorio mensual: avanza una sola vez y respeta fin de mes")

print("Quejas y premios de limpieza")
cl.call("GET", "/api/complaints", expect=403)
cl.call("POST", "/api/complaints", {"severity": "leve", "note": "abc", "employee_id": 1}, 403)
rec.call("GET", "/api/awards", expect=403)
rec.call("POST", "/api/awards", {}, 403)
adm.call("POST", "/api/awards/rules", {"bonus_cents": 10000, "best_cents": 5000, "min_cleanings": 1})
juana = lambda: next(r for r in adm.call("GET", f"/api/awards?month={mes}")["rows"] if r["name"] == "Juana")
quejas = lambda who: who.call("GET", "/api/complaints")["complaints"]
for x in quejas(adm):
    adm.call("POST", f"/api/complaints/{x['id']}/review", {"status": "descartada"})
antes = juana()
assert antes["reports"] >= 1 and antes["incomplete"] >= 1 and antes["pending"] == 0, antes
rec.call("POST", "/api/complaints", {"severity": "grave", "note": "Sin persona ni habitación"}, 400)
res = rec.call("POST", "/api/complaints", {"room_id": r203["id"], "severity": "grave", "note": "Jacuzzi sucio"})
assert res["person"] == "Juana", res
assert juana()["score"] == antes["score"] and juana()["pending"] == 1
rec.call("POST", f"/api/complaints/{res['id']}/review", {"status": "descartada"}, 403)
dar = lambda who, award, cents, expect=200: adm.call("POST", "/api/awards", {"employee_id": who["id"], "month": mes, "award": award, "amount_cents": cents}, expect)
dar(antes, "bono", antes["bonus_cents"], 409)
ok("queja asignada a quien limpió; pendiente no quita puntos y frena el bono")
adm.call("POST", f"/api/complaints/{res['id']}/review", {"status": "confirmada"})
con = juana()
assert con["grave"] == 1 and con["score"] < antes["score"] and con["bonus_cents"] <= 5000, con
adm.call("POST", f"/api/complaints/{res['id']}/review", {"status": "descartada"})
assert juana()["score"] == antes["score"]
ok(f"confirmada baja de {antes['score']} a {con['score']} puntos; descartada los devuelve")
deuda = lambda i: next(r for r in adm.call("GET", f"/api/payroll?month={mes}")["rows"] if r["id"] == i)["extras_cents"]
assert antes["bonus_cents"] > 0, antes
e0 = deuda(antes["id"])
dar(antes, "bono", antes["bonus_cents"] + 1, 409)
dar(antes, "bono", antes["bonus_cents"])
dar(antes, "bono", antes["bonus_cents"], 409)
assert deuda(antes["id"]) == e0 + antes["bonus_cents"]
filas = adm.call("GET", f"/api/awards?month={mes}")["rows"]
assert sum(r["best"] for r in filas) <= 1
for r in filas:
    if r["best"]:
        dar(r, "premio", r["best_cents"])
        dar(r, "premio", r["best_cents"], 409)
    else:
        dar(r, "premio", 5000, 409)
ok("bono y premio: una sola vez, monto del servidor, sumados en Pagos")

print("Almacén")
for m, path in [("GET", "/api/warehouse"), ("GET", f"/api/products/{beer['id']}/moves"), ("POST", "/api/purchases"), ("POST", "/api/warehouse/count")]:
    rec.call(m, path, {} if m == "POST" else None, 403)
assert "cost_cents" not in json.dumps(rec.call("GET", "/api/products"))
ok("solo el administrador ve costos y mueve el almacén")
def cuadra():
    if DB:
        assert db_val("SELECT COUNT(*) FROM products p WHERE stock IS NOT NULL AND stock<>(SELECT COALESCE(SUM(delta),0) FROM stock_moves m WHERE m.product_id=p.id)") == 0
cuadra()
if not adm.call("GET", "/api/cash")["open"]:
    adm.call("POST", "/api/cash/open", {"opening_cents": 10000})
nuevo = {"name": "Sándwich de pollo", "category": "comida", "price_cents": 1200, "min_stock": 4, "igv": "gravado", "tracked": True, "stock": 10}
sid = adm.call("POST", "/api/products", nuevo)["id"]
prod = lambda: next(p for p in adm.call("GET", "/api/warehouse")["products"] if p["id"] == sid)
assert prod()["stock"] == 10 and prod()["cost_cents"] is None
gastos = lambda: adm.call("GET", f"/api/analytics?{q}")["totals"]["expenses_cents"]
g0 = gastos()
vence = (hoy + datetime.timedelta(days=5)).isoformat()
compra = lambda items, expect=200: adm.call("POST", "/api/purchases", {"supplier": "Panadería", "items": items}, expect)
compra([], 400)
compra([{"product_id": sid, "qty": 5, "cost_cents": 100, "expires_on": "2020-01-01"}], 400)
compra([{"product_id": sid, "qty": 5, "cost_cents": 100}, {"product_id": dec["id"], "qty": 1, "cost_cents": 100}], 400)
assert prod()["stock"] == 10 and gastos() == g0
c1 = compra([{"product_id": sid, "qty": 10, "cost_cents": 5000, "expires_on": vence}])["id"]
c2 = compra([{"product_id": sid, "qty": 20, "cost_cents": 16000}])["id"]
assert prod()["stock"] == 40 and prod()["cost_cents"] == 650 and gastos() == g0 + 21000, prod()
assert any("Sándwich" in a["text"] for a in adm.call("GET", "/api/board")["alerts"] if a["kind"] == "vencimiento")
gasto = next(x for x in adm.call("GET", "/api/expenses")["expenses"] if "Panadería" in x["description"])
adm.call("POST", f"/api/expenses/{gasto['id']}/delete", expect=409)
adm.call("POST", f"/api/purchases/{c2}/cancel")
adm.call("POST", f"/api/purchases/{c2}/cancel", expect=409)
assert prod()["stock"] == 20 and prod()["cost_cents"] == 500 and gastos() == g0 + 5000, prod()
ok("compras: todo o nada, costo promedio, gasto enlazado, vencimiento y anulación")
rec.call("POST", "/api/sales/direct", {"items": [{"product_id": sid, "qty": 3}], "method": "yape"})
adm.call("POST", "/api/warehouse/count", {"items": [{"product_id": sid, "seen": 20, "counted": 18}]})
assert prod()["stock"] == 15, "la venta hecha mientras se contaba no se pierde"
adm.call("POST", f"/api/products/{sid}/stock", {"delta": -16, "reason": "Vencido"}, 409)
adm.call("POST", f"/api/products/{sid}/stock", {"delta": -6, "reason": "Vencido"})
adm.call("POST", f"/api/purchases/{c1}/cancel", expect=409)
mv = adm.call("GET", f"/api/products/{sid}/moves")["moves"]
assert [m["kind"] for m in mv] == ["merma", "conteo", "venta", "compra_anulada", "compra", "compra", "inicial"] and mv[0]["balance"] == 9, mv
adm.call("POST", "/api/products", {**nuevo, "id": sid, "tracked": False}, 409)
adm.call("POST", "/api/products", {**nuevo, "id": sid, "price_cents": 1300, "stock": None})
assert prod()["stock"] == 9 and prod()["price_cents"] == 1300
cuadra()
ok("venta, inventario, salidas e historial: la suma de movimientos es el stock")

print("Importar costos y precios")
imp = lambda items, rates=None, expect=200, who=adm: who.call("POST", "/api/products/import", {"rates": rates or {}, "items": items}, expect)
usd = {"cost_e4": 125000, "units": 24, "currency": "USD"}
whisky = {"id": None, "name": "Whisky mini", "category": "bebida", "ref": usd, "price_cents": 900, "stock": 24, "min_stock": 6, "plan_units": 40}
imp([whisky], expect=403, who=rec)
rec.call("POST", "/api/warehouse/plan", {}, 403)
rec.call("POST", "/api/warehouse/rates", {}, 403)
if not adm.call("GET", "/api/warehouse")["rates"]["usd_e4"]:
    imp([whisky], expect=400)
imp([whisky], {"usd_e4": 375}, 400)
imp([whisky, {**whisky, "name": "Otro", "price_cents": None}], {"usd_e4": 37500}, 400)
assert not any(p["name"] == "Whisky mini" for p in adm.call("GET", "/api/products")["products"]), "todo o nada"
r = imp([whisky, {"id": sid, "name": "x", "price_cents": 1400}], {"usd_e4": 37500})
assert r == {"created": 1, "updated": 1}
imp([{**whisky, "name": "WHISKY  mini"}], expect=409)
wh = adm.call("GET", "/api/warehouse")
w = next(p for p in wh["products"] if p["name"] == "Whisky mini")
assert w["stock"] == 24 and w["cost_cents"] == 195 and w["ref"] == usd and w["plan_units"] == 40 and wh["rates"]["usd_e4"] == 37500, w
assert prod()["price_cents"] == 1400 and prod()["name"] == "Sándwich de pollo" and prod()["stock"] == 9 and prod()["cost_cents"] == 500
adm.call("POST", "/api/warehouse/plan", {"items": [{"id": w["id"], "price_cents": 1000, "plan_units": None}]})
w = next(p for p in adm.call("GET", "/api/warehouse")["products"] if p["name"] == "Whisky mini")
assert w["price_cents"] == 1000 and w["plan_units"] is None
assert not {"ref", "ref_cost_e4"} & set(rec.call("GET", "/api/products")["products"][0])
cuadra()
ok("importación: todo o nada, dólares por paquete, sin duplicados, solo administrador")

print("Demanda y Power BI")
d = adm.call("GET", "/api/demand")
assert len(d["year"]) == 365 and len(d["week"]) == 7 and all(len(x["hours"]) == 24 for x in d["week"])
# la regla marca el 10 % de horas más llenas: según la fecha caen en 3 o 4 días de la semana, por eso se miden las horas
horas = sum(b - a for x in d["year"] for a, b in x["windows"]) / (365 * 24)
dias = sum(x["level"] in ("alta", "critica") for x in d["year"])
assert d["accuracy"]["days"] > 0 and 0.01 < horas < 0.12 and dias < 365 * 5 / 7, f"demasiados avisos o ninguno: {horas:.1%} de las horas, {dias} días"
rec.call("GET", "/api/demand")
lim = Client("doris", "doris1234")
lim.call("GET", "/api/demand", expect=403)
assert "alert" in lim.call("GET", "/api/demand/alert")
print("   precisión demo:", d["accuracy"], "días altos/año:", sum(x["level"] in ("alta", "critica") for x in d["year"]))
import base64, io, zipfile
def bi(key=None, user="llave"):
    h = {"authorization": "Basic " + base64.b64encode(f"{user}:{key}".encode()).decode()} if key is not None else {}
    try:
        with urllib.request.urlopen(urllib.request.Request(BASE + "/api/bi/llave.xlsx", headers=h)) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()
st, h, _ = bi()
assert st == 401 and h["www-authenticate"].startswith("Basic")
assert bi("")[0] == 401
for m, p in [("GET", "/api/bi"), ("POST", "/api/bi/key"), ("POST", "/api/bi/off")]:
    rec.call(m, p, {} if m == "POST" else None, 403)
k1 = adm.call("POST", "/api/bi/key", {})["key"]
st, h, body = bi(k1)
assert st == 200 and body[:2] == b"PK"
z = zipfile.ZipFile(io.BytesIO(body))
book, todo = z.read("xl/workbook.xml").decode(), "".join(z.read(n).decode() for n in z.namelist())
assert "Demanda prevista" in book and "Ventas" in book and "FilterDatabase" not in book and "Alertas" not in book
for x in ["N° doc.", "Cliente", "Detalle", "20131312955", "Sueldo de"]:
    assert x not in todo, x
if DB:
    for (n,) in __import__("sqlite3").connect(DB).execute("SELECT DISTINCT customer_name FROM receipts WHERE customer_doc IS NOT NULL AND customer_name IS NOT NULL"):
        assert n not in todo, n
assert adm.call("GET", "/api/bi")["last_used"]
k2 = adm.call("POST", "/api/bi/key", {})["key"]
assert bi(k1)[0] == 401 and bi(k2)[0] == 200
adm.call("POST", "/api/bi/off", {})
assert bi(k2)[0] == 401 and not adm.call("GET", "/api/bi")["active"]
for _ in range(10):
    bi("mala")
assert bi("mala")[0] == 429
ok("demanda por hora y año; Power BI solo con clave, revocable, sin datos de huéspedes")

print("Avisos al teléfono")
ep = "https://fcm.googleapis.com/fcm/send/prueba-inexistente"
assert len(lim.call("GET", "/api/push/key")["key"]) == 87 and lim.call("GET", "/api/push/key") == adm.call("GET", "/api/push/key")
for malo in ["http://169.254.169.254/x", "https://localhost/x", "https://fcm.googleapis.com.evil.com/x", None]:
    lim.call("POST", "/api/push", {"endpoint": malo}, 400)
lim.call("POST", "/api/push/test", {"endpoint": ep}, 404)
lim.call("POST", "/api/push", {"endpoint": ep})
rec.call("POST", "/api/push/test", {"endpoint": ep}, 404)
rec.call("POST", "/api/push", {"endpoint": ep})
lim.call("POST", "/api/push/test", {"endpoint": ep}, 404)
rec.call("POST", "/api/push/off", {"endpoint": ep})
rec.call("POST", "/api/push/test", {"endpoint": ep}, 404)
if DB:
    assert db_val("SELECT COUNT(*) FROM push_subscriptions") == 0 and "BEGIN" not in db_val("SELECT value FROM settings WHERE key='push_private_enc'")
ok("solo servicios conocidos, cada uno su teléfono")
print("TODO OK")
