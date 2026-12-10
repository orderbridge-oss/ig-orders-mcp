#!/usr/bin/env node
// ig-orders-mcp: server MCP locale (STDIO) per operare sul proprio conto IG da un client MCP
// (pensato per l'app desktop di ChatGPT). Nessuna dipendenza: parla MCP (JSON-RPC, un messaggio
// per riga) e chiama l'API REST di IG con fetch (login v3, ricerca epic, margine stimato, ordini).
//
// Uso:
//   ig-orders-mcp                   da una finestra dei comandi (o con doppio clic sul programma compilato):
//                                   installazione guidata; lanciato da Claude/ChatGPT: server MCP
//   ig-orders-mcp installa [file]   installazione guidata: credenziali, prova, collegamento all'app
//   ig-orders-mcp serve [file]      avvia il server MCP (lo lancia il client, non l'utente)
//   ig-orders-mcp setup [file]      configurazione guidata: chiede le credenziali e salva il file
//   ig-orders-mcp test [file]       prova il collegamento a IG e mostra i conti
//   ig-orders-mcp claude [file]     aggiunge il server alla configurazione di Claude Desktop
//   ig-orders-mcp chatgpt [file]    mostra i valori da inserire nelle impostazioni di ChatGPT
// [file] = percorso del file di configurazione (default: <cartella utente>/ig-orders/.env).
// Lo stesso file gira con Node (npx) oppure compilato in un unico eseguibile con Bun (Releases di GitHub):
// in quel caso la build definisce IG_BUILD e i comandi da mostrare all'utente usano il percorso del programma.
// Il percorso e' un argomento senza trattini perche' npm/npx intercetta le opzioni --qualcosa
// come proprie; --file e --config restano accettati quando si lancia il file con node.
//
// Le credenziali stanno in un file perche' alcuni client (l'app ChatGPT) non passano le variabili
// d'ambiente ai server MCP. Eccezione: installato come estensione di Claude (pacchetto .mcpb) le credenziali
// le tiene Claude e arrivano come variabili d'ambiente, con IG_ORDERS_DA_APP=1 (vedi configDaApp).
// In modalita' server stdout e' riservato al protocollo: i log vanno su stderr.

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, realpathSync, readdirSync, copyFileSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface, cursorTo, clearLine } from 'node:readline';
import { randomInt } from 'node:crypto';

const VERSION = '0.5.0';
export const DEFAULT_CONFIG = join(homedir(), 'ig-orders', '.env');
const COMMANDS = ['serve', 'installa', 'setup', 'test', 'claude', 'chatgpt'];
// Programma compilato (bun build --compile --define IG_BUILD=...): niente npx, si usa il percorso dell'eseguibile.
/* global IG_BUILD */
export const COMPILED = typeof IG_BUILD !== 'undefined';
// Il comando da mostrare all'utente per rifare un passo, nella forma giusta per come e' stato installato.
export function selfCmd(sub, file = DEFAULT_CONFIG, compiled = COMPILED, exe = process.execPath) {
  const base = compiled ? `"${exe}"` : 'npx -y ig-orders-mcp';
  return `${base} ${sub}${file && file !== DEFAULT_CONFIG ? ` "${file}"` : ''}`;
}
export function parseArgs(argv) {
  const rest = argv.slice(2);
  let command = '', file = null, unknown = null;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--file' || a === '--config') { file = rest[++i] ?? null; continue; }
    if (a === '--version') { command = command || 'version'; continue; }
    if (a.startsWith('--')) continue;
    if (!command && COMMANDS.includes(a)) { command = a; continue; }
    if (command && !file) { file = a; continue; }
    unknown = unknown || a;
  }
  // explicit: false se non e' stato indicato nessun comando (allora decide chi ci ha lanciato: persona o app).
  return { command: command || 'serve', explicit: !!command, file: file || DEFAULT_CONFIG, unknown };
}
const configPath = argv => parseArgs(argv).file;

const log = (...a) => process.stderr.write('[ig-mcp] ' + a.join(' ') + '\n');
const round = n => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// Configurazione
// ---------------------------------------------------------------------------
export function loadConfig(argv = process.argv, procEnv = process.env, home = homedir()) {
  if (procEnv.IG_ORDERS_DA_APP === '1') return configDaApp(procEnv, home);
  const path = configPath(argv);
  let text;
  try { text = readFileSync(path, 'utf8'); } catch {
    return { error: `File di configurazione non trovato: ${path}. Crealo con: ${selfCmd('setup', path)}`, missing: true };
  }
  const kv = {};
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) kv[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  // Ambiente esplicito: IG_ENV=demo|live, oppure IG_DEMO=true|false. Nessun valore predefinito nascosto.
  let env = (kv.IG_ENV || '').toLowerCase();
  if (!env && kv.IG_DEMO) env = { true: 'demo', false: 'live' }[kv.IG_DEMO.toLowerCase()] || '';
  const missing = ['IG_API_KEY', 'IG_IDENTIFIER', 'IG_PASSWORD'].filter(k => !kv[k]);
  if (!['demo', 'live'].includes(env)) missing.push('IG_ENV (demo o live)');
  if (missing.length) return { error: `Nel file ${path} mancano: ${missing.join(', ')}` };
  return {
    path, env,
    apiKey: kv.IG_API_KEY, identifier: kv.IG_IDENTIFIER, password: kv.IG_PASSWORD,
    base: env === 'live' ? 'https://api.ig.com/gateway/deal' : 'https://demo-api.ig.com/gateway/deal',
    // Facoltativi: conti su cui si puo' operare e size massima per ordine.
    allowed: (kv.IG_ALLOWED_ACCOUNTS || '').split(',').map(s => s.trim()).filter(Boolean),
    maxSize: kv.IG_MAX_SIZE ? Number(kv.IG_MAX_SIZE.replace(',', '.')) : null,
  };
}

// Estensione di Claude (.mcpb): i valori li inserisce il cliente nella finestra dell'estensione e Claude li passa
// come variabili d'ambiente (vedi manifest.json). Un campo facoltativo lasciato vuoto puo' arrivare vuoto o come
// segnaposto non sostituito (${user_config.x}): in entrambi i casi vale come non impostato.
// Il registro va nella cartella ig-orders della cartella utente, come per chi usa il file .env.
export const APP_HINT = 'In Claude: Impostazioni > Estensioni > ig-orders > Configura';
export function configDaApp(env, home = homedir()) {
  const v = k => { const s = String(env[k] ?? '').trim(); return /^\$\{.*\}$/.test(s) ? '' : s; };
  const missing = [['IG_API_KEY', 'chiave API'], ['IG_IDENTIFIER', 'username'], ['IG_PASSWORD', 'password']]
    .filter(([k]) => !v(k)).map(([, n]) => n);
  if (missing.length) return { error: `Nelle impostazioni dell'estensione mancano: ${missing.join(', ')}. ${APP_HINT}.`, missing: true };
  const ambiente = v('IG_LIVE').toLowerCase() === 'true' ? 'live' : 'demo';
  const max = Number(v('IG_MAX_SIZE').replace(',', '.'));
  return {
    path: null, dir: join(home, 'ig-orders'), app: true, env: ambiente,
    apiKey: v('IG_API_KEY'), identifier: v('IG_IDENTIFIER'), password: v('IG_PASSWORD'),
    base: ambiente === 'live' ? 'https://api.ig.com/gateway/deal' : 'https://demo-api.ig.com/gateway/deal',
    allowed: v('IG_ALLOWED_ACCOUNTS').split(',').map(s => s.trim()).filter(Boolean),
    maxSize: max > 0 ? max : null,
  };
}

let cfg = { error: 'Configurazione non caricata.' };

// ---------------------------------------------------------------------------
// Client IG (sessione v3: access token + refresh token, IG-ACCOUNT-ID per conto)
// ---------------------------------------------------------------------------
const session = { access: null, refresh: null, exp: 0, accountId: null };

// Limiti IG per chiave API e conto: circa 30 richieste al minuto per tutto cio' che non e' un ordine
// (ricerche, dettagli, watchlist, storico), circa 100 al minuto per gli ordini. Si sta un po' sotto e,
// vicino al limite, si aspetta invece di farsi bloccare. Se l'attesa sarebbe troppo lunga per una
// chiamata dell'app, ci si ferma con un messaggio chiaro. I valori si cambiano solo nelle prove.
export const tuning = { nonTrading: 25, trading: 90, windowMs: 60000, maxWaitMs: 25000, retryMs: 15000, cache: true };
const sent = { nonTrading: [], trading: [] };
const blockedUntil = { nonTrading: 0, trading: 0 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isTrading = (method, path) => method !== 'GET' && /^\/(positions|workingorders)\/otc/.test(path);

async function rateGate(kind) {
  const q = sent[kind];
  for (;;) {
    const now = Date.now();
    while (q.length && q[0] <= now - tuning.windowMs) q.shift();
    if (now >= blockedUntil[kind] && q.length < tuning[kind]) { q.push(now); return; }
    const wait = Math.max(blockedUntil[kind] - now, q.length >= tuning[kind] ? q[0] + tuning.windowMs - now : 0);
    if (wait > tuning.maxWaitMs) {
      throw Object.assign(new Error(`Troppe richieste a IG nell'ultimo minuto: mi fermo per non farti bloccare da IG. Riprova tra circa ${Math.ceil(wait / 1000)} secondi.`), { localLimit: true });
    }
    await sleep(wait + 50);
  }
}

// Dopo un blocco confermato di IG si sta fermi per un minuto, cosi' le richieste successive non peggiorano le cose.
const block = kind => { blockedUntil[kind] = Date.now() + tuning.windowMs; };

// Memoria breve per i dati che non cambiano da un secondo all'altro (conti, regole degli strumenti, ricerche).
const cache = new Map();
function cached(key, ttlMs, fn) {
  if (!tuning.cache) return fn();
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.p;
  const p = fn();
  cache.set(key, { exp: Date.now() + ttlMs, p });
  p.catch(() => cache.delete(key)); // un errore non resta in memoria
  return p;
}
const forget = prefix => { for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k); };

const ALLOWANCE = /^error\.public-api\.exceeded-(account|api-key)-allowance$/;

async function igRaw(method, path, { version = '1', body, auth = true, accountId, extraHeaders } = {}) {
  await rateGate(isTrading(method, path) || extraHeaders?._method ? 'trading' : 'nonTrading');
  const headers = {
    'Content-Type': 'application/json; charset=UTF-8',
    Accept: 'application/json; charset=UTF-8',
    'X-IG-API-KEY': cfg.apiKey,
    Version: version,
    ...extraHeaders,
  };
  if (auth) {
    headers.Authorization = 'Bearer ' + session.access;
    headers['IG-ACCOUNT-ID'] = accountId || session.accountId;
  }
  const res = await fetch(cfg.base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) throw Object.assign(new Error(json.errorCode || `HTTP ${res.status}`), { status: res.status });
  return json;
}

function takeTokens(o) {
  session.access = o.access_token;
  session.refresh = o.refresh_token;
  session.exp = Date.now() + (Number(o.expires_in) || 60) * 1000;
}

async function login() {
  const r = await igRaw('POST', '/session', {
    version: '3', auth: false,
    body: { identifier: cfg.identifier, password: cfg.password },
  });
  takeTokens(r.oauthToken);
  session.accountId = r.accountId;
  log(`login ${cfg.env} riuscito, conto predefinito ${r.accountId}`);
}

async function ensureSession() {
  if (session.access && Date.now() < session.exp - 10000) return;
  if (session.refresh) {
    try {
      takeTokens(await igRaw('POST', '/session/refresh-token', { auth: false, body: { refresh_token: session.refresh } }));
      return;
    } catch (e) { log('rinnovo token fallito, nuovo login: ' + e.message); }
  }
  await login();
}

async function ig(method, path, opts = {}) {
  await ensureSession();
  try { return await igRaw(method, path, opts); }
  catch (e) {
    if (ALLOWANCE.test(e.message)) {
      // Le letture riprovano una volta dopo una pausa; le scritture mai, per non rischiare doppioni.
      if (method !== 'GET') { block('nonTrading'); throw e; }
      log('limite IG raggiunto, nuovo tentativo tra ' + tuning.retryMs / 1000 + ' secondi');
      await sleep(tuning.retryMs);
      try { return await igRaw(method, path, opts); }
      catch (e2) { if (ALLOWANCE.test(e2.message)) block('nonTrading'); throw e2; }
    }
    if (e.status !== 401) throw e;
    session.access = session.refresh = null; // token rifiutato: un solo nuovo tentativo con login pulito
    await login();
    return igRaw(method, path, opts);
  }
}

// ---------------------------------------------------------------------------
// Logica di dominio
// ---------------------------------------------------------------------------
// fresh = saldo aggiornato (ig_conti); per controllare il conto basta la copia di un minuto fa.
async function getAccounts(fresh = false) {
  if (fresh) forget('accounts');
  const { accounts } = await cached('accounts', 60000, () => ig('GET', '/accounts'));
  return accounts || [];
}

async function resolveAccount(accountId) {
  if (!accountId) throw new Error('Indica il conto su cui operare (accountId). Usa ig_conti per vederli.');
  const accounts = await getAccounts();
  const acc = accounts.find(a => a.accountId === accountId);
  if (!acc) throw new Error(`Il conto ${accountId} non risulta tra i tuoi conti (${accounts.map(a => a.accountId).join(', ')}).`);
  if (cfg.allowed.length && !cfg.allowed.includes(accountId)) {
    throw new Error(`Il conto ${accountId} non e' tra quelli autorizzati nel file di configurazione (${cfg.allowed.join(', ')}).`);
  }
  return acc;
}

// Regole e prezzi di uno strumento: 10 secondi di memoria bastano a non rileggerli dentro la stessa operazione.
const getMarket = (epic, accountId) => cached('market:' + epic, 10000, () => ig('GET', '/markets/' + encodeURIComponent(epic), { version: '3', accountId }));
const instrumentCurrency = m => { const c = m.instrument?.currencies || []; return c.find(x => x.isDefault) || c[0] || null; };

// IG restituisce "3.33" per la leva 30:1, che vale 1/30 esatto: senza correzione il margine esce 333,0 invece di 333,33.
const pct = p => (Math.abs(p - 3.33) < 0.005 ? 100 / 30 : Number(p));

// Margine stimato (IG non ha un'anteprima ufficiale). Verificato sul ticket IG: EUR/USD 0,1 contratti -> 333,33 EUR.
// Valore = size x contractSize x prezzo (prezzi gia' in valuta reale); margine a scaglioni (in contratti) o marginFactor;
// conversione nella valuta del conto con baseExchangeRate (1 valuta del conto = N valuta strumento).
export function estimateMargin(m, size, price, acc) {
  const ins = m.instrument || {};
  const contract = Number(String(ins.contractSize || 1).replace(',', '.')) || 1;
  const notional = size * contract * price;
  const bands = (ins.marginDepositBands || []).slice().sort((a, b) => a.min - b.min);
  let margin;
  if (bands.length) {
    margin = 0;
    for (const b of bands) {
      const top = b.max == null ? Infinity : b.max;
      margin += Math.max(0, Math.min(size, top) - b.min) * contract * price * pct(b.margin) / 100;
    }
  } else if (ins.marginFactorUnit === 'PERCENTAGE' && Number(ins.marginFactor) > 0) {
    margin = notional * pct(ins.marginFactor) / 100;
  } else {
    return null;
  }
  const cur = instrumentCurrency(m);
  const out = { valorePosizione: round(notional), margine: round(margin), valutaStrumento: cur?.code };
  if (acc && cur) {
    if (acc.currency === cur.code) out.margineValutaConto = out.margine;
    else if (Number(cur.baseExchangeRate) > 0) out.margineValutaConto = round(margin / Number(cur.baseExchangeRate));
    if (out.margineValutaConto != null) out.valutaConto = acc.currency;
  }
  return out;
}

// IG scrive il risultato come testo con il simbolo di valuta davanti (es. "E-12.34", "€1,234.56").
export function parsePL(s) {
  if (s == null) return null;
  let t = String(s).replace(/[^0-9.,-]/g, '');
  t = t.includes('.') && t.includes(',') ? t.replace(/,/g, '') : t.replace(',', '.');
  const n = Number(t);
  return /\d/.test(t) && Number.isFinite(n) ? n : null;
}

function marketSummary(m) {
  const r = m.dealingRules || {}, s = m.snapshot || {}, ins = m.instrument || {};
  return {
    epic: ins.epic, nome: ins.name, tipo: ins.type, scadenza: ins.expiry,
    stato: s.marketStatus, bid: s.bid, offer: s.offer,
    sizeMinima: r.minDealSize?.value ?? null,
    distanzaMinimaStopLimite: r.minNormalStopOrLimitDistance
      ? `${r.minNormalStopOrLimitDistance.value} ${r.minNormalStopOrLimitDistance.unit}` : null,
    valuta: instrumentCurrency(m)?.code ?? null,
    valorePerPunto: ins.valueOfOnePip ?? null,
    dimensioneContratto: ins.contractSize ?? null,
    stopGarantitoDisponibile: !!ins.controlledRiskAllowed,
    stopGarantitoDistanzaMinima: r.minControlledRiskStopDistance
      ? `${r.minControlledRiskStopDistance.value} ${r.minControlledRiskStopDistance.unit}` : null,
    trailingStopDisponibile: r.trailingStopsPreference === 'AVAILABLE',
    orari: ins.openingHours?.marketTimes?.length
      ? ins.openingHours.marketTimes.map(t => `${t.openTime}-${t.closeTime}`)
      : 'IG non indica orari per questo strumento: vale lo stato attuale (campo stato).',
  };
}

// Punti per unita' di prezzo (EUR/USD: 10000, indici: 1) e decimali del prezzo.
const pointScale = m => Number(m.snapshot?.scalingFactor) || 1;
const roundPrice = (x, m) => Number(x.toFixed(Math.min(10, Number(m.snapshot?.decimalPlacesFactor) || 5)));
const contractSize = m => Number(String(m.instrument?.contractSize || 1).replace(',', '.')) || 1;

// Importo dalla valuta dello strumento a quella del conto (baseExchangeRate: 1 valuta conto = N valuta strumento).
function toAccountCurrency(amount, m, acc) {
  const cur = instrumentCurrency(m);
  if (!acc || !cur) return null;
  if (acc.currency === cur.code) return amount;
  const r = Number(cur.baseExchangeRate);
  return r > 0 ? amount / r : null;
}

// Guadagno o perdita in corso di una posizione: una BUY si chiuderebbe al bid, una SELL all'offer.
// Differenza di prezzo x size x dimensione del contratto = importo nella valuta dello strumento, poi nella valuta del conto.
// Verificato su EUR/USD Mini: 0,04 contratti da 1,08255 a 1,08266 = 0,044 USD = 0,04 EUR, come lo storico IG.
export function unrealizedPL(p, m, mk, acc) {
  const close = Number(p.direction === 'BUY' ? m.bid : m.offer);
  if (!(close > 0)) return null;
  const diff = p.direction === 'BUY' ? close - p.level : p.level - close;
  const amount = diff * p.size * contractSize(mk);
  const conv = toAccountCurrency(amount, mk, acc);
  return { punti: round(diff * pointScale(mk)), risultato: conv == null ? null : round(conv) };
}

// Data di scadenza di un ordine pendente: "2026-12-11" (fine giornata) o "2026-12-11T22:00", ora del PC.
// IG la vuole in UTC nel formato yyyy/MM/dd HH:mm:ss.
export function parseExpiry(s, now = new Date()) {
  const txt = String(s).trim();
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(txt) ? txt + 'T23:59' : txt);
  if (isNaN(d)) throw new Error('Scadenza non valida: usa una data come 2026-12-11 oppure 2026-12-11T22:00.');
  if (d <= now) throw new Error('La scadenza deve essere nel futuro.');
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`;
}

// Stop e target all'apertura, in punti (distanza dall'ingresso) o come prezzo, piu' stop garantito e trailing.
// entry = prezzo di ingresso previsto (mercato: offer per BUY, bid per SELL; pendente: il suo livello).
function stopFields(a, m, entry, { trailingAllowed }) {
  const r = m.dealingRules || {}, scale = pointScale(m), buy = a.direction === 'BUY';
  const ms = r.minNormalStopOrLimitDistance;
  const out = {};
  for (const [label, dKey, lKey, below] of [['stop', 'stopDistance', 'stopLevel', buy], ['target', 'limitDistance', 'limitLevel', !buy]]) {
    const d = a[dKey], l = a[lKey];
    const art = label === 'stop' ? 'lo' : 'il';
    if (d != null && l != null) throw new Error(`Indica ${art} ${label} in punti oppure come prezzo, non entrambi.`);
    if (d == null && l == null) continue;
    const v = Number(d ?? l);
    if (!(v > 0)) throw new Error(`Valore di ${label} non valido.`);
    let points = v;
    if (l != null) {
      if (entry > 0 && (below ? v >= entry : v <= entry)) throw new Error(`Per un ${a.direction} ${art} ${label} va ${below ? 'sotto' : 'sopra'} il prezzo di ingresso (${entry}).`);
      points = entry > 0 ? Math.abs(entry - v) * scale : Infinity;
    }
    if (ms && ms.unit === 'POINTS' && points < ms.value) throw new Error(`${label === 'stop' ? 'Stop' : 'Target'} troppo vicino: minimo ${ms.value} punti dall'ingresso.`);
    out[l != null ? lKey : dKey] = v;
  }
  if (a.stopGarantito) {
    if (out.stopDistance == null && out.stopLevel == null) throw new Error('Lo stop garantito richiede uno stop.');
    if (!m.instrument?.controlledRiskAllowed) throw new Error('Questo strumento non ammette lo stop garantito.');
    out.guaranteedStop = true;
  } else out.guaranteedStop = false;
  if (a.trailingStop) {
    if (!trailingAllowed) throw new Error('Il trailing stop si puo\' mettere solo sugli ordini a mercato.');
    if (a.stopGarantito) throw new Error('Trailing stop e stop garantito non si possono usare insieme.');
    if (out.stopDistance == null) throw new Error('Il trailing stop richiede lo stop in punti (stopDistance), non come prezzo.');
    if (!(Number(a.trailingStopIncrement) > 0)) throw new Error('Il trailing stop richiede trailingStopIncrement: di quanti punti si sposta lo stop.');
    if (r.trailingStopsPreference && r.trailingStopsPreference !== 'AVAILABLE') throw new Error('Questo strumento non ammette il trailing stop.');
    out.trailingStop = true;
    out.trailingStopIncrement = Number(a.trailingStopIncrement);
  }
  return out;
}

// Controlli comuni prima di qualsiasi ordine: conto, mercato, size.
async function prepareOrder(a) {
  const acc = await resolveAccount(a.accountId);
  const m = await getMarket(a.epic, a.accountId);
  const r = m.dealingRules || {};
  const size = Number(a.size);
  if (!(size > 0)) throw new Error('Size non valida.');
  if (r.minDealSize && size < r.minDealSize.value) throw new Error(`Size sotto il minimo dello strumento (${r.minDealSize.value}).`);
  if (cfg.maxSize && size > cfg.maxSize) throw new Error(`Size oltre il limite impostato nella configurazione (${cfg.maxSize}).`);
  return { acc, m, size, cur: instrumentCurrency(m) };
}

async function confirmDeal(ref, accountId) {
  // La conferma a volte non e' pronta subito dopo l'invio.
  for (let i = 0; ; i++) {
    try { return await ig('GET', '/confirms/' + ref, { accountId }); }
    catch (e) { if (i >= 2) throw e; await new Promise(r => setTimeout(r, 700)); }
  }
}

const OK_LABEL = { MARKET: 'Posizione aperta', LIMIT: 'Ordine pendente inserito', STOP: 'Ordine pendente inserito', CLOSE: 'Posizione chiusa', CANCEL: 'Ordine pendente cancellato', AMEND: 'Stop e target aggiornati', AMEND_ORDER: 'Ordine pendente modificato' };

function dealResult(c, kind) {
  const ok = c.dealStatus === 'ACCEPTED';
  const out = {
    esito: ok ? OK_LABEL[kind] : 'Operazione rifiutata da IG',
    stato: c.dealStatus, motivo: c.reason,
    dealId: c.dealId, dealReference: c.dealReference,
    epic: c.epic, direzione: c.direction, size: c.size, livello: c.level,
    stop: c.stopLevel ?? null, target: c.limitLevel ?? null,
  };
  if (c.profit != null) { out.risultato = c.profit; out.valutaRisultato = c.profitCurrency; }
  return out;
}

// Codici monouso di "chiudi tutte" e "cancella tutti": codice -> { tipo, conto, elementi visti nell'anteprima, scadenza }.
// Il codice vale una volta, per quel conto e solo se nel frattempo gli elementi non sono cambiati.
const BULK_TTL = 120000;
const bulkCodes = new Map();

function issueBulkCode(kind, accountId, ids) {
  for (const [k, v] of bulkCodes) if (v.exp < Date.now()) bulkCodes.delete(k);
  const code = String(randomInt(100000, 1000000));
  bulkCodes.set(code, { kind, accountId, ids, exp: Date.now() + BULK_TTL });
  return code;
}

function takeBulkCode(kind, accountId, codice, ids) {
  const saved = bulkCodes.get(String(codice));
  bulkCodes.delete(String(codice));
  if (!saved || saved.kind !== kind || saved.exp < Date.now() || saved.accountId !== accountId) {
    throw new Error('Codice non valido o scaduto: rifai l\'anteprima senza codice e mostra di nuovo l\'elenco all\'utente.');
  }
  if (saved.ids !== ids) throw new Error('L\'elenco e\' cambiato dopo l\'anteprima: rifai l\'anteprima e mostrala di nuovo all\'utente.');
}

const getWorkingOrders = async accountId => (await ig('GET', '/workingorders', { version: '2', accountId })).workingOrders || [];

const getPositions = async accountId => (await ig('GET', '/positions', { version: '2', accountId })).positions || [];

// Chiusura a mercato di una posizione (intera o parziale). IG chiude con un ordine di direzione opposta;
// DELETE con corpo si invia come POST + _method: DELETE.
async function closePosition({ position: p, market: m }, accountId, size, ctx) {
  const qty = size != null ? Number(size) : p.size;
  const { dealReference } = await ig('POST', '/positions/otc', {
    version: '1', accountId, extraHeaders: { _method: 'DELETE' },
    body: { dealId: p.dealId, direction: p.direction === 'BUY' ? 'SELL' : 'BUY', size: qty, orderType: 'MARKET' },
  });
  if (ctx) ctx.ref = dealReference;
  log(`chiusura inviata su ${accountId}: ${dealReference}`);
  return {
    strumento: m.instrumentName,
    posizioneChiusa: { direzione: p.direction, sizeChiusa: qty, sizeRimasta: Number((p.size - qty).toFixed(6)), livelloApertura: p.level },
    ...dealResult(await confirmDeal(dealReference, accountId), 'CLOSE'),
  };
}

// ---------------------------------------------------------------------------
// Strumenti MCP
// ---------------------------------------------------------------------------
const READ = { readOnlyHint: true, openWorldHint: true };
// Gli ordini non sono in sola lettura: ChatGPT chiede conferma prima di ogni chiamata.
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

const accountIdProp = { type: 'string', description: 'Id del conto IG (es. ABC12). Usa ig_conti per vederli.' };
const orderProps = {
  accountId: accountIdProp,
  epic: { type: 'string', description: "Epic IG dello strumento, preso da ig_cerca_strumento. Mai inventarlo." },
  direction: { type: 'string', enum: ['BUY', 'SELL'] },
  size: { type: 'number', description: 'Numero di contratti.' },
  stopDistance: { type: 'number', description: "Stop in punti di distanza dall'ingresso (facoltativo; in alternativa stopLevel)." },
  stopLevel: { type: 'number', description: 'Stop come prezzo (facoltativo; in alternativa stopDistance).' },
  limitDistance: { type: 'number', description: "Target in punti di distanza dall'ingresso (facoltativo; in alternativa limitLevel)." },
  limitLevel: { type: 'number', description: 'Target come prezzo (facoltativo; in alternativa limitDistance).' },
  stopGarantito: { type: 'boolean', description: 'true = stop garantito (IG lo esegue al livello esatto, a pagamento di un premio). Richiede uno stop.' },
};

const TOOLS = [
  {
    name: 'ig_conti',
    title: 'Conti IG',
    description: 'Elenca i conti IG dell\'utente con saldo e fondi disponibili, e dice se si e\' su demo o live.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    run: async () => {
      const accounts = await getAccounts(true);
      return {
        ambiente: cfg.env,
        contoPredefinito: session.accountId,
        registroOperazioni: registroPath(),
        conti: accounts.map(a => ({
          accountId: a.accountId, nome: a.accountName, tipo: a.accountType, valuta: a.currency,
          preferito: a.preferred, stato: a.status,
          saldo: a.balance?.balance, disponibile: a.balance?.available, profittoPerdita: a.balance?.profitLoss,
        })),
      };
    },
  },
  {
    name: 'ig_cerca_strumento',
    title: 'Cerca strumento IG',
    description: 'Cerca uno strumento per nome o ticker (es. "US 500", "EUR/USD", "Apple") e restituisce gli epic IG. Usalo sempre per trovare l\'epic. Per cercare piu\' strumenti usa queries (fino a 15) in una sola chiamata: il server distribuisce le richieste per non superare il limite di IG.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Nome o parte del nome dello strumento.' },
        queries: { type: 'array', items: { type: 'string' }, maxItems: 15, description: 'Piu\' ricerche in una volta (in alternativa a query).' },
      },
      additionalProperties: false,
    },
    annotations: READ,
    run: async ({ query, queries }) => {
      const list = queries?.length ? queries.slice(0, 15) : query ? [query] : [];
      if (!list.length) throw new Error('Indica query oppure queries.');
      const search = async (q, max) => {
        const { markets } = await cached('search:' + q.toLowerCase(), 300000, () => ig('GET', '/markets?searchTerm=' + encodeURIComponent(q)));
        return (markets || []).slice(0, max).map(m => ({
          epic: m.epic, nome: m.instrumentName, tipo: m.instrumentType, scadenza: m.expiry,
          stato: m.marketStatus, bid: m.bid, offer: m.offer,
        }));
      };
      if (!queries?.length) return { risultati: await search(list[0], 15) };
      // Ricerca multipla: 5 risultati per nome; se arriva il limite si restituisce quello che c'e'.
      const risultati = {};
      for (const [i, q] of list.entries()) {
        try { risultati[q] = await search(q, 5); }
        catch (e) {
          if (!e.localLimit && !ALLOWANCE.test(e.message)) throw e;
          return { risultati, nonCercati: list.slice(i), nota: 'Limite di richieste IG raggiunto: ripeti la ricerca per i nomi mancanti tra un minuto.' };
        }
      }
      return { risultati };
    },
  },
  {
    name: 'ig_dettagli_strumento',
    title: 'Dettagli e margine',
    description: 'Regole dello strumento (size minima, distanza minima di stop/target, prezzi) e, se indichi size e conto, il margine stimato. Da chiamare prima di ogni ordine per mostrarlo all\'utente.',
    inputSchema: {
      type: 'object',
      properties: {
        epic: { type: 'string' },
        accountId: accountIdProp,
        size: { type: 'number', description: 'Contratti, per stimare il margine (facoltativo).' },
        direction: { type: 'string', enum: ['BUY', 'SELL'], description: 'Per scegliere il prezzo del calcolo (facoltativo, default BUY).' },
        level: { type: 'number', description: 'Livello di ingresso per un ordine pendente (facoltativo).' },
      },
      required: ['epic'], additionalProperties: false,
    },
    annotations: READ,
    run: async ({ epic, accountId, size, direction = 'BUY', level }) => {
      const acc = accountId ? await resolveAccount(accountId) : null;
      const m = await getMarket(epic, accountId);
      const out = { strumento: marketSummary(m) };
      if (size > 0) {
        const price = Number(level || (direction === 'SELL' ? m.snapshot?.bid : m.snapshot?.offer));
        const est = price > 0 ? estimateMargin(m, Number(size), price, acc) : null;
        out.margineStimato = est
          ? { ...est, prezzoUsato: price, nota: 'Stima dalle regole IG dello strumento: IG non fornisce un\'anteprima ufficiale.' }
          : 'Non calcolabile: IG non fornisce prezzo o regole di margine per questo strumento.';
      }
      return out;
    },
  },
  {
    name: 'ig_calcola_size',
    title: 'Calcolatore di size',
    description: 'Calcola la size per perdere al massimo un certo importo (nella valuta del conto) se scatta lo stop. Stop in punti dall\'ingresso (stopDistance) oppure come prezzo (stopLevel, con la direzione). Restituisce anche la perdita con la size arrotondata e il margine stimato. Solo calcolo: non inserisce ordini.',
    inputSchema: {
      type: 'object',
      properties: {
        epic: { type: 'string', description: 'Epic IG dello strumento, preso da ig_cerca_strumento.' },
        accountId: accountIdProp,
        rischio: { type: 'number', description: 'Perdita massima accettata se scatta lo stop, nella valuta del conto.' },
        stopDistance: { type: 'number', description: 'Stop in punti di distanza dall\'ingresso.' },
        stopLevel: { type: 'number', description: 'Stop come prezzo (richiede direction).' },
        direction: { type: 'string', enum: ['BUY', 'SELL'], description: 'Direzione (default BUY; obbligatoria con stopLevel).' },
      },
      required: ['epic', 'accountId', 'rischio'], additionalProperties: false,
    },
    annotations: READ,
    run: async a => {
      const acc = await resolveAccount(a.accountId);
      const m = await getMarket(a.epic, a.accountId);
      const rischio = Number(a.rischio);
      if (!(rischio > 0)) throw new Error('Il rischio deve essere un importo maggiore di zero.');
      if ((a.stopDistance == null) === (a.stopLevel == null)) throw new Error('Indica lo stop in punti (stopDistance) oppure come prezzo (stopLevel).');
      if (a.stopLevel != null && !a.direction) throw new Error('Con lo stop come prezzo indica anche la direzione (BUY o SELL).');
      const buy = (a.direction || 'BUY') === 'BUY';
      const entry = Number(buy ? m.snapshot?.offer : m.snapshot?.bid);
      let points = Number(a.stopDistance);
      if (a.stopLevel != null) {
        const l = Number(a.stopLevel);
        if (!(entry > 0)) throw new Error('Prezzo attuale non disponibile: indica lo stop in punti.');
        if (buy ? l >= entry : l <= entry) throw new Error(`Per un ${buy ? 'BUY' : 'SELL'} lo stop va ${buy ? 'sotto' : 'sopra'} il prezzo attuale (${entry}).`);
        points = Math.abs(entry - l) * pointScale(m);
      }
      if (!(points > 0)) throw new Error('Distanza dello stop non valida.');
      const perContratto = toAccountCurrency(points / pointScale(m) * contractSize(m), m, acc);
      if (!(perContratto > 0)) throw new Error('Non calcolabile: IG non fornisce il cambio tra la valuta dello strumento e quella del conto.');
      const min = m.dealingRules?.minDealSize?.value;
      const f = 10 ** Math.max(2, (String(min ?? '').split('.')[1] || '').length);
      const size = Math.floor((rischio / perContratto) * f + 1e-9) / f; // arrotondata per difetto: mai oltre il rischio
      const out = {
        strumento: m.instrument?.name, epic: a.epic, conto: a.accountId, valutaConto: acc.currency,
        rischioMassimo: rischio, stopPunti: round(points), perditaPerUnContratto: round(perContratto),
        sizeCalcolata: size, perditaSeScattaLoStop: round(size * perContratto),
      };
      if (min && size < min) out.attenzione = `La size calcolata (${size}) e' sotto il minimo dello strumento (${min}): serve uno stop piu' vicino o un rischio maggiore. Con la size minima la perdita sarebbe ${round(min * perContratto)}.`;
      else if (cfg.maxSize && size > cfg.maxSize) out.attenzione = `La size calcolata supera il limite impostato nella configurazione (${cfg.maxSize}).`;
      const est = size > 0 && entry > 0 ? estimateMargin(m, size, entry, acc) : null;
      out.margineStimato = est?.margineValutaConto ?? est?.margine ?? null;
      out.nota = 'Stima ai prezzi attuali. Uno stop normale puo\' essere eseguito a un prezzo peggiore (slippage), uno stop garantito no.';
      return out;
    },
  },
  {
    name: 'ig_posizioni',
    title: 'Posizioni aperte',
    description: 'Elenca le posizioni aperte sul conto indicato (o su quello predefinito), con il guadagno o la perdita in corso stimati nella valuta del conto e il totale.',
    inputSchema: { type: 'object', properties: { accountId: accountIdProp }, additionalProperties: false },
    annotations: READ,
    run: async ({ accountId }) => {
      const acc = accountId ? await resolveAccount(accountId) : (await getAccounts()).find(x => x.accountId === session.accountId);
      const positions = await getPositions(accountId);
      // Regole dello strumento (dimensione contratto, valuta, cambio) una volta per epic.
      const epics = [...new Set(positions.map(x => x.market.epic))];
      const mk = Object.fromEntries(await Promise.all(epics.map(async e => [e, await getMarket(e, accountId).catch(() => null)])));
      let totale = 0, completo = true;
      const posizioni = positions.map(({ position: p, market: m }) => {
        const pl = mk[m.epic] ? unrealizedPL(p, m, mk[m.epic], acc) : null;
        if (pl?.risultato != null) totale += pl.risultato; else completo = false;
        return {
          dealId: p.dealId, epic: m.epic, nome: m.instrumentName, direzione: p.direction, size: p.size,
          livello: p.level, stop: p.stopLevel ?? null, target: p.limitLevel ?? null,
          stopGarantito: !!p.controlledRisk, trailingStop: p.trailingStopDistance ?? null,
          bid: m.bid, offer: m.offer, apertaIl: p.createdDateUTC,
          puntiInCorso: pl?.punti ?? null, risultatoStimato: pl?.risultato ?? null,
        };
      });
      return {
        conto: acc?.accountId ?? accountId ?? session.accountId, valutaConto: acc?.currency ?? null, posizioni,
        risultatoTotaleStimato: positions.length ? round(totale) : 0,
        nota: 'Risultato stimato ai prezzi attuali (bid per le BUY, offer per le SELL), senza costi di finanziamento.'
          + (completo ? '' : ' Per alcune posizioni non e\' calcolabile e il totale non le comprende.'),
      };
    },
  },
  {
    name: 'ig_ordini_pendenti',
    title: 'Ordini pendenti',
    description: 'Elenca gli ordini pendenti (limite e stop) sul conto indicato (o su quello predefinito).',
    inputSchema: { type: 'object', properties: { accountId: accountIdProp }, additionalProperties: false },
    annotations: READ,
    run: async ({ accountId }) => {
      if (accountId) await resolveAccount(accountId);
      const { workingOrders } = await ig('GET', '/workingorders', { version: '2', accountId });
      return {
        ordini: (workingOrders || []).map(({ workingOrderData: o, marketData: m }) => ({
          dealId: o.dealId, epic: m.epic, nome: m.instrumentName, direzione: o.direction, tipo: o.orderType,
          size: o.orderSize, livello: o.orderLevel, stopDistanza: o.stopDistance ?? null, targetDistanza: o.limitDistance ?? null,
          validita: o.timeInForce, creatoIl: o.createdDateUTC,
        })),
      };
    },
  },
  {
    name: 'ig_storico',
    title: 'Storico e risultati',
    description: 'Operazioni chiuse degli ultimi giorni sul conto indicato (o su quello predefinito), con il risultato di ciascuna e i totali. Con tutto=true include anche depositi, prelievi, interessi e costi di finanziamento.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: accountIdProp,
        giorni: { type: 'number', description: 'Quanti giorni indietro, da 1 a 90 (default 7).' },
        tutto: { type: 'boolean', description: 'true = anche depositi, prelievi, interessi e costi (default false: solo operazioni).' },
      },
      additionalProperties: false,
    },
    annotations: READ,
    run: async ({ accountId, giorni = 7, tutto = false }) => {
      if (accountId) await resolveAccount(accountId);
      const days = Math.min(90, Math.max(1, Math.round(Number(giorni) || 7)));
      const to = new Date(), from = new Date(to.getTime() - days * 86400000);
      const fmt = d => d.toISOString().slice(0, 19);
      const q = `type=${tutto ? 'ALL' : 'ALL_DEAL'}&from=${fmt(from)}&to=${fmt(to)}&pageSize=0`;
      const { transactions = [] } = await ig('GET', '/history/transactions?' + q, { version: '2', accountId });
      // Totali per tipo di movimento e valuta: non si sommano operazioni e depositi, ne' euro e dollari.
      const totali = {};
      for (const t of transactions) {
        const v = parsePL(t.profitAndLoss);
        if (v == null) continue;
        const k = `${t.transactionType || '?'} ${t.currency || ''}`.trim();
        const s = (totali[k] ||= { totale: 0, movimenti: 0, positivi: 0, negativi: 0 });
        s.totale = round(s.totale + v); s.movimenti++;
        if (v > 0) s.positivi++; else if (v < 0) s.negativi++;
      }
      const MAX = 50;
      return {
        conto: accountId || session.accountId, ambiente: cfg.env,
        periodo: { da: fmt(from) + 'Z', a: fmt(to) + 'Z' },
        totali,
        numeroMovimenti: transactions.length,
        movimenti: transactions.slice(0, MAX).map(t => ({
          data: t.dateUtc || t.date, apertaIl: t.openDateUtc ?? null, strumento: t.instrumentName, tipo: t.transactionType,
          size: t.size, livelloApertura: t.openLevel, livelloChiusura: t.closeLevel,
          risultato: t.profitAndLoss, valuta: t.currency, riferimento: t.reference,
        })),
        ...(transactions.length > MAX ? { nota: `Mostrati i primi ${MAX} movimenti su ${transactions.length}; i totali li comprendono tutti.` } : {}),
      };
    },
  },
  {
    name: 'ig_attivita',
    title: 'Cronologia delle attivita',
    description: 'Cronologia di cosa e\' successo sul conto negli ultimi giorni: aperture, chiusure, ordini inseriti o eseguiti, stop e target modificati, stop scattati, operazioni rifiutate, con canale (web, API, sistema) e motivo. Utile per capire perche\' una posizione si e\' chiusa. Facoltativo: dealId per seguire una sola operazione.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: accountIdProp,
        giorni: { type: 'number', description: 'Quanti giorni indietro, da 1 a 30 (default 3).' },
        dealId: { type: 'string', description: 'Solo le attivita di questa operazione (facoltativo).' },
      },
      additionalProperties: false,
    },
    annotations: READ,
    run: async ({ accountId, giorni = 3, dealId }) => {
      if (accountId) await resolveAccount(accountId);
      const days = Math.min(30, Math.max(1, Math.round(Number(giorni) || 3)));
      const to = new Date(), from = new Date(to.getTime() - days * 86400000);
      const fmt = d => d.toISOString().slice(0, 19);
      let q = `from=${fmt(from)}&to=${fmt(to)}&detailed=true&pageSize=100`;
      if (dealId) q += '&dealId=' + encodeURIComponent(dealId);
      const { activities = [] } = await ig('GET', '/history/activity?' + q, { version: '3', accountId });
      return {
        conto: accountId || session.accountId, ambiente: cfg.env,
        periodo: { da: fmt(from) + 'Z', a: fmt(to) + 'Z' },
        numeroAttivita: activities.length,
        attivita: activities.map(a => {
          const d = a.details || {};
          return {
            data: a.date, tipo: a.type, stato: a.status, canale: a.channel, descrizione: a.description,
            strumento: d.marketName ?? a.epic, epic: a.epic, dealId: a.dealId,
            azioni: (d.actions || []).map(x => x.actionType + (x.affectedDealId && x.affectedDealId !== a.dealId ? ' ' + x.affectedDealId : '')),
            direzione: d.direction ?? null, size: d.size ?? null, livello: d.level ?? null,
            stop: d.stopLevel ?? null, target: d.limitLevel ?? null,
          };
        }),
        ...(activities.length >= 100 ? { nota: 'Mostrate le ultime 100 attivita: riduci i giorni o indica un dealId per vedere le altre.' } : {}),
      };
    },
  },
  {
    name: 'ig_sentiment',
    title: 'Sentiment dei clienti IG',
    description: 'Percentuale di clienti IG comprati (long) e venduti (short) su uno strumento. E\' un dato di posizionamento della clientela IG, non un consiglio di investimento.',
    inputSchema: {
      type: 'object',
      properties: { epic: { type: 'string', description: 'Epic IG dello strumento, preso da ig_cerca_strumento.' } },
      required: ['epic'], additionalProperties: false,
    },
    annotations: READ,
    run: async ({ epic }) => {
      const m = await getMarket(epic);
      const marketId = m.instrument?.marketId;
      if (!marketId) throw new Error('IG non fornisce il sentiment per questo strumento.');
      const s = await cached('sentiment:' + marketId, 60000, () => ig('GET', '/clientsentiment/' + encodeURIComponent(marketId)));
      return {
        epic, strumento: m.instrument?.name, marketId,
        clientiLongPercento: s.longPositionPercentage, clientiShortPercento: s.shortPositionPercentage,
        nota: 'Posizionamento dei clienti IG su questo mercato, non un consiglio di investimento.',
      };
    },
  },
  {
    name: 'ig_prezzi_storici',
    title: 'Prezzi storici',
    description: 'Candele storiche di uno strumento (apertura, massimo, minimo, chiusura, al prezzo medio tra bid e offer) con la risoluzione scelta. IG limita i dati storici a circa 10.000 punti a settimana per chiave API: chiedi solo le candele che servono.',
    inputSchema: {
      type: 'object',
      properties: {
        epic: { type: 'string', description: 'Epic IG dello strumento, preso da ig_cerca_strumento.' },
        risoluzione: { type: 'string', enum: ['MINUTE_5', 'MINUTE_15', 'MINUTE_30', 'HOUR', 'HOUR_4', 'DAY', 'WEEK', 'MONTH'], description: 'Durata di ogni candela (default DAY).' },
        candele: { type: 'number', description: 'Quante candele, le piu\' recenti, da 1 a 200 (default 30).' },
      },
      required: ['epic'], additionalProperties: false,
    },
    annotations: READ,
    run: async ({ epic, risoluzione = 'DAY', candele = 30 }) => {
      const n = Math.min(200, Math.max(1, Math.round(Number(candele) || 30)));
      const r = await ig('GET', `/prices/${encodeURIComponent(epic)}?resolution=${encodeURIComponent(risoluzione)}&max=${n}&pageSize=0`, { version: '3' });
      const mid = p => (p?.bid != null && p?.ask != null ? Number(((p.bid + p.ask) / 2).toFixed(6)) : p?.lastTraded ?? p?.bid ?? p?.ask ?? null);
      const allowance = r.metadata?.allowance;
      return {
        epic, risoluzione,
        candele: (r.prices || []).map(p => ({
          data: p.snapshotTimeUTC || p.snapshotTime,
          apertura: mid(p.openPrice), massimo: mid(p.highPrice), minimo: mid(p.lowPrice), chiusura: mid(p.closePrice),
          volume: p.lastTradedVolume ?? null,
        })),
        ...(allowance ? { datiStoriciRimasti: allowance.remainingAllowance, datiStoriciTotali: allowance.totalAllowance } : {}),
      };
    },
  },
  {
    name: 'ig_ordine_mercato',
    title: 'Ordine a mercato',
    description: 'Apre una posizione a mercato sul conto indicato. Stop e target si danno in punti o come prezzo; a richiesta stop garantito o trailing stop. Prima mostra all\'utente strumento, direzione, size, stop, target, conto e margine stimato (ig_dettagli_strumento) e chiama questo strumento solo dopo la sua conferma esplicita.',
    inputSchema: {
      type: 'object',
      properties: {
        ...orderProps,
        trailingStop: { type: 'boolean', description: 'true = trailing stop: lo stop segue il prezzo. Richiede stopDistance e trailingStopIncrement, e i trailing stop attivi nelle preferenze del conto IG.' },
        trailingStopIncrement: { type: 'number', description: 'Di quanti punti si sposta il trailing stop.' },
      },
      required: ['accountId', 'epic', 'direction', 'size'], additionalProperties: false,
    },
    annotations: WRITE,
    run: async (a, ctx) => {
      const { m, size, cur } = await prepareOrder(a);
      if (m.snapshot?.marketStatus !== 'TRADEABLE') throw new Error('Mercato non negoziabile ora: ' + m.snapshot?.marketStatus);
      const entry = Number(a.direction === 'BUY' ? m.snapshot?.offer : m.snapshot?.bid);
      const stops = stopFields(a, m, entry, { trailingAllowed: true });
      const { dealReference } = await ig('POST', '/positions/otc', {
        version: '2', accountId: a.accountId,
        body: {
          epic: m.instrument.epic, expiry: m.instrument.expiry || '-', direction: a.direction, size,
          orderType: 'MARKET', forceOpen: true, currencyCode: cur?.code, ...stops,
        },
      });
      ctx.ref = dealReference;
      log(`ordine a mercato inviato su ${a.accountId}: ${dealReference}`);
      return { conto: a.accountId, ambiente: cfg.env, ...dealResult(await confirmDeal(dealReference, a.accountId), 'MARKET') };
    },
  },
  {
    name: 'ig_ordine_pendente',
    title: 'Ordine pendente',
    description: 'Inserisce un ordine pendente LIMIT (ingresso a prezzo migliore) o STOP (ingresso a rottura), valido fino a cancellazione oppure fino a una scadenza. Stop e target in punti o come prezzo, a richiesta stop garantito. Prima mostra all\'utente tutti i dati e il margine stimato e chiama questo strumento solo dopo la sua conferma esplicita.',
    inputSchema: {
      type: 'object',
      properties: {
        ...orderProps,
        type: { type: 'string', enum: ['LIMIT', 'STOP'] },
        level: { type: 'number', description: 'Livello di ingresso.' },
        scadenza: { type: 'string', description: 'Facoltativa: data (2026-12-11, vale fino a fine giornata) o data e ora (2026-12-11T22:00), ora del computer. Senza: valido fino a cancellazione.' },
      },
      required: ['accountId', 'epic', 'direction', 'size', 'type', 'level'], additionalProperties: false,
    },
    annotations: WRITE,
    run: async (a, ctx) => {
      const { m, size, cur } = await prepareOrder(a);
      const level = Number(a.level);
      if (!(level > 0)) throw new Error('Livello di ingresso non valido.');
      // Un LIMIT in BUY va sotto il prezzo attuale, uno STOP in BUY sopra; al contrario per SELL.
      const ref = Number(a.direction === 'BUY' ? m.snapshot?.offer : m.snapshot?.bid);
      if (ref > 0) {
        const wantBelow = (a.type === 'LIMIT') === (a.direction === 'BUY');
        if ((level < ref) !== wantBelow) {
          throw new Error(`Un ordine ${a.type} in ${a.direction} va ${wantBelow ? 'sotto' : 'sopra'} il prezzo attuale (${ref}).`);
        }
      }
      const stops = stopFields(a, m, level, { trailingAllowed: false });
      const expiry = a.scadenza ? { timeInForce: 'GOOD_TILL_DATE', goodTillDate: parseExpiry(a.scadenza) } : { timeInForce: 'GOOD_TILL_CANCELLED' };
      const { dealReference } = await ig('POST', '/workingorders/otc', {
        version: '2', accountId: a.accountId,
        body: {
          epic: m.instrument.epic, expiry: m.instrument.expiry || '-', direction: a.direction, size, level,
          type: a.type, ...expiry, forceOpen: true, currencyCode: cur?.code, ...stops,
        },
      });
      ctx.ref = dealReference;
      log(`ordine pendente inviato su ${a.accountId}: ${dealReference}`);
      return { conto: a.accountId, ambiente: cfg.env, ...dealResult(await confirmDeal(dealReference, a.accountId), a.type) };
    },
  },
  {
    name: 'ig_chiudi_posizione',
    title: 'Chiudi una posizione',
    description: 'Chiude a mercato UNA posizione aperta indicata dal suo dealId (da ig_posizioni): per intero, oppure solo in parte se indichi size. Prima mostra all\'utente strumento, direzione, size da chiudere e conto e chiama questo strumento solo dopo la sua conferma esplicita.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: accountIdProp,
        dealId: { type: 'string', description: 'dealId della posizione, da ig_posizioni.' },
        size: { type: 'number', description: 'Contratti da chiudere, per una chiusura parziale (facoltativo: senza, chiude tutto).' },
      },
      required: ['accountId', 'dealId'], additionalProperties: false,
    },
    annotations: WRITE,
    run: async ({ accountId, dealId, size }, ctx) => {
      await resolveAccount(accountId);
      const found = (await getPositions(accountId)).find(x => x.position.dealId === dealId);
      if (!found) throw new Error(`Nessuna posizione aperta con dealId ${dealId} sul conto ${accountId}.`);
      if (size != null && !(Number(size) > 0 && Number(size) <= found.position.size)) {
        throw new Error(`Size da chiudere non valida: deve essere maggiore di zero e al massimo ${found.position.size}.`);
      }
      return { conto: accountId, ambiente: cfg.env, ...(await closePosition(found, accountId, size, ctx)) };
    },
  },
  {
    name: 'ig_chiudi_tutte_posizioni',
    title: 'Chiudi tutte le posizioni di un conto',
    description: 'Chiude a mercato TUTTE le posizioni aperte di UN conto, in due passaggi. Primo passaggio, senza codice: non chiude niente, restituisce l\'elenco delle posizioni e un codice valido 2 minuti. Mostra l\'elenco all\'utente e chiedigli una conferma esplicita. Secondo passaggio, solo dopo la sua conferma: richiama con lo stesso conto e il codice. Da usare solo se l\'utente chiede esplicitamente di chiudere tutte le posizioni.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: accountIdProp,
        codice: { type: 'string', description: 'Codice ricevuto dal primo passaggio. Senza codice: solo anteprima, nessuna chiusura.' },
      },
      required: ['accountId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    run: async ({ accountId, codice }) => {
      await resolveAccount(accountId);
      const positions = await getPositions(accountId);
      if (!positions.length) throw new Error(`Nessuna posizione aperta sul conto ${accountId}.`);
      const ids = positions.map(x => x.position.dealId).sort().join(',');
      if (!codice) {
        const code = issueBulkCode('posizioni', accountId, ids);
        return {
          anteprima: true, conto: accountId, ambiente: cfg.env, numero: positions.length,
          posizioniDaChiudere: positions.map(({ position: p, market: m }) => ({
            dealId: p.dealId, strumento: m.instrumentName, direzione: p.direction, size: p.size, livelloApertura: p.level, bid: m.bid, offer: m.offer,
          })),
          codice: code, scadeTraSecondi: BULK_TTL / 1000,
          istruzioni: 'Nessuna posizione e\' stata chiusa. Mostra l\'elenco all\'utente e richiama con questo codice solo dopo la sua conferma esplicita.',
        };
      }
      takeBulkCode('posizioni', accountId, codice, ids);
      // Una alla volta: IG non ha una chiusura cumulativa. Un errore su una non ferma le altre.
      const esiti = [];
      for (const found of positions) {
        const c = {};
        try {
          const r = await closePosition(found, accountId, null, c);
          // dealId della posizione chiusa (la conferma IG ne riporta un altro) e riferimento dell'invio.
          esiti.push({ ...r, dealId: found.position.dealId, dealReference: r.dealReference || c.ref });
        }
        catch (e) {
          esiti.push({
            dealId: found.position.dealId, strumento: found.market.instrumentName, esito: 'Errore', motivo: e.message,
            ...(c.ref ? { dealReference: c.ref, nota: 'Richiesta arrivata a IG ma esito non letto: controlla con ig_posizioni.' } : {}),
          });
        }
      }
      const chiuse = esiti.filter(e => e.stato === 'ACCEPTED').length;
      return {
        conto: accountId, ambiente: cfg.env, chiuse, totale: esiti.length, esiti,
        ...(chiuse < esiti.length ? { nota: 'Non tutte le posizioni sono state chiuse: controlla con ig_posizioni.' } : {}),
      };
    },
  },
  {
    name: 'ig_modifica_posizione',
    title: 'Stop e target di una posizione',
    description: 'Inserisce, modifica o toglie stop loss e take profit (target) di UNA posizione aperta, indicata dal suo dealId (da ig_posizioni). Stop e target come prezzo (stopLevel, limitLevel) o in punti di distanza dal prezzo di apertura (stopDistance, limitDistance). Puo\' anche mettere un trailing stop (trailingStopDistance + trailingStopIncrement, dal prezzo attuale) o toglierlo (rimuoviTrailing: lo stop diventa fisso). Quello che non indichi resta com\'e\'. Prima mostra all\'utente la posizione, i livelli attuali e quelli nuovi, e chiama questo strumento solo dopo la sua conferma esplicita.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: accountIdProp,
        dealId: { type: 'string', description: 'dealId della posizione, da ig_posizioni.' },
        stopLevel: { type: 'number', description: 'Nuovo stop loss come prezzo.' },
        stopDistance: { type: 'number', description: 'Nuovo stop loss in punti dal prezzo di apertura.' },
        limitLevel: { type: 'number', description: 'Nuovo take profit come prezzo.' },
        limitDistance: { type: 'number', description: 'Nuovo take profit in punti dal prezzo di apertura.' },
        rimuoviStop: { type: 'boolean', description: 'true = toglie lo stop loss attuale.' },
        rimuoviTarget: { type: 'boolean', description: 'true = toglie il take profit attuale.' },
        trailingStopDistance: { type: 'number', description: 'Mette un trailing stop a questi punti dal prezzo attuale. Richiede trailingStopIncrement e i trailing stop attivi nelle preferenze del conto IG.' },
        trailingStopIncrement: { type: 'number', description: 'Di quanti punti si sposta il trailing stop.' },
        rimuoviTrailing: { type: 'boolean', description: 'true = toglie il trailing stop: lo stop resta fisso al livello attuale o a quello indicato.' },
      },
      required: ['accountId', 'dealId'], additionalProperties: false,
    },
    annotations: WRITE,
    run: async (a, ctx) => {
      const { accountId, dealId, stopLevel, stopDistance, limitLevel, limitDistance, rimuoviStop, rimuoviTarget, rimuoviTrailing } = a;
      await resolveAccount(accountId);
      const count = xs => xs.filter(x => x != null && x !== false).length;
      if (count([stopLevel, stopDistance, rimuoviStop]) > 1) throw new Error('Per lo stop indica una sola cosa: stopLevel, stopDistance oppure rimuoviStop.');
      if (count([limitLevel, limitDistance, rimuoviTarget]) > 1) throw new Error('Per il target indica una sola cosa: limitLevel, limitDistance oppure rimuoviTarget.');
      const wantsTrailing = a.trailingStopDistance != null || a.trailingStopIncrement != null;
      const stopChange = count([stopLevel, stopDistance, rimuoviStop]) > 0;
      const limitChange = count([limitLevel, limitDistance, rimuoviTarget]) > 0;
      if (wantsTrailing && !(Number(a.trailingStopDistance) > 0 && Number(a.trailingStopIncrement) > 0)) throw new Error('Per il trailing stop servono trailingStopDistance e trailingStopIncrement, entrambi maggiori di zero.');
      if (wantsTrailing && (stopChange || rimuoviTrailing)) throw new Error('Il trailing stop sostituisce lo stop: non indicare anche uno stop o rimuoviTrailing.');
      if (!stopChange && !limitChange && !wantsTrailing && !rimuoviTrailing) throw new Error('Nessuna modifica indicata.');
      const found = (await getPositions(accountId)).find(x => x.position.dealId === dealId);
      if (!found) throw new Error(`Nessuna posizione aperta con dealId ${dealId} sul conto ${accountId}.`);
      const { position: p, market: m } = found;
      const hasTrailing = !!p.trailingStopDistance;
      if (hasTrailing && stopChange && !rimuoviTrailing) throw new Error('La posizione ha un trailing stop: per cambiare lo stop aggiungi rimuoviTrailing (lo stop diventa fisso).');
      if (rimuoviTrailing && !hasTrailing) throw new Error('La posizione non ha un trailing stop.');
      if (wantsTrailing && p.controlledRisk) throw new Error('La posizione ha uno stop garantito: il trailing stop non si puo\' aggiungere.');
      // Le distanze in punti si convertono in prezzo con la scala dello strumento.
      const mk = stopDistance != null || limitDistance != null || wantsTrailing ? await getMarket(m.epic, accountId) : null;
      const buy = p.direction === 'BUY';
      const fromEntry = (pts, below) => roundPrice(p.level + (below ? -1 : 1) * Number(pts) / pointScale(mk), mk);
      // IG sostituisce entrambi i livelli: quello non indicato si riporta uguale, altrimenti verrebbe cancellato.
      const stop = rimuoviStop ? null : stopLevel != null ? Number(stopLevel) : stopDistance != null ? fromEntry(stopDistance, buy) : p.stopLevel ?? null;
      const limit = rimuoviTarget ? null : limitLevel != null ? Number(limitLevel) : limitDistance != null ? fromEntry(limitDistance, !buy) : p.limitLevel ?? null;
      for (const [label, v] of [['stop', stop], ['target', limit]]) if (v != null && !(v > 0)) throw new Error(`Livello di ${label} non valido.`);
      // Una posizione BUY si chiude al bid: stop sotto, target sopra. SELL si chiude all'offer: al contrario.
      const ref = Number(buy ? m.bid : m.offer);
      if (ref > 0) {
        if (stopChange && stop != null && (buy ? stop >= ref : stop <= ref)) throw new Error(`Per una posizione ${p.direction} lo stop va ${buy ? 'sotto' : 'sopra'} il prezzo attuale (${ref}): risulterebbe ${stop}.`);
        if (limitChange && limit != null && (buy ? limit <= ref : limit >= ref)) throw new Error(`Per una posizione ${p.direction} il target va ${buy ? 'sopra' : 'sotto'} il prezzo attuale (${ref}): risulterebbe ${limit}.`);
      }
      let body;
      if (wantsTrailing) {
        const d = Number(a.trailingStopDistance);
        body = { stopLevel: roundPrice(ref + (buy ? -1 : 1) * d / pointScale(mk), mk), limitLevel: limit, trailingStop: true, trailingStopDistance: d, trailingStopIncrement: Number(a.trailingStopIncrement), guaranteedStop: false };
      } else if (hasTrailing && !rimuoviTrailing) {
        body = { stopLevel: p.stopLevel ?? null, limitLevel: limit, trailingStop: true, trailingStopDistance: p.trailingStopDistance, trailingStopIncrement: p.trailingStep, guaranteedStop: false };
      } else {
        body = { stopLevel: stop, limitLevel: limit, trailingStop: false, guaranteedStop: !!p.controlledRisk };
      }
      const { dealReference } = await ig('PUT', '/positions/otc/' + encodeURIComponent(dealId), { version: '2', accountId, body });
      ctx.ref = dealReference;
      log(`modifica stop/target inviata su ${accountId}: ${dealReference}`);
      return {
        conto: accountId, ambiente: cfg.env, strumento: m.instrumentName,
        posizione: { direzione: p.direction, size: p.size, livelloApertura: p.level },
        prima: { stop: p.stopLevel ?? null, target: p.limitLevel ?? null, trailingStop: hasTrailing ? p.trailingStopDistance : null },
        inviato: { stop: body.stopLevel, target: body.limitLevel, trailingStop: body.trailingStop ? body.trailingStopDistance : null },
        ...dealResult(await confirmDeal(dealReference, accountId), 'AMEND'),
      };
    },
  },
  {
    name: 'ig_modifica_ordine',
    title: 'Modifica un ordine pendente',
    description: 'Modifica UN ordine pendente LIMIT o STOP indicato dal suo dealId (da ig_ordini_pendenti): livello di ingresso; stop e target in punti dall\'ingresso (stopDistance, limitDistance) o come prezzo (stopLevel, limitLevel), oppure li toglie; scadenza (data o data e ora) o validita\' fino a cancellazione; stop garantito. Quello che non indichi resta com\'e\'. Prima mostra all\'utente l\'ordine com\'e\' e come diventa, e chiama questo strumento solo dopo la sua conferma esplicita.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: accountIdProp,
        dealId: { type: 'string', description: 'dealId dell\'ordine, da ig_ordini_pendenti.' },
        level: { type: 'number', description: 'Nuovo livello di ingresso.' },
        stopDistance: { type: 'number', description: 'Nuovo stop in punti di distanza dall\'ingresso.' },
        stopLevel: { type: 'number', description: 'Nuovo stop come prezzo.' },
        limitDistance: { type: 'number', description: 'Nuovo target in punti di distanza dall\'ingresso.' },
        limitLevel: { type: 'number', description: 'Nuovo target come prezzo.' },
        rimuoviStop: { type: 'boolean', description: 'true = toglie lo stop.' },
        rimuoviTarget: { type: 'boolean', description: 'true = toglie il target.' },
        scadenza: { type: 'string', description: 'Nuova scadenza: data (2026-12-11, fino a fine giornata) o data e ora (2026-12-11T22:00), ora del computer.' },
        rimuoviScadenza: { type: 'boolean', description: 'true = valido fino a cancellazione.' },
        stopGarantito: { type: 'boolean', description: 'true = stop garantito, false = stop normale.' },
      },
      required: ['accountId', 'dealId'], additionalProperties: false,
    },
    annotations: WRITE,
    run: async (a, ctx) => {
      const { accountId, dealId, level, stopDistance, stopLevel, limitDistance, limitLevel, rimuoviStop, rimuoviTarget, scadenza, rimuoviScadenza } = a;
      await resolveAccount(accountId);
      const count = xs => xs.filter(x => x != null && x !== false).length;
      if (count([stopDistance, stopLevel, rimuoviStop]) > 1) throw new Error('Per lo stop indica una sola cosa: stopDistance, stopLevel oppure rimuoviStop.');
      if (count([limitDistance, limitLevel, rimuoviTarget]) > 1) throw new Error('Per il target indica una sola cosa: limitDistance, limitLevel oppure rimuoviTarget.');
      if (scadenza != null && rimuoviScadenza) throw new Error('Indica una scadenza oppure rimuoviScadenza, non entrambi.');
      if (count([level, stopDistance, stopLevel, limitDistance, limitLevel, rimuoviStop, rimuoviTarget, scadenza, rimuoviScadenza, a.stopGarantito != null ? true : null]) === 0) throw new Error('Nessuna modifica indicata.');
      for (const [label, v] of [['livello', level], ['stop', stopDistance ?? stopLevel], ['target', limitDistance ?? limitLevel]]) {
        if (v != null && !(Number(v) > 0)) throw new Error(`Valore di ${label} non valido.`);
      }
      const goodTill = scadenza != null ? parseExpiry(scadenza) : null;
      const { workingOrders } = await ig('GET', '/workingorders', { version: '2', accountId });
      const found = (workingOrders || []).find(x => x.workingOrderData.dealId === dealId);
      if (!found) throw new Error(`Nessun ordine pendente con dealId ${dealId} sul conto ${accountId}.`);
      const { workingOrderData: o, marketData: m } = found;
      const newLevel = level != null ? Number(level) : o.orderLevel;
      // Stesso controllo dell'inserimento: LIMIT in BUY sotto il prezzo, STOP in BUY sopra; al contrario per SELL.
      const ref = Number(o.direction === 'BUY' ? m.offer : m.bid);
      if (level != null && ref > 0) {
        const wantBelow = (o.orderType === 'LIMIT') === (o.direction === 'BUY');
        if ((newLevel < ref) !== wantBelow) throw new Error(`Un ordine ${o.orderType} in ${o.direction} va ${wantBelow ? 'sotto' : 'sopra'} il prezzo attuale (${ref}).`);
      }
      // Stop e target come prezzo: stop dal lato della perdita, target dal lato del guadagno rispetto all'ingresso.
      const buy = o.direction === 'BUY';
      if (stopLevel != null && (buy ? stopLevel >= newLevel : stopLevel <= newLevel)) throw new Error(`Per un ${o.direction} lo stop va ${buy ? 'sotto' : 'sopra'} il livello di ingresso (${newLevel}).`);
      if (limitLevel != null && (buy ? limitLevel <= newLevel : limitLevel >= newLevel)) throw new Error(`Per un ${o.direction} il target va ${buy ? 'sopra' : 'sotto'} il livello di ingresso (${newLevel}).`);
      // IG sostituisce l'ordine intero: si ripassano uguali i valori non indicati.
      const body = { level: newLevel, type: o.orderType, timeInForce: o.timeInForce };
      if (rimuoviStop) body.stopDistance = null;
      else if (stopLevel != null) body.stopLevel = Number(stopLevel);
      else body.stopDistance = stopDistance != null ? Number(stopDistance) : o.stopDistance ?? null;
      if (rimuoviTarget) body.limitDistance = null;
      else if (limitLevel != null) body.limitLevel = Number(limitLevel);
      else body.limitDistance = limitDistance != null ? Number(limitDistance) : o.limitDistance ?? null;
      body.guaranteedStop = a.stopGarantito != null ? !!a.stopGarantito : !!o.guaranteedStop;
      if (body.guaranteedStop && body.stopDistance == null && body.stopLevel == null) throw new Error('Lo stop garantito richiede uno stop.');
      if (goodTill) { body.timeInForce = 'GOOD_TILL_DATE'; body.goodTillDate = goodTill; }
      else if (rimuoviScadenza) body.timeInForce = 'GOOD_TILL_CANCELLED';
      else if (o.timeInForce === 'GOOD_TILL_DATE' && o.goodTillDate) body.goodTillDate = o.goodTillDate;
      const { dealReference } = await ig('PUT', '/workingorders/otc/' + encodeURIComponent(dealId), { version: '2', accountId, body });
      ctx.ref = dealReference;
      log(`modifica ordine pendente inviata su ${accountId}: ${dealReference}`);
      return {
        conto: accountId, ambiente: cfg.env, strumento: m.instrumentName,
        prima: { livello: o.orderLevel, stopDistanza: o.stopDistance ?? null, targetDistanza: o.limitDistance ?? null, validita: o.timeInForce, scadenza: o.goodTillDate ?? null },
        dopo: { livello: body.level, stop: body.stopLevel ?? body.stopDistance, stopIn: body.stopLevel != null ? 'prezzo' : 'punti', target: body.limitLevel ?? body.limitDistance, targetIn: body.limitLevel != null ? 'prezzo' : 'punti', validita: body.timeInForce, scadenzaUTC: body.goodTillDate ?? null },
        ...dealResult(await confirmDeal(dealReference, accountId), 'AMEND_ORDER'),
      };
    },
  },
  {
    name: 'ig_cancella_ordine',
    title: 'Cancella un ordine pendente',
    description: 'Cancella UN ordine pendente indicato dal suo dealId (da ig_ordini_pendenti). Prima mostra all\'utente i dati dell\'ordine e chiama questo strumento solo dopo la sua conferma esplicita.',
    inputSchema: {
      type: 'object',
      properties: { accountId: accountIdProp, dealId: { type: 'string', description: 'dealId dell\'ordine, da ig_ordini_pendenti.' } },
      required: ['accountId', 'dealId'], additionalProperties: false,
    },
    annotations: WRITE,
    run: async ({ accountId, dealId }, ctx) => {
      await resolveAccount(accountId);
      const { workingOrders } = await ig('GET', '/workingorders', { version: '2', accountId });
      const found = (workingOrders || []).find(x => x.workingOrderData.dealId === dealId);
      if (!found) throw new Error(`Nessun ordine pendente con dealId ${dealId} sul conto ${accountId}.`);
      const { dealReference } = await ig('DELETE', '/workingorders/otc/' + encodeURIComponent(dealId), { version: '2', accountId });
      ctx.ref = dealReference;
      log(`cancellazione inviata su ${accountId}: ${dealReference}`);
      return {
        conto: accountId, ambiente: cfg.env, strumento: found.marketData.instrumentName,
        ...dealResult(await confirmDeal(dealReference, accountId), 'CANCEL'),
      };
    },
  },
  {
    name: 'ig_cancella_tutti_ordini',
    title: 'Cancella tutti gli ordini pendenti di un conto',
    description: 'Cancella TUTTI gli ordini pendenti di UN conto, in due passaggi. Primo passaggio, senza codice: non cancella niente, restituisce l\'elenco e un codice valido 2 minuti. Mostra l\'elenco all\'utente e chiedigli una conferma esplicita. Secondo passaggio, solo dopo la sua conferma: richiama con lo stesso conto e il codice. Da usare solo se l\'utente chiede esplicitamente di cancellare tutti gli ordini pendenti.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: accountIdProp,
        codice: { type: 'string', description: 'Codice ricevuto dal primo passaggio. Senza codice: solo anteprima, nessuna cancellazione.' },
      },
      required: ['accountId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    run: async ({ accountId, codice }) => {
      await resolveAccount(accountId);
      const orders = await getWorkingOrders(accountId);
      if (!orders.length) throw new Error(`Nessun ordine pendente sul conto ${accountId}.`);
      const ids = orders.map(x => x.workingOrderData.dealId).sort().join(',');
      if (!codice) {
        return {
          anteprima: true, conto: accountId, ambiente: cfg.env, numero: orders.length,
          ordiniDaCancellare: orders.map(({ workingOrderData: o, marketData: m }) => ({
            dealId: o.dealId, strumento: m.instrumentName, direzione: o.direction, tipo: o.orderType, size: o.orderSize, livello: o.orderLevel,
          })),
          codice: issueBulkCode('ordini', accountId, ids), scadeTraSecondi: BULK_TTL / 1000,
          istruzioni: 'Nessun ordine e\' stato cancellato. Mostra l\'elenco all\'utente e richiama con questo codice solo dopo la sua conferma esplicita.',
        };
      }
      takeBulkCode('ordini', accountId, codice, ids);
      const esiti = [];
      for (const { workingOrderData: o, marketData: m } of orders) {
        let ref = null;
        try {
          ({ dealReference: ref } = await ig('DELETE', '/workingorders/otc/' + encodeURIComponent(o.dealId), { version: '2', accountId }));
          log(`cancellazione inviata su ${accountId}: ${ref}`);
          esiti.push({ ...dealResult(await confirmDeal(ref, accountId), 'CANCEL'), dealId: o.dealId, dealReference: ref, strumento: m.instrumentName });
        } catch (e) {
          esiti.push({ dealId: o.dealId, strumento: m.instrumentName, esito: 'Errore', motivo: e.message, ...(ref ? { dealReference: ref, nota: 'Richiesta arrivata a IG ma esito non letto: controlla con ig_ordini_pendenti.' } : {}) });
        }
      }
      const cancellati = esiti.filter(e => e.stato === 'ACCEPTED').length;
      return {
        conto: accountId, ambiente: cfg.env, cancellati, totale: esiti.length, esiti,
        ...(cancellati < esiti.length ? { nota: 'Non tutti gli ordini sono stati cancellati: controlla con ig_ordini_pendenti.' } : {}),
      };
    },
  },
  {
    name: 'ig_watchlist',
    title: 'Watchlist',
    description: 'Senza watchlistId elenca le watchlist dell\'utente, comprese quelle di sistema di IG che fanno da categorie (Indici Principali, FX Principali, Materie Prime Principali, Azioni Principali, Cryptocurrencies...). Con watchlistId mostra gli strumenti della watchlist con prezzi e stato.',
    inputSchema: {
      type: 'object',
      properties: { watchlistId: { type: 'string', description: 'Id della watchlist, da questo stesso strumento senza parametri.' } },
      additionalProperties: false,
    },
    annotations: READ,
    run: async ({ watchlistId }) => {
      if (!watchlistId) {
        const { watchlists = [] } = await ig('GET', '/watchlists');
        return { watchlist: watchlists.map(w => ({ watchlistId: w.id, nome: w.name, modificabile: !!w.editable, cancellabile: !!w.deleteable, diSistema: !w.editable && !w.deleteable })) };
      }
      const { markets = [] } = await ig('GET', '/watchlists/' + encodeURIComponent(watchlistId));
      return {
        watchlistId,
        strumenti: markets.map(m => ({ epic: m.epic, nome: m.instrumentName, tipo: m.instrumentType, stato: m.marketStatus, bid: m.bid, offer: m.offer, variazionePercento: m.percentageChange ?? null })),
      };
    },
  },
  {
    name: 'ig_modifica_watchlist',
    title: 'Crea o modifica una watchlist',
    description: 'Gestisce le watchlist dell\'utente: azione "crea" (nome ed eventuali epic), "aggiungi" o "togli" (watchlistId ed epic o epics), "cancella" (watchlistId). Per una lista con molti titoli conviene "crea" con tutti gli epic insieme: e\' una sola richiesta a IG. Nel nome solo lettere, numeri e spazi (IG rifiuta trattini e simboli). Le watchlist di sistema di IG non si possono modificare. Non tocca posizioni ne\' ordini.',
    inputSchema: {
      type: 'object',
      properties: {
        azione: { type: 'string', enum: ['crea', 'aggiungi', 'togli', 'cancella'] },
        watchlistId: { type: 'string', description: 'Id della watchlist (per aggiungi, togli, cancella).' },
        nome: { type: 'string', description: 'Nome della nuova watchlist (per crea): solo lettere, numeri e spazi.' },
        epic: { type: 'string', description: 'Epic dello strumento da aggiungere o togliere, da ig_cerca_strumento.' },
        epics: { type: 'array', items: { type: 'string' }, maxItems: 50, description: 'Piu\' epic: quelli iniziali per crea (una sola richiesta a IG), oppure da aggiungere o togliere (fino a 25, il server li distribuisce nel tempo).' },
      },
      required: ['azione'], additionalProperties: false,
    },
    annotations: WRITE,
    run: async ({ azione, watchlistId, nome, epic, epics }) => {
      const need = (v, what) => { if (!v) throw new Error(`Per "${azione}" serve ${what}.`); };
      if (azione === 'crea') {
        need(nome, 'il nome');
        if (!/^[\p{L}\p{N} ]{1,50}$/u.test(nome.trim())) throw new Error('Nome non valido: IG accetta solo lettere, numeri e spazi (niente trattini o simboli), fino a 50 caratteri.');
        const list = [...new Set([...(epics || []), ...(epic ? [epic] : [])])];
        const r = await ig('POST', '/watchlists', { body: { name: nome.trim(), epics: list } });
        return { esito: 'Watchlist creata', stato: r.status, watchlistId: r.watchlistId, nome: nome.trim(), strumenti: list.length,
          ...(r.status === 'SUCCESS_NOT_ALL_INSTRUMENTS_ADDED' ? { nota: 'Alcuni strumenti non sono stati aggiunti: controlla gli epic.' } : {}) };
      }
      need(watchlistId, 'watchlistId');
      if (azione === 'cancella') {
        const r = await ig('DELETE', '/watchlists/' + encodeURIComponent(watchlistId));
        return { esito: 'Watchlist cancellata', stato: r.status, watchlistId };
      }
      if (azione !== 'aggiungi' && azione !== 'togli') throw new Error('Azione non valida: usa crea, aggiungi, togli o cancella.');
      const list = [...new Set([...(epics || []), ...(epic ? [epic] : [])])];
      need(list.length, 'l\'epic (o epics)');
      if (list.length > 25) throw new Error('Al massimo 25 strumenti per volta: dividi la lista in piu\' chiamate, oppure crea una watchlist nuova con tutti gli epic insieme.');
      const send = e => (azione === 'aggiungi'
        ? ig('PUT', '/watchlists/' + encodeURIComponent(watchlistId), { body: { epic: e } })
        : ig('DELETE', `/watchlists/${encodeURIComponent(watchlistId)}/${encodeURIComponent(e)}`));
      const fatti = [], errori = [];
      for (const [i, e] of list.entries()) {
        try { await send(e); fatti.push(e); }
        catch (err) {
          if (err.localLimit || ALLOWANCE.test(err.message)) {
            return { esito: 'Interrotto per il limite di richieste IG', stato: 'PARZIALE', watchlistId, fatti, errori, mancanti: list.slice(i),
              nota: 'Ripeti la stessa azione per gli epic mancanti tra un minuto.' };
          }
          errori.push({ epic: e, motivo: err.message });
        }
      }
      const label = azione === 'aggiungi' ? 'aggiunti' : 'tolti';
      return { esito: `Strumenti ${label}: ${fatti.length} su ${list.length}`, stato: errori.length ? 'PARZIALE' : 'SUCCESS', watchlistId, fatti, ...(errori.length ? { errori } : {}) };
    },
  },
];

// Spiegazioni per gli errori IG piu' frequenti, cosi' ChatGPT puo' dire all'utente cosa fare.
const HINTS = {
  'error.security.api-key-invalid': 'Chiave API non valida per questo ambiente (la chiave live non vale sul demo e viceversa).',
  'error.security.api-key-disabled': 'Chiave API disattivata o cancellata su IG: su ig.com > My IG > Impostazioni > API attivala o creane una nuova, poi rifai il setup.',
  'error.security.api-key-missing': 'La chiave API non e\' arrivata al server: controlla il file di configurazione.',
  'error.public-api.exceeded-account-allowance': 'IG ha bloccato per troppe richieste al minuto su questo conto (circa 30). Aspetta un minuto e riprova. Per molti strumenti usa le richieste multiple (queries in ig_cerca_strumento, epics nelle watchlist).',
  'error.public-api.exceeded-api-key-allowance': 'IG ha bloccato per troppe richieste al minuto con questa chiave API. Aspetta un minuto e riprova.',
  'error.public-api.exceeded-account-trading-allowance': 'IG ha bloccato per troppi ordini al minuto. Aspetta un minuto prima di riprovare e controlla con ig_posizioni e ig_ordini_pendenti cosa e\' gia\' stato eseguito.',
  'error.public-api.exceeded-account-historical-data-allowance': 'Finiti i dati storici della settimana concessi da IG (circa 10.000 punti per chiave API): chiedi meno candele o riprova la settimana prossima.',
  'error.security.invalid-details': 'Username o password non corretti per questo ambiente.',
  'service.security.authentication.failure-client-inactive-must-reapply': 'IG considera inattivo il profilo di questo username: va verificato con IG.',
  'error.security.client-suspended': 'IG ha sospeso l\'accesso del profilo (spesso dopo troppi login falliti).',
};

// Registro locale: una riga per ogni richiesta di scrittura, anche quelle rifiutate dal server o da IG,
// nella stessa cartella del file di configurazione. Mai credenziali: solo i parametri dell'ordine e l'esito.
export const registroPath = () => {
  const d = cfg.dir || (cfg.path && dirname(cfg.path));
  return d ? join(d, 'registro-operazioni.log') : null;
};

// ref = riferimento restituito da IG all'invio: se c'e', la richiesta e' arrivata a IG anche se poi la conferma e' fallita.
function registra(name, args, ref, out, err) {
  const p = registroPath();
  if (!p) return;
  const esito = err ? `ERRORE ${err}${ref ? ` | inviato a IG, ref ${ref}` : ''}`
    : out.anteprima ? (out.ordiniDaCancellare ? `ANTEPRIMA ${out.numero} ordini, nessuna cancellazione` : `ANTEPRIMA ${out.numero} posizioni, nessuna chiusura`)
    : out.esiti ? (out.cancellati != null ? `cancellati ${out.cancellati}/${out.totale}: ` : `chiuse ${out.chiuse}/${out.totale}: `) + out.esiti.map(e => [e.dealId, e.stato || e.esito, e.motivo, e.dealReference && 'ref ' + e.dealReference, e.risultato != null && 'risultato ' + e.risultato].filter(Boolean).join(' ')).join('; ')
    : [
    out.stato, out.motivo,
    out.dealId && 'dealId ' + out.dealId, (out.dealReference || ref) && 'ref ' + (out.dealReference || ref),
    out.livello != null && 'livello ' + out.livello,
    out.risultato != null && `risultato ${out.risultato} ${out.valutaRisultato || ''}`.trim(),
  ].filter(Boolean).join(' ');
  const riga = `${new Date().toLocaleString('sv-SE')} | ${cfg.env} | ${name} | ${JSON.stringify(args || {})} | ${esito}\n`;
  try { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, riga, 'utf8'); } catch (e) { log('registro non scritto: ' + e.message); }
}

async function callTool(name, args) {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) return { content: [{ type: 'text', text: 'Strumento sconosciuto: ' + name }], isError: true };
  if (cfg.error) return { content: [{ type: 'text', text: cfg.error }], isError: true };
  const scrive = !tool.annotations.readOnlyHint;
  const ctx = {};
  try {
    const out = await tool.run(args || {}, ctx);
    if (scrive) { registra(name, args, ctx.ref, out); forget('accounts'); } // dopo una scrittura i saldi vanno riletti
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
  } catch (e) {
    const msg = e.message || String(e);
    if (scrive) registra(name, args, ctx.ref, null, msg);
    // Richiesta gia' arrivata a IG ma esito non letto: va detto, altrimenti si rischia di inviarla due volte.
    const hint = (ctx.ref ? `La richiesta e' arrivata a IG (ref ${ctx.ref}) ma l'esito non e' stato letto: controlla posizioni e ordini pendenti prima di riprovare.` : '')
      || HINTS[msg] || (msg.includes('no access to the relevant exchange')
      ? 'IG non abilita questo utente API a negoziare su questo mercato: va chiesto a IG.' : '');
    log(`errore in ${name}: ${msg}`);
    return { content: [{ type: 'text', text: `Errore: ${msg}${hint ? '\n' + hint : ''}` }], isError: true };
  }
}

// ---------------------------------------------------------------------------
// Protocollo MCP su stdio
// ---------------------------------------------------------------------------
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = [
  'Server per operare sui conti IG dell\'utente tramite API.',
  'Per trovare uno strumento usa sempre ig_cerca_strumento: non inventare mai gli epic.',
  'Prima di un ordine chiama ig_dettagli_strumento con size e conto, mostra all\'utente strumento, epic, conto, direzione, size, stop, target e margine stimato, e procedi solo dopo la sua conferma esplicita.',
  'Chiudi posizioni o cancella ordini solo quando l\'utente lo chiede per una posizione o un ordine preciso, dopo avergliene mostrato i dati: mai piu\' di uno per volta senza una sua richiesta esplicita per ciascuno.',
  'Per mettere, cambiare o togliere stop e target di una posizione aperta usa ig_modifica_posizione, per un ordine pendente ig_modifica_ordine, dopo aver mostrato all\'utente valori attuali e nuovi e avere la sua conferma.',
  'Usa ig_chiudi_tutte_posizioni o ig_cancella_tutti_ordini solo se l\'utente chiede esplicitamente di chiudere tutte le posizioni o cancellare tutti gli ordini di un conto: prima chiamalo senza codice, mostra l\'elenco, e richiamalo con il codice solo dopo la sua conferma esplicita.',
  'Per scegliere la size in base al rischio usa ig_calcola_size; i risultati in corso di ig_posizioni e i calcoli sono stime: dillo all\'utente.',
  'Opera solo sul conto che l\'utente ha indicato. Se un\'operazione fallisce, riporta l\'errore e fermati: non usare il browser o altre strade.',
].join(' ');

const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notifiche (es. notifications/initialized): nessuna risposta
  try {
    let result;
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: SUPPORTED.includes(params?.protocolVersion) ? params.protocolVersion : SUPPORTED[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'ig-orders', version: VERSION },
          instructions: INSTRUCTIONS,
        };
        break;
      case 'ping':
        result = {};
        break;
      case 'tools/list':
        result = { tools: TOOLS.map(({ run, ...t }) => t) };
        break;
      case 'tools/call':
        result = await callTool(params?.name, params?.arguments);
        break;
      default:
        return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Metodo non supportato: ' + method } });
    }
    send({ jsonrpc: '2.0', id, result });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
}

// ---------------------------------------------------------------------------
// Comandi per l'utente: setup guidato e prova del collegamento
// ---------------------------------------------------------------------------
// Un solo lettore della tastiera per tutta la sessione: le risposte possono arrivare una alla volta
// (digitate) o tutte insieme (incollate, o nelle prove automatiche) e si accodano. Se ogni passo
// aprisse il suo, le risposte gia' arrivate per i passi successivi andrebbero perse.
function makePrompter() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const queue = [];
  let waiter = null, closed = false, hidden = false;
  rl.on('line', l => { if (waiter) { const w = waiter; waiter = null; w(l.trim()); } else queue.push(l.trim()); });
  rl.on('close', () => { closed = true; if (waiter) { const w = waiter; waiter = null; w(null); } });
  // Durante la password la riga si ridisegna da capo: asterischi, con l'ultima lettera digitata
  // visibile per un attimo (come sui telefoni). Incollando si vedono solo asterischi.
  let reveal = false, revealTimer = null;
  const drawMasked = () => {
    const l = rl.line || '';
    cursorTo(rl.output, 0);
    clearLine(rl.output, 1);
    rl.output.write(reveal && l ? '*'.repeat(l.length - 1) + l.slice(-1) : '*'.repeat(l.length));
  };
  rl._writeToOutput = s => {
    if (!hidden) return rl.output.write(s);
    clearTimeout(revealTimer);
    reveal = !s.includes('\n') && s.length === 1 && (rl.line || '').endsWith(s);
    drawMasked();
    if (reveal) revealTimer = setTimeout(() => { reveal = false; if (hidden) drawMasked(); }, 700);
  };
  const ask = q => {
    process.stdout.write(q);
    if (queue.length) return Promise.resolve(queue.shift());
    if (closed) return Promise.resolve(null);
    return new Promise(r => { waiter = r; });
  };
  const askHidden = async q => { hidden = true; const a = await ask(q); hidden = false; process.stdout.write('\n'); return a; };
  return { ask, askHidden, close: () => rl.close() };
}

// Setup delle credenziali. Restituisce true se il file e' stato salvato.
// pr = lettore condiviso (installazione guidata); senza, se ne apre uno e lo si chiude alla fine.
async function setup(argv, shared = null) {
  const path = configPath(argv);
  const pr = shared || makePrompter();
  const { ask, askHidden } = pr;
  const done = ok => { if (!shared) pr.close(); return ok; };
  const abort = () => { console.log('\nConfigurazione interrotta: nessun file salvato.'); process.exitCode = 1; return done(false); };

  console.log(`\nConfigurazione di ig-orders-mcp ${VERSION}`);
  console.log('Le credenziali restano solo su questo computer, nel file:\n  ' + path + '\n');
  console.log('La chiave API si crea su ig.com: My IG > Impostazioni > API (una per il conto reale, una per il demo).');
  console.log('Usa lo USERNAME IG, non l\'indirizzo email.\n');
  let env = '';
  while (!['demo', 'live'].includes(env)) {
    const a = await ask('Ambiente: scrivi demo oppure live: ');
    if (a === null) return abort();
    env = a.toLowerCase();
  }
  const apiKey = await askHidden(`Chiave API ${env} (incollala con il clic destro, compaiono asterischi; poi premi Invio):\n`);
  const identifier = await ask('Username IG: ');
  // A capo dopo la domanda: readline ripulisce la riga mentre si digita e la domanda sparirebbe.
  const password = await askHidden('Password IG (al posto delle lettere compaiono asterischi; poi premi Invio):\n');
  const allowed = await ask('Conti su cui permettere ordini, separati da virgola (Invio = tutti): ');
  const maxSize = await ask('Size massima per ordine (Invio = nessun limite): ');
  if ([apiKey, identifier, password, allowed, maxSize].includes(null)) return abort();

  if (!apiKey || !identifier || !password) { console.log('\nChiave, username e password sono obbligatori: nessun file salvato.'); process.exitCode = 1; return done(false); }
  const lines = [`IG_ENV=${env}`, `IG_API_KEY=${apiKey}`, `IG_IDENTIFIER=${identifier}`, `IG_PASSWORD=${password}`];
  if (allowed) lines.push(`IG_ALLOWED_ACCOUNTS=${allowed.replace(/\s+/g, '')}`);
  if (maxSize) lines.push(`IG_MAX_SIZE=${maxSize.replace(',', '.')}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
  console.log('\nConfigurazione salvata in ' + path);
  if (!shared) console.log('Per provare il collegamento: ' + selfCmd('test', path) + '\n');
  return done(true);
}

// Prova del collegamento: login e conti. Restituisce true se IG ha risposto con i conti.
async function testConnection(argv) {
  cfg = loadConfig(argv);
  if (cfg.error) { console.log(cfg.error); process.exitCode = 1; return false; }
  console.log(`Ambiente ${cfg.env}, configurazione ${cfg.path}`);
  const r = await callTool('ig_conti', {});
  console.log(r.content[0].text);
  if (r.isError) { process.exitCode = 1; return false; }
  return true;
}

// ---------------------------------------------------------------------------
// Comando "claude": aggiunge il server alla configurazione di Claude Desktop
// ---------------------------------------------------------------------------
// Claude Desktop ha spostato il file piu' volte: si cercano tutte le posizioni note e si
// aggiornano i file che esistono gia'. Se non ce n'e' nessuno, Claude non e' mai stato aperto
// con la configurazione: si chiede di aprirla una volta da Claude invece di indovinare dove crearla.
// IG_CLAUDE_CONFIG (percorso di un file) sostituisce la ricerca: serve alle prove automatiche.
export function findClaudeConfigs(env = process.env, home = homedir(), platform = process.platform) {
  if (env.IG_CLAUDE_CONFIG) return [env.IG_CLAUDE_CONFIG];
  const name = 'claude_desktop_config.json';
  const found = [];
  const exists = p => { try { readFileSync(p); return true; } catch { return false; } };
  const subdirs = d => { try { return readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(d, e.name)); } catch { return []; } };
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const roaming = env.APPDATA || join(home, 'AppData', 'Roaming');
    for (const d of subdirs(join(local, 'Claude-Data'))) found.push(join(d, name));
    for (const d of subdirs(join(local, 'Packages')).filter(d => /[\\/]Claude_[^\\/]+$/.test(d))) found.push(join(d, 'LocalCache', 'Roaming', 'Claude', name));
    found.push(join(roaming, 'Claude', name));
  } else if (platform === 'darwin') {
    found.push(join(home, 'Library', 'Application Support', 'Claude', name));
  } else {
    found.push(join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude', name));
  }
  return found.filter(exists);
}

// Come un'app (Claude o ChatGPT) deve avviare il server. exe = percorso del programma compilato, se lo e'.
export function claudeServerEntry(file, platform = process.platform, exe = COMPILED ? process.execPath : null) {
  const extra = file && file !== DEFAULT_CONFIG ? ['serve', file] : [];
  // Programma compilato: si avvia direttamente, con il percorso completo (niente Node, niente PATH).
  if (exe) return { command: exe, args: extra };
  if (platform === 'win32') return { command: 'cmd', args: ['/c', 'npx', '-y', 'ig-orders-mcp', ...extra] };
  // Su Mac le app aperte dal Dock non vedono il PATH di Node: si passa dalla shell di login.
  if (platform === 'darwin') return { command: '/bin/zsh', args: ['-lc', ['npx', '-y', 'ig-orders-mcp', ...extra.map(a => `'${a.replace(/'/g, `'\\''`)}'`)].join(' ')] };
  return { command: 'npx', args: ['-y', 'ig-orders-mcp', ...extra] };
}

// Restituisce true se almeno un file di configurazione di Claude e' stato aggiornato.
function configureClaude(argv, { quiet = false } = {}) {
  const file = configPath(argv);
  if (loadConfig(argv).error) {
    console.log(`Prima configura le credenziali IG con: ${selfCmd('setup', file)}`);
    process.exitCode = 1; return false;
  }
  const targets = findClaudeConfigs();
  if (!targets.length) {
    console.log('Non trovo la configurazione di Claude Desktop.');
    console.log(`Apri Claude > Impostazioni > Sviluppatore > Modifica configurazione (crea il file), chiudi Claude e rilancia: ${selfCmd('claude', file)}`);
    process.exitCode = 1; return false;
  }
  const exe = appExe();
  if (COMPILED && !exe) return false;
  let ok = false;
  for (const t of targets) {
    let data = {};
    const text = readFileSync(t, 'utf8').replace(/^﻿/, '');
    if (text.trim()) {
      try { data = JSON.parse(text); } catch {
        console.log(`Il file ${t} non e' un JSON valido: non lo tocco. Correggilo o svuotalo e rilancia.`);
        process.exitCode = 1; continue;
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { console.log(`Formato inatteso in ${t}: non lo tocco.`); process.exitCode = 1; continue; }
    const backup = `${t}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    writeFileSync(backup, text, 'utf8');
    data.mcpServers = data.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : {};
    data.mcpServers['ig-orders'] = claudeServerEntry(file, process.platform, exe);
    writeFileSync(t, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`Claude Desktop configurato: ${t}`);
    console.log(`Copia di sicurezza del file precedente: ${backup}`);
    ok = true;
  }
  if (ok && !quiet) console.log(`\nOra chiudi Claude del tutto (${QUIT_HINT}), riaprilo e in una chat nuova scrivi:\n  ${PROVA}\n`);
  return ok;
}

const QUIT_HINT = process.platform === 'darwin' ? 'Cmd+Q' : 'anche dall\'icona vicino all\'orologio: clic destro > Esci';
// Frase di prova: se l'app non ha lo strumento, deve fermarsi invece di improvvisare (lo ha fatto, leggendo il .env).
const PROVA = 'Usa ig-orders e mostrami i miei conti IG. Se lo strumento ig-orders non c\'e\', fermati e dimmelo.';

// Programma compilato: le app devono avviarlo da una cartella fissa, non da Download o dall'interno dello zip
// (percorso temporaneo che poi sparisce). Ci si copia in <cartella utente>/ig-orders/bin, accanto alle
// credenziali, e si collegano le app a quella copia. Rilanciare una versione nuova la sostituisce: e' l'aggiornamento.
export const INSTALL_DIR = join(homedir(), 'ig-orders', 'bin');
function appExe() {
  if (!COMPILED) return null;
  const src = process.execPath;
  const dest = join(INSTALL_DIR, process.platform === 'win32' ? 'ig-orders-mcp.exe' : 'ig-orders-mcp');
  const same = (a, b) => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
  if (same(src, dest)) return dest;
  try {
    mkdirSync(INSTALL_DIR, { recursive: true });
    copyFileSync(src, dest);
    if (process.platform !== 'win32') chmodSync(dest, 0o755);
    // Sul Mac la copia eredita il blocco "scaricato da internet": l'utente ha gia' approvato l'originale,
    // e un'app che avvia il programma non puo' mostrare la richiesta di conferma.
    if (process.platform === 'darwin') { try { execFileSync('xattr', ['-d', 'com.apple.quarantine', dest], { stdio: 'ignore' }); } catch {} }
    console.log(`Programma copiato in ${dest}: Claude e ChatGPT lo avvieranno da li'.`);
    return dest;
  } catch (e) {
    if (['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'].includes(e.code)) console.log(`Non riesco ad aggiornare ${dest}: e' in uso. Chiudi Claude e ChatGPT del tutto e rilancia il programma.`);
    else console.log(`Non riesco a copiare il programma in ${dest}: ${e.message}`);
    process.exitCode = 1;
    return null;
  }
}

// ChatGPT non si configura da comando (la sua configurazione arriva dal cloud): si mostrano i valori del modulo.
function printChatgpt(argv) {
  const exe = appExe();
  if (COMPILED && !exe) return;
  const e = claudeServerEntry(configPath(argv), process.platform, exe);
  console.log('\nChatGPT si collega a mano. App desktop di ChatGPT > Impostazioni > Plugin > scheda MCP > Aggiungi > Aggiungi server MCP:');
  console.log('  Nome:                 ig-orders');
  console.log('  Tipo:                 STDIO');
  console.log(`  Comando da lanciare:  ${e.command}`);
  console.log(e.args.length ? `  Argomenti, una casella ciascuno:  ${e.args.map(a => (a.includes(' ') ? `[${a}]` : a)).join('   ')}` : '  Argomenti: nessuno');
  if (e.args.some(a => a.includes(' '))) console.log('  (quello tra parentesi quadre va tutto in una casella, con gli spazi, senza le parentesi)');
  console.log('  Variabili di ambiente e directory di lavoro: lasciale vuote. Poi premi Salva.');
  console.log(`\nPoi chiudi ChatGPT del tutto (${QUIT_HINT}), riaprilo e in una chat nuova scrivi:\n  ${PROVA}\n`);
}

// Installazione guidata: credenziali (se servono), prova, collegamento all'app. E' quello che parte con un doppio
// clic sul programma compilato o scrivendo "npx -y ig-orders-mcp" in una finestra dei comandi.
// pause = attende Invio alla fine, perche' con il doppio clic la finestra si chiuderebbe subito.
async function installa(argv, { pause = false } = {}) {
  const pr = makePrompter();
  const finish = async () => { if (pause) await pr.ask('\nPremi Invio per chiudere questa finestra.'); pr.close(); };
  console.log(`\nInstallazione guidata di ig-orders-mcp ${VERSION}: collega Claude o ChatGPT al tuo conto IG.`);
  console.log('Le credenziali restano solo su questo computer.');

  console.log('\n== 1 di 3 - Credenziali IG');
  let doSetup = !!loadConfig(argv).error;
  if (!doSetup) {
    const a = await pr.ask('Hai gia\' una configurazione. Vuoi rifarla? (s = si\', Invio = no): ');
    if (a === null) return finish();
    doSetup = /^[sy]/i.test(a);
  }
  if (doSetup) {
    console.log('Prepara la chiave API di IG, lo USERNAME IG (non l\'email) e la password: le scrivi qui, in questa finestra.');
    if (!(await setup(argv, pr))) return finish();
  }

  console.log('\n== 2 di 3 - Prova del collegamento con IG');
  if (!(await testConnection(argv))) {
    console.log('\nLa prova non e\' riuscita: leggi il messaggio qui sopra.');
    console.log('Se dice invalid-details, username o password sono sbagliati: rilancia e rifai la configurazione UNA sola volta (dopo troppi tentativi IG blocca l\'accesso).');
    return finish();
  }

  console.log('\n== 3 di 3 - Collegamento all\'app');
  let app = '';
  while (!['1', '2', '3'].includes(app)) {
    const a = await pr.ask('Quale app usi? Scrivi 1 per Claude, 2 per ChatGPT, 3 per entrambe: ');
    if (a === null) return finish();
    app = a.trim();
  }
  if (app !== '2') configureClaude(argv);
  if (app !== '1') printChatgpt(argv);
  console.log('Quando l\'app chiede il permesso di usare uno strumento, scegli "una volta", mai "sempre".');
  return finish();
}

// Solo per le prove automatiche (IG simulato): non usato dal server.
export const toolList = () => TOOLS.map(({ name, description }) => ({ name, description }));
export const _test = { callTool, setConfig: c => { cfg = c; }, session, ig, sent, clearCache: () => cache.clear(), resetRate: () => { sent.nonTrading.length = sent.trading.length = 0; blockedUntil.nonTrading = blockedUntil.trading = 0; } };

// Avvio diretto o tramite npx/bin (che su Mac e Linux passa da un link simbolico). Nel programma compilato
// il file interno ha un percorso virtuale che non corrisponde a nessun file: e' sempre il programma principale.
let isMain = COMPILED;
try { isMain = isMain || (!!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))); } catch {}
if (isMain) {
  const argv = process.argv;
  const { command, explicit, unknown } = parseArgs(argv);
  // Nessun comando e una persona alla tastiera (doppio clic, o comando scritto a mano): installazione guidata.
  // Claude e ChatGPT avviano il server senza tastiera (stdin collegato a loro): server MCP, come sempre.
  const interactive = !explicit && !!process.stdin.isTTY && !!process.stdout.isTTY;
  if (unknown) { console.log(`Argomento non riconosciuto: ${unknown}. Comandi: installa, setup, test, claude, chatgpt, serve.`); process.exitCode = 1; }
  else if (command === 'installa' || interactive) await installa(argv, { pause: COMPILED && !explicit });
  else if (command === 'setup') await setup(argv);
  else if (command === 'test') await testConnection(argv);
  else if (command === 'claude') configureClaude(argv);
  else if (command === 'chatgpt') printChatgpt(argv);
  else if (command === 'version') console.log(VERSION);
  else {
    cfg = loadConfig(argv);
    log(cfg.error ? 'configurazione non valida: ' + cfg.error : `avviato ${VERSION}, ambiente ${cfg.env}, configurazione ${cfg.app ? 'estensione di Claude' : cfg.path}`);
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return log('messaggio non JSON ignorato'); }
      handle(msg).catch(e => log('errore interno: ' + e.message));
    });
  }
}
