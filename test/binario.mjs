// Prove del programma compilato (ig-orders-mcp.exe o ig-orders-mcp), senza rete e senza credenziali vere.
// Le usa la pipeline di GitHub su ogni sistema prima di pubblicare una release; si possono lanciare anche a mano:
//   node test/binario.mjs <percorso del programma>
// Girano in una cartella utente finta (HOME/USERPROFILE temporanei): la configurazione vera non viene toccata.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const bin = resolve(process.argv[2] || '');
if (!existsSync(bin)) { console.error('Uso: node test/binario.mjs <percorso del programma compilato>'); process.exit(2); }
const { version } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
const home = mkdtempSync(join(tmpdir(), 'ig-orders-bin-'));
const env = { ...process.env, HOME: home, USERPROFILE: home };
const exeName = process.platform === 'win32' ? 'ig-orders-mcp.exe' : 'ig-orders-mcp';
let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log('ok  ' + name); };

const run = (args, input = '', extraEnv = {}) => new Promise(done => {
  const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...extraEnv } });
  let out = '', err = '';
  p.stdout.on('data', d => (out += d));
  p.stderr.on('data', d => (err += d));
  p.on('close', code => done({ code, out, err }));
  p.stdin.end(input);
});

await ok(`versione ${version}`, async () => {
  const r = await run(['--version']);
  assert.equal(r.out.trim(), version, r.out + r.err);
});

// Senza comandi e senza tastiera (stdin collegato a un'app, come fanno Claude e ChatGPT) deve fare il server MCP.
await ok('senza comandi, lanciato da un\'app: server MCP con 20 strumenti', async () => {
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ];
  const r = await new Promise(done => {
    const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = '';
    p.stdout.on('data', d => {
      out += d;
      if (out.split('\n').filter(Boolean).length >= 2) p.stdin.end();
    });
    p.on('close', () => done(out));
    for (const m of msgs) p.stdin.write(JSON.stringify(m) + '\n');
    setTimeout(() => p.kill(), 15000);
  });
  const byId = Object.fromEntries(r.trim().split('\n').map(l => JSON.parse(l)).map(m => [m.id, m]));
  assert.equal(byId[1].result.serverInfo.version, version);
  assert.equal(byId[2].result.tools.length, 20);
});

await ok('setup: credenziali salvate nella cartella utente, password non mostrata', async () => {
  const r = await run(['setup'], 'demo\nKEYBIN\nutente\nsegretissima\n\n\n');
  assert.equal(r.code, 0, r.out + r.err);
  const cfg = readFileSync(join(home, 'ig-orders', '.env'), 'utf8');
  assert.match(cfg, /IG_ENV=demo/);
  assert.match(cfg, /IG_API_KEY=KEYBIN/);
  assert.ok(!r.out.includes('segretissima'), 'la password non deve comparire');
});

await ok('claude: si copia in ig-orders/bin e collega Claude a quella copia', async () => {
  const claudeFile = join(home, 'claude_desktop_config.json');
  writeFileSync(claudeFile, JSON.stringify({ mcpServers: { altro: { command: 'x' } } }));
  const r = await run(['claude'], '', { IG_CLAUDE_CONFIG: claudeFile });
  assert.equal(r.code, 0, r.out + r.err);
  const installed = join(home, 'ig-orders', 'bin', exeName);
  assert.ok(existsSync(installed), 'manca la copia in ig-orders/bin');
  const d = JSON.parse(readFileSync(claudeFile, 'utf8'));
  assert.deepEqual(d.mcpServers['ig-orders'], { command: installed, args: [] });
  assert.deepEqual(d.mcpServers.altro, { command: 'x' });
  // La copia installata funziona da sola.
  const v = await new Promise(done => {
    const p = spawn(installed, ['--version'], { env });
    let out = '';
    p.stdout.on('data', x => (out += x));
    p.on('close', () => done(out.trim()));
  });
  assert.equal(v, version);
});

await ok('chatgpt: mostra il percorso del programma installato', async () => {
  const r = await run(['chatgpt']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes(join(home, 'ig-orders', 'bin', exeName)), r.out);
});

await ok('test senza configurazione: spiega come farla, con il comando del programma', async () => {
  const r = await run(['test', join(home, 'non-esiste.env')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /setup/);
  assert.ok(!r.out.includes('npx'), 'nel programma compilato non va suggerito npx');
});

console.log(`\n${passed} prove del programma compilato superate (${bin}).`);
