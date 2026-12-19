// Browser test of who a boost pays, what each payment carries, and that no boost note leaves a test.
//
//   node scripts/e2e-boost-payments.mjs [<folder of a production build>]
//
// Build first, with NEXT_PUBLIC_ENABLE_LIGHTNING=true and NOSTR_TEST_RELAYS=ws://127.0.0.1:4199.
// `next build` alone does that; `npm run build` first reads every feed and rewrites the data files. No real wallet and no payment: the wallet is a stub on the
// page (WebLN), or a fake NWC relay and wallet in this process (throwaway keys). The albums and the podcast are
// FIXTURES, which no feed has.
//
// NOTHING LEAVES THIS MACHINE. A boost posts a note to public Nostr relays, from the page or from the
// server, and nobody can take it back. So this script starts the site itself, in a macOS sandbox that can
// reach localhost only. Chrome resolves no host name. Each relay socket, in the page and in the server, goes
// to the fake relay here, whatever host it was for, and each note that arrives must be a marked test note.
//
// VERCEL_ENV=production, for the build and for this script, tests the live site's note in place of all that.
// Then no socket opens at all: the real note ends in the memory of the page and of the server.
//
// E2E_LANES=<a,b> runs some lanes. E2E_SHOW="<album title>;<album title>" prints what a boost of these
// albums of public/static-albums.json would send, and checks nothing: run it on two builds to compare them.

import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { bech32 } from 'bech32';
import { finalizeEvent, generateSecretKey, getPublicKey, matchFilter, nip04, nip19 } from 'nostr-tools';

const SITE = resolvePath(process.argv[2] || '.');
const PORT = Number(process.env.E2E_PORT || 4101);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
const MESSAGE = 'hello from e2e';
const LIVE = process.env.VERCEL_ENV === 'production';
const SHOTS = process.env.E2E_SHOT_DIR; // a folder: save a picture of each window of the lane `nobody`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

let checks = 0;
let names = []; // the lanes of this run
const failures = [];
function check(lane, condition, message) {
  checks++;
  if (!condition) failures.push(`${lane}: ${message}`);
  console.log(`${condition ? '  ok  ' : '  FAIL'} [${lane}] ${message}`);
}

// ---------- the albums, and what a boost of 50 sats pays ----------
const NODE = { shared: `02${'a'.repeat(64)}`, fountain: `03${'f'.repeat(64)}`, plain: `03${'b'.repeat(64)}`, badKey: `02${'c'.repeat(64)}`, gone: `02${'d'.repeat(64)}`,
  back: '035ad2c954e264004986da2d9499e1732e5175e1dcef2453c921c6cdcc3536e9d8' }; // a real node: the app paid it nothing from September 2025 to December 2026
const value = (method, ...recipients) => ({ value: { type: 'lightning', method, recipients } });
const row = (type, name, address, split, more) => ({ type, name, address, split, ...more });
const pair = (customKey, customValue) => ({ customKey, customValue });
const album = (title, block, ...tracks) => ({
  title, artist: 'E2E Artist', description: '', coverArt: '/e2e.svg', releaseDate: '2026-01-01', feedGuid: `feed ${title}`, feedUrl: 'https://feeds.example/x.xml', ...block,
  tracks: tracks.map((track, i) => ({ title: `${title} ${i + 1}`, duration: '3:00', trackNumber: i + 1, url: '/e2e.mp3', guid: `${title} ${i + 1}`, ...track })),
});
const wavlake = (id) => value('keysend', row('node', 'Wavlake', NODE.shared, 100, pair('16180339', id)));
// As the caches of before this fix hold it: a second list of the rows, without the pairs
const withOldList = (block) => ({ ...block, paymentRecipients: block.value.recipients.map(({ customKey, customValue, ...rest }) => rest) });
const SHOW = (process.env.E2E_SHOW || '').split(';').filter(Boolean);
const FIXTURES = SHOW.length > 0
  ? JSON.parse(readFileSync(new URL('../public/static-albums.json', import.meta.url), 'utf8')).albums.filter((a) => SHOW.includes(a.title)).map((a) => ({ ...a, coverArt: '/e2e.svg', tracks: a.tracks.map((t) => ({ ...t, image: undefined })) }))
  : [
    album('E2E Old', withOldList(wavlake('album-id')), withOldList(wavlake('track-1')), withOldList(wavlake('track-2'))),
    album('E2E New', value('keysend', row('lnaddress', 'Artist', 'artist@wavlake.example', 90), row('lnaddress', 'Wavlake', 'wavlake@wavlake.example', 10, { fee: true })), {}, {}),
    album('E2E Both', value('keysend', row('node', 'One', NODE.fountain, 79, pair('906608', 'user-1')), row('node', 'Two', NODE.fountain, 21, pair('906608', 'user-2'))),
      value('lnaddress', row('node', 'A', NODE.shared, 50, pair('696969', 'user-a')), row('lnaddress', 'B', 'b@wavlake.example', 30), row('node', 'C', NODE.plain, 10), row('node', 'D', NODE.badKey, 10, pair('7629169', 'not a boostagram')))),
    album('E2E Plain', value('lnaddress', row('lnaddress', 'Artist', 'plain@wavlake.example', 80), row('lnaddress', 'Site', 'site@wavlake.example', 20)), value('lnaddress', row('lnaddress', 'Artist', 'plain@wavlake.example', 80), row('lnaddress', 'Site', 'site@wavlake.example', 20))),
    // The kinds of this site: a full show, the set of a band in it (a song and a video), and a song with no block
    { ...album('E2E Stage', value('keysend', row('node', 'Show', NODE.shared, 60, pair('696969', 'show-user')), row('node', 'Host', NODE.plain, 40))), tracks: [
      { title: 'Whole Evening', duration: '2:00:00', mediaType: 'video', ...wavlake('whole-evening') },
      { title: 'The Fakes - Tune', duration: '3:00', mediaType: 'audio', ...wavlake('tune') },
      { title: 'The Fakes - Clip', duration: '4:00', mediaType: 'video' },
    ].map((track, i) => ({ trackNumber: i + 1, url: '/e2e.mp3', guid: track.title, ...track })) },
    album('E2E Greedy', value('lnaddress', row('lnaddress', 'Greedy', 'greedy@wavlake.example', 50), row('lnaddress', 'Honest', 'honest@wavlake.example', 50)), {}),
    album('E2E Offline', value('keysend', row('node', 'Back', NODE.back, 20), row('node', 'Gone', NODE.gone, 30), row('node', 'Plain', NODE.plain, 50)), {}),
    album('E2E Gone', value('keysend', row('node', 'Gone', NODE.gone, 100)), {}),
    album('E2E Nobody', {}, {}),
  ];
// The podcast, as public/static-podcasts.json holds it. The rows of the show do not add up to 100
const episode = (title, more) => ({ title, duration: '60:00', url: '/e2e.mp3', guid: slug(title), mediaType: 'audio', pubDate: '2026-01-01', ...more });
const CAST = {
  title: 'E2E Cast', author: 'E2E Host', description: '', coverArt: '/e2e.svg', feedId: 'e2e-cast', feedGuid: 'feed E2E Cast', feedUrl: 'https://feeds.example/cast.xml', medium: 'podcast',
  ...withOldList(value('keysend', row('node', 'One', NODE.fountain, 200, pair('906608', 'user-1')), row('node', 'Two', NODE.fountain, 100, pair('906608', 'user-2')))),
  episodes: [
    episode('Episode One', {
      ...withOldList(value('keysend', row('node', 'Guest', NODE.shared, 50, pair('696969', 'guest')), row('lnaddress', 'Host', 'host@wavlake.example', 50))),
      chapters: [{ startTime: 0, title: 'Talk' }, { startTime: 600, title: 'A song' }],
      valueTimeSplits: [{ startTime: 600, duration: 180, recipients: [row('node', 'Label', NODE.plain, 10), row('node', 'Band', NODE.shared, 90, pair('696969', 'band'))] }],
    }),
    episode('Episode Two', {}),
  ],
};
/** Payee, sats and the payee's own record of each payment. */
const PAYS = {
  old: (id) => [`${NODE.shared} 50 16180339=${id}`],
  new: ['artist@wavlake.example 45', 'wavlake@wavlake.example 5'],
  bothAlbum: [`${NODE.fountain} 39 906608=user-1`, `${NODE.fountain} 10 906608=user-2`],
  bothSong: [`${NODE.shared} 25 696969=user-a`, 'b@wavlake.example 15', `${NODE.plain} 5`, `${NODE.badKey} 5`],
  plain: ['plain@wavlake.example 40', 'site@wavlake.example 10'],
  greedy: ['honest@wavlake.example 25'],
  offline: [`${NODE.back} 10`, `${NODE.plain} 25`],
  stage: [`${NODE.shared} 30 696969=show-user`, `${NODE.plain} 20`],
  cast: [`${NODE.fountain} 33 906608=user-1`, `${NODE.fountain} 16 906608=user-2`],
  episode: [`${NODE.shared} 25 696969=guest`, 'host@wavlake.example 25'],
  chapter: [`${NODE.plain} 5`, `${NODE.shared} 45 696969=band`],
};
// An invoice that the app can read, for each amount that a row of these boosts can have
const INVOICES = Object.fromEntries([...Array.from({ length: 100 }, (_, i) => (i + 1) * 1000), 5000000]
  .map((msats) => [msats, bech32.encode(`lnbc${msats * 10}p`, Array.from({ length: 300 }, (_, i) => (i * 7) % 32), 2000)]));

/** One keysend as a line of PAYS. The records are text by their number; the app's own three must be there. */
function keysendLine(lane, destination, sats, records) {
  const { 7629169: boostagram, 7629171: message, 133773310: sphinx, ...own } = records;
  const boost = JSON.parse(boostagram);
  if (SHOW.length === 0) {
    check(lane, boost.value_msat === sats * 1000 && boost.value_msat_total === 50000 && boost.action === 'boost' && message === MESSAGE && JSON.parse(sphinx).amount === 50,
      `keysend to ${boost.name}: ${sats} sats, value_msat ${boost.value_msat} of ${boost.value_msat_total}, records ${Object.keys(records).join(', ')}`);
  }
  return [destination, sats, ...Object.entries(own).map(([key, text]) => `${key}=${text}`)].join(' ');
}
const short = (line) => line.replace(/([0-9a-f]{8})[0-9a-f]{58}/, '$1…');
function equalPays(lane, got, want, what) {
  const [a, b] = [got, want].map((list) => list.map(short).sort().join('\n         '));
  check(lane, a === b, a === b ? `${what}: ${want.map(short).join(', ')}` : `${what}\n    want ${b}\n    got  ${a}`);
}

// ---------- fake NWC relay + wallet: it pays everything ----------
const walletSk = generateSecretKey();
const walletPk = getPublicKey(walletSk);
const clientSk = generateSecretKey();
const nwcPaid = []; // { method, params }
const notes = []; // { relay, event }: each boost note, and the relay that it was for
const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((resolve) => wss.once('listening', resolve));
const RELAY = `ws://127.0.0.1:${wss.address().port}`;
const NWC_URL = `nostr+walletconnect://${walletPk}?relay=${encodeURIComponent(RELAY)}&secret=${Buffer.from(clientSk).toString('hex')}`;
const METHODS = ['get_info', 'get_balance', 'pay_invoice', 'pay_keysend'];
const walletInfo = finalizeEvent({ kind: 13194, created_at: Math.floor(Date.now() / 1000), tags: [['encryption', 'nip04']], content: METHODS.join(' ') }, walletSk);
wss.on('connection', (socket, request) => {
  const subs = new Map();
  socket.on('message', async (data) => {
    const msg = JSON.parse(String(data));
    if (msg[0] === 'REQ') {
      subs.set(msg[1], msg.slice(2));
      if (msg.slice(2).some((f) => matchFilter(f, walletInfo))) socket.send(JSON.stringify(['EVENT', msg[1], walletInfo]));
      socket.send(JSON.stringify(['EOSE', msg[1]]));
    }
    if (msg[0] === 'CLOSE') subs.delete(msg[1]);
    if (msg[0] !== 'EVENT') return;
    const ev = msg[1];
    socket.send(JSON.stringify(['OK', ev.id, true, '']));
    if (ev.kind !== 23194) { notes.push({ relay: request.url.slice(1), event: ev }); return; }
    const { method, params } = JSON.parse(await nip04.decrypt(walletSk, ev.pubkey, ev.content));
    const gone = params?.pubkey === NODE.gone;
    if (method.startsWith('pay_') && !gone) nwcPaid.push({ method, params });
    const result = method === 'get_info' ? { alias: 'e2e', methods: METHODS } : method === 'get_balance' ? { balance: 1e6 } : { preimage: '00'.repeat(32) };
    const reply = finalizeEvent({
      kind: 23195, created_at: Math.floor(Date.now() / 1000), tags: [['p', ev.pubkey], ['e', ev.id]],
      content: await nip04.encrypt(walletSk, ev.pubkey, JSON.stringify(gone ? { result_type: method, error: { code: 'PAYMENT_FAILED', message: 'no route' } } : { result_type: method, result })),
    }, walletSk);
    for (const [id, filters] of subs) if (filters.some((f) => matchFilter(f, reply))) socket.send(JSON.stringify(['EVENT', id, reply]));
  });
});

/** Runs in the page and in the server: a socket to any other machine becomes one to the fake relay. */
function socketsToFakeRelay(relay) {
  globalThis.WebSocket = new Proxy(globalThis.WebSocket, { construct: (T, [url, ...rest]) => {
    const { host, href } = new URL(String(url));
    return new T(href.startsWith(relay) ? href : `${relay}/${host}`, ...rest);
  } });
}

/** The same for a build of the live site: no socket at all. Each relay says OK, from the memory of the page. */
function socketsToNowhere() {
  globalThis.__notes = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = String(url); this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 0); }
    send(text) {
      const [kind, event] = JSON.parse(text);
      if (kind !== 'EVENT') return;
      globalThis.__notes.push({ relay: new URL(this.url).host, event });
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(['OK', event.id, true, '']) }), 0);
    }
    close() { this.readyState = 3; }
  };
}
const SOCKETS = LIVE ? `(${socketsToNowhere})()` : `(${socketsToFakeRelay})(${JSON.stringify(RELAY)})`;

// ---------- the site, in a sandbox ----------
const SANDBOX = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))';
let site;
async function startSite() {
  const preload = `data:text/javascript,${encodeURIComponent(SOCKETS)}`;
  site = spawn('/usr/bin/sandbox-exec', ['-p', SANDBOX, process.execPath, '--import', preload, 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)], {
    cwd: SITE, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, VERCEL_ENV: LIVE ? 'production' : '', NOSTR_TEST_RELAYS: 'ws://127.0.0.1:4199', SITE_NOSTR_NSEC: nip19.nsecEncode(generateSecretKey()), NEXT_TELEMETRY_DISABLED: '1' },
  });
  let log = '';
  site.stdout.on('data', (d) => { log += d; });
  site.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 600; i++) {
    if (site.exitCode !== null) break;
    if (await fetch(`${BASE}/offline`).then((r) => r.ok, () => false)) return;
    await sleep(100);
  }
  throw new Error(`the site did not start: ${log.slice(-500)}`);
}
/** The sandbox must hold before the first boost: a program in it reaches localhost and nothing else. */
async function proveSandbox() {
  const probe = `const t = (u) => fetch(u, { signal: AbortSignal.timeout(5000) }).then(() => 'open', () => 'blocked');
    Promise.all(['http://127.0.0.1:${PORT}/offline', 'https://1.1.1.1', 'https://relay.damus.io'].map(t)).then((a) => console.log(a.join()));`;
  const child = spawn('/usr/bin/sandbox-exec', ['-p', SANDBOX, process.execPath, '-e', probe], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  for await (const d of child.stdout) out += d;
  if (out.trim() !== 'open,blocked,blocked') throw new Error(`the sandbox does not hold (${out.trim()}): no boost`);
  console.log('  ok   [sandbox] the server reaches localhost, and no other machine');
}

// ---------- what runs in each page before its own code ----------
function inPage(nwcUrl, fixtures, slugs, invoices, cast) {
  window.__invoices = []; // what the payees were asked for
  const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const { hostname, pathname, searchParams } = new URL(String(input?.url || input), location.href);
    if (pathname === '/static-albums.json' || pathname === '/api/albums') return json({ albums: fixtures });
    if (pathname === '/static-podcasts.json') return json({ podcasts: [cast] });
    if (pathname === '/api/publishers') return json({ publishers: [] });
    // The real answers: /api/album has no `success`
    if (pathname.startsWith('/api/album/')) {
      const found = fixtures[slugs.indexOf(decodeURIComponent(pathname.split('/').pop()))];
      return found ? json({ album: found }) : json({ error: 'Album not found' }, 404);
    }
    if (pathname.startsWith('/api/publisher/')) return json({ publisher: { name: 'E2E Artist', albums: fixtures } });
    const user = /\/\.well-known\/lnurlp\/([^/]+)$/.exec(pathname)?.[1];
    if (user) return json({ tag: 'payRequest', callback: `https://pay.example/${user}/${hostname}`, minSendable: 1000, maxSendable: 1e9, metadata: '[]', commentAllowed: 255 });
    if (hostname === 'pay.example') {
      const [, name, host] = pathname.split('/');
      const msats = Number(searchParams.get('amount'));
      // This payee asks for 5000 sats, whatever the app asked for
      const invoice = invoices[name === 'greedy' ? 5000000 : msats];
      window.__invoices.push({ line: `${name}@${host} ${name === 'greedy' ? 5000 : msats / 1000}`, invoice });
      return json({ pr: invoice });
    }
    if (hostname !== location.hostname) return Promise.reject(new Error('e2e: no request leaves this machine'));
    return realFetch(input, init);
  };
  HTMLMediaElement.prototype.play = () => Promise.resolve(); // the player plays nothing
  localStorage.setItem('lightning_enabled', 'true');
  localStorage.setItem('boost-amount', '50');
  window.__paid = { keysends: [], invoices: [] };
  if (nwcUrl) {
    localStorage.setItem('bc:config', JSON.stringify({ connectorName: 'NWC', connectorType: 'nwc.generic', nwcUrl }));
    return;
  }
  const pay = (list) => async (what) => { if (/^02d{64}$/.test(what.destination)) throw new Error('no route'); list.push(structuredClone(what)); return { preimage: '00' }; };
  window.webln = { enabled: true, enable: async () => {}, keysend: pay(window.__paid.keysends), sendPayment: pay(window.__paid.invoices) };
}

// ---------- CDP ----------
let ws;
let nextId = 1;
const pending = new Map();
function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 30000);
    pending.set(id, (msg) => { clearTimeout(timer); if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result); });
  });
}

async function openTab(browserContextId, { screen, nwc = false }) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', screen);
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `${SOCKETS};(${inPage})(${[nwc ? NWC_URL : null, FIXTURES, FIXTURES.map((a) => slug(a.title)), INVOICES, CAST].map((x) => JSON.stringify(x)).join()})` });
  const run = async (fn, ...args) => {
    const r = await cdp('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (fn, args = [], ms = 20000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) {
      const got = await run(fn, ...args).catch(() => undefined);
      if (got) return got;
    }
    return undefined;
  };
  const must = async (fn, args, what) => { if (!await until(fn, args)) throw new Error(what); };
  const tab = {
    run, must, until,
    go: async (path, ready) => { await cdp('Page.navigate', { url: BASE + path }); await must(ready, [], `${path} did not get ready`); await sleep(500); },
    /** Send a boost in the window that `open` opens. The answer is its payments, as lines of PAYS. */
    boost: async (lane, open, count) => {
      await open();
      // The site looks for the wallet after a load, on focus and each minute. On a busy machine the first look can miss it
      await must(() => {
        const ready = [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Send 50 sats' && !b.disabled);
        if (!ready) window.dispatchEvent(new Event('focus'));
        return ready;
      }, [], 'no "Send 50 sats"');
      await run((text) => {
        const t = [...document.querySelectorAll('textarea')].pop();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, text);
        t.dispatchEvent(new Event('input', { bubbles: true }));
      }, MESSAGE);
      await sleep(200);
      const before = nwcPaid.length;
      await run(() => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Send 50 sats').pop().click());
      const paidNow = () => (nwc ? nwcPaid.length - before : run(() => window.__paid.keysends.length + window.__paid.invoices.length));
      for (let i = 0; i < 100 && await paidNow() < count; i++) await sleep(100);
      // And no more than that: the payments go out one after another, so wait until none came for 800 ms
      for (let last = -1, now = await paidNow(); now !== last; now = await paidNow()) { last = now; await sleep(800); }
      const { paid, asked } = await run(() => ({ paid: { keysends: window.__paid.keysends.splice(0), invoices: window.__paid.invoices.splice(0) }, asked: window.__invoices.splice(0) }));
      const lineOf = (invoice) => asked.splice(asked.findIndex((a) => a.invoice === invoice), 1)[0]?.line;
      if (!nwc) return paid.keysends.map((k) => keysendLine(lane, k.destination, k.amount, k.customRecords)).concat(paid.invoices.map(lineOf));
      return nwcPaid.slice(before).map(({ method, params }) => {
        if (method === 'pay_invoice') return lineOf(params.invoice);
        check(lane, params.tlv_records.every((r) => Number.isInteger(r.type) && /^([0-9a-f]{2})+$/.test(r.value)), 'each record has a number and hex');
        return keysendLine(lane, params.pubkey, params.amount / 1000, Object.fromEntries(params.tlv_records.map((r) => [r.type, Buffer.from(r.value, 'hex').toString()])));
      });
    },
    shot: async (file) => writeFileSync(file, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
    splits: () => run(() => {
      const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.includes('Payment Distribution')).pop();
      b.click();
      return new Promise((r) => setTimeout(() => r(b.parentElement.innerText.replace(/\s+/g, ' ')), 200));
    }),
  };
  return tab;
}

/** A boost with a payee that was not paid says so, and no other boost does. */
async function saysWho(lane, tab, name) {
  const text = await tab.run(() => [...document.querySelectorAll('p')].map((p) => p.textContent).find((t) => t.includes('had a problem')) || '');
  check(lane, name ? text.startsWith('Boost sent, but 1 of ') && text.includes(name) : !text, name ? `the listener reads who was not paid: ${text}` : 'no warning: each payee was paid');
  if (!name) return;
  const size = await tab.run(() => { const b = document.querySelector('button[aria-label="Close"]'); const { width, height } = b.getBoundingClientRect(); b.click(); return Math.min(width, height); });
  check(lane, size >= 24 && !await tab.run(() => document.body.innerText.includes('had a problem')), `and closes it, with a button of ${size} px`);
}

const boostButtons = () => [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === 'Boost').length > 1;
// The songs' Boost buttons come after the album's own one
const press = (tab, n) => () => tab.run((i) => [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === 'Boost')[i].click(), n);
const cards = () => document.querySelectorAll('button[aria-label^="Boost "]').length > 1;
const inCard = (tab, title, button) => () => tab.run((href, b) => document.querySelector(`a[href="${href}"]`).querySelector(b).click(), `/album/${slug(title)}`, button);
const nowPlaying = (tab) => async () => {
  await tab.must(() => {
    if (document.querySelector('button[title="Boost this song"]')) return true;
    [...document.querySelectorAll('.fixed.bottom-0 .cursor-pointer')].forEach((x) => x.click());
    return false;
  }, [], 'Now Playing did not open');
  await tab.run(() => document.querySelector('button[title="Boost this song"]').click());
};

const pressButton = (tab, text) => tab.must((t) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent && (x.textContent.trim() === t || x.title === t));
  b?.click();
  return !!b;
}, [text], `no button "${text}"`);
/** Press play in the card, or on the row of the list, that has this title. */
const playIn = (tab, title) => tab.must((t) => {
  let card = [...document.querySelectorAll('h3, h4, p')].find((x) => x.offsetParent && x.textContent.trim() === t);
  while (card && !card.querySelector('button[aria-label^="Play"]') && !card.className.includes?.('cursor-pointer')) card = card.parentElement;
  (card?.querySelector('button[aria-label^="Play"]') || card)?.click();
  return !!card;
}, [title], `no card "${title}"`);
async function homeQueues(lane, context, view) {
  const tab = await openTab(context, { screen: PHONE });
  for (const [filter, title, want, what] of [
    ['Band Sets', 'The Fakes', PAYS.old('tune'), 'a band set, its first song'],
    ['Videos', 'Whole Evening', PAYS.old('whole-evening'), 'a full show'],
    ['Videos', 'The Fakes - Clip', PAYS.stage, "a video with no block of its own pays its album's"],
    ['Audio', 'The Fakes - Tune', PAYS.old('tune'), 'a song'],
    ['BTS', 'E2E Cast', PAYS.episode, 'a podcast, its first episode'],
  ]) {
    await tab.go('/', cards);
    await pressButton(tab, view);
    await pressButton(tab, filter);
    await sleep(500);
    await playIn(tab, title);
    equalPays(lane, await tab.boost(lane, nowPlaying(tab), want.length), want, `${filter}: ${what}`);
  }
}

const lanes = {
  async albumPage(lane, context) {
    const tab = await openTab(context, { screen: PHONE });
    for (const [title, n, want, what] of [
      ['E2E Old', 0, PAYS.old('album-id'), 'old Wavlake feed, the album'],
      ['E2E Old', 2, PAYS.old('track-2'), 'old Wavlake feed, song 2'],
      ['E2E New', 0, PAYS.new, 'new Wavlake feed, the album'],
      ['E2E New', 1, PAYS.new, 'new Wavlake feed, a song with no block of its own'],
      ['E2E Both', 0, PAYS.bothAlbum, 'two users of one shared node'],
      ['E2E Both', 1, PAYS.bothSong, 'keysend and addresses, a payee with no pair, one with a bad customKey'],
      ['E2E Plain', 1, PAYS.plain, 'a normal song'],
      ['E2E Greedy', 1, PAYS.greedy, 'a payee whose invoice asks for 5000 sats gets nothing, the other one is paid'],
      ['E2E Offline', 1, PAYS.offline, 'a node that is offline stops no other payee'],
    ]) {
      await tab.go(`/album/${slug(title)}`, boostButtons);
      equalPays(lane, await tab.boost(lane, press(tab, n), want.length), want, what);
      await saysWho(lane, tab, { 'E2E Greedy': 'Greedy', 'E2E Offline': 'Payment to Gone error: no route' }[title]);
    }
    const failed = () => [...document.querySelectorAll('p')].some((p) => p.textContent === 'Failed to send boost');
    for (const [from, open] of [['the album page', press(tab, 1)], ['Now Playing', async () => { await tab.run(() => [...document.querySelectorAll('button')].find((x) => /^Play/.test(x.textContent.trim())).click()); await nowPlaying(tab)(); }]]) {
      await tab.go('/album/e2e-gone', boostButtons);
      equalPays(lane, await tab.boost(lane, open, 0), [], `${from}: the one payee is offline, so nobody is paid`);
      check(lane, await tab.until(failed, [], 3000) === true, `${from} says that the boost failed`);
    }
    await tab.go('/album/e2e-both', boostButtons);
    await press(tab, 0)();
    await sleep(500);
    const splits = await tab.splits();
    check(lane, /2 recipients.*One 79% split 39 sats Two 21% split 10 sats/.test(splits), `"Payment Distribution" lists the same rows: ${splits}`);
  },

  async homePage(lane, context) {
    const tab = await openTab(context, { screen: DESKTOP });
    await tab.go('/', cards);
    for (const [title, want, what] of [['E2E Old', PAYS.old('album-id'), 'old Wavlake feed'], ['E2E New', PAYS.new, 'new Wavlake feed'], ['E2E Both', PAYS.bothAlbum, 'two users of one shared node'], ['E2E Plain', PAYS.plain, 'a normal album']]) {
      equalPays(lane, await tab.boost(lane, inCard(tab, title, 'button[aria-label^="Boost "]'), want.length), want, what);
    }
  },

  async nowPlaying(lane, context) {
    const tab = await openTab(context, { screen: PHONE });
    const play = {
      home: async (title) => { await tab.go('/', cards); await inCard(tab, title, 'button[aria-label="Play"]')(); },
      album: async (title) => { await tab.go(`/album/${slug(title)}`, boostButtons); await tab.run(() => [...document.querySelectorAll('button')].find((x) => /^Play/.test(x.textContent.trim())).click()); },
      artist: async (title) => {
        await tab.go('/publisher/e2e-artist', () => document.querySelectorAll('a[href^="/album/"] button').length > 1);
        await inCard(tab, title, 'button')();
      },
    };
    for (const [from, title, want, what] of [
      ['home', 'E2E Old', PAYS.old('track-1'), 'old Wavlake feed: the song and not the album'],
      ['home', 'E2E New', PAYS.new, 'new Wavlake feed'],
      ['home', 'E2E Plain', PAYS.plain, 'a normal song'],
      ['album', 'E2E Both', PAYS.bothSong, "the song's own block and not the album's"],
      ['album', 'E2E New', PAYS.new, 'new Wavlake feed'],
      ['artist', 'E2E New', PAYS.new, 'new Wavlake feed'],
    ]) {
      await play[from](title);
      equalPays(lane, await tab.boost(lane, nowPlaying(tab), want.length), want, `played from the ${from} page, ${what}`);
    }
  },

  // Every other kind of queue that the home page starts. Two lanes, to be done sooner
  homeGrid: (lane, context) => homeQueues(lane, context, 'Grid view'),
  homeList: (lane, context) => homeQueues(lane, context, 'List view'),

  async homeBoosts(lane, context) {
    const tab = await openTab(context, { screen: PHONE });
    await tab.go('/', cards);
    await pressButton(tab, 'BTS');
    equalPays(lane, await tab.boost(lane, () => tab.must(() => { const b = document.querySelector('button[aria-label="Boost E2E Host"]'); b?.click(); return !!b; }, [], 'no podcast card'), 2), PAYS.cast, 'the podcast card boosts the show');
    // Shuffle: any song, so any of the lists. "E2E Nobody" has no Send (the lane `nobody`), so shuffle again then
    do {
      await tab.go('/', cards);
      await pressButton(tab, 'Random Shuffle');
      await tab.must(() => /E2E|Fakes|Whole/.test(document.querySelector('.fixed.bottom-0')?.innerText || ''), [], 'no song plays');
    } while (await tab.run(() => document.querySelector('.fixed.bottom-0').innerText.includes('E2E Nobody')));
    const got = (await tab.boost(lane, nowPlaying(tab), 1)).sort().join();
    const lists = [PAYS.old('track-1'), PAYS.old('track-2'), PAYS.new, PAYS.bothSong, PAYS.plain, PAYS.greedy, PAYS.offline, [], PAYS.old('whole-evening'), PAYS.old('tune'), PAYS.stage];
    check(lane, lists.some((list) => list.slice().sort().join() === got), `shuffle pays the payees of the song it plays: ${short(got)}`);
  },
  async podcasts(lane, context) {
    const tab = await openTab(context, { screen: DESKTOP });
    const click = (tab, selector, text) => () => tab.must((s, t) => { const b = [...document.querySelectorAll(s)].find((x) => !t || x.textContent.trim() === t); b?.click(); return !!b; }, [selector, text], `no ${selector} ${text || ''}`);
    const heading = () => /E2E Cast|Episode/.test(document.querySelector('h1')?.textContent || '') || !!document.querySelector('button[aria-label="Boost E2E Host"]');
    const one = `/podcast/e2e-cast/episode/${slug('Episode One')}`;
    for (const [path, open, want, what] of [
      ['/podcasts', click(tab, 'button[aria-label="Boost E2E Host"]'), PAYS.cast, 'the list of podcasts: the show, with rows that add up to 300'],
      ['/podcast/e2e-cast', click(tab, 'button', 'Boost'), PAYS.cast, 'the page of the show'],
      [one, click(tab, 'button', 'Boost'), PAYS.episode, 'the page of an episode'],
      [`/podcast/e2e-cast/episode/${slug('Episode Two')}`, click(tab, 'button', 'Boost'), PAYS.cast, 'an episode with no block of its own pays the show'],
      [one, () => tab.must(() => { const b = document.querySelectorAll('button[title="Boost this chapter"]'); b[1]?.click(); return b.length === 2; }, [], 'no chapters'), PAYS.chapter, 'the chapter of a song pays the song'],
      [one, click(tab, 'button[title="Boost this chapter"]'), PAYS.episode, 'a chapter outside every song pays the episode'],
    ]) {
      await tab.go(path, heading);
      equalPays(lane, await tab.boost(lane, open, want.length), want, what);
    }
    await tab.go('/podcast/e2e-cast', heading);
    await click(tab, 'button', 'Play All')();
    equalPays(lane, await tab.boost(lane, nowPlaying(tab), 2), PAYS.episode, 'Now Playing, played from the page of the show');
    await tab.go(`/podcast/e2e-cast/episode/${slug('Episode Two')}`, heading);
    await click(tab, 'button[title="Play/Pause"]')();
    equalPays(lane, await tab.boost(lane, nowPlaying(tab), 2), PAYS.cast, 'Now Playing, played from an episode with no block of its own');
  },

  async nobody(lane, context) {
    const tab = await openTab(context, { screen: PHONE });
    const album = () => tab.go('/album/e2e-nobody', boostButtons);
    for (const [from, start, open] of [
      ['the album', album, press(tab, 0)],
      ['a song', album, press(tab, 1)],
      ['Now Playing', async () => { await album(); await tab.run(() => [...document.querySelectorAll('button')].find((x) => /^Play/.test(x.textContent.trim())).click()); }, nowPlaying(tab)],
      ['the home page', () => tab.go('/', cards), inCard(tab, 'E2E Nobody', 'button[aria-label^="Boost "]')],
    ]) {
      await start();
      await open();
      const box = await tab.until(() => {
        const button = [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Send 50 sats').pop();
        if (!button) return window.dispatchEvent(new Event('focus')) && null; // the site looks for the wallet on focus
        button.scrollIntoView({ block: 'center' });
        const line = [...document.querySelectorAll('p')].filter((p) => p.textContent.startsWith('No boost here')).pop();
        return { line: line?.textContent, seen: !!line && line.getBoundingClientRect().bottom < button.getBoundingClientRect().top, off: button.disabled, splits: document.body.innerText.includes('Payment Distribution'), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      check(lane, box?.line === 'No boost here: its feed names nobody to pay.' && box.seen && box.off && !box.splits && box.overflow <= 0, `${from}: a line and no Send ${JSON.stringify(box)}`);
      if (SHOTS) await tab.shot(join(SHOTS, `nobody-${slug(from)}.png`));
      await tab.run(() => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Send 50 sats').pop().click());
      await sleep(800);
      equalPays(lane, await tab.run(() => [...window.__paid.keysends, ...window.__paid.invoices, ...window.__invoices].map(String)), [], `${from}: nothing is sent`);
    }
  },

  // No window.webln (Bitcoin Connect 3 makes none): lib/nwc-service.ts pays with the NWC string
  async nwc(lane, context) {
    const tab = await openTab(context, { screen: DESKTOP, nwc: true });
    for (const [title, n, want, what] of [['E2E Old', 1, PAYS.old('track-1'), 'old Wavlake feed, a song'], ['E2E New', 1, PAYS.new, 'new Wavlake feed, a song'], ['E2E Both', 1, PAYS.bothSong, 'both types'], ['E2E Greedy', 1, PAYS.greedy, 'a payee that asks for more gets nothing'], ['E2E Offline', 1, PAYS.offline, 'a node that is offline stops no other payee']]) {
      await tab.go(`/album/${slug(title)}`, boostButtons);
      check(lane, await tab.run(() => !window.webln), 'the page has no WebLN');
      equalPays(lane, await tab.boost(lane, press(tab, n), want.length), want, `${what}, over NWC`);
      await saysWho(lane, tab, { 'E2E Greedy': 'Greedy', 'E2E Offline': 'Payment to Gone error: no route' }[title]);
    }
    await tab.go('/', cards);
    equalPays(lane, await tab.boost(lane, inCard(tab, 'E2E Both', 'button[aria-label^="Boost "]'), PAYS.bothAlbum.length), PAYS.bothAlbum, 'two users of one shared node, from the home page, over NWC');
  },
};

/** The same note, asked of the server's own route. */
const postNote = () => fetch(`${BASE}/api/nostr/publish`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: 50, track: { title: 'E2E', artist: 'E2E' }, comment: MESSAGE }),
}).then(async (r) => ({ status: r.status, ...await r.json() }));

/** What is wrong with a note of a test: it must say what it is, and nobody may count it as a boost. */
function notATestNote({ relay, event }) {
  const text = JSON.stringify([event.content, event.tags]);
  const tags = event.tags.map((t) => t.join()).sort().join(' ');
  if (relay !== '127.0.0.1:4199') return `it was for ${relay}`;
  if (!event.content.startsWith('TEST NOTE, not a real boost')) return event.content;
  if (tags !== 'L,com.podtards l,test,com.podtards t,test') return `its tags are ${tags}`;
  return /https?:|www\.|nostr:|\.(com|app|org)\//i.test(text) ? `it has a link: ${text}` : '';
}
// Runs last: by now the other lanes made their boosts from the pages
lanes.notes = async (lane) => {
  const fromPages = notes.length;
  const sent = await postNote();
  check(lane, sent.success === true && notes.length === fromPages + 1, `the server's route sent one note to the local relay (${sent.status} ${sent.error || sent.relays})`);
  if (names.length > 1) check(lane, fromPages > 0, `the pages sent ${fromPages} notes to the local relay`);
  const wrong = [...new Set(notes.map(notATestNote).filter(Boolean))];
  check(lane, wrong.length === 0, wrong.length === 0 ? 'each one is a marked test note, with no amount, no song and no link' : wrong.slice(0, 3).join('\n    '));
};

/** The live site: a page and the server each send the real note to all public relays. Here it goes nowhere. */
async function live(lane, context) {
  const tab = await openTab(context, { screen: DESKTOP });
  await tab.go('/album/e2e-plain', boostButtons);
  equalPays(lane, await tab.boost(lane, press(tab, 1), 2), PAYS.plain, 'a normal song');
  const fromPage = await tab.run(() => window.__notes);
  const answer = await postNote();
  for (const [who, relays, event] of [['the page', fromPage.map((n) => n.relay), fromPage[0]?.event], ['the server', answer.relays || [], answer.event]]) {
    const real = /^⚡ 50 sats • "/.test(event?.content) && !event.tags.some(([name]) => ['L', 'l', 't'].includes(name));
    check(lane, real && relays.length > 1 && !relays.some((r) => /127\.0\.0\.1|localhost/.test(r)), `${who} sends the real boost note, to ${relays.join(', ') || answer.error}`);
  }
}

/** Print the payments of a boost of each album of E2E_SHOW, from each place. */
async function show(lane, context) {
  const tab = await openTab(context, { screen: DESKTOP });
  for (const { title } of FIXTURES) {
    for (const [what, start, open] of [
      ['the album', () => tab.go(`/album/${slug(title)}`, boostButtons), press(tab, 0)],
      ['song 1, album page', () => tab.go(`/album/${slug(title)}`, boostButtons), press(tab, 1)],
      ['song 1, Now Playing', async () => { await tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 0); await inCard(tab, title, 'button[aria-label="Play"]')(); }, nowPlaying(tab)],
    ]) {
      await start();
      console.log(`  ${title}, ${what}:\n${(await tab.boost(lane, open, 1)).map((line) => `    ${short(line)}`).sort().join('\n')}`);
    }
  }
}

await startSite();
await proveSandbox().catch((e) => { site?.kill(); throw e; });
const profile = join(process.env.TMPDIR || tmpdir(), `chrome-${process.env.CLAUDE_CODE_SESSION_ID || 'e2e'}-boosts-${process.pid}`);
const chrome = spawn(CHROME, [
  '--headless=new', '--mute-audio', '--disable-features=MacAppCodeSignClone', `--user-data-dir=${profile}`,
  '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const exited = new Promise((r) => chrome.on('exit', r));
try {
  const endpoint = await new Promise((resolve, reject) => {
    let text = '';
    chrome.stderr.on('data', (d) => { text += d; const m = text.match(/DevTools listening on (ws:\S+)/); if (m) resolve(m[1]); });
    setTimeout(() => reject(new Error('Chrome did not start')), 30000);
  });
  ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.on('message', (data) => { const msg = JSON.parse(String(data)); if (msg.id) { pending.get(msg.id)?.(msg); pending.delete(msg.id); } });
  // And Chrome must resolve no host name
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const { errorText } = await send('Page.navigate', { url: 'https://relay.damus.io/' }, sessionId);
  if (errorText !== 'net::ERR_NAME_NOT_RESOLVED') throw new Error(`Chrome can reach the internet (${errorText}): no boost`);
  console.log('  ok   [sandbox] Chrome resolves no host name');
  const wanted = LIVE ? { live } : SHOW.length > 0 ? { show } : lanes;
  const runLane = async (lane) => {
    const { browserContextId } = await send('Target.createBrowserContext');
    await wanted[lane](lane, browserContextId).catch((e) => check(lane, false, `stopped: ${e.message}`));
    await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  };
  names = process.env.E2E_LANES ? process.env.E2E_LANES.split(',') : Object.keys(wanted);
  // Side by side in the one browser, but the count of the notes comes last: it must see all the boosts
  await Promise.all(names.filter((n) => n !== 'notes').map(runLane));
  if (names.includes('notes')) await runLane('notes');
} finally {
  if (ws?.readyState === WebSocket.OPEN) await send('Browser.close').catch(() => {});
  await Promise.race([exited, sleep(5000)]);
  if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await exited; }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  site?.kill();
  for (const c of wss.clients) c.terminate();
  wss.close();
}
console.log(failures.length ? `\n${failures.length} FAILED, ${checks - failures.length} passed\n${failures.join('\n')}` : `\nall ${checks} passed`);
process.exit(failures.length ? 1 : 0);
