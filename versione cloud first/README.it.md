# Llave · versione server (Hostinger)

*Italiano · [Español](README.md)*

Gestionale per hotel a ore e centri massaggi. Un solo processo Node.js con dentro le API, l'interfaccia web e un database SQLite. Gira su un server Hostinger (VPS oppure hosting Node.js) e ha un indirizzo fisso, per esempio `https://llave.tuodominio.com`. La reception e le pulizie lo aprono da qualsiasi telefono o tablet.

- **Accesso con utente e password.** Tre ruoli: amministrazione, reception, pulizie. Chi ha il ruolo pulizie, dopo l'accesso, vede solo l'app delle pulizie.
- **Nessuna dipendenza a runtime.** Usa solo Node ≥ 22.13: il database è `node:sqlite`, le password sono scrypt di `node:crypto`. `npm install` serve solo per compilare.
- **Leggero.** Le pagine sono compresse in brotli all'avvio: tutta l'app della reception pesa circa 20 KB in rete. Il JSON delle API è compresso (il tablero passa da 5,8 KB a 1,2 KB) e i file non modificati non vengono riscaricati (risposta 304). Con lo schermo spento o l'app in un'altra scheda non interroga il server.
- **Occupa poco spazio.** Il telefono riduce le foto a 1024 px in WEBP (JPG su Safari): circa 60–120 KB invece di 3–5 MB. Le foto delle pulizie concluse da più di 60 giorni senza segnalazioni aperte si cancellano da sole (setting `fotos_dias`), e lo spazio torna al disco. I backup giornalieri sono compressi con gzip: il database demo con 60 giorni di attività (circa 1.100 turni e 1.600 pagamenti) occupa 1,3 MB, e 260 KB compresso.
- **Si installa come app.** Dal telefono: menu del browser → "Aggiungi a schermata Home".

## Moduli: SUNAT e RENIEC

Non tutti gli hotel vogliono che Llave emetta i comprobantes: molti hanno un contador esterno. Per questo SUNAT e RENIEC sono due interruttori indipendenti nel file `.env`, da scegliere durante l'installazione. Il programma è uno solo per tutte e quattro le combinazioni.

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

Il modulo dell'interfaccia (`public/static/analisis.js`, senza librerie) si scarica solo quando un amministratore apre la scheda.

## Personale, chiavi e promemoria

Scheda **Personal**, per l'amministrazione. La reception vede solo **Llaves** (consegna e riceve) e **Quejas** (registra), senza vedere stipendi né punti.

| Sezione | Cosa fa |
|---|---|
| Equipo | Scheda di ogni persona (mansione, contratto, stipendio), collegata al suo utente di Llave. **Cesar** chiude subito accesso e sessioni e avvisa se ha chiavi da restituire. Documento, conto bancario e contatto di emergenza sono cifrati; vederli resta nel Registro |
| Pagos | Conto di ogni mese: stipendio per giorni su 30, più extra, meno sconti e ritenuta ONP/AFP. Pagamenti e acconti non possono superare quanto resta da pagare |
| Llaves | Chi ha ogni chiave fisica, da quando, storico e smarrimenti |
| Premios | Punti di ogni addetta alle pulizie per mese, bono proposto e migliore del mese |
| Quejas | Lamentele degli ospiti sulla pulizia; contano solo quelle confermate dall'amministratore |
| Recordatorios | Scadenze SUNAT, planilla, comune e altre, con ripetizione e modelli |

Il giorno di paga e i giorni di anticipo si scelgono in Pagos (predefiniti: giorno 30, 3 giorni prima). L'avviso degli stipendi resta finché tutti sono pagati.

Gli avvisi (stipendi, scadenze, contratti in chiusura, stipendi del mese prima non pagati, chiavi non restituite) appaiono nelle Alertas del Tablero, solo per gli amministratori. Llave non invia e-mail né WhatsApp.

- **Un pagamento, un gasto.** Ogni pagamento crea il suo gasto "personal" nella stessa transazione; si cancella solo da Pagos. Non registrare gli stessi stipendi anche a mano in Análisis.
- **Premi delle pulizie.** 100 punti, meno pulizie lente (fino a −20) e incomplete (fino a −20) in proporzione, −10 per queja lieve e −25 per grave, +1 per reporte (fino a +5). Da 90 il bono intero, da 75 la metà; il premio va alla migliore con almeno 90. Gli importi partono da 0 e si mettono in "Cambiar reglas". Niente si paga da solo: l'amministratore lo assegna e passa in Pagos come bono.
- **Un aumento non cambia il passato.** Lo stipendio vale da un mese in poi; i precedenti conservano il loro.
- **Calcolo orientativo.** Non calcola renta de quinta, EsSalud, gratificación né CTS: quegli importi li dà il contador e si registrano come concetto.
- **Le date SUNAT le mette l'amministratore**, perché dipendono dall'ultima cifra del RUC. Con "Hecho" Llave propone la successiva e si può correggere.
- I ruoli restano tre (amministrazione, reception, pulizie) e si cambiano in **Usuarios**.

## Magazzino

Scheda **Almacén**, solo per l'amministrazione: bibite, cibo, snack, preservativi, servizi extra e materiali.

- **Prodotti:** prezzo, costo medio, margine, scorta, minimo e quanto ordinare. Un servizio extra non ha scorta.
- **Importa da Excel** (.xlsx o .csv): costo unitario o di confezione, in soles, dollari o euro, e prezzo di vendita. Riconosce le colonne, mostra tutto prima di salvare e può calcolare i prezzi dal margine. Il file si legge nel browser; "Descargar mis productos" dà il formato pronto da modificare.
- **Tipo di cambio:** si scrive a mano o con "Traer de internet" (mercato, una volta al giorno, [Exchange Rate API](https://www.exchangerate-api.com)); non è quello ufficiale SUNAT e si salva solo confermando.
- **Costo di listino e costo pagato** sono distinti: il primo (Excel o scheda) dà margine e proiezioni; la media degli acquisti valuta la scorta.
- **Proiezioni:** vendite, acquisti, IGV e guadagno fino a 24 mesi, provando prezzi, quantità, dollaro e aumento dei costi.
- **Acquisti:** più prodotti insieme, con fornitore e scadenza. Ogni acquisto crea il suo gasto "insumos"; si annulla solo da Almacén.
- **Inventario:** si scrive quanto contato e Llave registra la differenza, senza perdere le vendite fatte mentre si contava.
- **Uscite:** scaduto, rotto, omaggio… con motivo. Contano come perdita.
- **Un solo registro.** Vendite, addebiti alle stanze e uso delle pulizie passano da `moveStock()` in `src/stock.ts`: la somma dei movimenti è sempre la scorta.
- **Avvisi** nel Tablero: scorta bassa e prodotti che scadono entro 30 giorni (si suppone che esca prima il più vecchio).
- Annullare un comprobante non rimette i prodotti in magazzino: se tornano, correggi contando l'inventario.

## Domanda prevista

- **Avviso:** un triangolo giallo lampeggia in reception e sul telefono delle pulizie quando si prevede alta domanda nelle prossime 12 ore. "Entendido" ferma il lampeggio.
- **Notifica a telefono bloccato:** ognuno la attiva sul proprio telefono: menu dell'hotel → **Avisos en este teléfono** → Activar → Probar. Serve https; su iPhone (iOS 16.4 o successivo) prima bisogna aggiungere Llave alla schermata Home. Una per fascia, mai tra le 22 e le 8. Google, Apple o Mozilla ricevono solo un segnale senza testo.
- **Scheda Demanda:** prossimi 7 giorni per ora e 12 mesi per giorno, con il motivo di ogni livello.
- **Come decide** (`src/forecast.ts`, senza machine learning): stesso giorno e ora delle ultime 8 settimane → feriado, vigilia o giorno di paga → stesse date dell'anno scorso → 85% critica; 70%, o tra il 10% di ore più piene di questo hotel, alta. Servono circa 3 settimane di turni.
- La scheda mostra quanti avvisi sarebbero stati giusti nelle ultime 4 settimane.

## Power BI

In **Análisis → Power BI** l'amministrazione crea una chiave e scarica `llave.pbids`. Power BI Desktop chiede utente (`llave`) e password (la chiave), con autenticazione Basic, e mostra le tabelle degli ultimi 12 mesi.

- Solo lettura. Niente dati degli ospiti né note. La chiave si cambia o si disattiva quando vuoi.
- Nella rete dell'hotel basta Power BI Desktop.
- **Aggiornamento automatico online** (Llave pubblicata con https, vedi "Pubblicare su Hostinger"): pubblica il report → su app.powerbi.com apri le impostazioni del modello semantico → *Credenziali origine dati*: Base, utente `llave` e la chiave → *Aggiornamento pianificato* (fino a 8 al giorno con Pro). Non serve il gateway. Senza https pubblico, installa il gateway dati di Microsoft su un PC dell'hotel.

## Struttura

- `src/server.ts`: server HTTP. File statici precompressi, API, coda SUNAT ogni 4 s, manutenzione e backup giornalieri.
- `src/hotel.ts`: sessioni, login, router delle API. Ogni modifica è una transazione: va a buon fine per intero oppure non lascia traccia.
- `src/users.ts`: gestione utenti (solo amministratore) e cambio della propria password.
- `src/billing.ts`: l'incasso. È l'unico punto che decide se emettere un comprobante (SUNAT) o registrare solo il pagamento.
- `src/rooms.ts`, `cash.ts`, `pos.ts`, `sunat.ts`, `cleaning.ts`, `streaming.ts`, `report.ts`: le funzioni del gestionale.
- `src/analytics.ts`: análisis, problemi, suggerimenti ed esportazione. `src/expenses.ts`: gastos. `src/xlsx.ts`: CSV ed Excel con grafici, senza dipendenze.
- `src/staff.ts`: schede, cessazioni e pagamenti. `src/keys.ts`: chiavi fisiche. `src/reminders.ts`: promemoria. `src/awards.ts`: quejas e premi. `src/stock.ts`: magazzino. `src/catalog.ts`: importazione, prezzi e cambio. `public/static/hoja.js`: lettura di Excel e calcolo delle proiezioni.
- `src/db.ts`: schema con versione (`PRAGMA user_version`). Le modifiche future si aggiungono in fondo a `MIGRATIONS`.
- `public/`: interfaccia (HTML, CSS e JS senza framework).
- `data/` (o `LLAVE_DATA_DIR`): `llave.db` e `backups/llave-AAAA-MM-GG.db.gz`.

## Primo avvio in locale

```bash
npm install
cp .env.example .env      # facoltativo: senza .env si installa dal browser, con il codice che appare nel terminale
npm run build
npm start                 # http://localhost:3000
```

Per provare con dati di prova: `LLAVE_DEMO=1` su un database nuovo. Gli utenti di prova sono `rosa` / `rosa1234` (amministrazione), `carla` / `carla1234` (reception), `doris` / `doris1234` e `juana` / `juana1234` (pulizie).

## Pubblicare su Hostinger

### A. VPS Hostinger (consigliato)

La configurazione si fa dal browser. Nel terminale del VPS (Ubuntu o Debian) si esegue solo l'installatore, una volta:

```bash
sudo bash deploy/instalar.sh      # dentro la cartella del progetto, copiata con scp o git clone
```

Installa Node e Caddy, crea il servizio che parte da solo e alla fine mostra un indirizzo e un **codice di installazione**. Poi, nel browser:

1. **Indirizzo sicuro.** Sul sito dove hai comprato il dominio crea un record A verso l'IP del server. Scrivi il dominio in Llave e premi **Verificar**: il certificato https si ottiene da solo.
2. **Hotel e primo amministratore.** Llave crea la propria chiave di cifratura e ne mostra una copia una volta sola: conservala fuori dal server.
3. **Configuración** (scheda solo per l'amministrazione): dati fiscali, tipi di stanza, stanze, tariffe, moduli, dominio, Power BI e avvisi.

Le scelte fatte in Configuración valgono più di `LLAVE_SUNAT`, `LLAVE_RENIEC` e `DECOLECTA_TOKEN` del `.env`. **L'invio a SUNAT è ancora una simulazione**: lascia spento quel modulo finché non si collega un PSE.

Per aggiornare, copia la versione nuova ed esegui di nuovo lo stesso comando: prima di cambiare qualcosa salva una copia dei dati in `/home/llave/copias`. Se Caddy serviva già un altro sito, l'installatore non tocca la sua configurazione e indica cosa aggiungere. Registro del server: `journalctl -u llave -f`.

### B. Hosting Node.js di Hostinger (piani Business / Cloud)

Nel pannello hPanel: *Websites → Add website → Node.js app*. Carica la cartella (zip o GitHub), poi:

- Versione Node: **22.x** o superiore (serve almeno 22.13 per `node:sqlite`).
- Build: `npm run build`. Start: `npm start`.
- Variabili d'ambiente: solo `LLAVE_TRUST_PROXY=1` e `LLAVE_DATA_DIR`. `PORT` la definisce Hostinger: non metterla. Il resto si configura dal browser, con il codice di installazione che appare nel registro dell'app.
- `LLAVE_DATA_DIR`: un percorso assoluto **fuori** dalla cartella dell'app, per esempio `/home/uXXXXXXX/llave-data`.

**Da controllare prima di usarlo con dati veri:** dopo un secondo deploy, verifica che gli utenti creati e i turni ci siano ancora. Se la cartella dei dati viene cancellata a ogni deploy, usa il VPS.

## Utenti

1. Entra con l'amministratore creato durante l'installazione.
2. Menu in alto a destra → **Cambiar contraseña**.
3. Scheda **Usuarios** → **+ Nuevo usuario**: nome, utente (minuscole, senza spazi), password di almeno 8 caratteri, ruolo.
4. Per togliere l'accesso a qualcuno: **Editar** → togli "Puede entrar". Le sue sessioni aperte si chiudono subito.

Le azioni sensibili (condonare il tempo extra, annullare un comprobante, sbloccare una stanza) chiedono la password di un amministratore. Dopo 5 tentativi sbagliati sullo stesso utente, o 10 dallo stesso indirizzo, l'accesso si blocca per 60 secondi.

## Backup

Ogni giorno il server salva una copia coerente e compressa in `LLAVE_DATA_DIR/backups/` e tiene le ultime `LLAVE_BACKUPS`. Le copie restano però sullo stesso server: scaricane una ogni tanto anche altrove, insieme alla chiave `LLAVE_KEY` conservata separatamente. Senza la chiave, registro ospiti e password streaming non si possono leggere.

Ripristino: ferma il servizio, poi `gunzip -c backups/llave-AAAA-MM-GG.db.gz > llave.db` (togli anche `llave.db-wal` e `llave.db-shm`) e riavvia.

## Prove

```bash
npm test                                          # regole pure (tempo extra, età, RUC, IGV) ed esportazione CSV/Excel
npm run check                                     # TypeScript
LLAVE_DEMO=1 npm start                            # su un database nuovo, poi in un altro terminale:
python3 tests/api_smoke.py http://127.0.0.1:3000  # prova completa delle API, análisis ed export inclusi (si adatta ai moduli attivi)
python3 tests/setup_smoke.py                      # installazione e Configuración
```

Con `LLAVE_DEMO=1` il database nuovo contiene anche 60 giorni di storico inventato ma realistico (sempre uguale), perché l'analisi abbia qualcosa da mostrare. Lo storico include di proposito i casi da scoprire: martedì debole, mattine vuote, la 105 poco usata, guasti ripetuti nella 203, un'addetta più lenta, qualche differenza di cassa.
