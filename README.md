# ig-orders-mcp

Collega ChatGPT (app desktop) al **tuo** conto IG tramite le API ufficiali di IG: consulti conti e strumenti, vedi il margine stimato, inserisci e chiudi ordini dalla chat. Ogni operazione che modifica il conto richiede la tua conferma.

Gira **solo sul tuo computer**: le credenziali restano in un file locale e non passano da nessun server di terzi, a parte IG.

> **Avvertenze.** Software open source fornito "così com'è", senza garanzie (licenza MIT). Non è collegato né approvato da IG. Non fornisce consulenza finanziaria: le decisioni di trading sono solo tue. I CFD sono prodotti complessi e la maggior parte dei conti retail perde denaro. Prova sempre prima su un conto **demo**.

## Cosa serve

- Windows o Mac con l'**app desktop di ChatGPT** (oppure di Claude)
- **Node.js** versione 18 o superiore: lo installa da solo l'installazione rapida; a mano da [nodejs.org](https://nodejs.org), versione "LTS".
- Un conto IG con la **chiave API**: su ig.com, My IG → Impostazioni → API. Si crea una chiave per il conto reale e una per il demo.

## Claude: estensione con un doppio clic

Per l'app desktop di **Claude** (Windows e Mac) è il modo più semplice: niente terminale e niente Node.js, perché Claude ha già quello che serve.

1. Dalla pagina delle [release](https://github.com/orderbridge-oss/ig-orders-mcp/releases/latest) scarica `ig-orders-mcp.mcpb`.
2. Doppio clic sul file: si apre Claude e chiede di installare l'estensione. Se non si apre, trascina il file sulla finestra di Claude (oppure Impostazioni → Estensioni).
3. Compila i campi: chiave API, username (non l'email) e password IG. Lascia spento "Conto reale" per il demo.
4. Apri una chat nuova e prova come al [passo 4](#4-riavvia-e-prova).

Chiave API e password le conserva Claude: non finiscono in nessun file. Per cambiarle: Impostazioni → Estensioni → IG Orders → Configura. Il registro delle operazioni va in `<cartella utente>/ig-orders/registro-operazioni.log`.

Se avevi già collegato Claude con il comando o con il programma già pronto, usa una sola delle due strade: con entrambe Claude vede gli strumenti due volte. L'estensione **non vale per ChatGPT**: per ChatGPT usa le strade qui sotto.

## Installazione rapida: un solo comando

Il comando installa Node.js se manca, ti fa inserire le credenziali, prova il collegamento e collega Claude (per ChatGPT ti mostra cosa scrivere nelle impostazioni).

**Windows:** apri **PowerShell** (Start → scrivi `PowerShell` → Invio): la riga deve cominciare con `PS`. Incolla con il clic destro e premi Invio:

```
irm https://raw.githubusercontent.com/orderbridge-oss/ig-orders-mcp/main/install.ps1 | iex
```

Va incollato in PowerShell, non nel Prompt dei comandi (`cmd`): lì risponde che `irm` non è riconosciuto.

**Mac:** apri l'app **Terminale** e incolla:

```
curl -fsSL https://raw.githubusercontent.com/orderbridge-oss/ig-orders-mcp/main/install.sh | sh
```

Sul Mac, se Node.js manca, ti viene chiesta la password del Mac per installarlo. Puoi leggere prima cosa fanno gli script: [install.ps1](install.ps1) e [install.sh](install.sh). Alla fine chiudi l'app del tutto, riaprila e prova come al [passo 4](#4-riavvia-e-prova).

Il comando si può rilanciare quando vuoi, per esempio per collegare l'altra app: se la configurazione c'è già, ti chiede se rifarla.

## Senza Node.js: programma già pronto

Dalla pagina delle [release](https://github.com/orderbridge-oss/ig-orders-mcp/releases/latest) scarica lo zip del tuo computer:

| Il tuo computer | File |
|---|---|
| Windows | `ig-orders-mcp-windows-x64.zip` |
| Mac con chip Apple (M1, M2, M3, M4…) | `ig-orders-mcp-mac-apple-silicon.zip` |
| Mac con processore Intel | `ig-orders-mcp-mac-intel.zip` |
| Linux | `ig-orders-mcp-linux-x64.tar.gz` |

Estrai lo zip e fai doppio clic su `ig-orders-mcp` (su Windows `ig-orders-mcp.exe`): parte la stessa installazione guidata, con credenziali, prova e collegamento all'app. Il programma si copia da solo in `<cartella utente>/ig-orders/bin` e le app lo avviano da lì; per aggiornarlo si scarica la versione nuova e si rifà il doppio clic.

Il programma non è firmato a pagamento: la prima volta Windows mostra "Windows ha protetto il PC" (Ulteriori informazioni → Esegui comunque) e il Mac lo blocca (Impostazioni di Sistema → Privacy e sicurezza → Apri comunque). Le istruzioni complete sono nel `LEGGIMI.txt` dentro lo zip. Ogni release è compilata e provata da GitHub su Windows, Mac e Linux ([pipeline](.github/workflows/release.yml)).

## Installazione passo passo

Gli stessi passi, uno alla volta. Valgono sempre, anche se hai usato l'installazione rapida. Se hai già Node.js, `npx -y ig-orders-mcp installa` li fa tutti in sequenza con le stesse domande.

### 1. Configura le credenziali

Apri il **Prompt dei comandi** (Windows: Start → scrivi `cmd` → Invio; Mac: app Terminale) e incolla:

```
npx -y ig-orders-mcp setup
```

Rispondi alle domande:
- **Ambiente:** `demo` oppure `live`
- **Chiave API** dell'ambiente scelto (al posto dei caratteri compaiono asterischi)
- **Username IG** (non l'email)
- **Password IG** (al posto delle lettere compaiono asterischi)
- **Conti su cui permettere ordini** (facoltativo, consigliato): per esempio `ABC12`
- **Size massima per ordine** (facoltativo, consigliato): per esempio `1`

Il file viene salvato in `<cartella utente>/ig-orders/.env`.

### 2. Prova il collegamento

```
npx -y ig-orders-mcp test
```

Deve comparire l'elenco dei tuoi conti. Se compare un errore, vedi [Problemi comuni](#problemi-comuni).

### 3. Collega ChatGPT

App desktop di ChatGPT → **Impostazioni → Plugin → scheda MCP → Aggiungi → Aggiungi server MCP**:

| Campo | Windows | Mac |
|---|---|---|
| Nome | `ig-orders` | `ig-orders` |
| Tipo | STDIO | STDIO |
| Comando da lanciare | `cmd` | `npx` |
| Argomenti (una casella ciascuno) | `/c` · `npx` · `-y` · `ig-orders-mcp` | `-y` · `ig-orders-mcp` |

Lascia vuoti variabili di ambiente e directory di lavoro, e premi **Salva**.

### 4. Riavvia e prova

Chiudi l'app ChatGPT **del tutto** (anche dall'icona vicino all'orologio), riaprila e in una **chat nuova** scrivi:

```
Usa ig-orders e mostrami i miei conti IG
```

### In alternativa: Claude Desktop

Se usi l'**app desktop di Claude** invece di ChatGPT, dopo i passi 1 e 2 basta un comando:

```
npx -y ig-orders-mcp claude
```

Aggiunge `ig-orders` alla configurazione di Claude senza toccare gli altri server e salva una copia del file precedente. Poi chiudi Claude **del tutto**, riaprilo e scrivi la stessa frase di prova. Se il comando dice che non trova la configurazione: in Claude apri **Impostazioni → Sviluppatore → Modifica configurazione**, chiudi Claude e rilancia il comando.

## Cosa può fare

| Strumento | Tipo | Cosa fa |
|---|---|---|
| `ig_conti` | lettura | Conti, saldo, fondi disponibili, demo o live |
| `ig_cerca_strumento` | lettura | Cerca uno strumento per nome e trova il codice (epic) |
| `ig_dettagli_strumento` | lettura | Prezzi, size minima, stop minimo, margine stimato, orari, disponibilità di stop garantito e trailing stop |
| `ig_calcola_size` | lettura | Calcola la size per perdere al massimo un certo importo se scatta lo stop |
| `ig_posizioni` | lettura | Posizioni aperte, con guadagno o perdita in corso stimati e totale |
| `ig_ordini_pendenti` | lettura | Ordini limite e stop in attesa |
| `ig_storico` | lettura | Operazioni chiuse degli ultimi giorni (fino a 90) con risultato e totali; a richiesta anche depositi, prelievi e costi |
| `ig_attivita` | lettura | Cronologia di cosa è successo: aperture, chiusure, stop scattati, modifiche, rifiuti (fino a 30 giorni) |
| `ig_sentiment` | lettura | Percentuale di clienti IG comprati e venduti su uno strumento |
| `ig_prezzi_storici` | lettura | Candele storiche (da 5 minuti a mensili), fino a 200 |
| `ig_watchlist` | lettura | Le tue watchlist e quelle di IG per categoria (indici, forex, materie prime, azioni, cripto), con i prezzi |
| `ig_ordine_mercato` | scrittura | Apre una posizione a mercato, con stop e target in punti o come prezzo, stop garantito o trailing stop |
| `ig_ordine_pendente` | scrittura | Inserisce un ordine LIMIT o STOP, valido fino a cancellazione o fino a una scadenza |
| `ig_modifica_ordine` | scrittura | Cambia livello, stop, target, scadenza o stop garantito di **un** ordine pendente |
| `ig_modifica_posizione` | scrittura | Inserisce, cambia o toglie stop loss, take profit e trailing stop di **una** posizione aperta |
| `ig_chiudi_posizione` | scrittura | Chiude **una** posizione, per intero o in parte |
| `ig_chiudi_tutte_posizioni` | scrittura | Chiude tutte le posizioni di **un** conto, in due passaggi: prima l'elenco e un codice valido 2 minuti, poi la chiusura solo con quel codice |
| `ig_cancella_ordine` | scrittura | Cancella **un** ordine pendente |
| `ig_cancella_tutti_ordini` | scrittura | Cancella tutti gli ordini pendenti di **un** conto, con gli stessi due passaggi |
| `ig_modifica_watchlist` | scrittura | Crea o cancella una watchlist, aggiunge o toglie strumenti |

Non esistono comandi per chiamate libere all'API. IG limita i prezzi storici a circa 10.000 dati a settimana per chiave API. Guadagni in corso, margine e size calcolata sono **stime** dalle regole IG dello strumento.

Il **trailing stop** funziona solo se è attivo nelle preferenze del tuo conto IG (piattaforma IG → Impostazioni). Se è spento, IG rifiuta l'ordine.

### Limiti di richieste di IG

IG concede circa **30 richieste al minuto** per conto per tutto ciò che non è un ordine (ricerche, dettagli, watchlist), circa **100 al minuto** per gli ordini e circa **10.000 dati storici a settimana**. Il server:

- ricorda per qualche secondo conti, regole degli strumenti e ricerche, per non chiederli due volte;
- vicino al limite aspetta qualche secondo invece di farsi bloccare, e se l'attesa sarebbe troppo lunga si ferma dicendo dopo quanti secondi riprovare;
- se IG blocca una lettura, riprova da solo una volta; un ordine non lo ripete mai;
- accetta più ricerche (`queries`) e più titoli per watchlist (`epics`) in una sola chiamata.

Per una watchlist con molti titoli conviene crearla direttamente con tutti gli epic: è una sola richiesta a IG. Nel nome delle watchlist IG accetta solo lettere, numeri e spazi.

Esempio:

```
Usa ig-orders. Cerca US 500, mostrami prezzi, size minima e margine per size 0.1 sul conto ABC12.
Poi prepara un ordine a mercato BUY size 0.1 con stop a 20 punti e target a 40 punti.
```

ChatGPT ti mostra il riepilogo e ti chiede conferma prima di inviare.

Per mettere o spostare stop e target su una posizione già aperta:

```
Usa ig-orders. Sulla mia posizione US 500 del conto ABC12 metti lo stop a 7300 e il target a 7450.
```

Per i risultati:

```
Usa ig-orders e mostrami le operazioni chiuse degli ultimi 30 giorni sul conto ABC12, con il totale.
```

Per scegliere la size in base al rischio:

```
Usa ig-orders. Voglio rischiare al massimo 50 euro su EUR/USD con uno stop a 20 punti sul conto ABC12: che size uso?
```

## Sicurezza

- **Conferma sempre tu.** Approva le operazioni "una volta", mai "sempre".
- **Limita i conti e la size** con le due domande facoltative del setup. Il server rifiuta ordini su altri conti o di size maggiore.
- **Il margine è una stima** calcolata dalle regole IG dello strumento: controlla sempre anche sulla piattaforma IG.
- **Registro delle operazioni.** Ogni richiesta di ordine, chiusura o cancellazione, anche quelle rifiutate, viene scritta con data, ora ed esito nel file `registro-operazioni.log`, nella stessa cartella del `.env`. Le credenziali non ci finiscono mai. Se un'operazione arriva a IG ma l'esito non torna indietro, il registro e la chat lo dicono con il riferimento IG: controlla le posizioni prima di riprovare.
- Con il comando o il programma già pronto le credenziali sono salvate **in chiaro** nel file `.env`, sul tuo computer: non condividerlo. Con l'estensione di Claude le conserva Claude.
- Il server non usa mai il browser: se un'operazione fallisce, ChatGPT riporta l'errore e si ferma.

## Problemi comuni

| Errore | Causa | Soluzione |
|---|---|---|
| `File di configurazione non trovato` | Setup non eseguito | `npx -y ig-orders-mcp setup` |
| `error.security.invalid-details` | Username o password sbagliati per quell'ambiente | Rifai il setup con lo **username** (non l'email) |
| `error.security.api-key-invalid` | Chiave del demo usata sul live, o viceversa | Usa la chiave dell'ambiente scelto |
| `error.security.api-key-disabled` | Chiave disattivata o cancellata su IG | Attivala o creane una nuova, poi rifai il setup |
| `client-inactive-must-reapply` | IG considera inattivo il profilo | Contatta IG |
| `client-suspended` | Troppi login falliti | Attendi o contatta IG, poi correggi le credenziali |
| `INSUFFICIENT_FUNDS` | Margine insufficiente sul conto | Riduci la size o aggiungi fondi |
| ChatGPT non vede strumenti nuovi | Conversazione vecchia | Riavvia l'app e apri una **chat nuova** |

## Avanzato: file di configurazione in un'altra cartella

Il percorso si indica come ultimo argomento, senza trattini:

```
npx -y ig-orders-mcp setup C:\percorso\ig.env
npx -y ig-orders-mcp test C:\percorso\ig.env
```

In ChatGPT aggiungi agli argomenti `serve` e il percorso: `/c` · `npx` · `-y` · `ig-orders-mcp` · `serve` · `C:\percorso\ig.env`.

## Aggiornamenti

Con `npx -y` l'app scarica l'ultima versione quando riavvii ChatGPT. L'estensione di Claude e il programma già pronto si aggiornano scaricando il file nuovo dalle [release](https://github.com/orderbridge-oss/ig-orders-mcp/releases/latest) e rifacendo il doppio clic. Dopo un aggiornamento apri una **chat nuova**.

## Licenza

MIT. Vedi [LICENSE](LICENSE).
