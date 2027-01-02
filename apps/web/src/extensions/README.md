# Estensioni di Appojournal

Ogni estensione è una cartella qui dentro e si registra in `index.ts`. Il resto
dell’app la conosce solo attraverso i punti di aggancio di `types.ts`:

- `barActions`: pulsanti nella barra in alto, e in **Altro** sul telefono;
- `noteMenuItems`: voci nel menu di una nota, nell’albero e negli elenchi.

Quando un’estensione ha bisogno di un punto nuovo, per esempio una pagina intera,
lo si aggiunge a `types.ts` insieme all’estensione che lo usa.

## Aggiungerne una

1. Creare `nome/index.ts` che esporta un oggetto `Extension`.
2. Caricare finestre e librerie con `import()`, così non appesantiscono l’avvio.
3. Aggiungerla all’elenco in `index.ts`.

Le estensioni si compilano con l’app. L’app non le scarica: possono leggere le
note decifrate, e la Content Security Policy blocca gli script di altri siti.
Le librerie usate devono avere una licenza compatibile con GPL-3.0-or-later.

## `ai-update` · Modifiche IA

Attiva nell’edizione HQ, con l’accesso al proprio account. Il proprietario condivide una
nota con una sola IA. L’IA la legge, propone un testo nuovo e il proprietario
confronta e approva. Usa Turndown e marked (Markdown) e diffblazer (confronto).

- La copia condivisa è leggibile dal server e scade dopo 7 giorni. Le proposte
  sono cifrate per il proprietario.
- Prima di ogni modifica il testo precedente entra nella cronologia della nota.
- Si condividono solo note che passano indenni da HTML a Markdown e ritorno. Le
  altre sono rifiutate. Le righe vuote e i collegamenti a un singolo paragrafo
  della nota non sono conservati.
