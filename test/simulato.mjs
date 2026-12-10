// Prove senza rete e senza credenziali: IG simulato, nessuna chiamata vera.
// Esegui con: npm test
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const server = join(dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
const { estimateMargin, loadConfig, parseArgs, claudeServerEntry, parsePL, registroPath, unrealizedPL, parseExpiry, tuning, selfCmd, COMPILED, DEFAULT_CONFIG, _test } = await import(pathToFileURL(server).href);
// Le prove fanno decine di chiamate in un secondo: freno e memoria spenti, poi provati a parte con tempi brevi.
const TUNING_PROVE = { nonTrading: 1e6, trading: 1e6, windowMs: 60000, maxWaitMs: 25000, retryMs: 50, cache: false };
Object.assign(tuning, TUNING_PROVE);
const tmp = mkdtempSync(join(tmpdir(), 'ig-orders-test-'));
let passed = 0;
const ok = (name, fn) => Promise.resolve(fn()).then(() => { passed++; console.log('ok  ' + name); });

// --- Margine: EUR/USD reale (ticket IG: 0,1 contratti = 333,33 EUR) e scaglione al 15%
const eurusd = { instrument: { contractSize: '100000', currencies: [{ code: 'USD', baseExchangeRate: 1.121445 }],
  marginDepositBands: [{ min: 0, max: 57.8, margin: 3.33 }, { min: 57.8, max: 289, margin: 3.33 }, { min: 289, max: 462.4, margin: 3.33 }, { min: 462.4, max: null, margin: 15 }] } };
await ok('margine EUR/USD 0,1 contratti in EUR', () => assert.equal(estimateMargin(eurusd, 0.1, 1.12149, { currency: 'EUR' }).margineValutaConto, 333.35));
await ok('margine con scaglione al 15%', () => assert.equal(estimateMargin(eurusd, 500, 1.12149, { currency: 'EUR' }).margine, 2361110.28));
const us500 = { instrument: { contractSize: '1', currencies: [{ code: 'USD', baseExchangeRate: 1.0858 }], marginDepositBands: [{ min: 0, max: null, margin: 5 }] } };
await ok('margine indice al 5%', () => assert.equal(estimateMargin(us500, 1, 7392.61, { currency: 'USD' }).margineValutaConto, 369.63));

// --- Configurazione
const f = join(tmp, 'cfg.env');
await ok('file mancante', () => assert.match(loadConfig(['', '', '--config', join(tmp, 'no.env')]).error, /non trovato/));
writeFileSync(f, 'IG_API_KEY=x\nIG_IDENTIFIER=y\nIG_PASSWORD=z\n');
await ok('ambiente obbligatorio', () => assert.match(loadConfig(['', '', '--config', f]).error, /IG_ENV/));
writeFileSync(f, '﻿IG_API_KEY=x\r\nIG_IDENTIFIER=y\r\nIG_PASSWORD=z\r\nIG_DEMO=false\r\n');
await ok('IG_DEMO=false con BOM e CRLF = live', () => assert.equal(loadConfig(['', '', '--config', f]).env, 'live'));

// --- IG simulato per gli strumenti
const calls = [];
const posExtra = []; // posizioni aggiunte a meta' prova (per "chiudi tutte")
globalThis.fetch = async (url, opts) => {
  const path = url.replace(/^https:\/\/[^/]+\/gateway\/deal/, '');
  const h = opts.headers;
  calls.push({ method: opts.method, path, version: h.Version, account: h['IG-ACCOUNT-ID'], _method: h._method, body: opts.body ? JSON.parse(opts.body) : undefined });
  const res = o => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
  if (path === '/session') return res({ oauthToken: { access_token: 'a', refresh_token: 'r', expires_in: '1800' }, accountId: 'AAA11' });
  if (path === '/accounts') return res({ accounts: [{ accountId: 'AAA11', currency: 'EUR', balance: { available: 100 } }, { accountId: 'BBB22', currency: 'EUR' }] });
  if (path === '/markets/EPIC.TEST') return res({ instrument: { epic: 'EPIC.TEST', name: 'Test', expiry: '-', contractSize: '1', marketId: 'TEST', controlledRiskAllowed: true, currencies: [{ code: 'EUR', isDefault: true }], marginDepositBands: [{ min: 0, max: null, margin: 5 }] }, dealingRules: { minDealSize: { value: 0.1 }, minNormalStopOrLimitDistance: { value: 2, unit: 'POINTS' }, trailingStopsPreference: 'AVAILABLE' }, snapshot: { marketStatus: 'TRADEABLE', bid: 100, offer: 101, scalingFactor: 10000, decimalPlacesFactor: 5 } });
  // EUR/USD Mini come risponde IG dal vivo (4/12/2026): contratto 10000, valuta USD, cambio verso il conto in EUR.
  if (path === '/markets/EPIC.FX') return res({ instrument: { epic: 'EPIC.FX', name: 'EUR/USD Mini', contractSize: '10000', controlledRiskAllowed: true, currencies: [{ code: 'USD', baseExchangeRate: 1.085, isDefault: false }], marginDepositBands: [{ min: 0, max: null, margin: 3.33 }] }, dealingRules: { minDealSize: { unit: 'POINTS', value: 0.04 }, minNormalStopOrLimitDistance: { value: 6, unit: 'POINTS' } }, snapshot: { marketStatus: 'TRADEABLE', bid: 1.08508, offer: 1.08519, scalingFactor: 10000, decimalPlacesFactor: 5 } });
  if (path === '/watchlists' && opts.method === 'GET') return res({ watchlists: [{ id: '123', name: 'La mia watchlist', editable: true, deleteable: false }, { id: 'Major FX', name: 'FX Principali', editable: false, deleteable: false }] });
  if (path === '/watchlists/123' && opts.method === 'GET') return res({ markets: [{ epic: 'EPIC.TEST', instrumentName: 'Test', instrumentType: 'INDICES', marketStatus: 'TRADEABLE', bid: 100, offer: 101, percentageChange: 0.5 }] });
  if (path === '/watchlists' && opts.method === 'POST') return res({ watchlistId: '456', status: 'SUCCESS' });
  const blocked = () => ({ ok: false, status: 403, text: async () => JSON.stringify({ errorCode: 'error.public-api.exceeded-account-allowance' }) });
  if (path === '/watchlists/123' && opts.method === 'PUT' && JSON.parse(opts.body).epic === 'EPIC.BLOCCO') return blocked();
  if (path === '/markets?searchTerm=LIMITE' && !(globalThis.limiteVisto = (globalThis.limiteVisto || 0) + 1, globalThis.limiteVisto > 1)) return blocked();
  if (path.startsWith('/markets?searchTerm=')) return res({ markets: [{ epic: 'EPIC.' + decodeURIComponent(path.split('=')[1]).toUpperCase(), instrumentName: decodeURIComponent(path.split('=')[1]), marketStatus: 'TRADEABLE' }] });
  if (path.startsWith('/watchlists/123')) return res({ status: 'SUCCESS' });
  if (path === '/positions' && opts.method === 'GET') return res({ positions: [
    { position: { dealId: 'D1', direction: 'BUY', size: 0.04, level: 1.12, stopLevel: 1.10, limitLevel: 1.15 }, market: { epic: 'EPIC.TEST', instrumentName: 'Test', bid: 1.13, offer: 1.1302 } },
    { position: { dealId: 'D2', direction: 'SELL', size: 1, level: 1.14 }, market: { epic: 'EPIC.TEST', instrumentName: 'Test', bid: 1.13, offer: 1.1302 } },
    { position: { dealId: 'D3', direction: 'BUY', size: 1, level: 1.12, trailingStopDistance: 20, trailingStep: 2 }, market: { epic: 'EPIC.TEST', instrumentName: 'Test', bid: 1.13, offer: 1.1302 } },
    ...posExtra,
  ] });
  if (path === '/positions/otc' && h._method === 'DELETE' && JSON.parse(opts.body).dealId === 'D2') return { ok: false, status: 400, text: async () => JSON.stringify({ errorCode: 'error.chiusura.simulata' }) };
  if (/^\/positions\/otc\/D\d$/.test(path) && opts.method === 'PUT') return res({ dealReference: 'R1' });
  if (path === '/positions/otc' && opts.body && JSON.parse(opts.body).size === 0.7) return res({ dealReference: 'R2' }); // conferma mai pronta
  if (path === '/positions/otc' || path === '/workingorders/otc' || path === '/workingorders/otc/W1') return res({ dealReference: 'R1' });
  if (path === '/workingorders') return res({ workingOrders: [{ workingOrderData: { dealId: 'W1', direction: 'BUY', orderType: 'LIMIT', orderLevel: 90, orderSize: 0.5, timeInForce: 'GOOD_TILL_CANCELLED', stopDistance: 10 }, marketData: { instrumentName: 'Test', bid: 100, offer: 101 } }] });
  if (path.startsWith('/history/activity?')) return res({ activities: [
    { date: '2026-12-03T12:14:40', epic: 'EPIC.TEST', dealId: 'D1', channel: 'SYSTEM', type: 'POSITION', status: 'ACCEPTED', description: 'Stop scattato', details: { marketName: 'Test', direction: 'SELL', size: 0.04, level: 1.10, actions: [{ actionType: 'POSITION_CLOSED', affectedDealId: 'D1' }] } },
  ] });
  if (path === '/clientsentiment/TEST') return res({ marketId: 'TEST', longPositionPercentage: 62, shortPositionPercentage: 38 });
  if (path.startsWith('/prices/EPIC.TEST?')) return res({ prices: [
    { snapshotTimeUTC: '2026-12-02T00:00:00', openPrice: { bid: 100, ask: 101 }, highPrice: { bid: 110, ask: 111 }, lowPrice: { bid: 90, ask: 91 }, closePrice: { bid: 105, ask: 106 }, lastTradedVolume: 1234 },
  ], metadata: { allowance: { remainingAllowance: 9990, totalAllowance: 10000 } } });
  if (path === '/confirms/R1') return res({ dealStatus: 'ACCEPTED', reason: 'SUCCESS', dealId: 'D1' });
  if (path.startsWith('/history/transactions?')) return res({ transactions: [
    { dateUtc: '2026-12-02T10:00:00', instrumentName: 'US 500', transactionType: 'DEAL', size: '+1', profitAndLoss: 'E12.50', currency: 'E', reference: 'T1' },
    { dateUtc: '2026-12-01T10:00:00', instrumentName: 'Germany 40', transactionType: 'DEAL', size: '-1', profitAndLoss: 'E-20.00', currency: 'E', reference: 'T2' },
    { dateUtc: '2026-12-01T09:00:00', instrumentName: 'Deposito', transactionType: 'DEPO', profitAndLoss: 'E1,000.00', currency: 'E', reference: 'T3' },
  ] });
  return { ok: false, status: 404, text: async () => JSON.stringify({ errorCode: 'non simulato ' + path }) };
};
_test.setConfig({ path: join(tmp, 'strumenti', '.env'), env: 'live', base: 'https://api.ig.com/gateway/deal', apiKey: 'k', identifier: 'u', password: 'p', allowed: ['AAA11'], maxSize: 1 });
mkdirSync(join(tmp, 'strumenti'));
const call = (n, a) => _test.callTool(n, a);
const sent = p => calls.filter(c => c.path === p && c.method !== 'GET');

await ok('ordine a mercato: richiesta corretta', async () => {
  const r = await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, stopDistance: 5 });
  assert.ok(!r.isError, r.content[0].text);
  const c = sent('/positions/otc').at(-1);
  assert.deepEqual([c.method, c.version, c.account, c.body.direction, c.body.size, c.body.orderType, c.body.stopDistance], ['POST', '2', 'AAA11', 'BUY', 0.5, 'MARKET', 5]);
});
await ok('size sotto il minimo: niente invio', async () => {
  const n = sent('/positions/otc').length;
  assert.ok((await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.01 })).isError);
  assert.equal(sent('/positions/otc').length, n);
});
await ok('size oltre IG_MAX_SIZE: niente invio', async () => assert.ok((await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 2 })).isError));
await ok('stop sotto la distanza minima: niente invio', async () => assert.ok((await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, stopDistance: 1 })).isError));
await ok('conto non autorizzato: niente invio', async () => {
  const n = calls.length;
  assert.ok((await call('ig_ordine_mercato', { accountId: 'BBB22', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5 })).isError);
  assert.deepEqual(calls.slice(n).map(c => c.path), ['/accounts']);
});
await ok('ordine LIMIT dal lato sbagliato: niente invio', async () => assert.ok((await call('ig_ordine_pendente', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, type: 'LIMIT', level: 150 })).isError));
await ok('ordine LIMIT corretto', async () => {
  assert.ok(!(await call('ig_ordine_pendente', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, type: 'LIMIT', level: 90 })).isError);
  const c = sent('/workingorders/otc').at(-1);
  assert.deepEqual([c.body.type, c.body.level, c.body.timeInForce], ['LIMIT', 90, 'GOOD_TILL_CANCELLED']);
});
await ok('chiusura: ordine opposto sullo stesso dealId', async () => {
  assert.ok(!(await call('ig_chiudi_posizione', { accountId: 'AAA11', dealId: 'D1' })).isError);
  const c = sent('/positions/otc').at(-1);
  assert.deepEqual([c.method, c._method, c.version, c.body], ['POST', 'DELETE', '1', { dealId: 'D1', direction: 'SELL', size: 0.04, orderType: 'MARKET' }]);
});
await ok('chiusura di un dealId inesistente: niente invio', async () => {
  const n = sent('/positions/otc').length;
  assert.ok((await call('ig_chiudi_posizione', { accountId: 'AAA11', dealId: 'ZZZ' })).isError);
  assert.equal(sent('/positions/otc').length, n);
});
await ok('cancellazione ordine pendente', async () => {
  assert.ok(!(await call('ig_cancella_ordine', { accountId: 'AAA11', dealId: 'W1' })).isError);
  assert.equal(sent('/workingorders/otc/W1').at(-1).method, 'DELETE');
});

await ok('ordine inviato ma conferma persa: lo dice e non invita a riprovare', async () => {
  const r = await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.7 });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /arrivata a IG \(ref R2\).*prima di riprovare/);
});

// --- Registro locale: ogni richiesta di scrittura, anche rifiutata, mai le credenziali
await ok('registro: una riga per ogni scrittura, nessuna per le letture', async () => {
  const righe = readFileSync(registroPath(), 'utf8').trim().split('\n');
  // Prove sopra: mercato ok, 4 mercato rifiutati, 2 pendenti (1 rifiutato), 2 chiusure (1 rifiutata), 1 cancellazione, 1 conferma persa
  assert.equal(righe.length, 11, righe.join('\n'));
  assert.match(righe[0], /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \| live \| ig_ordine_mercato \| \{"accountId":"AAA11".*\| ACCEPTED SUCCESS dealId D1 ref R1$/);
  assert.match(righe[2], /ERRORE Size oltre il limite/);
  assert.match(righe[10], /\| ERRORE .* \| inviato a IG, ref R2$/);
  assert.ok(!/password|"[up]"/i.test(righe.join('\n')), 'nel registro non devono finire credenziali');
  await call('ig_conti', {});
  assert.equal(readFileSync(registroPath(), 'utf8').trim().split('\n').length, 11);
});

// --- Storico: parametri della richiesta e totali separati per tipo
await ok('risultato IG in numero', () => {
  assert.deepEqual(['E12.50', 'E-20.00', '€1,234.56', '-€5', '12,5', '', null, '-'].map(parsePL), [12.5, -20, 1234.56, -5, 12.5, null, null, null]);
});
await ok('storico: richiesta e totali', async () => {
  const r = await call('ig_storico', { accountId: 'AAA11', giorni: 500 });
  assert.ok(!r.isError, r.content[0].text);
  const c = calls.at(-1);
  assert.equal(c.version, '2');
  assert.equal(c.account, 'AAA11');
  const q = new URLSearchParams(c.path.split('?')[1]);
  assert.equal(q.get('type'), 'ALL_DEAL');
  assert.equal(q.get('pageSize'), '0');
  assert.equal(Math.round((new Date(q.get('to')) - new Date(q.get('from'))) / 86400000), 90, 'massimo 90 giorni');
  const out = JSON.parse(r.content[0].text);
  assert.deepEqual(out.totali, { 'DEAL E': { totale: -7.5, movimenti: 2, positivi: 1, negativi: 1 }, 'DEPO E': { totale: 1000, movimenti: 1, positivi: 1, negativi: 0 } });
  assert.equal(out.movimenti.length, 3);
  assert.equal(new URLSearchParams((await call('ig_storico', { tutto: true }), calls.at(-1).path.split('?')[1])).get('type'), 'ALL');
});

// --- Stop e target su posizioni aperte: quello non indicato resta com'e'
const put = () => calls.filter(c => c.method === 'PUT');
await ok('modifica: nuovo stop, target attuale conservato', async () => {
  const r = await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D1', stopLevel: 1.105 });
  assert.ok(!r.isError, r.content[0].text);
  const c = put().at(-1);
  assert.deepEqual([c.path, c.version, c.account], ['/positions/otc/D1', '2', 'AAA11']);
  assert.deepEqual(c.body, { stopLevel: 1.105, limitLevel: 1.15, trailingStop: false, guaranteedStop: false });
  assert.deepEqual(JSON.parse(r.content[0].text).prima, { stop: 1.10, target: 1.15, trailingStop: null });
});
await ok('modifica: togliere il target, stop attuale conservato', async () => {
  assert.ok(!(await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D1', rimuoviTarget: true })).isError);
  assert.deepEqual(put().at(-1).body, { stopLevel: 1.10, limitLevel: null, trailingStop: false, guaranteedStop: false });
});
await ok('modifica: stop e target su una SELL senza livelli', async () => {
  assert.ok(!(await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D2', stopLevel: 1.15, limitLevel: 1.10 })).isError);
  assert.deepEqual([put().at(-1).body.stopLevel, put().at(-1).body.limitLevel], [1.15, 1.10]);
});
await ok('modifica: livelli dal lato sbagliato, trailing, niente da fare: niente invio', async () => {
  const n = put().length;
  for (const a of [
    { dealId: 'D1', stopLevel: 1.14 },          // BUY: stop sopra il bid
    { dealId: 'D1', limitLevel: 1.12 },         // BUY: target sotto il bid
    { dealId: 'D2', stopLevel: 1.12 },          // SELL: stop sotto l'offer
    { dealId: 'D3', stopLevel: 1.11 },          // trailing stop
    { dealId: 'D1' },                           // nessuna modifica
    { dealId: 'D1', stopLevel: 1.1, rimuoviStop: true },
    { dealId: 'ZZZ', stopLevel: 1.1 },
  ]) assert.ok((await call('ig_modifica_posizione', { accountId: 'AAA11', ...a })).isError, JSON.stringify(a));
  assert.equal(put().length, n);
  assert.ok((await call('ig_modifica_posizione', { accountId: 'BBB22', dealId: 'D1', stopLevel: 1.1 })).isError, 'conto non autorizzato');
});

// --- Chiusura parziale
const closes = () => calls.filter(c => c.path === '/positions/otc' && c._method === 'DELETE');
await ok('chiusura parziale: size indicata', async () => {
  const r = await call('ig_chiudi_posizione', { accountId: 'AAA11', dealId: 'D1', size: 0.01 });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(closes().at(-1).body.size, 0.01);
  assert.deepEqual(JSON.parse(r.content[0].text).posizioneChiusa, { direzione: 'BUY', sizeChiusa: 0.01, sizeRimasta: 0.03, livelloApertura: 1.12 });
});
await ok('chiusura parziale oltre la size: niente invio', async () => {
  const n = closes().length;
  assert.ok((await call('ig_chiudi_posizione', { accountId: 'AAA11', dealId: 'D1', size: 0.05 })).isError);
  assert.ok((await call('ig_chiudi_posizione', { accountId: 'AAA11', dealId: 'D1', size: 0 })).isError);
  assert.equal(closes().length, n);
});

// --- Modifica ordine pendente: quello non indicato resta com'e'
await ok('modifica ordine: nuovo livello, stop conservato', async () => {
  const r = await call('ig_modifica_ordine', { accountId: 'AAA11', dealId: 'W1', level: 95, limitDistance: 20 });
  assert.ok(!r.isError, r.content[0].text);
  const c = calls.filter(x => x.path === '/workingorders/otc/W1' && x.method === 'PUT').at(-1);
  assert.equal(c.version, '2');
  assert.deepEqual(c.body, { level: 95, type: 'LIMIT', timeInForce: 'GOOD_TILL_CANCELLED', guaranteedStop: false, stopDistance: 10, limitDistance: 20 });
});
await ok('modifica ordine: togliere lo stop', async () => {
  assert.ok(!(await call('ig_modifica_ordine', { accountId: 'AAA11', dealId: 'W1', rimuoviStop: true })).isError);
  const c = calls.filter(x => x.path === '/workingorders/otc/W1' && x.method === 'PUT').at(-1);
  assert.deepEqual([c.body.level, c.body.stopDistance, c.body.limitDistance], [90, null, null]);
});
await ok('modifica ordine: LIMIT BUY sopra il prezzo, niente da fare, dealId sbagliato: niente invio', async () => {
  const n = calls.filter(x => x.method === 'PUT').length;
  for (const a of [{ dealId: 'W1', level: 150 }, { dealId: 'W1' }, { dealId: 'W1', stopDistance: -1 }, { dealId: 'ZZZ', level: 95 }]) {
    assert.ok((await call('ig_modifica_ordine', { accountId: 'AAA11', ...a })).isError, JSON.stringify(a));
  }
  assert.equal(calls.filter(x => x.method === 'PUT').length, n);
});

// --- Letture nuove
await ok('attivita: richiesta e campi', async () => {
  const r = await call('ig_attivita', { accountId: 'AAA11', giorni: 99, dealId: 'D1' });
  assert.ok(!r.isError, r.content[0].text);
  const c = calls.at(-1);
  const q = new URLSearchParams(c.path.split('?')[1]);
  assert.deepEqual([c.version, q.get('detailed'), q.get('dealId')], ['3', 'true', 'D1']);
  assert.equal(Math.round((new Date(q.get('to')) - new Date(q.get('from'))) / 86400000), 30, 'massimo 30 giorni');
  const a = JSON.parse(r.content[0].text).attivita[0];
  assert.deepEqual([a.canale, a.descrizione, a.azioni, a.livello], ['SYSTEM', 'Stop scattato', ['POSITION_CLOSED'], 1.10]);
});
await ok('sentiment: dal marketId dello strumento', async () => {
  const o = JSON.parse((await call('ig_sentiment', { epic: 'EPIC.TEST' })).content[0].text);
  assert.deepEqual([o.marketId, o.clientiLongPercento, o.clientiShortPercento], ['TEST', 62, 38]);
});
await ok('prezzi storici: candele al prezzo medio e limite IG', async () => {
  const r = await call('ig_prezzi_storici', { epic: 'EPIC.TEST', risoluzione: 'HOUR', candele: 999 });
  const q = new URLSearchParams(calls.at(-1).path.split('?')[1]);
  assert.deepEqual([calls.at(-1).version, q.get('resolution'), q.get('max'), q.get('pageSize')], ['3', 'HOUR', '200', '0']);
  const o = JSON.parse(r.content[0].text);
  assert.deepEqual(o.candele[0], { data: '2026-12-02T00:00:00', apertura: 100.5, massimo: 110.5, minimo: 90.5, chiusura: 105.5, volume: 1234 });
  assert.equal(o.datiStoriciRimasti, 9990);
});

// --- Chiudi tutte: anteprima, codice monouso, posizioni cambiate, un errore non ferma le altre
const ultimaRiga = () => readFileSync(registroPath(), 'utf8').trim().split('\n').at(-1);
await ok('chiudi tutte: anteprima senza chiusure', async () => {
  const n = closes().length;
  const o = JSON.parse((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11' })).content[0].text);
  assert.equal(o.anteprima, true);
  assert.equal(o.numero, 3);
  assert.match(o.codice, /^\d{6}$/);
  assert.equal(closes().length, n);
  assert.match(ultimaRiga(), /ANTEPRIMA 3 posizioni, nessuna chiusura$/);
});
await ok('chiudi tutte: codice sbagliato o posizioni cambiate: niente chiusure', async () => {
  const n = closes().length;
  assert.match((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11', codice: '000000' })).content[0].text, /non valido o scaduto/);
  const { codice } = JSON.parse((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11' })).content[0].text);
  posExtra.push({ position: { dealId: 'D9', direction: 'BUY', size: 1, level: 1 }, market: { instrumentName: 'Nuova' } });
  assert.match((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11', codice })).content[0].text, /cambiat/);
  posExtra.length = 0;
  assert.match((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11', codice })).content[0].text, /non valido o scaduto/, 'il codice e\' monouso');
  assert.equal(closes().length, n);
});
await ok('chiudi tutte: con il codice chiude una per una, e un errore non ferma le altre', async () => {
  const { codice } = JSON.parse((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11' })).content[0].text);
  const n = closes().length;
  const o = JSON.parse((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11', codice })).content[0].text);
  assert.deepEqual(closes().slice(n).map(c => [c.body.dealId, c.body.direction, c.body.size]), [['D1', 'SELL', 0.04], ['D2', 'BUY', 1], ['D3', 'SELL', 1]]);
  assert.deepEqual([o.chiuse, o.totale, o.esiti[1].esito, o.esiti[1].motivo], [2, 3, 'Errore', 'error.chiusura.simulata']);
  assert.ok(o.nota);
  assert.match(ultimaRiga(), /chiuse 2\/3: D1 ACCEPTED .*; D2 Errore error\.chiusura\.simulata; D3 ACCEPTED/);
});

// --- 0.3.0: stop e target in punti o prezzo, garantito, trailing, scadenza
const lastPost = p => calls.filter(c => c.path === p && c.method === 'POST' && !c._method).at(-1);
await ok('apertura: stop come prezzo e target in punti', async () => {
  const r = await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, stopLevel: 95, limitDistance: 40 });
  assert.ok(!r.isError, r.content[0].text);
  const b = lastPost('/positions/otc').body;
  assert.deepEqual([b.stopLevel, b.stopDistance, b.limitDistance, b.limitLevel, b.guaranteedStop], [95, undefined, 40, undefined, false]);
});
await ok('apertura: stop garantito e trailing stop', async () => {
  assert.ok(!(await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, stopDistance: 30, stopGarantito: true })).isError);
  assert.equal(lastPost('/positions/otc').body.guaranteedStop, true);
  assert.ok(!(await call('ig_ordine_mercato', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'SELL', size: 0.5, stopDistance: 30, trailingStop: true, trailingStopIncrement: 5 })).isError);
  const b = lastPost('/positions/otc').body;
  assert.deepEqual([b.trailingStop, b.trailingStopIncrement, b.stopDistance, b.guaranteedStop], [true, 5, 30, false]);
});
await ok('apertura: combinazioni sbagliate, niente invio', async () => {
  const n = calls.filter(c => c.path === '/positions/otc').length;
  const base = { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5 };
  for (const a of [
    { stopLevel: 102 },                                    // BUY: stop sopra l'ingresso
    { limitLevel: 99 },                                    // BUY: target sotto l'ingresso
    { stopLevel: 95, stopDistance: 10 },                   // due formati insieme
    { stopGarantito: true },                               // garantito senza stop
    { trailingStop: true, stopDistance: 10 },              // trailing senza passo
    { trailingStop: true, stopLevel: 95, trailingStopIncrement: 2 }, // trailing con stop come prezzo
    { trailingStop: true, stopDistance: 10, trailingStopIncrement: 2, stopGarantito: true },
  ]) assert.ok((await call('ig_ordine_mercato', { ...base, ...a })).isError, JSON.stringify(a));
  assert.equal(calls.filter(c => c.path === '/positions/otc').length, n);
});
await ok('pendente: scadenza e niente trailing', async () => {
  assert.ok(!(await call('ig_ordine_pendente', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, type: 'LIMIT', level: 90, scadenza: '2099-01-01T10:00', stopLevel: 85 })).isError);
  const b = lastPost('/workingorders/otc').body;
  assert.deepEqual([b.timeInForce, b.goodTillDate, b.stopLevel], ['GOOD_TILL_DATE', parseExpiry('2099-01-01T10:00'), 85]);
  assert.ok((await call('ig_ordine_pendente', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, type: 'LIMIT', level: 90, stopDistance: 10, trailingStop: true, trailingStopIncrement: 2 })).isError);
  assert.ok((await call('ig_ordine_pendente', { accountId: 'AAA11', epic: 'EPIC.TEST', direction: 'BUY', size: 0.5, type: 'LIMIT', level: 90, scadenza: '2001-01-01' })).isError);
});
await ok('scadenza: formato IG in UTC', () => {
  const d = new Date('2099-01-01T10:00');
  const p = n => String(n).padStart(2, '0');
  assert.equal(parseExpiry('2099-01-01T10:00'), `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`);
  assert.equal(parseExpiry('2099-01-01'), parseExpiry('2099-01-01T23:59'));
  assert.throws(() => parseExpiry('domani'));
});

// --- Modifica posizione: punti dall'apertura, trailing
const lastPut = p => calls.filter(c => c.path === p && c.method === 'PUT').at(-1);
await ok('modifica posizione: stop e target in punti dal prezzo di apertura', async () => {
  const r = await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D1', stopDistance: 50, limitDistance: 200 });
  assert.ok(!r.isError, r.content[0].text);
  assert.deepEqual(lastPut('/positions/otc/D1').body, { stopLevel: 1.115, limitLevel: 1.14, trailingStop: false, guaranteedStop: false });
});
await ok('modifica posizione: mettere un trailing stop su una SELL', async () => {
  assert.ok(!(await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D2', trailingStopDistance: 30, trailingStopIncrement: 5 })).isError);
  assert.deepEqual(lastPut('/positions/otc/D2').body, { stopLevel: 1.1332, limitLevel: null, trailingStop: true, trailingStopDistance: 30, trailingStopIncrement: 5, guaranteedStop: false });
});
await ok('modifica posizione con trailing: target cambiato, trailing conservato; poi tolto', async () => {
  assert.ok(!(await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D3', limitLevel: 1.2 })).isError);
  assert.deepEqual(lastPut('/positions/otc/D3').body, { stopLevel: null, limitLevel: 1.2, trailingStop: true, trailingStopDistance: 20, trailingStopIncrement: 2, guaranteedStop: false });
  assert.ok(!(await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D3', rimuoviTrailing: true, stopLevel: 1.11 })).isError);
  assert.deepEqual(lastPut('/positions/otc/D3').body, { stopLevel: 1.11, limitLevel: null, trailingStop: false, guaranteedStop: false });
  assert.ok((await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D1', rimuoviTrailing: true })).isError, 'D1 non ha trailing');
  assert.ok((await call('ig_modifica_posizione', { accountId: 'AAA11', dealId: 'D2', trailingStopDistance: 30 })).isError, 'manca il passo');
});

// --- Modifica pendente: prezzo, scadenza, garantito
await ok('modifica pendente: stop come prezzo, scadenza, stop garantito', async () => {
  assert.ok(!(await call('ig_modifica_ordine', { accountId: 'AAA11', dealId: 'W1', stopLevel: 85, scadenza: '2099-01-01' })).isError);
  const b = lastPut('/workingorders/otc/W1').body;
  assert.deepEqual([b.stopLevel, 'stopDistance' in b, b.timeInForce, b.goodTillDate], [85, false, 'GOOD_TILL_DATE', parseExpiry('2099-01-01')]);
  assert.ok(!(await call('ig_modifica_ordine', { accountId: 'AAA11', dealId: 'W1', stopGarantito: true })).isError);
  assert.deepEqual([lastPut('/workingorders/otc/W1').body.guaranteedStop, lastPut('/workingorders/otc/W1').body.stopDistance], [true, 10]);
  assert.ok(!(await call('ig_modifica_ordine', { accountId: 'AAA11', dealId: 'W1', rimuoviScadenza: true })).isError);
  assert.equal(lastPut('/workingorders/otc/W1').body.timeInForce, 'GOOD_TILL_CANCELLED');
  assert.ok((await call('ig_modifica_ordine', { accountId: 'AAA11', dealId: 'W1', stopLevel: 95 })).isError, 'BUY: stop sopra l\'ingresso');
  assert.ok((await call('ig_modifica_ordine', { accountId: 'AAA11', dealId: 'W1', rimuoviStop: true, stopGarantito: true })).isError, 'garantito senza stop');
});

// --- Risultato in corso e calcolatore di size
await ok('risultato in corso: EUR/USD Mini come lo storico IG', () => {
  const mk = { instrument: { contractSize: '10000', currencies: [{ code: 'USD', baseExchangeRate: 1.0917 }] }, snapshot: { scalingFactor: 10000 } };
  assert.deepEqual(unrealizedPL({ direction: 'BUY', level: 1.08255, size: 0.04 }, { bid: 1.08266 }, mk, { currency: 'EUR' }), { punti: 1.1, risultato: 0.04 });
  assert.deepEqual(unrealizedPL({ direction: 'SELL', level: 1.08593, size: 0.04 }, { offer: 1.08558 }, mk, { currency: 'EUR' }), { punti: 3.5, risultato: 0.13 });
  assert.equal(unrealizedPL({ direction: 'BUY', level: 1, size: 1 }, {}, mk, { currency: 'EUR' }), null);
});
await ok('posizioni: risultato per posizione e totale', async () => {
  const o = JSON.parse((await call('ig_posizioni', { accountId: 'AAA11' })).content[0].text);
  assert.equal(o.valutaConto, 'EUR');
  assert.deepEqual(o.posizioni.map(p => p.risultatoStimato), [0, 0.01, 0.01]);
  assert.equal(o.risultatoTotaleStimato, 0.02);
  assert.equal(o.posizioni[2].trailingStop, 20);
});
await ok('calcolatore di size: arrotonda per difetto e avvisa sui limiti', async () => {
  let o = JSON.parse((await call('ig_calcola_size', { epic: 'EPIC.FX', accountId: 'AAA11', rischio: 50, stopDistance: 20 })).content[0].text);
  assert.deepEqual([o.perditaPerUnContratto, o.sizeCalcolata, o.perditaSeScattaLoStop], [18.43, 2.71, 49.95]);
  assert.match(o.attenzione, /limite/); // IG_MAX_SIZE = 1 nelle prove
  o = JSON.parse((await call('ig_calcola_size', { epic: 'EPIC.FX', accountId: 'AAA11', rischio: 0.5, stopDistance: 20 })).content[0].text);
  assert.match(o.attenzione, /sotto il minimo/);
  o = JSON.parse((await call('ig_calcola_size', { epic: 'EPIC.FX', accountId: 'AAA11', rischio: 10, stopLevel: 1.08319, direction: 'BUY' })).content[0].text);
  assert.deepEqual([o.stopPunti, o.sizeCalcolata], [20, 0.54]);
  assert.ok((await call('ig_calcola_size', { epic: 'EPIC.FX', accountId: 'AAA11', rischio: 10, stopLevel: 1.09, direction: 'BUY' })).isError);
  assert.ok((await call('ig_calcola_size', { epic: 'EPIC.FX', accountId: 'AAA11', rischio: 10 })).isError);
});

// --- Cancella tutti i pendenti e watchlist
await ok('cancella tutti: anteprima, codice, cancellazione', async () => {
  const pre = JSON.parse((await call('ig_cancella_tutti_ordini', { accountId: 'AAA11' })).content[0].text);
  assert.equal(pre.numero, 1);
  assert.match(ultimaRiga(), /ANTEPRIMA 1 ordini, nessuna cancellazione$/);
  assert.match((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11', codice: pre.codice })).content[0].text, /non valido/, 'un codice degli ordini non vale per le posizioni');
  const pre2 = JSON.parse((await call('ig_cancella_tutti_ordini', { accountId: 'AAA11' })).content[0].text);
  const n = calls.filter(c => c.method === 'DELETE' && c.path === '/workingorders/otc/W1').length;
  const o = JSON.parse((await call('ig_cancella_tutti_ordini', { accountId: 'AAA11', codice: pre2.codice })).content[0].text);
  assert.deepEqual([o.cancellati, o.totale], [1, 1]);
  assert.equal(calls.filter(c => c.method === 'DELETE' && c.path === '/workingorders/otc/W1').length, n + 1);
  assert.match(ultimaRiga(), /cancellati 1\/1: W1 ACCEPTED/);
});
await ok('watchlist: elenco, contenuto, crea, aggiungi, togli, cancella', async () => {
  const l = JSON.parse((await call('ig_watchlist', {})).content[0].text);
  assert.deepEqual(l.watchlist.map(w => [w.watchlistId, w.diSistema]), [['123', false], ['Major FX', true]]);
  assert.equal(JSON.parse((await call('ig_watchlist', { watchlistId: '123' })).content[0].text).strumenti[0].epic, 'EPIC.TEST');
  assert.equal(JSON.parse((await call('ig_modifica_watchlist', { azione: 'crea', nome: 'Mia', epics: ['EPIC.TEST'] })).content[0].text).watchlistId, '456');
  assert.deepEqual(calls.at(-1).body, { name: 'Mia', epics: ['EPIC.TEST'] });
  assert.ok(!(await call('ig_modifica_watchlist', { azione: 'aggiungi', watchlistId: '123', epic: 'EPIC.FX' })).isError);
  assert.deepEqual([calls.at(-1).method, calls.at(-1).body], ['PUT', { epic: 'EPIC.FX' }]);
  assert.ok(!(await call('ig_modifica_watchlist', { azione: 'togli', watchlistId: '123', epic: 'EPIC.FX' })).isError);
  assert.deepEqual([calls.at(-1).method, calls.at(-1).path], ['DELETE', '/watchlists/123/EPIC.FX']);
  assert.ok(!(await call('ig_modifica_watchlist', { azione: 'cancella', watchlistId: '123' })).isError);
  assert.deepEqual([calls.at(-1).method, calls.at(-1).path], ['DELETE', '/watchlists/123']);
  assert.match(ultimaRiga(), /ig_modifica_watchlist .* SUCCESS/);
  assert.ok((await call('ig_modifica_watchlist', { azione: 'aggiungi', watchlistId: '123' })).isError, 'manca l\'epic');
});

// --- 0.3.1: limite di richieste IG
await ok('freno: vicino al limite aspetta invece di farsi bloccare', async () => {
  Object.assign(tuning, { nonTrading: 2, windowMs: 300, maxWaitMs: 1000 });
  _test.resetRate();
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) await _test.ig('GET', '/accounts');
  assert.ok(Date.now() - t0 >= 250, 'la terza richiesta doveva aspettare');
  Object.assign(tuning, TUNING_PROVE);
});
await ok('freno: se l\'attesa e\' troppo lunga si ferma con un messaggio chiaro', async () => {
  Object.assign(tuning, { nonTrading: 1, windowMs: 5000, maxWaitMs: 100 });
  _test.resetRate();
  const r = await call('ig_cerca_strumento', { query: 'freno' }); // conti gia' in sessione: una sola richiesta, che passa
  assert.ok(!r.isError, r.content[0].text);
  const r2 = await call('ig_cerca_strumento', { query: 'altro' });
  assert.match(r2.content[0].text, /Troppe richieste a IG.*Riprova tra circa \d+ secondi/);
  Object.assign(tuning, TUNING_PROVE);
  _test.resetRate();
});
await ok('ordini e letture hanno limiti separati', async () => {
  Object.assign(tuning, { nonTrading: 1, windowMs: 5000, maxWaitMs: 100 });
  _test.resetRate();
  _test.sent.nonTrading.push(Date.now()); // letture gia' al limite
  await assert.rejects(_test.ig('GET', '/accounts'), /Troppe richieste/);
  await _test.ig('DELETE', '/workingorders/otc/W1', { version: '2' }); // un ordine passa lo stesso
  Object.assign(tuning, TUNING_PROVE);
  _test.resetRate();
});
await ok('blocco di IG su una lettura: riprova da sola una volta', async () => {
  const r = await call('ig_cerca_strumento', { query: 'LIMITE' });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(calls.filter(c => c.path === '/markets?searchTerm=LIMITE').length, 2);
  _test.resetRate();
});
await ok('memoria: regole dello strumento e conti non riletti dentro la stessa operazione', async () => {
  Object.assign(tuning, { cache: true });
  _test.clearCache();
  const n = c => calls.filter(x => x.path === c).length;
  const [m0, a0] = [n('/markets/EPIC.TEST'), n('/accounts')];
  await call('ig_dettagli_strumento', { epic: 'EPIC.TEST', accountId: 'AAA11', size: 0.5 });
  await call('ig_dettagli_strumento', { epic: 'EPIC.TEST', accountId: 'AAA11', size: 1 });
  assert.deepEqual([n('/markets/EPIC.TEST') - m0, n('/accounts') - a0], [1, 1]);
  await call('ig_conti', {}); // i saldi invece sempre aggiornati
  assert.equal(n('/accounts') - a0, 2);
  await call('ig_cerca_strumento', { query: 'ricordami' }); await call('ig_cerca_strumento', { query: 'Ricordami' });
  assert.equal(n('/markets?searchTerm=ricordami') + n('/markets?searchTerm=Ricordami'), 1);
  Object.assign(tuning, TUNING_PROVE);
});
await ok('ricerca multipla: piu\' nomi in una chiamata', async () => {
  const o = JSON.parse((await call('ig_cerca_strumento', { queries: ['apple', 'tesla'] })).content[0].text);
  assert.deepEqual(Object.keys(o.risultati), ['apple', 'tesla']);
  assert.equal(o.risultati.tesla[0].epic, 'EPIC.TESLA');
});
await ok('watchlist: piu\' titoli insieme, e uno stop pulito se IG blocca', async () => {
  let o = JSON.parse((await call('ig_modifica_watchlist', { azione: 'aggiungi', watchlistId: '123', epics: ['EPIC.TEST', 'EPIC.FX'] })).content[0].text);
  assert.deepEqual([o.stato, o.fatti], ['SUCCESS', ['EPIC.TEST', 'EPIC.FX']]);
  o = JSON.parse((await call('ig_modifica_watchlist', { azione: 'aggiungi', watchlistId: '123', epics: ['EPIC.TEST', 'EPIC.BLOCCO', 'EPIC.FX'] })).content[0].text);
  assert.deepEqual([o.stato, o.fatti, o.mancanti], ['PARZIALE', ['EPIC.TEST'], ['EPIC.BLOCCO', 'EPIC.FX']]);
  assert.equal(calls.filter(c => c.method === 'PUT' && c.body?.epic === 'EPIC.BLOCCO').length, 1, 'le scritture non si ripetono da sole');
  _test.resetRate();
});
await ok('watchlist: nome con trattino rifiutato prima di chiamare IG, crea con tutti gli epic', async () => {
  const n = calls.length;
  assert.match((await call('ig_modifica_watchlist', { azione: 'crea', nome: 'Graham Net-Net' })).content[0].text, /solo lettere, numeri e spazi/);
  assert.equal(calls.length, n);
  assert.ok(!(await call('ig_modifica_watchlist', { azione: 'crea', nome: 'Magic Formula 30', epics: ['EPIC.TEST', 'EPIC.FX', 'EPIC.TEST'] })).isError);
  assert.deepEqual(calls.at(-1).body, { name: 'Magic Formula 30', epics: ['EPIC.TEST', 'EPIC.FX'] });
});

// --- Protocollo MCP su stdio (senza configurazione: nessuna chiamata a IG)
await ok('protocollo: initialize, tools/list, errore di configurazione', () => new Promise((done, fail) => {
  const p = spawn(process.execPath, [server, '--config', join(tmp, 'assente.env')], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', d => (out += d));
  const send = m => p.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ig_conti', arguments: {} } });
  setTimeout(() => {
    p.kill();
    try {
      const msgs = out.trim().split('\n').map(l => JSON.parse(l));
      const byId = Object.fromEntries(msgs.map(m => [m.id, m]));
      assert.equal(byId[1].result.serverInfo.name, 'ig-orders');
      assert.equal(byId[2].result.tools.length, 20);
      assert.equal(byId[2].result.tools.filter(t => !t.annotations.readOnlyHint).length, 9);
      assert.deepEqual(byId[2].result.tools.filter(t => t.annotations.destructiveHint).map(t => t.name), ['ig_chiudi_tutte_posizioni', 'ig_cancella_tutti_ordini']);
      assert.ok(byId[3].result.isError && /setup/.test(byId[3].result.content[0].text));
      done();
    } catch (e) { fail(e); }
  }, 1500);
}));

// --- Estensione di Claude (.mcpb): credenziali dalle variabili d'ambiente che passa Claude
const daApp = (extra = {}) => ({ IG_ORDERS_DA_APP: '1', IG_API_KEY: 'K1', IG_IDENTIFIER: 'u1', IG_PASSWORD: 'p1', ...extra });
await ok('estensione: credenziali da Claude, il file .env non conta', () => {
  const c = loadConfig(['', '', join(tmp, 'non-esiste.env')], daApp({ IG_LIVE: 'false', IG_ALLOWED_ACCOUNTS: ' AAA11, BBB22 ', IG_MAX_SIZE: '0,5' }), tmp);
  assert.equal(c.error, undefined);
  assert.equal(c.env, 'demo');
  assert.equal(c.base, 'https://demo-api.ig.com/gateway/deal');
  assert.deepEqual([c.apiKey, c.identifier, c.password], ['K1', 'u1', 'p1']);
  assert.deepEqual(c.allowed, ['AAA11', 'BBB22']);
  assert.equal(c.maxSize, 0.5);
  assert.equal(c.dir, join(tmp, 'ig-orders'));
});
await ok('estensione: conto reale acceso = live', () => assert.equal(loadConfig([], daApp({ IG_LIVE: 'true' }), tmp).env, 'live'));
await ok('estensione: campi facoltativi vuoti o segnaposto non sostituiti = non impostati', () => {
  const c = loadConfig([], daApp({ IG_LIVE: '${user_config.conto_reale}', IG_ALLOWED_ACCOUNTS: '${user_config.conti_permessi}', IG_MAX_SIZE: '' }), tmp);
  assert.equal(c.env, 'demo');
  assert.deepEqual(c.allowed, []);
  assert.equal(c.maxSize, null);
});
await ok('estensione: credenziale mancante, il messaggio porta alle impostazioni di Claude', () => {
  const c = loadConfig([], daApp({ IG_PASSWORD: '${user_config.password}', IG_API_KEY: ' ' }), tmp);
  assert.match(c.error, /mancano: chiave API, password\. In Claude: Impostazioni > Estensioni > ig-orders > Configura/);
  assert.ok(!/npx|setup/.test(c.error));
});
await ok('estensione: il registro va in ig-orders nella cartella utente', () => {
  _test.setConfig(loadConfig([], daApp(), tmp));
  assert.equal(registroPath(), join(tmp, 'ig-orders', 'registro-operazioni.log'));
});
await ok('estensione: manifest coerente con server e package.json', async () => {
  const root = join(dirname(server));
  const { manifest } = await import(pathToFileURL(join(root, 'distribuzione', 'mcpb', 'crea.mjs')).href);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.tools.length, 20);
  assert.equal(manifest.server.mcp_config.env.IG_ORDERS_DA_APP, '1');
  for (const v of Object.values(manifest.server.mcp_config.env)) {
    const k = v.match(/^\$\{user_config\.(\w+)\}$/)?.[1];
    if (k) assert.ok(manifest.user_config[k], `user_config.${k} non definito`);
  }
  for (const k of ['api_key', 'password']) assert.equal(manifest.user_config[k].sensitive, true);
  assert.equal(manifest.user_config.username.sensitive, undefined);
});
await ok('estensione: server avviato come lo avvia Claude, senza password', () => new Promise((done, fail) => {
  const env = { ...process.env, ...daApp({ IG_PASSWORD: '${user_config.password}' }) };
  const p = spawn(process.execPath, [server], { stdio: ['pipe', 'pipe', 'pipe'], env });
  let out = '';
  p.stdout.on('data', d => (out += d));
  const send = m => p.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ig_conti', arguments: {} } });
  setTimeout(() => {
    p.kill();
    try {
      const byId = Object.fromEntries(out.trim().split('\n').map(l => JSON.parse(l)).map(m => [m.id, m]));
      assert.equal(byId[2].result.tools.length, 20);
      assert.ok(byId[3].result.isError && /Estensioni > ig-orders > Configura/.test(byId[3].result.content[0].text), byId[3].result.content[0].text);
      done();
    } catch (e) { fail(e); }
  }, 1500);
}));

// --- Argomenti: il percorso del file e' posizionale (npx intercetta le opzioni --qualcosa)
await ok('argomenti', () => {
  const p = a => parseArgs(['node', 'server.mjs', ...a]);
  assert.deepEqual(p([]), { command: 'serve', explicit: false, file: DEFAULT_CONFIG, unknown: null });
  assert.deepEqual(p(['setup', 'C:\\x\\.env']), { command: 'setup', explicit: true, file: 'C:\\x\\.env', unknown: null });
  assert.deepEqual(p(['test', '--file', 'y.env']), { command: 'test', explicit: true, file: 'y.env', unknown: null });
  assert.deepEqual(p(['installa']), { command: 'installa', explicit: true, file: DEFAULT_CONFIG, unknown: null });
  assert.equal(p(['chatgpt']).command, 'chatgpt');
  assert.equal(p(['boh']).unknown, 'boh');
});
await ok('comandi da mostrare: npx oppure il programma compilato', () => {
  assert.equal(selfCmd('test'), 'npx -y ig-orders-mcp test');
  assert.equal(selfCmd('setup', 'C:\\x\\ig.env'), 'npx -y ig-orders-mcp setup "C:\\x\\ig.env"');
  assert.equal(selfCmd('claude', DEFAULT_CONFIG, true, 'C:\\Programmi\\ig-orders-mcp.exe'), '"C:\\Programmi\\ig-orders-mcp.exe" claude');
  assert.equal(COMPILED, false, 'con node non e\' il programma compilato');
});

// --- Setup guidato con risposte incollate tutte insieme
const runSetup = (file, input) => new Promise(done => {
  const p = spawn(process.execPath, [server, 'setup', file], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', d => (out += d));
  p.on('close', code => done({ code, out }));
  p.stdin.end(input);
});
await ok('setup: risposte incollate, ambiente sbagliato poi corretto', async () => {
  const file = join(tmp, 'setup', '.env');
  const r = await runSetup(file, 'boh\nlive\nKEY123\nutente\npass\nAAA11, BBB22\n0,5\n');
  assert.equal(r.code, 0, r.out);
  const c = loadConfig(['', '', '--file', file]);
  assert.deepEqual([c.env, c.apiKey, c.identifier, c.password, c.allowed, c.maxSize], ['live', 'KEY123', 'utente', 'pass', ['AAA11', 'BBB22'], 0.5]);
  assert.ok(!r.out.includes('pass\n'), 'la password non deve comparire');
});
await ok('setup: risposte incomplete, nessun file', async () => {
  const file = join(tmp, 'incompleto', '.env');
  const r = await runSetup(file, 'demo\nKEY\n');
  assert.equal(r.code, 1);
  assert.match(loadConfig(['', '', '--file', file]).error, /non trovato/);
});

// --- Comando "claude": aggiunge il server senza toccare gli altri, con copia di sicurezza
const runClaude = (cfgFile, claudeFile) => new Promise(done => {
  const p = spawn(process.execPath, [server, 'claude', cfgFile], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, IG_CLAUDE_CONFIG: claudeFile } });
  let out = '';
  p.stdout.on('data', d => (out += d));
  p.on('close', code => done({ code, out }));
});
await ok('claude: aggiunge ig-orders e conserva gli altri server', async () => {
  const cfgFile = join(tmp, 'setup', '.env');
  const claudeFile = join(tmp, 'claude_desktop_config.json');
  writeFileSync(claudeFile, '﻿' + JSON.stringify({ mcpServers: { forecaster: { command: 'x', args: ['y'] } }, altro: 1 }));
  const r = await runClaude(cfgFile, claudeFile);
  assert.equal(r.code, 0, r.out);
  const d = JSON.parse(readFileSync(claudeFile, 'utf8'));
  assert.deepEqual(d.mcpServers.forecaster, { command: 'x', args: ['y'] });
  assert.equal(d.altro, 1);
  assert.deepEqual(d.mcpServers['ig-orders'], claudeServerEntry(cfgFile));
  assert.ok(readdirSync(tmp).some(n => n.startsWith('claude_desktop_config.json.bak-')), 'manca la copia di sicurezza');
});
await ok('claude: JSON rotto, file non toccato', async () => {
  const claudeFile = join(tmp, 'rotto.json');
  writeFileSync(claudeFile, '{ "mcpServers": ');
  const r = await runClaude(join(tmp, 'setup', '.env'), claudeFile);
  assert.equal(r.code, 1);
  assert.equal(readFileSync(claudeFile, 'utf8'), '{ "mcpServers": ');
});
await ok('claude: senza setup non configura', async () => {
  const claudeFile = join(tmp, 'vuoto.json');
  writeFileSync(claudeFile, '');
  const r = await runClaude(join(tmp, 'nessuno', '.env'), claudeFile);
  assert.equal(r.code, 1);
  assert.match(r.out, /setup/);
  assert.equal(readFileSync(claudeFile, 'utf8'), '');
});
await ok('claude: comando per sistema', () => {
  assert.deepEqual(claudeServerEntry(DEFAULT_CONFIG, 'win32'), { command: 'cmd', args: ['/c', 'npx', '-y', 'ig-orders-mcp'] });
  assert.deepEqual(claudeServerEntry(DEFAULT_CONFIG, 'darwin'), { command: '/bin/zsh', args: ['-lc', 'npx -y ig-orders-mcp'] });
  assert.deepEqual(claudeServerEntry('/a b/x.env', 'darwin').args, ['-lc', "npx -y ig-orders-mcp 'serve' '/a b/x.env'"]);
  // Programma compilato: percorso diretto, su ogni sistema, senza npx ne' shell.
  assert.deepEqual(claudeServerEntry(DEFAULT_CONFIG, 'win32', 'C:\\x\\ig-orders-mcp.exe'), { command: 'C:\\x\\ig-orders-mcp.exe', args: [] });
  assert.deepEqual(claudeServerEntry('/a b/x.env', 'darwin', '/Users/u/ig-orders-mcp'), { command: '/Users/u/ig-orders-mcp', args: ['serve', '/a b/x.env'] });
});

// --- Installazione guidata: IG simulato caricato prima del server (--import), nessuna rete
const fakeIg = join(tmp, 'ig-finto.mjs');
writeFileSync(fakeIg, `globalThis.fetch = async (url, opts) => {
  const res = (o, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(o) });
  if (url.endsWith('/session')) return JSON.parse(opts.body).identifier === 'sbagliato'
    ? res({ errorCode: 'error.security.invalid-details' }, 401)
    : res({ oauthToken: { access_token: 'a', refresh_token: 'r', expires_in: '1800' }, accountId: 'AAA11' });
  if (url.endsWith('/accounts')) return res({ accounts: [{ accountId: 'AAA11', accountName: 'CFD', currency: 'EUR', balance: { balance: 100, available: 100 } }] });
  return res({ errorCode: 'non simulato' }, 404);
};
`);
const runInstalla = (file, input, extraEnv = {}) => new Promise(done => {
  const p = spawn(process.execPath, ['--import', pathToFileURL(fakeIg).href, server, 'installa', file], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } });
  let out = '';
  p.stdout.on('data', d => (out += d));
  p.on('close', code => done({ code, out }));
  p.stdin.end(input);
});
await ok('installa: da zero, credenziali + prova + valori per ChatGPT in un\'unica sessione', async () => {
  const file = join(tmp, 'installa', '.env');
  const r = await runInstalla(file, 'live\nKEY9\nutente\nsegreta\n\n\n2\n');
  assert.equal(r.code, 0, r.out);
  assert.equal(loadConfig(['', '', '--file', file]).apiKey, 'KEY9');
  assert.match(r.out, /== 2 di 3[\s\S]*AAA11[\s\S]*== 3 di 3/);
  assert.match(r.out, /Comando da lanciare: {2}(cmd|\/bin\/zsh|npx)/);
  assert.match(r.out, /Se lo strumento ig-orders non c'e', fermati/);
  assert.ok(!r.out.includes('segreta'), 'la password non deve comparire');
});
await ok('installa: configurazione gia\' presente, collega Claude senza richiedere le credenziali', async () => {
  const file = join(tmp, 'installa', '.env');
  const claudeFile = join(tmp, 'claude-installa.json');
  writeFileSync(claudeFile, '{}');
  const r = await runInstalla(file, '\n1\n', { IG_CLAUDE_CONFIG: claudeFile });
  assert.equal(r.code, 0, r.out);
  assert.ok(!/Ambiente: scrivi demo/.test(r.out), 'non doveva rifare il setup');
  assert.deepEqual(JSON.parse(readFileSync(claudeFile, 'utf8')).mcpServers['ig-orders'], claudeServerEntry(file));
});
await ok('installa: prova fallita, si ferma prima di collegare le app', async () => {
  const file = join(tmp, 'installa-ko', '.env');
  const claudeFile = join(tmp, 'claude-ko.json');
  writeFileSync(claudeFile, '{}');
  const r = await runInstalla(file, 'demo\nKEY\nsbagliato\npw\n\n\n1\n', { IG_CLAUDE_CONFIG: claudeFile });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /invalid-details[\s\S]*La prova non e' riuscita/);
  assert.equal(readFileSync(claudeFile, 'utf8'), '{}', 'Claude non doveva essere toccato');
});

console.log(`\n${passed} prove superate.`);
