Collega Claude o ChatGPT (app desktop) al tuo conto IG. Programma già pronto: **non serve installare Node.js**.

### Usi Claude? Scarica l'estensione

`ig-orders-mcp.mcpb`: doppio clic, Claude chiede chiave API, username e password IG e hai finito. Vale per Claude su Windows e Mac, **non per ChatGPT**.

### Per ChatGPT (o per Claude senza estensione): quale file scaricare

| Il tuo computer | File |
|---|---|
| Windows | `ig-orders-mcp-windows-x64.zip` |
| Mac con chip Apple (M1, M2, M3, M4…) | `ig-orders-mcp-mac-apple-silicon.zip` |
| Mac con processore Intel | `ig-orders-mcp-mac-intel.zip` |
| Linux | `ig-orders-mcp-linux-x64.tar.gz` |

Sul Mac il tipo di processore si vede da Menu Mela → Informazioni su questo Mac.

Se il file per il tuo Mac non è ancora nell'elenco qui sotto, installa con un solo comando dal Terminale: `curl -fsSL https://raw.githubusercontent.com/orderbridge-oss/ig-orders-mcp/main/install.sh | sh` (oppure segui il [README](https://github.com/orderbridge-oss/ig-orders-mcp#readme)).

### Come si installa

1. Estrai lo zip.
2. Doppio clic su `ig-orders-mcp` (su Windows `ig-orders-mcp.exe`).
3. Rispondi alle domande: chiave API, username e password IG, poi l'app da collegare.
4. Chiudi l'app del tutto e riaprila.

Dentro ogni zip c'è `LEGGIMI.txt` con i passi completi, compreso cosa fare se Windows o il Mac mostrano un avviso: il programma è open source ma non è firmato a pagamento.

`SHA256SUMS.txt` contiene le impronte dei file, per chi vuole verificare il download.

In alternativa si può installare con Node.js (`npx -y ig-orders-mcp`) o con un solo comando: vedi il [README](https://github.com/orderbridge-oss/ig-orders-mcp#readme).

Software open source fornito "così com'è", senza garanzie (licenza MIT). Non è collegato né approvato da IG e non fornisce consulenza finanziaria. I CFD sono prodotti complessi e la maggior parte dei conti retail perde denaro: prova sempre prima su un conto demo.
