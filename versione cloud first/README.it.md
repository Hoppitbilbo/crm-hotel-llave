# Llave · versione server (Hostinger)

[**Prova Llave dal browser**](https://llave-hotel-demo.vercel.app/) · Crea le tue camere oppure esplora un hotel di esempio. Non serve un account. Usa solo dati fittizi.

*Italiano · [Español](README.md)*

Gestionale per hotel a ore e centri massaggi. Un solo processo Node.js con dentro le API, l'interfaccia web e un database SQLite. Gira su un server Hostinger (VPS oppure hosting Node.js) e ha un indirizzo fisso, per esempio `https://llave.tuodominio.com`. La reception e le pulizie lo aprono da qualsiasi telefono o tablet.

- **Accesso con utente e password.** Tre ruoli: amministrazione, reception, pulizie. Chi ha il ruolo pulizie, dopo l'accesso, vede solo l'app delle pulizie.
- **Nessuna dipendenza a runtime.** Usa solo Node ≥ 22.13: il database è `node:sqlite`, le password sono scrypt di `node:crypto`. `npm install` serve solo per compilare.
- **Leggero.** Le pagine sono compresse in brotli all'avvio: tutta l'app della reception pesa circa 20 KB in rete. Il JSON delle API è compresso (il tablero passa da 5,8 KB a 1,2 KB) e i file non modificati non vengono riscaricati (risposta 304). Con lo schermo spento o l'app in un'altra scheda non interroga il server.
- **Occupa poco spazio.** Il telefono riduce le foto a 1024 px in WEBP (JPG su Safari): circa 60–120 KB invece di 3–5 MB. Le foto delle pulizie concluse da più di 60 giorni senza segnalazioni aperte si cancellano da sole (i giorni si cambiano in Configuración), e lo spazio torna al disco. I backup giornalieri sono compressi con gzip: il database demo con 60 giorni di attività (circa 1.100 turni e 1.600 pagamenti) occupa 1,3 MB, e 260 KB compresso.
- **Si installa come app.** Dal telefono: menu del browser → "Aggiungi a schermata Home".

## Configurazione dall'interfaccia

Al primo accesso l'amministratore trova una procedura in tre passi: nome dell'hotel, dati dell'azienda, logo. Poi tutto si cambia nella scheda **Configuración**, solo per l'amministrazione, e vale subito, senza riavviare:

| Sezione | Cosa si imposta |
|---|---|
| Hotel | logo, nome, sede, razón social, RUC (con cifra di controllo verificata) |
| Habitaciones y tarifas | tipi, stanze (anche molte insieme: `101-110, 201`), prezzi, tempo extra, tolleranza |
| Productos | prezzo, categoria, avviso di scorta, IGV; le scorte si correggono in Caja, con un motivo |
| SUNAT y RENIEC | interruttori, serie dei comprobantes, token di Decolecta (cifrato, non si rivede più) |
| Reglas | minuti massimi di pulizia, avviso prima della scadenza, giorni di conservazione delle foto |

Una stanza o una tariffa con uno storico non si cancella: si disattiva. Una tariffa cambiata vale per i turni nuovi, chi è già dentro paga quella con cui è entrato. I comprobantes già emessi conservano il RUC e la razón social di quando sono stati emessi.

> **SUNAT: l'invio è ancora simulato.** Finché non si collega un PSE vero (`mockPse` in `src/sunat.ts`) nessun comprobante arriva a SUNAT. Per questo un hotel nuovo parte con SUNAT spento, qualunque sia `LLAVE_SUNAT`, e l'interruttore non si può accendere. Con `LLAVE_DEMO=1` invece si può provare.

## Pedidos: cibo e servizi in stanza

Per gli hotel senza cucina, che comprano dai ristoranti vicini e rivendono con un sovrapprezzo.

1. **Configuración → Proveedores**: nome e telefono di ogni ristorante.
2. **Configuración → Productos y menú**: il piatto, il prezzo per l'ospite e, per ogni fornitore, quanto chiede e come ordinarlo. Lo stesso piatto può avere più fornitori; uno è quello da chiamare per primo. Una cena per due con Netflix è un prodotto con «Qué incluye».
3. **Dalla stanza occupata** si sceglie il piatto, la quantità e una nota: va sul conto e apre un pedido.
4. **Scheda Pedidos**: chiama o scrive su WhatsApp al fornitore (messaggio già pronto). Se non può, si passa a un altro. Quando il cibo arriva, si sceglie chi lo porta: gli appare nell'app delle pulizie, anche durante una pulizia, e si può chiamarlo o scrivergli.
5. **Se il ristorante non consegna**, «Mandar a recoger»: chi va vede indirizzo, cosa chiedere e quanti soldi portare, poi sale direttamente in stanza.
6. **Pagare il fornitore**: contanti dalla cassa, Yape o Plin, per un pedido o per tutto il debito. I contanti escono dall'atteso della chiusura. Se il monto è diverso da quello concordato serve una nota (es. «+ mototaxi»).

In fondo alla scheda, **Contactos** apre WhatsApp o la chiamata con ogni fornitore e dipendente. Da telefono e tablet si apre l'app; da PC l'app desktop o WhatsApp Web, dove va collegato una volta il WhatsApp dell'hotel. I numeri si mettono in Configuración → Proveedores e in Personal · RR. HH.

Non si può chiudere il conto con pedidos non consegnati. Annullarne uno lo toglie dal conto; se il fornitore ha già accettato serve la password di un amministratore. Il costo dei fornitori entra da solo nei gastos dell'Análisis: non va registrato a mano.

Un pagamento si annulla con la password di un amministratore, finché la cassa di quel turno è aperta. Yape e Plin si registrano soltanto: il pagamento si fa dal telefono.

**Limiti:** WhatsApp si apre con il messaggio scritto, ma l'invio lo conferma una persona. L'app avvisa con suono e vibrazione solo se è aperta sullo schermo: a telefono bloccato serve WhatsApp o una chiamata. Un pedido ha un solo fornitore: un combo da due ristoranti si carica come due prodotti.

## Moduli: SUNAT e RENIEC

Non tutti gli hotel vogliono che Llave emetta i comprobantes: molti hanno un contador esterno. Per questo SUNAT e RENIEC sono due interruttori indipendenti, in **Configuración**. Il file `.env` dà solo il valore iniziale: dal primo uso dell'interruttore vale quello. Il programma è uno solo per tutte e quattro le combinazioni.

| | `LLAVE_SUNAT=1` (predefinito) | `LLAVE_SUNAT=0` |
|---|---|---|
| Incasso | Emette boleta o factura (serie, IGV, RUC, limite S/ 700) | Registra solo il pagamento e il metodo |
| Comprobante | Numerato e inviato al PSE | Campo facoltativo "N° di boleta o factura fatta a parte" |
| Scheda Comprobantes, annullo, PSE | Sì | No (la scheda resta solo se c'è uno storico) |
| Cassa, report Hoy, audit | Sì | Sì, uguali |

| | `LLAVE_RENIEC=1` | `LLAVE_RENIEC=0` (predefinito) |
|---|---|---|
| Nome dal DNI | Si compila da solo (serve `DECOLECTA_TOKEN`) | Si scrive a mano |

**Regole, prese da *Designing Data-Intensive Applications*:**
- **Un solo punto di decisione** (cap. 1, semplicità). L'incasso passa sempre da `src/billing.ts`. Le rotte di un modulo spento rispondono 404 "Módulo … desactivado". Nell'interfaccia decidono `billing()`, `receiptBlock()` e `lookupDni()`.
- **I dati durano più del codice** (cap. 4). Un interruttore cambia solo le scritture nuove: i comprobantes emessi quando SUNAT era attivo restano consultabili. Il numero esterno è una colonna nuova nullable (`payments.external_ref`, migrazione v2), quindi nessun dato vecchio viene riscritto.
- **La coda si svuota fino in fondo** (cap. 11). Se si spegne SUNAT con comprobantes già numerati e in attesa, il server continua a inviarli e lo segnala all'avvio. Non si possono più annullare da Llave: per le note di credito servirà il sistema del contador o riattivare il modulo.
- **Configurazione prevedibile** (cap. 1, operabilità). Valori diversi da `0`/`1`, oppure `LLAVE_RENIEC=1` senza token, fermano l'avvio con un messaggio chiaro. Il log di avvio dice quali moduli sono attivi.

**Nota:** con SUNAT spento l'obbligo di emettere i comprobantes resta all'hotel, che li fa con l'altro sistema. Llave registra solo il riferimento.

## Análisis (business intelligence)

Scheda **Análisis**, solo per l'amministrazione. Si sceglie un periodo (7, 30 o 90 giorni, questo mese, il mese scorso, 12 mesi, oppure date libere fino a 366 giorni). Ogni numero viene confrontato con il periodo precedente della stessa durata.

| Parte | Cosa mostra |
|---|---|
| Indicatori | incassi, gastos (registrati + streaming ripartito), risultato, turni, ticket medio, occupazione, vendita di prodotti, IGV |
| Problemi | differenze di cassa, pulizie senza turno, tempo extra condonato, comprobantes rifiutati o in attesa, pulizie oltre il limite, punti critici della checklist saltati, incidenze aperte da più di 2 giorni, streaming da rinnovare |
| Suggerimenti | ore e giorni deboli (promozioni), ora di punta, stanze poco usate rispetto alle altre del loro tipo, stanze con guasti ripetuti, prodotti da riordinare o che non si vendono, tariffa intermedia se molti turni sforano, addetta con molti punti saltati, troppo contante, gastos alti, quanto mettere da parte per l'IGV |
| Grafici | incassi per giorno (per settimana oltre 62 giorni) con la media, incassi e gastos accumulati, turni per giorno, mappa di calore giorno × ora, metodi di pagamento, prodotti, stanze, pulizia per persona rispetto al limite, gastos per categoria, incidenze |
| Tabelle | tariffe, imposte, chiusure di cassa con differenze, gastos registrati. Ogni grafico ha anche **Ver tabla** con gli stessi numeri |

I suggerimenti sono regole semplici, e ognuna scrive il numero su cui si basa: non c'è intelligenza artificiale e non escono dati dal server.

**Gastos.** Le uscite che Llave non vede da solo (insumos, lavandería, luz/agua/internet, personale, manutenzione, affitto, tasse, altro) si registrano con **+ Registrar gasto**. Se si spunta "Con factura", l'IGV di quella spesa si conta come credito fiscale stimato. Un gasto cancellato resta scritto nel Registro. I gastos non toccano la cassa: se si paga un fornitore dal cassetto, la differenza va spiegata alla chiusura.

**Esportazione.**
- **Excel con gráficos**: un file `.xlsx` con 14–15 fogli (Resumen, Por día, Por hora, Pagos, Ventas, Turnos, Productos, Habitaciones, Tarifas, Limpiezas, Incidencias, Caja, Gastos, Comprobantes se ci sono, Alertas) e 5 grafici nativi di Excel. Gli importi sono numeri in soles, quindi si possono sommare e filtrare.
- **CSV**: un foglio per volta, in UTF-8 per Excel. Il testo che Excel eseguirebbe come formula (`=`, `+`, `-`, `@`) viene neutralizzato.
- I dati personali degli ospiti non si esportano mai, solo il loro numero. Il foglio Comprobantes contiene il documento del cliente, perché serve al contador.

**IGV.** Con SUNAT attivo si calcola dai comprobantes (le note di credito sottraggono, quelli rifiutati non contano). Con SUNAT spento è una stima dagli incassi: tutto gravato tranne i prodotti esonerati. È solo un orientamento: il calcolo ufficiale lo fa il contador.

**Scelte di progetto** (DDIA cap. 3 "Transaction Processing or Analytics?", cap. 7):
- **Nessun data warehouse separato.** Il libro nota che le aziende piccole hanno pochi dati, "abbastanza da interrogarli in un database SQL normale". Un hotel produce qualche migliaia di righe l'anno: le analisi leggono lo stesso SQLite, solo in lettura (30 giorni in circa 15 ms, Excel di un anno in meno di 0,1 s con i dati demo).
- **Fatti grezzi, aggregati al momento.** Pagamenti, vendite, turni, pulizie e gastos sono la tabella dei fatti; giorno e ora del Perù, stanza, tariffa, prodotto, persona e metodo sono le dimensioni (schema a stella). Non ci sono tabelle riassuntive da tenere allineate: il libro avverte che i cubi precalcolati tolgono flessibilità e vanno usati solo per velocità, e qui non serve.
- **Numeri coerenti tra loro.** Tutte le query di una richiesta girano di fila senza attese, quindi nessuna scrittura si infila in mezzo. È la stessa garanzia che il libro chiede per le letture lunghe (snapshot, cap. 7). Lo smoke test controlla che serie giornaliera, mappa di calore e metodi di pagamento sommino gli stessi totali.
- **Il periodo massimo (366 giorni) limita il carico di una richiesta.** L'export è l'"extract" dell'ETL: il foglio Excel del contador diventa il suo magazzino dati.
- **Migrazione v3 compatibile.** Si aggiungono una tabella nuova (`expenses`) e tre indici per data; nessun dato esistente viene toccato.

Il modulo dell'interfaccia (`public/static/analisis.js` e la cartella `analisis/`, senza librerie) si scarica solo quando un amministratore apre la scheda.

## Struttura

- `src/server.ts`: server HTTP e avvio. File statici precompressi (`assets.ts`), coda SUNAT ogni 4 s, manutenzione e backup giornalieri (`backup.ts`). Le variabili d'ambiente del server stanno in `config.ts`.
- `src/hotel.ts`: sessioni, login e gestione delle richieste API. Ogni modifica è una transazione: va a buon fine per intero oppure non lascia traccia. L'elenco delle rotte è in `routes.ts`, il primo avvio in `install.ts`, il freno ai tentativi di accesso in `login-throttle.ts`.
- `src/settings.ts`: dati dell'hotel, logo, moduli, serie e regole. `src/catalog.ts`: stanze, tipi e tariffe.
- `src/orders.ts`: il percorso dei pedidos in stanza. `src/providers.ts`: fornitori e cosa vende ognuno. `src/provider-payments.ts`: pagamenti e debiti.
- `src/users.ts`: gestione utenti (solo amministratore) e cambio della propria password.
- `src/billing.ts`: l'incasso. È l'unico punto che decide se emettere un comprobante (SUNAT) o registrare solo il pagamento.
- `src/board.ts`, `rooms.ts`, `stay.ts`, `cash.ts`, `pos.ts`, `sunat.ts`, `cleaning.ts`, `incidents.ts`, `photos.ts`, `streaming.ts`, `report.ts`, `expenses.ts`: le funzioni del gestionale. `room-state.ts` è l'unico punto che cambia lo stato di una stanza.
- `src/analytics/`: periodo, indicatori, problemi, suggerimenti e fogli esportati. `src/export/`: CSV ed Excel con grafici, senza dipendenze.
- `src/schema.ts`: schema con versione (`PRAGMA user_version`). Le modifiche future si aggiungono in fondo a `MIGRATIONS`. `seed.ts`: dati iniziali. `demo.ts` e `demo-history.ts`: dati di prova.
- `src/sql.ts`, `input.ts`, `errors.ts`, `time.ts`, `logic.ts`, `crypto.ts`: basi comuni (database, validazione, errori, ore del Perù, regole di calcolo, cifratura).
- `public/`: interfaccia (HTML, CSS e JS senza framework). `static/recepcion/` ha un modulo per scheda, `static/analisis/` i grafici, `static/configuracion/` le sezioni della configurazione.
- `data/` (o `LLAVE_DATA_DIR`): `llave.db` e `backups/llave-AAAA-MM-GG.db.gz`.

## Demo locale con Docker Compose

Da questa cartella, con Docker Desktop aggiornato, avvia la demo senza configurare un file `.env`. La build esegue il controllo TypeScript e i test automatici.

```bash
docker compose up --build --wait
```

Apri http://127.0.0.1:3000 e accedi con `rosa` / `rosa1234` (amministrazione), `carla` / `carla1234` (reception) o `juana` / `juana1234` (pulizie). Se la porta è occupata, anteponi `LLAVE_DEMO_PORT=3001` al comando e usa la porta 3001.

Usa solo dati fittizi. SUNAT è simulato e RENIEC è disabilitato. Database, chiave e backup rimangono nel volume Docker dopo `docker compose down`. Per cancellare **tutti i dati della demo** e ripartire da zero, usa `docker compose down -v` prima del prossimo avvio.

Per provare le API con un database nuovo e separato, anche mentre la demo è aperta, esegui

```bash
docker compose -f compose.yaml -f compose.smoke.yaml up --build --force-recreate --exit-code-from smoke
docker compose -f compose.yaml -f compose.smoke.yaml down
```

### Prova manuale NUBEFACT

Nella demo accedi come Rosa e apri **Configuración → SUNAT y RENIEC → NUBEFACT · Pruebas**. Senza credenziali puoi già verificare il JSON di una boleta fittizia da S/ 118. La coda dei pagamenti continua a usare il simulatore.

Per la prova esterna verifica con NUBEFACT che l’account sia di test e che la serie sia abilitata. La URL da sola non distingue l’ambiente. In un file locale `.env` accanto a `compose.yaml` imposta `NUBEFACT_TEST_URL` (ruta HTTPS assegnata sotto `https://api.nubefact.com/api/v1/`), `NUBEFACT_TEST_TOKEN` (solo token) e `NUBEFACT_TEST_BOLETA` (es. `B001-1`, numero libero senza zeri iniziali). Riavvia con `docker compose up --build --wait`. Non condividere il file né l’output di `docker compose config`.

**Non usare credenziali reali.** La demo ha password pubbliche. Generare crea una richiesta esterna con invio automatico disabilitato. Dopo un tentativo, anche se la risposta va persa, usa **Consultar en NUBEFACT**. La protezione contro i duplicati vale per la stessa ruta e numero nel volume locale. Se cancelli il volume, verifica prima il numero sul portale. Il formato API è stato testato con risposte simulate e richiede verifica col fornitore.

## Primo avvio in locale

```bash
npm install
cp .env.example .env      # poi compila LLAVE_KEY (openssl rand -hex 32) e LLAVE_ADMIN_PASSWORD
npm run build
npm start                 # http://localhost:3000
```

Per provare con dati di prova: `LLAVE_DEMO=1` su un database nuovo. Gli utenti di prova sono `rosa` / `rosa1234` (amministrazione), `carla` / `carla1234` (reception), `doris` / `doris1234` e `juana` / `juana1234` (pulizie).

## Pubblicare su Hostinger

### A. VPS Hostinger (consigliato)

È l'opzione più semplice da gestire: il database resta in una cartella fissa e un aggiornamento non lo tocca.

```bash
# sul VPS (Ubuntu), una volta sola
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
sudo apt install -y nodejs caddy
sudo useradd -m -s /bin/bash llave
sudo -u llave mkdir -p /home/llave/app /home/llave/data
```

Copia la cartella del progetto in `/home/llave/app` (senza `node_modules`, `dist` e `data`), per esempio con `scp` o `git clone`. Poi:

```bash
cd /home/llave/app
sudo -u llave cp .env.example .env && sudo -u llave nano .env   # LLAVE_KEY, LLAVE_ADMIN_PASSWORD, LLAVE_HOST=127.0.0.1, PORT=3000
sudo -u llave npm ci && sudo -u llave npm run build
```

Servizio che riparte da solo, `/etc/systemd/system/llave.service`:

```ini
[Unit]
Description=Llave
After=network.target

[Service]
User=llave
WorkingDirectory=/home/llave/app
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning dist/server.mjs
Restart=always

[Install]
WantedBy=multi-user.target
```

HTTPS automatico con Caddy, `/etc/caddy/Caddyfile` (il dominio deve già puntare all'IP del VPS):

```
llave.tuodominio.com {
    reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo systemctl enable --now llave
sudo systemctl reload caddy
journalctl -u llave -f        # log: al primo avvio scrive "Base nueva: entra con el usuario «admin»"
```

Per aggiornare: copia i file nuovi, poi `npm ci && npm run build && sudo systemctl restart llave`.

### B. Hosting Node.js di Hostinger (piani Business / Cloud)

Nel pannello hPanel: *Websites → Add website → Node.js app*. Carica la cartella (zip o GitHub), poi:

- Versione Node: **22.x** o superiore (serve almeno 22.13 per `node:sqlite`).
- Build: `npm run build`. Start: `npm start`.
- Variabili d'ambiente: le stesse di `.env.example`. `PORT` la imposta Hostinger: non definirla.
- `LLAVE_DATA_DIR`: un percorso assoluto **fuori** dalla cartella dell'app, per esempio `/home/uXXXXXXX/llave-data`.

**Da controllare prima di usarlo con dati veri:** dopo un secondo deploy, verifica che gli utenti creati e i turni ci siano ancora. Se la cartella dei dati viene cancellata a ogni deploy, usa il VPS.

## Utenti

1. Entra con l'amministratore di `LLAVE_ADMIN_USER` / `LLAVE_ADMIN_PASSWORD`.
2. Menu in alto a destra → **Cambiar contraseña**.
3. Scheda **Personal · RR. HH.** → **+ Nuevo empleado**: nome, utente (minuscole, senza spazi), password di almeno 8 caratteri, ruolo.
4. Per togliere l'accesso a qualcuno: **Editar** → togli "Puede entrar". Le sue sessioni aperte si chiudono subito.

Le azioni sensibili (condonare il tempo extra, annullare un comprobante, sbloccare una stanza) chiedono la password di un amministratore. Dopo 5 tentativi sbagliati sullo stesso utente, o 10 dallo stesso indirizzo, l'accesso si blocca per 60 secondi.

## Backup

Ogni giorno il server salva una copia coerente e compressa in `LLAVE_DATA_DIR/backups/` e tiene le ultime `LLAVE_BACKUPS`. Le copie restano però sullo stesso server: scaricane una ogni tanto anche altrove, insieme alla chiave `LLAVE_KEY` conservata separatamente. Senza la chiave, registro ospiti e password streaming non si possono leggere.

Ripristino: ferma il servizio, poi `gunzip -c backups/llave-AAAA-MM-GG.db.gz > llave.db` (togli anche `llave.db-wal` e `llave.db-shm`) e riavvia.

## Prove

```bash
npm test                                          # regole di calcolo, freno agli accessi, avvisi dell'analisi, CSV/Excel
npm run check                                     # TypeScript
LLAVE_DEMO=1 npm start                            # su un database nuovo, poi in un altro terminale:
python3 tests/api_smoke.py http://127.0.0.1:3000  # prova completa delle API, análisis ed export inclusi (si adatta ai moduli attivi)
```

Con `LLAVE_DEMO=1` il database nuovo contiene anche 60 giorni di storico inventato ma realistico (sempre uguale), perché l'analisi abbia qualcosa da mostrare. Lo storico include di proposito i casi da scoprire: martedì debole, mattine vuote, la 105 poco usata, guasti ripetuti nella 203, un'addetta più lenta, qualche differenza di cassa.


## Demo pubblica su Vercel

La demo usa il motore di Llave con SQLite WebAssembly. Il database è temporaneo e resta nella scheda del visitatore (sessionStorage). Non usare dati di clienti, password reali o credenziali fiscali. Nessun invio a SUNAT o RENIEC. Al check-in, i DNI fittizi `00000001` e `00000002` compilano il nome in locale. Per i DNI reali, nel gestionale con login attiva RENIEC in **Configuración → SUNAT y RENIEC** con un token Decolecta. Il link WhatsApp apre una conversazione che l'utente può decidere di inviare.

In **Configuración → Asistente** puoi riaprire il tutorial, aggiungere camere senza cancellare quelle esistenti o azzerare la prova. Nel gestionale server la stessa sezione offre tutorial e aggiunta di camere, senza azzeramento.

Con Node 22.13 o successivo, esegui `npm ci`, `npx playwright install chromium` e `npm run test:demo`. Quest'ultimo compila e verifica la demo locale. Per la pubblicazione manuale usa `npm run build:demo`, poi dalla sola cartella `showcase-out` esegui `vercel link --project llave-hotel-demo` e `vercel deploy --prod`. Verifica il sito con `node showcase/test.mjs https://llave-hotel-demo.vercel.app` dalla cartella del progetto.

## Acquisti, ricevute e personale

In **Gastos e inventario → Registrar gasto** scegli un fornitore o inseriscine uno nuovo. Per caricare 24 rotoli per S/ 48, scegli **Nuevo insumo de limpieza**, scrivi «Papel higiénico (rollos)», quantità 24 e costo totale 48. Il totale entra una volta nei gastos. Le pulizie scalano le quantità usate quando si chiude la checklist. Ogni spesa registra al massimo un prodotto. Per fatture con più articoli ripartisci il totale fra le righe, senza duplicare la spesa.

**Tomar foto** acquisisce immagini fino a 3000 px sul lato lungo. **Adjuntos** permette di aggiungere e scaricare più foto e PDF anche in seguito (5 MB per file sul server). Le ricevute restano nel database e nei backup, separate dalle foto temporanee delle pulizie. Per eliminare un allegato o una spesa serve la propria password amministratore. Prima di cancellare una spesa elimina singolarmente gli allegati. Lo storno della quantità acquistata non può portare le scorte sotto zero.

**Personal · RR. HH.** gestisce mansione, ingresso, turno abituale, stipendio indicativo e accesso. Disattiva «Puede entrar» per registrare chi non ha un account operativo. Per riattivarlo assegna una password nuova. Lo stipendio non genera pagamenti o spese automatiche.

Nella demo usa **Probar la app de limpieza** per aprire la checklist e **Volver a recepción** per tornare. Usa solo documenti fittizi piccoli perché lo spazio della scheda è limitato.

### Conteggi e ricevute di prova

In **Gastos e inventario** scegli **Hoy**, **Este mes** o un intervallo. Vendite, consumi registrati in pulizia e differenze si riferiscono al periodo scelto. Lo stock previsto è aggiornato al momento della consultazione. A fine turno usa **Contar** per prodotto. Se trovi 21 rotoli su 23 previsti, il sistema registra 2 mancanti e riparte da 21. Le eccedenze restano separate. Controlla i movimenti prima di attribuire una causa.

Nella demo pubblica apri **Comprobantes → Ver → Imprimir / Guardar PDF** dopo un incasso oppure esplora l’hotel di esempio. Le ricevute simulate rimangono nella scheda di prova. Per conservarle scegli Salva come PDF nella finestra di stampa.
