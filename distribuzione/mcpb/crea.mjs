// Crea l'estensione di Claude Desktop (pacchetto .mcpb): doppio clic, Claude chiede chiave API, username e
// password IG in una sua finestra e avvia il server con il Node che ha gia' dentro. Niente terminale, niente Node.
//
//   node distribuzione/mcpb/crea.mjs            prepara la cartella dist/mcpb (manifest + server)
//   node distribuzione/mcpb/crea.mjs --pack     ...e crea dist/ig-orders-mcp.mcpb con lo strumento ufficiale
//
// Versione e strumenti si prendono da package.json e da server.mjs: il manifest non va mai scritto a mano.
// Formato: https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const { toolList } = await import(pathToFileURL(join(root, 'server.mjs')).href);
const firstSentence = s => (s.match(/^.*?[.!?](\s|$)/)?.[0] || s).trim();

export const manifest = {
  manifest_version: '0.3',
  name: 'ig-orders',
  display_name: 'IG Orders',
  version: pkg.version,
  description: 'Consulta i tuoi conti IG e inserisci ordini da Claude, con le API ufficiali di IG.',
  long_description: [
    'Collega Claude al tuo conto IG: saldo, posizioni, ordini pendenti, storico, ricerca strumenti, watchlist,',
    'ordini a mercato e pendenti con stop e target. Ogni ordine viene mostrato e chiede la tua conferma prima di partire.',
    '',
    'Gira solo sul tuo computer e parla direttamente con IG: nessun server intermedio. Ogni operazione di scrittura',
    'viene annotata in `ig-orders/registro-operazioni.log` nella tua cartella utente.',
    '',
    'Software open source senza garanzie (MIT). Non collegato ne\' approvato da IG, non fornisce consulenza finanziaria.',
    'I CFD sono prodotti complessi e la maggior parte dei conti retail perde denaro: prova prima su un conto demo.',
  ].join('\n'),
  author: { name: 'orderbridge-oss', url: 'https://github.com/orderbridge-oss' },
  repository: { type: 'git', url: 'https://github.com/orderbridge-oss/ig-orders-mcp' },
  homepage: 'https://github.com/orderbridge-oss/ig-orders-mcp#readme',
  support: 'https://github.com/orderbridge-oss/ig-orders-mcp/issues',
  icon: 'icon.png',
  license: 'MIT',
  keywords: ['ig', 'trading', 'cfd', 'ordini', 'broker'],
  server: {
    type: 'node',
    entry_point: 'server.mjs',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/server.mjs'],
      env: {
        IG_ORDERS_DA_APP: '1',
        IG_API_KEY: '${user_config.api_key}',
        IG_IDENTIFIER: '${user_config.username}',
        IG_PASSWORD: '${user_config.password}',
        IG_LIVE: '${user_config.conto_reale}',
        IG_ALLOWED_ACCOUNTS: '${user_config.conti_permessi}',
        IG_MAX_SIZE: '${user_config.size_massima}',
      },
    },
  },
  tools: toolList().map(t => ({ name: t.name, description: firstSentence(t.description) })),
  user_config: {
    api_key: {
      type: 'string', title: 'Chiave API IG', sensitive: true, required: true,
      description: 'Si crea sul sito IG: Impostazioni > API. Una chiave per il conto demo, una diversa per il conto reale.',
    },
    username: {
      type: 'string', title: 'Username IG', required: true,
      description: 'Lo username con cui entri in IG, non l\'email.',
    },
    password: {
      type: 'string', title: 'Password IG', sensitive: true, required: true,
      description: 'La password del tuo accesso IG.',
    },
    conto_reale: {
      type: 'boolean', title: 'Conto reale (live)', default: false,
      description: 'Spento = conto demo. Accendilo solo se la chiave API e\' quella del conto reale.',
    },
    conti_permessi: {
      type: 'string', title: 'Conti su cui operare (facoltativo)', required: false,
      description: 'Codici dei conti IG su cui permettere ordini, separati da virgola. Vuoto = tutti.',
    },
    size_massima: {
      type: 'string', title: 'Size massima per ordine (facoltativo)', required: false,
      description: 'Esempio: 1. Vuoto = nessun limite.',
    },
  },
  compatibility: {
    platforms: ['darwin', 'win32'],
    runtimes: { node: pkg.engines?.node || '>=18' },
  },
};

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const out = join(root, 'dist', 'mcpb');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const f of ['server.mjs', 'LICENSE', 'README.md']) copyFileSync(join(root, f), join(out, f));
  copyFileSync(join(root, 'distribuzione', 'mcpb', 'icon.png'), join(out, 'icon.png'));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Cartella pronta: ${out} (versione ${pkg.version}, ${manifest.tools.length} strumenti)`);
  if (process.argv.includes('--pack')) {
    const file = join(root, 'dist', 'ig-orders-mcp.mcpb');
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    // Percorsi relativi: con shell (necessaria per npx.cmd su Windows) gli spazi nei percorsi spezzerebbero gli argomenti.
    execFileSync(npx, ['-y', '@anthropic-ai/mcpb@2', 'pack', 'dist/mcpb', 'dist/ig-orders-mcp.mcpb'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
    console.log(`Estensione creata: ${file}`);
  }
}
