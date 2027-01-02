# Edizione locale e casella delle bozze IA

L’edizione locale è un sito statico per qualunque hosting Apache. Le note restano
nel browser. Per ricevere testi da Claude, ChatGPT o Grok si affianca una casella
separata su Cloudflare (`deploy/bozze`), perché un’IA non può raggiungere un browser.

La casella conserva le bozze cifrate, apribili solo con la chiave del proprietario,
e il testo in chiaro delle sole note rese pubbliche. Le IA possono soltanto
lasciare bozze: non leggono il diario e non pubblicano.

## 1. Creare la casella

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/informaticaetica/appoknox/tree/master/deploy/bozze)

Alla voce `CODICE_ATTIVAZIONE` scegliere un codice di almeno 12 caratteri.
Serve una volta, per prendere possesso della casella. Con quel codice si può anche
ricominciare da capo, quindi va tenuto riservato.

## 2. Preparare il sito

```bash
npm ci --ignore-scripts
node scripts/bootstrap.mjs --scope=web
npm run build:web
node scripts/build-local.mjs /percorso/cartella-vuota https://indirizzo-della-casella
```

L’indirizzo entra nella Content Security Policy del file `.htaccess`. Senza
indirizzo il pulsante **Bozze IA** non compare. Prima di sostituire un sito già in
uso scaricare un backup dei quaderni e conservare le eventuali righe aggiunte da
cPanel al file `.htaccess`.

## 3. Collegare

1. In Appojournal aprire **Bozze IA**, scrivere il codice di attivazione e
   conservare la chiave della casella.
2. Premere **Collega un’IA** e seguire i passi mostrati.

Dopo ogni modifica al server eseguire `node scripts/build-mailbox.mjs` e, in
`servers/sync`, `node --test test/mailbox.test.mjs`.
