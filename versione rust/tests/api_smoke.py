"""Prueba de humo de la API completa. Uso: python3 tests/api_smoke.py http://127.0.0.1:8099
Requiere un servidor recién creado con LLAVE_DEMO=1."""
import json
import sys
import time
import urllib.request
from http.cookiejar import CookieJar

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8099"


class Client:
    def __init__(self, pin):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
        self.call("POST", "/api/login", {"pin": pin})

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

rec = Client("1111")
adm = Client("1234")
cl = Client("3333")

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
               {"tariff_id": tariff(b, 1, "3 horas")["id"], "guests": [adult], "pay_mode": "adelantado", "method": "yape"})
assert res["receipt"]["code"].startswith("B001-") and res["receipt"]["total_cents"] == 4000
ok(f"check-in 103 con boleta {res['receipt']['code']}")
rec.call("POST", f"/api/rooms/{r103['id']}/checkin", {"tariff_id": tariff(b, 1, "3 horas")["id"], "guests": [adult], "pay_mode": "al_salir"}, 409)
ok("doble check-in bloqueado")

print("Consumos y check-out")
prods = rec.call("GET", "/api/products")["products"]
beer = next(p for p in prods if p["name"] == "Cerveza lata")
rec.call("POST", f"/api/rooms/{r203['id']}/charge", {"product_id": beer["id"], "qty": 1})
q = rec.call("GET", f"/api/rooms/{r203['id']}/quote")
assert q["extra_blocks"] == 1 and q["extra_cents"] == 1500, q
ok(f"cotización 203: extra {q['extra_cents']} · total {q['to_pay_cents']}")
rec.call("POST", f"/api/rooms/{r203['id']}/checkout", {"method": "efectivo", "waive": True, "waive_pin": "9999"}, 403)
ok("condonar sin PIN admin válido rechazado")
rec.call("POST", f"/api/rooms/{r203['id']}/checkout",
         {"method": "tarjeta", "receipt": {"kind": "factura", "doc_type": "RUC", "doc": "20601234566", "name": "X SAC"}}, 400)
ok("RUC con dígito verificador malo rechazado")
res = rec.call("POST", f"/api/rooms/{r203['id']}/checkout",
               {"method": "tarjeta", "receipt": {"kind": "factura", "doc_type": "RUC", "doc": "20601234565", "name": "EMPRESA CLIENTE SAC"}})
assert res["receipt"]["code"].startswith("F001-") and res["charged_cents"] == 7000 + 1500 + 2100
ok(f"check-out 203 con factura {res['receipt']['code']} por {res['charged_cents']}")

print("Venta directa y límite S/ 700")
dec = next(p for p in prods if p["name"] == "Decoración romántica")
rec.call("POST", "/api/sales/direct", {"items": [{"product_id": dec["id"], "qty": 21}], "method": "efectivo"}, 400)
ok("boleta > S/ 700 sin DNI rechazada")
res = rec.call("POST", "/api/sales/direct", {"items": [{"product_id": beer["id"], "qty": 2}], "method": "plin"})
ok(f"venta directa {res['receipt']['code']}")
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

rec.call("POST", f"/api/rooms/{r203['id']}/unblock", {"pin": "1111"}, 403)
rec.call("POST", f"/api/rooms/{r203['id']}/unblock", {"pin": "1234"})
ok("desbloqueo con PIN admin → por limpiar")

print("SUNAT")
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
nc = rec.call("POST", f"/api/receipts/{fact['id']}/void", {"pin": "1234", "reason": "Error en razón social"})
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
assert rep["shifts"] and rep["minors_blocked"] == 1 and rep["orphan_cleanings"] == 1 and rep["voids"] == 1
ok(f"reporte: {rep['stays']} turnos · ingreso {rep['income_cents']} · diferencia caja {rep['shifts'][0]['difference_cents']}")
au = adm.call("GET", "/api/audit")["audit"]
assert any(a["action"] == "menor_bloqueado" for a in au)
cl.call("GET", "/api/board", expect=403)
ok("limpieza no accede al tablero de recepción")
print("TODO OK")
