"""Prueba de la primera instalación y de Configuración. Uso (después de npm run build): python3 tests/setup_smoke.py
Arranca su propio servidor con una base vacía en una carpeta temporal."""
import json, os, re, sqlite3, stat, subprocess, tempfile, time, urllib.error, urllib.request
from http.cookiejar import CookieJar

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(os.environ.get("SETUP_PORT", "8151"))
BASE = f"http://127.0.0.1:{PORT}"
tmp = tempfile.TemporaryDirectory()
ENV = {k: v for k, v in os.environ.items() if not k.startswith("LLAVE_")} | {
    "LLAVE_KEY": "", "LLAVE_ADMIN_PASSWORD": "", "LLAVE_DEMO": "0", "LLAVE_SUNAT": "", "LLAVE_RENIEC": "", "DECOLECTA_TOKEN": "",
    "LLAVE_DATA_DIR": tmp.name, "PORT": str(PORT), "LLAVE_HOST": "127.0.0.1", "LLAVE_TRUST_PROXY": "1"}
LOG = os.path.join(tmp.name, "log")


def start(wait=True):
    p = subprocess.Popen(["node", "--disable-warning=ExperimentalWarning", "dist/server.mjs"], cwd=ROOT, env=ENV, stdout=open(LOG, "w"), stderr=subprocess.STDOUT)
    for _ in range(80 if wait else 0):
        try:
            urllib.request.urlopen(BASE + "/healthz"); break
        except OSError:
            time.sleep(0.1)
    return p


op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))


def call(method, path, body=None, expect=200, opener=op, headers={}):
    data = json.dumps(body).encode() if body is not None else None
    try:
        with opener.open(urllib.request.Request(BASE + path, data, {"content-type": "application/json"} | headers, method=method)) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    assert status == expect, f"{method} {path} → {status} (esperado {expect}): {raw[:300]}"
    try:
        return json.loads(raw)
    except ValueError:
        return raw.decode()


p = start()
try:
    code = re.search(r"Código de instalación: (\S+)", open(LOG).read()).group(1)
    assert call("GET", "/api/setup") == {"needed": True, "domain": ""}
    new = {"code": code, "name": "Hotel Prueba", "site": "", "legal": "", "ruc": "", "admin": "Ana", "username": "ana", "password": "clave-larga-1"}
    call("POST", "/api/setup", new | {"code": "AAAA-AAAA"}, 403)
    call("POST", "/api/setup", new | {"password": "corta"}, 400)
    call("POST", "/api/setup", new | {"ruc": "20601234560"}, 400)
    call("POST", "/api/setup/domain", {"code": "AAAA-AAAA", "domain": "x.example.com"}, 403)
    call("GET", "/api/config", expect=401)
    key = call("POST", "/api/setup", new)["key"]
    f = os.path.join(tmp.name, "llave.key")
    assert len(key) == 64 and open(f).read().strip() == key and stat.S_IMODE(os.stat(f).st_mode) == 0o600
    call("POST", "/api/setup", new, 409)
    assert call("GET", "/api/setup")["needed"] is False
    print("  ✓ instalación con código, clave propia y una sola vez")

    call("POST", "/api/login", {"username": "ana", "password": "clave-larga-1"})
    c = call("GET", "/api/config")
    assert c["hotel"]["name"] == "Hotel Prueba" and c["hotel"]["ruc"] == "" and c["modules"] == {"sunat": False, "reniec": False, "has_token": False}
    hotel = c["hotel"] | {"legal": "PRUEBA S.A.C.", "ruc": "20601234565"}
    call("POST", "/api/config/modules", {"sunat": True, "reniec": False}, 400)
    call("POST", "/api/config/hotel", hotel | {"serie_factura": "B001"}, 400)
    call("POST", "/api/config/hotel", hotel | {"limpieza_max_min": 1}, 400)
    call("POST", "/api/config/hotel", hotel)
    call("POST", "/api/config/modules", {"sunat": True, "reniec": True}, 400)
    call("POST", "/api/config/modules", {"sunat": True, "reniec": True, "token": "secreto-decolecta"})
    assert call("GET", "/api/me")["features"] == {"sunat": True, "reniec": True}
    call("POST", "/api/config/hotel", hotel | {"ruc": ""}, 400)
    db = sqlite3.connect(os.path.join(tmp.name, "llave.db"))
    val = lambda q, *a: db.execute(q, a).fetchone()[0]
    assert "secreto" not in val("SELECT value FROM settings WHERE key='decolecta_enc'") and "secreto" not in json.dumps(call("GET", "/api/config"))
    print("  ✓ datos fiscales y módulos; el token queda cifrado")

    call("POST", "/api/config/types", {"name": "Suite", "jacuzzi": True, "has_tv": True})
    call("POST", "/api/config/types", {"name": "suite"}, 409)
    suite = next(t["id"] for t in call("GET", "/api/config")["types"] if t["name"] == "Suite")
    assert call("POST", "/api/config/rooms", {"number": "301, 302 303", "type_id": suite})["count"] == 3
    call("POST", "/api/config/rooms", {"number": "304, 301", "type_id": suite}, 409)
    call("POST", "/api/config/rooms", {"number": "<b>", "type_id": suite}, 400)
    assert val("SELECT COUNT(*) FROM rooms WHERE number='304'") == 0
    t = {"type_id": suite, "name": "2 horas", "kind": "bloque", "minutes": 120, "price_cents": 5000, "extra_block_min": 30, "extra_price_cents": 1000, "tolerance_min": 10}
    call("POST", "/api/config/tariffs", t | {"minutes": 1}, 400)
    call("POST", "/api/config/tariffs", t)
    rooms = {r["number"]: r["id"] for r in call("GET", "/api/config")["rooms"]}
    call("POST", f"/api/config/rooms/{rooms['303']}/delete", {})
    tid = val("SELECT id FROM tariffs WHERE name='2 horas'")
    call("POST", "/api/cash/open", {"opening_cents": 10000})
    guest = {"name": "Juan Pérez Quispe", "doc_type": "DNI", "doc": "45678912", "birthdate": "1992-03-14"}
    stay = {"tariff_id": tid, "guests": [guest], "pay_mode": "al_salir", "method": "efectivo"}
    call("POST", f"/api/rooms/{rooms['301']}/checkin", stay)
    call("POST", "/api/config/tariffs", t | {"id": tid, "price_cents": 9900})
    assert val("SELECT price_cents FROM tariffs WHERE id=?", tid) == 5000
    now = [x for x in call("GET", "/api/config")["tariffs"] if x["type_id"] == suite]
    assert [x["price_cents"] for x in now] == [9900]
    call("POST", f"/api/config/rooms/{rooms['301']}/delete", {}, 409)
    call("POST", "/api/config/rooms", {"id": rooms["301"], "number": "301", "type_id": 1}, 409)
    print("  ✓ tipos, habitaciones y tarifas; el turno abierto conserva su precio")

    call("POST", "/api/users", {"name": "Luz", "username": "luz", "role": "recepcion", "password": "clave-larga-2"})
    luz = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
    call("POST", "/api/login", {"username": "luz", "password": "clave-larga-2"}, opener=luz)
    call("GET", "/api/config", expect=403, opener=luz)
    for path in ["hotel", "modules", "domain", "types", "rooms", "tariffs", "rooms/1/delete"]:
        call("POST", "/api/config/" + path, {}, 403, opener=luz)
    for bad in ["localhost", "127.0.0.1", "a b.com", "http://", "x.com:22"]:
        call("POST", "/api/config/domain", {"domain": bad}, 400)
    r = call("POST", "/api/config/domain", {"domain": "https://Llave.Prueba-inexistente.invalid/x"})
    assert not r["ok"] and "registro A" in r["message"]
    d = "llave.prueba-inexistente.invalid"
    call("GET", "/tls-check?domain=" + d); call("GET", "/tls-check?domain=otro.com", expect=404); call("GET", "/tls-check", expect=404)
    print("  ✓ solo administración; certificado solo para el dominio propio")

    p.terminate(); p.wait(); p = start()
    assert call("GET", "/api/me")["features"]["reniec"] and call("GET", "/api/config")["domain"] == {"name": d, "ok": False}
    p.terminate(); p.wait(); os.rename(f, f + ".x"); p = start(wait=False)
    assert p.wait(10) == 1 and not os.path.exists(f) and "LLAVE_KEY" in open(LOG).read()
    print("  ✓ se conserva al reiniciar; sin la clave no arranca ni crea otra")
    print("TODO OK")
finally:
    p.kill(); p.wait()
    tmp.cleanup()
