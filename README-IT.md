# Sistema Ticketing Resi (Alimentare) — pronto all'uso

Questa soluzione è un'app **web per tablet** che permette a TC/SDV di aprire richieste di **reso**,
invia automaticamente una **email con PDF** del modulo a `web.cominetti@icloud.com`,
e fornisce un **pannello gestione resi** protetto per ristampa PDF, risposta ai richiedenti e cambio stato.

## Funzionalità principali
- Form reso con:
  - **Codice destinazione**, **Nome destinazione**
  - **Elenco prodotti** (prodotto, quantità, **unità di misura**, note riga)
  - **Motivazione del reso**
  - **Note libere**
  - **Upload foto** dei prodotti (incluse nel PDF)
  - **Contatto del richiedente** (nome + email) per eventuale risposta
- Invio **email ticket** con **PDF in allegato** al destinatario configurato (default: `web.cominetti@icloud.com`).
- **Pannello gestione resi** con accesso: **utente** `resilombardia` — **password** `RESI1234`
  - Elenco richieste con filtri e ricerca
  - Stati: **aperti traffico avvisato**, **in elaborazione**, **chiusi o merce rientrata**
  - **Ristampa PDF**
  - **Rispondi a TC/SDV** via email, con storico dei messaggi
  - **Chiudi ticket** quando il magazzino conferma rientro merce
- Database **SQLite** (file), nessuna dipendenza esterna
- Pronto per **Docker** oppure avvio locale

## Avvio rapido (senza Docker)
1. Installare [Node.js 18+](https://nodejs.org).
2. Scaricare/estrarre questa cartella.
3. Copiare `.env.example` in `.env` e compilare i parametri SMTP:
   ```
   cp .env.example .env
   ```
4. Installare le dipendenze:
   ```
   npm install
   ```
5. Avviare l'app:
   ```
   npm start
   ```
6. Aprire **http://localhost:3000** sul tablet/computer.
   - **Invio richiesta**: pulsante "Nuovo reso".
   - **Pannello gestione**: **http://localhost:3000/admin** (credenziali sopra).

> **Email/SMTP**: per spedire email con PDF è necessario un server SMTP.
> Impostare `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `FROM_EMAIL` in `.env`.
> In test si può usare Mailtrap; in produzione usare il vostro provider.

## Avvio con Docker
1. Copiare `.env.example` in `.env` e completare le variabili SMTP.
2. Avviare:
   ```
   docker compose up --build
   ```
3. L'app sarà su **http://localhost:3000** (con volumi per `data/`, `uploads/`, `pdfs/`).

## Credenziali pannello
- **Utente**: `resilombardia`
- **Password**: `RESI1234`

## Note
- Le foto caricate sono incluse nel PDF del ticket (ridimensionate automaticamente).
- I PDF vengono salvati in `./pdfs` (riapribili/ristampabili dal pannello).
- I dati sono in `./data/app.db` (SQLite).
