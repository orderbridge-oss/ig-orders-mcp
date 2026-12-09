#!/bin/sh
# ig-orders-mcp: installazione guidata per Mac (e Linux).
#
# Uso, nel Terminale:
#   curl -fsSL https://raw.githubusercontent.com/orderbridge-oss/ig-orders-mcp/main/install.sh | sh
#
# Fa, in ordine: installa Node.js se manca (Mac: installer ufficiale di nodejs.org, con controllo dell'impronta),
# lancia il setup delle credenziali, prova il collegamento, collega Claude Desktop (o mostra i valori per ChatGPT).
# Le credenziali le scrive solo l'utente, nel Terminale, dentro il setup: lo script non le legge e non le invia.
# I comandi singoli (npx -y ig-orders-mcp setup / test / claude) restano validi: lo script li lancia uno dopo l'altro.
#
# Con "curl | sh" lo script arriva dallo standard input: le risposte si leggono da /dev/tty, cioe' dalla tastiera.
# Tutto e' dentro main(), chiamata in fondo: se il download si interrompe a meta', non parte niente.

set -u
PKG=ig-orders-mcp@latest
NODE_LINE=24

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
ask() { printf '%s' "$1" > /dev/tty; read -r REPLY < /dev/tty; }
node_major() {
  command -v node > /dev/null 2>&1 || { echo 0; return; }
  m=$(node -v 2> /dev/null | sed -n 's/^v\([0-9][0-9]*\).*/\1/p')
  echo "${m:-0}"
}

install_node_mac() {
  say "Installo Node.js dal sito ufficiale nodejs.org."
  say "Il Mac ti chiedera' la sua password (quella con cui accedi al Mac): mentre la scrivi non compare niente, e' normale."
  base="https://nodejs.org/dist/latest-v$NODE_LINE.x"
  line=$(curl -fsSL "$base/SHASUMS256.txt" | grep '\.pkg$' | head -n 1)
  file=$(printf '%s' "$line" | awk '{print $2}')
  sum=$(printf '%s' "$line" | awk '{print $1}')
  if [ -z "$file" ]; then
    say "Non trovo l'installer di Node.js: scaricalo da https://nodejs.org (versione LTS), installalo e rilancia lo stesso comando."
    return 1
  fi
  tmp=$(mktemp -d)
  if ! curl -fsSL -o "$tmp/$file" "$base/$file"; then
    say "Download di Node.js non riuscito: controlla la connessione e rilancia lo stesso comando."
    rm -rf "$tmp"; return 1
  fi
  got=$(shasum -a 256 "$tmp/$file" | awk '{print $1}')
  if [ "$got" != "$sum" ]; then
    say "Il file scaricato non corrisponde a quello ufficiale di nodejs.org: mi fermo per sicurezza."
    rm -rf "$tmp"; return 1
  fi
  if ! sudo installer -pkg "$tmp/$file" -target / < /dev/tty; then
    say "Installazione di Node.js non riuscita."
    rm -rf "$tmp"; return 1
  fi
  rm -rf "$tmp"
  PATH="/usr/local/bin:$PATH"; export PATH
}

main() {
  say "Installazione di ig-orders-mcp: collega Claude o ChatGPT al tuo conto IG."
  say "Ti guido passo passo. Le tue credenziali restano solo su questo computer."

  # --- 1. Node.js ---------------------------------------------------------------------------
  step "1 di 4 - Node.js"
  if [ "$(node_major)" -ge 18 ]; then
    say "Node.js c'e' gia' (versione $(node_major))."
  elif [ "$(uname -s)" = Darwin ]; then
    install_node_mac || return 1
    if [ "$(node_major)" -lt 18 ]; then
      say "Node.js non risulta installato: chiudi e riapri il Terminale e rilancia lo stesso comando."
      return 1
    fi
    say "Node.js installato."
  else
    say "Node.js manca: installalo (versione 18 o superiore) con il gestore di pacchetti del tuo sistema e rilancia lo stesso comando."
    return 1
  fi
  NPX=$(command -v npx || echo /usr/local/bin/npx)

  # --- 2. Credenziali -----------------------------------------------------------------------
  step "2 di 4 - Credenziali IG"
  do_setup=1
  if [ -f "$HOME/ig-orders/.env" ]; then
    ask "Hai gia' una configurazione. Vuoi rifarla? (s = si', Invio = no) "
    case "$REPLY" in [sSyY]*) do_setup=1 ;; *) do_setup=0 ;; esac
  fi
  if [ "$do_setup" = 1 ]; then
    say "Prepara la chiave API di IG (ig.com > My IG > Impostazioni > API), lo USERNAME IG (non l'email) e la password."
    say "Scrivili qui sotto, nel Terminale: al posto della chiave e della password compaiono asterischi (per incollare: Cmd+V)."
    if ! "$NPX" -y "$PKG" setup < /dev/tty; then
      say "Configurazione non completata: rilancia lo stesso comando quando vuoi."
      return 1
    fi
  fi

  # --- 3. Prova -----------------------------------------------------------------------------
  step "3 di 4 - Prova del collegamento con IG"
  if ! "$NPX" -y "$PKG" test < /dev/tty; then
    say "La prova non e' riuscita: leggi il messaggio qui sopra."
    say "Se dice invalid-details, username o password sono sbagliati: rilancia il comando e rifai la configurazione UNA sola volta (dopo troppi tentativi IG blocca l'accesso)."
    return 1
  fi

  # --- 4. App -------------------------------------------------------------------------------
  step "4 di 4 - Collegamento all'app"
  app=""
  while :; do
    ask "Quale app usi? Scrivi 1 per Claude, 2 per ChatGPT, 3 per entrambe: "
    case "$REPLY" in 1|2|3) app=$REPLY; break ;; esac
  done
  if [ "$app" = 1 ] || [ "$app" = 3 ]; then
    "$NPX" -y "$PKG" claude < /dev/tty || say "Claude non e' stato collegato: leggi il messaggio qui sopra."
  fi
  if [ "$app" = 2 ] || [ "$app" = 3 ]; then
    say ""
    say "ChatGPT si collega a mano. Apri l'app desktop di ChatGPT > Impostazioni > Plugin > scheda MCP > Aggiungi > Aggiungi server MCP, e compila:"
    say "  Nome:                 ig-orders"
    say "  Tipo:                 STDIO"
    if [ "$(uname -s)" = Darwin ]; then
      say "  Comando da lanciare:  /bin/zsh"
      say "  Argomenti, una casella ciascuno:  -lc   poi   npx -y ig-orders-mcp   (questa seconda tutta in una casella, con gli spazi)"
    else
      say "  Comando da lanciare:  npx"
      say "  Argomenti, una casella ciascuno:  -y   ig-orders-mcp"
    fi
    say "  Variabili di ambiente e directory di lavoro: lasciale vuote. Poi premi Salva."
  fi

  step "Ultimo passo"
  say "Chiudi l'app DEL TUTTO (sul Mac: Cmd+Q), riaprila e in una chat nuova scrivi:"
  say "  Usa ig-orders e mostrami i miei conti IG. Se lo strumento ig-orders non c'e', fermati e dimmelo."
  say "Quando l'app chiede il permesso di usare uno strumento, scegli \"una volta\", mai \"sempre\"."
}

main "$@"
