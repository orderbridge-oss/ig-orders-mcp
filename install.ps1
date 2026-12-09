# ig-orders-mcp: installazione guidata per Windows.
#
# Uso, dentro PowerShell (Start > PowerShell, la riga comincia con PS):
#   irm https://raw.githubusercontent.com/orderbridge-oss/ig-orders-mcp/main/install.ps1 | iex
#
# NON darlo come "powershell -ExecutionPolicy Bypass -c ..." da lanciare nel Prompt dei comandi: Microsoft Defender
# blocca quella riga di avvio come Trojan:Win32/Commando.B!ml (schema "scarica ed esegui"), verificato il 2026-12-09.
# Incollato dentro PowerShell la riga di avvio resta pulita e Defender controlla solo il contenuto dello script.
#
# Fa, in ordine: installa Node.js se manca, lancia il setup delle credenziali, prova il collegamento,
# collega Claude Desktop (o mostra i valori da inserire in ChatGPT).
# Le credenziali le scrive solo l'utente, in questa finestra, dentro il setup: lo script non le legge e non le invia.
# I comandi singoli (npx -y ig-orders-mcp setup / test / claude) restano validi: lo script li lancia uno dopo l'altro.
#
# Tutto e' dentro un blocco & { }: con "irm | iex" un "exit" chiuderebbe la finestra dell'utente, "return" no.
# Solo caratteri ASCII: PowerShell 5.1 legge male le lettere accentate negli script scaricati.

& {
  $ErrorActionPreference = 'Stop'
  $pkg = 'ig-orders-mcp@latest'

  function Say([string]$t, [string]$c = 'White') { Write-Host $t -ForegroundColor $c }
  function Step([string]$t) { Write-Host ''; Write-Host "== $t" -ForegroundColor Cyan }
  function Get-NodeMajor {
    try { $v = & node -v 2>$null; if ("$v" -match '^v(\d+)') { return [int]$Matches[1] } } catch {}
    return 0
  }

  Say 'Installazione di ig-orders-mcp: collega Claude o ChatGPT al tuo conto IG.' 'Green'
  Say 'Ti guido passo passo. Le tue credenziali restano solo su questo computer.'

  # --- 1. Node.js -------------------------------------------------------------------------
  Step '1 di 4 - Node.js'
  $major = Get-NodeMajor
  if ($major -ge 18) {
    Say "Node.js c'e' gia' (versione $major)."
  } else {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
      Say "Node.js manca e su questo PC non c'e' winget per installarlo da solo." 'Yellow'
      Say "Scarica la versione LTS da https://nodejs.org, installala, chiudi e riapri questa finestra e rilancia lo stesso comando." 'Yellow'
      return
    }
    Say "Installo Node.js. Se Windows chiede conferma, rispondi Si'."
    & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    # La finestra non vede ancora il nuovo PATH: lo si rilegge, e in ultima istanza si usa la cartella standard.
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    if ((Get-NodeMajor) -lt 18 -and (Test-Path "$env:ProgramFiles\nodejs\node.exe")) { $env:Path = "$env:ProgramFiles\nodejs;$env:Path" }
    if ((Get-NodeMajor) -lt 18) {
      Say "Node.js non risulta installato. Chiudi e riapri questa finestra e rilancia lo stesso comando." 'Yellow'
      return
    }
    Say 'Node.js installato.'
  }
  $npx = (Get-Command npx.cmd -ErrorAction SilentlyContinue).Source
  if (-not $npx) { $npx = 'npx.cmd' }

  # --- 2. Credenziali ---------------------------------------------------------------------
  Step '2 di 4 - Credenziali IG'
  $cfg = Join-Path $HOME 'ig-orders\.env'
  $doSetup = $true
  if (Test-Path $cfg) {
    $a = Read-Host "Hai gia' una configurazione. Vuoi rifarla? (s = si', Invio = no)"
    $doSetup = "$a" -match '^[sSyY]'
  }
  if ($doSetup) {
    Say "Prepara la chiave API di IG (ig.com > My IG > Impostazioni > API), lo USERNAME IG (non l'email) e la password."
    Say "Scrivili qui sotto, in questa finestra: al posto della chiave e della password compaiono asterischi."
    & $npx -y $pkg setup
    if ($LASTEXITCODE -ne 0) { Say 'Configurazione non completata: rilancia lo stesso comando quando vuoi.' 'Yellow'; return }
  }

  # --- 3. Prova ---------------------------------------------------------------------------
  Step '3 di 4 - Prova del collegamento con IG'
  & $npx -y $pkg test
  if ($LASTEXITCODE -ne 0) {
    Say 'La prova non e'' riuscita: leggi il messaggio qui sopra.' 'Yellow'
    Say 'Se dice invalid-details, username o password sono sbagliati: rilancia il comando e rifai la configurazione UNA sola volta (dopo troppi tentativi IG blocca l''accesso).' 'Yellow'
    return
  }

  # --- 4. App -----------------------------------------------------------------------------
  Step '4 di 4 - Collegamento all''app'
  $app = ''
  while (@('1', '2', '3') -notcontains "$app") { $app = Read-Host 'Quale app usi? Scrivi 1 per Claude, 2 per ChatGPT, 3 per entrambe' }
  if (@('1', '3') -contains $app) {
    & $npx -y $pkg claude
    if ($LASTEXITCODE -ne 0) { Say 'Claude non e'' stato collegato: leggi il messaggio qui sopra.' 'Yellow' }
  }
  if (@('2', '3') -contains $app) {
    Say ''
    Say 'ChatGPT si collega a mano. Apri l''app desktop di ChatGPT > Impostazioni > Plugin > scheda MCP > Aggiungi > Aggiungi server MCP, e compila:'
    Say '  Nome:                 ig-orders'
    Say '  Tipo:                 STDIO'
    Say '  Comando da lanciare:  cmd'
    Say '  Argomenti, una casella ciascuno:  /c   npx   -y   ig-orders-mcp'
    Say '  Variabili di ambiente e directory di lavoro: lasciale vuote. Poi premi Salva.'
  }

  Step 'Ultimo passo'
  Say 'Chiudi l''app DEL TUTTO (clic destro sulla sua icona vicino all''orologio > Esci), riaprila e in una chat nuova scrivi:'
  Say '  Usa ig-orders e mostrami i miei conti IG. Se lo strumento ig-orders non c''e'', fermati e dimmelo.' 'Green'
  Say 'Quando l''app chiede il permesso di usare uno strumento, scegli "una volta", mai "sempre".'
}
