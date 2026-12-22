# Piano di miglioramento del design di Llave

*Italiano · [Español](plan-diseno.md)*

Fonte: *Designing Data-Intensive Applications* di Martin Kleppmann (O'Reilly, 2017), il file `.txt` nella cartella del progetto. Ho letto l'indice, i riassunti dei capitoli e le parti su affidabilità, codifica, transazioni, sistemi distribuiti, consenso e stream. Poi ho letto il codice Rust (`src/`) e ho confrontato i principi con quello che il sistema fa davvero.

Il piano è ordinato per **rischio sui dati e sui soldi**, non per eleganza. Ogni punto dice il principio del libro, dove sta il problema nel codice, cosa cambiare e come verificarlo.

---

## 0. Cosa è già giusto (da non toccare)

Il libro insiste su un punto: *"se puoi evitare di aprire il vaso di Pandora e tenere tutto su una sola macchina, di solito conviene"* (cap. 8). Llave lo fa già, e bene:

- **Un solo nodo, un solo writer.** Un binario, un file SQLite, un `Mutex<Connection>`. Questo è l'*actual serial execution* del cap. 7: le transazioni vanno una alla volta, quindi niente dirty write, lost update o write skew, *a patto che ogni operazione sia una transazione* (vedi punto 1).
- **Il log di audit non si modifica.** I trigger `audit_no_update` e `audit_no_delete` lo rendono un log append-only, l'idea alla base dell'event sourcing (cap. 11).
- **La coda SUNAT è un outbox.** Il comprobante viene scritto nel DB come `pendiente` nella stessa operazione della vendita, e un worker lo invia dopo. Se manca internet si continua a lavorare. È il pattern giusto (cap. 11, "Keeping systems in sync"): non c'è un dual write tra DB e PSE.
- **Il tempo è in UTC con offset fisso per il Perù** (`util::pe`), e il denaro è in centesimi interi.
- **La versione cloud usa un solo Durable Object per hotel**: anche lì un solo leader, niente replica multi-leader.

**Cosa non fare:** non introdurre replica multi-leader, code esterne (Kafka/RabbitMQ), microservizi o sharding. Il carico di un hotel (decine di stanze, poche richieste al secondo) non li giustifica, e ognuno di questi porta i problemi dei cap. 5, 8 e 9 senza dare benefici.

---

## Fase 1: integrità dei dati (priorità massima)

### 1.1 Ogni handler che scrive deve essere una sola transazione

**Principio (cap. 7, atomicità):** un'operazione composta da più scritture o va a buon fine tutta o non lascia traccia. Senza transazione, qualunque errore a metà lascia dati incoerenti.

**Problema concreto.** Solo `pos::direct_sale`, `cleaning::finish` e `streaming` usano `db.transaction()`. Gli altri handler fanno più `execute` in autocommit:

- `rooms::checkin` (`src/rooms.rs:258`): inserisce lo `stay` (riga 333) **prima** di chiamare `emit` (riga 342), che può fallire la validazione (RUC sbagliato, boleta sopra S/ 700 senza documento). Risultato: la risposta è 400, la stanza resta `libre`, ma nel DB resta uno `stay` `abierta` orfano. Al check-in successivo nella stessa stanza ci sono **due** stay aperti, e `open_stay` (`query_row` senza ordinamento) può prendere quello vecchio. Il check-out allora chiude e fa pagare il turno sbagliato.
- `rooms::checkout` (`src/rooms.rs:439`): emit, payment, update di `sales`, chiusura dello stay e cambio di stato della stanza sono 5+ scritture separate. Un crash o un errore a metà lascia, per esempio, un comprobante emesso senza pagamento o uno stay pagato ma ancora aperto.
- `rooms::charge`: scala lo stock e poi inserisce la vendita in due passi.
- `rooms::block` / `unblock`, `cleaning::start` / `orphan`, `cash::open` / `close`, `sunat::void` (emette la NC e poi marca `voided`).
- `seed` / `seed_demo` all'avvio.

**Cosa fare.** Aprire una transazione all'inizio di ogni handler che scrive e fare `commit` solo alla fine, come fa già la versione cloud con `transactionSync`. In pratica:

```rust
let mut db = st.db.lock().unwrap();
let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
// ... tutte le letture e le scritture su &tx ...
tx.commit()?;
```

Le funzioni di dominio (`emit`, `set_state`, `audit`, `current_shift`) prendono già `&Connection`, e `Transaction` fa deref a `Connection`: il cambiamento è meccanico. Un helper `fn write_tx<T>(st, |tx| -> Result<T, AppError>)` evita di ripetere il codice in ogni handler.

**Verifica.** Un test di integrazione: check-in con `receipt.kind = "factura"` e RUC non valido, poi `SELECT COUNT(*) FROM stays WHERE status='abierta' AND room_id=?` deve dare 0.

### 1.2 Mettere gli invarianti nello schema, non solo nel codice

**Principio (cap. 7 write skew e phantom, cap. 9 "uniqueness constraint"):** le regole del tipo "al massimo uno" vanno fatte rispettare al database. Un controllo `SELECT` seguito da un `INSERT` regge solo finché tutto il codice passa da lì e resta seriale.

Indici e vincoli da aggiungere (con una migrazione, vedi 2.1):

```sql
-- al massimo un turno aperto per stanza
CREATE UNIQUE INDEX ux_stays_open_room ON stays(room_id) WHERE status='abierta';
-- al massimo una cassa aperta
CREATE UNIQUE INDEX ux_cash_open ON cash_shifts((1)) WHERE closed_at IS NULL;
-- al massimo una pulizia in corso per stanza e per persona
CREATE UNIQUE INDEX ux_clean_open_room ON cleanings(room_id) WHERE finished_at IS NULL;
CREATE UNIQUE INDEX ux_clean_open_user ON cleanings(user_id) WHERE finished_at IS NULL;
```

Più dei `CHECK` sui valori: `stock >= 0`, `qty > 0`, `amount_cents >= 0`, `price_cents >= 0`. Per `CHECK` su tabelle esistenti in SQLite bisogna ricreare la tabella: si fa nella stessa migrazione.

Prima di creare gli indici, la migrazione deve trovare e segnalare i duplicati già presenti (per esempio gli stay orfani del punto 1.1), senza cancellarli in silenzio.

### 1.3 I documenti fiscali e i pagamenti non si modificano

**Principio (cap. 11, "State, streams, and immutability"):** i fatti contabili sono eventi. Si correggono con un nuovo evento (la nota de crédito), non riscrivendo quello vecchio. L'audit lo fa già; comprobantes e pagamenti no.

Trigger da aggiungere:

- `receipts`: sono ammessi solo gli `UPDATE` di `status`, `provider_ref`, `provider_msg`, `sent_at`, `voided` (da 0 a 1). Importi, righe, serie, numero e cliente non cambiano mai. Nessun `DELETE`.
- `payments`: nessun `UPDATE` e nessun `DELETE`.

### 1.4 L'audit non deve fallire in silenzio

`util::audit` (`src/util.rs:101`) fa `let _ = conn.execute(...)`. Se la scrittura dell'audit fallisce, l'azione resta e la traccia sparisce: proprio il contrario di quello che serve per un condono o un annullo. Deve restituire `rusqlite::Result<()>`, essere chiamata con `?` e stare nella transazione del punto 1.1, così azione e audit vanno insieme o falliscono insieme.

### 1.5 La chiave di cifratura non si rigenera mai da sola su una base esistente

**Principio (cap. 1, errori umani e guasti hardware):** il sistema deve proteggere i dati dagli errori prevedibili dell'operatore.

**Problema.** `Key::load_or_create` (`src/crypto.rs:13`) genera una chiave nuova e **sovrascrive** `llave.key` ogni volta che la chiave non si legge o non è valida. Basta un `LLAVE_KEY` con un carattere sbagliato, un file troncato o un file mancante dopo un restore: la chiave buona viene sovrascritta, e registro ospiti e password streaming diventano illeggibili per sempre.

**Cosa fare.**
1. Creare la chiave solo se il DB è nuovo (`db::is_empty`). Altrimenti, se la chiave manca o non è valida, il programma si ferma con un messaggio chiaro.
2. Non scrivere mai su un file che esiste già.
3. Salvare nei `settings` un'impronta della chiave (per esempio `HMAC(key, "llave-key-check")`) e controllarla all'avvio. Una chiave sbagliata ma ben formata ferma l'avvio invece di produrre dati illeggibili.

---

## Fase 2: evolvibilità e operatività

### 2.1 Migrazioni con versione

**Principio (cap. 4):** lo schema cambierà. Il codice nuovo deve leggere i dati vecchi, e ogni cambiamento deve essere ripetibile e tracciato.

**Problema.** `db::migrate` esegue solo `CREATE TABLE IF NOT EXISTS`. Una colonna o un vincolo nuovo non arriva mai su un `llave.db` esistente, e la base di un hotel in produzione resta indietro rispetto al codice.

**Cosa fare.** Una lista ordinata di migrazioni, e `PRAGMA user_version` come numero di versione:

```rust
const MIGRATIONS: &[&str] = &[SCHEMA_V1, V2_INVARIANTI, V3_TRIGGER_RICEVUTE /* ... */];
// all'avvio: leggi user_version, applica le mancanti, ognuna in una transazione con il suo user_version
```

Regole:
- Prima di migrare, fare un backup automatico (`VACUUM INTO 'llave-pre-vN.db'`, vedi 2.2).
- Solo migrazioni additive o con copia della tabella. Mai `DROP COLUMN` su dati fiscali.
- Se `user_version` è più alto di quello che il binario conosce, il programma non parte: protegge da un downgrade accidentale.
- `lines_json` nei comprobantes: aggiungere un campo `"v": 1` per poter cambiare il formato delle righe senza rompere la lettura dei comprobantes vecchi.

### 2.2 Backup coerenti e ripristino provato

**Principio (cap. 1 e cap. 5, "Setting up new followers"):** un backup vale solo se è una fotografia coerente e se è stato provato il ripristino.

**Problema.** Il README dice di "copiare `llave.db` e `llave.key`". Con il DB in modalità WAL, copiare il file mentre il programma gira può dare una base incoerente (mancano le pagine ancora in `-wal`).

**Cosa fare.**
- Un backup interno periodico (per esempio ogni ora e alla chiusura della cassa) con `VACUUM INTO` o la backup API di SQLite (`rusqlite::backup`), in un file con data e ora, con rotazione (per esempio 48 orari e 30 giornalieri).
- Un endpoint per l'amministratore per scaricare l'ultimo backup.
- Nel README, la procedura di ripristino e un comando `llave --verify-backup file.db` che apre il file, esegue `PRAGMA integrity_check` e controlla l'impronta della chiave (1.5).
- Ricordare che il backup del DB senza la chiave non serve: conservarli separati ma entrambi.

### 2.3 Visibilità sullo stato del sistema

**Principio (cap. 1, operability):** chi gestisce il sistema deve vedere subito se qualcosa non va.

- `GET /api/health` (senza dati sensibili): versione, `user_version`, quanti comprobantes in coda, il più vecchio non inviato, ultimo invio riuscito al PSE, data dell'ultimo backup, dimensione del DB.
- Log strutturati (una riga JSON per evento) al posto di `eprintln!`: endpoint, utente, durata, esito. `tracing` + `tower-http::TraceLayer` lo fanno con poche righe.
- Negli alert del tablero aggiungere "backup non riuscito da più di 24 h" e "ultimo invio al PSE più di N minuti fa con la coda piena".

### 2.4 Non bloccare tutto per un panic

**Problema.** Ci sono decine di `st.db.lock().unwrap()`. Se un handler va in panic mentre tiene il lock, il `Mutex` resta *poisoned* e da quel momento **ogni** richiesta va in panic, finché qualcuno non riavvia il programma. Su un PC di reception senza tecnico vuol dire hotel fermo.

**Cosa fare.** Una funzione `st.db()` che recupera il lock anche se è poisoned (`lock().unwrap_or_else(|e| e.into_inner())`). La transazione del punto 1.1 garantisce già che un panic a metà faccia rollback, quindi il DB resta coerente. Togliere gli `unwrap()` nei percorsi di richiesta e nel worker SUNAT (`prepare(...).unwrap()`), sostituendoli con `?` o un log.

---

## Fase 3: comunicazione con l'esterno e richieste ripetute

### 3.1 Distinguere "rifiutato" da "non so"

**Principio (cap. 8):** se una richiesta di rete non riceve risposta, non si sa se è arrivata. Un timeout non è un rifiuto.

**Problema.** Il trait `Pse::send` restituisce `Result<String, String>`, e il worker (`src/sunat.rs:216`) tratta **ogni** `Err` come `rechazado` definitivo (riga 245). Con un PSE vero, un timeout o un errore 503 farebbe diventare `rechazado` un comprobante valido. Inoltre `send` è sincrono e gira dentro un task tokio: con un client HTTP vero bloccherebbe il runtime.

**Cosa fare.**

```rust
enum SendOutcome { Accepted(String), Rejected(String), Retry(String) }
#[async_trait] trait Pse { async fn send(&self, r: &Outgoing) -> SendOutcome; }
```

- `Retry` lascia il comprobante `pendiente`, aumenta `attempts` e imposta `next_attempt_at` con backoff esponenziale e jitter (per esempio 4 s, 8 s ... fino a 5 min). Due colonne nuove in `receipts`.
- `Rejected` solo quando il PSE risponde con un codice di errore di validazione SUNAT.
- Gli alert "a rischio di scadenza" ci sono già: usano `attempts` per mostrare il motivo.

### 3.2 Invio idempotente al PSE

**Principio (cap. 11, exactly-once e scritture idempotenti):** se l'invio riesce ma il programma si ferma prima di scrivere `aceptado`, al riavvio il comprobante parte di nuovo.

**Cosa fare.** Usare `serie-numero` come chiave di idempotenza verso il PSE (SUNAT stessa la considera unica). La risposta "documento già registrato" va trattata come `Accepted` e seguita da una richiesta del CDR. Va documentato nell'implementazione reale del trait `Pse`, e il `MockPse` deve simulare anche questo caso nei test.

### 3.3 Richieste ripetute dal browser (idempotency key)

**Principio (cap. 11, fault tolerance end-to-end):** in una rete Wi-Fi instabile il client rimanda la richiesta. Senza protezione, una vendita mandata due volte vuol dire due incassi e due comprobantes.

**Problema.** `check-in` e `finish` sono protetti per caso (la seconda richiesta riceve 409 perché lo stato è già cambiato). Altri no: `sales/direct`, `rooms/{id}/charge`, `cleaning/{id}/photo` e `stock` creano un duplicato ogni volta che vengono ripetuti.

**Cosa fare.**
- Il client genera un `Idempotency-Key` (UUID) per ogni azione dell'utente e lo rimanda identico nei tentativi successivi.
- Il server ha una tabella `idempotency(key PRIMARY KEY, user_id, response_json, created_at)`. Nella stessa transazione dell'operazione: se la chiave esiste, restituisce la risposta salvata; altrimenti esegue e salva. Le chiavi più vecchie di 48 h si cancellano.
- In `limpieza.js`, che già salva le risposte sul telefono, se `finish` risponde 409 "ya se cerró" va trattato come successo.

### 3.4 Orologio del PC della reception

**Principio (cap. 8, orologi inaffidabili):** l'orologio del computer può essere sbagliato o saltare indietro. Qui l'orologio decide quanto paga il cliente (tempo extra) e le scadenze SUNAT.

**Cosa fare (poco codice):**
- All'avvio e ogni ora, confrontare `now()` con il `MAX(at)` dell'audit. Se l'ora corrente è *prima* dell'ultimo evento registrato, mostrare un alert alto "Orologio del PC indietro: controlla data e ora" e scriverlo nell'audit.
- Quando c'è internet, confrontare l'ora locale con l'header `Date` della risposta del PSE (o di Decolecta). Uno scarto oltre 2 minuti genera un alert.
- `util::parse_ts` (`src/util.rs:62`) con un timestamp non valido restituisce `now()` in silenzio, così un dato corrotto diventa "adesso". Deve restituire un errore (o almeno scriverlo nel log).

---

## Fase 4: sicurezza dell'accesso

Non è il tema principale del libro, ma il cap. 1 conta la sicurezza tra i requisiti non funzionali e il README della versione cloud lo indica come rischio aperto.

1. **Hash dei PIN.** `hash_pin` (`src/auth.rs:18`) è uno SHA-256 senza salt di un PIN di 4 cifre: chi copia `llave.db` trova tutti i PIN provando 10.000 combinazioni in meno di un secondo. Passare ad Argon2id con un salt per utente. La colonna `pin_hash UNIQUE` va tolta: impedisce a due persone di avere lo stesso PIN, e se un giorno ci sarà una schermata per creare utenti, un PIN rifiutato come "già usato" rivelerà quello di un altro. Per il login senza nome utente, cercare tra gli utenti attivi (sono pochi) e verificare l'hash di ognuno.
   *Compatibilità:* la versione cloud usa lo stesso hash. Va cambiata insieme, con una migrazione che rifà l'hash al primo login riuscito.
2. **Sessioni con scadenza lato server.** Il cookie dura 16 h (`Max-Age=57600`), ma la riga in `sessions` non scade mai: un token copiato resta valido per sempre. Aggiungere `expires_at`, controllarlo nell'estrattore `User` e cancellare le sessioni scadute periodicamente.
3. **Limite ai tentativi.** Il blocco dopo 5 errori è globale (`static FAILS`): chiunque sulla Wi-Fi può bloccare il login di tutti per 60 s. Inoltre `check_admin_pin`, usato per condoni e annulli, non ha nessun limite. Usare un contatore per IP (con `ConnectInfo`) e applicarlo anche al PIN amministratore.

---

## Fase 5: manutenibilità

### 5.1 Due implementazioni dello stesso sistema

**Principio (cap. 1, simplicity):** ogni duplicazione è complessità accidentale.

Oggi esistono la versione Rust (`src/`) e quella TypeScript (`versione cloud first/src/`) con le stesse regole, e `web/` è copiata a mano in `public/`. Ogni regola nuova va scritta due volte, e le due versioni possono divergere (le transazioni del punto 1.1, per esempio, la versione cloud le ha già e quella Rust no).

**Decisione da prendere (è dell'utente):**
- **A.** Tenerne una sola come prodotto principale e congelare l'altra.
- **B.** Tenerle entrambe, ma con `tests/api_smoke.py` come **test di contratto** obbligatorio per tutte e due a ogni modifica, e uno script che sincronizza `web/` → `public/` (o un'unica cartella condivisa).

In ogni caso, i test nuovi delle fasi 1 e 3 (stay orfano, doppio invio, retry del PSE) vanno aggiunti a `api_smoke.py`, così valgono per entrambe.

### 5.2 Calcoli monetari solo con interi

`emit` calcola l'imponibile con `f64` (`src/sunat.rs:109`). Con questi importi il risultato è corretto, ma per i soldi è meglio un calcolo intero e deterministico, uguale nelle due versioni: `taxable = (gravado * 100 + 59) / 118` (arrotondamento al più vicino). Con un test che confronta i due metodi su tutti gli importi da 0 a S/ 10.000.

### 5.3 Indici per i report

Il riassunto "Hoy" filtra per data su `payments.created_at`, `stays.started_at`, `sales.created_at` e `cleanings.started_at`, ma non ci sono indici su queste colonne. Oggi le tabelle sono piccole. In un anno di turni la scansione completa si nota, e la fa mentre tiene l'unico lock del DB, quindi blocca anche la reception. Aggiungere gli indici nella migrazione V2.

### 5.4 Foto nel database

Le foto sono BLOB dentro `llave.db` (fino a 2 MB l'una). Il DB e i backup crescono velocemente. Opzioni semplici: una politica di conservazione (per esempio cancellare le foto delle pulizie concluse senza incidenti dopo 90 giorni), oppure salvare le foto in una cartella accanto al DB e tenere nel DB solo il percorso e l'hash. La prima è sufficiente e non cambia il formato dei backup.

---

## Ordine di lavoro consigliato

| # | Intervento | Rischio coperto | Sforzo |
|---|---|---|---|
| 1 | 1.1 transazioni in ogni handler + test stay orfano | stay doppi, incassi senza comprobante | medio |
| 2 | 1.5 chiave mai rigenerata + impronta | perdita definitiva dei dati cifrati | basso |
| 3 | 2.1 migrazioni con `user_version` + backup pre-migrazione | schema bloccato, aggiornamenti rischiosi | medio |
| 4 | 1.2 indici unici e CHECK, 1.3 trigger, 1.4 audit con `?` | invarianti violati, storia contabile modificabile | basso |
| 5 | 2.2 backup coerenti + verifica | backup inutilizzabili | basso |
| 6 | 3.1 / 3.2 esiti del PSE e idempotenza | comprobantes validi marcati come rifiutati, doppi invii | medio |
| 7 | 3.3 idempotency key nel POS | doppie vendite con Wi-Fi instabile | medio |
| 8 | Fase 4: hash dei PIN, sessioni, limiti | accesso non autorizzato | medio |
| 9 | 2.3, 2.4, 3.4: health, log, poison, orologio | guasti invisibili, blocchi | basso |
| 10 | Fase 5 | costo di manutenzione | variabile |

I punti 1–5 non cambiano l'API né l'interfaccia: si possono rilasciare senza toccare il frontend. I punti 6–8 cambiano il trait `Pse`, il client JS (idempotency key) e il formato dei PIN: vanno coordinati con la versione cloud.

## Come verificare ogni fase

- `cargo test` per le regole pure (esiste già per tempo extra, età e RUC): aggiungere IGV intero e migrazioni (DB vuoto → ultima versione; DB v1 con dati demo → ultima versione senza perdere righe).
- `python3 tests/api_smoke.py` su un server nuovo con `LLAVE_DEMO=1`, esteso con: check-in con factura non valida (nessuno stay orfano), doppia `sales/direct` con la stessa chiave (una sola vendita), PSE in modalità "timeout" (il comprobante resta `pendiente`).
- Un test di guasto: interrompere il processo (`kill -9`) durante un ciclo di check-in e check-out ripetuti, riavviare ed eseguire una query di coerenza (`stanze ocupada` = `stay abierta`, ogni pagamento ha un comprobante, `PRAGMA integrity_check` = `ok`).
