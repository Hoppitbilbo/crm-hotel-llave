# Versione Rust di Llave: stato, livello, caratteristiche e problemi

*Italiano · [Español](ESTADO.md)*

Aggiornato al 21 dicembre 2026.

**In breve:** è un prototipo completo e funzionante, pensato per girare su un PC della reception senza internet. Non è pronta per l'uso reale: la parte fiscale è simulata e ci sono due problemi che possono perdere o corrompere dati, entrambi riprodotti. Lo sviluppo continua sulla versione server in `../versione cloud first/`, che ha già corretto la maggior parte di questi problemi. Questa cartella resta come riferimento.

---

## 1. Caratteristiche

### Cosa fa
- **Tablero:** griglia delle stanze con conto alla rovescia, filtri per stato e alert (turno in scadenza, tempo superato, pulizia lenta, comprobantes non inviati, scorte basse, streaming scaduto, cassa chiusa, pulizia senza turno).
- **Check-in e check-out:** tariffe a blocchi o pernottamento fino alle 08:00, registro ospiti obbligatorio e cifrato, blocco dei minori, tempo extra con tolleranza, consumi addebitati sulla stanza, condono dell'extra con PIN amministratore.
- **Cassa e POS:** vendita diretta o sulla stanza, scorte con minimo, pagamento in efectivo, Yape, Plin o tarjeta, chiusura "cieca" della cassa.
- **SUNAT:** boleta, factura e nota de crédito con numerazione per serie, IGV 18% scorporato, controllo del RUC e coda di invio al PSE che continua a funzionare anche offline.
- **Pulizie (telefono):** coda, checklist con motivo per ogni "No", foto, segnalazioni, insumos usati, alert "stanza libera trovata usata".
- **Streaming:** account, rinnovi, schermi e semaforo per stanza; password cifrate.
- **Report "Hoy"** per l'amministratore e **registro di audit** che non si può modificare.

### Come è fatta
| | |
|---|---|
| Forma | Un solo binario: API, interfaccia web incorporata e database |
| Linguaggio | Rust 2024, axum 0.8, tokio |
| Database | SQLite (rusqlite, incluso nel binario), modalità WAL |
| Interfaccia | HTML/CSS/JS senza framework in `web/`, incorporata con `include_str!` |
| Cifratura | AES-256-GCM, chiave in `llave.key` fuori dal database |
| Accesso | PIN numerico (4 cifre nei dati demo) |
| Rete | Funziona in LAN senza internet; internet serve solo per il PSE e la ricerca RENIEC |
| Dimensioni | 14 moduli, circa 2.900 righe Rust; in tutto circa 4.500 righe con l'interfaccia |

### Punti di forza (da tenere se la si riprende)
- **Un solo nodo e un solo writer** (`Mutex<Connection>`): niente problemi di replica o di concorrenza distribuita.
- **Audit append-only** garantito da trigger SQLite.
- **Coda SUNAT nel database:** il comprobante si salva come `pendiente` e un worker lo invia dopo, quindi non ci sono due scritture separate tra database e PSE.
- **Denaro in centesimi interi**, ora in UTC con fuso fisso del Perù.
- **Si installa in un minuto:** si copia il binario e si avvia.

---

## 2. Livello e stato

| Aspetto | Stato |
|---|---|
| Maturità | **Prototipo completo (MVP dimostrativo)**: tutte le funzioni ci sono e si possono provare |
| Compila | Sì (`cargo build --release`, verificato il 21/12/2026) |
| Test | 3 test unitari (tempo extra, età, RUC) ok; prova end-to-end `tests/api_smoke.py` ok |
| SUNAT | **Simulata** (`MockPse` accetta tutto): non emette comprobantes validi |
| In produzione | No |
| Controllo versione | Nessun commit nel repository |
| Sviluppo | **Fermo.** Si continua su `../versione cloud first/` (Node.js + SQLite, per Hostinger) |

### Differenze con la versione server
| | Rust (questa) | Versione server |
|---|---|---|
| Dove gira | PC della reception, in LAN | Server Hostinger, accessibile da ovunque |
| Accesso | PIN condiviso di 4 cifre | Utente e password, scrypt, gestione utenti |
| Transazioni | Solo in 3 delle circa 20 operazioni che scrivono | Ogni operazione di scrittura |
| Invarianti nel DB | No | Un solo turno aperto per stanza, una sola cassa aperta, ecc. |
| Migrazioni | No (`CREATE IF NOT EXISTS`) | Con versione (`PRAGMA user_version`) |
| Chiave mancante o errata | **Ne crea una nuova e sovrascrive** | Il server non parte |
| Backup | Copia manuale dei file | Automatico ogni giorno, compresso |
| Foto | JPEG qualità 0,72 (in genere 100–200 KB), conservate per sempre | WebP circa 60–120 KB, cancellate dopo 60 giorni |

---

## 3. Problemi

La gravità misura il danno possibile su dati, soldi o sicurezza. I dettagli e le soluzioni sono in [`docs/piano-system-design.md`](docs/piano-system-design.md), che usa i principi di *Designing Data-Intensive Applications*.

### Critici: riprodotti il 21/12/2026

**1. Check-in fallito lascia un turno "fantasma" (`src/rooms.rs`, `checkin`)**
Il turno viene salvato prima di validare il comprobante, senza transazione. Prova fatta: check-in della 105 con factura e RUC non valido. La risposta è 400 e la stanza resta `libre`, ma nel DB c'è **1 turno aperto**. Al check-in successivo i turni aperti diventano **2**. Il check-out può chiudere e far pagare quello sbagliato, e l'altro resta aperto per sempre.
Lo stesso schema (più scritture senza transazione) c'è in `checkout`, `charge`, `block`, `unblock`, `cleaning::start`, `cleaning::orphan`, `cash::open`, `cash::close` e `sunat::void`.

**2. La chiave di cifratura si sovrascrive (`src/crypto.rs`, `load_or_create`)**
Prova fatta su una copia: avvio con `LLAVE_KEY=sbagliata`. Il programma ha creato una chiave nuova e **ha sovrascritto il file della chiave** (l'impronta è cambiata). Registro ospiti e password streaming diventano illeggibili per sempre. Basta un errore di battitura, un file danneggiato o un ripristino incompleto.

### Gravi: dalla lettura del codice

3. **Ogni errore del PSE diventa un rifiuto definitivo** (`src/sunat.rs`, worker). Un timeout o un 503 di un PSE vero marcherebbe come `rechazado` un comprobante valido. Inoltre `Pse::send` è sincrono dentro tokio.
4. **Richieste ripetute creano duplicati.** `sales/direct`, `charge` e `photo` non hanno protezione: con un Wi-Fi instabile, un nuovo invio vuol dire doppia vendita e doppio comprobante.
5. **PIN deboli.** SHA-256 senza salt di 4 cifre: chi copia `llave.db` ricava tutti i PIN in meno di un secondo. Il blocco dopo 5 errori è globale (chiunque può bloccare tutti) e non vale per il PIN amministratore.
6. **Le sessioni non scadono nel server.** Il cookie dura 16 ore, ma il token resta valido per sempre nel database.
7. **Nessuna migrazione dello schema.** Una colonna o un vincolo nuovo non arriva mai su un `llave.db` già in uso.
8. **Backup non sicuri.** Il README dice di copiare `llave.db`, ma in modalità WAL una copia fatta a programma acceso può essere incoerente.

### Medi
9. **Un panic blocca tutto.** I `lock().unwrap()` lasciano il Mutex *poisoned*: dopo un solo panic ogni richiesta fallisce fino al riavvio.
10. **L'audit può fallire in silenzio** (`util::audit` ignora l'errore).
11. **Date non valide diventano "adesso"** (`util::parse_ts`), e un orologio del PC sbagliato cambia gli importi del tempo extra senza nessun avviso.
12. **Comprobantes e pagamenti si possono modificare** con un `UPDATE`: non c'è un trigger che lo impedisca, come invece c'è per l'audit.
13. **Mancano indici per i report** (`payments.created_at`, `stays.started_at`, …): con i mesi il report "Hoy" rallenta e tiene occupato il lock.

### Minori
14. IGV calcolato con `f64` (oggi corretto, ma meglio con interi).
15. Le foto restano nel DB per sempre (JPEG da 100–200 KB l'una).
16. `pin_hash UNIQUE`: due persone non possono avere lo stesso PIN.

---

## 4. Se si vuole riprenderla

Nell'ordine:
1. Una transazione in ogni handler che scrive, più un test del turno fantasma.
2. Creare la chiave solo su un database nuovo; altrimenti fermarsi, e salvare un'impronta della chiave nel DB.
3. Migrazioni con `PRAGMA user_version` e indici unici per gli invarianti.
4. Backup con `VACUUM INTO`.
5. Collegare un PSE vero, con esiti `Accepted` / `Rejected` / `Retry` e invio idempotente.
6. Password con salt (Argon2/scrypt) e scadenza delle sessioni.

Tutti questi punti tranne il 5 sono già fatti nella versione server, che si può usare come riferimento.

## 5. Avvio (per provarla)

```bash
cd "versione rust"
cargo build --release
LLAVE_DEMO=1 ./target/release/llave          # http://localhost:8080 · PIN 1234 / 1111 / 2222 / 3333
python3 tests/api_smoke.py http://127.0.0.1:8080   # su un database nuovo con LLAVE_DEMO=1
```

`llave.db` e `llave.key` in questa cartella sono i dati locali delle prove precedenti. Vanno sempre tenuti insieme.
