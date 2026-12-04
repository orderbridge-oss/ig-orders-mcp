// Prove senza rete e senza credenziali: IG simulato, nessuna chiamata vera.
// Esegui con: npm test
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const server = join(dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
const { estimateMargin, loadConfig, parseArgs, claudeServerEntry, parsePL, registroPath, DEFAULT_CONFIG, _test } = await import(pathToFileURL(server).href);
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
  if (path === '/markets/EPIC.TEST') return res({ instrument: { epic: 'EPIC.TEST', name: 'Test', expiry: '-', contractSize: '1', marketId: 'TEST', currencies: [{ code: 'EUR', isDefault: true }], marginDepositBands: [{ min: 0, max: null, margin: 5 }] }, dealingRules: { minDealSize: { value: 0.1 }, minNormalStopOrLimitDistance: { value: 2, unit: 'POINTS' } }, snapshot: { marketStatus: 'TRADEABLE', bid: 100, offer: 101 } });
  if (path === '/positions' && opts.method === 'GET') return res({ positions: [
    { position: { dealId: 'D1', direction: 'BUY', size: 0.04, level: 1.12, stopLevel: 1.10, limitLevel: 1.15 }, market: { epic: 'EPIC.TEST', instrumentName: 'Test', bid: 1.13, offer: 1.1302 } },
    { position: { dealId: 'D2', direction: 'SELL', size: 1, level: 1.14 }, market: { epic: 'EPIC.TEST', instrumentName: 'Test', bid: 1.13, offer: 1.1302 } },
    { position: { dealId: 'D3', direction: 'BUY', size: 1, level: 1.12, trailingStopDistance: 20 }, market: { epic: 'EPIC.TEST', instrumentName: 'Test', bid: 1.13, offer: 1.1302 } },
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
  assert.deepEqual(JSON.parse(r.content[0].text).prima, { stop: 1.10, target: 1.15 });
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
  assert.match((await call('ig_chiudi_tutte_posizioni', { accountId: 'AAA11', codice })).content[0].text, /cambiate/);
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
      assert.equal(byId[2].result.tools.length, 16);
      assert.equal(byId[2].result.tools.filter(t => !t.annotations.readOnlyHint).length, 7);
      assert.deepEqual(byId[2].result.tools.filter(t => t.annotations.destructiveHint).map(t => t.name), ['ig_chiudi_tutte_posizioni']);
      assert.ok(byId[3].result.isError && /setup/.test(byId[3].result.content[0].text));
      done();
    } catch (e) { fail(e); }
  }, 1500);
}));

// --- Argomenti: il percorso del file e' posizionale (npx intercetta le opzioni --qualcosa)
await ok('argomenti', () => {
  const p = a => parseArgs(['node', 'server.mjs', ...a]);
  assert.deepEqual(p([]), { command: 'serve', file: DEFAULT_CONFIG, unknown: null });
  assert.deepEqual(p(['setup', 'C:\\x\\.env']), { command: 'setup', file: 'C:\\x\\.env', unknown: null });
  assert.deepEqual(p(['test', '--file', 'y.env']), { command: 'test', file: 'y.env', unknown: null });
  assert.equal(p(['boh']).unknown, 'boh');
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
});

console.log(`\n${passed} prove superate.`);
