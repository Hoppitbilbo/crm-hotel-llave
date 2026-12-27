# Llave

[**Prova Llave dal browser**](https://llave-hotel-demo.vercel.app/) · Crea le tue camere oppure esplora un hotel di esempio. Non serve un account. Usa solo dati fittizi.

*Italiano · [Español](README.md)*

Gestionale per hotel a ore e centri massaggi in Perù. La cartella contiene due versioni.

| Cartella | Cos'è | Stato |
|---|---|---|
| [`versione cloud first/`](versione%20cloud%20first/) | Server Node.js + SQLite da installare su Hostinger. Accesso con utente e password e ruoli (amministrazione, reception, pulizie). Guida: [README in italiano](versione%20cloud%20first/README.it.md). | **In sviluppo: è quella da usare** |
| [`versione rust/`](versione%20rust/) | Binario unico per il PC della reception, in LAN, con PIN. | Prototipo, sviluppo fermo: vedi [`STATO.md`](versione%20rust/STATO.md) |

Il piano di miglioramento basato su *Designing Data-Intensive Applications* (il file `.txt` in questa cartella) è in [`versione rust/docs/piano-system-design.md`](versione%20rust/docs/piano-system-design.md). È stato scritto sulla versione Rust, ma i principi valgono per entrambe.

## Licenza

Tutti i diritti riservati: il codice è pubblico solo per consultazione e non si può riutilizzare senza autorizzazione scritta. Vedi [LICENSE](LICENSE).
