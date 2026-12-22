# Llave · versione Rust

*Italiano · [Español](README.md)*

> **Prototipo, sviluppo fermo.** Stato, livello e problemi noti: [STATO.md](STATO.md). La versione in sviluppo è in [`../versione cloud first/`](../versione%20cloud%20first/).

Gestionale per hotel a ore e centri massaggi in Perù. Un solo binario Rust con dentro API, interfaccia web e database SQLite: si copia su un PC della reception e si avvia. Non servono internet né un server esterno per lavorare. Internet serve solo per inviare i comprobantes al PSE.

L'interfaccia è in spagnolo (Perù), con uno stile sobrio (avorio, blu notte, filetto dorato) pensato prima per il tocco: ogni comando è grande almeno 48 px, per tablet e telefono alla reception. Ogni stanza è una scheda: la banda colorata a sinistra è lo stato, la barra in basso è il tempo che resta. Il nome dell'hotel (`nombre_comercial` nelle impostazioni) sta in alto a destra.

## Avvio

```bash
cargo build --release
LLAVE_DEMO=1 ./target/release/llave      # con dati di prova
# oppure ./target/release/llave          # base vuota con stanze, tariffe e prodotti di esempio
```

Apri `http://localhost:8080`. PIN di prova:

| Ruolo | Nome | PIN |
| --- | --- | --- |
| Amministratore | Rosa | 1234 |
| Reception | Carla | 1111 |
| Pulizie | Doris / Juana | 2222 / 3333 |

Il personale delle pulizie apre lo stesso indirizzo dal telefono, sulla rete Wi-Fi interna: con il proprio PIN arriva all'app pulizie (`/limpieza`).

| Variabile | Default | A cosa serve |
| --- | --- | --- |
| `LLAVE_ADDR` | `0.0.0.0:8080` | Indirizzo e porta |
| `LLAVE_DB` | `llave.db` | File del database |
| `LLAVE_KEY` / `LLAVE_KEY_FILE` | `llave.key` | Chiave AES-256 per i dati degli ospiti e le password streaming |
| `LLAVE_DEMO` | — | `1` = carica turni, cassa e alert di prova alla prima apertura |

**Backup**: copia insieme `llave.db` e `llave.key`. Senza la chiave, i dati cifrati non si possono leggere.

## Cosa fa

**Tablero**: griglia delle stanze con conto alla rovescia e filtri per stato. In cima una fascia di alert: turno in scadenza, tempo superato, pulizia lenta, comprobantes non inviati, scorte basse, streaming scaduto, cassa chiusa, pulizia senza turno. In alto un badge dice quante stanze sono libere, oppure "Completo".

**Check-in** ("Entregar llave"): tariffa a blocchi o pernottamento fino alle 08:00, registro ospiti obbligatorio (cifrato) con blocco automatico dei minori, pagamento subito o all'uscita, boleta o factura.

**Check-out** ("Recibir llave"): tempo extra calcolato con tolleranza e blocchi, consumi caricati in stanza, condono dell'extra solo con PIN amministratore. La stanza passa da sola a "Por limpiar".

**Cassa e POS**: vendita diretta o addebito sulla stanza, scorte con minimo e motivo di ogni rettifica, pagamento con efectivo, Yape, Plin o tarjeta. Chiusura cieca: chi chiude conta i contanti senza vedere l'atteso, la differenza la vede solo l'amministratore.

**SUNAT**: numerazione per serie (B001, F001, BC01, FC01). IGV 18% scorporato dai prezzi. RUC validato con il dígito verificador. La boleta sopra S/ 700 richiede il documento del cliente. Una coda invia al PSE ogni 4 secondi: se manca internet si continua a emettere e tutto parte al ritorno. Il pannello mostra pendientes, aceptados, rechazados e i documenti vicini alla scadenza. L'annullo emette una nota de crédito con PIN amministratore. Lo scontrino è stampabile a 80 mm.

**Pulizie** (telefono): coda per tempo d'attesa con priorità se non ci sono stanze libere. Checklist con Hecho / No / No aplica: ogni "No" chiede il motivo, e un punto obbligatorio non fatto blocca la stanza. Foto ridotte sul telefono prima dell'invio, segnalazioni (danno, mancanza, oggetto dimenticato, TV), insumos usati che scaricano le scorte. Le risposte restano salvate sul telefono se la pagina si ricarica. Il pulsante "Encontré usada una habitación libre" crea un alert di **pulizia senza turno**, il segnale principale di un turno venduto in nero.

**Streaming**: account con data di rinnovo, schermi e stanze assegnate. Semaforo per stanza: verde, giallo se in scadenza o con TV segnalata, rosso se scaduto, bloccato o senza account. Password cifrate, visibili solo all'amministratore e registrate nell'audit.

**Hoy** (amministratore): incassi per metodo, turni, rotazione, scontrino medio, turni per ora e per stanza, tempi di pulizia per persona, chiusure di cassa con differenza, condoni, annulli, minori bloccati.

**Registro**: audit di ogni azione. Il database stesso impedisce di modificarlo o cancellarlo (trigger).

## Struttura

```
src/
  main.rs       rotte e avvio
  db.rs         schema, dati iniziali e demo
  auth.rs       PIN, sessioni, ruoli, PIN amministratore per le azioni sensibili
  rooms.rs      tablero, check-in/out, tempo extra, blocchi
  pos.rs        prodotti, scorte, vendita diretta
  cash.rs       turni di cassa con chiusura cieca
  sunat.rs      comprobantes, IGV, RUC, coda verso il PSE (trait Pse)
  cleaning.rs   coda, checklist, foto, segnalazioni
  streaming.rs  account, copertura per stanza, alert
  report.rs     riepilogo del giorno e audit
  crypto.rs     AES-256-GCM
web/            HTML/CSS/JS senza build, font inclusi (OFL)
tests/          prova end-to-end delle API
```

## Test

```bash
cargo test                                   # tempo extra, età, RUC
LLAVE_DEMO=1 LLAVE_ADDR=127.0.0.1:8099 ./target/release/llave &
python3 tests/api_smoke.py http://127.0.0.1:8099   # 26 controlli sul flusso completo
```

## Prima di andare in produzione

- **PSE reale**: implementare il trait `Pse` in `sunat.rs` con l'API del fornitore scelto (Nubefact, Efact, Bizlinks…). Di solito è il PSE a generare l'XML UBL 2.1, a firmarlo con il certificato digitale e a restituire CDR e QR. `MockPse` accetta tutto.
- **Scadenze e regole fiscali**: `plazo_boleta_dias` e `plazo_factura_dias` sono nella tabella `settings`. Vanno confermate con il contador del cliente.
- **PIN**: oggi usano SHA-256 con sale fisso e un freno ai tentativi. Per la produzione passare ad Argon2 e a un freno per dispositivo.
- **HTTPS**: mettere un reverse proxy (per esempio Caddy) davanti se l'accesso arriva da fuori dalla rete locale.
- **Registro stranieri**: per il sistema di Migraciones mancano ancora il campo nazionalità nel modulo di check-in (l'API lo accetta già) e l'invio.
- **Streaming**: i termini di Netflix permettono solo l'uso personale e non commerciale. La modalità "huésped" (il cliente usa il proprio account e chi pulisce chiude la sessione) è già prevista nella checklist.
