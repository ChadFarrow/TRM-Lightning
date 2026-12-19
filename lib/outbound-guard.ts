/**
 * Who may send a boost note to the public Nostr relays: only the live site. Nobody can take a note back, and
 * other apps count the boosts there. On 2026-12-18 boosts of a local test of ITDV-Lightning put 28 fake notes
 * on public relays, which read like real ones.
 *
 * Everywhere else (next dev, next start, a preview) a test names its own relay, and with none named nothing is
 * sent. Two places send a note, and both ask here: /api/nostr/publish (the site's key) and postBoost in
 * lib/boost-to-nostr-service.ts (a key of the browser, on a site with no NEXT_PUBLIC_SITE_NOSTR_NPUB).
 * The file comes from ITDV-Lightning, where the browser never sends. Assertions: scripts/check-boost-payments.ts
 */
export interface OutboundEnv {
  [name: string]: string | undefined;
}

/** What a page knows of the server's env: next.config.js copies these two at build time. */
export const PAGE_ENV: OutboundEnv = {
  VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
  NOSTR_TEST_RELAYS: process.env.NEXT_PUBLIC_NOSTR_TEST_RELAYS,
};

/** Vercel sets VERCEL_ENV on its deployments only. NODE_ENV also says "production" for a local build. */
export function isLiveSite(env: OutboundEnv): boolean {
  return env.VERCEL_ENV === 'production';
}

/** The relays that a test runs on this machine, with a comma between them: NOSTR_TEST_RELAYS=ws://localhost:7777 */
export function testRelaysOf(env: OutboundEnv): string[] {
  return (env.NOSTR_TEST_RELAYS || '')
    .split(',')
    .map((relay) => relay.trim())
    .filter((relay) => /^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(relay));
}

/** The relays that get a note from this deployment. */
export function noteRelaysOf(env: OutboundEnv, publicRelays: string[]): string[] {
  return isLiveSite(env) ? publicRelays.slice() : testRelaysOf(env);
}

export const NO_NOTE = 'No note was sent: this is not the live site, and NOSTR_TEST_RELAYS names no relay on this machine';

/**
 * The note that a test sends in place of the boost note. Nothing of the boost is in it: no amount, no podcast
 * or song tag, and no link, because indexers count each note that links to a live site. The l and L tags are
 * a NIP-32 label of the note itself, which a relay indexes, so a reader can filter test notes out.
 */
export function testNoteOf(appName: string): { content: string; tags: string[][] } {
  return {
    content: `TEST NOTE, not a real boost\n\nSent by a test of ${appName}.`,
    tags: [['L', 'com.podtards'], ['l', 'test', 'com.podtards'], ['t', 'test']],
  };
}
