# Campagna a costo zero — analisi iniziale (2026-12-17)

## Dati di partenza
- /admin, 30 giorni: 57 visitatori, +7 installazioni / 23 disinstallazioni, 3 analisi, 0 paganti da sempre (ricavo 0 €).
- Imbuto GA4 90 giorni: 155 aperture app → 11 caricano una polizza (7%) → 10 analisi → 35 vedono il paywall → 0 toccano "paga".
- Errori backend: PDF oltre 100 pagine rifiutati da Anthropic ("A maximum of 100 PDF pages") → da gestire (tagliare o avvisare).
- Search Console (proprietà URL https://www.sherlockpolizze.it/, 3 mesi): 160 clic, 10,9K impressioni, CTR 1,5%, posizione media 9.
  - Gruppo "modello / fac simile reclamo IVASS" (~200 impressioni) in posizione 10-40: prima opportunità SEO.
  - "rimborso assicurazione auto": posizione 2,3, 34 impressioni, 0 clic → riscrivere titolo e meta.
  - "assicurazione furto auto" e simili: posizione 60-80.
- Account collegati in Chrome: Facebook, LinkedIn, Instagram (profili personali). X non collegato. Nessuna Pagina Facebook di Sherlock.
- Materiale già pronto: `founder/` (board, concorrenti), `outreach-workspace/default/` (sequenza partnership B2B per studi di infortunistica, mai inviata).

## Impostazioni decise
- Prezzi invariati (lettera + Founder), nessun abbonamento.
- Le email a giornalisti e associazioni restano bozze in Gmail, senza invio.
- Niente spam, recensioni false o promesse di rimborso.

## Prossimi passi
1. SEO: pagina fac simile reclamo IVASS completa e copiabile, titoli e meta delle pagine con CTR basso.
2. Backend: gestione PDF oltre 100 pagine.
3. App: attivazione (polizza di esempio senza upload), ASO della scheda; controllare lo stato di vc79 su Play (account ScapLAB).
4. Kit di contenuti: post LinkedIn, comunicato stampa, bozze per associazioni e redazioni.
5. Link UTM per ogni canale e rapporto settimanale.

## Fatto il 2026-12-17
- Sito (commit ee63585): guida "Fac simile reclamo IVASS" riscritta sulla fonte ufficiale IVASS, indirizzi IVASS corretti in 2 guide, prezzi web 3,99 € coerenti, rating schema coerente, messaggio chiaro per PDF > 100 pagine. Indicizzazione richiesta in Search Console.
- Play: rilevato 3.830 impressioni → 15 installazioni in 28 giorni (0,4%). Nuova descrizione breve e completa e 6 nuovi screenshot (docs/store-assets), tolti i vecchi (incl. report "CRITICO" con nome di compagnia reale). Inviati in revisione.
- Facebook: creata la Pagina "Sherlock Polizze" (facebook.com/profile.php?id=61597600535784), primo post sul fac simile IVASS.
- LinkedIn: post del fondatore con link UTM.
- Gmail: 8 bozze NON inviate (Federconsumatori, Adiconsum, Adoc, Confconsumatori, Money.it, QuiFinanza, Investire Oggi, Insurance Trade).
- Contatti solo via modulo o offuscati (da fare a mano): Unione Nazionale Consumatori, Codacons, Movimento Consumatori, Cittadinanzattiva, Assoutenti, Altroconsumo, Il Salvagente.

## Da misurare (fra 7 e 14 giorni)
- Conversione scheda Play (obiettivo > 3%), clic UTM facebook/linkedin/guida in GA4, posizione "fac simile reclamo ivass" in Search Console, imbuto /admin.

## Gruppi Facebook (2026-12-17, dal profilo personale)
Post nativi con testo diverso per ogni gruppo, dichiarazione "sono lo sviluppatore", link UTM utm_medium=gruppo:
- Sos Sinistri Stradali (741 membri) — campaign sos-sinistri
- Gruppo Tutela Consumatori (6.876) — tutela-consumatori (in attesa di approvazione admin)
- Forza dei Consumatori (14.485) — forza-consumatori
- Consigli Legali e Diritti dei Consumatori (1.632) — consigli-legali
- Tutelandoci (1.283) — tutelandoci
- Consulenza legale GRATIS (5.469) — consulenza-legale
Esclusi: Associazione Consumatori Italiani (vieta pubblicità), gruppi di agenti/broker/preventivi, gruppi di studi che vendono consulenze. Rispondere ai commenti entro 24 h; niente ripubblicazioni negli stessi gruppi prima di 2-3 settimane.
