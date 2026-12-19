// Assertions for who a boost pays, what each payment carries, and where its note goes. No network, no wallet.
//
//   npx tsx scripts/check-boost-payments.ts
//
// It also runs over every album of public/static-albums.json, when the site has that file.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { bech32 } from 'bech32';
import { generateSecretKey } from 'nostr-tools';
import { POST } from '../app/api/nostr/publish/route';
import { BoostToNostrService } from '../lib/boost-to-nostr-service';
import { boostRecords, customRecordOf, toWebLNRecords } from '../lib/boost-records';
import { invoiceMsats } from '../lib/lnurl-invoice';
import { LNURLService } from '../lib/lnurl-service';
import { NO_NOTE } from '../lib/outbound-guard';
import { extractPaymentRecipients, extractTrackPaymentRecipients, whyNobodyIsPaid, recipientsOfValue, withTrackRecipients } from '../lib/payment-recipient-utils';
import { PodcastParser } from '../lib/podcast-parser';
import { episodeToTrack, podcastToAlbum } from '../lib/podcasts-service';
import { RSSCache } from '../lib/rss-cache';
import { RSSParser } from '../lib/rss-parser';
import { makeAutoBoostPayment } from '../utils/payment-utils';

let checks = 0;
function equal(got: unknown, want: unknown, what: string) {
  checks++;
  if (JSON.stringify(got) === JSON.stringify(want)) return;
  console.error(`❌ ${what}\n   want ${JSON.stringify(want)}\n   got  ${JSON.stringify(got)}`);
  process.exit(1);
}
const text = (hex: string) => Buffer.from(hex, 'hex').toString('utf8');
const block = (...recipients: any[]) => ({ type: 'lightning', method: 'keysend', recipients });
const node = (split: number, customKey?: string, customValue?: string, address = `02${'a'.repeat(64)}`) => ({ type: 'node', address, split, customKey, customValue });
const pairs = (rows: any[] | null | undefined) => (rows || []).map((r) => `${r.address} ${r.split} ${r.customKey || '-'}=${r.customValue || '-'}`);

// ---------- the payee's own record ----------
const wavlake = node(100, '16180339', '4403575a-c0b8-48df-8738-285ee6c826d7');
equal(customRecordOf(wavlake), { type: 16180339, value: Buffer.from(wavlake.customValue!).toString('hex') }, 'a Wavlake pair is one record, in hex');
for (const key of ['696969', '906608', ' 16180339 ', 16180339]) equal(customRecordOf({ customKey: key, customValue: 'artist' })?.type, Number(key), `customKey ${JSON.stringify(key)} is sent`);
for (const key of ['', undefined, null, 'abc', '1e6', '-5', '0x10', '016180339', '1.5', '818', '65535', '7629169', '7629171', '133773310', '5482373484', '9007199254740993']) {
  equal(customRecordOf({ customKey: key, customValue: 'artist' }), null, `customKey ${JSON.stringify(key)}: no record`);
}
for (const none of [undefined, null, '', '   ', 5, {}]) equal(customRecordOf({ customKey: '16180339', customValue: none }), null, `customValue ${JSON.stringify(none)}: no record`);
equal(customRecordOf({ customKey: '16180339', customValue: 'ü'.repeat(64) })?.value.length, 256, 'a customValue of 128 bytes fits');
equal(customRecordOf({ customKey: '16180339', customValue: `${'ü'.repeat(64)}x` }), null, 'a longer one could make the payment fail: no record');
for (const none of [{}, undefined, node(1)]) equal(customRecordOf(none), null, 'a payee with no pair: no record');

// ---------- all records of one keysend ----------
const metadata = { title: 'Song', artist: 'Artist', album: 'Album', message: 'héllo ⚡', senderName: 'Me', appName: 'Site', itemGuid: 'item', podcastFeedGuid: 'feed', feedUrl: 'https://f.example/x.xml' };
const records = boostRecords({ metadata, description: 'd', recipient: { ...wavlake, name: 'Wavlake' }, amountSats: 79, totalSats: 100 });
equal(records.map((r) => r.type), [7629169, 7629171, 133773310, 16180339], 'the records of a boost');
const boostagram = JSON.parse(text(records[0].value));
equal([boostagram.value_msat, boostagram.value_msat_total, boostagram.name], [79000, 100000, 'Wavlake'], 'value_msat is this payment, value_msat_total the boost');
equal([boostagram.remote_item_guid, boostagram.remote_feed_guid, boostagram.app_name, boostagram.sender_name], ['item', 'feed', 'Site', 'Me'], 'the boostagram names the song and the sender');
equal(JSON.parse(text(records[2].value)).amount, 100, 'the Sphinx record has the whole boost');
equal(records.every((r) => /^([0-9a-f]{2})+$/.test(r.value)), true, 'NWC gets hex');
const webln = toWebLNRecords(records);
equal([webln[7629171], webln[16180339], JSON.parse(webln[7629169]).message], ['héllo ⚡', wavlake.customValue, 'héllo ⚡'], 'WebLN gets text');
equal(boostRecords({ description: 'Tip', recipient: wavlake, amountSats: 1, totalSats: 1 }).map((r) => [r.type, text(r.value)]), [[7629171, 'Tip - Recipient'], [16180339, wavlake.customValue]], 'a payment that is no boost has the pair too');

// ---------- who gets paid ----------
const song = { value: block(node(100, '16180339', 'track')) };
const album = { value: block(node(100, '16180339', 'album')), tracks: [song] };
equal(pairs(extractTrackPaymentRecipients(song, album)), pairs(song.value.recipients), 'a song pays its own block');
equal(pairs(extractTrackPaymentRecipients({}, album)), pairs(album.value.recipients), "a song with no block pays the album's");
equal(pairs(extractPaymentRecipients(album)), pairs(album.value.recipients), 'an album pays its own block');
equal(pairs(extractPaymentRecipients({ tracks: [song] })), pairs(song.value.recipients), 'an album with no block pays what its first song pays');
for (const none of [null, undefined, {}, { tracks: [] }, { value: block() }, { paymentRecipients: [] }]) equal(extractPaymentRecipients(none), null, 'nobody is named: no list, never an empty one');
equal(extractTrackPaymentRecipients(null, null), null, 'no song, no list');
const fountain = [node(79, '906608', 'user-1'), node(20, '906608', 'user-2')];
equal(pairs(recipientsOfValue(block(...fountain))), pairs(fountain), 'two users of one node stay two payments, each with its own record');
equal(recipientsOfValue({ ...block(...fountain), method: 'lnaddress' })?.length, 2, "the block's method does not matter");
equal(recipientsOfValue({ ...block(...fountain), type: 'other' }), undefined, 'a block that is not lightning pays nobody');
equal(recipientsOfValue(block(node(0), node(NaN), { ...node(5), address: '' }, { ...node(5), type: 'wallet' })), undefined, 'rows that cannot be paid are left out');
const oldCache = { ...song, paymentRecipients: song.value.recipients.map(({ customKey, customValue, ...row }: any) => row) };
equal(pairs(extractTrackPaymentRecipients(oldCache)), pairs(song.value.recipients), 'an old cache has paymentRecipients with no pair: the block is read first');
equal(pairs(extractTrackPaymentRecipients({ paymentRecipients: album.value.recipients })), pairs(album.value.recipients), "a song in the player brings its album's list along");

equal(withTrackRecipients({ title: 'x', tracks: [{}, song], value: album.value }).tracks.map((t: any) => pairs(t.paymentRecipients)), [pairs(album.value.recipients), pairs(song.value.recipients)], 'the home page gives each song its payees');

// ---------- every album of the site ----------
let cached = 0;
let withPair = 0;
if (existsSync('public/static-albums.json')) {
  for (const a of JSON.parse(readFileSync('public/static-albums.json', 'utf8')).albums || []) {
    const payable = (v: any) => (v?.recipients || []).filter((r: any) => r.split > 0);
    const check = (got: any, want: any[], what: string) => {
      cached++;
      equal(pairs(got), pairs(want?.map((r: any) => ({ ...r, address: r.address.trim() }))), what);
      const lost = want.filter((r) => r.customKey && r.customValue && !customRecordOf(r));
      equal(lost, [], `${what}: each pair of the feed can be sent`);
      withPair += want.filter((r) => r.customKey).length;
    };
    if (a.value) check(extractPaymentRecipients(a), payable(a.value), `album "${a.title}"`);
    for (const t of a.tracks || []) if (t.value || a.value) check(extractTrackPaymentRecipients(t, a), payable(t.value || a.value), `"${t.title}" of "${a.title}"`);
  }
}

// ---------- every podcast of the site ----------
let episodes = 0;
for (const show of JSON.parse(readFileSync('public/static-podcasts.json', 'utf8')).podcasts) {
  const tracks = podcastToAlbum(show).tracks;
  show.episodes.forEach((e: any, i: number) => {
    episodes++;
    const want = (e.value || show.value).recipients.filter((r: any) => r.split > 0);
    equal(pairs(tracks[i].paymentRecipients), pairs(want), `episode "${e.title}"`);
    equal(want.filter((r: any) => r.customKey && r.customValue && !customRecordOf(r)), [], `episode "${e.title}": each pair of the feed can be sent`);
  });
}

// ---------- the parsers, on feeds of this test ----------
const payee = (name: string, split: number, more = '') => `<podcast:valueRecipient name="${name}" type="node" address="02${'a'.repeat(64)}" split="${split}" ${more}/>`;
const withKey = (value: string) => `customKey="696969" customValue="${value}"`;
const valueXml = (rows: string) => `<podcast:value type="lightning" method="keysend">${rows}</podcast:value>`;
const songInShow = `<podcast:valueTimeSplit startTime="600" duration="180">${payee('Song', 90, withKey('song'))}${payee('Label', 10)}</podcast:valueTimeSplit><podcast:valueTimeSplit startTime="900" duration="60"><podcast:remoteItem feedGuid="g" itemGuid="i"/></podcast:valueTimeSplit>`;
const feedXml = (channel: string, item: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>T</title><itunes:image href="https://f.example/a.jpg"/>${channel}<item><title>One</title><guid>one</guid><enclosure url="https://f.example/1.mp3" type="audio/mpeg" length="1"/>${item}</item><item><title>Two</title><guid>two</guid><enclosure url="https://f.example/2.mp3" type="audio/mpeg" length="1"/></item></channel></rss>`;
const names = (rows: any[] | null | undefined) => (rows || []).map((r) => `${r.name} ${r.split} ${r.customValue || '-'}`);
async function parsers() {
  const xml = feedXml(valueXml(payee('Show', 100, withKey('show'))), valueXml(payee('Host', 60, withKey('host')) + payee('Guest', 40) + songInShow));
  const quiet = console.log;
  const fetched = globalThis.fetch;
  console.log = () => {};
  globalThis.fetch = (async () => new Response(xml)) as any;
  const show = await PodcastParser.parsePodcastFeed('https://f.example/cast.xml', xml);
  const albumUrl = 'https://f.example/album.xml';
  RSSCache.clear(albumUrl); // else the answer is that of a run before a change of the parser
  const record = await RSSParser.parseAlbumFeed(albumUrl);
  RSSCache.clear(albumUrl);
  const noBlock = await PodcastParser.parsePodcastFeed('https://f.example/live.xml', feedXml(`<podcast:liveItem status="ended">${valueXml(payee('Past', 100))}</podcast:liveItem>`, valueXml(payee('Host', 60, withKey('host')))));
  globalThis.fetch = fetched;
  console.log = quiet;

  // Only the direct rows of a block. The rows in a valueTimeSplit are the payees of a song in the show
  equal(names(show!.episodes[0].paymentRecipients), ['Host 60 host', 'Guest 40 -'], 'podcast parser: an episode pays its own payees, and not those of the songs in it');
  equal(names(record!.tracks[0].paymentRecipients), ['Host 60 host', 'Guest 40 -'], 'album parser: a full show pays its own payees, and not those of the songs in it');
  equal(names(extractPaymentRecipients(show)), ['Show 100 show'], 'podcast parser: the show, with its record');
  equal(names(extractPaymentRecipients(record)), ['Show 100 show'], 'album parser: the album, with its record');
  equal(names(extractPaymentRecipients(noBlock)), ['Host 60 host'], 'a show with no block of its own pays what its first episode pays, and not a live show of the past');
  equal(show!.episodes[0].valueTimeSplits!.map((s) => names(s.recipients)), [['Song 90 song', 'Label 10 -'], []], 'podcast parser: a song in the episode, with its record');
  equal(names(episodeToTrack(show!.episodes[1], show!).paymentRecipients), ['Show 100 show'], 'an episode with no block of its own pays the show');
}

// ---------- the invoice of a Lightning address ----------
const invoice = (prefix: string) => bech32.encode(prefix, Array.from({ length: 300 }, (_, i) => (i * 7) % 32), 2000);
for (const [prefix, msats] of [['lnbc50u', 5000000], ['lnbc1m', 100000000], ['lnbc500n', 50000], ['lnbc10p', 1], ['lnbc1', 100000000000], ['lnbc', null], ['lnbc15p', null], ['lnbcrt50u', null], ['lntb50u', null]] as const) {
  equal(invoiceMsats(invoice(prefix)), msats, `the amount of ${prefix}`);
}
for (const bad of [undefined, null, '', 'lnbc50u', invoice('lnbc50u').slice(0, -1), 'not an invoice']) equal(invoiceMsats(bad), null, `unreadable: ${bad}`);

equal(pairs(recipientsOfValue(block({ type: 'lnaddress', address: 'nmnu@fountain.fm ', split: 20 }, { type: 'node', address: ' ', split: 80 }))), ['nmnu@fountain.fm 20 -=-'], 'a space after an address is dropped ("Hookah"), and an address of spaces is no payee');

// ---------- the boost note ----------
// Nothing is sent here: noteToSend only makes the note, and postBoost must refuse
async function notes() {
  const LIVE = 'https://live.example';
  const boost = { amount: 50, comment: LIVE, track: { title: 'Song', artist: 'Artist', album: 'Album', guid: 'item', feedGuid: 'feed', publisherGuid: 'publisher', imageUrl: `${LIVE}/a.jpg`, feedUrl: `${LIVE}/x.xml` } };
  const service = new BoostToNostrService([], generateSecretKey());
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  process.env.NEXT_PUBLIC_SITE_URL = LIVE;
  const quiet = console.log;
  console.log = () => {};
  const real = service.noteToSend(boost, { VERCEL_ENV: 'production', NOSTR_TEST_RELAYS: 'ws://localhost:7777' })!;
  const test = service.noteToSend(boost, { VERCEL_ENV: 'preview', NOSTR_TEST_RELAYS: ' ws://localhost:7777, wss://relay.damus.io,ws://127.0.0.1:7778/' })!;
  const refused = await service.postBoost(boost);
  const { VERCEL_ENV, NOSTR_TEST_RELAYS } = process.env;
  delete process.env.VERCEL_ENV;
  delete process.env.NOSTR_TEST_RELAYS;
  const route = await POST(new Request('http://localhost/api/nostr/publish', { method: 'POST', body: JSON.stringify(boost) }) as any);
  Object.assign(process.env, VERCEL_ENV && { VERCEL_ENV }, NOSTR_TEST_RELAYS && { NOSTR_TEST_RELAYS });
  const none = [{}, { VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'development', NODE_ENV: 'production' }, { VERCEL_ENV: 'Production' }, { NOSTR_TEST_RELAYS: 'wss://relay.damus.io' },
    { NOSTR_TEST_RELAYS: 'ws://localhost.relay.example,ws://127.0.0.1@relay.example,ws://localhost:80@relay.example,wss://localhost' }].map((env) => [service.noteToSend(boost, env), JSON.stringify(env)] as const);
  process.env.NEXT_PUBLIC_SITE_URL = site ?? '';
  console.log = quiet;

  for (const [note, env] of none) equal(note, null, `no note is sent with ${env}`);
  equal([refused.success, refused.skipped, refused.error], [false, true, NO_NOTE], 'the browser sends none, and calls it no error');
  equal([route.status, await route.json()], [200, { success: false, skipped: true, reason: NO_NOTE }], 'the server sends none, and calls it no error');
  equal(test.relays, ['ws://localhost:7777', 'ws://127.0.0.1:7778/'], 'a test note goes to the relays of this machine only');
  equal(test.event.tags, [['L', 'com.podtards'], ['l', 'test', 'com.podtards'], ['t', 'test']], 'a test note labels itself, and has no other tag');
  equal(/^TEST NOTE, not a real boost\n/.test(test.event.content) && !/:\/\/|live\.example|nostr:|50|Song|sats/.test(test.event.content), true, 'a test note has no link, no amount and no song');
  equal(real.relays.length > 1 && real.relays.every((relay) => relay.startsWith('wss://')), true, 'the live site sends to the public relays');
  equal([real.event.content.startsWith('⚡ 50 sats • "Song" by Artist'), real.event.content.includes(LIVE), real.event.tags.map((t) => t[0]).join()], [true, true, 'k,i,k,i,k,i,image'], 'the live site sends the real note');

  // A new file here needs the guard too
  const senders = ['app', 'components', 'contexts', 'hooks', 'lib', 'utils'].filter(existsSync).flatMap((dir) => readdirSync(dir, { recursive: true }).map((f) => `${dir}/${f}`))
    .filter((f) => /\.(tsx?|jsx?)$/.test(f) && /\bpublishToRelays\(|\.publish\(|\[['"]EVENT['"]/.test(readFileSync(f, 'utf8'))).sort();
  equal(senders, ['app/api/nostr/publish/route.ts', 'lib/boost-to-nostr-service.ts', 'lib/nwc-service.ts', 'lib/relay-publish.ts'], 'only these files send an event to a relay (nwc-service: to the wallet)');
}

async function main() {
  await parsers();
  await notes();
  const realFetch = globalThis.fetch;
  const quiet = [console.log, console.error, console.warn];
  let pr: string | undefined;
  globalThis.fetch = (async (url: string) => new Response(JSON.stringify(
    String(url).includes('/.well-known/') ? { callback: 'https://pay.example/cb', minSendable: 1000, maxSendable: 1e9, metadata: '[]', tag: 'payRequest' } : { pr }
  ))) as any;
  const ask = async (way: () => Promise<string>) => { try { return await way(); } catch (e) { return (e as Error).message; } };
  console.log = console.error = console.warn = () => {};
  const answers: Array<[string, string | undefined, string, string]> = [];
  for (const [what, sent, want] of [
    ['the exact amount', invoice('lnbc500n'), invoice('lnbc500n')],
    ['ten times the amount', invoice('lnbc5u'), 'The payee sent an invoice for a different amount (500 sats, not 50), so it was not paid'],
    ['less than the amount', invoice('lnbc490n'), 'The payee sent an invoice for a different amount (49 sats, not 50), so it was not paid'],
    ['no amount', invoice('lnbc'), 'The payee sent an invoice that has no amount or cannot be read, so it was not paid'],
    ['no invoice', undefined, 'Invalid invoice response: missing pr field'],
  ] as const) {
    pr = sent;
    answers.push([`payment, ${what}`, undefined, await ask(() => LNURLService.getPaymentInvoice('a@pay.example', 50000, 'c')), want]);
    answers.push([`zap, ${what}`, undefined, await ask(() => LNURLService.getZapInvoice('a@pay.example', 50000, {}, 'c')), want]);
  }

  // The auto boost has no caller today. It must not bring the mistake back when a site uses it.
  const sent: any[] = [];
  (globalThis as any).localStorage = { getItem: () => null };
  (globalThis as any).window = { webln: { enabled: true, keysend: async (k: any) => { sent.push(k); return { preimage: '00' }; }, sendPayment: async () => ({}) } };
  await makeAutoBoostPayment({ amount: 100, description: 'd', recipients: fountain, boostMetadata: metadata });
  const keysends = sent.splice(0);
  const toNobody = [];
  for (const recipients of [undefined, [], [{ ...fountain[0], split: 0 }]]) toNobody.push(await makeAutoBoostPayment({ amount: 100, description: 'd', recipients, boostMetadata: metadata }));
  [console.log, console.error, console.warn] = quiet;
  globalThis.fetch = realFetch;
  for (const [what, , got, want] of answers) equal(got, want, what);
  equal(toNobody.map((r) => `${r.success} ${r.error}`), Array(3).fill('false its feed names nobody to pay'), 'a list that names nobody: the auto boost fails and says why');
  equal(sent.length, 0, 'and sends nothing');
  const share = (split: number) => ({ ...fountain[0], split });
  equal([whyNobodyIsPaid(50, null), whyNobodyIsPaid(1, [share(1), share(1)]), whyNobodyIsPaid(1, [share(1)]), whyNobodyIsPaid(50, [share(99), share(1)])],
    ['its feed names nobody to pay', '1 sat is less than 1 sat for each of its 2 payees', undefined, undefined], 'nobody is paid: no list, or every share is below 1 sat');
  equal(keysends.map((k) => [k.amount, k.customRecords[906608], JSON.parse(k.customRecords[7629169]).value_msat]), [[79, 'user-1', 79000], [20, 'user-2', 20000]], 'the auto boost sends each payee its own record');

  console.log(`✅ ${checks} checks passed (${cached} albums and songs and ${episodes} episodes of the site, ${withPair} rows with a pair)`);
}
main();
